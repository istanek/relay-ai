import { availableTools } from "./tools";
import { ON_DEMAND_NAMES } from "./onDemandTools";
import { systemPrompt } from "./prompts";

/**
 * What every request sends before any history: the tool catalog and system prompt, plus 2 KiB for the run's envelopes.
 * Without the desktop-only browser schema (about 480 tokens): the floor is the same in every build, and a 16,384-token
 * local window keeps its short reply instead of being refused by the round-up. Runs budget the tools they send.
 *
 * The on-demand tools are left out for the same reason by a different route: they join a conversation only once one
 * has asked for them (lib/onDemandTools.ts), so counting them here would raise the window every local model must have
 * for schemas almost no request carries. The conversation that does ask budgets them like any other tool. That list
 * is read from the registry rather than repeated here, because a hand-maintained copy of it is a copy that goes
 * stale the next time a tool joins it.
 *
 * The rest is read from availableTools(), which is what requests actually send: an installation with no Google account
 * and no MCP server does not carry their schemas, so it should not be told it needs a window to hold them. Measured on
 * this catalog, counting them regardless cost about 3,300 tokens - the difference between needing a 16k local model and
 * a 13k one. Connecting an account raises the figure again, honestly, because from then on the requests do carry it.
 */
/** `browser` is desktop-only and about 480 tokens; the rest come from the registry. */
const OUTSIDE_THE_FLOOR = new Set(["browser", ...ON_DEMAND_NAMES]);

export function reservedInputTokens(): number {
  const floorTools = availableTools().filter(tool => !OUTSIDE_THE_FLOOR.has(tool.function.name));
  return Math.ceil((Buffer.byteLength(JSON.stringify(floorTools)) + Buffer.byteLength(systemPrompt("[workspace]"))) / 3) + 2048;
}

/** The smallest local server window the agent works in: that input and a short reply, in whole thousands. The response
 * limit shrinks with the window, so unlike another connection's cap it does not have to hold the full output setting. */
export function minimumLocalWindow(): number {
  return Math.ceil((reservedInputTokens() + 1024) / 1000) * 1000;
}
