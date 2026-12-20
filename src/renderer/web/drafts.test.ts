import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../tests/helpers/mini-dom.js";
import type { Chat, PageEvent, WebState } from "../../shared/web.js";

const model = { provider: "fixture", model: "fixture-model" };
const first: Chat = { ...model, id: "first", title: "First chat" };
const second: Chat = { ...model, id: "second", title: "Second chat" };
const created: Chat = { ...model, id: "created", title: "Created chat" };
const state: WebState = {
  core: "ready", folder: "/fixture", timeline: false, models: [model], chats: [first, second],
};
const { bridge } = vi.hoisted(() => ({
  bridge: { state: vi.fn(), open: vi.fn(), create: vi.fn(), send: vi.fn(), jobs: vi.fn() },
}));
vi.mock("./bridge.js", () => ({ bridge, setTimeline: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it.each([["Appearance", "Appearance"], ["Market", "Open jobs"]])(
  "keeps browser drafts scoped to their chats across %s and clears sent text",
  async (view, heading) => {
    const dom = installMiniDom();
    const { document, window } = dom;
    Object.assign(document, { compatMode: "CSS1Compat" });
    window.agenc = { platform: "browser", timeline: false };
    vi.stubGlobal("matchMedia", window.matchMedia.bind(window));
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    Object.assign(document.documentElement, { classList: { toggle() {} }, dataset: {} });
    // The mini DOM does not reflect the initial textarea value on mount.
    const createElementNode = document.createElement.bind(document);
    document.createElement = tag => {
      const node = createElementNode(tag);
      if (tag === "textarea") Object.defineProperty(node, "defaultValue", {
        set(value: string) { node.value = value; },
      });
      return node;
    };
    bridge.state.mockResolvedValue(state);
    bridge.open.mockImplementation(async ({ id }) => ({ schemaVersion: 1, sessionId: id, entries: [] }));
    bridge.create.mockResolvedValue(created);
    bridge.send.mockResolvedValue(null);
    bridge.jobs.mockResolvedValue([]);

    const { createRoot } = await import("react-dom/client");
    const { WebApp } = await import("./WebApp.js");
    const container = document.body.appendChild(document.createElement("div")) as unknown as Element;
    const root = createRoot(container);
    let receive!: (event: PageEvent) => void;
    const subscribe = (callback: typeof receive) => { receive = callback; };
    const field = () => document.querySelector('textarea[aria-label="Message"]')!;
    const click = (name: string) => act(async () => {
      const button = buttonNamed(dom, name) ?? document.querySelector(`button[aria-label="${name}"]`);
      expect(button, name).toBeTruthy();
      button!.dispatchEvent(new MiniEvent("click"));
    });
    const type = (value: string) => act(async () => {
      const input = field();
      input.value = value;
      input.dispatchEvent(new MiniEvent("input"));
    });

    try {
      await act(async () => root.render(createElement(WebApp, { subscribe })));
      storage.setItem.mockClear();
      await type("Unsent new chat");
      await click(first.title);
      expect(field().value).toBe("");
      await type("Unsent first chat");
      await click(second.title);
      expect(field().value).toBe("");
      await type("Unsent second chat");
      await click(first.title);
      expect(field().value).toBe("Unsent first chat");

      await click(view);
      expect(document.querySelector("h1.settings-heading")?.textContent).toBe(heading);
      expect(field()).toBeNull();
      await click("Back to chat");
      const restored = [field().value];
      await click(second.title);
      restored.push(field().value);
      await click("New chat");
      restored.push(field().value);
      expect(restored).toEqual(["Unsent first chat", "Unsent second chat", "Unsent new chat"]);

      await click("Send message");
      expect(bridge.create).toHaveBeenCalledWith(model);
      expect(bridge.send).toHaveBeenCalledTimes(1);
      expect(bridge.send).toHaveBeenLastCalledWith({ id: created.id, text: "Unsent new chat" });
      await act(async () => receive({ kind: "finished", code: 0 }));
      expect(field().value).toBe("");
      await click("New chat");
      expect(field().value).toBe("");

      await click(first.title);
      await click("Send message");
      expect(bridge.send).toHaveBeenCalledTimes(2);
      expect(bridge.send).toHaveBeenLastCalledWith({ id: first.id, text: "Unsent first chat" });
      await act(async () => receive({ kind: "finished", code: 0 }));
      await click(view);
      await click("Back to chat");
      expect(field().value).toBe("");
      await click(second.title);
      expect(field().value).toBe("Unsent second chat");
      expect(storage.setItem).not.toHaveBeenCalled();

      await act(async () => root.render(null));
      await act(async () => root.render(createElement(WebApp, { subscribe })));
      await click(second.title);
      expect(field().value).toBe("");
    } finally {
      await act(async () => root.unmount());
    }
  },
);
