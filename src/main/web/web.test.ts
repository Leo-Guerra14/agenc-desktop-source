import { chmodSync, mkdtempSync, realpathSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Access, requestOrigin } from "./access.js";
import { canUsePipes, commandIsolation, isolationProblem, lockState, options, providerSecrets, terminalArgs, webState } from "./machine.js";
import { market, projectFiles } from "./reads.js";
import { calls, parseCall } from "../../shared/web.js";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "web-test-")));
const dirs: string[] = [];
function folder() { const dir = temp(); dirs.push(dir); return dir; }

// A 0700 fixture still has replaceable parents on some build machines.
// Check the host separately so a failure in lockState always fails the test.
function stateHome(skip: (reason: string) => never): string {
  const uid = process.getuid?.();
  if (uid === undefined) return skip("The state folder needs Unix file ownership.");
  candidates: for (const base of [tmpdir(), "/tmp", "/var/tmp", homedir()]) {
    try {
      const root = realpathSync(base);
      for (let dir = root; ; dir = dirname(dir)) {
        const stat = statSync(dir);
        if (!stat.isDirectory() || (stat.uid !== 0 && stat.uid !== uid) ||
            ((stat.mode & 0o022) && !(stat.mode & 0o1000))) continue candidates;
        if (dirname(dir) === dir) break;
      }
      const home = mkdtempSync(join(root, "web-test-"));
      dirs.push(home);
      return home;
    } catch (error) {
      if (!["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  return skip("No writable test folder has safe ownership and permissions up to the filesystem root.");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const origin = "http://127.0.0.1:4141";
it("validates the raw authority and the whole origin, including the port", () => {
  const valid = (host: string, from?: string, post = true) => requestOrigin(host, from, post, 4141, ["mine.test"]);
  expect(valid("127.0.0.1:4141", origin)).toBe(origin);
  expect(valid("localhost:4141", undefined, false)).toBe("http://localhost:4141");
  expect(valid("localhost:1234", "https://localhost:1234")).toBe("https://localhost:1234");
  expect(valid("127.0.0.1:65535", "http://127.0.0.1:65535")).toBe("http://127.0.0.1:65535");
  expect(valid("mine.test", "https://mine.test")).toBe("https://mine.test");
  for (const host of ["127.1:4141", "localhost:0", "127.0.0.1:65536", "localhost:01", "mine.test.example", "name@mine.test", "mine.test.", "localhost:4141/"]) {
    expect(valid(host, "http://" + host)).toBeNull();
  }
  for (const from of [undefined, "null", origin + "/", origin + ".test", "http://localhost:4141", "http://127.0.0.1:4142"]) {
    expect(valid("127.0.0.1:4141", from)).toBeNull();
  }
});
it("expires the code at ten minutes, supersedes it and only spends it once", () => {
  vi.useFakeTimers();
  const access = new Access();
  const old = access.issue();
  expect(Buffer.from(old, "base64url").length).toBeGreaterThanOrEqual(16);
  vi.advanceTimersByTime(600_000);
  expect(access.pair(old, origin)).toBeNull();
  const previous = access.issue(), code = access.issue();
  expect(access.pair(previous, origin)).toBeNull();
  vi.advanceTimersByTime(599_999);
  const credentials = access.pair(code, origin)!;
  expect(credentials.cookie).toMatch(/HttpOnly; SameSite=Strict/);
  expect(credentials.cookie).not.toContain("Secure");
  expect(credentials.cookie).not.toContain(code);
  expect(access.pair(code, origin)).toBeNull();
  expect(access.pair(access.issue(), "https://mine.test")!.cookie).toContain("Secure");
});
it("requires the origin proof as well as a cookie and revokes the first page on takeover", () => {
  const access = new Access();
  const first = access.pair(access.issue(), origin)!;
  const cookie = first.cookie.split(";")[0]!;
  expect(access.authorize(origin, cookie, undefined)).toBeNull();
  expect(access.authorize("https://mine.test", cookie, first.proof)).toBeNull();
  const identity = access.authorize(origin, cookie, first.proof)!;
  const close = vi.fn();
  const lease = access.connect(identity, false, close)!;
  expect(access.connect(identity, false, close)).toBeNull();
  const second = access.pair(access.issue(), origin)!;
  const next = access.authorize(origin, second.cookie.split(";")[0]!, second.proof)!;
  expect(access.connect(next, false, close)).toBeNull();
  expect(access.owns(identity, lease)).toBe(true);
  const replacement = access.connect(next, true, close)!;
  expect(close).toHaveBeenCalledOnce();
  access.disconnect(lease);
  expect(access.owns(next, replacement)).toBe(true);
  expect(access.authorize(origin, cookie, first.proof)).toBeNull();
  access.disconnect(replacement);
  expect(access.owns(next, replacement)).toBe(false);
});
it("exposes only the named calls and checks all their inputs", () => {
  expect(Object.keys(calls).sort()).toEqual(["connect","create","decide","files","jobs","model","open","pair","restart","send","state","stop"]);
  for (const name of [...Object.keys(calls), "__proto__", "constructor", "wallet", "agent.create"]) {
    expect(parseCall(name, { cwd: "/", permissionMode: "bypassPermissions" })).toBeNull();
  }
  expect(parseCall("send", { id: "s", text: " " })).toBeNull();
  expect(parseCall("send", { id: "s", text: "x".repeat(66_000) })).toBeNull();
  expect(parseCall("decide", { pendingId: "a".repeat(32), allow: true, scope: "session" })).toBeNull();
  expect(parseCall("files", { query: "../" })).toBeNull();
  expect(parseCall("send", { id: "s", text: "Hello" })).toBeTruthy();
});
it("locks one private state folder across owners and refuses links", ({ skip }) => {
  const home = stateHome(skip);
  const path = webState({ HOME: home });
  expect(path).toBe(join(home, ".agenc-desktop-web"));
  expect(webState({ HOME: home, XDG_STATE_HOME: "" })).toBe(path);
  expect(webState({ HOME: "/unused", XDG_STATE_HOME: home })).toBe(join(home, "agenc-desktop-web"));
  const lock = lockState(path);
  expect(statSync(path).mode & 0o777).toBe(0o700);
  expect(() => lockState(path)).toThrow();
  lock.close();
  lockState(path).close();
  symlinkSync(path, join(home, "link"));
  expect(() => lockState(join(home, "link"))).toThrow();
});
it("chooses Core's terminal commands without passing any host options", () => {
  expect(terminalArgs(options(["--terminal"]), true)).toEqual([]);
  expect(terminalArgs(options(["--ask", "one $question"]), true)).toEqual(["-p", "one $question"]);
  expect(terminalArgs(options([]), false)).toEqual([]);
  expect(terminalArgs(options(["--port", "4141"]), true)).toBeNull();
  expect(options(["--allow-host", "one.test", "--allow-host", "two.test"]).hosts).toEqual(["one.test","two.test"]);
  for (const args of [["--folder"], ["--port","1x"], ["--allow-host","*.test"], ["--allow-host","a.test/"], ["--terminal","--ask","x"], ["--no-sandbox"]]) {
    expect(() => options(args)).toThrow();
  }
});
it("offers only project file names, with no hidden paths or links", async () => {
  const root = folder();
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "one.md"), "plain");
  writeFileSync(join(root, ".hidden"), "private");
  symlinkSync(join(root, "docs"), join(root, "elsewhere"));
  symlinkSync(join(root, "docs/one.md"), join(root, "link"));
  expect(await projectFiles(root, "")).toEqual(["docs/one.md"]);
});
it("limits the feed, builds links from addresses and keeps money in its own unit", async () => {
  const address = "A".repeat(43);
  const title = "<script>not markup</script>";
  const row = { id: address, title, status: "open", rewardLamports: "1000000",
    rewardMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    deadlineUnix: Date.parse("2099-01-01T12:00:00Z") / 1000, url: "javascript:bad" };
  const fetcher = vi.fn(async () => Response.json({ items: [row, { ...row, id: "../bad" }, { ...row, status: "closed" }, { ...row, rewardMint: "unknown" }, { ...row, deadlineUnix: 1 }] }));
  expect(await market(fetcher)).toEqual([{ title, reward: "1.00 USDC", end: "2099-01-01T12:00:00.000Z", url: "https://agenc.ag/tasks/" + address }]);
  expect(fetcher).toHaveBeenCalledWith("https://agenc.ag/tasks/feed.json", expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }));
  await expect(market(async () => new Response(" ".repeat(1_048_577) + "[]"))).rejects.toThrow();
  await expect(market(async () => new Response("<html>"))).rejects.toThrow();
});

it("never opens a linked chat index in the private folder", ({ skip }) => {
  const root = stateHome(skip);
  const state = webState({ HOME: root });
  lockState(state).close();
  const target = join(root, "unrelated");
  writeFileSync(target, "");
  symlinkSync(target, join(state, "chats.db"));
  expect(() => lockState(state).close()).toThrow();
});

it("accepts only a named HTTPS preview behind localhost on the listening port", () => {
  const valid = (host: string, from: string) => requestOrigin(host, from, true, 4141, ["mine.test", "also.test"]);
  expect(valid("localhost:4141", "https://also.test")).toBe("https://also.test");
  for (const host of ["127.0.0.1:4141", "localhost:4142", "localhost", "mine.test", "other.test"]) {
    expect(valid(host, "https://also.test")).toBeNull();
  }
  for (const from of ["http://mine.test", "https://mine.test:444", "https://mine.test.", "https://mine.test.evil",
    "https://evil@mine.test", "https://mine.test/", "https://other.test", "null"]) {
    expect(valid("localhost:4141", from)).toBeNull();
  }
});

it("keeps a fresh pairing when the previous page races to reconnect", () => {
  const access = new Access();
  function pair() {
    const { cookie, proof } = access.pair(access.issue(), origin)!;
    return access.authorize(origin, cookie.split(";")[0], proof)!;
  }
  const first = pair();
  const lease = access.connect(first, false, vi.fn())!;
  const next = pair();
  expect(access.connect(first, true, vi.fn()) === null).toBe(true);
  expect(access.owns(first, lease)).toBe(true);
  expect(access.connect(next, true, vi.fn())).toBeTruthy();
});

it("refuses a replaceable state parent before creating files", () => {
  const parent = folder();
  chmodSync(parent, 0o770);
  expect(() => lockState(webState({ XDG_STATE_HOME: parent })).close()).toThrow();
});

it("treats a flag-like question as text", () => {
  expect(terminalArgs(options(["--ask=--version"]), true)).toEqual(["-p", "--", "--version"]);
});

it("only protects provider values with at least 16 characters after trimming", () => {
  expect(providerSecrets({ OPENAI_API_KEY: " 123456789012345 ", XAI_API_KEY: " abcdefghijklmnop ",
    ANTHROPIC_API_KEY: "lm-studio" })).toEqual(["abcdefghijklmnop"]);
});

it("passes only the bundled library directory to the Node pipe probe", () => {
  const node = join(folder(), "node");
  writeFileSync(node, `#!/bin/sh
[ "$LD_LIBRARY_PATH" = "/private/node/lib" ] || exit 5
[ -z "$HOME$OPENAI_API_KEY$NODE_OPTIONS" ] || exit 6
exec /bin/cat
`, { mode: 0o700 });
  const original = process.execPath;
  try {
    process.execPath = node;
    expect(canUsePipes("/private/node/lib")).toBe(true);
    expect(canUsePipes()).toBe(false);
  } finally { process.execPath = original; }
});

function commandFixture() {
  const root = folder();
  const project = join(root, "project");
  const bin = join(root, "runtime/bin");
  const dist = join(root, "runtime/dist");
  for (const path of [project, bin, dist]) mkdirSync(path, { recursive: true });
  const cli = join(bin, "agenc");
  const helper = join(bin, "agenc-linux-sandbox");
  const broker = join(dist, "agenc-process-broker");
  writeFileSync(broker, "#!/bin/sh\necho 'AGB2 owner-pid seccomp-snapshot-sealed-v1'\n", { mode: 0o700 });
  writeFileSync(join(dist, "agenc-landlock-run"), "#!/bin/sh\necho 'landlock: fully enforced'\n", { mode: 0o700 });
  writeFileSync(helper, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  vi.stubEnv("PATH", bin);
  vi.stubEnv("AGENC_LINUX_SANDBOX_EXE", undefined);
  vi.stubEnv("AGENC_DISABLE_LANDLOCK_FALLBACK", undefined);
  return { root, project, cli, helper, broker };
}

it.runIf(process.platform === "linux")("explains how to restore a missing or nonexecutable Linux launcher", () => {
  const { cli, project, helper } = commandFixture();
  expect(commandIsolation(cli, project)).toBe("landlock");
  chmodSync(helper, 0o600);
  expect(isolationProblem(commandIsolation(cli, project))).toMatch(/launcher.*reinstall/i);
  rmSync(helper);
  expect(isolationProblem(commandIsolation(cli, project))).toMatch(/launcher.*reinstall/i);
});

it.runIf(process.platform === "linux")("explains how to use an archive unpacked inside the selected project", () => {
  const { cli, root, project } = commandFixture();
  expect(commandIsolation(cli, project)).toBe("landlock");
  expect(isolationProblem(commandIsolation(cli, root))).toMatch(/outside.*--folder/i);
});

it.runIf(process.platform === "linux")("gives a recovery step when the process broker fails", () => {
  const { cli, project, broker } = commandFixture();
  chmodSync(broker, 0o600);
  expect(isolationProblem(commandIsolation(cli, project))).toMatch(/broker.*reinstall/i);
});
