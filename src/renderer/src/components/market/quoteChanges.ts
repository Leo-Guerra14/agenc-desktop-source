import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";

/** A new dollar estimate does not change the transfer. Keep even sub-cent changes. */
export function amountKey(value?: Money | null) {
  return value && [value.mint, value.decimals ?? (value.mint ? null : 9), value.units ?? value.lamports, value.lamports];
}

interface Facts {
  costs: string;
  payer: string;
  deadline: string;
  delivery: string;
  recipient?: string;
}

export function changedFacts(before: Facts, after: Facts, priceChange?: string) {
  return [
    priceChange ?? (before.costs !== after.costs && "Costs changed."),
    before.payer !== after.payer && "Payer changed.",
    before.recipient !== after.recipient && "Recipient changed.",
    before.deadline !== after.deadline && "Deadline changed.",
    before.delivery !== after.delivery && "Delivery changed.",
  ].filter(Boolean).join(" ");
}

/** Compare consecutive displayed terms, across any gap while the wallet reads them.
 * Quote IDs bind presses separately. A renewal alone needs no warning. */
export function useQuoteChanges(scope: string | null, facts: Facts | null) {
  const previous = useRef<{ scope: string | null; facts: Facts | null }>({ scope, facts });
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => {
    const last = previous.current;
    if (last.scope !== scope) {
      previous.current = { scope, facts };
      setNotice("");
    } else if (facts) {
      const change = last.facts && changedFacts(last.facts, facts);
      if (change) setNotice(change);
      previous.current.facts = facts;
    }
  }, [scope, facts]);
  return scope && facts && notice;
}

/** A press must survive the entire file read on one button. If A is replaced
 * by B and then A returns, an earlier press on A is still gone. */
export function useCurrentQuote(key: string | null) {
  const button = useMemo(() => ({ key }), [key]);
  const live = useRef<typeof button | null>(null);
  useLayoutEffect(() => {
    live.current = button;
    return () => { live.current = null; };
  }, [button]);
  return () => button.key !== null && live.current === button;
}
