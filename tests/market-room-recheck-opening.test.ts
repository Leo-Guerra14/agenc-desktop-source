import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, type MiniDom } from "./helpers/mini-dom.js";

// Settings asks for a check of the job room once per opening, when its Market section is first shown: each check the
// main process starts for it boots a virtual computer (0.1.35).

let dom: MiniDom;
let recheck: ReturnType<typeof vi.fn<() => Promise<unknown>>>;

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
  recheck = vi.fn(async () => ({}));
  dom.window.agenc = { platform: "darwin", marketRecheckRoom: recheck };
});
afterEach(() => vi.unstubAllGlobals());

/** Settings open on `section`, with the hook where the view has it. */
async function opened(section: string) {
  const { createRoot } = await import("react-dom/client");
  const { useRoomRecheck } = await import("../src/renderer/src/components/market/MarketSettings.js");
  const Opening = (props: { readonly section: string }): ReactNode => { useRoomRecheck(props.section === "market"); return null; };
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const show = async (next: string): Promise<void> => { await act(async () => { root.render(createElement(Opening, { section: next })); }); };
  await show(section);
  return { show, close: async () => { await act(async () => { root.unmount(); }); } };
}

it("asks once for each opening of Settings, and not before Market is shown in it", async () => {
  const first = await opened("general");
  expect(recheck).not.toHaveBeenCalled();
  for (const section of ["market", "market", "general", "market"]) await first.show(section);
  expect(recheck).toHaveBeenCalledTimes(1);
  await first.close();
  const second = await opened("market");
  expect(recheck).toHaveBeenCalledTimes(2);
  await second.close();
});

it("is quiet where the main process refuses or knows no such request", async () => {
  recheck.mockRejectedValueOnce(new Error("MARKET_UNTRUSTED"));
  await (await opened("market")).close();
  dom.window.agenc = { platform: "darwin" };
  await (await opened("market")).close();
  expect(recheck).toHaveBeenCalledTimes(1);
});
