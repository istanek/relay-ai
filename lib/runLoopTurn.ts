import { addMessage, updateMessage } from "./db";
import { endCodeProgress } from "./codeProgress";
import { reduceOutputReasoning, OUTPUT_RECOVERY_HINT, OUTPUT_RECOVERY_STRICT_HINT, PROSE_CONTINUATION_HINT } from "./outputBudget";
import { InterruptedModelStreamError } from "./interruptedStream";
import { providerWords } from "./modelEndpointError";
import { botIdentity } from "./botTypes";
import { log } from "./log";
import type { TurnConfig } from "./provider";
import type { OutputBudget, RecoveryCounters, RunContext, RunLedger, Speaker } from "./runLoopState";

/**
 * Request-side guards of the agent loop: the provider's context rejection and
 * the bounded per-progress-episode recoveries (an interrupted stream, a
 * reasoning-only output cutoff). Predicates are pure; the record* functions
 * perform the writes, log lines and events in the order the loop always used,
 * and the loop keeps its own `continue`. Live reads (time left, shared rounds)
 * arrive as thunks and are evaluated in the original conjunction order, so the
 * number of remainingMs() calls and SQLite reads does not change.
 */
export const isContextRejection = (error: unknown): boolean => /context.{0,50}(length|window|limit|exceed)|too many tokens|maximum context/i.test(providerWords(error));

export function canRecoverStream(error: unknown, gate: { aborted: boolean; final: boolean; streamRecoveries: number; round: number; maxRounds: number; summaryTimeReached: () => boolean; roundsRemaining: () => number }): error is InterruptedModelStreamError {
  return error instanceof InterruptedModelStreamError && !gate.aborted && !gate.final && gate.streamRecoveries < 1
    && gate.round + 1 < gate.maxRounds && !gate.summaryTimeReached() && gate.roundsRemaining() > 1;
}

/** The interrupted response returned no executable call: reject its row, keep the earlier prose, record one recovery pair. */
export function recordStreamRecovery(error: InterruptedModelStreamError, ctx: RunContext, round: { storedId: string; content: string; reasoning: string; earlierProse: string }, speaker: Speaker, ledger: RunLedger, counters: RecoveryCounters, reasoningChange = ""): void {
  counters.streamRecoveries++;
  log("info", "run.guard", { runId: ctx.runId, guard: "stream-recovery", endpoint: speaker.endpoint.id, model: speaker.model });
  ledger.rounds++; ledger.promptTokens += error.result.promptTokens; ledger.completionTokens += error.result.completionTokens;
  // This request has not returned any executable calls. Earlier completed
  // tools remain in history; never replay them or salvage truncated JSON.
  const empty = error.causeKind === "empty";
  const replaced = empty ? "Replaced: the model ended without an answer or action." : error.causeKind === "source_batch" ? "Replaced: the requested read batch would not fit the context." : error.causeKind === "tool_batch" ? "Replaced: the model requested too many actions at once." : "Replaced: the provider interrupted this response.";
  updateMessage(round.storedId, round.content, round.reasoning, "", "rejected", replaced);
  ctx.emit({ type: "replace_reply", text: round.earlierProse, rejectedMessageId: round.storedId, reason: replaced });
  if (ctx.runId) endCodeProgress(ctx.runId, ctx.emit);
  const detail = empty
    ? `The model ended without an answer or tool call. Continuing once from the last completed action${reasoningChange}; earlier actions will not be replayed.`
    : `${error.causeKind === "source_batch" ? "The requested read batch left too little context for useful source results." : error.causeKind === "tool_batch" ? "The model requested more than 32 actions in one response." : error.causeKind === "idle" ? "The model connection stopped producing output." : "The provider interrupted the response."} Its ${error.causeKind === "source_batch" ? "" : "incomplete "}text and tool calls were discarded. Continuing once from the last completed action; earlier actions will not be replayed.`;
  const id = `stream_recovery_${round.storedId}`;
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, botSnapshot: JSON.stringify(botIdentity(speaker.bot)), toolCalls: JSON.stringify([{ id, type: "function", function: { name: "recover_stream", arguments: "{}" } }]) });
  const instruction = empty
    ? "The previous response ended with no answer or action. Continue the original task from completed results, with brief reasoning and one small complete next action allowed by your role, or a final answer if the work is verified. Do not repeat completed actions, restart the task or expand its scope."
    : error.causeKind === "source_batch"
    ? "The requested batch was too large for this context and none of its actions ran. Retry with just one read_file call in the next response. Use completed results from earlier responses; do not repeat completed actions."
    : error.causeKind === "tool_batch"
    ? "The response requested more than 32 tool calls and none of them ran. Continue from completed results only. Use at most 16 complete tool calls in a response; do not repeat already completed actions."
    : "Continue the original task. Use completed tool results already in history. Generate any unfinished tool call again in full; no action from the interrupted response was executed.";
  addMessage(ctx.conversationId, "tool", JSON.stringify({ interrupted: !empty, ...(empty ? { empty: true } : {}), incompleteCallsExecuted: false, instruction }), { runId: ctx.runId, botSnapshot: JSON.stringify(botIdentity(speaker.bot)), name: "recover_stream", toolCallId: id, detail });
  const label = empty ? "Recovering empty response" : "Recovering interrupted response";
  ctx.emit({ type: "stage", id, label, icon: "list", state: "active", detail });
  ctx.emit({ type: "stage", id, label, icon: "list", state: "done", detail });
}

/**
 * Any response cut off at the output limit is retried: a long reasoning, a long
 * answer (continued from where it stopped) or a cut-off tool call (never
 * executed; rebuilt in smaller steps). Until 2026-09-24 only the reasoning case
 * recovered, so a model writing a large file ended the whole run after one
 * request. Bounded: at most twice per progress episode. A second consecutive
 * truncated tool call receives one distinct, stricter small-action strategy;
 * no partial call is executed. Other consecutive cutoffs do not repeat.
 */
export const OUTPUT_RECOVERY_LIMIT = 2;
export const canRecoverOutput = (gate: { outputRecoveries: number; round: number; maxRounds: number; lastRecoveryRound?: number;
  lastOutputKind?: "reasoning" | "prose" | "tool"; currentKind?: "reasoning" | "prose" | "tool" }): boolean =>
  gate.outputRecoveries < OUTPUT_RECOVERY_LIMIT && gate.round + 1 < gate.maxRounds
  && (gate.lastRecoveryRound !== gate.round - 1 || (gate.outputRecoveries === 1 && gate.lastOutputKind === "tool" && gate.currentKind === "tool"));

export type OutputCutoff = { kind: "reasoning" | "prose" | "tool"; tools: { name: string; argumentChars: number }[] };
export const outputCutoff = (content: string, cutOff: { name: string; argumentChars: number }[] = []): OutputCutoff =>
  ({ kind: cutOff.length ? "tool" : content.trim() ? "prose" : "reasoning", tools: cutOff });

export function recordOutputRecovery(cfg: TurnConfig, ctx: RunContext, storedId: string, counters: RecoveryCounters, budget: OutputBudget, cutoff: OutputCutoff = { kind: "reasoning", tools: [] }, round?: number, strict = false): void {
  counters.outputRecoveries += 1; budget.recoveringOutput = true;
  if (round !== undefined) counters.lastOutputRecoveryRound = round;
  log("info", "run.guard", { runId: ctx.runId, guard: "output-recovery", kind: cutoff.kind, maxTokens: cfg.maxTokens, recovery: counters.outputRecoveries });
  const reasoningChange = reduceOutputReasoning(cfg);
  const id = `recover_${storedId}`;
  const limit = `${cfg.maxTokens.toLocaleString("en-US")}-token`;
  const names = [...new Set(cutoff.tools.map(tool => tool.name))].join(", "), chars = cutoff.tools.reduce((sum, tool) => sum + tool.argumentChars, 0);
  const detail = cutoff.kind === "tool"
    ? `The ${names} call was cut off at the ${limit} response limit after ${chars.toLocaleString("en-US")} characters and was not executed. ${strict ? "Trying one stricter, very small action" : "Retrying with a request to build it in smaller complete steps"}${reasoningChange}; the token limit is unchanged.`
    : cutoff.kind === "prose"
      ? `The answer was cut off at the ${limit} response limit. Retrying with a request to continue exactly where it stopped${reasoningChange}; the token limit is unchanged.`
      : `The model used its ${limit} response budget on reasoning. Retrying with a request for smaller concrete steps${reasoningChange}; the token limit is unchanged.`;
  // Unlike recover_stream, these rows carry no speaker snapshot; reopened chats attribute them to the default bot.
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "recover_output", arguments: "{}" } }]) });
  addMessage(ctx.conversationId, "tool", JSON.stringify({ detail, instruction: strict ? OUTPUT_RECOVERY_STRICT_HINT : cutoff.kind === "prose" ? PROSE_CONTINUATION_HINT : OUTPUT_RECOVERY_HINT, noActionExecuted: true }), { runId: ctx.runId, name: "recover_output", toolCallId: id, detail, state: "done" });
  ctx.emit({ type: "stage", id, label: "Recovering from response limit", detail, icon: "list", state: "done" });
}
