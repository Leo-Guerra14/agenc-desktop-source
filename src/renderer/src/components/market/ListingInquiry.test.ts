import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom } from "../../../../../tests/helpers/mini-dom.js";
import * as exchange from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { ListingInquiry } from "./ListingInquiry.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([true, false, null])("only a current heartbeat can open or close inquiries (%s)", async inquiries => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const { document } = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const issued = Date.now();
  const identity = { listing: "listing", version: "1", provider: "seller" };
  const view: exchange.ListingExchangeView = {
    identity, threads: [],
    heartbeat: inquiries === null ? null : { signature: "fixture", message: {
      ...identity, kind: "availability", issued, expires: issued + exchange.HEARTBEAT_TTL,
      roomChecked: issued, startSeconds: 30, inquiries,
    } },
  };
  // Supply a verified fixture and let the shipped availabilityView age the heartbeat.
  vi.spyOn(exchange, "verifiedExchange").mockResolvedValue(view);
  const client = { read: async () => view, post: vi.fn() };
  const closed = "The provider is not taking new inquiries.";
  try {
    await act(async () => root.render(createElement(ListingInquiry, { identity, address: "buyer", client })));
    expect(document.body.textContent.includes(closed)).toBe(inquiries === false);
    expect(document.body.textContent.includes("Send public question")).toBe(inquiries === true);
    await act(async () => { await vi.advanceTimersByTimeAsync(148_000); });
    expect(document.body.textContent).toContain("Availability unknown");
    if (inquiries !== null) expect(document.body.textContent).toContain("Heartbeat 148s ago");
    expect(document.body.textContent).not.toContain(closed);
    expect(document.body.textContent).not.toContain("Send public question");
    expect(client.post).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
