import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import type { ReviewAction, ReviewAttachment, ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { receiptAmount } from "../../../../shared/market.js";
import { exactAmount, formatSol } from "../../../../vendor/agenc-wallet/format.js";
import { deliveryFileProblem, MAX_DELIVERY_FILE_BYTES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { marketCall, scheduleMarketRead, whenMarketShown } from "../../market.js";
import { whenWords } from "./JobTerms.js";
import { reviewMoneyText, reviewPayerWords, type ReviewPayer } from "./reviewMoney.js";
import { unsentDecision, unsentWords } from "./unsentDecision.js";

const date = (ms: number) => whenWords(ms);
/** Keep all six USDC places. Native fees fall back to SOL without a dollar rate. */
export const reviewAmount = (value: Money | null) => value === null ? "Unavailable" : reviewMoneyText(value) ?? formatSol(value.lamports);
const title = { approve: "Buyer’s payment", change: "Change request", reject: "Buyer’s reason", dispute: "Seller’s evidence" };

/** A buyer's job nobody has taken yet has no review to read: the wallet answers "unavailable" for it (real test 4). */
export const NO_REVIEW_YET: ReadonlySet<JobView["status"]> = new Set(["needs_approval", "declined", "starting", "waiting"]);
/** A read that came back partial is tried again this many times, quietly, before the job says so. */
export const QUIET_REVIEW_RETRIES = 3;
export const QUIET_REVIEW_RETRY_MS = 10_000;
/** Either the proxy or its policy has reported that today's reads are spent. */
export const ReviewLimit = createContext(false);

// Keep one budget across row remounts. A long list can have more than 500
// open deliveries. Only inactive budgets may be evicted.
const activeRounds = new Map<string, { users: number; tries: number }>();
const inactiveRounds = new Map<string, number>();

function rememberRound(key: string, tries: number): void {
  inactiveRounds.delete(key);
  if (tries > 0) inactiveRounds.set(key, tries);
  if (inactiveRounds.size > 500) inactiveRounds.delete(inactiveRounds.keys().next().value!);
}

function retainRound(key: string): () => void {
  const round = activeRounds.get(key) ?? { users: 0, tries: inactiveRounds.get(key) ?? 0 };
  inactiveRounds.delete(key);
  round.users++;
  activeRounds.set(key, round);
  return () => {
    if (--round.users > 0) return;
    activeRounds.delete(key);
    rememberRound(key, round.tries);
  };
}

export function quietTriesUsed(retryKey: string): number {
  return activeRounds.get(retryKey)?.tries ?? inactiveRounds.get(retryKey) ?? 0;
}

export function noteQuietTry(retryKey: string): void {
  const tries = Math.min(QUIET_REVIEW_RETRIES, quietTriesUsed(retryKey) + 1);
  const round = activeRounds.get(retryKey);
  if (round) round.tries = tries;
  else rememberRound(retryKey, tries);
}

/** Test hook. */
export function forgetQuietTries(): void { activeRounds.clear(); inactiveRounds.clear(); }
/**
 * The record a job shows: the terms read's costs with the history read's entries. The terms read waits for the
 * costs (REVIEW_TERMS_MS); the history read bounds them short and can come back without them. So everything that
 * is checked against the costs comes from the terms read too: its quote, a chat's draft (kept only while its quote
 * is the one shown) and the resubmission deadline. A history read without costs once hid the chat's draft
 * (0.1.29 E2E).
 */
export function recordWithHistory(terms: ReviewRecord, page: ReviewRecord, entries: ReviewRecord["entries"], missing: boolean): ReviewRecord {
  // A later check of this same quote can prove a file is missing. A short read can never grant payment.
  const quote = terms.quote && page.quote?.id === terms.quote.id && page.quote.canPay === false && page.quote.missingRequiredFiles?.length
    ? { ...terms.quote, canPay: false, missingRequiredFiles: page.quote.missingRequiredFiles } : terms.quote;
  return { ...terms, ...page, quote, termsAvailable: terms.termsAvailable, draft: terms.draft,
    resubmitBy: terms.resubmitBy, entries: [...entries], historyAvailable: page.historyAvailable && !missing };
}

/** True when the record came back whole. */
export const reviewRecordWhole = (record: ReviewRecord | null | undefined) =>
  !!record && record.termsAvailable && record.historyAvailable && record.quote?.canPay !== null;

export function useReviewRecord(job: JobView, open: boolean) {
  const limited = useContext(ReviewLimit);
  const retryKey = JSON.stringify([job.id, job.task, job.status, job.result?.hash]);
  useEffect(() => open ? retainRound(retryKey) : undefined, [open, retryKey]);
  // A new decision or deadline invalidates the displayed terms, even for an identical resubmission.
  // It does not refill the delivery's budget or interrupt a read already in flight.
  const key = JSON.stringify([job.reviewEndsAt, job.autoApproveAt, job.canApprove, job.canAskChanges, job.canRefund, job.canDispute]);
  const [loaded, setLoaded] = useState<{ retryKey: string; key: string; updatedAt: number; record: ReviewRecord | null; settled?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [manualFor, setManualFor] = useState<string | null>(null);
  const [termsReading, setTermsReading] = useState<string | null>(null);
  const current = loaded?.retryKey === retryKey ? loaded : null;
  const stale = current !== null && (current.key !== key || current.updatedAt !== job.updatedAt);
  const tries = quietTriesUsed(retryKey);
  const paused = limited || tries >= QUIET_REVIEW_RETRIES;
  // Refresh a complete quote when the job changes. While a read is pending or partial,
  // timestamp churn must not start more reads outside the retry budget.
  const updatedAt = useRef(job.updatedAt);
  useEffect(() => {
    if (updatedAt.current === job.updatedAt) return;
    updatedAt.current = job.updatedAt;
    if (open && !limited && current?.key === key && current.settled && reviewRecordWhole(current.record)) {
      setLoaded(null);
      setAttempt(n => n + 1);
    }
  }, [open, limited, job.updatedAt, current, key]);
  useEffect(() => {
    if (!open || limited || !current?.settled) return;
    // History may finish after the row changed. Coalesce all such changes into one paced read.
    // A partial reply still uses the original retry schedule, even if the row keeps changing.
    const partial = !reviewRecordWhole(current.record);
    if (partial ? paused : !stale) return;
    return scheduleMarketRead(QUIET_REVIEW_RETRY_MS * 2 ** (partial ? tries : 0), () => {
      if (partial) noteQuietTry(retryKey);
      setAttempt(n => n + 1);
    });
  }, [open, limited, paused, current, stale, tries, retryKey]);
  useEffect(() => {
    if (!open || !job.task || (job.role === "buying" && NO_REVIEW_YET.has(job.status))) return;
    let current = true;
    const snapshot = { retryKey, key, updatedAt: job.updatedAt };
    const reading = `${retryKey}#${attempt}`;
    setTermsReading(reading);
    setLoaded(prev => prev?.settled ? { ...prev, settled: false } : prev);
    const read = async () => {
      let terms = await marketCall("jobs.reviewRecord", { jobId: job.id, termsOnly: true })
        .finally(() => setTermsReading(now => now === reading ? null : now));
      if (!current) return;
      setLoaded({ ...snapshot, record: terms });
      const entries: ReviewRecord["entries"] = [];
      let before: string | undefined;
      const seen = new Set<string>();
      let missing = false;
      do {
        const page = await marketCall("jobs.reviewRecord", { jobId: job.id, ...(before && { before }) });
        if (!current) return;
        entries.unshift(...page.entries);
        missing ||= page.historyIncomplete === true;
        terms = recordWithHistory(terms, page, entries, missing);
        setLoaded({ ...snapshot, record: terms });
        before = page.continuation;
        if (!before || seen.has(before)) break;
        seen.add(before);
      } while (current);
      if (current) setLoaded(prev => prev && { ...prev, settled: true });
    };
    const cancel = whenMarketShown(() => void read().catch(() => {
      if (current) setLoaded(prev => prev?.retryKey === retryKey && prev.key === key && prev.updatedAt === snapshot.updatedAt
        ? { ...prev, settled: true } : { ...snapshot, record: null, settled: true });
    }));
    return () => { current = false; cancel(); };
  }, [retryKey, job.id, job.task, job.status, open, attempt]);
  const record = stale ? (paused && current.settled ? null : undefined) : current?.record;
  return {
    record,
    /** A read of the costs and deadlines is under way: the panel says so on its ticker line. */
    reading: open && termsReading !== null,
    paused,
    showGaps: !!current?.settled && (paused || manualFor === retryKey),
    retry: () => { setManualFor(retryKey); setAttempt(n => n + 1); },
  };
}

/**
 * `again`: the job still allows the decision the wallet knows was not sent (`unsentDecision`), so its
 * words end with "Try again." (0.1.22 K).
 */
export function ReviewHistory({ jobId, record, retry, showGaps = true, again = false }: { jobId: string; record: ReviewRecord; retry: () => void; showGaps?: boolean; again?: boolean }) {
  const unsent = unsentDecision(record);
  const publication = record.publication;
  const uploading = publication?.confirmed && "evidencePending" in publication && publication.evidencePending === true
    ? publication.signature : undefined;
  const [saved, setSaved] = useState("");
  async function save(file: ReviewAttachment) {
    try {
      const result = await window.agenc.marketSaveFile(jobId, file.hash);
      setSaved(result.ok ? `Saved to ${result.path}` : result.cancelled ? "" : result.message);
    } catch { setSaved("The file could not be saved."); }
  }
  return <>
    {showGaps && !record.termsAvailable && <p role="status">Current costs and deadlines are unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
    {showGaps && !record.historyAvailable && <p role="status">Some review history is unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
    {uploading && <p role="status">The dispute was filed. The evidence upload is pending. The wallet will retry the upload.</p>}
    {record.publication && !record.publication.confirmed && <section role="status">
      {record.publication.intendedDelivery && <p className="market-delivery-address">Reviewed delivery {record.publication.intendedDelivery.submissionCount} · {record.publication.intendedDelivery.deliveryHash}</p>}
      {unsent !== null
        ? <p>{record.publication.hashes.length > 0 && (record.publication.published?.length ? "Evidence is public. " : "Evidence may already be public. ")}
          {unsentWords(unsent.action, again)}</p>
        : record.publication.hashes.length > 0 && <p>{record.publication.published?.length ? "Evidence is public." : "Evidence may already be public."}
          {!record.publication.signature && " The decision has not been confirmed."}</p>}
      {record.publication.hashes.map(hash => <small className="market-delivery-address" key={hash}>{record.publication?.published?.includes(hash) ? "Published" : "Publication unconfirmed"} · {hash}</small>)}
      {record.publication.signature && <p>Transaction awaiting confirmation · {record.publication.signature}</p>}
    </section>}
    {record.entries.map(entry => <section key={entry.hash + entry.signature}>
      <h4>{title[entry.action]}</h4>
      <small>{date(entry.at)}</small>
      {entry.deliveryNotice && <p role="alert">{entry.deliveryNotice}</p>}
      {entry.signature !== uploading && <>
        {entry.action !== "approve" && <blockquote className="market-request">{entry.note ?? "The original note could not be verified."}</blockquote>}
        {entry.action !== "approve" && entry.note === null && <p><button className="market-link" onClick={retry}>Try again</button></p>}
        {entry.evidenceUri && <p>{entry.evidenceVerified ? "Verified evidence." : "Evidence that could not be verified."}</p>}
      </>}
      {entry.attachments.map(file => new URL(file.uri).pathname.endsWith("/" + file.hash) && new URL(file.uri).hash
        ? <button key={file.uri + file.hash} type="button" className="market-button" onClick={() => void save(file)}>Save file</button> : null)}
      {/* Fingerprints and addresses wait behind Details (real test 4). */}
      {(entry.intendedDelivery || entry.appliedDelivery || entry.paidDeliveryHash || entry.action !== "approve" || entry.evidenceUri || entry.attachments.length > 0) &&
        <details className="market-details" data-market-review-details="">
          <summary>Details</summary>
          {entry.intendedDelivery && <p className="market-delivery-address">{entry.appliedDelivery && !entry.deliveryNotice ? "Confirmed" : "Reviewed"} delivery {entry.intendedDelivery.submissionCount} · {entry.intendedDelivery.deliveryHash}</p>}
          {entry.deliveryNotice && entry.appliedDelivery && <p className="market-delivery-address">Affected delivery {entry.appliedDelivery.submissionCount} · {entry.appliedDelivery.deliveryHash}</p>}
          {entry.deliveryNotice && !entry.appliedDelivery && entry.paidDeliveryHash && <p className="market-delivery-address">Paid delivery · {entry.paidDeliveryHash}</p>}
          {entry.action !== "approve" && <p className="market-delivery-address">Review fingerprint · {entry.hash}</p>}
          {entry.evidenceUri && entry.signature !== uploading && <p className="market-delivery-address">{entry.evidenceVerified ? "Verified evidence" : "Unverified evidence address"} · {entry.evidenceUri}</p>}
          {entry.attachments.map(file => <div key={file.uri + file.hash} className="market-delivery-link">
            <span className="market-delivery-address">{file.uri}</span>
            <small>{file.hash}</small>
          </div>)}
        </details>}
      <dl className="market-facts">
        <div><dt>Network fee paid</dt><dd>{reviewAmount(entry.fee)}</dd></div>
        {(entry.action === "dispute" || entry.action === "reject") && <div><dt>{entry.action === "dispute" ? "Refundable seller deposit" : "Buyer’s record cost"}</dt><dd>{reviewAmount(entry.rent)}</dd></div>}
        {entry.action === "dispute" && <div><dt>Seller’s bond</dt><dd>{reviewAmount(entry.bond)}</dd></div>}
      </dl>
      {entry.deadline !== null && <p>{entry.action === "change" ? "Revised delivery due" : entry.action === "dispute" ? "Ruling deadline" : "Dispute deadline"} · {date(entry.deadline)}</p>}
    </section>)}
    {record.resubmitBy !== null && !record.entries.some(entry => entry.action === "change" && entry.deadline === record.resubmitBy) && <p>Revised delivery due {date(record.resubmitBy)}</p>}
    {saved && <small role="status">{saved}</small>}
  </>;
}

export function ReviewTerms({ action, quote, job, payers = [] }: { action: ReviewAction; quote: ReviewQuote; job: JobView; payers?: readonly ReviewPayer[] }) {
  // The balance that pays is named on every form that takes money (rt16-b bug 1).
  const paidFrom = action === "change" ? null : reviewPayerWords(quote, payers);
  const rows = [
    ["Price held", reviewAmount(job.price)],
    ["Estimated network fee", job.price.mint ? exactAmount(quote.fee) : reviewAmount(quote.fee)],
    ...(action === "change" ? [] : [
      ["Seller’s bond at risk", reviewAmount(quote.bond)],
      ["Refundable seller deposit", quote.bond.mint ? exactAmount(quote.disputeRent) : reviewAmount(quote.disputeRent)],
      ...(action === "reject" ? [["Buyer’s record cost", reviewAmount(quote.rejectionRent)]] : []),
    ]),
    ...(action !== "change" ? [["Total needed now", action === "dispute" && quote.bond.mint ? receiptAmount(quote.bond) + " + " + exactAmount(quote.disputeTotal) : reviewAmount(action === "dispute" ? quote.disputeTotal : quote.rejectionTotal)]] : []),
    ...(paidFrom !== null ? [["Paid from", paidFrom]] : []),
    [action === "dispute" ? "Dispute by" : "Review by", date(quote.reviewEndsAt)],
    ...(action === "change" ? [["Estimated revised deadline", quote.estimatedResubmitBy === null ? "No fixed deadline" : date(quote.estimatedResubmitBy)]] : []),
  ];
  return <dl className="market-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export async function readReviewFiles(files: File[]) {
  if (files.length > 8 || files.reduce((sum, file) => sum + file.size, 0) > MAX_DELIVERY_FILE_BYTES) {
    throw new Error("Choose up to eight files totaling 256 KB or less.");
  }
  return Promise.all(files.map(async file => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const problem = deliveryFileProblem(file.name, bytes);
    if (problem) throw new Error(`${file.name}: ${problem}.`);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const base64 = btoa(binary);
    return { name: file.name, base64 };
  }));
}
