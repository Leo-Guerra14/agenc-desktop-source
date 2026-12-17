/**
 * Which balance pays a hire or a posted request, said in the market_hire and
 * market_post answers (rt6 tester A bug 5: the agent said "paid from the
 * agent's own Market balance" while the card said "Moves $1.73 from your main
 * balance"). The wallet decides the payer with its quote: the approval's
 * `fromMain` says it while the person has not answered; a job placed at once,
 * with no approval, is paid from the agent's own money.
 */
import { approvalFromMain, usdcUnits } from "../../shared/market.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { ApprovalView, JobView } from "../../vendor/agenc-wallet/types.js";
import type { MarketToolResult } from "../../vendor/agenc-wallet/tools.js";

export interface Payer {
  /** True: the person's main balance pays. False: the agent's own money. */
  readonly main: boolean;
  readonly agentName: string | null;
  readonly usdc: boolean;
}

const STARTS = new Set(["market.hire", "market.post", "market.postContest", "jobs.callOutcome"]);

/** The payer a hire's or a request's start names, or null when it does not say. */
export function payerOf(answer: unknown): Payer | null {
  if (answer === null || typeof answer !== "object") return null;
  const { job, approval } = answer as { job?: JobView; approval?: ApprovalView | null };
  if (job?.status === "declined" || job?.status === "failed") return null;
  const usdc = usdcUnits(approval?.price ?? job?.price ?? approval?.fromMain) !== null;
  const agentName = approval?.agentName ?? null;
  const jobMain = job?.role === "buying" ? job.approvalInMarket : undefined;
  const main = approval ? approvalFromMain(approval) : null;
  // For a USDC price, zero SOL alone cannot tell us who pays. The buying
  // job carries the wallet's payer choice even before the person answers.
  if (typeof jobMain === "boolean" && (!approval || (usdc && !approval.fromMain?.mint && !main))) {
    return { main: jobMain, agentName, usdc };
  }
  return main === null ? null : { main, agentName, usdc };
}

/** A connection that keeps the payer the last hire or request start named. */
export function watchingPayer(client: WalletClient): { readonly client: WalletClient; payer(): Payer | null } {
  let seen: Payer | null = null;
  return {
    payer: () => seen,
    client: {
      role: client.role,
      agentId: client.agentId,
      close: () => client.close(),
      call: (async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
        const result = await (client.call as (m: string, p: unknown, o?: { signal?: AbortSignal }) => Promise<unknown>)(method, params, options);
        if (STARTS.has(method)) seen = payerOf(result) ?? seen;
        return result;
      }) as WalletClient["call"],
    },
  };
}

/** The answer with the payer said: in its message, and as `paid_from`. A refusal or a no is left as it is. */
export function withPayer<T extends MarketToolResult>(answer: T, payer: Payer | null): T {
  if (payer === null || !answer.ok || typeof answer.message !== "string") return answer;
  const agent = payer.agentName ? `${payer.agentName}'s own money` : "this agent's own money";
  // The person's own words (rt13-a bug 4): agents repeated "the user's main balance" to them.
  const from = payer.main ? "the person's main balance, not from this agent's own money" : `${agent}, not from the person's main balance`;
  const waiting = /^(?:Waiting for|Asked) the user to approve\b/.test(answer.message);
  const action = payer.usdc
    ? (waiting ? "If they approve, the USDC comes" : "The USDC came")
    : (waiting ? "If they approve, it is paid" : "Paid");
  const said = `${action} from ${from}.` +
    (payer.main ? ' To them it is "your main balance".' : ' To them, the person\'s main balance is "your main balance".') +
    (payer.usdc ? " Fees and rent use SOL." : "");
  return { ...answer, message: `${answer.message} ${said}`, paid_from: payer.main ? "main_balance" : "agent_own_money" };
}
