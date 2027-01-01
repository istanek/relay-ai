import type { Endpoint, Message, TurnConfig } from "../models/provider";
import type { ModelContext } from "../models/modelContext";
import type { OutputBudget } from "./runLoopState";
import type { RunReasoning } from "../models/modelReasoning";
import { effectiveOutputTokens, reduceOutputReasoning } from "./outputBudget";
import { workerInstruction } from "../team/workerPolicy";

/** Auto works continuously within the durable shared allowance, preserving the
 * same Stop/deadline/loop guards. Positive settings and worker caps stay explicit.
 * Keep one request for closing; callers without a task ledger retain a small bound. */
export function attemptToolRounds(configured: number, remaining?: number | null, requested?: number): number {
  // null is an explicitly unlimited durable task; undefined is no task ledger.
  const available = remaining === null ? Number.MAX_SAFE_INTEGER : remaining === undefined ? undefined : Math.max(0, remaining - 1);
  const limit = configured > 0 ? configured : available ?? 20;
  return Math.max(0, Math.min(limit, requested === undefined ? Infinity : Math.max(0, requested), available ?? Infinity));
}

/** Pace optional delivery opinions by work already performed. A tool batch earns no extra
 * allowance. Leave room both in the shared request ledger and before the summary deadline. */
export function deliveryReviewBudget(rounds: number, requestsLeft: number, workMs: number) {
  const timeoutMs = Math.min(25000, Math.floor(workMs / 4));
  if (requestsLeft < 4 || timeoutMs < 1000) return { opinions: 0, priorityOpinions: 0, timeoutMs: 0 };
  // Embedded labels share a slow allowance. A likely message can use one opinion per
  // completed work round, including unused rounds. Both draw on the same spend.
  return { opinions: 1 + Math.floor(rounds / 10), priorityOpinions: Math.max(1, rounds), timeoutMs };
}

export function closingInstruction(reason: string, toolCalls: number, stagnation = false): string {
  return `${reason} Tool execution is now disabled for this closing answer. ${toolCalls} tool attempts were recorded in this attempt; use their actual recorded results, not this count, as evidence. Summarize verified findings with available source links, precise coverage, remaining work and blockers. Distinguish snippets from full content, estimates from exact counts, and failed/skipped calls from successful results. Do not say that no tools were used merely because tools are disabled now. Clearly state why this attempt stopped; do not claim unfinished work is complete or invent missing findings.${stagnation ? " Repeated tool use stopped; that does not invalidate successful recorded checks. If all required work, source review and findings are resolved on the current artifacts, deliver the supported result and its limitations. Otherwise state the remaining work; do not infer success from the guard." : ""}`;
}

// The reasons a limit closes a run early (time, shared requests, rounds, an unusable response): receipts, tests and
// the closing instruction quote them verbatim. The stagnation reason is in runProgress.ts; a worker's checkpoint and
// handback reasons are in runLoopCompletion.ts.
export const SUMMARY_TIME_REASON = "The run is reserving its remaining time for a closing summary.";
export const SHARED_RESERVE_REASON = "The task is reserving its last shared model request for a closing answer; Continue does not reset the shared allowance.";
/** A worker's last usable request is its handback; `parentReserve` shared requests stay for its parent's review. */
export const workerReserveReason = (parentReserve: number) =>
  `The worker is reserving its last available request for a closing handback and leaving ${parentReserve} shared requests for the main bot's review.`;
/** Said in place of the message of a response the server ended with an error: that message is the server's text, and this one goes to the model. */
export const SERVER_ERROR_CAUSE = "The model server ended its response with an error.";
/** `cause` is the unusable response's own message (lib/models/interruptedStream.ts). */
export const unusableResponseReason = (cause: string) =>
  `${cause} No further recovery is available in this attempt, so it stopped asking the model to act and closes with a summary of what is recorded.`;
/**
 * Said with the reason above when the run's thinking had been ended at its limit. Asked again without thinking, a model
 * with a hard problem sometimes returns nothing, twice, and the run then closes on a summary that is flagged for
 * attention: with one bot's profile that happened in one of seven runs of a puzzle, and it read as a fault of the app.
 * The summary is an answer given without the thought the problem needed, and this says so and what to change.
 */
export const thoughtCutReason = (limit: number) =>
  ` Before that the model's thinking had been ended at its ${limit.toLocaleString("en-US")}-token limit, `
  + "so this summary is an answer given without further thought. "
  + "A task that needs long thinking can run with Reasoning set to Auto or High for this connection or model.";
export const attemptLimitReason = (maxRounds: number) => `Reached this attempt's limit of ${maxRounds} tool rounds. Continue uses the remaining shared task allowance; it does not reset that allowance.`;

// cfg is the one TurnConfig of the run and is mutated in place; the budget
// record keeps the ceiling that preparedConfig() restores before every request.
/** Closing keeps the configured ceiling and actual context limit. Reasoning may
 * share that allowance even when reduced, so an extra small cap can lose findings. */
export function prepareClosing(cfg: TurnConfig, budget: OutputBudget): void {
  cfg.maxTokens = Math.min(cfg.maxTokens, budget.outputCeiling);
  cfg.skipAuxiliaryReduction = true;
  cfg.withoutTools = true;
  reduceOutputReasoning(cfg);
}

/** The provider reported a smaller context than assumed; its number is authoritative. */
export function shrinkToReportedContext(cfg: TurnConfig, budget: OutputBudget, reported: number): void {
  cfg.contextTokens = reported;
  budget.outputCeiling = effectiveOutputTokens(budget.outputCeiling, reported);
  if (cfg.outputReserve !== undefined) cfg.outputReserve = effectiveOutputTokens(cfg.outputReserve, reported);
  if (cfg.ollamaContext) cfg.ollamaContext = reported;
}

/** After an approved handoff the recipient's endpoint, model, Reasoning choice and measured capacity replace the sender's;
 * explicit resets first, then the choice and the capacity, then the ceiling. */
export function adoptHandoffCapacity(cfg: TurnConfig, budget: OutputBudget, requestedMaxTokens: number, next: { endpoint: Endpoint; model: string; capacity: ModelContext; reasoning: RunReasoning }): void {
  Object.assign(cfg, { endpoint: next.endpoint, model: next.model, contextTokens: next.capacity.limit, ollamaContext: undefined, supportsThinking: undefined, supportsImages: undefined, reasoningEffort: undefined, systemMessagesFirst: undefined, thinking: undefined,
    pastReasoning: undefined, template: undefined, thinkingBudget: undefined, reasoningChoice: undefined, reasoningSource: undefined }, next.reasoning, next.capacity,
    { maxTokens: effectiveOutputTokens(requestedMaxTokens, next.capacity.limit, next.capacity.maxOutputTokens) });
  budget.outputCeiling = cfg.outputReserve = cfg.maxTokens;
  if (budget.recoveringOutput) reduceOutputReasoning(cfg);
}

/** Per-request system messages after the prepared history, in this fixed order: worker policy, closing instruction.
 * Both are the same on every request they appear in; facts that change are notes in the history (lib/prompt/runContext.ts). */
export function appendRuntimeSystemMessages(messages: Message[], flags: { worker: boolean; closing?: string }): void {
  if (flags.worker) messages.push({ role: "system", content: workerInstruction() });
  if (flags.closing !== undefined) messages.push({ role: "system", content: flags.closing });
}
