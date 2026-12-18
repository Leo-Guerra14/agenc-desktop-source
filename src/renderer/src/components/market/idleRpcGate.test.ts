import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { createMockMarket } from "../../devMockMarket.js";
import { forgetMarketPanel, PANEL_READ_MS, useMarketPanel } from "../../market.js";
import { PERSON_READ_GAP_MS } from "../../readGate.js";
import { followEarning } from "./earningFollow.js";

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const pending = { pending: true } as never;

describe("the earning row while the window is hidden (0.1.28)", () => {
  it("reads nothing on its timer while hidden and once when the window is shown", async () => {
    vi.useFakeTimers();
    let visible = true;
    let shownNow: (() => void) | undefined;
    const read = vi.fn(async () => pending);
    const follower = followEarning({
      read, show: () => {}, unreadable: () => {}, everyMs: 5_000,
      visible: () => visible,
      onShown: (listener) => { shownNow = listener; return () => { shownNow = undefined; }; },
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = read.mock.calls.length;
    follower.seen(pending);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read.mock.calls.length).toBe(first + 1);
    visible = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read.mock.calls.length).toBe(first + 1);
    visible = true;
    shownNow?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(read.mock.calls.length).toBe(first + 2);
    follower.stop();
    expect(shownNow).toBeUndefined();
  });
});

describe("window shown helper", () => {
  it("calls back for focus and for a visible page, not for a hidden one", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const add = (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); };
    const del = (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); };
    const fire = (type: string) => listeners.get(type)?.forEach((fn) => fn());
    const doc = { hidden: false, visibilityState: "visible", addEventListener: add, removeEventListener: del };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { addEventListener: add, removeEventListener: del, agenc: undefined });
    const { onWindowShown } = await import("../../windowVisibility.js");
    const listener = vi.fn();
    const off = onWindowShown(listener);
    fire("focus");
    expect(listener).toHaveBeenCalledTimes(1);
    doc.hidden = true; doc.visibilityState = "hidden";
    fire("visibilitychange");
    fire("focus");
    expect(listener).toHaveBeenCalledTimes(1);
    doc.hidden = false; doc.visibilityState = "visible";
    fire("visibilitychange");
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    fire("focus");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("Market panel reads (0.1.28)", () => {
  let root: Root | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    forgetMarketPanel();
  });

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  async function openPanel(backgroundPolling = true) {
    vi.useFakeTimers();
    const dom = installMiniDom();
    const hasFocus = vi.fn(() => true);
    Object.assign(dom.document, { hasFocus });
    const market = createMockMarket();
    const marketCall = vi.fn(market.marketCall);
    const onMarketEvent = vi.fn(market.onMarketEvent);
    dom.window.agenc = {
      ...market, marketCall, onMarketEvent,
      marketState: async (start: boolean) => ({ ...await market.marketState(start), backgroundPolling }),
    };
    let refresh!: () => void;
    function Panel() {
      refresh = useMarketPanel().refresh;
      return null;
    }
    const { createRoot } = await import("react-dom/client");
    const container = dom.document.body.appendChild(dom.document.createElement("div"));
    root = createRoot(container as unknown as Element);
    await act(async () => { root!.render(createElement(Panel)); });
    const requests = (method: string) => marketCall.mock.calls
      .filter(([name]) => name === method).map(([, params]) => params);
    return { dom, hasFocus, marketCall, requests, refresh, emit: onMarketEvent.mock.calls[0]![0] };
  }

  it.each([
    { rest: "hidden", backgroundPolling: true },
    { rest: "unfocused", backgroundPolling: false },
  ])("the Market panel timer sleeps while $rest and reads once when shown", async ({ rest, backgroundPolling }) => {
    const { dom, hasFocus, marketCall, requests } = await openPanel(backgroundPolling);
    expect(requests("overview")).toStrictEqual([{ fresh: true }]);
    marketCall.mockClear();
    await act(async () => {
      if (rest === "hidden") {
        Object.assign(dom.document, { hidden: true });
        dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
      } else {
        // With background polling off, the already armed timer must also check focus.
        hasFocus.mockReturnValue(false);
        dom.window.dispatchEvent(new MiniEvent("blur"));
      }
    });
    await advance(5 * PANEL_READ_MS);
    expect(marketCall).not.toHaveBeenCalled();

    await act(async () => {
      hasFocus.mockReturnValue(true);
      Object.assign(dom.document, { hidden: false });
      if (rest === "hidden") dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
      else dom.window.dispatchEvent(new MiniEvent("focus"));
    });
    expect(requests("overview")).toStrictEqual([{ fresh: true }]);
    // Focus following a show must not cause another read.
    await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
    await advance(PANEL_READ_MS - 1);
    expect(requests("overview")).toStrictEqual([{ fresh: true }]);
    expect(requests("jobs.list")).toHaveLength(2);
    await advance(1);
    expect(requests("overview")).toStrictEqual([{ fresh: true }, {}]);
  });

  it("asks for fresh figures on open and Refresh but never on a timer", async () => {
    const { requests, refresh, emit } = await openPanel();
    expect(requests("overview")).toStrictEqual([{ fresh: true }]);
    await advance(2 * PANEL_READ_MS);
    expect(requests("overview")).toStrictEqual([{ fresh: true }, {}, {}]);
    await act(async () => { refresh(); });
    expect(requests("overview")).toStrictEqual([{ fresh: true }, {}, {}, { fresh: true }]);
    // An approval brings the next timed read forward without forcing balances.
    await act(async () => { emit({ type: "approval", approvalId: "approval_1" }); });
    await advance(PERSON_READ_GAP_MS);
    expect(requests("overview")).toStrictEqual([{ fresh: true }, {}, {}, { fresh: true }, {}]);
  });
});

describe("Market timers are gated on the window (source contract)", () => {
  it("Settings > Market has no interval and reads on events and shown", () => {
    const text = source("./ServiceNeedsMoney.tsx");
    const live = text.slice(text.indexOf("export function ServiceNeedsMoneyLive"));
    expect(live).not.toMatch(/setInterval/);
    expect(live).toMatch(/onMarketEvent/);
    expect(live).toMatch(/onWindowShown/);
    expect(live).toMatch(/isWindowVisible\(\)/);
  });
  it("About names its two buttons apart and labels them", () => {
    const text = source("../SettingsView.tsx");
    expect(text).not.toMatch(/Open GitHub/);
    expect(text).toMatch(/aria-label="Open the AgenC Core repository on GitHub"[\s\S]{0,120}Open Core/);
    expect(text).toMatch(/aria-label="Open the AgenC Desktop source repository on GitHub"[\s\S]{0,120}Open source/);
  });
  it("Settings > Market asks for fresh figures on open, Refresh and return", () => {
    const note = source("./ServiceNeedsMoney.tsx");
    expect(note).toMatch(/marketCall\("overview", fresh \? \{ fresh: true \} : \{\}\)/);
    expect(note).toMatch(/read\(true\);\s*return \(\) =>/);
    expect(note).toMatch(/stale = false; read\(true\)/);
  });
});
