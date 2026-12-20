/** Said on a delivered job whose payment terms the wallet could not read yet. */
export const TERMS_UNREAD = "The payment terms could not be read yet. Market reads them again soon.";
export const CHECKING_FILES = "Still checking the files.";

interface ReviewTerms {
  readonly termsAvailable: boolean;
  readonly quote: { readonly canPay: boolean | null; readonly deliveryHash: string; readonly textAsFile?: boolean; readonly paymentBlockedReason?: string } | null;
}

/**
 * Why "Approve and pay" cannot pay right now, in a sentence for the card, or
 * null when it can. `reread` asks for the terms again. A press never ends in
 * silence, and nothing is paid without a payable quote for the delivery shown.
 */
export function approveBlocked(
  complete: boolean,
  record: ReviewTerms | null | undefined,
  shownHash: string | null,
  replacementShown = false,
  missingFile = false,
  cut = false,
): { readonly text: string; readonly reread: boolean } | null {
  if (!complete) return { text: "The whole delivery is still being read. Try again once it shows.", reread: false };
  // 0.1.23: nothing shown is never "changed since it was shown"; what cannot be read here is not paid from here.
  if (shownHash === null) return { text: "This delivery is not shown here, so it cannot be paid from here.", reread: false };
  if (record === undefined) return { text: "The payment terms are still being read. Try again in a moment.", reread: false };
  if (record === null || record.quote === null) {
    return { text: "The payment terms could not be read. Market is reading them again. Try again in a moment.", reread: true };
  }
  if (record.quote.canPay === null) return { text: CHECKING_FILES, reread: true };
  if (record.quote.paymentBlockedReason) return { text: record.quote.paymentBlockedReason, reread: false };
  if (!record.quote.canPay) return { text: "This delivery cannot be paid from here right now. Open the job again to see why.", reread: true };
  if (shownHash !== record.quote.deliveryHash) {
    return { text: "The delivery changed since it was shown. Read it again, then approve.", reread: true };
  }
  if (cut || (record.quote.textAsFile && !replacementShown)) {
    return { text: 'Read the full verified text before paying. Choose "Show all of it".', reread: false };
  }
  if (missingFile && !record.quote.textAsFile) {
    return { text: "A required file is missing. Ask for changes or turn it down.", reread: false };
  }
  return null;
}
