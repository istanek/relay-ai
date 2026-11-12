import type { Emit, RunStats, RunStatus } from "../types";
import type { BotHandoff, BotProfile } from "../team/botTypes";
import type { Endpoint, LlmConfig } from "../models/provider";
import type { RunProgress } from "./runProgress";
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
  modelReasoning?: readonly ModelReasoning[]; sourcePageBytes?: number };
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
 * the run block, because within a run the recover_output tool result already carries it. */
export type OutputBudget = { outputCeiling: number; recoveringOutput: boolean; resumedFromCutoff?: boolean };
/** What the user has seen so far, so a retracted candidate can restore it. */
export type ProseState = { hadProse: boolean; visibleProse: string };
/** How the run ends: the reason, the status a closing turn adopts, and the final status. */
/** repairNote: an evidence-backed semantic recovery instruction, retained until a request actually sees it. */
export type LoopVerdict = { finalReason: string; closingStatus: RunStatus; status: RunStatus; stagnating: boolean; closingCause?: "stagnation" | "worker_handback" | "limit"; repairNote?: string };

export function runStats(ledger: RunLedger, started: number, endpointLabel: string): RunStats {
  const ms = Math.max(1, Date.now() - started);
  const estimated = ledger.completionTokens === 0 && ledger.generatedChars > 0;
  const tokens = estimated ? Math.ceil(ledger.generatedChars / 4) : ledger.completionTokens;
  return { ms, promptTokens: ledger.promptTokens, completionTokens: tokens, tokensPerSecond: Number((tokens / (ms / 1000)).toFixed(1)), estimated,
    model: ledger.modelsUsed.size > 1 ? [...ledger.modelsUsed].join(" → ") : ledger.servedModel, endpoint: endpointLabel,
    rounds: ledger.rounds, toolCalls: ledger.toolCount, contextTokens: ledger.contextTokens, contextLimit: ledger.contextWindow,
    ...(ledger.speed ? { speed: speedStats(ledger.speed) } : {}) };
}

/** When a tool's wait for another chat's workspace gives up (lib/tools/toolOperations.ts): the run keeps its closing reserve. */
export function waitDeadline(ctx: Pick<RunContext, "remainingMs" | "summaryReserveMs">): number | undefined {
  const remaining = ctx.remainingMs?.();
  return remaining !== undefined && Number.isFinite(remaining) ? Date.now() + Math.max(0, remaining - ctx.summaryReserveMs) : undefined;
}
