import { useEffect, useRef, useState } from "react";
import type { WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { isWindowVisible, onWindowVisibility } from "../../windowVisibility.js";

// The same card can appear in both chat and Market. Only its id crosses to the watch.
// Keep the viewport membership through native occlusion. The watch only
// sees visible ids, but a queue withdrawal must not unmount the disabled
// card before the window returns and can ask for its replacement.
const showing = new Map<HTMLElement, string>();
// An observer can report no intersection while covered. Keep the placeholder
// through the next measurement without asking the watch to renew a closed row.
const measuring = new Map<HTMLElement, string>();
let reported: string[] = [];

function show(element: HTMLElement, id: string | null): void {
  if (id === null && !showing.has(element)) return;
  if (id === null) showing.delete(element);
  else showing.set(element, id);
  const ids = isWindowVisible() ? [...new Set(showing.values())] : [];
  if (ids.length === reported.length && ids.every((id, i) => reported[i] === id)) return;
  reported = ids;
  void window.agenc.marketCall("work.visibleSubmits", ids).catch(() => {});
}

/** Keep an expired card on screen, disabled, across the gap between withdrawal and replacement. */
export function keepShownSubmits(previous: readonly WorkerQuote[], pending: readonly WorkerQuote[]): readonly WorkerQuote[] {
  if (!showing.size && !measuring.size) return pending;
  const ids = new Set([...showing.values(), ...measuring.values()]);
  const now = Date.now();
  const waiting = previous.filter(q => q.action === "submit" && ids.has(q.id) && q.expiresAt <= now &&
    (!q.job.expiresAt || q.job.expiresAt * 1000 > now) && (!q.job.deadline || q.job.deadline * 1000 > now) &&
    !pending.some(next => next.action === "submit" && next.agentId === q.agentId));
  return waiting.length ? [...pending, ...waiting] : pending;
}

/** Disable at the deadline, including after a suspend. Recheck on the click before starting a decision. */
export function useWorkQuote(quote: WorkerQuote, waiting: boolean) {
  const { id, expiresAt, action } = quote;
  const card = useRef<HTMLElement>(null);
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const expired = expiredId === id || !(expiresAt > Date.now());
  useEffect(() => {
    const element = card.current;
    if (!waiting || !element) return;
    let timer: ReturnType<typeof setTimeout>;
    let intersects = false;
    let active = true;
    const check = () => {
      if (!active) return;
      clearTimeout(timer);
      const left = expiresAt - Date.now();
      if (left > 0) timer = setTimeout(check, Math.min(left, 2 ** 31 - 1));
      else setExpiredId(id);
      if (action === "submit") show(element, intersects ? id : null);
    };
    // Market keeps a closed row mounted. It and cards scrolled out of view must not speed up the watch.
    const observer = action === "submit" && typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(entries => {
        if (!active) return;
        const next = entries.at(-1)?.isIntersecting === true;
        if (next || isWindowVisible()) measuring.delete(element);
        else if (intersects) measuring.set(element, id);
        intersects = next;
        check();
      }) : null;
    observer?.observe(element);
    const off = onWindowVisibility(() => {
      if (observer && isWindowVisible() && measuring.has(element)) {
        observer.disconnect();
        observer.observe(element);
      }
      check();
    });
    check();
    return () => {
      active = false;
      clearTimeout(timer);
      observer?.disconnect();
      off();
      measuring.delete(element);
      show(element, null);
    };
  }, [action, id, expiresAt, waiting]);
  const live = () => {
    if (waiting && !expired && expiresAt > Date.now()) return true;
    setExpiredId(id);
    return false;
  };
  return { card, expired, live };
}
