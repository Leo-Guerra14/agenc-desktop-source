/** The app's menu steps over an entry that cannot be picked: the arrow keys, Home, End and the first focus. */
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { Select, type SelectOption } from "../src/renderer/src/components/Select.js";

afterEach(() => { vi.unstubAllGlobals(); });

const OPTIONS: readonly SelectOption[] = [
  { value: "a", label: "A", disabled: true }, { value: "b", label: "B" }, { value: "c", label: "C", disabled: true },
  { value: "d", label: "D" }, { value: "e", label: "E", disabled: true },
];

async function open(value: string) {
  const { document } = installMiniDom();
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", height: "0px" }));
  const { createRoot } = await import("react-dom/client");
  const picked: string[] = [];
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  await act(async () => root.render(createElement(Select, { value, options: OPTIONS, ariaLabel: "Letter", onChange: (next: string) => { picked.push(next); } })));
  const key = (name: string) => act(async () => { document.activeElement.dispatchEvent(new MiniEvent("keydown", { key: name })); });
  document.querySelector(".select-trigger")!.focus();
  await key("ArrowDown");
  return { picked, key, at: () => document.activeElement.getAttribute("aria-label"), document, close: () => act(async () => root.unmount()) };
}

it("moves only between the entries that can be picked", async () => {
  const menu = await open("d");
  try {
    expect(menu.at()).toBe("D");
    await menu.key("ArrowDown"); expect(menu.at()).toBe("B");
    await menu.key("ArrowUp"); expect(menu.at()).toBe("D");
    await menu.key("Home"); expect(menu.at()).toBe("B");
    await menu.key("End"); expect(menu.at()).toBe("D");
    await menu.key("Enter");
    expect(menu.picked).toEqual(["d"]);
  } finally { await menu.close(); }
});

it("starts at the first entry that can be picked when the chosen one cannot be", async () => {
  const menu = await open("c");
  try {
    expect(menu.at()).toBe("B");
    const entries = menu.document.querySelectorAll('[role="option"]');
    expect(entries.map((entry) => entry.hasAttribute("disabled"))).toEqual([true, false, true, false, true]);
    await act(async () => { entries[2]!.dispatchEvent(new MiniEvent("click")); });
    expect(menu.picked).toEqual([]);
  } finally { await menu.close(); }
});
