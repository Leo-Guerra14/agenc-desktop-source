import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/components/Composer.js";
import { PermissionDialog } from "../src/components/PermissionDialog.js";
import { Transcript } from "../src/components/Transcript.js";

afterEach(() => vi.unstubAllGlobals());
for (const timeline of [false, true]) {
  it("uses the Desktop composer without native menus, timeline " + timeline, () => {
    vi.stubGlobal("window", { location: { search: "" }, agenc: { platform: "browser", timeline } });
    const markup = renderToStaticMarkup(createElement(Composer, {
      running: false, disabled: false, onSend: () => true, onStop: () => {},
      projectOnly: { model: "Fixture model", files: async () => [] },
    }));
    expect(markup).toContain("Fixture model");
    expect(markup).toContain('aria-label="Project files"');
    expect(markup).toContain('aria-label="Send message"');
    expect(markup).not.toMatch(/Add files|Attach file|Start Whisper|Permission mode/);
  });
  it("shows links as text with no native previews, timeline " + timeline, () => {
    vi.stubGlobal("window", { location: { search: "" }, agenc: { platform: "browser", timeline } });
    const markup = renderToStaticMarkup(createElement(Transcript, {
      timeline, textOnly: true, streaming: false,
      items: [{ id: "answer", kind: "assistant", text: "See [docs](https://example.test/)." }],
    }));
    expect(markup).toContain("docs");
    expect(markup).not.toMatch(/href="https:|Open in browser/);
  });
}
it("presents the app's single decision without a session grant", () => {
  const markup = renderToStaticMarkup(createElement(PermissionDialog, {
    inline: true, onceOnly: true, onRespond: () => {},
    permission: { pendingId: "p", requestId: "r", sessionId: "conv-test", toolName: "exec_command",
      permissions: ["write"], input: { cmd: "echo test" } },
  }));
  expect(markup).toContain("Allow once");
  expect(markup).toContain("Deny");
  expect(markup.match(/data-permission-choice=/g)).toHaveLength(2);
});

it("reuses Desktop's projection for a streamed reply and a stopped turn", async () => {
  const { project, emptyChat } = await import("./chat.js");
  const { materializeTranscript, isTurnBusy } = await import("../src/sessionProjection.js");
  let chat = project(emptyChat(), { kind: "submitted", id: "c", operationId: "op", text: "Hello" });
  for (const delta of ["Working ", "now"]) {
    chat = project(chat, { kind: "event", event: { type: "text_delta", delta, turnId: "t" } });
  }
  expect(isTurnBusy(chat.projection.turn)).toBe(true);
  chat = project(chat, { kind: "event", event: { type: "message_committed", text: "Working now", turnId: "t" } });
  chat = project(chat, { kind: "finished", code: 0 });
  const messages = materializeTranscript(chat.projection).filter(row => row.kind === "user" || row.kind === "assistant");
  expect(messages.map(row => row.text)).toEqual(["Hello", "Working now"]);
  chat = project(chat, { kind: "submitted", id: "c", operationId: "next", text: "Wait" });
  chat = project(chat, { kind: "finished", code: 130 });
  expect(isTurnBusy(chat.projection.turn)).toBe(false);
});

it("retires a turn when Core ends before the next submission", async () => {
  const { project, emptyChat } = await import("./chat.js");
  let chat = project(emptyChat(), { kind: "submitted", id: "c", operationId: "old", text: "Hello" });
  chat = project(chat, { kind: "core", status: "stopped" });
  chat = project(chat, { kind: "submitted", id: "c", operationId: "new", text: "After restart" });
  expect(chat.projection.turn.operationId).toBe("new");
});

it("sends a decision only over the current page connection", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value) });
  let writer: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
  const put = (event: unknown) => writer.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
  const fetcher = vi.fn(async (path: string, init: RequestInit) => {
    expect(init).toMatchObject({ method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error" });
    if (path === "/api/pair") return Response.json({ proof: "origin-secret" });
    if (path === "/api/connect") return new Response(stream);
    expect(path).toBe("/api/decide");
    expect(init.headers).toMatchObject({ "x-agenc-proof": "origin-secret", "x-agenc-page": "current" });
    return Response.json(null);
  });
  vi.stubGlobal("fetch", fetcher);
  const { bridge, connect, installBrowserBridge } = await import("./bridge.js");
  installBrowserBridge();
  expect(Object.keys(window.agenc).sort()).toEqual(["clipboardWrite", "platform", "timeline"]);
  const status = vi.fn();
  const reading = connect("a".repeat(43), false, status, vi.fn());
  put({ kind: "connected", lease: "current" });
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith("connected"));
  const input = { pendingId: "p".repeat(43), allow: false };
  await bridge.decide(input);
  put({ kind: "replaced" });
  await reading;
  expect(status).toHaveBeenLastCalledWith("replaced");
  await expect(bridge.decide(input)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect([...values.values()]).toEqual(["origin-secret"]);
});

it("ignores an old reader that finishes after reconnection", async () => {
  vi.stubGlobal("window", { addEventListener: () => {} });
  const { connect } = await import("./bridge.js");
  const sources: ReadableStreamDefaultController<Uint8Array>[] = [];
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) { sources.push(controller); },
  })));
  const old = vi.fn(), next = vi.fn();
  const first = connect("", false, old, vi.fn());
  const write = (index: number, kind: string) => sources[index]!.enqueue(
    new TextEncoder().encode(JSON.stringify({ kind, lease: String(index) }) + "\n"));
  write(0, "connected");
  await vi.waitFor(() => expect(old).toHaveBeenLastCalledWith("connected"));
  const second = connect("", true, next, vi.fn());
  write(1, "connected");
  await vi.waitFor(() => expect(next).toHaveBeenLastCalledWith("connected"));
  write(0, "replaced");
  await first;
  sources[1]!.close();
  await second;
  expect(old).not.toHaveBeenCalledWith("replaced");
});
