import type { Emit, RunStats, RunStatus } from "../types";
import type { BotHandoff, BotProfile } from "../team/botTypes";
import type { Endpoint, LlmConfig } from "../models/provider";
import type { RunProgress } from "./runProgress";
import type { ActionReview } from "../review/actionReview";
import type { ModelReasoning } from "../storage/uiPreferenceTypes";
import { speedStats, type SpeedLedger } from "./runTelemetry";

/**
 * The state of one agent run, split into small records that the loop in
 * lib/agent/llm.ts and the modules it delegates to share by reference. Each record
 * has one owner: nothing here is copied, and a handoff or a recovery mutates
 * the same object every closure reads. Types only, plus small helpers.
 */

/** Immutable per-run values, built once in runChatWithAccounts. modelReasoning: the model menu's per-model Reasoning
 * choices as the run started, used for a handoff recipient's model and by delegated workers (lib/models/modelReasoning.ts). */
export type RunContext = { conversationId: string; runId?: string; root: string; signal?: AbortSignal; remainingMs?: () => number; emit: Emit; settings: LlmConfig; roster: BotProfile[]; maxRounds: number; summaryReserveMs: number; summaryTimeReached: () => boolean; progress: RunProgress;
  modelReasoning?: readonly ModelReasoning[]; sourcePageBytes?: number; questionMode?: "interactive" | "mixed" };
/** Counters the receipt is built from, updated after every provider request and tool call. */
export type RunLedger = { promptTokens: number; completionTokens: number; generatedChars: number; rounds: number; toolCount: number; contextTokens: number; contextWindow: number; servedModel: string; modelsUsed: Set<string>; speed?: SpeedLedger };
/** Who answers right now. An approved handoff reassigns every field. */
export type Speaker = { bot: BotProfile; endpoint: Endpoint; model: string; handoffs: number };
/** The stale-acknowledgement guard after an approved handoff; at most one repair per run. */
export type HandoffGuard = { approved?: BotHandoff; pendingReply: boolean; repair: boolean; repairs: number };
/** Recovery counts for telemetry; semantic recovery is guarded by finding/evidence fingerprints, not this count. */
export type RecoveryCounters = { semanticRepairs: number; outputRecoveries: number; streamRecoveries: number; lastOutputRecoveryRound?: number };
/** The output ceiling a reported context or handoff may change; lib/agent/runBudget.ts owns its mutations.
 * recoveringOutput lowers reasoning (also for a handoff recipient); resumedFromCutoff alone puts the recovery hint in
 * the run block, because within a run the recover_output record already carries it. */
export type OutputBudget = { outputCeiling: number; recoveringOutput: boolean; resumedFromCutoff?: boolean;
  /** The thinking limit that ended a request of this run, in tokens (lib/models/reasoning.ts enforcedThinkingLimit). */
  thoughtLimit?: number };
/** What the user has seen so far, so a retracted candidate can restore it. */
export type ProseState = { hadProse: boolean; visibleProse: string };
/** Why the next request is the run's closing turn: a limit (time, requests, rounds), a run that stopped making progress,
 * or a coding worker's batch handing back. */
export type ClosingCause = "stagnation" | "worker_handback" | "limit";
/** How the run ends: the reason, the status a closing turn adopts, and the final status.
 * repairNote: an evidence-backed semantic recovery instruction, retained until a request actually sees it. */
export type LoopVerdict = {
  actionReview?: ActionReview;
  deferredBatch?: number;
  finalReason: string; closingStatus: RunStatus; status: RunStatus; stagnating: boolean; closingCause?: ClosingCause; repairNote?: string;
  /** A named tool for a single recovery request. Never carries arguments or grants permission. */
  repairTool?: string;
};

/** The status a closing answer adopts unless its evidence decides more: a limit leaves the work unfinished for want of
 * budget; a stalled run and a worker's handback leave it for someone to review. */
const CLOSING_STATUS: Record<ClosingCause, RunStatus> = { limit: "budget_exhausted", stagnation: "needs_review", worker_handback: "needs_review" };
/** The next request is the run's closing turn, for `cause`: no tools, one answer, judged on recorded evidence. */
export function closeRun(verdict: LoopVerdict, cause: ClosingCause, reason: string): void {
  verdict.finalReason = reason; verdict.closingCause = cause; verdict.closingStatus = CLOSING_STATUS[cause];
  if (cause === "stagnation") verdict.stagnating = true;
}
/** A closing that a limit reached afterwards takes over: a stalled run's or a worker's handback. */
export const recordedClosing = (verdict: LoopVerdict) => verdict.closingCause === "stagnation" || verdict.closingCause === "worker_handback";
/** A limit closes the run unless the run already ends for another reason. */
export function closeForLimit(verdict: LoopVerdict, reason: string): void {
  if (!verdict.finalReason || recordedClosing(verdict)) closeRun(verdict, "limit", reason);
}
/** The run ends now, with `status` and the reason the user reads; an answer after this adopts the same status. */
export function endRun(verdict: LoopVerdict, status: RunStatus, reason: string): void {
  verdict.status = status; verdict.closingStatus = status; verdict.finalReason = reason;
}

/** The attempt has a round and time left after `round`. */
export const roundAndTimeLeft = (ctx: Pick<RunContext, "maxRounds" | "summaryTimeReached">, round: number) =>
  round + 1 < ctx.maxRounds && !ctx.summaryTimeReached();
/** Room for another working round after `round`: a round and time left, and a request for it besides the one the
 * closing answer keeps. `requestsLeft` is `usableRequests` (lib/team/taskCoordinator.ts). */
export const roomForAnotherRound = (ctx: Pick<RunContext, "maxRounds" | "summaryTimeReached">, round: number, requestsLeft: number) =>
  roundAndTimeLeft(ctx, round) && requestsLeft > 1;

export function runStats(ledger: RunLedger, started: number, endpointLabel: string): RunStats {
  const ms = Math.max(1, Date.now() - started);
  const estimated = ledger.completionTokens === 0 && ledger.generatedChars > 0;
  const tokens = estimated ? Math.ceil(ledger.generatedChars / 4) : ledger.completionTokens;
  return { ms, promptTokens: ledger.promptTokens, completionTokens: tokens, tokensPerSecond: Number((tokens / (ms / 1000)).toFixed(1)), estimated,
    model: ledger.modelsUsed.size > 1 ? [...ledger.modelsUsed].join(" → ") : ledger.servedModel, endpoint: endpointLabel,
    rounds: ledger.rounds, toolCalls: ledger.toolCount, contextTokens: ledger.contextTokens, contextLimit: ledger.contextWindow,
    ...(ledger.speed ? { speed: speedStats(ledger.speed) } : {}) };
}

/**
 * When the wait for Jev's review of a final answer ends: three seconds before the run's time limit, which is what the
 * review's record and the completion decision after it need. undefined for a run without a limit.
 *
 * The answer is written by then, and the run's clock stops only when the loop returns (lib/agent/execution.ts). A
 * review that was still waited for at the limit was stopped by it: the run ended budget_exhausted with its answer
 * written, its review row "stopped" and no learning. With TypeSafe that took a review asked in the run's last 30 s;
 * a decision model on this computer may be waited for 90 s and TypeSafe 30 s after it (lib/review/jevLocalLimit.ts),
 * while a run keeps at most 60 s for its end. A review that is not there by this time is "unavailable" and the run
 * completes.
 *
 * `above`: the time left to the runs that delegated this one (delegatorsRemainingMs in lib/agent/runs.ts). A
 * teammate's run is ended by the limit of the run above it, whose clock began earlier, so the least of them counts.
 *
 * What the three seconds cost: a review whose answer would have come in the run's last three seconds is not waited
 * for, and one that would be asked in its last three and a half is not asked (nobody is asked with under half a
 * second, lib/review/typesafe.ts), where 3.3.0 asked and TypeSafe usually answered in under a second. That is the
 * price of the run completing whatever the review does; what follows the review is a few writes, and the three
 * seconds are for a process that is busy at that moment.
 */
export function reviewDeadline(ctx: Pick<RunContext, "remainingMs">, above = Infinity): number | undefined {
  const remaining = Math.min(ctx.remainingMs?.() ?? Infinity, above);
  return Number.isFinite(remaining) ? Date.now() + Math.max(0, remaining - 3000) : undefined;
}

/** When a tool's wait for another chat's workspace gives up (lib/tools/toolOperations.ts): the run keeps its closing reserve. */
export function waitDeadline(ctx: Pick<RunContext, "remainingMs" | "summaryReserveMs">): number | undefined {
  const remaining = ctx.remainingMs?.();
  return remaining !== undefined && Number.isFinite(remaining) ? Date.now() + Math.max(0, remaining - ctx.summaryReserveMs) : undefined;
}
