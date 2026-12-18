import type { ChildHireView, ChildRoomGrant } from "../../../vendor/agenc-wallet/child-hire.js";
import type { Money } from "../../../vendor/agenc-wallet/types.js";

export const supplierRequest = { listing: "L".repeat(43), brief: "Write sample.txt", outputs: ["sample.txt"] };
const sol = (units: string, usdCents: number): Money => ({ mint: null, decimals: 9, units, lamports: units, usdCents });

/** The wallet keeps the quoted figures on the timeline as the child escrow changes. */
export function testSupplierView(
  grant: Pick<ChildRoomGrant, "parentTask" | "sellerAgentId">,
  phase: "approval" | "funded" | "imported",
): ChildHireView {
  const price = sol("20000001", 200), cap = sol("100000000", 1000);
  const listingTerms = { listingVersion: "1", operator: null, operatorFeeBps: 0 };
  const marketFee = { bps: 500, amount: sol("1000000", 10) };
  const payout = {
    ...listingTerms, price, operatorFee: sol("0", 0),
    marketplaceFeeBps: marketFee.bps, maximumMarketplaceFee: marketFee.amount,
    minimumSellerNet: sol("19000001", 190), minimumSellerNetIfOperatorCannotReceive: sol("19000001", 190),
  };
  const escrow = { reviewEndsAt: null, action: null, signature: null };
  const deadline = 1_700_000_600, reviewWindowSecs = 300;
  return {
    phase, purchaseKey: "key", sellerAgentId: grant.sellerAgentId, payer: "payer",
    parent: { ...escrow, jobId: "parent-job", task: grant.parentTask, status: "working", deadline: 1_700_003_600 },
    child: { ...escrow, jobId: "child-job", task: phase === "approval" ? null : "child",
      status: phase === "approval" ? "needs_approval" : "delivered", deadline },
    parentSellerNet: sol("190000000", 1900), supplier: "supplier", supplierAuthority: "authority", treasury: "treasury",
    policy: { allowedListings: [supplierRequest.listing], maxDebitLamports: cap.lamports,
      returnBeforeSecs: 600, reviewWindowSecs, sharing: "public-brief" },
    request: supplierRequest,
    quote: {
      id: "quote", jobId: "child-job", agentId: grant.sellerAgentId, agentName: "Seller", kind: "hire",
      request: supplierRequest.brief, price, marketFee, deposits: sol("9000000", 90), fees: sol("50000", 0.5),
      fromMain: sol("0", 0), total: sol("29000001", 290), createdAt: 1_700_000_000_000, expiresAt: 1_700_000_060_000,
      terms: { hire: payout, deadline, reviewWindowSecs, eligibility: null, listingDurationSecs: 600 },
      service: { ...listingTerms, listing: supplierRequest.listing, name: "Sample", provider: "supplier", price, marketFee,
        summary: null, description: null, category: null, tags: [], inputs: [], outputs: supplierRequest.outputs,
        terms: [], details: "ready", rating: null, ratingCount: 0, jobsDone: 0, paid: sol("0", 0),
        buyers: 0, record: "ready", offeredBy: null, deliverySecs: 600 },
    },
    payout, reviewReserve: sol("1000000", 10), maxDebit: sol("30000001", 300),
    dailyAvailable: sol("200000000", 2000), cap, cutoff: 1_700_003_000,
    importReceipt: phase === "imported" ? "receipt" : null,
  };
}
