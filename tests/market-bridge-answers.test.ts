import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// Use the shipped framing on both sides. A notification can accompany the answer.
// An earlier result, duplicated event or partial error cannot answer this call.
const answer = { jsonrpc: "2.0", id: 0, result: { content: [] } };
const event = { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "test", progress: 1 } };
async function ask(external: boolean, type: string, body: string, status = 200, leaveOpen = false) {
  const dir = mkdtempSync(join(tmpdir(), "replies-"));
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\agenc-market-" + crypto.randomUUID().replaceAll("-", "") : join(dir, "s");
  const token = "b".repeat(64);
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    if (req.method === "DELETE") return res.end();
    if (req.url === "/market/connect") return res.end(JSON.stringify(req.method === "GET" ? { challenge: "x".repeat(43) } : { token }));
    const message = JSON.parse(payload);
    if (message.method === "initialize") {
      res.setHeader("mcp-session-id", "test");
      return res.end(JSON.stringify({ id: message.id, result: { protocolVersion: "2025-06-18" } }));
    }
    if (!("id" in message)) return res.writeHead(202).end();
    calls.push(message.params.name);
    res.writeHead(status, { "Content-Type": type });
    if (leaveOpen) res.write(body);
    else res.end(body);
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    const args = ["src/main/outsideAgents/market-bridge.mjs"];
    if (external) {
      mkdirSync(join(dir, "market-connect"), { mode: 0o700 });
      writeFileSync(join(dir, "market-connect", "desktop.json"), JSON.stringify({ socket }), { mode: 0o600 });
      const key = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
      writeFileSync(join(dir, "fixture"), JSON.stringify({ key }), { mode: 0o600 });
      args.push("--agent", "codex", "--desktop-data", dir, "--credential", join(dir, "fixture"));
    }
    const run = promisify(execFile)(process.execPath, args, { timeout: 4000, killSignal: "SIGKILL",
      env: { AGENC_MARKET_BRIDGE_SOCKET: socket, AGENC_MARKET_BRIDGE_TOKEN: token }, maxBuffer: 2 ** 21 });
    run.child.stdin!.end(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "market_hire" } }) + "\n");
    const { stdout } = await run;
    expect(calls).toEqual(["market_hire"]);
    return stdout.trim().split("\n");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

it.each([false, true])("answers one write once across JSON batches and repeated events (external %s)", async external => {
  const entries = [event, { ...answer, id: "0" }, answer, answer];
  const events = entries.map(value => "data: " + JSON.stringify(value) + "\r\n\r\n").join("");
  const first = await ask(external, "application/json", JSON.stringify(entries));
  const second = await ask(external, "text/event-stream", events);
  const last = await ask(external, "application/json", '{"jsonrpc":"2.0","id":0}');
  expect.soft(first.map(line => JSON.parse(line))).toEqual([event, answer]);
  expect.soft(second.map(line => JSON.parse(line))).toEqual([event, answer]);
  expect(last).toHaveLength(1);
  expect(last[0]).toContain("may have gone through");
});

it("warns about an uncertain write on a complete refusal in either transport", async () => {
  for (const outside of [true, false]) {
    const lines = await ask(outside, "application/json", "", 403);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("may have gone through");
  }
});

it("flushes the complete answer down the pipe when the caller closes input", async () => {
  const payload = JSON.stringify({ ...answer, result: { text: "a".repeat(900_000) } });
  const lines = await ask(false, "application/json", payload);
  expect(lines).toHaveLength(1);
  expect(lines[0]?.length).toBe(payload.length);
});


it.each([false, true])("finishes on the matching event even if the stream stays open (external %s)", async outside => {
  const events = [event, answer].map(value => "data: " + JSON.stringify(value) + "\n\n").join("");
  const lines = await ask(outside, "text/event-stream", events, 200, true);
  expect(lines.map(line => JSON.parse(line))).toEqual([event, answer]);
}, 6000);
