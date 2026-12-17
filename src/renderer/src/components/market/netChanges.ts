/**
 * A worker quote's net changes, one row per party (rt16-b 5: the Submit card's Details listed
 * "Net change for Job account" twice, $0.28 and -$0.50, for the job's two accounts). Rows the same
 * party name covers are added up within each currency. Addresses stay behind Details.
 */

import type { Money } from "../../../../vendor/agenc-wallet/types.js";

export interface NetChangeRow {
  readonly name: string;
  readonly accounts: readonly string[];
  readonly net: Money;
}

export function netChangeRows(balances: readonly { readonly account: string; readonly net: Money }[] | undefined, who: (address: string) => string): NetChangeRow[] {
  const rows: { name: string; accounts: string[]; mint: string | null; decimals?: number; units: bigint; cents: number | null }[] = [];
  for (const row of balances ?? []) {
    const name = who(row.account);
    const mint = row.net.mint ?? null;
    const raw = row.net.units ?? row.net.lamports;
    const units = /^-?\d+$/u.test(raw) ? BigInt(raw) : 0n;
    const known = rows.find(one => one.name === name && one.mint === mint);
    if (known === undefined) {
      rows.push({ name, accounts: [row.account], mint, decimals: row.net.decimals, units, cents: row.net.usdCents });
      continue;
    }
    known.accounts.push(row.account);
    known.units += units;
    known.cents = known.cents === null || row.net.usdCents === null ? null : known.cents + row.net.usdCents;
  }
  return rows.map(({ name, accounts, mint, decimals, units, cents }) => ({
    name, accounts,
    net: { lamports: units.toString(), usdCents: cents, ...(mint && { mint, decimals, units: units.toString() }) },
  }));
}
