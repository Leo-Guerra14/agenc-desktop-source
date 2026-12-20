import { afterEach, expect, it, vi } from "vitest";
import { purchaseJournal } from "../src/renderer/src/components/market/purchaseJournal.js";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { marketCall } from "../src/renderer/src/market.js";

vi.mock("../src/renderer/src/market.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/renderer/src/market.js")>(), marketCall: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); });

it("reopens a funded approval whose reply was lost and reads its outcome before another purchase", async () => {
  installDraftDB();
  const form = () => purchaseJournal("sandbox:buyer");
  await form().save("hire:a", undefined, { at: Date.now(), revision: "v1", fields: {
    request: "One poem", criteria: "", date: "", reviewUnit: "86400", reviewText: "1", agentId: "buyer",
  } });
  const id = "approved-id";
  vi.mocked(marketCall).mockImplementationOnce(async (method, params) => {
    expect((await form().read()).pending?.id).toBe(id);
    expect([method, params]).toEqual(["approvals.decide", { approvalId: id, approve: true }]);
    throw new Error("Reply lost after funding");
  });
  await expect(form().confirm(id, "hire:a", "v1")).rejects.toThrow("Reply lost");
  const reopened = form();
  await expect(reopened.confirm("new-quote", "hire:a", "v1")).rejects.toThrow("previous purchase");
  vi.mocked(marketCall).mockResolvedValueOnce({ status: "approved", job: { id: "original-job" } } as never);
  expect(await reopened.outcome(id)).toMatchObject({ status: "approved", job: { id: "original-job" } });
  expect(vi.mocked(marketCall).mock.calls.map(([name]) => name)).toEqual(["approvals.decide", "approvals.outcome"]);
  await reopened.clear(id);
  expect((await form().read()).pending).toBeNull();
  expect((await reopened.read()).drafts).toEqual({});
});
