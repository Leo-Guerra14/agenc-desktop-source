import { expect, it, vi } from "vitest";
import type { DiscoveryPage, DiscoveryQuery } from "../src/vendor/agenc-wallet/discovery.js";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";
import { MarketError } from "../src/renderer/src/market.js";
import { readServiceWindow, refreshServiceRows } from "../src/renderer/src/components/market/discoveryPages.js";
import { parseDiscoveryPrice } from "../src/renderer/src/components/market/ServiceFilters.js";
import { spendAsk } from "../src/main/market/marketTools.js";

it("keeps a refreshed listing in its slot when a new match replaces a vanished row", () => {
  const row = (listing: string, name: string) => ({ listing, name } as ServiceView);
  const previous = [row("a", "A"), row("b", "B"), row("c", "C")];
  const fresh = [row("c", "New C"), row("d", "D"), row("b", "New B")];
  expect(refreshServiceRows(previous, fresh)).toEqual([fresh[1], fresh[2], fresh[0]]);
  expect(refreshServiceRows([], fresh)).toEqual(fresh);
  expect(refreshServiceRows(previous, [fresh[0]!])).toEqual([fresh[0]]);
});

it("keeps what was read about a service while its next read is still loading (0.1.35)", () => {
  const read = { listing: "a", name: "A", specHashHex: "w1", price: { lamports: "1", usdCents: 1 }, record: "ready", rating: 4.8, ratingCount: 12,
    jobsDone: 31, buyers: 19, offeredBy: { turnedDown: 1 }, details: "ready", summary: "Poems.", description: "Poems.", inputs: ["A topic"] } as unknown as ServiceView;
  const loading = { ...read, price: { lamports: "2", usdCents: 2 }, record: "loading", rating: null, ratingCount: 0, jobsDone: 0, buyers: 0, offeredBy: null,
    details: "loading", summary: null, description: null, inputs: [] } as unknown as ServiceView;
  // The price is the new one: only what is being read again stays as it was read.
  expect(refreshServiceRows([read], [loading])).toEqual([{ ...read, price: loading.price }]);
  // Other words of the provider are never shown as the ones this service commits to now.
  const [changed] = refreshServiceRows([read], [{ ...loading, specHashHex: "w2" }]);
  expect(changed).toMatchObject({ record: "ready", jobsDone: 31, details: "loading", description: null });
  // A newer read wins, also over a record that could not be read before.
  const newer = { ...read, jobsDone: 32 };
  expect(refreshServiceRows([read], [newer])).toEqual([newer]);
  expect(refreshServiceRows([{ ...loading, record: "unavailable" }], [newer])).toEqual([newer]);
});

it("refreshes all 801 rows on one cursor and retries only the refused page", async () => {
  const calls: number[] = [];
  let active = 0;
  let peak = 0;
  const read = async ({ offset = 0, cursor, tag }: DiscoveryQuery): Promise<DiscoveryPage> => {
    expect(tag).toBe("poetry");
    expect(cursor).toBe(offset ? "snapshot" : undefined);
    calls.push(offset);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (offset === 500 && calls.filter((page) => page === 500).length === 1) throw new MarketError("BUSY", "Try again.");
    return { services: Array.from({ length: Math.min(50, 801 - offset) }, (_, i) => ({ listing: String(offset + i) } as ServiceView)),
      total: 801, networkFee: { usdCents: 1, lamports: "100" }, cursor: "snapshot", discovery: "service-discovery-v1" };
  };
  const answer = await readServiceWindow({ tag: "poetry" }, 801, () => true, read);
  expect(peak).toBe(1);
  expect(answer.services.map((row) => row.listing)).toEqual(Array.from({ length: 801 }, (_, i) => String(i)));
  expect(calls).toHaveLength(18);
  expect(new Set(calls).size).toBe(17);
});

it("ends a failed refresh after three attempts with a retryable error", async () => {
  const read = vi.fn().mockRejectedValue(new MarketError("BUSY", "Busy."));
  await expect(readServiceWindow({}, 1, () => true, read)).rejects.toMatchObject({ code: "BUSY" });
  expect(read).toHaveBeenCalledTimes(3);
});

it("preserves sub-cent caps and distinguishes hire retries with different ceilings", () => {
  expect(parseDiscoveryPrice("0.005")).toBe(0.5);
  expect(parseDiscoveryPrice("0.199")).toBe(19.9);
  expect(parseDiscoveryPrice("0.199999999999999999999")).toBeNull();
  expect(spendAsk("market_hire", { max_price_usd: 0.199 })).not.toBe(spendAsk("market_hire", { max_price_usd: 0.20 }));
});
