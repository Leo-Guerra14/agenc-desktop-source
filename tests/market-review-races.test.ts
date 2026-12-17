import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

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
