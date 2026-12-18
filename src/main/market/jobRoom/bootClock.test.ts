// On macOS the claim clock once started perl and waited for it. Whatever held that program up (a busy Mac, over a second)
// came back as an error from every place that reads the time, timers included.
import { afterEach, expect, it, vi } from "vitest";
import { monotonicMs } from "./bootClock.js";

vi.mock("node:child_process", async (load) => {
  const busy = () => { throw new Error("spawnSync /usr/bin/perl ETIMEDOUT"); };
  return { ...(await load<typeof import("node:child_process")>()), execFileSync: busy, spawnSync: busy, execSync: busy };
});

const platform = process.platform;
afterEach(() => { vi.useRealTimers(); Object.defineProperty(process, "platform", { value: platform }); });

it("reads the clock on macOS without starting another program", () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  const before = Number(process.hrtime.bigint() / 1_000_000n);
  const now = monotonicMs();
  expect(Number.isSafeInteger(now)).toBe(true);
  expect(now).toBeGreaterThanOrEqual(before);
  expect(now).toBeLessThanOrEqual(Number(process.hrtime.bigint() / 1_000_000n));
  // Replaced process timers start at 0: a test moves those, never this clock.
  vi.useFakeTimers();
  expect(process.hrtime.bigint()).toBe(0n);
  expect(monotonicMs()).toBeGreaterThanOrEqual(now);
});

// The wallet hands the room program a deadline on this clock, and a wallet still running from before an update reads it
// from perl: both must be the same time, sleep included.
it.runIf(platform === "darwin")("is the clock perl reads", async () => {
  const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  const before = monotonicMs();
  const perl = 1000 * Number(execFileSync("/usr/bin/perl", ["-MTime::HiRes=clock_gettime", "-e", "print clock_gettime(4)"],
    { encoding: "ascii", env: { LC_ALL: "C" } }));
  expect(perl).toBeGreaterThanOrEqual(before);
  expect(perl).toBeLessThan(monotonicMs() + 1);
});
