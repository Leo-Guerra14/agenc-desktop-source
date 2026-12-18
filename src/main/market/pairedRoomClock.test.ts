// The app's main process serves a paired room and calls one, and both read the claim clock while a connection opens,
// where nothing waits for the error. A clock that cannot be read ends that one connection, never the app.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as plainServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, createServer, type TLSSocket } from "node:tls";
import { afterEach, expect, it, vi } from "vitest";
import { callPairedRoom, newRoomPair, servePairedRoom } from "./pairedRoom.js";

const clock = vi.hoisted(() => ({ broken: false }));
vi.mock("./jobRoom/claimClock.js", async (load) => {
  const actual = await load<typeof import("./jobRoom/claimClock.js")>();
  return { ...actual, monotonicMs: () => {
    if (clock.broken) throw new Error("The claim clock is unavailable.");
    return actual.monotonicMs();
  } };
});

const wire = { ciphers: "PSK-AES256-GCM-SHA384", minVersion: "TLSv1.2", maxVersion: "TLSv1.2" } as const;

async function freePair() {
  const server = plainServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return newRoomPair("127.0.0.1", port, "a".repeat(64));
}

// An error nobody waits for ends the app, so it must not come out of either side.
const stray: unknown[] = [];
const note = (error: unknown) => { stray.push(error); };
const watchStray = () => { process.prependListener("uncaughtException", note).prependListener("unhandledRejection", note); };
afterEach(() => {
  process.off("uncaughtException", note).off("unhandledRejection", note);
  stray.length = 0;
  clock.broken = false;
});

it("refuses one connection when the clock cannot be read, and answers the next", async () => {
  const directory = await mkdtemp(join(tmpdir(), "peer-clock-"));
  const pair = await freePair();
  const service = { ready: vi.fn(async () => {}), run: vi.fn() };
  const stop = await servePairedRoom(pair, directory, service);
  let socket: TLSSocket | undefined;
  try {
    watchStray();
    clock.broken = true;
    socket = connect({ ...wire, host: pair.host, port: pair.port, rejectUnauthorized: false,
      pskCallback: () => ({ identity: pair.id, psk: Buffer.from(pair.secret, "base64url") }) });
    const answer = await new Promise<string>((resolve) => {
      socket!.once("data", (bytes) => resolve(String(bytes)));
      socket!.on("error", () => resolve("an error")).once("close", () => resolve("closed"));
      socket!.setTimeout(1000, () => resolve("no answer"));
    });
    expect(stray).toEqual([]);
    expect(JSON.parse(answer)).toEqual({ error: expect.stringContaining("unavailable") });
    expect(service.ready).not.toHaveBeenCalled();
    clock.broken = false;
    expect(await callPairedRoom(pair)).toBeNull();
  } finally {
    socket?.destroy();
    await stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it("ends one call when the clock cannot be read as it connects", async () => {
  const pair = await freePair();
  const got: string[] = [];
  // A room that takes the connection and says nothing.
  const server = createServer({ ...wire, pskCallback: () => Buffer.from(pair.secret, "base64url") }, (socket) => {
    socket.on("data", (bytes) => got.push(String(bytes))).on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(pair.port, pair.host, resolve));
  try {
    watchStray();
    const { monotonicMs } = await vi.importActual<typeof import("./jobRoom/claimClock.js")>("./jobRoom/claimClock.js");
    clock.broken = true;
    const job = { task: "1".repeat(32), pin: pair.pin, request: "Plain text", budgetCents: 1, remainingMs: 1500 };
    await expect(callPairedRoom(pair, job, monotonicMs() + 1500)).rejects.toThrow();
    expect(stray).toEqual([]);
    // No time known is no grant: nothing was asked of the room.
    expect(got).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
