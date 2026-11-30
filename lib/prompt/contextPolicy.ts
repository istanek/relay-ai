/**
 * The app's side of lib/harness/tokenBudget.ts: which model a request counts tokens for, who answers it, whether it sends
 * tools, and where learned token ratios are kept.
 *
 * Compaction with hysteresis (speed plan step 5): llama.cpp and cloud prompt caches reuse only the prefix a request
 * shares with the previous one, so the history is rendered from stored state (observations.packed_at, the omitted rows
 * and the memory in agent_state) and is rewritten only by a compaction step. When a request's estimate passes
 * COMPACTION.trigger of its input budget, one step packs the oldest observations, then omits the oldest history, down
 * to COMPACTION.target; the requests after it only append until the trigger is passed again (lib/prompt/assembly.ts).
 * One step is taken for another reason than the trigger: the first request of a scheduled task's occurrence omits the
 * earlier runs of the chat its occurrences share (TurnConfig.setAside), so every occurrence starts from their memory.
 */
import { BYTES_PER_TOKEN, contextBudget, countMessages, countTools, textTokens, TokenCalibration, type CalibrationState, type ContextBudget,
  type RawCount, type ResponseRole } from "../harness/tokenBudget";
import { contextLimit, type Message, type TurnConfig } from "../models/provider";
import { executionRole } from "../team/workerPolicy";

export { COMPACTION, compactionTarget, shouldCompact } from "../harness/tokenBudget";

// One store for every route bundle of the server, like the model facts (lib/models/modelContext.ts). Kept for the life of the
// process: a restart relearns from the first report, which is one request away.
const shared = globalThis as typeof globalThis & { sparkTokenCalibration?: TokenCalibration };
/** The process's learned ratios. Its store can be read and filled by whoever wants them to outlive the process. */
export const tokenCalibration = () => shared.sparkTokenCalibration ??= new TokenCalibration(new Map<string, CalibrationState>());

type ModelRef = Pick<TurnConfig, "endpoint" | "model">;
/** The store key of a model: connection type, URL and model name. */
export const calibrationKey = (cfg?: ModelRef) => cfg ? `${cfg.endpoint.type}|${cfg.endpoint.baseUrl}|${cfg.model}` : "";

/** Planned token counts for one model: raw counts times its learned factor; images are counted from their pixels. */
export type TokenCounter = {
  factor: number;
  messages(messages: readonly Message[]): number;
  tools(tools: readonly unknown[]): number;
  text(text: string): number;
  /** Bytes of plain text that fit in `tokens` planned tokens, for limits stated in bytes (source pages). */
  bytes(tokens: number): number;
};

/** The counter for the request's model; without one, the default ratio every model starts with. */
export function tokenCounter(cfg?: ModelRef): TokenCounter {
  const factor = tokenCalibration().factor(calibrationKey(cfg));
  return {
    factor,
    messages: messages => { const raw = countMessages(messages); return Math.ceil(raw.text * factor) + raw.images; },
    tools: tools => Math.ceil(countTools(tools) * factor),
    text: text => Math.ceil(textTokens(text) * factor),
    bytes: tokens => Math.max(0, Math.floor(tokens / factor) * BYTES_PER_TOKEN),
  };
}

/**
 * Learns from a sent request: what it contained (messages as sent, including system messages added after
 * preparation, and the tools it offered) against the prompt size the provider reported. Reports that cannot be a
 * measurement of this prompt are ignored (lib/harness/tokenBudget.ts CALIBRATION.plausible).
 */
export function observePromptTokens(cfg: ModelRef, messages: readonly Message[], tools: readonly unknown[] | undefined, promptTokens: number): boolean {
  const sent = countMessages(messages);
  const raw: RawCount = { text: sent.text + countTools(tools ?? []), images: sent.images };
  return tokenCalibration().observe(calibrationKey(cfg), raw, promptTokens);
}

/**
 * A request planned without a tool catalog: the closing answer, which lib/agent/llm.ts sends without tools. prepareClosing
 * (lib/agent/runBudget.ts) marks it with `withoutTools`, so its budget gets the catalog's room back.
 */
export const sendsTools = (cfg: Pick<TurnConfig, "withoutTools">): boolean => !cfg.withoutTools;

/** Who answers a request that sends tools: the run's execution role (lib/team/workerPolicy.ts). */
function workingRole(): ResponseRole {
  const role = executionRole();
  return role === "implementation" ? "worker" : role === "consultation" ? "consultant" : "coordinator";
}

/** Who answers this request: a closing answer, or the run's execution role. */
export const responseRole = (cfg: Pick<TurnConfig, "withoutTools">): ResponseRole => sendsTools(cfg) ? workingRole() : "closing";

/**
 * The request's budget (lib/harness/tokenBudget.ts contextBudget). The reserve is capped by the run's output ceiling
 * (cfg.outputReserve), which stays the same for one request's smaller limit, so the budget does not move within a run.
 * toolsSent: whether the catalog is charged; by default whether this request sends it.
 */
export function requestBudget(cfg: TurnConfig, toolTokens: number, toolsSent = sendsTools(cfg)): ContextBudget {
  return contextBudget({ contextLimit: cfg.contextTokens ?? contextLimit(cfg.endpoint), toolTokens, toolsSent,
    role: toolsSent ? workingRole() : "closing", maxOutputTokens: cfg.outputReserve ?? cfg.maxTokens });
}
