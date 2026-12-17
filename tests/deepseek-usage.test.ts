import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { UsageInfo } from "../src/shared/types.js";
import { TokenCorePanel } from "../src/renderer/src/components/SessionContextPanel.js";
import { TurnUsageRow } from "../src/renderer/src/components/timeline/TurnUsageRow.js";
import {
  acceptSessionUsage, beginSessionUsageTurn, createSessionUsage, finishSessionUsageTurn,
  hydrateSessionUsage, lastSessionTurnUsage, observeSessionUsageCall, sessionSpendFromUsage,
} from "../src/renderer/src/sessionUsage.js";
import { createRendererState, rendererReducer, transcriptForSession } from "../src/renderer/src/store.js";
import { recordTurnMark } from "../src/renderer/src/turnMarks.js";
import { turnUsageOf } from "../src/renderer/src/turnModel.js";
import { reduceTurnExtras, turnExtraFor } from "../src/renderer/src/turnExtras.js";

afterEach(() => vi.unstubAllGlobals());

const peak = { inputTokens: 20, outputTokens: 5, totalTokens: 25, costKnown: true, costUsd: 0.02 };
const native = { ...peak, deepSeekBilledEstimateUsd: 0.01 };
const report = { input: 20, output: 5, costUsd: 0.02, billedEstimateUsd: 0.01 };
const extra = { key: "t", toolCalls: 0, reasoning: [], plans: [], coreUsage: report,
  calls: { count: 1, input: 20, output: 5, cached: 8, reasoning: 0, provider: "deepseek" } };
const model = (provider: string) => provider === "deepseek" ? "deepseek-flash" : "gpt-5.5";
function completed(provider: string, usage: UsageInfo, state = createSessionUsage(), id = "t") {
  const started = beginSessionUsageTurn(state, id);
  const observed = observeSessionUsageCall(started, id, { type: "context_usage", eventId: id,
    provider, model: model(provider), promptTokens: 20, completionTokens: 5, totalTokens: 25 });
  return finishSessionUsageTurn(observed, id, id, usage);
}
function panel(provider: string, state: ReturnType<typeof createSessionUsage>, showCost = true) {
  return renderToStaticMarkup(createElement(TokenCorePanel, {
    sessionId: "s", connectionGeneration: 0, model: model(provider), provider, modelLabel: model(provider),
    providerLabel: provider, reportedContextTokens: null, lastUsage: lastSessionTurnUsage(state) ?? null,
    lastTurnModels: [], spend: sessionSpendFromUsage(state), running: false, liveOutputTokens: 0, pinned: true,
    showCost, onTogglePinned() {}, onOpenActivity() {}, onClose() {}, onUsageSnapshot() {},
  }));
}
const costs = (html: string) => Array.from(html.matchAll(/<dt>Estimated cost<\/dt><dd>([^<]*)<\/dd>/g), m => m[1]);

it("keeps both completed prices while the selected model and limits change in either direction", () => {
  for (const [source, usage, expected] of [
    ["deepseek", native, "$0.0100 estimated"], ["deepseek", peak, "$0.0200 peak"], ["openai", peak, "$0.0200"],
  ] as const) {
    const state = completed(source, usage);
    for (const selection of ["openai", "deepseek"]) {
      const html = panel(selection, state);
      expect(html.includes("DeepSeek limits and rates")).toBe(selection === "deepseek");
      expect(costs(html)).toEqual([expected, expected]);
      expect(panel(selection, state, false)).not.toContain("$");
    }
  }
});

it("retains a matching billed baseline on a switch and discards it when counters or peak cost change", () => {
  const first = completed("deepseek", native);
  const changed = acceptSessionUsage(first, { ...peak, contextProvider: "openai", contextModel: "gpt-5.5" });
  expect(costs(panel("openai", changed))).toEqual(["$0.0100 estimated", "$0.0100 estimated"]);
  const second = completed("deepseek", { ...native, inputTokens: 40, outputTokens: 10, totalTokens: 50,
    costUsd: 0.04, deepSeekBilledEstimateUsd: 0.03 }, changed, "next");
  expect(lastSessionTurnUsage(second)?.deepSeekBilledEstimateUsd).toBeCloseTo(0.02);
  for (const row of [{ ...peak, inputTokens: 21, totalTokens: 26 }, { ...peak, costUsd: 0.03 }]) {
    expect(acceptSessionUsage(first, row).cumulative?.deepSeekBilledEstimateUsd).toBeUndefined();
  }
});

it("reopens a saved turn and the complete panel without live calls or a context breakdown", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", { agenc: { timeline: true }, localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  const first = completed("deepseek", native);
  const usage = lastSessionTurnUsage(first)!;
  const live = turnUsageOf(extra, undefined);
  expect(live).toMatchObject({ costUsd: 0.01, costMark: "estimated" });
  recordTurnMark("s", { turnId: "t", sequence: 2, ok: true, usage, timeline: { usage: live } });
  let state = rendererReducer(createRendererState(), { type: "hydrateStarted", sessionId: "s", requestId: "h" });
  state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "s", requestId: "h", snapshot: {
    schemaVersion: 2, sessionId: "s", entries: [{ id: "c", role: "user", text: "hi", sequence: 1, turnId: "t" }],
    turnResults: [{ turnId: "t", committedSequence: 2, outcome: "completed", inputTokens: 20, outputTokens: 5, totalTokens: 25 }],
  } });
  const row = transcriptForSession(state, "s").find(item => item.kind === "turn-result");
  expect(row).toBeDefined();
  const reopened = turnUsageOf(undefined, row, report);
  expect(reopened).toMatchObject({ costUsd: 0.01, costMark: "estimated" });
  expect(renderToStaticMarkup(createElement(TurnUsageRow, { usage: reopened }))).toContain("≈ $0.01");
  state = rendererReducer(state, { type: "usage", sessionId: "s", usage: { ...peak, contextProvider: "openai" } });
  expect(costs(panel("openai", state.usageAccounting.s!))).toEqual(["$0.0100 estimated", "$0.0100 estimated"]);
  expect(turnUsageOf(undefined, row, { ...report, input: 21 }).costUsd).toBe(0.02);
  expect(turnUsageOf(undefined, row, { ...report, costUsd: 0.03 }).costUsd).toBe(0.03);
  expect(turnUsageOf(undefined, row, { ...report, planCalls: 1 }).costUsd).toBeUndefined();
});

it("marks peak-only rows and uses saved native evidence for a delta but never for gateway or plan calls", () => {
  const fallback = turnUsageOf({ ...extra, coreUsage: { ...report, billedEstimateUsd: undefined } }, undefined);
  expect(renderToStaticMarkup(createElement(TurnUsageRow, { usage: fallback }))).toContain("$0.02 peak");
  const result = { kind: "turn-result" as const, id: "r", ok: true, text: "", usage: native };
  expect(turnUsageOf(undefined, result)).toMatchObject({ costUsd: 0.01, costMark: "estimated" });
  expect(turnUsageOf(undefined, { ...result, usage: { ...native, planCalls: 1 } }).costUsd).toBeUndefined();
  const previous = { ...native, deepSeekBilledEstimateUsd: 0.02 };
  const cumulative = { ...native, inputTokens: 40, outputTokens: 10, totalTokens: 50, costUsd: 0.04, deepSeekBilledEstimateUsd: 0.03 };
  const delta = { ...extra, coreUsage: undefined, calls: undefined, previous, cumulative };
  expect(turnUsageOf(delta, result).costUsd).toBeCloseTo(0.01);
  expect(turnUsageOf({ ...extra, calls: { ...extra.calls, provider: "openrouter" } }, result).costUsd).toBe(0.02);
});

it("shows complete cache coverage separately from unavailable cost in the panel", () => {
  const state = completed("deepseek", { ...peak, costKnown: false, cacheHitRate: 0.4 });
  const html = panel("deepseek", state);
  expect(costs(html)).toEqual(["Not available", "Not available"]);
  expect(html).toContain("40.0%");
});

it("uses the current Core bill on reload and ignores stale, unpriced or plan evidence", () => {
  const usage = lastSessionTurnUsage(completed("deepseek", native))!;
  const restore = (change: Partial<typeof report> & { planCalls?: number }) =>
    lastSessionTurnUsage(hydrateSessionUsage(createSessionUsage(), {
      schemaVersion: 2, sessionId: "s", entries: [], timelineTurns: [{ turnId: "t", toolCalls: [], usage: { ...report, ...change } }],
      turnResults: [{ turnId: "t", committedSequence: 2, outcome: "completed", inputTokens: 20, outputTokens: 5, totalTokens: 25 }],
    }, [{ turnId: "t", sequence: 2, ok: true, usage }]));
  expect(restore({ billedEstimateUsd: 0.015 })?.deepSeekBilledEstimateUsd).toBe(0.015);
  for (const change of [{ input: 21 }, { costUsd: 0.03 }, { planCalls: 1 }, { billedEstimateUsd: 0.04 }]) {
    expect(restore(change)?.deepSeekBilledEstimateUsd).toBeUndefined();
  }
  const stale = { kind: "turn-result" as const, id: "r", ok: true, text: "", usage: { ...peak, outputTokens: 6 },
    timeline: { usage: turnUsageOf(extra, undefined) } };
  expect(turnUsageOf(undefined, stale).costUsd).toBe(0.02);
});

it("does not attribute mixed calls to the last provider", () => {
  const snapshot = ["openrouter", "deepseek"].reduce((prev, provider) => reduceTurnExtras(prev, {
    kind: "turn-event", sessionId: "s", turnId: "t", event: { type: "context_usage", provider,
      model: "deepseek-flash", promptTokens: 10, completionTokens: 2, totalTokens: 12 },
  }, 0), {} as ReturnType<typeof reduceTurnExtras>);
  const live = turnExtraFor(snapshot.s!, ["t"]);
  expect(live?.calls?.count).toBe(2);
  expect(turnUsageOf(live, undefined, { ...report, output: 4 })).toMatchObject({ costUsd: 0.02, costMark: "reported" });
});

it("keeps a native delta with matching ledger prices when the call stream was unavailable", () => {
  const first = completed("deepseek", native);
  const started = beginSessionUsageTurn(first, "t2");
  const second = finishSessionUsageTurn(started, "t2", "t2", {
    ...native, inputTokens: 40, outputTokens: 10, totalTokens: 50, costUsd: 0.04, deepSeekBilledEstimateUsd: 0.02,
  });
  expect(costs(panel("openai", second))).toEqual(["$0.0100 estimated", "$0.0200 estimated"]);
});
