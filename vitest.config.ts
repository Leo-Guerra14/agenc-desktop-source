import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { planPaidJobsDefine } from "./scripts/plan-paid-jobs.mjs";
import { windowTests } from "./scripts/window-tests.mjs";

const windows = windowTests(fileURLToPath(new URL(".", import.meta.url)));

export default defineConfig({
  // The ChatGPT plan's switch as a build sets it (src/shared/paidAgent.ts): on, unless AGENC_CODEX_PLAN_PAID_JOBS=0.
  define: planPaidJobsDefine(),
  test: {
    environment: "node",
    clearMocks: true,
    restoreMocks: true,
    // Isolated profiles do not isolate the native macOS focus/compositor or
    // animation frame budget. Do not run Electron UI harnesses concurrently.
    // The other files can: `npm run test:files` runs them side by side, on half of the cores.
    fileParallelism: false,
    maxWorkers: "50%",
    projects: [
      { extends: true, test: { name: "files", include: ["tests/**/*.test.ts", "src/**/*.test.ts"], exclude: [...configDefaults.exclude, ...windows] } },
      { extends: true, test: { name: "windows", include: windows } },
    ],
  },
});
