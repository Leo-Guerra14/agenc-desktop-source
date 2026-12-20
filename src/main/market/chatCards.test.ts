import { describe, expect, it } from "vitest";
import { cardIdsIn, chatOfCallId, ChatCards, MOST_CHAT_CARDS, notingChatCards } from "./chatCards.js";
import { callIdentity } from "./marketTools.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";

describe("chat cards", () => {
  it("names the chat of a chat's call id and nothing else", () => {
    expect(chatOfCallId(callIdentity("sess:one/two", "call_0"))).toBe("sess:one/two");
    expect(chatOfCallId("seller-card-abc")).toBeUndefined();
    expect(chatOfCallId(null)).toBeUndefined();
    expect(chatOfCallId("%E0%A4%A:x")).toBeUndefined();
  });

  it("reads the card ids a hire, a wait and a worker quote name", () => {
    expect(cardIdsIn("market.hire", {}, { job: {}, approval: { id: "ap_1" } })).toEqual(["ap_1"]);
    expect(cardIdsIn("approvals.wait", { approvalId: "ap_2" }, undefined)).toEqual(["ap_2"]);
    expect(cardIdsIn("work.request", {}, { id: "work_3" })).toEqual(["work_3"]);
    expect(cardIdsIn("market.hire", {}, { job: {}, approval: null })).toEqual([]);
    expect(cardIdsIn("jobs.list", { approvalId: "ap_4" }, [{ id: "work_5" }])).toEqual([]);
  });

  it("keeps the newest cards only", () => {
    const cards = new ChatCards();
    for (let i = 0; i < MOST_CHAT_CARDS + 5; i += 1) cards.note(`ap_${i}`, "s1");
    expect(Object.keys(cards.snapshot())).toHaveLength(MOST_CHAT_CARDS);
    expect(cards.sessionOf("ap_0")).toBeUndefined();
    expect(cards.sessionOf(`ap_${MOST_CHAT_CARDS + 4}`)).toBe("s1");
    cards.note("", "s1");
    cards.note("ap_x", "");
    expect(cards.sessionOf("ap_x")).toBeUndefined();
  });

  it("keeps a reused worker quote in its original chat", () => {
    const seen: string[] = [];
    const cards = new ChatCards(id => { seen.push(`${id}:${cards.sessionOf(id)}`); });
    cards.note("work_1", "oa-claude");
    cards.note("work_1", "oa-claude");
    cards.note("work_1", "oa-codex");
    expect(seen).toEqual(["work_1:oa-claude"]);
    expect(cards.sessionOf("work_1")).toBe("oa-claude");
  });

  it("notes the cards a chat's connection raises, and passes every call through unchanged", async () => {
    const cards = new ChatCards();
    const calls: string[] = [];
    const client = {
      role: "agent", agentId: "a1", close: () => {},
      call: async (method: string) => {
        calls.push(method);
        if (method === "market.hire") return { job: { id: "j1" }, approval: { id: "ap_9" } };
        if (method === "bad") throw new Error("refused");
        return { ok: true };
      },
    } as unknown as WalletClient;
    const noted = notingChatCards(client, "chat-1", cards);
    await expect(noted.call("market.hire" as never, {} as never)).resolves.toEqual({ job: { id: "j1" }, approval: { id: "ap_9" } });
    await expect(noted.call("bad" as never, {} as never)).rejects.toThrow("refused");
    expect(calls).toEqual(["market.hire", "bad"]);
    expect(cards.snapshot()).toEqual({ ap_9: "chat-1" });
    // Without a chat nothing is wrapped.
    expect(notingChatCards(client, undefined, cards)).toBe(client);
  });
});

it("does not adopt a reused card after the chat map is lost or through an approval lookup", async () => {
  const cards = new ChatCards();
  const old = { id: "work_old", agentId: "a1", action: "submit", job: { task: "t1" }, reused: true };
  const chat = notingChatCards({ role: "agent", agentId: "a1", close() {}, call: (async () => old) as never }, "other", cards);
  await chat.call("work.quote", { agentId: "a1", action: "submit", task: "t1" });
  await chat.call("approvals.get", { approvalId: "work_old" });
  expect(cards.sessionOf(old.id)).toBeUndefined();
});
