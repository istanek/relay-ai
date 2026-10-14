import { getSetting, setSetting } from "./db";
import { boundedNumber } from "./limits";
import type { HarnessSettings } from "./types";
import { RECOMMENDED_OUTPUT_TOKENS } from "./outputBudget";

export function harnessSettings(): HarnessSettings {
  let saved: Partial<HarnessSettings> = {};
  try { saved = JSON.parse(getSetting("harness.settings") || "{}"); } catch { /* Use configured defaults. */ }
  return {
    // The saved task row keeps its original budget. This preference only seeds new tasks;
    // retain the older explicit setting/environment until the user saves a new choice.
    maxTaskRequests: boundedNumber(saved.maxTaskRequests ?? (getSetting("task.roundLimit") || process.env.SPARK_TASK_MAX_ROUNDS), 160, 1, 1000),
    maxRounds: boundedNumber(saved.maxRounds ?? process.env.LLM_MAX_ROUNDS, 0, 0, 100),
    maxRunSeconds: boundedNumber(saved.maxRunSeconds ?? process.env.AGENT_MAX_RUN_SECONDS, 900, 10, 7200),
    contextTokens: boundedNumber(saved.contextTokens ?? process.env.LLM_CONTEXT_TOKENS, 32768, 4096, 1000000),
    maxOutputTokens: boundedNumber(saved.maxOutputTokens ?? process.env.LLM_MAX_TOKENS, RECOMMENDED_OUTPUT_TOKENS, 128, 65536),
    reducerEndpoint: String(saved.reducerEndpoint ?? process.env.REDUCER_ENDPOINT ?? ""),
    reducerModel: String(saved.reducerModel ?? process.env.REDUCER_MODEL ?? ""),
    typeSafeEnabled: process.env.SPARK_PORTABLE_FIXER === "1" ? false : saved.typeSafeEnabled ?? process.env.TYPESAFE_ENABLED === "true",
    // Pinned: the review thresholds and question wording were written against this version (models.md advises pinning once thresholds are tuned).
    typeSafeModel: String(saved.typeSafeModel ?? process.env.TYPESAFE_MODEL ?? "jev-1.13.0"),
    approvalMode: saved.approvalMode === "ask" ? "ask" : "auto",
    // On unless turned off: the agent's tools can only open what is in the workspace.
    saveAttachments: typeof saved.saveAttachments === "boolean" ? saved.saveAttachments : process.env.AGENT_SAVE_ATTACHMENTS !== "false",
  };
}

export function saveHarnessSettings(settings: HarnessSettings) { setSetting("harness.settings", JSON.stringify(settings)); }
