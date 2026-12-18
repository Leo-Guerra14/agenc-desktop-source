import type { Money } from "../vendor/agenc-wallet/types.js";
import type { PaymentOutcome } from "../vendor/agenc-wallet/money-operations.js";
import { USDC_MINT } from "../vendor/agenc-wallet/format.js";

/** Optional owner methods. Older bundled clients and services lack this capability. */
export interface UsdcCredit {
  task: string; recipient: string; credit: Money; rentRefund: Money;
}
export interface CreditQuote extends UsdcCredit {
  kind: "collect"; asset: "USDC"; id: string; network: string; expiresAt: number;
  payer: string; creator: string; fee: Money; rent: Money; createRecipientAccount: boolean;
  maximumDebit: Money; retainedSol: Money;
}
interface CreditMethods {
  "wallet.usdcCredits": { params: Record<string, never>; result: UsdcCredit[] };
  "wallet.creditQuote": { params: { task: string; recipient: string; units: string }; result: CreditQuote };
}
declare module "../vendor/agenc-wallet/money-operations.js" {
  interface MoneyMethods extends CreditMethods {}
  interface PaymentOutcome { collected?: Money }
  interface AccountChange {
    usdcCredits?: { kind: "credited" | "collected"; task: string; amount: Money }[];
  }
}

export function validCredit(amount: Money) {
  return amount?.mint === USDC_MINT && amount.decimals === 6 && typeof amount.units === "string" &&
    amount.units === amount.lamports && /^[1-9][0-9]{0,19}$/.test(amount.units) && BigInt(amount.units) <= 0xffff_ffff_ffff_ffffn;
}

export function creditAmount(amount: Money): string {
  const raw = amount.units ?? amount.lamports;
  if (amount.mint !== USDC_MINT || amount.decimals !== 6 || !/^-?\d+$/.test(raw)) return "USDC unavailable";
  const digits = raw.replace(/^-/, "").padStart(7, "0");
  return (raw.startsWith("-") ? "-" : "") + digits.slice(0, -6) + "." + digits.slice(-6) + " USDC";
}

export function matchesCollection(quote: CreditQuote, result: PaymentOutcome, signature?: string) {
  if (result?.id !== quote.id || typeof result.signature !== "string" || !result.signature ||
      (signature && result.signature !== signature) || (result.asset && result.asset !== "USDC")) return false;
  if (result.state === "pending" || result.state === "failed") return result.collected == null;
  return result.state === "confirmed" && !!result.collected && validCredit(result.collected) &&
    result.collected.units === quote.credit.units;
}

/** Bind the approval to the listed credit and to the main balance paying the SOL costs. */
export function matchesCreditQuote(row: UsdcCredit, quote: CreditQuote, main: string, network: string) {
  const sol = (m: Money) => m && m.mint == null && (m.decimals === undefined || m.decimals === 9) &&
    (m.units === undefined || m.units === m.lamports) && typeof m.lamports === "string" && /^\d+$/.test(m.lamports);
  return quote?.kind === "collect" && quote.asset === "USDC" && quote.network === network && quote.payer === main &&
    quote.task === row.task && quote.recipient === row.recipient && validCredit(row.credit) && validCredit(quote.credit) &&
    quote.credit.units === row.credit.units && typeof quote.id === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(quote.id) && Number.isSafeInteger(quote.expiresAt) &&
    [quote.fee, quote.rent, quote.maximumDebit, quote.retainedSol, quote.rentRefund, row.rentRefund].every(sol) &&
    typeof quote.createRecipientAccount === "boolean" && (quote.createRecipientAccount || quote.rent.lamports === "0") &&
    quote.rentRefund.lamports === row.rentRefund.lamports &&
    BigInt(quote.fee.lamports) > 0n && BigInt(quote.maximumDebit.lamports) === BigInt(quote.fee.lamports) + BigInt(quote.rent.lamports);
}
