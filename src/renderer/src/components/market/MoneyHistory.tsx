import { useState, type ReactNode } from "react";
import { receiptAmount, usdcUnits } from "../../../../shared/market.js";
import { exactAmount } from "../../../../vendor/agenc-wallet/format.js";
import type { HistoryRow, MoneyMethods } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { Dollars } from "./DollarsFirst.js";

export const HIDDEN_AMOUNT_LABEL = "Amount hidden";
export const HIDDEN_IDENTIFIER_LABEL = "Identifier hidden";

/** A history row's kind in plain words. */
const KIND_WORDS: Record<HistoryRow["kind"] | "credit" | "collection", string> = {
  credit: "USDC credit", collection: "USDC collection",
  deposit: "Deposit", fee: "Network fee", refund: "Refund", rent: "Deposits collected", transfer: "Transfer",
  settlement: "Job paid", "job funding": "Job funded", "job check": "Job check", "job update": "Job update",
  rating: "Rating", "stake return": "Stake returned", "service setup": "Service setup", other: "Other change",
  registration: "Agent registration", "job claim": "Job claim", "job delivery": "Job delivery", "job release": "Job given back",
  dispute: "Dispute bond and deposit",
  // rt16-b 5: a turn-down read "Job update"; Lately says "You turned down".
  "turn-down": "Turn-down",
};

function movement(row: HistoryRow): string {
  return row.tokenDelta?.units ?? row.tokenDelta?.lamports ?? row.delta;
}

function oppositeSides(a: HistoryRow, b: HistoryRow): boolean {
  if (!a.tokenDelta && !b.tokenDelta) return a.delta.startsWith("-") !== b.delta.startsWith("-");
  // Fees and account rent can make the SOL change negative on either side.
  const units = usdcUnits(a.tokenDelta);
  return units !== null && units !== 0n && usdcUnits(b.tokenDelta) === -units;
}

/**
 * One transfer between the person's own balances is one row (rt8-b: an unnamed Money out and
 * Money in pair in the same second): the two sides of one receipt, out and in, become one entry.
 */
export function joinTransfers(rows: readonly HistoryRow[]): (HistoryRow | { pair: [HistoryRow, HistoryRow] })[] {
  const out: (HistoryRow | { pair: [HistoryRow, HistoryRow] })[] = [];
  const used = new Set<HistoryRow>();
  for (const row of rows) {
    if (used.has(row)) continue;
    const other = row.kind === "transfer" && !row.failed ? rows.find((next) => next !== row && !used.has(next) && next.signature === row.signature
      && next.kind === "transfer" && !next.failed && next.account !== row.account && oppositeSides(row, next)) : undefined;
    if (other === undefined) { out.push(row); continue; }
    used.add(row); used.add(other);
    out.push({ pair: movement(row).startsWith("-") ? [row, other] : [other, row] });
  }
  return out;
}

/** Optional on receipts from older wallet versions. */
type Leg = { task: string; signature: string; kind: string; amount: Money; recipient: string; deferred: boolean };
type ReceiptRow = HistoryRow & { usdcMovements?: Leg[]; usdcTransfer?: boolean };

function HiddenValue({ label }: { readonly label: string }) {
  return <span className="market-privacy-hidden" aria-label={label}>{label}</span>;
}

/** Credits and itemized legs describe the same event. Keep unmatched credit
 * receipts, including a confirmed collection whose logs were unavailable. */
function Movements({ legs = [], row, hidden = false }: { legs?: Leg[]; row?: ReceiptRow; hidden?: boolean }) {
  const account = row?.account;
  const credits = [...(row?.usdcCredits ?? [])];
  for (const leg of legs) {
    if (leg.recipient !== account || leg.signature !== row?.signature || (!leg.deferred && leg.kind !== "credit collected")) continue;
    const units = usdcUnits(leg.amount);
    const match = credits.findIndex(c => c.task === leg.task && c.kind === (leg.deferred ? "credited" : "collected") &&
      units !== null && usdcUnits(c.amount) === units);
    if (match >= 0) credits.splice(match, 1);
  }
  return <>{legs.map((leg, index) => <div key={index}>
    {leg.kind === "credit collected" ? "Collected " : leg.kind.charAt(0).toUpperCase() + leg.kind.slice(1) + " · "}
    {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : receiptAmount(leg.amount)}
    {leg.recipient === account ? " to this account"
      : leg.kind === "bond award" || leg.kind === "deposit award" ? " to the buyer"
      : leg.kind === "bond return" || leg.kind === "deposit return" ? " to the worker" : ""}
    {leg.deferred && " · Held as a credit"}
    <details className="market-details"><summary>Recipient</summary>
      <p>{hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : leg.recipient}</p>
      <p>Task {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : leg.task}</p>
    </details>
  </div>)}
  {credits.map((event, index) => <div key={index}>
    {event.kind === "credited" ? "Credited" : "Collected"}{" "}
    {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : receiptAmount(event.amount)}
    <details className="market-details"><summary>Job</summary>{hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : event.task}</details>
  </div>)}</>;
}

/** Split out the exact fee once. Other changes can include several kinds of rent. */
function SolChange({ row, hidden = false }: { row: HistoryRow; hidden?: boolean }) {
  const fee = row.payerFee === "0" ? null : exactAmount({ lamports: row.payerFee, usdCents: null });
  const other = BigInt(row.delta) + BigInt(row.payerFee);
  if (other === 0n && !fee) return null;
  return <>
    {other !== 0n && <span style={{ display: "block" }}> · Rent and other SOL changes {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : exactAmount({ lamports: String(other), usdCents: null })}</span>}
    {fee && <span style={{ display: "block" }}> · Fee {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : fee}</span>}
  </>;
}

export function JobReceipt({ job, children }: {
  job: JobView & { usdcReceipts?: ReceiptRow[]; usdcPayout?: Leg[] };
  children?: ReactNode;
}) {
  const rows: ReceiptRow[] = job.usdcReceipts ?? [];
  const indexed = rows.some(row => row.usdcMovements?.some(leg => leg.kind === "reward"));
  const payout = indexed ? undefined : job.usdcPayout;
  if (!rows.length && !payout?.length) return <>{children}</>;
  return <section aria-label="USDC receipts" style={{ overflowWrap: "anywhere" }}>
    <h4>USDC receipts</h4>
    {rows.map(row => <div key={row.signature}>
      {row.failed ? "Transaction failed." : row.usdcMovements?.length || row.usdcCredits?.length
        ? <Movements legs={row.usdcMovements} row={row} />
        : <>{KIND_WORDS[row.kind]}{row.tokenDelta && <> · Change {receiptAmount(row.tokenDelta)}</>}</>}
      <SolChange row={row}/>
      <details className="market-details"><summary>Receipt</summary>
        <p>Account {row.account}</p><p>{row.signature}</p>
      </details>
    </div>)}
    {!!payout?.length && <><Movements legs={payout} />
      <details className="market-details"><summary>Receipt</summary><p>{payout[0]!.signature}</p></details></>}
    {!indexed && !payout?.length && children}
  </section>;
}

/** The two sides of a transfer between the person's own balances, as one row. */
function TransferEntry({ pair: [from, to], amount, onReceipt, hidden = false }: {
  pair: [HistoryRow, HistoryRow];
  amount: Props["amount"];
  onReceipt: Props["onReceipt"];
  hidden?: boolean;
}) {
  const moved = to.tokenDelta ?? amount(to.delta);
  const fee = !to.tokenDelta && from.payerFee !== "0" ? amount(from.payerFee) : null;
  return <li>
    Transfer between your balances · Moved {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : (to.tokenDelta ? receiptAmount(moved) : <Dollars amount={moved}/>)}
    {to.tokenDelta && <><SolChange row={from} hidden={hidden}/><SolChange row={to} hidden={hidden}/></>}
    {fee && <> · Fee {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : <Dollars amount={fee}/>}</>}
    {from.at !== null && <> · {new Date(from.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      <p>Moved {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : receiptAmount(moved)}{fee && <>, fee {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : exactAmount(fee)}</>}</p>
      <p>From account {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : from.account}</p>
      <p>To account {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : to.account}</p>
      {from.jobId && <p>Job {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : from.jobId}</p>}
      <button
        type="button"
        aria-label={hidden ? "View receipt (identifier hidden)" : `Receipt ${from.signature}`}
        onClick={() => onReceipt(from.signature)}
      >
        Receipt {hidden ? HIDDEN_IDENTIFIER_LABEL : from.signature}
      </button>
    </details></li>;
}

/** Keep token amounts out of the SOL exchange-rate conversion. */
function HistoryEntry({ row, amount, onReceipt, hidden = false }: {
  row: ReceiptRow;
  amount: Props["amount"];
  onReceipt: Props["onReceipt"];
  hidden?: boolean;
}) {
  const details = <>
    <p>Account {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : row.account}</p>
    {row.externalSender && <p>From {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : row.externalSender}</p>}
    {row.jobId && <p>Job {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : row.jobId}</p>}
    <button
      type="button"
      aria-label={hidden ? "View receipt (identifier hidden)" : `Receipt ${row.signature}`}
      onClick={() => onReceipt(row.signature)}
    >
      Receipt {hidden ? HIDDEN_IDENTIFIER_LABEL : row.signature}
    </button>
  </>;
  const collection = (row.kind as keyof typeof KIND_WORDS) === "collection";
  if (row.failed || collection || row.usdcCredits?.length || row.usdcMovements?.length) return <li>
    {row.failed ? (row.usdcTransfer || row.tokenDelta ? "Failed. No USDC moved." : "Transaction failed.")
      : collection && !row.usdcCredits?.length && !row.usdcMovements?.length ? "USDC collection"
      : <Movements legs={row.usdcMovements} row={row} hidden={hidden}/>}
    <SolChange row={row} hidden={hidden}/>
    {row.at !== null && <> · {new Date(row.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      {!row.failed && row.tokenDelta && !row.usdcCredits?.some(event =>
        event.kind === "collected" && usdcUnits(event.amount) === usdcUnits(row.tokenDelta)) &&
        <p>Token balance change {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : receiptAmount(row.tokenDelta)}</p>}
      {details}
    </details>
  </li>;
  const change = movement(row);
  const out = change.startsWith("-");
  const units = change.replace(/^-/, "");
  const moved = row.tokenDelta ? { ...row.tokenDelta, units, lamports: units } : amount(units);
  const fee = !row.tokenDelta && row.payerFee !== "0" ? amount(row.payerFee) : null;
  return <li>
    {KIND_WORDS[row.kind] ?? "Other change"} · {out ? "Money out" : "Money in"}{" "}
    {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : (row.tokenDelta ? receiptAmount(moved) : <Dollars amount={moved}/>)}
    {row.tokenDelta && <SolChange row={row} hidden={hidden}/>}
    {fee && <> · Fee {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : <Dollars amount={fee}/>}</>}
    {row.at !== null && <> · {new Date(row.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      {row.tokenDelta
        ? <p>Change {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : receiptAmount(row.tokenDelta)}</p>
        : <p>{out ? "Out" : "In"} {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : exactAmount(moved)}{fee && <>, fee {hidden ? <HiddenValue label={HIDDEN_AMOUNT_LABEL} /> : exactAmount(fee)}</>}</p>}
      {details}
    </details></li>;
}

type Page = MoneyMethods["wallet.moneyHistory"]["result"];
type Props = Pick<Page, "rows" | "gaps"> & Partial<Pick<Page, "next" | "query" | "catchingUp">> & {
  amount: (lamports: string) => Money;
  onReceipt: (signature: string) => void;
  /** Local-only initial privacy view state (defaults to false). */
  initialPrivacyView?: boolean;
};

export function MoneyHistory(props: Props) {
  // Keep privacy toggle local to MoneyHistory so paging or newly loaded rows remain covered until explicitly revealed.
  const [privacyView, setPrivacyView] = useState(props.initialPrivacyView ?? false);
  const key = JSON.stringify([props.query, props.rows[0]?.account, props.rows[0]?.signature, props.next]);
  return (
    <HistoryPage
      key={key}
      {...props}
      privacyView={privacyView}
      onTogglePrivacy={() => setPrivacyView((hidden) => !hidden)}
    />
  );
}

function HistoryPage(first: Props & { privacyView: boolean; onTogglePrivacy: () => void }) {
  const [older, setOlder] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { rows, gaps, next, query } = older ?? first;
  const hidden = first.privacyView;

  async function loadOlder() {
    if (!next) return;
    setBusy(true);
    setError("");
    try {
      const reply = await window.agenc.marketCall("wallet.moneyHistory", { ...query, before: next });
      if (!reply.ok) throw new Error(reply.error.message);
      setOlder(reply.result as Page);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read older transactions.");
    } finally { setBusy(false); }
  }

  return <section aria-label="Wallet history">
    <div className="market-history-header">
      <h3>Wallet history</h3>
      <button
        type="button"
        className="market-button"
        aria-pressed={hidden}
        aria-label={hidden ? "Show amounts and counterparty identifiers in Money history" : "Hide amounts and counterparty identifiers in Money history"}
        onClick={first.onTogglePrivacy}
      >
        {hidden ? "Show amounts and identifiers" : "Hide amounts and identifiers"}
      </button>
    </div>
    {/* rt13-a bug 4: never a history that disagrees with Home without saying so. */}
    {first.catchingUp && !older && <p role="status">Still catching up. The newest moves of money can take a few seconds to show here.</p>}
    {gaps.map(g => <div key={g.account + g.message}><p>{g.message}</p><details className="market-details"><summary>Details</summary>Account {hidden ? <HiddenValue label={HIDDEN_IDENTIFIER_LABEL} /> : g.account}</details></div>)}
    <ul>{joinTransfers(rows).map((r) => "pair" in r
      ? <TransferEntry key={r.pair[0].account + r.pair[0].signature} pair={r.pair} amount={first.amount} onReceipt={first.onReceipt} hidden={hidden}/>
      : <HistoryEntry key={r.account + r.signature} row={r} amount={first.amount} onReceipt={first.onReceipt} hidden={hidden}/>)}</ul>
    {next && <button disabled={busy} onClick={() => void loadOlder()}>Older transactions</button>}
    {older && <button disabled={busy} onClick={() => { setOlder(undefined); setError(""); }}>Latest transactions</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
