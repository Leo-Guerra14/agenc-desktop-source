/** Delivery bytes are data. Only the wallet separates a verified file list from its caption. */
export function plainPreview(raw: string, _literal = false): { readonly text: string; readonly links: readonly string[] } {
  return { text: raw, links: [] };
}

// Even a room path or a repeated file name can be part of the instructions.
export const roomResultPreview = plainPreview;
export const deliveryPreview = plainPreview;

/** Only a personal Submit quote includes the whole text. Older wallets send the room preview. */
interface SubmitText { readonly preview: string | null; readonly ownDeliveryText?: string }
export function submitPreview(job: SubmitText) {
  if (job.ownDeliveryText !== undefined) return plainPreview(job.ownDeliveryText, true);
  return job.preview === null ? null : roomResultPreview(job.preview);
}

/** Whether a result goes on after its preview (0.1.37): the wallet sends the first 4,000 characters of it. */
export function previewIsCut(job: SubmitText & { readonly resultBytes: number | null }): boolean {
  return job.ownDeliveryText === undefined && job.preview !== null && job.resultBytes !== null && new TextEncoder().encode(job.preview).length < job.resultBytes;
}
