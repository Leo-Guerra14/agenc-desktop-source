import { useEffect, useState } from "react";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { EarnFundingQuote } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall, scheduleMarketRead } from "../../market.js";
import { boundaryRetryMs } from "./readPace.js";

/** Show the wallet's costs for the edit still in the seller's fields. */
export function useOfferEditQuote(params: MethodParams<"earn.quote"> | null) {
  const key = params === null ? null : JSON.stringify(params);
  const [result, setResult] = useState<{ key: string; quote?: EarnFundingQuote; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    let stale = 0;
    let expiry: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const quote = await marketCall("earn.quote", JSON.parse(key));
        if (!live) return;
        const remaining = quote.expiresAt - Date.now();
        if (!Number.isFinite(remaining) || remaining <= 0) {
          // A quote that arrived expired used to restart the edit's 200 ms debounce every time.
          setResult(null);
          cancel = scheduleMarketRead(boundaryRetryMs(++stale), read);
          return;
        }
        setResult({ key, quote });
        expiry = setTimeout(() => {
          setResult(null);
          setAttempt(value => value + 1);
        }, Math.min(2_147_483_647, remaining));
      } catch (error) {
        if (live) setResult({ key, error: error instanceof Error ? error.message : "The cost could not be read." });
      }
    };
    let cancel = scheduleMarketRead(200, read);
    return () => { live = false; cancel(); clearTimeout(expiry); };
  }, [key, attempt]);
  const current = result?.key === key ? result : null;
  return { quote: current?.quote, error: current?.error, retry: () => setAttempt(value => value + 1) };
}
