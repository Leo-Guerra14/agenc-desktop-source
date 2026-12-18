/**
 * The system files Linux rooms share (sharedImages.ts), without starting a
 * virtual computer: made once, the same file for every room and every program
 * that opens one, never booted once it changed, and deleted only when nothing
 * uses it. Small stand-in files; it runs on any computer with no Linux room.
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reclaimAbandonedChecks } from "../earnReadiness.js";
import { roomSelfTest } from "./probe.js";
import { closeRoom, openRoom, ownFilesProblem, ROOM_LIMITS, type ManifestFile, type Room, type RoomAssets } from "./room.js";
import { SHARED_IMAGES, UNUSED_IMAGE_MS } from "./sharedImages.js";

const kvm = { kind: "kvm" as const, qemu: "/usr/bin/qemu-system-x86_64", bwrap: "/usr/bin/bwrap" };
const limits = { ...ROOM_LIMITS, diskBytes: 1024 * 1024 };
/** Large enough that several programs are still copying it when the others look. */
const KERNEL = Buffer.alloc(2 * 1024 * 1024, "kernel ");
const SYSTEM = Buffer.alloc(6 * 1024 * 1024, "system image ");

const listed = (file: string, content: Buffer): ManifestFile =>
  ({ file, bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") });

let base: string;
beforeAll(() => { base = mkdtempSync(join(tmpdir(), "agenc-shared-images-")); });
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** The system files as a download leaves them, and an empty jobs' folder of this computer's own. */
function computer(kernel = KERNEL, system = SYSTEM): { rooms: string; assets: RoomAssets; copies: () => string[]; copy: (pin: ManifestFile) => string } {
  const home = mkdtempSync(join(base, "computer-"));
  const dir = join(home, "market-job-room");
  const rooms = join(home, "market-jobs");
  mkdirSync(dir);
  mkdirSync(rooms);
  writeFileSync(join(dir, "vmlinuz"), kernel);
  writeFileSync(join(dir, "rootfs.squashfs"), system);
  const pin = { version: 3, arch: "x86_64" as const, kernel: listed("vmlinuz", KERNEL), rootfs: listed("rootfs.squashfs", SYSTEM) };
  return {
    rooms,
    assets: { dir, kernel: "vmlinuz", rootfs: "rootfs.squashfs", version: 3, pin },
    copies: () => readdirSync(join(rooms, SHARED_IMAGES)).sort(),
    copy: (file) => join(rooms, SHARED_IMAGES, file.sha256, "image"),
  };
}

/** Which files on the disk a room boots, and what is in them. */
async function boots(room: Room): Promise<{ inodes: bigint[]; right: boolean }> {
  const inodes: bigint[] = [];
  const content: Buffer[] = [];
  for (const handle of room.own.held!) {
    const { ino, size } = await handle.stat({ bigint: true });
    const bytes = Buffer.alloc(Number(size));
    await handle.read(bytes, 0, bytes.length, 0);
    inodes.push(ino);
    content.push(bytes);
  }
  return { inodes, right: content.length === 2 && content[0]!.equals(KERNEL) && content[1]!.equals(SYSTEM) };
}

/** The last use of a copy, set back by a day and `more`. */
function lastUsed(copy: string, more: number): void {
  const then = (Date.now() - UNUSED_IMAGE_MS - more) / 1000;
  utimesSync(join(copy, ".."), then, then);
}

describe("the system files Linux rooms share", () => {
  it("are copied once, and every later room boots those same files", async () => {
    const { rooms, assets, copies, copy } = computer();
    const { kernel, rootfs } = assets.pin;
    const first = await openRoom(kvm, assets, join(rooms, "agent_1-run"), limits);
    const made = [kernel, rootfs].map((file) => lstatSync(copy(file), { bigint: true }));
    expect(await boots(first)).toEqual({ inodes: made.map((info) => info.ino), right: true });
    // The room's own folder holds only the job's disk.
    expect(readdirSync(first.dir)).toEqual(["work.img"]);
    // A check runs in a folder of its own, deeper down, and shares them all the same.
    const check = await openRoom(kvm, assets, join(rooms, "selftest-0123456789ab", "room"), limits, rooms);
    expect((await boots(check)).inodes).toEqual(made.map((info) => info.ino));
    expect(existsSync(join(rooms, "selftest-0123456789ab", SHARED_IMAGES))).toBe(false);
    await closeRoom(check);
    // A room that opened and closed meanwhile is no change to the first one's files.
    expect(ownFilesProblem(first)).toBeNull();
    await closeRoom(first);
    await closeRoom(await openRoom(kvm, assets, join(rooms, "agent_1-run"), limits));
    for (const [index, file] of [kernel, rootfs].entries()) {
      const now = lstatSync(copy(file), { bigint: true });
      expect([now.ino, now.mtimeNs, now.ctimeNs]).toEqual([made[index]!.ino, made[index]!.mtimeNs, made[index]!.ctimeNs]);
      // Private, and no mark is left once the rooms are closed.
      expect(Number(now.mode) & 0o777).toBe(0o600);
      expect(statSync(join(copy(file), "..")).mode & 0o777).toBe(0o700);
      expect(readdirSync(join(copy(file), ".."))).toEqual(["image"]);
    }
    expect(copies()).toEqual([kernel.sha256, rootfs.sha256].sort());
  });

  it("serve the checks too, one after another, though each check's own folder is thrown away", async () => {
    const { rooms, assets, copy } = computer();
    // A wall that is not there, so no machine starts: the check gets as far as opening its room.
    const check = () => roomSelfTest({ ...kvm, bwrap: "/nonexistent/bwrap" }, assets, rooms, limits);
    const inodes = () => [assets.pin.kernel, assets.pin.rootfs].map((file) => lstatSync(copy(file), { bigint: true }).ino);
    expect((await check()).failure).toMatch(/^the machine could not start/);
    const first = inodes();
    await check();
    expect(inodes()).toEqual(first);
    expect(readdirSync(rooms)).toEqual([SHARED_IMAGES]);
  });

  it("are refused when the installed file is not the pinned one, with nothing written", async () => {
    const { rooms, assets, copies, copy } = computer(KERNEL, Buffer.alloc(SYSTEM.length, "another image "));
    const open = () => openRoom(kvm, assets, join(rooms, "agent_1-run"), limits);
    const refused = { name: "RoomImageError", message: expect.stringContaining("the system image is not the one") };
    await expect(open()).rejects.toMatchObject(refused);
    // The kernel was right: its copy stays, with no mark of the room that did not open.
    expect(copies()).toEqual([assets.pin.kernel.sha256]);
    expect(readdirSync(join(copy(assets.pin.kernel), ".."))).toEqual(["image"]);
    // However often it is asked: nothing is made in the copies' folder, not even for a moment.
    const before = statSync(join(rooms, SHARED_IMAGES), { bigint: true }).mtimeNs;
    await expect(open()).rejects.toMatchObject(refused);
    expect(statSync(join(rooms, SHARED_IMAGES), { bigint: true }).mtimeNs).toBe(before);
  });

  it("say so when there is no place for them", async () => {
    const { rooms, assets } = computer();
    const open = () => openRoom(kvm, assets, join(rooms, "agent_1-run"), limits);
    const said = { name: "RoomUnavailable", reason: "the kernel could not be copied into the room" };
    writeFileSync(join(rooms, SHARED_IMAGES), "not a folder");
    await expect(open()).rejects.toMatchObject(said);
    rmSync(join(rooms, SHARED_IMAGES));
    mkdirSync(join(rooms, SHARED_IMAGES));
    writeFileSync(join(rooms, SHARED_IMAGES, assets.pin.kernel.sha256), "not a folder");
    await expect(open()).rejects.toMatchObject(said);
  });

  it.each([
    ["one byte is another", (copy: string) => { const bytes = readFileSync(copy); bytes[5_000]! ^= 1; writeFileSync(copy, bytes); }],
    ["it was cut short", (copy: string) => writeFileSync(copy, SYSTEM.subarray(0, 100))],
    ["it grew to more than anyone could read", (copy: string) => truncateSync(copy, 2 ** 40)],
    ["it is gone", (copy: string) => rmSync(copy)],
    ["a link is in its place", (copy: string) => { writeFileSync(join(base, "elsewhere"), SYSTEM); rmSync(copy); symlinkSync(join(base, "elsewhere"), copy); }],
    ["it cannot be read", (copy: string) => chmodSync(copy, 0)],
    ["a pipe is in its place", (copy: string) => { rmSync(copy); execFileSync("mkfifo", [copy]); }],
  ])("are made again, never booted, once %s", async (what, change) => {
    const { rooms, assets, copies, copy } = computer();
    await closeRoom(await openRoom(kvm, assets, join(rooms, "agent_1-run"), limits));
    const { rootfs } = assets.pin;
    const before = lstatSync(copy(rootfs), { bigint: true });
    change(copy(rootfs));
    const room = await openRoom(kvm, assets, join(rooms, "agent_1-run"), limits);
    try {
      expect((await boots(room)).right).toBe(true);
      expect(ownFilesProblem(room)).toBeNull();
      const now = lstatSync(copy(rootfs), { bigint: true });
      expect(now.isFile()).toBe(true);
      // An administrator can read any file: there the copy is still the right one.
      if (what !== "it cannot be read" || process.getuid?.() !== 0) expect([now.ino, now.ctimeNs]).not.toEqual([before.ino, before.ctimeNs]);
    } finally {
      await closeRoom(room);
    }
    expect(copies()).toEqual([assets.pin.kernel.sha256, rootfs.sha256].sort());
  });

  it("are deleted once no room used them for a day, not before and not while one is open", async () => {
    const { rooms, assets, copies, copy } = computer();
    const { kernel, rootfs } = assets.pin;
    const both = [kernel.sha256, rootfs.sha256].sort();
    const room = await openRoom(kvm, assets, join(rooms, "agent_1-run"), limits);
    for (const file of [kernel, rootfs]) lastUsed(copy(file), 60_000);
    reclaimAbandonedChecks(rooms);
    expect(copies()).toEqual(both);
    expect(ownFilesProblem(room)).toBeNull();
    // Closing a room is a use of its copies.
    await closeRoom(room);
    reclaimAbandonedChecks(rooms);
    expect(copies()).toEqual(both);
    for (const file of [kernel, rootfs]) lastUsed(copy(file), -60_000);
    reclaimAbandonedChecks(rooms);
    expect(copies()).toEqual(both);
    // A room with a newer system image, and the same kernel: only the old image goes.
    lastUsed(copy(rootfs), 60_000);
    const newer = Buffer.from("the next system image");
    writeFileSync(join(assets.dir, "rootfs.squashfs"), newer);
    const next = { ...assets, pin: { ...assets.pin, rootfs: listed("rootfs.squashfs", newer) } };
    await closeRoom(await openRoom(kvm, next, join(rooms, "agent_1-run"), limits));
    expect(copies()).toEqual([kernel.sha256, next.pin.rootfs.sha256].sort());
    for (const file of [kernel, next.pin.rootfs]) lastUsed(copy(file), 60_000);
    reclaimAbandonedChecks(rooms);
    expect(copies()).toEqual([]);
  });
});

describe("rooms opened by programs of their own", () => {
  const running = new Set<ChildProcess>();
  let program: string;
  beforeAll(() => {
    program = join(base, "room-program.cjs");
    // Opens a room when told to, says which files it boots, looks at them again when told to, and closes it.
    buildSync({
      stdin: {
        contents: `
          import { closeRoom, openRoom, ownFilesProblem } from "./src/main/market/jobRoom/room.ts";
          const { host, assets, dir, limits } = JSON.parse(process.argv[2]);
          let room;
          process.on("message", async (step) => {
            if (step === "open") {
              room = await openRoom(host, assets, dir, limits);
              const files = await Promise.all(room.own.held.map((handle) => handle.stat({ bigint: true })));
              process.send(files.map((info) => String(info.ino)));
            } else if (step === "look") process.send(ownFilesProblem(room));
            else { await closeRoom(room); process.disconnect(); }
          });
          process.send("ready");`,
        resolveDir: process.cwd(),
      },
      outfile: program, platform: "node", bundle: true, logLevel: "warning",
    });
  });
  afterAll(() => { for (const child of running) child.kill("SIGKILL"); });

  async function start(assets: RoomAssets, dir: string): Promise<ChildProcess> {
    const child = spawn(process.execPath, [program, JSON.stringify({ host: kvm, assets, dir, limits })], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    running.add(child);
    child.once("exit", () => running.delete(child));
    await once(child, "message");
    return child;
  }
  async function ask(child: ChildProcess, step: "open" | "look"): Promise<unknown> {
    const answer = once(child, "message");
    child.send(step);
    return (await answer)[0];
  }

  it("boot the same files when they all start at once", async () => {
    const { rooms, assets, copies, copy } = computer();
    const programs = await Promise.all(["a", "b", "c"].map((name) => start(assets, join(rooms, `agent_${name}-run`))));
    const { kernel, rootfs } = assets.pin;
    const opening = Promise.all(programs.map((child) => ask(child, "open")));
    // A copy has its name only once it is whole: looked at the moment it is there.
    for (const end = Date.now() + 20_000; !existsSync(copy(rootfs)) && Date.now() < end;) await new Promise(setImmediate);
    expect(readFileSync(copy(rootfs)).equals(SYSTEM)).toBe(true);
    const opened = await opening;
    const shared = [kernel, rootfs].map((file) => String(lstatSync(copy(file), { bigint: true }).ino));
    expect(opened).toEqual([shared, shared, shared]);
    // One copy of each, and nothing left of the ones that came second.
    expect(copies()).toEqual([kernel.sha256, rootfs.sha256].sort());
    expect(readdirSync(join(copy(rootfs), "..")).filter((name) => name.startsWith("use-"))).toHaveLength(3);
    const gone = once(programs[0]!, "exit");
    programs[0]!.send("close");
    await gone;
    expect(await Promise.all(programs.slice(1).map((child) => ask(child, "look")))).toEqual([null, null]);
    const all = Promise.all(programs.slice(1).map((child) => once(child, "exit")));
    for (const child of programs.slice(1)) child.send("close");
    await all;
    expect(readdirSync(join(copy(rootfs), ".."))).toEqual(["image"]);
  }, 30_000);

  it("stop at a copy that changed under them, and what a killed one left is cleared away", async () => {
    const { rooms, assets, copies, copy } = computer();
    const { kernel, rootfs } = assets.pin;
    const other = await start(assets, join(rooms, "agent_a-run"));
    await ask(other, "open");
    writeFileSync(copy(rootfs), SYSTEM);
    expect(await ask(other, "look")).toBe("the room's own system files changed after they were checked");
    // The bytes are the same again, so the next room takes it. It changes once more: that room gets a new one.
    writeFileSync(copy(rootfs), Buffer.alloc(SYSTEM.length, "not the image "));
    const room = await openRoom(kvm, assets, join(rooms, "agent_b-run"), limits);
    expect((await boots(room)).right).toBe(true);
    // The other room still has the changed one open, so it is out of the way and not deleted.
    const aside = (): string[] => copies().filter((name) => name.startsWith("old-"));
    expect(aside()).toHaveLength(1);
    reclaimAbandonedChecks(rooms);
    expect(aside()).toHaveLength(1);

    // Killed, with its room open and (as if) in the middle of making a copy.
    const mark = readdirSync(join(copy(kernel), "..")).find((name) => name.startsWith(`use-run-${other.pid}-`))!;
    const making = join(rooms, SHARED_IMAGES, mark.replace("use-", "new-"));
    mkdirSync(making);
    writeFileSync(join(making, "image"), "half of");
    reclaimAbandonedChecks(rooms);
    expect(existsSync(making)).toBe(true);
    const gone = once(other, "exit");
    other.kill("SIGKILL");
    await gone;
    reclaimAbandonedChecks(rooms);
    expect(copies()).toEqual([kernel.sha256, rootfs.sha256].sort());
    expect(readdirSync(join(copy(kernel), "..")).filter((name) => name.startsWith("use-"))).toHaveLength(1);
    expect(ownFilesProblem(room)).toBeNull();
    await closeRoom(room);
  }, 30_000);
});
