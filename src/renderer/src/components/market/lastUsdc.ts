/**
 * The last USDC balance the wallet sent for each of its addresses, and when.
 *
 * While the Solana connection is paused the wallet sends the last SOL
 * balances and no USDC (`usdcBalance` null), also right after a start, so
 * Home keeps the last figures itself, across starts. They are only shown,
 * with their age: what moves money reads a fresh balance (`freshUsdcAmount`).
 */

import type { Money, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { usdcUnits } from "../../../../shared/market.js";

const KEY = "agenc-desktop:market-usdc";

type Account = Pick<WalletOverview["main"], "address" | "usdcBalance" | "usdcFrozen">;
interface LastUsdc {
  readonly units: string;
  readonly frozen: boolean;
  readonly at: number;
}

/** By network, then address. Read as it is: what is used of it is checked (`withLastUsdc`). */
function readKept(): Record<string, Record<string, LastUsdc> | undefined> {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Keep the USDC this overview read, for the accounts it names. One it did not read keeps its last. Never throws. */
export function keepUsdc({ network, main, agents }: Pick<WalletOverview, "network" | "main" | "agents">, now = Date.now()): void {
  try {
    const kept = readKept();
    const next: Record<string, LastUsdc> = {};
    for (const { address, usdcBalance, usdcFrozen } of [main, ...agents] as readonly Account[]) {
      const units = usdcUnits(usdcBalance);
      const last = units === null ? kept[network]?.[address] : { units: String(units), frozen: usdcFrozen === true, at: now };
      if (last !== undefined) next[address] = last;
    }
    window.localStorage.setItem(KEY, JSON.stringify({ ...kept, [network]: next }));
  } catch {
    // Not kept: the next pause says that USDC is being read.
  }
}

/** This account with its last USDC balance, and when that was read, where the wallet sent none this time. */
export function withLastUsdc<T extends Account>(network: WalletOverview["network"], account: T): T & { readonly usdcReadAt?: number } {
  if (account.usdcBalance !== null) return account;
  const last = readKept()[network]?.[account.address];
  const usdcBalance: Money = { mint: USDC_MINT, decimals: 6, units: String(last?.units), lamports: String(last?.units), usdCents: null };
  const units = usdcUnits(usdcBalance);
  if (last === undefined || units === null || units < 0n || !Number.isFinite(last.at)) return account;
  return { ...account, usdcBalance, usdcFrozen: last.frozen === true, usdcReadAt: last.at };
}
