import { tools } from "./tools";
import { systemPrompt } from "./prompts";

/**
 * What every request sends before any history: the tool catalog and system prompt, plus 2 KiB for the run's envelopes.
 * Without the desktop-only browser schema (about 480 tokens): the floor is the same in every build, and a 16,384-token
 * local window keeps its short reply instead of being refused by the round-up. Runs budget the tools they send.
 */
export function reservedInputTokens(): number {
  const floorTools = tools.filter(tool => tool.function.name !== "browser");
  return Math.ceil((Buffer.byteLength(JSON.stringify(floorTools)) + Buffer.byteLength(systemPrompt("[workspace]"))) / 3) + 2048;
}

/** The smallest local server window the agent works in: that input and a short reply, in whole thousands. The response
 * limit shrinks with the window, so unlike another connection's cap it does not have to hold the full output setting. */
export function minimumLocalWindow(): number {
  return Math.ceil((reservedInputTokens() + 1024) / 1000) * 1000;
}
