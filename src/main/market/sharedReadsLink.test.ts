import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POLL_SECONDS, type PolicyView } from "./clientPolicy.js";
import { fileSwitch, SharedReadsLink, sharedReadsFile } from "./sharedReadsLink.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const dir = () => { const made = mkdtempSync(path.join(tmpdir(), "shared-reads-")); dirs.push(made); return made; };

function harness(over: { offered?: boolean; baseUrl?: string | null; on?: boolean; agenc?: boolean } = {}) {
  const view = (offered: boolean, baseUrl: string | null): PolicyView => ({
    seconds: DEFAULT_POLL_SECONDS, backgroundPolling: true, sharedReads: { enabled: offered, baseUrl }, slower: false,
  });
  let current = view(over.offered ?? true, over.baseUrl ?? null);
  const listeners = new Set<(v: PolicyView) => void>();
  let on = over.on ?? true;
  let agenc = over.agenc ?? true;
  const link = new SharedReadsLink({
    policy: { view: () => current, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } },
    switch: { enabled: () => on, set: (v) => { on = v; } },
    onAgencConnection: () => agenc,
  });
  const sent: Array<{ enabled: boolean; baseUrl: string | null }> = [];
  let failing = false;
  const call = async (_m: "shared.set", params: { enabled: boolean; baseUrl: string | null }) => {
    if (failing) throw new Error("unknown method");
    sent.push(params);
    return { ok: true as const, result: params };
  };
  return {
    link, sent, call,
    offer: (offered: boolean, baseUrl: string | null = null) => { current = view(offered, baseUrl); for (const l of listeners) l(current); },
    setAgenc: (v: boolean) => { agenc = v; },
    fail: (v: boolean) => { failing = v; },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("shared reads reach the wallet only when the server offers them and the person agrees", () => {
  it("tells a new wallet at once", async () => {
    const h = harness({ baseUrl: "https://marketplace.agenc.tech" });
    h.link.attach(h.call);
    await settle();
    expect(h.sent).toEqual([{ enabled: true, baseUrl: "https://marketplace.agenc.tech" }]);
  });

  it("says off when the person turned it off, and on again when they turn it back on", async () => {
    const h = harness();
    h.link.attach(h.call);
    await settle();
    h.link.setEnabled(false);
    await settle();
    h.link.setEnabled(true);
    await settle();
    expect(h.sent.map((s) => s.enabled)).toEqual([true, false, true]);
  });

  it("follows the server's offer both ways and does not repeat an answer the wallet has", async () => {
    const h = harness({ offered: false });
    h.link.attach(h.call);
    await settle();
    h.offer(true);
    await settle();
    h.offer(true);
    await settle();
    h.offer(false);
    await settle();
    expect(h.sent.map((s) => s.enabled)).toEqual([false, true, false]);
  });

  it("is off on the person's own Solana connection, whatever the policy says", async () => {
    const h = harness({ agenc: false });
    expect(h.link.desired()).toEqual({ enabled: false, baseUrl: null });
    expect(h.link.state()).toEqual({ enabled: true, offered: false });
  });

  it("retries a resolved refusal with backoff and remembers only the first success", async () => {
    vi.useFakeTimers();
    const h = harness();
    const call = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: "NETWORK" } })
      .mockResolvedValueOnce({ ok: false, error: { code: "INTERNAL", retryable: true } })
      .mockResolvedValue({ ok: true });
    h.link.attach(call);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(3);
    h.offer(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(call).toHaveBeenCalledTimes(3);
    h.link.stop();
  });

  it("bounds retries and cancels them on a new setting or disconnection", async () => {
    vi.useFakeTimers();
    const h = harness();
    const call = vi.fn().mockResolvedValue({ ok: false, error: { code: "NETWORK" } });
    h.link.attach(call);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(call).toHaveBeenCalledTimes(4);
    h.link.setEnabled(false);
    await vi.advanceTimersByTimeAsync(100);
    h.link.setEnabled(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(call).toHaveBeenCalledTimes(6);
    h.link.detach();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(call).toHaveBeenCalledTimes(6);
    h.link.attach(call.mockResolvedValue({ ok: false, error: { code: "UNSUPPORTED", retryable: false } }));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(call).toHaveBeenCalledTimes(7);
    h.link.stop();
  });

  it("sends the latest setting after a slow write and ignores replies from a detached wallet", async () => {
    vi.useFakeTimers();
    const h = harness();
    let finish!: (value: { ok: boolean }) => void;
    const slow = () => new Promise(resolve => { finish = resolve; });
    const first = vi.fn().mockImplementationOnce(slow).mockImplementationOnce(slow);
    h.link.attach(first);
    h.link.setEnabled(false);
    expect(first).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(first).toHaveBeenLastCalledWith("shared.set", { enabled: false, baseUrl: null });
    const next = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: "NETWORK" } }).mockResolvedValue({ ok: true });
    h.link.attach(next);
    finish({ ok: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(next).toHaveBeenCalledTimes(2);
    h.link.stop();
  });

  it("backs off a rejected call even if the same policy arrives again", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.fail(true);
    h.link.attach(h.call);
    await vi.advanceTimersByTimeAsync(0);
    h.fail(false);
    h.offer(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sent).toHaveLength(1);
  });

  it("tells a restarted wallet again", async () => {
    const h = harness();
    h.link.attach(h.call);
    await settle();
    h.link.detach();
    h.link.attach(h.call);
    await settle();
    expect(h.sent).toHaveLength(2);
  });

  it("sends nothing after it is stopped", async () => {
    const h = harness();
    h.link.attach(h.call);
    await settle();
    h.link.stop();
    h.offer(false);
    await settle();
    expect(h.sent).toHaveLength(1);
  });
});

describe("the person's switch is kept in the profile", () => {
  it("is on by default, keeps off, and survives a restart", () => {
    const file = sharedReadsFile(dir());
    expect(fileSwitch(file).enabled()).toBe(true);
    const first = fileSwitch(file);
    first.set(false);
    expect(first.enabled()).toBe(false);
    expect(fileSwitch(file).enabled()).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ enabled: false });
    first.set(true);
    expect(fileSwitch(file).enabled()).toBe(true);
  });

  it("reads a damaged file as the default", () => {
    const file = sharedReadsFile(dir());
    writeFileSync(file, "{not json");
    expect(fileSwitch(file).enabled()).toBe(true);
  });
});
