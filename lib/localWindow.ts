/**
 * The window llama-server starts with (--ctx-size) and what limits the window the agent then
 * uses on the local connection. Pure, so Settings recomputes it from an unsaved draft and
 * Diagnostics from the saved values; lib/localModels.ts launches with requestedWindow().
 */
export type LocalWindowFacts = {
  /** The local connection's saved window (LLM_<ID>_CONTEXT_TOKENS); null follows the Agent setting. */
  setting: number | null;
  /** LLAMA_MAX_CTX from config.env. It applies only while the connection has no saved window. */
  legacy: number | null;
  /** Agent > Context window. */
  agent: number;
  /** The loaded model, else the last one loaded, and the context it was trained for. */
  model: string | null;
  trained: number | null;
  /** The running server this app started: its --ctx-size, and n_ctx and slots from its /props. */
  launched: number | null;
  reported: number | null;
  slots: number | null;
  /** Memory the model needs beside its context cache, the cache per token and the planning budget. null: unknown layout. */
  memory: { baseBytes: number; perToken: number; budget: number } | null;
  /** Prompt checkpoints the app asked for (hybrid and sliding-window models), and why. */
  checkpointMinStep?: number | null;
  kind?: "hybrid" | "sliding-window" | "recurrent" | null;
};
export type WindowLimit = "trained" | "setting" | "legacy" | "agent" | "server";
export const WINDOW_LIMIT_LABEL: Record<WindowLimit, string> = {
  trained: "the model's trained context", setting: "the Server context window", legacy: "LLAMA_MAX_CTX",
  agent: "Agent > Context window", server: "the running server",
};

/** What the server is asked for: the connection's window, else LLAMA_MAX_CTX, else the Agent setting. */
export function requestedWindow(facts: Pick<LocalWindowFacts, "setting" | "legacy" | "agent">): { tokens: number; source: "setting" | "legacy" | "agent" } {
  if (facts.setting) return { tokens: facts.setting, source: "setting" };
  if (facts.legacy) return { tokens: facts.legacy, source: "legacy" };
  return { tokens: facts.agent, source: "agent" };
}

/** The largest window the memory estimate fits in the planning budget, in whole KiB of tokens, never above the trained context. */
export function memoryWindow(memory: LocalWindowFacts["memory"], trained: number | null): number | null {
  if (!memory || !(memory.perToken > 0) || !(memory.budget > 0)) return null;
  const fit = Math.max(0, Math.floor((memory.budget - memory.baseBytes) / memory.perToken / 1024) * 1024);
  return trained ? Math.min(trained, fit) : Math.min(1000000, fit);
}

export function describeLocalWindow(facts: LocalWindowFacts) {
  const requested = requestedWindow(facts);
  const launch: { tokens: number; limit: WindowLimit } = facts.trained && facts.trained < requested.tokens
    ? { tokens: facts.trained, limit: "trained" } : { tokens: requested.tokens, limit: requested.source };
  // A running server holds what it was started with until the model is loaded again.
  const running = facts.reported ?? facts.launched;
  // The agent's window: the Agent setting, the connection's window as a cap (lib/provider.ts contextLimit), and the server's.
  const window = Math.min(facts.agent, facts.setting ?? facts.agent, running ?? launch.tokens);
  const limits: WindowLimit[] = [];
  if (launch.limit === "trained" && launch.tokens === window && (running ?? launch.tokens) === window) limits.push("trained");
  if (facts.setting === window) limits.push("setting");
  else if (!facts.setting && facts.legacy === window && (running ?? launch.tokens) === window) limits.push("legacy");
  if (facts.agent === window) limits.push("agent");
  if (!limits.length) limits.push("server");
  const memoryFit = memoryWindow(facts.memory, facts.trained);
  return {
    requested, launch, running, window, limits, memoryFit,
    reloadNeeded: running !== null && running !== launch.tokens,
    memoryBytes: facts.memory ? facts.memory.baseBytes + facts.memory.perToken * launch.tokens : null,
    memoryAbove: memoryFit !== null && launch.tokens > memoryFit,
  };
}
