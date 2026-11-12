import { availableTools } from "../tools/tools";
import { ON_DEMAND_NAMES } from "../tools/onDemandTools";
import { systemPrompt } from "../prompt/prompts";

/**
 * What every request sends before any history: the tool catalog and system prompt, plus 2 KiB for the run's envelopes.
 * Without the desktop-only browser schema (about 480 tokens): the floor is the same in every build, and a 16,384-token
 * local window keeps its short reply instead of being refused by the round-up. Runs budget the tools they send.
 *
 * The on-demand tools are left out for the same reason by a different route: they join a conversation only once one
 * has asked for them (lib/tools/onDemandTools.ts), so counting them here would raise the window every local model must have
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

/**
 * What the floor is made of, so that adding a tool is a decision rather than a drift.
 *
 * The number on its own says nothing about whether it matters. Local models come in a handful of window sizes - 8k,
 * 16k, 32k, 128k - so the floor only costs anything when it crosses one of them, and between crossings a few hundred
 * tokens either way change nothing at all. What this is for is seeing the crossing coming: the breakdown says how
 * much room is left before the next model class is lost, and tests/on-demand-tools.test.mjs fails if it goes.
 */
export const MODEL_CLASSES = [8192, 16384, 32768, 131072] as const;

export function catalogBreakdown() {
  const floorTools = availableTools().filter(tool => !OUTSIDE_THE_FLOOR.has(tool.function.name));
  const tools = Math.ceil(Buffer.byteLength(JSON.stringify(floorTools)) / 3);
  const reserved = reservedInputTokens(), minimum = minimumLocalWindow();
  // The reservation rounds the combined bytes once. Allocate that remainder to
  // the prompt; independently rounding both parts can overstate their sum by one.
  const prompt = reserved - tools - 2048;
  // The smallest window a model actually ships with that this still fits inside, and what is left there for history.
  const fits = MODEL_CLASSES.find(size => size >= minimum) ?? null;
  return {
    tools, prompt, envelope: 2048, reserved, minimum, fits,
    headroom: fits === null ? 0 : fits - reserved,
    largest: floorTools
      .map(tool => ({ name: tool.function.name, tokens: Math.ceil(Buffer.byteLength(JSON.stringify(tool)) / 3) }))
      .sort((a, b) => b.tokens - a.tokens).slice(0, 5),
  };
}
