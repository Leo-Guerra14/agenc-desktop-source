import { createHash } from "node:crypto";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { buttonNamed, installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  Object.assign(dom.window, { setInterval, clearInterval });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  (await import("../src/renderer/src/market.js")).forgetMarketPanel();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function cancellable(kind: JobView["kind"], status: "starting" | "waiting" = "waiting") {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { USDC_MINT } = await import("../src/vendor/agenc-wallet/format.js");
  const job: JobView = {
    ...deliveredJob(), kind, status, statusText: "Waiting.", result: null, canApprove: false, autoApproveAt: null,
    price: kind === "request"
      ? { mint: USDC_MINT, decimals: 6, units: "1000000", lamports: "1000000", usdCents: 100 }
      : { lamports: "5000001", usdCents: null },
    firstRecordCost: { lamports: "1300000", usdCents: 13 },
  };
  const amount = kind === "request" ? "reward of 1.000000 USDC" : "price of 0.005000001 SOL";
  const refundQuote = `Cancelling refunds the full ${amount} to the payer. Cleanup returns the refundable SOL rent actually paid. ` +
    "Cancellation and cleanup each cost up to 0.000005 SOL in network fees. The one-time marketplace record costs 0.0013 SOL. Fees and permanent rent stay paid.";
  const whole: JobView & { refundQuote?: string } = { ...job, refundQuote };
  // The mini DOM has no native dialog. Chromium sends 'cancel' on Escape.
  vi.stubGlobal("HTMLElement", MiniElement);
  const create = dom.document.createElement.bind(dom.document);
  vi.spyOn(dom.document, "createElement").mockImplementation(tag => {
    const node = create(tag);
    if (tag === "dialog") Object.assign(node, {
      showModal() { node.setAttribute("open", ""); }, close() { node.removeAttribute("open"); },
    });
    return node;
  });
  const marketCall = vi.fn(async (method: string) => method === "jobs.reviewRecord"
    ? { ok: true, result: { entries: [], historyAvailable: true, termsAvailable: true, quote: null } }
    : { ok: true, result: { job: whole } });
  const refresh = vi.fn();
  dom.window.agenc = { timeline: true, marketCall };
  const draw = (row = job, jobsStale = false) => act(async () => {
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: [row], working: [], jobsStale } as never,
      role: "buying", onRole() {}, focusJobId: job.id, onFocused() {}, onFindSomeone() {}, refresh,
    }));
  });
  await draw();
  expect(marketCall).toHaveBeenCalledExactlyOnceWith("jobs.get", { jobId: job.id });
  marketCall.mockClear();
  const ask = () => act(async () => {
    buttonNamed(dom, kind === "request" ? "Cancel and get the reward back" : "Cancel and get the price back")!.dispatchEvent(new MiniEvent("click"));
  });
  return { job, marketCall, refresh, ask, draw, refundQuote };
}

it.each(["starting", "waiting"] as const)("keeps a %s job on Escape or Keep and sends exactly one refund after confirmation", async status => {
  const { job, marketCall, refresh, ask, refundQuote } = await cancellable("request", status);
  expect(dom.document.body.textContent).not.toContain(refundQuote);
  await ask();
  expect(marketCall).not.toHaveBeenCalled();
  const dialog = dom.document.querySelector("dialog[open]")!;
  expect(dialog.textContent).toContain(refundQuote);
  expect(dialog.textContent).toContain("1.000000 USDC");
  expect(dialog.textContent).toContain("Collect any credits on Home.");
  expect(dialog.textContent).toMatch(/job closes/i);
  expect(dialog.textContent).toContain("$0.13");
  expect(dom.document.activeElement).toBe(buttonNamed(dom, "Keep job"));
  await act(async () => { dialog.dispatchEvent(new MiniEvent("cancel", { bubbles: false })); });
  expect(dom.document.querySelector("dialog")).toBeNull();
  await ask();
  await act(async () => { buttonNamed(dom, "Keep job")!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(marketCall).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  await ask();
  await act(async () => {
    const confirm = buttonNamed(dom, "Cancel job")!;
    confirm.dispatchEvent(new MiniEvent("click"));
    confirm.dispatchEvent(new MiniEvent("click"));
  });
  expect(marketCall).toHaveBeenCalledExactlyOnceWith("jobs.refund", { jobId: job.id });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(buttonNamed(dom, "Cancel and get the reward back")!.hasAttribute("disabled")).toBe(true);
});

it("drops a starting hire's confirmation if the refreshed job has no quote, even when the list still has one", async () => {
  const { job, marketCall, ask, draw, refundQuote } = await cancellable("hire", "starting");
  await ask();
  expect(dom.document.querySelector("dialog")!.textContent).toContain(refundQuote);
  marketCall.mockResolvedValueOnce({ ok: true, result: { job } });
  const listed = { ...job, updatedAt: job.updatedAt + 1, refundQuote };
  await draw(listed);
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(buttonNamed(dom, "Cancel and get the price back")).toBeUndefined();
  expect(marketCall).toHaveBeenCalledExactlyOnceWith("jobs.get", { jobId: job.id });
});

it("shows a refusal and asks again before another cancel attempt", async () => {
  const { marketCall, refresh, ask } = await cancellable("request");
  marketCall.mockRejectedValueOnce(new Error("Not enough money to cancel."));
  await ask();
  expect(marketCall).not.toHaveBeenCalled();
  await act(async () => { buttonNamed(dom, "Cancel job")!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.body.textContent).toContain("Not enough money to cancel.");
  expect(refresh).not.toHaveBeenCalled();
  expect(buttonNamed(dom, "Cancel and get the reward back")!.hasAttribute("disabled")).toBe(false);
  await ask();
  expect(dom.document.activeElement).toBe(buttonNamed(dom, "Keep job"));
  expect(marketCall).toHaveBeenCalledTimes(1);
});

it("shows the exact SOL price and drops the open confirmation if the job is stale or no longer cancellable", async () => {
  const { job, marketCall, ask, draw } = await cancellable("hire");
  await ask();
  expect(dom.document.querySelector("dialog")).not.toBeNull();
  expect(dom.document.querySelector("dialog")!.textContent).toContain("0.005000001 SOL");
  await draw(job, true);
  expect(buttonNamed(dom, "Cancel job")).toBeUndefined();
  await draw();
  expect(dom.document.querySelector("dialog")).toBeNull();
  await ask();
  await draw({ ...job, price: { ...job.price, lamports: "9000000" } });
  expect(dom.document.querySelector("dialog")).toBeNull();
  await ask();
  await draw({ ...job, status: "working", canRefund: false });
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(marketCall.mock.calls.map(([method]) => method)).not.toContain("jobs.refund");
});

it.each([true, false])("holds Approve while the file read is pending, then respects the check (passed %s)", async passed => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), id: "files-" + passed };
  const approvals: unknown[] = [];
  let terms = 0;
  dom.window.agenc = {
    timeline: true,
    marketCall: async (method: string, params: Record<string, unknown>) => {
      if (method === "jobs.approve") {
        approvals.push(params);
        return { ok: true, result: null };
      }
      if (method !== "jobs.reviewRecord") throw Error(method);
      // The short history read must never authorize the pending terms quote.
      const pending = params.termsOnly && ++terms === 1;
      const verified = !params.termsOnly || passed;
      const quote = { id: "checked", submissionCount: 1, deliveryHash: job.result!.hash, actions: ["reject"], fee: job.price,
        canPay: pending ? null : verified, ...(!pending && { missingRequiredFiles: verified ? [] : ["report.txt"] }) };
      return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
    },
  };
  await act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [job], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"));
  expect(dom.document.body.textContent).toContain("Still checking the files.");
  expect(dom.document.body.textContent).not.toContain("Payment is unavailable");
  expect(pay()?.hasAttribute("disabled")).toBe(true);
  await act(async () => { pay()!.dispatchEvent(new MiniEvent("click")); });
  expect(approvals).toEqual([]);
  await advance(9_999);
  expect(terms).toBe(1);
  await advance(1);
  expect(terms).toBe(2);
  expect(dom.document.body.textContent).not.toContain("Still checking");
  if (passed) {
    expect(pay()?.hasAttribute("disabled")).toBe(false);
    await act(async () => { pay()!.dispatchEvent(new MiniEvent("click")); });
    expect(approvals).toEqual([{ jobId: job.id, quoteId: "checked" }]);
  } else {
    expect(dom.document.body.textContent).toContain("Missing: report.txt");
    expect(pay()).toBeUndefined();
    expect(approvals).toEqual([]);
  }
});

it.each(["approval", "deadline"])("replaces the quote when the buyer's %s changes during history", async change => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), canApprove: change !== "approval" };
  let release!: () => void;
  const history = new Promise<void>(resolve => { release = resolve; });
  const approvals: unknown[] = [];
  let terms = 0, pages = 0;
  dom.window.agenc = {
    timeline: true,
    marketCall: async (method: string, params: Record<string, unknown>) => {
      if (method === "jobs.approve") {
        approvals.push(params);
        return { ok: true, result: null };
      }
      if (method !== "jobs.reviewRecord") throw Error(method);
      const first = params.termsOnly && ++terms === 1;
      if (!params.termsOnly && ++pages === 1) await history;
      // The first history page already knows about the update. Only the terms read can supply the quote.
      const quote = first && !job.canApprove ? null : {
        id: first ? "previous" : "current", submissionCount: first ? 1 : 2, deliveryHash: job.result!.hash,
        canPay: true, actions: ["reject"], fee: job.price,
      };
      return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
    },
  };
  const draw = (row: JobView) => act(async () => {
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: [row], working: [] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    }));
  });
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"));
  await draw(job);
  expect([terms, pages]).toEqual([1, 1]);
  if (job.canApprove) expect(pay()?.hasAttribute("disabled")).toBe(false);
  const next = { ...job, updatedAt: job.updatedAt + 1, canApprove: true,
    autoApproveAt: change === "deadline" ? job.autoApproveAt! + 60_000 : job.autoApproveAt };
  await draw(next);
  expect.soft(pay()?.hasAttribute("disabled")).not.toBe(false);
  await act(async () => release());
  await draw({ ...next });
  await advance(9_999);
  expect(terms).toBe(1);
  await advance(1);
  expect(pay()?.hasAttribute("disabled")).toBe(false);
  await act(async () => { pay()!.dispatchEvent(new MiniEvent("click")); });
  expect(approvals).toEqual([{ jobId: job.id, quoteId: "current" }]);
  await advance(60_000);
  expect([terms, pages]).toEqual([2, 2]);
}, 60_000);

/** Mount the panel's own read loop with a shortened row. Details consistently allow approval. */
async function shortened(snapshots: ("changes_requested" | "delivered" | "agrees")[]) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { useMarketPanel } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const job = deliveredJob();
  const reads = { fresh: 0, overview: 0, buying: 0, working: 0, details: 0 };
  let event!: Parameters<typeof mock.onMarketEvent>[0];
  dom.window.agenc = {
    ...mock,
    onMarketEvent: (listener: typeof event) => { event = listener; return mock.onMarketEvent(listener); },
    marketCall: async (method: string, params: Record<string, unknown>) => {
      if (method === "overview") {
        reads.overview++;
        if (params.fresh) reads.fresh++;
      }
      if (method === "jobs.list") {
        if (params.role === "working") {
          reads.working++;
          return { ok: true, result: { jobs: [] } };
        }
        // Hold the final snapshot so a regression always stops.
        const status = snapshots[Math.min(reads.buying++, snapshots.length - 1)];
        const row = { ...job, previewTruncated: true, canApprove: status === "agrees",
          status: status === "agrees" ? "delivered" : status, updatedAt: job.updatedAt + reads.buying };
        return { ok: true, result: { jobs: [row] } };
      }
      if (method === "jobs.get") {
        reads.details++;
        return { ok: true, result: { job: { ...job } } };
      }
      if (method === "jobs.reviewRecord") return { ok: true, result: {
        quote: null, termsAvailable: true, entries: [], historyAvailable: true, draft: null,
      } };
      return mock.marketCall(method, params);
    },
  };
  let refresh!: () => void;
  function Panel() {
    const panel = useMarketPanel();
    refresh = panel.refresh;
    return panel.data && createElement(MarketJobs, {
      data: panel.data, role: "buying", onRole() {}, focusJobId: job.id, onFocused() {}, onFindSomeone() {}, refresh,
    });
  }
  await act(async () => root.render(createElement(Panel)));
  expect(reads.details).toBeGreaterThan(0);
  return { job, reads, event, refresh: () => act(async () => refresh()) };
}

it("coalesces alternating stale rows into one paced list correction without fresh balances", async () => {
  const { reads } = await shortened(["changes_requested", "delivered", "changes_requested", "delivered", "changes_requested", "delivered"]);
  await advance(9_999);
  expect(reads).toEqual({ fresh: 1, overview: 1, buying: 1, working: 1, details: 1 });
  await advance(1);
  expect(reads).toEqual({ fresh: 1, overview: 1, buying: 2, working: 1, details: 2 });
  for (let i = 0; i < 6; i++) await advance(10_000);
  expect(reads.fresh).toBe(1);
  expect(reads.working).toBe(reads.overview);
  expect(reads.buying).toBe(reads.overview + 1);
}, 60_000);

it("corrects the same disagreement again after the shortened row and details agree", async () => {
  const { reads, refresh } = await shortened(["changes_requested", "agrees", "changes_requested", "agrees"]);
  await advance(10_000);
  expect(reads.buying).toBe(2);
  await refresh();
  expect(reads.buying).toBe(3);
  await advance(10_000);
  expect(reads.buying).toBe(4);
  expect(reads.fresh).toBe(2);
}, 60_000);

it("includes an approval arriving just before the list correction without forcing balances", async () => {
  const { reads, event } = await shortened(["delivered", "agrees"]);
  await advance(9_900);
  await act(async () => event({ type: "approval", approvalId: "work_1" }));
  await advance(150);
  expect(reads.overview).toBe(2);
  expect(reads.working).toBe(2);
  expect(reads.buying).toBe(2);
  expect(reads.fresh).toBe(1);
}, 60_000);

it("rechecks a new delivery once and lets a hidden correction wait for the panel", async () => {
  const { job, reads, refresh } = await shortened(["delivered"]);
  await advance(10_000);
  expect(reads.buying).toBe(2);
  job.result = { ...job.result!, hash: "revised" };
  await refresh();
  await advance(10_000);
  expect(reads.buying).toBe(4);
  job.result = { ...job.result, hash: "third" };
  await refresh();
  Object.assign(dom.document, { hidden: true });
  await advance(60_000);
  expect(reads.buying).toBe(5);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  await advance(10_000);
  expect(reads.buying).toBe(6);
  expect(reads.fresh).toBe(4);
}, 60_000);

it("stops after three quiet retries for each of 501 mounted deliveries with partial history", async () => {
  const { useReviewRecord, forgetQuietTries } = await import("../src/renderer/src/components/market/JobReview.js");
  const { useNow } = await import("../src/renderer/src/market.js");
  const jobs = Array.from({ length: 501 }, (_, i) => ({ ...deliveredJob(), id: `job_${i}`, task: `task_${i}` }));
  const reads = new Map<string, number>();
  dom.window.agenc = {
    marketCall: async (method: string, { jobId }: { jobId: string }) => {
      if (method !== "jobs.reviewRecord") throw Error(method);
      reads.set(jobId, (reads.get(jobId) ?? 0) + 1);
      return { ok: true, result: { quote: null, termsAvailable: true, entries: [], historyAvailable: false } };
    },
  };
  function Delivery({ job }: { job: JobView }) {
    useNow(); // The mounted row clock still ticks after the last retry.
    useReviewRecord(job, true);
    return null;
  }
  forgetQuietTries();
  await act(async () => root.render(jobs.map(job => createElement(Delivery, { key: job.id, job }))));
  const total = () => [...reads.values()].reduce((sum, n) => sum + n, 0);
  expect(total()).toBe(501 * 2);
  for (let i = 0; i < 7; i++) await advance(10_000);
  expect(total()).toBe(501 * 8);
  for (let i = 0; i < 11; i++) await advance(10_000);
  expect(total()).toBe(501 * 8);
  expect([...new Set(reads.values())]).toEqual([8]);
  // Once all rows leave, only the most recent 500 budgets survive a remount.
  await act(async () => root.render(null));
  reads.clear();
  await act(async () => root.render([jobs[0]!, jobs[500]!].map(job => createElement(Delivery, { key: job.id, job }))));
  await advance(10_000);
  expect(reads.get("job_0")).toBe(4);
  expect(reads.get("job_500")).toBe(2);
}, 90_000);

it.each([true, false])("requires the verified whole replacement on screen without blocking changes or rejection (cut %s)", async cut => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const prefix = "    > 100 USD\n```Correction: price excludes materials.```\n" + "x".repeat(20_000);
  const text = prefix + "\n  Last condition.\n";
  const hash = createHash("sha256").update(text).digest("hex");
  const result = { ...deliveredJob().result!, text: prefix, textTruncated: cut, hash };
  const job = { ...deliveredJob(), result, canAskChanges: true };
  const full = { ...result, text, textTruncated: false };
  let reply = full;
  let round = 1;
  const paid: unknown[] = [];
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: unknown) => {
    if (method === "jobs.approve") { paid.push(params); return { ok: true, result: null }; }
    if (method === "jobs.delivery") return { ok: true, result: { result: reply } };
    if (method !== "jobs.reviewRecord") throw Error(method);
    const quote = { id: "review" + round, submissionCount: round, deliveryHash: hash, actions: ["change", "reject"],
      fee: job.price, canPay: true, textAsFile: true, missingRequiredFiles: ["report.txt"], reviewWindowSeconds: 3600 };
    return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
  } };
  const draw = () => act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [{ ...job, autoApproveAt: job.autoApproveAt! + round * 1000 }], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  const show = async () => {
    await act(async () => { buttonNamed(dom, "Show all of it")!.dispatchEvent(new MiniEvent("click")); });
    await settle();
  };
  const settle = async () => {
    // Web Crypto verifies the newly read bytes off the main thread.
    for (let i = 0; i < 100 && !buttonNamed(dom, "Show all of it") && pay().hasAttribute("disabled"); i++) {
      await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
    }
  };
  await draw();
  await settle();
  expect(pay().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("immediately");
  expect(dom.document.body.textContent).toContain("Show all of it");
  expect(dom.document.body.textContent).not.toContain("Last condition");
  for (const bad of [{ ...full, hash: "b".repeat(64) }, { ...full, text: "Wrong bytes" },
    { ...full, verified: false }, { ...full, textTruncated: true }]) {
    reply = bad;
    await show();
    expect(pay().hasAttribute("disabled")).toBe(true);
    expect(dom.document.body.textContent).not.toContain("Last condition");
    for (const name of ["Ask for changes", "Turn it down"]) expect(buttonNamed(dom, name)?.hasAttribute("disabled")).toBe(false);
  }
  reply = full;
  await show();
  expect(dom.document.body.textContent).toContain(text);
  expect(pay().hasAttribute("disabled")).toBe(false);
  // A new round can repeat exactly the same bytes.
  round++;
  await draw();
  await advance(10_000);
  await settle();
  expect(pay().hasAttribute("disabled")).toBe(true);
  expect(paid).toEqual([]);
  await show();
  await act(async () => { pay().dispatchEvent(new MiniEvent("click")); });
  expect(paid).toEqual([{ jobId: job.id, quoteId: "review2" }]);
});

it.each([true, false])("a short replacement needs a checked owner quote and all its text on screen (owner choice %s)", async choice => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const text = "  > 100 USD\n```No refunds.```\n";
  const hash = createHash("sha256").update(text).digest("hex");
  const job = { ...deliveredJob(), statusText: "Delivered. It is paid in 24 hours.",
    acceptance: ["Agreed outputs v1: at least one file; no required files"],
    result: { ...deliveredJob().result!, text, hash } };
  const quote = { id: "q", canPay: true, actions: ["change", "reject"], fee: job.price,
    submissionCount: 1, deliveryHash: hash, ...(choice && { textAsFile: true, fileChangeAt: Date.now() + 8 * 3_600_000 }) };
  const marketCall = vi.fn(async (method: string) => {
    if (method !== "jobs.reviewRecord") throw Error(method);
    return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
  });
  dom.window.agenc = { timeline: true, marketCall };
  await act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [job], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  for (let i = 0; choice && i < 100 && pay().hasAttribute("disabled"); i++)
    await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
  expect(pay().hasAttribute("disabled")).toBe(!choice);
  if (choice) {
    expect(dom.document.body.textContent).not.toContain("It is paid in 24 hours.");
    expect(dom.document.body.textContent).toContain("Without an answer");
  }
  expect(dom.document.body.textContent).toContain(text);
  expect(marketCall.mock.calls.every(([method]) => method === "jobs.reviewRecord")).toBe(true);
});

it.each(["job", "contest", "private"])("sends the displayed caption and file list only after a full read (%s)", async kind => {
  const contest = kind === "contest", privateJob = kind === "private";
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { ContestEntries } = await import("../src/renderer/src/components/market/ContestEntries.js");
  const base = deliveredJob();
  const text = "a".repeat(22000) + "\nCorrection. Values are in thousands.";
  const hash = "a".repeat(64);
  const file = { name: "result.md", type: "text/markdown", bytes: text.length, sha256: "b".repeat(64) };
  const full = { ...base.result!, hash, text, files: [file], textTruncated: false, verified: true };
  const result = { ...full, text: text.slice(0, 512), textTruncated: true };
  const quote = { id: "review", claim: "claim", claimGeneration: "4", submissionCount: 2, deliveryHash: hash,
    actions: ["change", "reject"], fee: base.price, canPay: true };
  const job = { ...base, result, canAskChanges: true, ...(privateJob && {
    result: { ...base.result!, hash, text: "agenc.private-output.v2:" + hash },
    terms: { deadline: 2000000000, reviewWindowSecs: 86400, listingDurationSecs: null, admission: { privateInputs: { required: true } } },
  }) };
  const calls: unknown[] = [];
  let reply = { ...full, hash: "c".repeat(64) };
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: unknown) => {
    if (method === "jobs.approve" || method === "jobs.decideContest") { calls.push(params); return { ok: true, result: { job } }; }
    if (method === "jobs.delivery") return { ok: true, result: { result: reply } };
    if (method === "jobs.exchange") return { ok: true, result: reply };
    if (method === "jobs.reviewRecord") return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true } };
    throw Error(method);
  } };
  const entry = { ...result, files: [], id: "entry", status: "submitted", submittedAt: 1800000000, worker: "w", recipient: "r" };
  const contestQuote = { ...quote, entryId: entry.id, proof: hash, action: "winner", expiresAt: Date.now() + 60000,
    recordCost: base.price, prize: base.price, networkFee: base.price, recipient: "r", payer: "p", treasury: "t" };
  await act(async () => root.render(contest ? createElement(ContestEntries, {
    job: { ...base, terms: { contest: { releaseAt: 2000000000 } }, contestEntries: [entry], contestQuote } as never, refresh() {},
  }) : createElement(MarketJobs, {
    data: { overview: { agents: [], capabilities: privateJob ? ["private-job-inputs"] : [] }, buying: [job], working: [] } as never, role: "buying",
    onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith(contest ? "Confirm and pay winner" : "Approve and pay"))!;
  const read = () => act(async () => { buttonNamed(dom, contest ? "Read full entry" : privateJob ? "Collect private delivery" : "Show all of it")!.dispatchEvent(new MiniEvent("click")); });
  expect(pay().hasAttribute("disabled")).toBe(true);
  await read();
  expect(pay().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).not.toContain("Values are in thousands");
  reply = full;
  await read();
  expect(dom.document.body.textContent).toContain(text);
  expect(pay().hasAttribute("disabled")).toBe(false);
  await act(async () => { pay().dispatchEvent(new MiniEvent("click")); });
  for (let i = 0; i < 100 && !calls.length; i++) await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
  const displayHash = createHash("sha256").update(JSON.stringify([text, [[file.name, file.type, file.bytes, file.sha256]]])).digest("hex");
  expect(calls).toEqual([{ jobId: job.id, quoteId: quote.id, ...(contest && { approve: true }),
    shown: { jobId: job.id, ...(contest && { entryId: entry.id }), claim: "claim", generation: "4", round: 2, hash, displayHash } }]);
});
