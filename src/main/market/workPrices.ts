import type { MarketCallResult } from "../../shared/market.js";
import type { MethodParams, MethodResult } from "../../vendor/agenc-wallet/protocol.js";
import type { WorkerJobView, WorkerQuote } from "../../vendor/agenc-wallet/types.js";
import { chatCards, MOST_CHAT_CARDS } from "./chatCards.js";
import { workAnswers } from "./workAnswers.js";
import { workFigures } from "./workFigures.js";

type Card = { ended?: boolean } & Pick<WorkerQuote, "agentId" | "action" | "expiresAt"> &
  Pick<WorkerJobView, "task" | "claimId" | "resultHash" | "roomResult" | "jobsOnly" | "proposal" | "cleanup">;
type Read = (method: "work.list" | "work.quote", params: unknown) => Promise<MarketCallResult>;

const taken = "Someone else took this job.";
const closed = "This job was cancelled or finished.";
const unavailable = "This job is no longer available.";
const handIn = "Ask the agent to hand it in again.";
const ended = (message: string): MarketCallResult => ({ ok: false, error: { code: "WORK_ENDED", message } });

/** The wallet reports some closed tasks together, without a reason for closing. */
function refusal(answer: Extract<MarketCallResult, { ok: false }>, submit: boolean): MarketCallResult {
  const { code, message } = answer.error;
  if (submit && (code === "PRICE_CHANGED" || /file (changed|could not be verified)|invalid room (file|outbox)|result is not readable|result changed|saved delivery changed/i.test(message)))
    return ended(handIn);
  if (code === "NOT_ALLOWED") {
    if (message.startsWith("This job was taken by someone else.")) return ended(taken);
    if (message.startsWith("This job expired.")) return ended("This job expired.");
    if (message === "This task no longer accepts direct claims.") return ended(closed);
    if (/^This job (was (cancelled|finished|submitted|given back)|is no longer assigned)|^You already took this job\./.test(message)) return ended(message);
    if (/^This job is no longer available|^No task exists at this address|^This agent gave this job back/.test(message)) return ended(unavailable);
  }
  return answer;
}

function sameResult(card: Card, job: WorkerJobView): boolean {
  return job.resultHash === card.resultHash && !job.proposal &&
    job.roomResult === card.roomResult && job.jobsOnly === card.jobsOnly;
}

/** One running wallet. Only its own replies can supply a card's terms. No text or file bytes are saved here. */
export class WorkPrices {
  readonly #cards = new Map<string, Card>();
  readonly #asking = new Set<string>();
  readonly #answered = new Set<string>();

  /** The wallet can withdraw a card long before a yes returns. A late queue read cannot restore it. */
  answered(id: string): void {
    this.#cards.delete(id);
    this.#answered.add(id);
    if (this.#answered.size > MOST_CHAT_CARDS) this.#answered.delete(this.#answered.values().next().value!);
  }

  note(quote: WorkerQuote): void {
    if (!quote?.id || !quote.agentId || !quote.job?.task || !Number.isFinite(quote.expiresAt) ||
        !["claim", "submit", "release"].includes(quote.action) || this.#cards.has(quote.id) || this.#answered.has(quote.id)) return;
    const { task, claimId, resultHash, roomResult, jobsOnly, proposal, cleanup } = quote.job;
    this.#cards.set(quote.id, { agentId: quote.agentId, action: quote.action, expiresAt: quote.expiresAt,
      task, claimId, resultHash, roomResult, jobsOnly, proposal, cleanup });
    if (this.#cards.size > MOST_CHAT_CARDS) this.#cards.delete(this.#cards.keys().next().value!);
  }

  /** An agent may raise an initial request or hand in a new proposal. It cannot renew the person's card. */
  lapsed(agentId: string, request: MethodParams<"work.quote">): boolean {
    for (const [id, card] of this.#cards) {
      if (card.agentId !== agentId || card.task !== request.task || card.action !== request.action ||
          card.expiresAt > Date.now() || workAnswers.outcome(id)) continue;
      if (request.action === "submit" && request.expectedResultHash && (card.proposal || request.expectedResultHash !== card.resultHash)) continue;
      return true;
    }
    return false;
  }

  /** A local no. The wallet no longer has a decision to take. */
  dismiss(id: string): MarketCallResult {
    const card = this.#cards.get(id);
    if (!card || card.expiresAt > Date.now() || workAnswers.outcome(id)) return ended("This card is no longer waiting.");
    if (this.#asking.has(id)) return { ok: false, error: { code: "BUSY", message: "Getting a new price." } };
    this.answered(id);
    workAnswers.answered(id, false);
    return { ok: true, result: null };
  }

  async renew(id: string, scoped: boolean, read: Read): Promise<MarketCallResult> {
    const card = this.#cards.get(id);
    if (!card || card.ended || card.expiresAt > Date.now() || workAnswers.outcome(id)) return ended("This card is no longer waiting.");
    if (this.#asking.has(id)) return { ok: false, error: { code: "BUSY", message: "Getting a new price." } };
    this.#asking.add(id);
    try {
      const answer = await this.#price(id, card, scoped, read);
      if (answer.ok) this.answered(id);
      else if (answer.error.code === "WORK_ENDED") card.ended = true;
      return answer;
    } finally { this.#asking.delete(id); }
  }

  async #price(id: string, card: Card, scoped: boolean, read: Read): Promise<MarketCallResult> {
    const { agentId, task, action, resultHash } = card;
    const submit = action === "submit";
    // The wallet discards a proposal on withdrawal. An owner quote would pick another delivery.
    if (submit && (!scoped || card.proposal || !card.claimId || !resultHash || !/^[a-f0-9]{64}$/.test(resultHash) ||
        (!card.roomResult && !card.jobsOnly))) return ended(handIn);
    if (action !== "claim") {
      const listed = await read("work.list", { agentId, task });
      if (!listed.ok) return refusal(listed, submit);
      const { held, eligibility } = listed.result as MethodResult<"work.list">;
      if (!held || held.task !== task) {
        const code = eligibility?.task === task && eligibility.code;
        return ended(code === "occupied" ? taken : code === "closed" ? closed : unavailable);
      }
      if (held.cleanup && !card.cleanup) return ended("This claim expired. Check Jobs.");
      if (held.claimId !== card.claimId || (submit && !sameResult(card, held))) return ended(submit ? handIn : unavailable);
    }
    if (!this.#cards.has(id) || workAnswers.outcome(id)) return ended("This card is no longer waiting.");
    // expectedResultHash pins the full delivery. The wallet verifies its files on the same lane as writes.
    const known = new Set(this.#cards.keys());
    const priced = await read("work.quote", { agentId, task, action, ...(submit && { expectedResultHash: resultHash }) });
    if (!priced.ok) return refusal(priced, submit);
    const next = priced.result as WorkerQuote;
    if (typeof next?.id !== "string" || !next.id.startsWith("work_") || known.has(next.id) || next.reused ||
        this.#answered.has(next.id) || !Number.isFinite(next.expiresAt) || next.expiresAt <= Date.now() ||
        next.agentId !== agentId || next.action !== action || next.job?.task !== task || next.job.claimId !== card.claimId || !!next.job.cleanup !== !!card.cleanup ||
        chatCards.sessionOf(next.id) || workAnswers.outcome(next.id)) return ended("Check the current card in Market.");
    if (submit && (!sameResult(card, next.job) || (card.roomResult && next.job.ownDeliveryText !== undefined))) return ended(handIn);
    const session = chatCards.sessionOf(id);
    if (session && !(submit && card.jobsOnly)) {
      chatCards.note(next.id, session);
      if (action === "claim") chatCards.noteJob(task, agentId, next.id, session);
    }
    workAnswers.replace(id, next.id, next.expiresAt, workFigures(next)?.words);
    return priced;
  }
}
