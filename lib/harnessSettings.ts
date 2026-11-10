import { getSetting, setSetting } from "./db";
import { boundedNumber } from "./limits";
import type { HarnessSettings } from "./types";
import { RECOMMENDED_OUTPUT_TOKENS } from "./outputBudget";
import { remoteModelPolicy } from "./remoteModelPolicy";

export function harnessSettings(): HarnessSettings {
  let saved: Partial<HarnessSettings> = {};
  try { saved = JSON.parse(getSetting("harness.settings") || "{}"); } catch { /* Use configured defaults. */ }
  const runSeconds = saved.maxRunSeconds ?? process.env.AGENT_MAX_RUN_SECONDS;
  const remote = remoteModelPolicy();
  return {
    // The saved task row keeps its original budget. This preference only seeds new tasks;
    // retain the older explicit setting/environment until the user saves a new choice.
    maxTaskRequests: boundedNumber(saved.maxTaskRequests ?? (getSetting("task.roundLimit") || process.env.SPARK_TASK_MAX_ROUNDS), 160, 0, 1000),
    maxRounds: boundedNumber(saved.maxRounds ?? process.env.LLM_MAX_ROUNDS, 0, 0, 100),
    maxRunSeconds: runSeconds !== undefined && runSeconds !== null && runSeconds !== "" && Number(runSeconds) === 0 ? 0 : boundedNumber(runSeconds, 900, 10, 7200),
    contextTokens: boundedNumber(saved.contextTokens ?? process.env.LLM_CONTEXT_TOKENS, 32768, 4096, 1000000),
    maxOutputTokens: boundedNumber(saved.maxOutputTokens ?? process.env.LLM_MAX_TOKENS, RECOMMENDED_OUTPUT_TOKENS, 128, 65536),
    reducerEndpoint: remote ? remote.primary.endpoint : String(saved.reducerEndpoint ?? process.env.REDUCER_ENDPOINT ?? ""),
    reducerModel: remote ? remote.primary.model : String(saved.reducerModel ?? process.env.REDUCER_MODEL ?? ""),
    typeSafeEnabled: process.env.SPARK_PORTABLE_FIXER === "1" || remote ? false : saved.typeSafeEnabled ?? process.env.TYPESAFE_ENABLED === "true",
    // Pinned: the review thresholds and question wording were written against this version (models.md advises pinning once thresholds are tuned).
    typeSafeModel: String(saved.typeSafeModel ?? process.env.TYPESAFE_MODEL ?? "jev-1.13.0"),
    approvalMode: saved.approvalMode === "ask" ? "ask" : "auto",
    // On unless turned off: the agent's tools can only open what is in the workspace.
    saveAttachments: typeof saved.saveAttachments === "boolean" ? saved.saveAttachments : process.env.AGENT_SAVE_ATTACHMENTS !== "false",
    // Settings saved before these existed had one switch for all three, typeSafeEnabled: each follows it until changed.
    jevStartChecks: saved.jevStartChecks !== false,
    jevAssistance: saved.jevAssistance !== false,
    jevAnswerReview: saved.jevAnswerReview !== false,
  };
}

export type JevPart = "start" | "assist" | "review";

/**
 * Whether one of Jev's jobs runs. One switch labelled "Review completed answers" used to turn off routing,
 * clarification, skill suggestions, content checks and search re-ranking as well, so keeping the useful early checks
 * meant keeping the noisy final review (docs/reports/JEV-AUDIT-2026-10-11.md, audit 2026-10-21). typeSafeEnabled is Jev
 * itself, which needs its key; each part can be turned off under it.
 */
export function jevEnabled(part: JevPart, settings: HarnessSettings = harnessSettings()): boolean {
  if (!settings.typeSafeEnabled) return false;
  return part === "start" ? settings.jevStartChecks : part === "assist" ? settings.jevAssistance : settings.jevAnswerReview;
}

export function saveHarnessSettings(settings: HarnessSettings) { setSetting("harness.settings", JSON.stringify(settings)); }
