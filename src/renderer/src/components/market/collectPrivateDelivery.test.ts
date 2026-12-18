import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasPrivateDelivery } from "./JobExchangePanels.js";

describe("Collect private delivery", () => {
  const features = ["private-job-inputs"];
  const privateJob = { task: "T", terms: { admission: { privateInputs: { required: true, version: 1, commitment: "c" } } } } as never;
  const openJob = { task: "T", terms: {} } as never;

  it("belongs to a job whose brief held private inputs, and only to it", () => {
    expect(hasPrivateDelivery(privateJob, features)).toBe(true);
    expect(hasPrivateDelivery(openJob, features)).toBe(false);
    expect(hasPrivateDelivery({ task: "T" } as never, features)).toBe(false);
  });

  it("needs the wallet's private-input feature and the job's task", () => {
    expect(hasPrivateDelivery(privateJob, [])).toBe(false);
    expect(hasPrivateDelivery({ ...(privateJob as object), task: undefined } as never, features)).toBe(false);
  });

  it("is drawn for a delivered or paid buying job only when its delivery is private", () => {
    const source = readFileSync("src/renderer/src/components/market/MarketJobs.tsx", "utf8");
    expect(source).toMatch(/whole\.role === "buying" && privateDelivery && \(whole\.status === "delivered" \|\| whole\.status === "paid"\) &&\s*<CollectedDelivery/);
    expect(source).toContain("const privateDelivery = hasPrivateDelivery(whole, features);");
  });
});
