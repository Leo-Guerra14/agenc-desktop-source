import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchWindowVisibility } from "../../main/windowChrome.js";
import { marketPresence, startMarketPresence, watchMarketScreen } from "./marketPresence.js";

const sent: Array<[boolean, boolean]> = [];
let nativeVisible = true;

/** The two globals the module reads, as a plain event target each (the suite runs in node). */
function makeWindow() {
  const target = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: "visible" });
  Object.assign(globalThis, { window: Object.assign(target, {}), document: doc });
  return target as EventTarget & { agenc?: unknown };
}
let window: ReturnType<typeof makeWindow>;

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  nativeVisible = true;
  window = makeWindow();
  (window as unknown as { agenc: unknown }).agenc = {
    windowVisible: () => nativeVisible,
    onWindowVisibility: (listener: () => void) => {
      window.addEventListener("nativeVisibility", listener);
      return () => window.removeEventListener("nativeVisibility", listener);
    },
    marketPresence: async (visible: boolean, looking: boolean) => { sent.push([visible, looking]); },
  };
});
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(globalThis, "window"); Reflect.deleteProperty(globalThis, "document"); });

function nativeWindow(platform: NodeJS.Platform) {
  nativeVisible = false;
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(), shown: true, minimized: false,
    isVisible: (): boolean => win.shown,
    isMinimized: (): boolean => win.minimized,
    isDestroyed: () => false,
  });
  watchWindowVisibility(win as unknown as BrowserWindow, platform, (visible) => {
    if (nativeVisible === visible) return;
    nativeVisible = visible;
    window.dispatchEvent(new Event("nativeVisibility"));
  });
  return win;
}

describe("market presence", () => {
  it("immediately reports an open Market in an already visible Linux window without a show event", () => {
    const win = nativeWindow("linux");
    win.webContents.emit("dom-ready");
    const unwatch = watchMarketScreen();
    const stop = startMarketPresence();
    expect(sent).toEqual([[true, true]]);
    unwatch();
    stop();
  });

  it("skips a 100 ms visibility blip and waits 250 ms for a lasting change after the first report", async () => {
    nativeVisible = false;
    const unwatch = watchMarketScreen();
    const stop = startMarketPresence();
    try {
      expect(sent).toEqual([[false, false]]);
      nativeVisible = true;
      window.dispatchEvent(new Event("nativeVisibility"));
      await vi.advanceTimersByTimeAsync(100);
      nativeVisible = false;
      window.dispatchEvent(new Event("nativeVisibility"));
      await vi.advanceTimersByTimeAsync(250);
      expect(sent).toEqual([[false, false]]);
      nativeVisible = true;
      window.dispatchEvent(new Event("nativeVisibility"));
      await vi.advanceTimersByTimeAsync(249);
      expect(sent).toEqual([[false, false]]);
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toEqual([[false, false], [true, true]]);
    } finally {
      unwatch();
      stop();
    }
  });

  it("recovers a missed Linux show on focus and respects blur, page visibility and minimize", async () => {
    const win = nativeWindow("linux");
    win.shown = false;
    win.webContents.emit("dom-ready");
    const stop = startMarketPresence();
    const unwatch = watchMarketScreen();
    win.shown = true;
    win.emit("focus");
    win.emit("blur"); // Still on screen.
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toEqual([[false, false], [true, true]]);
    Object.assign(document, { hidden: true, visibilityState: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(300);
    expect(sent.at(-1)).toEqual([false, false]);
    Object.assign(document, { hidden: false, visibilityState: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(250);
    expect(sent.at(-1)).toEqual([true, true]);
    win.minimized = true;
    win.emit("minimize");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent.at(-1)).toEqual([false, false]);
    win.emit("restore");
    expect(marketPresence().looking).toBe(false);
    win.minimized = false;
    await vi.advanceTimersByTimeAsync(250);
    expect(sent.at(-1)).toEqual([true, true]);
    win.emit("restore");
    win.emit("hide");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent.at(-1)).toEqual([false, false]);
    unwatch();
    stop();
  });

  it("keeps a covered Mac window hidden across focus and renderer reload", () => {
    const win = nativeWindow("darwin");
    win.emit("show");
    expect(marketPresence().visible).toBe(true);
    win.emit("hide");
    win.emit("focus");
    win.webContents.emit("dom-ready");
    expect(marketPresence().visible).toBe(false);
  });

  it("says looking only while a Market screen is mounted in a visible window", async () => {
    const stop = startMarketPresence(10);
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, false]);
    const unwatch = watchMarketScreen();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, true]);
    nativeVisible = false;
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([false, false]);
    nativeVisible = true;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, true]);
    unwatch();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, false]);
    stop();
  });

  it("sends nothing when nothing changed, and folds a burst into one message", async () => {
    const stop = startMarketPresence(10);
    await vi.advanceTimersByTimeAsync(20);
    const before = sent.length;
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.length).toBe(before);
    const a = watchMarketScreen();
    const b = watchMarketScreen();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.length).toBe(before + 1);
    a();
    await vi.advanceTimersByTimeAsync(20);
    expect(marketPresence().looking).toBe(true);
    b();
    stop();
  });

  it("a screen that closes twice counts once", () => {
    const stop = watchMarketScreen();
    stop();
    stop();
    expect(marketPresence().looking).toBe(false);
  });
});
