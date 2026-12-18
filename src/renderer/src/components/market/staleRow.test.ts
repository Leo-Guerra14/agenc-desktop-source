import { describe, expect, it, vi } from "vitest";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { cancellationQuote, staleRowKey } from "./MarketJobs.js";

vi.mock("../../market.js", async (load) => ({ ...(await load<typeof import("../../market.js")>()), marketCall: vi.fn(async () => { throw new Error("no wallet"); }) }));

const row = (status: JobView["status"], canApprove: boolean, id = "job_1"): JobView =>
  ({ id, status, canApprove, updatedAt: 1 }) as unknown as JobView;

it.each(["starting", "waiting"] as const)("only offers a %s cancellation from the matching refreshed quote", status => {
  const listed = { ...row(status, false), role: "buying" as const, task: "task", canRefund: true };
  const refundQuote = "Returns 1.000000 USDC. Costs 0.000005 SOL.";
  const whole = { ...listed, refundQuote };
  expect(cancellationQuote(listed, whole, "whole")).toBe(refundQuote);
  expect(cancellationQuote(listed, listed, "whole")).toBeNull();
  expect(cancellationQuote(listed, { ...whole, refundQuote: " " }, "whole")).toBeNull();
  expect(cancellationQuote(listed, whole, "reading")).toBeNull();
  expect(cancellationQuote(listed, whole, { failed: "busy" })).toBeNull();
  expect(cancellationQuote(listed, { ...whole, task: "other" }, "whole")).toBeNull();
  expect(cancellationQuote(listed, { ...whole, status: "working" }, "whole")).toBeNull();
  expect(cancellationQuote(listed, { ...whole, canRefund: false }, "whole")).toBeNull();
});

describe("an opened job whose row is older than its whole read (0.1.31)", () => {
  it("names the difference when the whole job is delivered and the row still says changes asked", () => {
    const listed = row("changes_requested", false);
    const whole = row("delivered", true);
    expect(staleRowKey(listed, whole, "whole")).toBe("job_1 changes_requested>delivered false>true");
  });

  it("names a difference in the Accept button alone", () => {
    expect(staleRowKey(row("delivered", false), row("delivered", true), "whole")).toBe("job_1 delivered>delivered false>true");
  });

  it("gives the same key for the same difference, so the list is read once for it", () => {
    const first = staleRowKey(row("waiting", false), row("delivered", true), "whole");
    expect(staleRowKey(row("waiting", false), row("delivered", true), "whole")).toBe(first);
  });

  it("is null when the row agrees, when the whole job is not read yet, and for the row itself", () => {
    const listed = row("delivered", true);
    expect(staleRowKey(listed, row("delivered", true), "whole")).toBeNull();
    expect(staleRowKey(row("changes_requested", false), row("delivered", true), "reading")).toBeNull();
    expect(staleRowKey(row("changes_requested", false), row("delivered", true), { failed: "busy" })).toBeNull();
    expect(staleRowKey(listed, listed, "whole")).toBeNull();
    expect(staleRowKey(row("waiting", false, "job_1"), row("delivered", true, "job_2"), "whole")).toBeNull();
  });
});
