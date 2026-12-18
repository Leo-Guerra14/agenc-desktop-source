import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { monotonicMs } from "./jobRoom/bootClock.js";
import { walletOrOwnRoomLaunch, walletRoomLaunch } from "./roomLaunch.js";

it.skipIf(!["linux", "darwin"].includes(process.platform))("authenticates the peer process and reads the wallet's exact job arguments", async () => {
  const rooms = await mkdtemp(join(tmpdir(), "peer-"));
  const program = join(rooms, "test room.mjs");
  const path = join(rooms, "sock");
  const task = "1".repeat(32);
  const deadline = monotonicMs() + 60_000;
  let wallet = process.pid;
  let registered = program;
  const server = createServer(socket => {
    socket.resume();
    void walletRoomLaunch(socket, wallet, process.execPath, registered, rooms)
      .then(result => socket.end(JSON.stringify(result)));
  });
  const run = async (...argv: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [program, ...argv], { env: { TEST_SOCKET: path }, timeout: 5000 });
    return JSON.parse(stdout);
  };
  try {
    await writeFile(program, 'import { connect } from "node:net"; connect(process.env.TEST_SOCKET).pipe(process.stdout);');
    await new Promise<void>((done, fail) => server.once("error", fail).listen(path, done));
    const args = ["job", join(rooms, "agent_1"), "/core", "60", "/assets", "", "", "28",
      "boot:" + deadline, "external", JSON.stringify({ task, executor: "codex-api" }), "own and two words"];
    expect(await run(...args)).toEqual({ agent: "agent_1", pid: expect.any(Number), own: false, task, executor: "codex-api", deadline });
    expect(await run("self-test", "/assets", rooms)).toEqual({ check: true });
    expect(await run("self-test", "/assets", join(rooms, "other"))).toBeNull();
    args[8] = "boot:1";
    expect(await run(...args)).toBeNull();
    registered = join(rooms, "another.mjs");
    expect(await run("self-test", "/assets", rooms)).toBeNull();
    registered = program;
    wallet = process.ppid;
    expect(await run("self-test", "/assets", rooms)).toBeNull();
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(rooms, { recursive: true, force: true });
  }
});

it.skipIf(!["linux", "darwin"].includes(process.platform))("reads on after the lookup: a room's next request on that connection is answered, and its end is seen", async () => {
  const rooms = await mkdtemp(join(tmpdir(), "peer-next-"));
  const program = join(rooms, "room.mjs");
  const path = join(rooms, "sock");
  let closed = 0;
  const asked: string[] = [];
  // As the room host serves a room (childRoomHost.ts): it binds once, then asks on the same connection.
  const server = createServer(socket => {
    socket.setEncoding("utf8");
    socket.once("close", () => { closed += 1; });
    socket.on("data", (chunk: string) => {
      asked.push(chunk.trim());
      if (asked.length > 1) return void socket.write("grant\n");
      void walletRoomLaunch(socket, process.pid, process.execPath, program, rooms)
        .then(launch => socket.write((launch === null ? "refused" : "bound") + "\n"));
    });
  });
  try {
    await writeFile(program, `import { connect } from "node:net";
const socket = connect(process.env.TEST_SOCKET).setEncoding("utf8");
const answers = [];
socket.write("bind\\n");
socket.on("data", chunk => {
  answers.push(chunk.trim());
  if (answers.length === 1) socket.write("grant\\n");
  else { console.log(JSON.stringify(answers)); socket.destroy(); }
});`);
    await new Promise<void>((done, fail) => server.once("error", fail).listen(path, done));
    const { stdout } = await promisify(execFile)(process.execPath, [program, "self-test", "/assets", rooms], { env: { TEST_SOCKET: path }, timeout: 5000 });
    expect(JSON.parse(stdout)).toEqual(["bound", "grant"]);
    expect(asked).toEqual(["bind", "grant"]);
    await vi.waitFor(() => expect(closed).toBe(1), 5_000);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(rooms, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(!["linux", "darwin"].includes(process.platform))("lets this app's own room check in while one runs, and only as a check", async () => {
  const rooms = await mkdtemp(join(tmpdir(), "peer-own-"));
  const program = join(rooms, "test room.mjs");
  const path = join(rooms, "sock");
  // The wallet is another process: every peer below is this app's own child.
  const wallet = process.ppid;
  let checking = true;
  let closed = 0;
  const server = createServer(socket => {
    socket.once("close", () => { closed += 1; });
    socket.resume();
    void walletOrOwnRoomLaunch(socket, wallet, () => checking, process.execPath, program, rooms)
      .then(result => socket.end(JSON.stringify(result)));
  });
  const run = async (...argv: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [program, ...argv], { env: { TEST_SOCKET: path }, timeout: 8000 });
    return JSON.parse(stdout);
  };
  try {
    await writeFile(program, 'import { connect } from "node:net"; connect(process.env.TEST_SOCKET).pipe(process.stdout);');
    await new Promise<void>((done, fail) => server.once("error", fail).listen(path, done));
    expect(await run("self-test", "/assets", rooms)).toEqual({ check: true });
    // The check is gone: its connection is seen to close, so a lease it held on the login ends with it.
    await vi.waitFor(() => expect(closed).toBe(1), 5_000);
    expect(await run("self-test", "/assets", join(rooms, "other"))).toBeNull();
    // A whole job of the wallet's, from this app: a job gets a login, so it is never let in here.
    expect(await run("job", join(rooms, "agent_1"), "/core", "60", "/assets", "", "", "28", "boot:" + (monotonicMs() + 60_000), "external",
      JSON.stringify({ task: "1".repeat(32), executor: "codex-api" }), "words")).toBeNull();
    checking = false;
    expect(await run("self-test", "/assets", rooms)).toBeNull();
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(rooms, { recursive: true, force: true });
  }
}, 30_000);
