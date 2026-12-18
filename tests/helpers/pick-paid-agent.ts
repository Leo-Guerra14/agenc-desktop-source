/**
 * Page code for the Electron fixtures: picks "Agent for paid jobs" the way a person does, by opening the app's
 * menu and pressing the agent's entry. It brings `flushSync` along, so a page that uses it does not import it again.
 */
export const PICK_PAID_AGENT = String.raw`
    import {flushSync} from "react-dom";
    import {paidRoomAgents} from "./src/shared/paidRoomAgents";
    const pickPaidAgent = id => {
      const row = document.querySelector(".market-paid-agent");
      flushSync(() => row.querySelector(".select-trigger").click());
      const label = id === "core" ? "AgenC Core (API key)" : paidRoomAgents[id];
      const entry = [...row.querySelectorAll("[role=option]")].find(node => node.getAttribute("aria-label") === label);
      if (!entry) throw Error("No agent " + id);
      entry.click();
    };
`;
