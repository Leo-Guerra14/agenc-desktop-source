import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HistoryRow } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { HIDDEN_AMOUNT_LABEL, HIDDEN_IDENTIFIER_LABEL, MoneyHistory } from "./MoneyHistory.js";

const mockAmount = (lamports: string): Money => ({
  lamports,
  usdCents: Math.round((Number(lamports) / 1e9) * 15000),
});

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const solRow: HistoryRow = {
  signature: "5FakeSolSig1111111111111111111111111111111111",
  at: Date.UTC(2026, 11, 20, 15, 30, 0),
  account: "SolAccountMock11111111111111111111111111111",
  kind: "deposit",
  delta: "250000000",
  payerFee: "5000",
  externalSender: "CounterpartyWalletMock9999999999999999999999",
  jobId: "job-sol-fictional-001",
  failed: false,
};

const usdcRow = {
  signature: "4FakeUsdcSig222222222222222222222222222222222",
  at: Date.UTC(2026, 11, 21, 16, 45, 0),
  account: "UsdcAccountMock2222222222222222222222222222",
  kind: "settlement" as const,
  delta: "-5000",
  payerFee: "5000",
  tokenDelta: {
    lamports: "4250000",
    units: "4250000",
    mint: USDC_MINT,
    decimals: 6,
    usdCents: null,
  },
  usdcMovements: [
    {
      task: "TaskMockUsdc88888888888888888888888888888888",
      signature: "4FakeUsdcSig222222222222222222222222222222222",
      kind: "reward",
      amount: { lamports: "4250000", units: "4250000", mint: USDC_MINT, decimals: 6, usdCents: null },
      recipient: "RecipientWalletMock7777777777777777777777777",
      deferred: false,
    },
  ],
  failed: false,
};

const transferOut: HistoryRow = {
  signature: "3FakeTransferSig33333333333333333333333333333",
  at: Date.UTC(2026, 11, 22, 10, 0, 0),
  account: "MainBalanceMockAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  kind: "transfer",
  delta: "-100000000",
  payerFee: "5000",
  externalSender: null,
  failed: false,
};

const transferIn: HistoryRow = {
  signature: "3FakeTransferSig33333333333333333333333333333",
  at: Date.UTC(2026, 11, 22, 10, 0, 0),
  account: "AgentBalanceMockBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  kind: "transfer",
  delta: "100000000",
  payerFee: "0",
  externalSender: null,
  failed: false,
};

describe("MoneyHistory optional privacy view", () => {
  it("hides SOL and USDC amounts and counterparty identifiers in rows, expanded details, and gaps while keeping dates and event types", () => {
    const html = renderToStaticMarkup(
      createElement(MoneyHistory, {
        rows: [solRow, usdcRow as unknown as HistoryRow, transferOut, transferIn],
        gaps: [{ account: "GapAccountMockCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", message: "Partial history gap." }],
        next: {} as NonNullable<Parameters<typeof MoneyHistory>[0]["next"]>,
        amount: mockAmount,
        onReceipt: () => {},
        initialPrivacyView: true,
      }),
    );

    // Accessible toggle state & labels
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Show amounts and identifiers");
    expect(html).toContain(HIDDEN_AMOUNT_LABEL);
    expect(html).toContain(HIDDEN_IDENTIFIER_LABEL);
    expect(html).toContain('aria-label="View receipt (identifier hidden)"');

    // Event types and dates remain visible
    expect(html).toContain("Deposit");
    expect(html).toContain("Money in");
    expect(html).toContain("Reward");
    expect(html).toContain("Transfer between your balances");
    expect(html).toContain(new Date(solRow.at!).toLocaleString());
    expect(html).toContain(new Date(usdcRow.at).toLocaleString());
    expect(html).toContain("Older");

    // Amounts and counterparty/account identifiers are hidden everywhere (including details)
    expect(html).not.toContain("0.25 SOL");
    expect(html).not.toContain("$37.50");
    expect(html).not.toContain("4.25 USDC");
    expect(html).not.toContain("0.1 SOL");
    expect(html).not.toContain(solRow.account);
    expect(html).not.toContain(solRow.externalSender!);
    expect(html).not.toContain(solRow.jobId!);
    expect(html).not.toContain(solRow.signature);
    expect(html).not.toContain(usdcRow.account);
    expect(html).not.toContain(usdcRow.usdcMovements[0]!.recipient);
    expect(html).not.toContain(usdcRow.usdcMovements[0]!.task);
    expect(html).not.toContain(transferOut.account);
    expect(html).not.toContain(transferIn.account);
    expect(html).not.toContain("GapAccountMockCCCCCCCCCCCCCCCCCCCCCCCCCCCCC");
  });

  it("explicitly reveals exact SOL and USDC amounts and identifiers when privacy view is off", () => {
    const html = renderToStaticMarkup(
      createElement(MoneyHistory, {
        rows: [solRow, usdcRow as unknown as HistoryRow, transferOut, transferIn],
        gaps: [{ account: "GapAccountMockCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", message: "Partial history gap." }],
        amount: mockAmount,
        onReceipt: () => {},
        initialPrivacyView: false,
      }),
    );

    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Hide amounts and identifiers");
    expect(html).not.toContain(HIDDEN_AMOUNT_LABEL);
    expect(html).not.toContain(HIDDEN_IDENTIFIER_LABEL);

    // SOL and USDC amounts & identifiers are shown
    expect(html).toContain("4.25 USDC");
    expect(html).toContain(solRow.account);
    expect(html).toContain(solRow.externalSender!);
    expect(html).toContain(solRow.signature);
    expect(html).toContain(usdcRow.usdcMovements[0]!.recipient);
    expect(html).toContain(transferOut.account);
    expect(html).toContain(transferIn.account);
    expect(html).toContain("GapAccountMockCCCCCCCCCCCCCCCCCCCCCCCCCCCCC");
  });

  it("keeps privacy state local to MoneyHistory across paging/newly loaded rows and does not persist or touch quotes/approvals", () => {
    const source = readFileSync("src/renderer/src/components/market/MoneyHistory.tsx", "utf8");
    // Privacy state lives in MoneyHistory above keyed HistoryPage so paging and new rows stay covered
    const mhBlock = source.slice(source.indexOf("export function MoneyHistory"), source.indexOf("function HistoryPage"));
    expect(mhBlock).toContain("useState(props.initialPrivacyView ?? false)");
    expect(mhBlock).toContain("privacyView={privacyView}");
    // Never persists toggle to localStorage or IPC
    expect(source).not.toContain("localStorage");
    expect(source).not.toContain("sessionStorage");
    // Paging button calls wallet.moneyHistory and renders through the same hidden prop
    expect(source).toContain('window.agenc.marketCall("wallet.moneyHistory"');
    expect(source).toContain("hidden={hidden}");
  });
});
