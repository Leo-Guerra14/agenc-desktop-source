import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { MarketPane } from "./MarketPane.js";

const { panel } = vi.hoisted(() => ({ panel: vi.fn() }));
vi.mock("../../market.js", async load => ({ ...await load<typeof import("../../market.js")>(), useMarketPanel: panel }));
vi.mock("./MarketHome.js", () => ({ MarketHome: () => null }));
vi.mock("./MarketHire.js", () => ({ MarketHire: () => null, useServices: () => ({}) }));
vi.mock("./MarketJobs.js", () => ({ MarketJobs: () => null, isOpenJob: () => false }));
vi.mock("./WaitingForYou.js", () => ({ WaitingForYou: () => null }));

it("shows the send pause above Market, including with a stale balance, until the reset", () => {
  const message = "Payments and sends are paused until Dec 18, 1:00 AM CET (00:00 UTC). Wait or use your own RPC in Settings > Market.";
  function show(resetAt?: number, network = "mainnet", limited = true) {
    panel.mockReturnValue({
      host: { network, status: "ready", agencLimitReached: limited },
      data: { overview: { network, offline: true, main: { address: "fixture" }, agents: [], ...(resetAt && { sendPause: { resetAt, message } }) },
        buying: [], working: [], approvals: [], offerAsks: [], workAsks: [] },
      loadError: null,
    });
    return renderToStaticMarkup(createElement(MarketPane)).replaceAll("&gt;", ">");
  }
  for (const limited of [true, false]) {
    const html = show(Date.now() + 60_000, "mainnet", limited);
    expect(html).toContain(message);
    expect(html).toContain("Balances may be out of date.");
    expect(html).not.toContain(">Offline<");
  }
  expect(show(Date.now() - 1)).not.toContain(message);
  expect(show(Date.now() + 60_000, "sandbox")).not.toContain(message);
  expect(show(undefined, "mainnet", false)).toContain(">Offline<");
});
