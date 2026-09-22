import { addMessage, updateMessage } from "./db";
import { endCodeProgress } from "./codeProgress";
import { reduceOutputReasoning, OUTPUT_RECOVERY_HINT } from "./outputBudget";
import { InterruptedModelStreamError } from "./interruptedStream";
import { botIdentity } from "./botTypes";
import { log } from "./log";
import type { TurnConfig } from "./provider";
import type { OutputBudget, RecoveryCounters, RunContext, RunLedger, Speaker } from "./runLoopState";

/**
 * Request-side guards of the agent loop: the provider's context rejection and
 * the two once-only automatic recoveries (an interrupted stream, a
 * reasoning-only output cutoff). Predicates are pure; the record* functions
 * perform the writes, log lines and events in the order the loop always used,
 * and the loop keeps its own `continue`. Live reads (time left, shared rounds)
 * arrive as thunks and are evaluated in the original conjunction order, so the
 * number of remainingMs() calls and SQLite reads does not change.
 */
export const isContextRejection = (error: unknown): boolean => /context.{0,50}(length|window|limit|exceed)|too many tokens|maximum context/i.test(String(error));

export function canRecoverStream(error: unknown, gate: { aborted: boolean; final: boolean; streamRecoveries: number; round: number; maxRounds: number; summaryTimeReached: () => boolean; roundsRemaining: () => number }): error is InterruptedModelStreamError {
  return error instanceof InterruptedModelStreamError && !gate.aborted && !gate.final && gate.streamRecoveries < 1
    && gate.round + 1 < gate.maxRounds && !gate.summaryTimeReached() && gate.roundsRemaining() > 1;
}

/** The interrupted response returned no executable call: reject its row, keep the earlier prose, record one recovery pair. */
export function recordStreamRecovery(error: InterruptedModelStreamError, ctx: RunContext, round: { storedId: string; content: string; reasoning: string; earlierProse: string }, speaker: Speaker, ledger: RunLedger, counters: RecoveryCounters): void {
  counters.streamRecoveries++;
  log("info", "run.guard", { runId: ctx.runId, guard: "stream-recovery", endpoint: speaker.endpoint.id, model: speaker.model });
  ledger.rounds++; ledger.promptTokens += error.result.promptTokens; ledger.completionTokens += error.result.completionTokens;
  // This request has not returned any executable calls. Earlier completed
  // tools remain in history; never replay them or salvage truncated JSON.
  updateMessage(round.storedId, round.content, round.reasoning, "", "rejected");
  ctx.emit({ type: "replace_reply", text: round.earlierProse, rejectedMessageId: round.storedId });
  if (ctx.runId) endCodeProgress(ctx.runId, ctx.emit);
  const detail = "The provider interrupted the response. Its incomplete text and tool calls were discarded. Continuing once from the last completed action; earlier actions will not be replayed.";
  const id = `stream_recovery_${round.storedId}`;
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, botSnapshot: JSON.stringify(botIdentity(speaker.bot)), toolCalls: JSON.stringify([{ id, type: "function", function: { name: "recover_stream", arguments: "{}" } }]) });
  addMessage(ctx.conversationId, "tool", JSON.stringify({ interrupted: true, incompleteCallsExecuted: false, instruction: "Continue the original task. Use completed tool results already in history. Generate any unfinished tool call again in full; no action from the interrupted response was executed." }), { runId: ctx.runId, botSnapshot: JSON.stringify(botIdentity(speaker.bot)), name: "recover_stream", toolCallId: id, detail });
  ctx.emit({ type: "stage", id, label: "Recovering interrupted response", icon: "list", state: "active", detail });
  ctx.emit({ type: "stage", id, label: "Recovering interrupted response", icon: "list", state: "done", detail });
}

/** Only a reasoning-only cutoff is retried automatically: no action was issued, and the next request changes strategy instead of looping. */
export const canRecoverOutput = (gate: { cutOffTool: boolean; content: string; reasoning: string; outputRecoveries: number; round: number; maxRounds: number }): boolean =>
  !gate.cutOffTool && !gate.content.trim() && Boolean(gate.reasoning.trim()) && gate.outputRecoveries < 1 && gate.round + 1 < gate.maxRounds;

export function recordOutputRecovery(cfg: TurnConfig, ctx: RunContext, storedId: string, counters: RecoveryCounters, budget: OutputBudget): void {
  counters.outputRecoveries += 1; budget.recoveringOutput = true;
  log("info", "run.guard", { runId: ctx.runId, guard: "output-recovery", maxTokens: cfg.maxTokens });
  const reasoningChange = reduceOutputReasoning(cfg);
  const id = `recover_${storedId}`;
  const detail = `The model used its ${cfg.maxTokens.toLocaleString("en-US")}-token response budget on reasoning. Retrying once with a request for smaller concrete steps${reasoningChange}; the token limit is unchanged.`;
  // Unlike recover_stream, these rows carry no speaker snapshot; reopened chats attribute them to the default bot.
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "recover_output", arguments: "{}" } }]) });
  addMessage(ctx.conversationId, "tool", JSON.stringify({ detail, instruction: OUTPUT_RECOVERY_HINT, noActionExecuted: true }), { runId: ctx.runId, name: "recover_output", toolCallId: id, detail, state: "done" });
  ctx.emit({ type: "stage", id, label: "Recovering from response limit", detail, icon: "list", state: "done" });
}
