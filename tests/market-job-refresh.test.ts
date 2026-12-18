import { createHash } from "node:crypto";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarketHostState } from "../src/shared/market.js";
import type { WalletEvent } from "../src/vendor/agenc-wallet/protocol.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveredJob, NETWORK } from "./helpers/market-read-counter.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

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
const row = () => dom.document.querySelector(".market-job-row")?.textContent;
const held = () => dom.document.querySelectorAll(".market-job-panel").map(panel => panel.hasAttribute("disabled"));
const otherDelivery = (): JobView => ({ ...deliveredJob(), id: "job_other", task: "OtherTask" });
const waiting = (): JobView => ({
  ...deliveredJob(), status: "waiting", statusText: "Waiting for the provider to start.",
  canApprove: false, result: null, autoApproveAt: null,
});

/** Mount just the panel so each change can be checked against the list reads. */
async function show(job: JobView, host: Partial<MarketHostState> = {}, others: JobView[] = []) {
  const { useMarketPanel } = await import("../src/renderer/src/market.js");
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  let event: ((event: WalletEvent) => void) | undefined;
  let push: ((state: MarketHostState) => void) | undefined;
  const reads = { buying: 0, working: 0, overview: 0 };
  const fresh: boolean[] = [];
  const state = { job, delay: 0, workingDelay: 0, fail: false as boolean | JobView["role"], offline: false };
  dom.window.agenc = {
    ...mock,
    marketState: async () => ({ ...await mock.marketState(true), refreshSeconds: { marketPanel: 900, settingsOverview: 800 }, ...host }),
    onMarketState: (listener: typeof push) => { push = listener; return () => { push = undefined; }; },
    onMarketEvent: (listener: typeof event) => { event = listener; return () => { event = undefined; }; },
    marketCall: async (method: string, params: { role: JobView["role"]; jobId: string }) => {
      if (method === "overview") {
        reads.overview++;
        fresh.push("fresh" in params && params.fresh === true);
        if (state.offline) return { ok: true, result: { network: "sandbox", agents: [], offline: true } };
      }
      if (method === "jobs.list") {
        reads[params.role]++;
        const jobs = [state.job, ...others].filter(row => row.role === params.role).map(row => ({ ...row }));
        const delay = state.delay + (params.role === "working" ? state.workingDelay : 0);
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        return state.fail === true || state.fail === params.role ? NETWORK : { ok: true, result: { jobs } };
      }
      const current = others.find(row => row.id === params.jobId) ?? state.job;
      if (method === "jobs.get") return { ok: true, result: { job: current } };
      if (method === "jobs.reviewRecord") return { ok: true, result: {
        quote: { id: current.id, canPay: current.canApprove, actions: ["reject"], deliveryHash: current.result?.hash,
          fee: current.price, bond: current.price, disputeRent: current.price, rejectionRent: current.price,
          rejectionTotal: current.price, reviewEndsAt: current.autoApproveAt },
        termsAvailable: true, entries: [], historyAvailable: true, draft: null,
      } };
      return mock.marketCall(method, params);
    },
  };
  function Panel() {
    const { data, refresh } = useMarketPanel();
    return data && createElement(MarketJobs, {
      data, role: job.role, onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh,
    });
  }
  await act(async () => root.render(createElement(Panel)));
  const emit = (change: WalletEvent = { type: "job", jobId: job.id }) => act(async () => { event?.(change); });
  const answer = (job: JobView) => act(async () => { push?.({ ...await mock.marketState(true), panelJob: job }); });
  return { reads, state, emit, fresh, answer };
}

it("updates a waiting buyer card on a burst of job events without refreshing balances", async () => {
  const { state, emit, reads } = await show(waiting());
  expect(row()).toContain("Waiting for the provider to start");
  state.job = deliveredJob();
  for (let i = 0; i < 10; i++) await emit();
  await advance(2_000);
  expect(row()).toContain("Delivered");
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
});

it("leaves Placing the order on an overview event even at a slow panel pace", async () => {
  const { state, emit } = await show({ ...waiting(), status: "starting", statusText: "Placing the order." });
  expect(row()).toContain("Placing the order.");
  state.job = { ...waiting(), status: "failed", statusText: "The order failed.", canRefund: false };
  await emit({ type: "overview" });
  await advance(2_000);
  expect(row()).toContain("The order failed.");
  expect(row()).not.toContain("Placing the order.");
});

it("replaces a delivered seller card with the paid wallet row", async () => {
  const words = "Delivered. Waiting for the buyer to approve it.";
  const job = deliveredJob();
  const { state, emit } = await show({ ...job, id: `earn_${job.agentId}_${job.task}`, role: "working", statusText: words, canApprove: false, canRefund: false });
  expect(row()).toContain(words);
  await emit({ type: "job", jobId: job.id });
  expect(held()).toEqual([false]);
  state.job = { ...state.job, status: "paid", statusText: "Done. Your agent earned $0.50." };
  await emit();
  expect(held()).toEqual([true]);
  await advance(2_000);
  expect(held()).toEqual([false]);
  expect(row()).toContain("Your agent earned $0.50.");
  expect(dom.document.body.textContent).not.toContain(words);
});

it("keeps a focused turn-down note editable while another delivery changes", async () => {
  const other = otherDelivery();
  const { emit } = await show(deliveredJob(), {}, [other]);
  await act(async () => { buttonNamed(dom, "Turn it down")!.dispatchEvent(new MiniEvent("click")); });
  const note = dom.document.querySelector("textarea")!;
  note.focus();
  await act(async () => {
    note.value = "The last section is missing.";
    note.dispatchEvent(new MiniEvent("input"));
  });
  const checkNote = () => {
    expect(dom.document.querySelector("textarea")).toBe(note);
    expect(dom.document.activeElement).toBe(note);
    expect(note.value).toBe("The last section is missing.");
    expect(note.closest("[disabled]")).toBeNull();
    expect(buttonNamed(dom, "Yes, turn it down")!.hasAttribute("disabled")).toBe(false);
  };
  await emit({ type: "job", jobId: other.id });
  expect(held()).toEqual([false, true]);
  checkNote();
  await emit({ type: "overview" });
  checkNote();
  await advance(2_000);
  expect(held()).toEqual([false, false]);
  checkNote();
});

it("refreshes both lists for an overview without holding a card", async () => {
  const { emit, reads } = await show(deliveredJob());
  await emit({ type: "overview" });
  expect(held()).toEqual([false]);
  await advance(2_000);
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
  expect(held()).toEqual([false]);
});

it("releases only the jobs whose last change preceded the read of both lists", async () => {
  const other = otherDelivery();
  const { state, emit, reads } = await show(deliveredJob(), {}, [other]);
  state.workingDelay = 1_000;
  await emit();
  await emit({ type: "job", jobId: other.id });
  await advance(2_000); // The buying list alone cannot release either buyer card.
  expect(held()).toEqual([true, true]);
  await emit({ type: "job", jobId: other.id });
  await emit({ type: "overview" });
  await advance(1_000);
  expect(held()).toEqual([false, true]);
  await advance(9_999);
  expect(held()).toEqual([false, true]);
  await advance(1);
  expect(held()).toEqual([false, false]);
  expect(reads).toEqual({ buying: 3, working: 3, overview: 1 });
});

it.each(["list", "full", "offline"])("holds every card after a failed or offline read (%s)", async problem => {
  const { state, emit, reads } = await show(deliveredJob(), {}, [otherDelivery()]);
  if (problem === "offline") state.offline = true;
  else state.fail = "working";
  await emit();
  if (problem !== "list") await emit({ type: "approval", approvalId: "approval_1" });
  expect(held()).toEqual([true, false]);
  await advance(2_000);
  expect(reads.overview).toBe(problem === "list" ? 1 : 2);
  expect(held()).toEqual([true, true]);
});

it("keeps all cards held on wake until the new full read, then only jobs changed during it", async () => {
  const { state, emit, reads } = await show(deliveredJob(), {}, [otherDelivery()]);
  state.delay = 1_000;
  await emit({ type: "overview" });
  await advance(2_000);
  Object.assign(dom.document, { hidden: true });
  await emit({ type: "overview" });
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(held()).toEqual([true, true]);
  await advance(1_000); // The lists started before the window came back.
  expect(reads.overview).toBe(2);
  expect(held()).toEqual([true, true]);
  await emit();
  await advance(1_000);
  expect(held()).toEqual([true, false]);
});

it("uses the timer only while visible, applies a covered event once and catches up on return", async () => {
  const { state, reads, emit, fresh } = await show(waiting());
  state.job = deliveredJob();
  await advance(60_000);
  expect(row()).toContain("Delivered");
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
  Object.assign(dom.document, { hidden: true });
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false };
  for (let i = 0; i < 10; i++) await emit();
  await advance(2_000);
  expect(row()).toContain("Paid to the provider.");
  await advance(120_000);
  expect(reads).toEqual({ buying: 3, working: 3, overview: 1 });
  expect(fresh).toEqual([true]);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(reads.buying).toBe(4);
  expect(fresh).toEqual([true, true]);
  await emit();
  await act(async () => root.render(null));
  await advance(1_000_000);
  expect(reads.buying).toBe(4);
});

it("opens while covered and handles unfocused events with background polling off", async () => {
  let focused = false;
  Object.assign(dom.document, { hidden: true, hasFocus: () => focused });
  const { reads, emit, state, fresh } = await show(waiting(), { backgroundPolling: false });
  expect(row()).toContain("Waiting for the provider");
  expect(fresh).not.toContain(true);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  state.job = deliveredJob();
  await emit();
  await advance(2_000);
  expect(row()).toContain("Delivered");
  const afterChange = { ...reads };
  await advance(120_000);
  expect(reads).toEqual(afterChange);
  expect(fresh).not.toContain(true);
  focused = true;
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
  expect(fresh.at(-1)).toBe(true);
});

it("reads immediately even after a short native occlusion without a wallet event", async () => {
  const { state, reads } = await show(waiting());
  let visible = false;
  Object.assign(dom.window.agenc, { windowVisible: () => visible });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  state.job = deliveredJob();
  await advance(1_000);
  visible = true;
  await act(async () => {
    dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
    dom.window.dispatchEvent(new MiniEvent("focus"));
  });
  expect(row()).toContain("Delivered");
  expect(reads.buying).toBe(2);
});

it("shows a paid answer under cover and never lets an outstanding delivered list undo it", async () => {
  const { state, emit, answer, reads } = await show(deliveredJob());
  state.delay = 8_000;
  await advance(60_000);
  Object.assign(dom.document, { hidden: true });
  await emit();
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false, updatedAt: Date.now() };
  await answer(state.job);
  expect(row()).toContain("Paid to the provider.");
  await advance(8_000);
  expect(row()).toContain("Paid to the provider.");
  expect(reads.buying).toBe(2);
  expect(held()).toEqual([true]);
  state.delay = 0;
  await advance(2_000);
  expect(held()).toEqual([false]);
  expect(row()).toContain("Paid to the provider.");
});

it("keeps an older payable snapshot disabled from the change until the paid row arrives", async () => {
  const { state, emit } = await show(deliveredJob());
  const actions = () => dom.document.querySelector(".market-job-panel")!;
  const pay = () => dom.document.querySelectorAll("button").find(button => button.textContent.startsWith("Approve and pay"));
  expect(pay()).toBeDefined();
  expect(actions().hasAttribute("disabled")).toBe(false);
  state.delay = 5_000;
  await advance(60_000);
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false, canRefund: false };
  await emit();
  expect(actions().hasAttribute("disabled")).toBe(true);
  state.delay = 0;
  await advance(5_000);
  expect(actions().hasAttribute("disabled")).toBe(true);
  await advance(2_000);
  expect(row()).toContain("Paid to the provider.");
  expect(pay()).toBeUndefined();
  expect(actions().hasAttribute("disabled")).toBe(false);
});

it("applies a paid reply even when the window was covered during the read", async () => {
  const { state, emit, reads } = await show(deliveredJob());
  const disabled = () => dom.document.querySelector(".market-job-panel")!.hasAttribute("disabled");
  state.delay = 1_000;
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false, canRefund: false };
  await emit();
  await advance(2_000);
  Object.assign(dom.document, { hidden: true });
  await advance(60_000);
  expect(reads.buying).toBe(2);
  expect(row()).toContain("Paid to the provider.");
  expect(disabled()).toBe(false);
  state.delay = 0;
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(row()).toContain("Paid to the provider.");
  expect(disabled()).toBe(false);
});

it("paces a single trailing list read for events during an older read", async () => {
  const { state, reads, emit } = await show(waiting());
  state.delay = 5_000;
  await emit();
  await advance(2_000);
  state.delay = 0;
  state.job = deliveredJob();
  await emit();
  await emit({ type: "overview" });
  await advance(9_999);
  expect(reads.buying).toBe(2);
  await advance(1);
  expect(row()).toContain("Delivered");
  expect(reads.buying).toBe(3);
});

it("keeps the previous receipt and backs off when the list fails", async () => {
  const { reads, state, emit } = await show({ ...deliveredJob(), status: "paid", canApprove: false, statusText: "Paid to the provider." });
  state.fail = true;
  await emit();
  await advance(2_000);
  for (let i = 0; i < 6; i++) { await emit(); await advance(20_000); }
  expect(row()).toContain("Paid to the provider.");
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
});

it("backs off a failed covered read, then accepts the next event without a wake", async () => {
  const { reads, state, emit } = await show(waiting(), { refreshSeconds: { marketPanel: 20, settingsOverview: 20 } });
  Object.assign(dom.document, { hidden: true });
  state.fail = true;
  await emit();
  await advance(2_000);
  expect(reads.buying).toBe(2);
  state.fail = false;
  state.job = deliveredJob();
  await emit();
  await advance(19_999);
  expect(reads.buying).toBe(2);
  await advance(1);
  expect(row()).toContain("Delivered");
  expect(held()).toEqual([false]);
  await advance(120_000);
  expect(reads).toEqual({ buying: 3, working: 3, overview: 1 });
});

it.each(["refreshesSlower", "agencLimitReached"])("does no early corrections under %s", async flag => {
  const { reads, emit } = await show(waiting(), { [flag]: true });
  await emit();
  await advance(120_000);
  expect(reads).toEqual({ buying: 1, working: 1, overview: 1 });
});

it("clears the old wallet immediately on a network switch and ignores its late queue and lists", async () => {
  const { useMarketPanel } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const original = await mock.marketState(true);
  let move!: () => void;
  let change!: () => Promise<void>;
  let refresh!: () => void;
  let late = false;
  dom.window.agenc = {
    ...mock,
    marketSetNetwork: () => new Promise(resolve => {
      move = () => resolve({ ...original, status: "starting", network: "mainnet" });
    }),
    marketCall: async (method: string, params: { role: string }) => {
      if (late && ["jobs.list", "work.pending"].includes(method)) await new Promise(resolve => setTimeout(resolve, 2_000));
      if (method === "jobs.list") return { ok: true, result: { jobs: params.role === "buying" ? [deliveredJob()] : [] } };
      if (method === "work.pending") return { ok: true, result: [{ id: "work_old" }] };
      return mock.marketCall(method, params);
    },
  };
  function Panel() {
    const panel = useMarketPanel();
    change = () => panel.setNetwork("mainnet");
    refresh = panel.refresh;
    return panel.data ? [panel.data.overview.network, panel.data.buying.length, panel.data.workAsks?.length].join(" ") : "closed";
  }
  await act(async () => root.render(createElement(Panel)));
  expect(dom.document.body.textContent).toBe("sandbox 1 1");
  late = true;
  await act(async () => { refresh(); });
  await act(async () => { void change(); });
  expect(dom.document.body.textContent).toBe("closed");
  await act(async () => { move(); });
  await advance(2_000);
  expect(dom.document.body.textContent).toBe("closed");
});

it("shares the wallet's queues, inbox and job lists between a covered panel and chat during a slow refresh", async () => {
  const { useMarketPanel, useMarketApprovals } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const events = new Set<(event: WalletEvent) => void>();
  let changed = false;
  let slow = false;
  const calls: string[] = [];
  const delivered = deliveredJob();
  const seller = { ...delivered, role: "working", id: "seller", status: "working" };
  dom.window.agenc = {
    ...mock,
    windowVisible: () => !changed,
    onMarketEvent: (listener: (event: WalletEvent) => void) => { events.add(listener); return () => events.delete(listener); },
    marketCall: async (method: string, params: { role: string }) => {
      calls.push(method);
      if (method === "overview" && slow) return new Promise(() => {});
      if (method === "jobs.list") return { ok: true, result: { jobs: changed ? [params.role === "buying" ? delivered : seller] : [] } };
      if (method === "approvals.page") return { ok: true, result: { entries: changed ? [{ id: "ask" }] : [] } };
      if (method === "approvals.get") return { ok: true, result: { status: "pending", approval: { id: "ask" } } };
      if (method === "jobs.inbox") return { ok: true, result: { actions: changed ? [{ id: "reminder" }] : [] } };
      if (method === "work.setupPending") return { ok: true, result: changed ? [{ agentId: "setup" }] : [] };
      return mock.marketCall(method, params);
    },
  };
  let refresh!: () => void;
  function Screens() {
    const panel = useMarketPanel();
    const shell = useMarketApprovals(true);
    refresh = panel.refresh;
    return [panel.data, shell].map(data => [data?.buying.length, data?.working.length, data?.approvals[0]?.id,
      data?.inbox?.length, data?.workerSetup?.length].join(" ")).join(" / ");
  }
  await act(async () => root.render(createElement(Screens)));
  expect(calls.filter(method => method === "jobs.list")).toHaveLength(2);
  slow = true;
  await act(async () => { refresh(); });
  changed = true;
  calls.length = 0;
  await act(async () => {
    for (const listener of events) {
      listener({ type: "approval", approvalId: "ask" });
      listener({ type: "job", jobId: delivered.id });
    }
  });
  await advance(2_500);
  expect(dom.document.body.textContent).toBe("1 1 ask 1 1 / 1 1 ask 1 1");
  expect(calls).not.toContain("overview");
  expect(calls).not.toContain("activity.list");
  expect(calls).not.toContain("business.status");
  expect(calls.filter(method => method === "jobs.list")).toHaveLength(2);
});

async function inspect(problem?: "manifest" | "hash") {
  const { BuyerEvidence } = await import("../src/renderer/src/components/market/JobExchangePanels.js");
  const job = deliveredJob();
  const markdown = "# Result\n<script>bad()</script> https://example.com";
  const contents = new Map([
    ["text", "The message."], ["result.md", markdown], ["note.txt", "Café"], ["blank.txt", "  \n"],
    ["large.txt", "a".repeat(24 * 1024 + 1)], ["chart.pdf", "%PDF"],
  ]);
  const files = [...contents].slice(1).map(([name, text]) => ({
    name, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"),
    type: name.endsWith(".md") ? "text/markdown" : name.endsWith(".txt") ? "text/plain" : "application/pdf",
  }));
  const parts: string[] = [];
  dom.window.agenc = {
    marketCall: async (method: string, { part, offset }: { part: string; offset: number }) => {
      expect(method).toBe("jobs.readDeliveryChunk");
      parts.push(part);
      const bytes = Buffer.from(contents.get(part)!);
      if (part === "result.md" && problem === "hash") bytes[0] = 65;
      const manifest = part === "result.md" && problem === "manifest" ? "other" : "current";
      return { ok: true, result: { binding: { task: job.task, deliveryHash: job.result!.hash }, manifest,
        part, offset, totalBytes: bytes.length, base64: bytes.toString("base64") } };
    },
  };
  const refresh = vi.fn();
  await act(async () => root.render(createElement(BuyerEvidence, { job: { ...job, result: { ...job.result!, files } }, refresh })));
  await act(async () => {
    buttonNamed(dom, "Inspect verified delivery")!.dispatchEvent(new MiniEvent("click"));
    if (!problem) await vi.waitFor(() => expect(refresh).toHaveBeenCalled(), { interval: 5 });
  });
  const manifest = dom.document.querySelector('[aria-label="Delivery manifest"]')!;
  return { manifest, markdown, files, parts };
}

it("inspects verified Markdown and plain text as inert text, with no box for other files", async () => {
  const { manifest, markdown, files, parts } = await inspect();
  expect(manifest.textContent).toContain("Delivered work");
  expect(manifest.textContent).toContain("text/markdown");
  expect(buttonNamed(dom, "result.md")).toBeDefined();
  expect(manifest.querySelectorAll("pre").map(pre => pre.textContent)).toEqual(["The message.", markdown, "Café"]);
  expect(manifest.querySelector("script,a")).toBeNull();
  expect(manifest.matches(".market-card")).toBe(false);
  expect(manifest.querySelectorAll("li")).toHaveLength(files.length);
  expect(parts).toEqual(["text", "result.md", "note.txt", "blank.txt"]);
});

it.each(["manifest", "hash"] as const)("keeps the file line but discards a preview with a different %s", async problem => {
  const { manifest, parts } = await inspect(problem);
  await vi.waitFor(async () => {
    await advance(0);
    expect(dom.document.querySelector('[role="alert"]')?.textContent).toContain("changed");
  });
  expect(buttonNamed(dom, "result.md")).toBeDefined();
  expect(manifest.querySelectorAll("pre").map(pre => pre.textContent)).toEqual(["The message."]);
  expect(parts).toEqual(["text", "result.md"]);
});
