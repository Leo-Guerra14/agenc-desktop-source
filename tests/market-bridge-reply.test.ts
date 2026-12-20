import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const lost = "The request may have gone through. Check Market status before you try again.";
const socket = process.platform === "win32" ? "\\\\.\\pipe\\agenc-market-" + "0".repeat(32) : "/mock/socket";

// Run the stdio endpoint. Only replace the transport, so close can arrive without end,
// with or without a preceding error. A stranded promise won't reach shutdown's exit(0).
function bridge(mode: string) {
  const script = `
    import { EventEmitter } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    import http from "node:http";
    import fs from "node:fs";
    import crypto from "node:crypto";
    process.on("beforeExit", () => { process.exitCode = 42; });
    const mode = process.argv[1];
    let writes = 0;
    if (mode.startsWith("external")) {
      process.argv.push("--agent", "codex", "--desktop-data", "/mock", "--credential", "/mock/fixture");
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => String(file).endsWith("desktop.json") ? JSON.stringify({ socket: process.env.AGENC_MARKET_BRIDGE_SOCKET })
        : file === "/mock/fixture" ? '{}' : read(file, ...args);
      fs.lstatSync = path => ({ uid: process.getuid?.() ?? -1, mode: 0o600, isSymbolicLink: () => false,
        isDirectory: () => path.endsWith("market-connect"), isFile: () => path.endsWith("desktop.json") });
      crypto.sign = () => Buffer.from("fixture");
    }
    http.request = (opts, receive) => Object.assign(new EventEmitter(), {
      setTimeout() {},
      end(body) {
        const input = JSON.parse(body || "{}");
        if (input.method === "tools/call" && ++writes > 1) throw Error("Write replayed");
        if (input.method === "tools/call" && mode === "external-early") {
          this.writableFinished = false;
          this.emit("close");
          return;
        }
        const drop = opts.method === "DELETE" ? mode === "shutdown" : input.method === "tools/call" && mode !== "shutdown";
        const res = Object.assign(new EventEmitter(), {
          statusCode: drop && mode.startsWith("accepted") ? 202 : drop && mode.endsWith("refused") ? 403 : 200,
          headers: { "content-type": "application/json", "mcp-session-id": "s" },
          setEncoding() {}, resume() {}
        });
        receive(res);
        if (!drop) {
          const reply = opts.path === "/market/connect" ? { challenge: "x".repeat(43), token: "a".repeat(64) }
            : { id: input.id, result: { protocolVersion: "2025-06-18" } };
          res.emit("data", JSON.stringify(reply));
          res.emit("end");
        } else if (mode === "empty-batch") {
          res.emit("data", "[]");
          res.emit("end");
        } else if (mode === "external-refused" || mode === "accepted-end") {
          res.emit("end");
        } else if (mode === "partial") {
          res.emit("data", '{"id":7,');
          res.emit("error", new Error("aborted"));
        }
        res.emit("close");
      }
    });
    syncBuiltinESMExports();
    await import("./src/main/outsideAgents/market-bridge.mjs");
  `;
  const folder = mkdtempSync(join(tmpdir(), "bridge-"));
  const file = (name: string) => join(folder, name);
  writeFileSync(file("in"), JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "market_post" } }) + "\n");
  const stdio = [openSync(file("in"), "r"), openSync(file("out"), "w"), openSync(file("err"), "w")];
  try {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script, mode], {
      stdio, timeout: 3000,
      env: { AGENC_MARKET_BRIDGE_SOCKET: socket, AGENC_MARKET_BRIDGE_TOKEN: "a".repeat(64) },
    });
    expect(run.error).toBeUndefined();
    expect(run.status, readFileSync(file("err"), "utf8")).toBe(0);
    return readFileSync(file("out"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  } finally {
    stdio.forEach(closeSync);
    rmSync(folder, { recursive: true });
  }
}

it.each(["close", "partial", "external", "accepted", "accepted-end", "external-refused", "external-early", "empty-batch"])("answers once when Desktop stops during a %s reply", mode => {
  const answers = bridge(mode);
  expect(answers).toHaveLength(1);
  expect(answers[0].id).toBe(7);
  expect(answers[0].error?.message ?? answers[0].result.content[0].text).toBe(lost);
});

it("finishes a refused request even if the body never ends", () => {
  expect(bridge("refused")).toMatchObject([{ id: 7, error: { code: -32001 } }]);
});

it("finishes a closed DELETE without sending a second answer for end then close", () => {
  expect(bridge("shutdown")).toEqual([{ id: 7, result: { protocolVersion: "2025-06-18" } }]);
});
