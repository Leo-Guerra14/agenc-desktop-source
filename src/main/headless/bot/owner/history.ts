/**
 * What came into the bot's wallet and what went out, from the wallet service's own records: one row for every transaction,
 * with the exact change it made. Each row is told apart by what it was for. What the records do not say is never made up:
 * it stands there as unknown, and money that no row explains is named.
 */
import type { HistoryCursor, HistoryRow } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { Amount, BotContext, ToolAnswer } from "../contract.js";
import { amountOf, shortSol, sumWords } from "../money.js";
import { OTHERS_WORDS, quoted, when } from "../words.js";

/** What a sum was for. `network`: fees, what the network keeps for a record, and the deposits it takes in SOL. */
type For = "earned" | "orders" | "refunds" | "put_down" | "back" | "awarded" | "collected" | "in" | "out" | "registration" | "network" | "unknown";
interface Move { what: For; asset: Amount["asset"]; units: bigint }
/** A job or an order as the records name it. In SOL its price goes in one sum with the network's costs, so it tells them apart. `paid`: this very row brought it, the bot did that job. */
interface Known { title: string; sol: bigint; paid?: boolean }

const PLUS: Readonly<Record<string, For>> = { reward: "earned", "operator fee": "earned", "referrer fee": "earned", refund: "refunds", "deposit return": "back", "bond return": "back",
  "deposit award": "awarded", "bond award": "awarded", "credit collected": "collected" };
const MINUS: Readonly<Record<string, For>> = { funding: "orders", "deposit posted": "put_down", "bond posted": "put_down" };
/** What USDC was for where a row does not name its single sums: what came in, and what went out. */
const BY_STEP: Partial<Record<HistoryRow["kind"], readonly [For, For]>> = { deposit: ["in", "out"], transfer: ["in", "out"], settlement: ["earned", "unknown"], "job funding": ["unknown", "orders"],
  refund: ["refunds", "unknown"], "job claim": ["unknown", "put_down"], "job delivery": ["back", "unknown"], "job release": ["back", "unknown"], collection: ["collected", "unknown"] };

/** Every unit of a row, by what it was for. Together they are exactly the change that it made. */
export function movesOf(row: HistoryRow, bot: string, known?: Known): Move[] {
  const moves: Move[] = [], add = (asset: Amount["asset"], what: For, units: bigint) => { if (units !== 0n) moves.push({ what, asset, units }); };
  let left = BigInt(row.tokenDelta?.units ?? 0);
  for (const { kind, amount, recipient, deferred } of row.usdcMovements ?? []) {
    const units = BigInt(amountOf(amount).units), plus = PLUS[kind], minus = MINUS[kind];
    // A row names all sums of its transaction, also those of the other side.
    if (deferred || (plus ? recipient !== bot : !minus || left > -units)) continue;
    add("USDC", (plus ?? minus)!, plus ? units : -units);
    left -= plus ? units : -units;
  }
  add("USDC", (BY_STEP[row.kind] ?? ["unknown", "unknown"])[left > 0n ? 0 : 1]!, left);

  const { kind, tokenDelta } = row, price = known?.sol ?? 0n;
  let rest = BigInt(row.delta);
  const part = (what: For, units: bigint) => { add("SOL", what, units); rest -= units; };
  if (known?.paid) part("earned", price);
  else if (kind === "other") part("unknown", rest);
  else if (kind === "registration" || kind === "stake return") part("registration", rest);
  else if ((kind === "deposit" || kind === "transfer") && !tokenDelta) part(rest > 0n ? "in" : "out", rest + BigInt(row.payerFee));
  else if (kind === "job funding") part("orders", -price);
  else if (kind === "refund") part("refunds", price);
  add("SOL", "network", rest);
  return moves;
}

const net = (moves: readonly Move[], asset: Amount["asset"], what?: For): bigint =>
  moves.reduce((all, move) => move.asset === asset && (what === undefined || move.what === what) ? all + move.units : all, 0n);
/** Only what is above nothing, in words. */
const said = (usdc: bigint, sol: bigint): string => sumWords([{ asset: "USDC", units: String(usdc > 0n ? usdc : 0n) }, { asset: "SOL", units: String(sol > 0n ? sol : 0n) }]);

/** Every row the wallet service has of this wallet, the newest first. Its own list, so nothing is asked of the network. `anew`: it reads first what the network has since. */
async function rowsOf(ctx: BotContext, anew: boolean): Promise<HistoryRow[]> {
  const rows: HistoryRow[] = [];
  for (let before: HistoryCursor | null | undefined; before !== null;) {
    const page: { rows: HistoryRow[]; next: HistoryCursor | null } = await ctx.reader.call("wallet.moneyHistory", { account: ctx.bot, limit: 100, ...(before ? { before } : !anew && { kept: true as const }) });
    rows.push(...page.rows);
    before = page.next;
  }
  return rows;
}
interface Purse { usdc: bigint; sol: bigint; /** USDC of orders that have not ended. */ held: bigint }
/** Read now: whoever asks what came in has often just sent money. */
async function purseOf(ctx: BotContext): Promise<Purse | null> {
  const view = await ctx.reader.call("overview", { fresh: true }).catch(() => null), bot = view?.agents.find(({ id }) => id === ctx.agentId);
  return bot?.balanceKnown && bot.usdcBalance && !view!.offline ? { usdc: BigInt(amountOf(bot.usdcBalance).units), sol: BigInt(bot.balance.lamports), held: BigInt(bot.usdcHeld ? amountOf(bot.usdcHeld).units : 0) } : null;
}
/** What a row was about. The titles are words of whoever wrote the job. */
async function knownOf(ctx: BotContext): Promise<(row: HistoryRow) => Known | undefined> {
  const [{ jobs }, { activity }] = await Promise.all([ctx.reader.call("jobs.list", { agentId: ctx.agentId, limit: 200 }), ctx.reader.call("activity.list", { limit: 500 })]);
  const all = new Map(jobs.flatMap(({ id, task, title, role, price }) => [id, ...(task ? [task] : [])].map(name => [name, { title, sol: role === "working" || price.mint ? 0n : BigInt(price.lamports) }] as const)));
  // Pay in SOL comes in a transaction of its buyer, and only this note says what reached the wallet.
  const pay = new Map(activity.flatMap(({ kind, jobId, amount, signature }) => kind === "earned" && jobId && signature && amount && !amount.mint ? [[signature, { title: all.get(jobId)?.title ?? "", sol: BigInt(amount.lamports), paid: true }] as const] : []));
  return ({ signature, jobId = "" }) => pay.get(signature) ?? all.get(jobId);
}

const DAY = 86_400_000, LINES = 10;
/** The network shows a payment, and a little later the transaction that made it. */
const AGAIN_MS = 3_000;
/** Below this it is a network fee, and nobody asks for it. */
const DUST = 100_000n;
const LINE: Readonly<Record<Exclude<For, "network">, string>> = { earned: "pay for", orders: "the price of", refunds: "money back for", put_down: "deposit for", back: "deposit back for", awarded: "deposit of the worker who did not deliver", collected: "pay that could not come in before, for",
  in: "sent", out: "sent", registration: "registration for paid work", unknown: "the records do not name it" };
/** "Dec 22, 14:05 UTC: 0.30 USDC out, deposit for "Boat names", and 0.0019 SOL to the network". Null: only the network took or gave something. Its sum says that. */
function lineOf(row: HistoryRow, moves: readonly Move[], known?: Known): string | null {
  const parts = [...new Set(moves.map(({ what }) => what))].flatMap(what => {
    if (what === "network") return [];
    const usdc = net(moves, "USDC", what), sol = net(moves, "SOL", what), into = usdc > 0n || sol > 0n;
    return [`${into ? said(usdc, sol) : said(-usdc, -sol)} ${LINE[what] === "sent" ? "sent " : ""}${into ? "in" : "out"}${LINE[what] === "sent" ? "" : `, ${LINE[what]}`}${/(?:for|of)$/.test(LINE[what]) ? ` ${known ? quoted(known.title) : "a job"}` : ""}`];
  });
  if (!parts.length) return null;
  const network = net(moves, "SOL", "network");
  if (network >= DUST || network <= -DUST) parts.push(network > 0n ? `${said(0n, network)} back from the network` : `${said(0n, -network)} to the network`);
  return `${row.at ? when(row.at) : "At an unknown time"}: ${shortSol(parts.join(", and "))}`;
}

const several = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
/** Everything for so many days back. The sums and what was there before them give what is there now, to the last unit. */
export async function history(ctx: BotContext, days = 7): Promise<ToolAnswer> {
  let rows: HistoryRow[] = [], now: Purse | null = null, gap: { usdc: bigint; sol: bigint } | null = null;
  const known = await knownOf(ctx).catch(() => () => undefined), sorted = (list: readonly HistoryRow[]) => list.flatMap(row => movesOf(row, ctx.bot, known(row)));
  // The records here know nearly always all of what is there. When they do not, the last of it came a moment ago, and the network is asked what it was.
  for (const look of [0, 1, 2]) {
    if (look === 2) await new Promise(resolve => setTimeout(resolve, AGAIN_MS));
    [rows, now] = [await rowsOf(ctx, look > 0), await purseOf(ctx)];
    const all = sorted(rows);
    gap = now && { usdc: now.usdc - net(all, "USDC"), sol: now.sol - net(all, "SOL") };
    if (gap?.usdc === 0n && gap.sol === 0n) break;
  }
  const from = ctx.now() - days * DAY, recent = rows.filter(({ at }) => at !== null && at >= from), moves = sorted(recent);
  const whole = gap?.usdc === 0n && gap.sol === 0n, before = whole ? { usdc: now!.usdc - net(moves, "USDC"), sol: now!.sol - net(moves, "SOL") } : null;
  const of = (what: For, sign = 1n) => said(sign * net(moves, "USDC", what), sign * net(moves, "SOL", what)), often = (what: For) => recent.filter(row => movesOf(row, ctx.bot, known(row)).some(move => move.what === what)).length;
  const sums: [string, string, string?][] = [["Earned", of("earned"), ` with ${several(often("earned"), "job")}`], ["Paid for orders", of("orders", -1n), ` for ${several(often("orders"), "order")}`], ["Back from orders", of("refunds")], ["Held for open orders now", often("orders") && now ? said(now.held, 0n) : "nothing"],
    ["Deposits put down for jobs", of("put_down", -1n)], ["Deposits back", of("back")], ["Deposits of workers who did not deliver", of("awarded")], ["Pay that could not come in before", of("collected")], ["Sent in", of("in")], ["Sent out", of("out", -1n)],
    ["Registration for paid work", of("registration", -1n), ", and most of it comes back when paid work is stopped for good"], ["Back from the registration", of("registration")], ["Network costs", of("network", -1n)], ["Back from the network", of("network")], ["Came in, and the records do not say what for", of("unknown")], ["Went out, and the records do not say what for", of("unknown", -1n)]];
  const told = sums.filter(([, amount]) => amount !== "nothing"), has = now ? said(now.usdc, now.sol) : null, had = before && said(before.usdc, before.sol);
  const missing = whole ? "" : !gap ? "What the wallet has now could not be read, so nobody has checked these sums against it." : [[said(gap.usdc, gap.sol), "more"], [said(-gap.usdc, -gap.sol), "less"]].filter(([amount]) => amount !== "nothing")
    .map(([amount, word]) => `The wallet has ${amount} ${word} than its records explain. Say so and make up no reason. In a few minutes they may know it.`).join(" ");
  const text = [told.length ? `The last ${several(days, "day")}, since ${when(from)}:` : `Nothing came in and nothing went out in the last ${several(days, "day")}.`, ...told.map(([label, amount, more = ""]) => `${label}: ${amount}${more}`),
    has && `In the wallet now: ${has}${told.length && had ? `. Before all this: ${had}` : ""}`, missing, told.length ? "Answer only what they asked, in one or two sentences. The last movements with their day stand in data." : ""].filter(Boolean).join("\n");
  return { ok: true, text: shortSol(text), data: { about: OTHERS_WORDS, since: new Date(from).toISOString(), sums: Object.fromEntries(told.map(([label, amount]) => [label, amount])), ...(has && { now: has }), ...(had && { before: had }), ...(missing && { missing }),
    last: rows.flatMap(row => lineOf(row, movesOf(row, ctx.bot, known(row)), known(row)) ?? []).slice(0, LINES) } };
}
