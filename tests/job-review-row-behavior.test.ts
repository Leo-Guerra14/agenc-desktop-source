import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { JobRating, PUBLIC_REVIEW_LINE } from "../src/renderer/src/components/market/JobRating.js";

// The real review row, mounted in a minimal DOM: folded at first, one button opens it, and it publishes the request it always did.
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.unstubAllGlobals(); });

async function mount(onReview: (stars: number, text: string) => void) {
  const dom = installMiniDom();
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", height: "0px" }));
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  cleanup.push(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(JobRating, { onReview })));
  return { dom, container, press: (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); }) };
}

it("opens from one button, says the review is public, and publishes the stars and the trimmed text", async () => {
  const onReview = vi.fn();
  const row = await mount(onReview);
  expect(row.container.querySelector("textarea")).toBeNull();
  expect(buttonNamed(row.dom, "Leave a review")).toBeDefined();
  await row.press("Leave a review");
  expect(row.container.textContent).toContain(PUBLIC_REVIEW_LINE);
  expect(buttonNamed(row.dom, "Sign and publish creator review")!.hasAttribute("disabled")).toBe(true);
  const box = row.container.querySelector("textarea")!;
  await act(async () => { box.value = "  Clear and quick.  "; box.dispatchEvent(new MiniEvent("input")); });
  await act(async () => { row.container.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
  expect(onReview).toHaveBeenCalledExactlyOnceWith(5, "Clear and quick.");
});

it("folds again on Cancel without publishing", async () => {
  const onReview = vi.fn();
  const row = await mount(onReview);
  await row.press("Leave a review");
  await row.press("Cancel");
  expect(row.container.querySelector("textarea")).toBeNull();
  expect(onReview).not.toHaveBeenCalled();
});
