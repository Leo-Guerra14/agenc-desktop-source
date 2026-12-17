import { BRIDGE_SERVER_NAME } from "../../../../shared/outsideAgents.js";
import { paidAgentProviders } from "../../../../shared/paidRoomAgents.js";
import { hermesJobProfile } from "./hermesJob.js";

// Use the same DeepSeek price table and fixed provider routes as Hermes. The room pins
// the canonical Flash model for the whole turn, independent of chat preferences.
export const dshJob = {
  ...hermesJobProfile(paidAgentProviders.dsh, "deepseek-flash")!,
  tool: `mcp__${BRIDGE_SERVER_NAME}__room_bash`,
} as const;

// A paid session has no seller or wallet bridge. Its only Market tool redeems
// a single command ticket with the guest supervisor.
export const dshMarketBridge = {
  name: BRIDGE_SERVER_NAME,
  command: "/usr/bin/python3",
  args: ["-I", "/agent/market.py"],
  env: [],
};
