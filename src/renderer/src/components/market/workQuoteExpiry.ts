import { useEffect, useRef, useState } from "react";
import type { JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { onWindowVisibility } from "../../windowVisibility.js";

/** Only the current wallet feed holds lapsed cards. A chat history record can never supply an action. */
export type WorkCard = WorkerQuote & {
  readonly slot?: string;
  readonly price?: "asking" | "retry" | "ended";
  readonly reason?: string;
};

/** Only ids, for this app session. Even a cached panel or a late pending read can carry an old quote. */
export const dismissedWork = new Set<string>();

export function workSlot(card: WorkCard): string { return card.slot ?? card.id; }

export function needsNewSubmission({ action, job }: WorkCard): boolean {
  return action === "submit" && (!!job.proposal || !job.resultHash || !job.claimId || (!job.roomResult && !job.jobsOnly));
}

export function workNeedsAnswer(card: WorkCard, now: number): boolean {
  return card.price !== "ended" && card.price !== "asking" && !(card.expiresAt <= now && needsNewSubmission(card));
}

function sameStep(a: WorkerQuote, b: WorkerQuote): boolean {
  return a.agentId === b.agentId && a.action === b.action && a.job.task === b.job.task &&
    a.job.claimId === b.job.claimId && !!a.job.proposal === !!b.job.proposal;
}

/** Preserve row order across withdrawal. Never turn an early withdrawal or a person's answer into a lapse. */
export function keepWorkCards(previous: readonly WorkCard[], pending: readonly WorkerQuote[], answered: Set<string>): WorkCard[] {
  const now = Date.now();
  pending = pending.filter(q => !dismissedWork.has(q.id));
  const incoming = new Map(pending.map(q => [q.id, q]));
  const rows: WorkCard[] = [];
  for (const old of previous) {
    if (dismissedWork.has(old.id)) continue;
    // An approval event can beat the reply. Only the matching owner reply can replace this card in place.
    if (old.price === "asking") {
      for (const q of incoming.values()) if (sameStep(old, q)) incoming.delete(q.id);
      rows.push(old);
    } else if (incoming.has(old.id)) {
      const current = incoming.get(old.id)!;
      incoming.delete(old.id);
      // The wallet owns every figure, even if it updated an existing id.
      rows.push({ ...current, ...(old.slot && { slot: old.slot }),
        ...(old.price && current.expiresAt === old.expiresAt && { price: old.price, reason: old.reason }) });
    } else if (!answered.delete(old.id) && old.expiresAt <= now && !pending.some(q => sameStep(old, q))) {
      rows.push(old);
    }
  }
  return [...rows, ...incoming.values()];
}

/** The working list can learn the outcome while a price is off the wallet queue. */
export function withWorkOutcomes(cards: readonly WorkCard[], jobs: readonly JobView[]): readonly WorkCard[] {
  const now = Date.now();
  return cards.filter(card => !dismissedWork.has(card.id)).map(card => {
    if (!(card.expiresAt <= now) || card.price === "ended" || card.price === "asking" || card.job.cleanup) return card;
    const job = jobs.find(j => j.agentId === card.agentId && j.task === card.job.task);
    if (!job || job.sending) return card;
    if (job.status === "paid" || job.status === "refunded" || job.status === "declined")
      return { ...card, price: "ended", reason: "This job is finished." };
    if (job.status === "delivered" || job.status === "in_review")
      return { ...card, price: "ended", reason: "The result was submitted." };
    return card;
  });
}

/** Disable at the deadline, including after a suspend. Recheck on the click before starting a decision. */
export function useWorkQuote<T extends HTMLElement = HTMLElement>(quote: WorkerQuote | undefined, waiting: boolean) {
  const id = quote?.id;
  const expiresAt = quote?.expiresAt ?? Infinity;
  const card = useRef<T>(null);
  const [expiredId, setExpiredId] = useState<string | null>(null);
  // Reserve the live card's height before its controls change. A new id mounts fresh controls.
  const lapse = () => {
    const element = card.current;
    if (element && !element.style.minHeight) {
      const height = element.getBoundingClientRect().height;
      if (height) element.style.minHeight = height + "px";
    }
    if (id) setExpiredId(id);
  };
  const expired = expiredId === id || !(expiresAt > Date.now());
  useEffect(() => {
    if (!waiting || !id) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const left = expiresAt - Date.now();
      if (left > 0) timer = setTimeout(check, Math.min(left, 2 ** 31 - 1));
      else lapse();
    };
    const off = onWindowVisibility(check);
    check();
    return () => { clearTimeout(timer); off(); };
  }, [id, expiresAt, waiting]);
  const live = () => {
    if (id && waiting && !expired && expiresAt > Date.now()) return true;
    lapse();
    return false;
  };
  return { card, expired, live };
}
