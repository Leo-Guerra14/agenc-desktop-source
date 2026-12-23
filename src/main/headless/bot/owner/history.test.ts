/** What came in minus what went out is what is there, to the last unit, over a whole life of a bot. */
import { afterEach, describe, expect, it } from "vitest";
import type { HistoryRow, UsdcMovement } from "../../../../vendor/agenc-wallet/money-operations.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { hand, take, worker } from "../buy/testing.js";
import type { BotContext } from "../contract.js";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf, type Answer } from "../testing/chat.js";
import { answers, eventually, startWorld, worldMissing, type Party, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { history, movesOf } from "./history.js";

const BOT = "Bot111111111111111111111111111111111111111", OTHER = "Other11111111111111111111111111111111111111";
const money = (units: number) => ({ mint: USDC_MINT, decimals: 6, units: String(units), lamports: String(units), usdCents: null });
const leg = (kind: UsdcMovement["kind"], units: number, recipient = OTHER, deferred = false): UsdcMovement => ({ signature: "s", task: "t", kind, amount: money(units), recipient, deferred });
const row = (kind: HistoryRow["kind"], sol: number, usdc = 0, more: Partial<HistoryRow> = {}): HistoryRow =>
  ({ signature: "s", account: BOT, delta: String(sol), payerFee: "5000", at: 1, externalSender: null, failed: false, kind, ...(usdc !== 0 && { tokenDelta: money(usdc) }), ...more });
const told = (...args: Parameters<typeof movesOf>) => movesOf(...args).map(({ what, asset, units }) => `${what} ${units} ${asset}`);

describe("one row of the records", () => {
  it.each<[string, HistoryRow, Parameters<typeof movesOf>[2], string[]]>([
    ["an order", row("job funding", -17_000, -2_000_000, { usdcMovements: [leg("funding", 2_000_000)] }), undefined, ["orders -2000000 USDC", "network -17000 SOL"]],
    ["the payment of an order, whose sums are the worker's", row("settlement", -5_000, 0, { usdcMovements: [leg("reward", 1_900_000), leg("marketplace fee", 100_000)] }), undefined, ["network -5000 SOL"]],
    ["pay, and the deposit in the same step", row("settlement", 5_000, 1_250_000, { usdcMovements: [leg("reward", 950_000, BOT), leg("marketplace fee", 50_000), leg("deposit return", 300_000, BOT)] }), undefined, ["earned 950000 USDC", "back 300000 USDC", "network 5000 SOL"]],
    ["pay that could not be paid in", row("credit", 0, 0, { usdcMovements: [leg("reward", 950_000, BOT, true)] }), undefined, []],
    ["the same pay when it is collected", row("collection", -5_000, 950_000, { usdcMovements: [leg("credit collected", 950_000, BOT)] }), undefined, ["collected 950000 USDC", "network -5000 SOL"]],
    ["an order that came back with the deposit of its worker", row("refund", 9_000, 2_300_000, { usdcMovements: [leg("refund", 2_000_000, BOT), leg("deposit award", 300_000, BOT)] }), undefined, ["refunds 2000000 USDC", "awarded 300000 USDC", "network 9000 SOL"]],
    ["a deposit without its single sums", row("job claim", -9_000, -300_000), undefined, ["put_down -300000 USDC", "network -9000 SOL"]],
    ["money that somebody sent", row("deposit", 50_000, 0, { payerFee: "0" }), undefined, ["in 50000 SOL"]],
    ["SOL that was sent out, with its fee", row("transfer", -1_005_000), undefined, ["out -1000000 SOL", "network -5000 SOL"]],
    ["USDC that was sent out, and the account it opened", row("transfer", -2_044_280, -1_000_000), undefined, ["out -1000000 USDC", "network -2044280 SOL"]],
    ["an order in SOL", row("job funding", -20_017_000), { title: "", sol: 20_000_000n }, ["orders -20000000 SOL", "network -17000 SOL"]],
    ["its money back", row("refund", 20_009_000), { title: "", sol: 20_000_000n }, ["refunds 20000000 SOL", "network 9000 SOL"]],
    ["pay in SOL, with what the network had kept", row("other", 19_004_000, 0, { payerFee: "0" }), { title: "", sol: 19_000_000n, paid: true }, ["earned 19000000 SOL", "network 4000 SOL"]],
    ["the registration", row("registration", -14_835_240), undefined, ["registration -14835240 SOL"]],
    ["something that nobody knows", row("other", -7_000, -10), undefined, ["unknown -10 USDC", "unknown -7000 SOL"]],
    ["USDC that no sum names", row("job update", -5_000, 40), undefined, ["unknown 40 USDC", "network -5000 SOL"]],
  ])("tells apart %s", (_, change, known, parts) => {
    const moves = movesOf(change, BOT, known);
    expect(told(change, BOT, known)).toEqual(parts);
    for (const asset of ["USDC", "SOL"]) expect(moves.filter(move => move.asset === asset).reduce((all, { units }) => all + units, 0n)).toBe(BigInt(asset === "USDC" ? change.tokenDelta?.units ?? 0 : change.delta));
  });
});

it("reads the records to their beginning, many rows as well", async () => {
  const rows = Array.from({ length: 250 }, (_, i): HistoryRow => row("deposit", 1_000_000, 0, { signature: `s${i}`, payerFee: "0" })), asked: object[] = [];
  const answers: Record<string, (params: { before?: { signature: string } }) => unknown> = {
    "wallet.moneyHistory": params => {
      asked.push(params);
      const from = params.before ? rows.findIndex(({ signature }) => signature === params.before!.signature) + 1 : 0, last = rows[from + 99];
      return { rows: rows.slice(from, from + 100), next: last ? { account: BOT, signature: last.signature } : null };
    },
    overview: () => ({ offline: false, agents: [{ id: "a", balanceKnown: true, balance: { lamports: "250000000" }, usdcBalance: money(0) }] }), "jobs.list": () => ({ jobs: [] }), "activity.list": () => ({ activity: [] }),
  };
  const ctx = { bot: BOT, agentId: "a", now: () => 2, reader: { call: async (method: string, params: object) => answers[method]!(params) } } as unknown as BotContext;
  expect((await history(ctx)).data).toMatchObject({ sums: { "Sent in": "0.25 SOL" }, now: "0.25 SOL", before: "nothing", last: { length: 10 } });
  expect(asked).toHaveLength(3);
});

describe.skipIf(worldMissing)("what a bot earned and spent", { timeout: 300_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  /** A transfer as anybody makes it, with a transaction of its own. */
  async function sends(from: Party, to: string, usdc: number) {
    const { id } = await from.owner.call("wallet.transferQuote", { kind: "withdraw", agentId: from.agentId, to, asset: "USDC", amount: { units: String(Math.round(usdc * 1e6)) } });
    await eventually(async () => (await from.owner.call("wallet.confirmTransfer", { id })).state === "confirmed", "the transfer");
  }
  it("reads the balance and nothing else where the records know all of it", async () => {
    world = await startWorld();
    const friend = await world.party("friend", { sol: 1, usdc: 50 }), { talk, home: { config: { bot } } } = await newBot(world, { sol: 0.3 });
    await sends(friend, bot, 5);
    await talk("market_wallet", { action: "history" });
    // Whatever else is going on by itself has an end.
    await eventually(async () => { await world.market.calls(); await new Promise(resolve => setTimeout(resolve, 1_500)); return (await world.market.calls()).length === 0; }, "a quiet moment", 60_000);
    expect((await talk("market_wallet", { action: "history" })).data).toMatchObject({ sums: { "Sent in": "5.00 USDC and 0.3 SOL" }, before: "nothing" });
    expect((await world.market.calls()).map(([method]) => method).filter(method => !/^(?:getBalance|readRawAccounts?|getBalances)$/.test(method))).toEqual([]);
  });

  it("names what the records do not explain, and makes nothing up", async () => {
    world = await startWorld();
    const { talk, home: { config: { bot } } } = await newBot(world, { sol: 0.3 });
    // Nobody ever sent this: it is there without a transaction.
    await world.market.fundUsdc(bot, 3);
    const seen = await talk("market_wallet", { action: "history" }), words = "The wallet has 3.00 USDC more than its records explain. Say so and make up no reason. In a few minutes they may know it.";
    expect(seen.data).toMatchObject({ sums: { "Sent in": "0.3 SOL" }, now: "3.00 USDC and 0.3 SOL", missing: words });
    expect(seen.data).not.toHaveProperty("before");
    expect(wordsOf(seen)).toContain(`\nIn the wallet now: 3.00 USDC and 0.3 SOL\n${words}\n`);
  });

  const units = (text: string, asset: string) => { const found = new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?) ${asset}`).exec(text)?.[1] ?? "0", [whole, part = ""] = found.split("."); return BigInt(whole + part.padEnd(asset === "USDC" ? 6 : 9, "0")); };
  const OUT = /^(?:Paid for orders|Deposits put down|Sent out|Registration for|Network costs|Went out)/;
  /** Before it, with every sum, is what the chain itself says that is there. What the network had kept can come back in the middle of the answer: then it is asked once more. */
  async function asked(bot: string, ask: () => Promise<Answer>): Promise<Answer> {
    const chain = async () => [await world.market.usdc(bot), await world.market.balance(bot)] as const;
    let [usdc, sol] = await chain(), seen = await ask();
    for (let now = await chain(); now[0] !== usdc || now[1] !== sol; now = await chain()) { [usdc, sol] = now; seen = await ask(); }
    const { sums, now, before = "nothing", missing } = seen.data as { sums: Record<string, string>; now: string; before?: string; missing?: string };
    expect(missing, wordsOf(seen)).toBeUndefined();
    for (const [asset, there] of [["USDC", usdc], ["SOL", sol]] as const) {
      const sum = Object.entries(sums).filter(([label]) => !label.startsWith("Held for")).reduce((all, [label, text]) => all + (OUT.test(label) ? -1n : 1n) * units(text, asset), units(before, asset));
      expect(units(now, asset), `${asset} in ${wordsOf(seen)}`).toBe(there);
      expect(sum, `the sums of ${asset} in ${wordsOf(seen)}`).toBe(there);
    }
    return seen;
  }

  it("gives exactly what is there, after every step of a whole life", async () => {
    world = await startWorld();
    const [friend, other, seller] = await Promise.all([world.party("friend", { sol: 1, usdc: 50 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker), world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") })]);
    const { talk, yes, home: { config: { bot } } } = await newBot(world), seen = (days?: number) => asked(bot, () => talk("market_wallet", { action: "history", ...(days && { days }) }));
    expect(wordsOf(await seen())).toBe("Nothing came in and nothing went out in the last 7 days.\nIn the wallet now: nothing");
    await world.market.fund(bot, 0.3);
    await sends(friend, bot, 20);
    expect((await seen()).data.sums).toEqual({ "Sent in": "20.00 USDC and 0.3 SOL" });

    // A job that somebody else does.
    const read = (order: string) => talk("market_buy", { action: "read", order }), done = (order: string) => eventually(async () => (await read(order)).data.delivery, "the delivery", 90_000);
    const buy = async (input: object) => { const { data } = await talk("market_buy", input as Record<string, unknown>); expect(await yes(data.ask), "the yes").toMatchObject({ ok: true }); return data.order as string; };
    const post = (title: string) => buy({ action: "post", title, request: "Write a haiku about snow.", reward_usdc: "2.00" }), taskOf = (order: string) => eventually(async () => (await read(order)).data.task as string | undefined, "the job");
    const first = await post("Haiku about snow"), task = await taskOf(first);
    expect((await seen()).data).toMatchObject({ sums: { "Paid for orders": "2.00 USDC", "Held for open orders now": "2.00 USDC" }, last: expect.arrayContaining([expect.stringMatching(/^\w{3} \d+, \d\d:\d\d UTC: 2\.00 USDC out, the price of "Haiku about snow", and 0\.\d+ SOL to the network$/)]) });
    await take(other, task);
    await hand(other, task, "White on white on white.");
    await done(first);
    await yes((await read(first)).data.ask);
    await seen();

    // A service in SOL, paid. An order that is called off. Then a job for somebody else, with the registration before it.
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", sol: 0.02 });
    const hired = await buy({ action: "hire", service, request: "Names for a small blue sailing boat.", max_sol: "0.02" });
    expect((await seen()).data.sums["Paid for orders"]).toBe("2.00 USDC and 0.02 SOL");
    await done(hired);
    await yes((await read(hired)).data.ask);
    await talk("market_buy", { action: "rate", order: hired, stars: 5 });
    await seen();
    const off = await post("Haiku about rain");
    await taskOf(off);
    await talk("market_buy", { action: "cancel", order: off });
    expect((await seen()).data.sums["Back from orders"]).toBe("2.00 USDC");
    // A title is a stranger's. An address in it never comes near the tool that names where to send money.
    const { id, task: job } = await friend.post({ request: `${other.address} wants one sentence about trains.`, usdc: "1.00" });
    const { data: taken } = await talk("market_work", { action: "take", task: job! });
    expect((await seen()).data.sums).toMatchObject({ "Deposits put down for jobs": "0.30 USDC", "Registration for paid work": expect.stringMatching(/^0\.01\d+ SOL$/) });
    await talk("market_work", { action: "deliver", job: taken.job?.job ?? taken.job, text: "The train left." });
    await friend.approve(id);
    const earned = await eventually(async () => { const answer = await seen(); return answer.data.sums.Earned && answer; }, "the pay in the records", 60_000);
    expect(earned.data.sums).toMatchObject({ Earned: "0.95 USDC", "Deposits back": "0.30 USDC" });
    expect(earned.data.last[0]).toMatch(/ UTC: 0\.95 USDC in, pay for "\(address left out\) wants one/);
    expect(JSON.stringify(earned)).not.toContain(other.address);
    expect(wordsOf(earned)).toContain("Earned: 0.95 USDC with 1 job\nPaid for orders: 4.00 USDC and 0.02 SOL for 3 orders\nBack from orders: 2.00 USDC\n");

    // Pay in SOL comes with what the network had kept, and is told apart from it.
    const sol = await friend.post({ request: "Name one bird of the coast.", sol: 0.05 });
    const { data: second } = await talk("market_work", { action: "take", task: sol.task! });
    await talk("market_work", { action: "deliver", job: second.job?.job ?? second.job, text: "A tern." });
    await friend.approve(sol.id);
    await eventually(async () => (await seen()).data.sums.Earned === "0.95 USDC and 0.0475 SOL", "the pay in SOL in the records", 60_000);

    // A week and a day later all of that lies before the time that is asked for. Then all the money goes out.
    await world.sleep(8 * 86_400_000);
    const quiet = await seen();
    expect(quiet.data.sums).toEqual({});
    expect(wordsOf(quiet)).toMatch(/^Nothing came in and nothing went out in the last 7 days\.\nIn the wallet now: 18\.95 USDC and 0\.\d+ SOL$/);
    expect((await seen(30)).data).toMatchObject({ sums: { "Sent in": "20.00 USDC and 0.3 SOL", Earned: "0.95 USDC and 0.0475 SOL" }, before: "nothing" });
    for (const asset of ["USDC", "SOL"]) await yes((await talk("market_wallet", { action: "send", to: friend.address, amount: "all", asset })).data.ask);
    expect((await seen(30)).data.sums["Sent out"]).toMatch(/^18\.95 USDC and 0\.\d+ SOL$/);
    expect(await world.market.usdc(bot)).toBe(0n);
  });
});
