import { AsyncLocalStorage } from "node:async_hooks";
import type { BotProfile } from "../team/botTypes";
import { isPortableFixer } from "../integrations/portableFixer";
import { clearTeamOutcomeArchive, getConversation, getSetting, setSetting } from "./db";
import { hybridSettings } from "../team/hybridAgents";
import { boundedNumber } from "../platform/limits";
import type { HarnessSettings } from "../types";
import { RECOMMENDED_OUTPUT_TOKENS, RECOMMENDED_RUN_SECONDS } from "../agent/outputBudget";
import { parseAdjustments, serializeAdjustments, type SelfAdjustment } from "./selfAdjustments";
import { forgetSentRequests } from "../models/sentRequest";

/** The default of unattendedRequestsPerHour. */
export const UNATTENDED_REQUESTS_PER_HOUR = 300;

export function harnessSettings(): HarnessSettings {
  let saved: Partial<HarnessSettings> = {};
  try { saved = JSON.parse(getSetting("harness.settings") || "{}"); } catch { /* Use configured defaults. */ }
  const runSeconds = saved.maxRunSeconds ?? process.env.AGENT_MAX_RUN_SECONDS;
  return {
    // The saved task row keeps its original budget. This preference only seeds new tasks;
    // retain the older explicit setting/environment until the user saves a new choice.
    maxTaskRequests: boundedNumber(saved.maxTaskRequests ?? (getSetting("task.roundLimit") || process.env.SPARK_TASK_MAX_ROUNDS), 160, 0, 1000),
    maxRounds: boundedNumber(saved.maxRounds ?? process.env.LLM_MAX_ROUNDS, 0, 0, 100),
    maxRunSeconds: runSeconds !== undefined && runSeconds !== null && runSeconds !== "" && Number(runSeconds) === 0 ? 0 : boundedNumber(runSeconds, RECOMMENDED_RUN_SECONDS, 10, 7200),
    contextTokens: boundedNumber(saved.contextTokens ?? process.env.LLM_CONTEXT_TOKENS, 32768, 4096, 1000000),
    maxOutputTokens: boundedNumber(saved.maxOutputTokens ?? process.env.LLM_MAX_TOKENS, RECOMMENDED_OUTPUT_TOKENS, 128, 65536),
    hybridAgents: hybridSettings(saved.hybridAgents),
    reducerEndpoint: String(saved.reducerEndpoint ?? process.env.REDUCER_ENDPOINT ?? ""),
    reducerModel: String(saved.reducerModel ?? process.env.REDUCER_MODEL ?? ""),
    typeSafeEnabled: process.env.SPARK_PORTABLE_FIXER === "1" ? false : saved.typeSafeEnabled ?? process.env.TYPESAFE_ENABLED === "true",
    // Pinned: the review thresholds and question wording were written against this version (models.md advises pinning once thresholds are tuned).
    typeSafeModel: String(saved.typeSafeModel ?? process.env.TYPESAFE_MODEL ?? "jev-1.13.0"),
    approvalMode: saved.approvalMode === "ask" ? "ask" : "auto",
    // On unless turned off: the agent's tools can only open what is in the workspace.
    saveAttachments: typeof saved.saveAttachments === "boolean" ? saved.saveAttachments : process.env.AGENT_SAVE_ATTACHMENTS !== "false",
    // On unless turned off: how a deleted chat's runs went, as counts without any text of the chat (lib/storage/db.ts).
    keepTeamOutcomes: saved.keepTeamOutcomes !== false,
    // Work without the user (lib/team/autonomy.ts): running unless the user paused it, and at most this many model
    // requests in an hour. 300 is about eight times the busiest hour seen when it was chosen (2026-12-10), not a
    // measured need: a brake on a loop, far above ordinary work.
    autonomyPaused: saved.autonomyPaused === true,
    unattendedRequestsPerHour: boundedNumber(saved.unattendedRequestsPerHour, UNATTENDED_REQUESTS_PER_HOUR, 0, 10000),
    // Off unless turned on (owner's word of 2026-12-13): work that goes on by itself after it stopped is the user's to allow.
    continueUnattendedRuns: saved.continueUnattendedRuns === true,
    // On unless turned off: a chat's work that the app's own end cut off goes on (lib/agent/restartContinuations.ts).
    continueAfterRestart: saved.continueAfterRestart !== false,
    // On unless turned off (owner's tiers of 2026-12-10: the first tier changes at once, with a way back).
    adjustFromExperience: saved.adjustFromExperience !== false,
    // Off unless turned on: with it the app sends a request to the user's model by itself (lib/memory/memoryMerge.ts).
    mergeSimilarNotes: saved.mergeSimilarNotes === true,
    // Settings saved before these existed had one switch for all three, typeSafeEnabled: each follows it until changed.
    jevStartChecks: saved.jevStartChecks !== false,
    jevAssistance: saved.jevAssistance !== false,
    jevAnswerReview: saved.jevAnswerReview !== false,
    // TypeSafe unless the user chose a decision model on this computer (lib/review/jevService.ts).
    jevService: saved.jevService === "local" ? "local" : "typesafe",
    jevLocalUrl: typeof saved.jevLocalUrl === "string" ? saved.jevLocalUrl : "",
  };
}

export type JevPart = "start" | "assist" | "review";

/** Separate contexts for parallel runs and nested workers. Only an approved handoff changes a run's speaker. */
const host = globalThis as typeof globalThis & { relayJevAgent?: AsyncLocalStorage<{ id: string }> };
const jevAgent = host.relayJevAgent ??= new AsyncLocalStorage<{ id: string }>();
export function withJevAgent<T>(id: string, work: () => T) { return jevAgent.run({ id }, work); }
export function setJevAgent(id: string) {
  const active = jevAgent.getStore();
  if (active) active.id = id;
}
type JevContext = { botId?: string; conversationId?: string };
// Bundled and portable bots inherit the defaults. Read saved overrides without loading the
// model provider (which itself reads harnessSettings) or running roster migrations.
function savedChecks(): Pick<BotProfile, "id" | "jevChecks">[] | undefined {
  const saved = !isPortableFixer() && getSetting("bot_profiles");
  return saved ? JSON.parse(saved) : undefined;
}
export function agentChecks(context?: JevContext) {
  const id = context?.botId ?? jevAgent.getStore()?.id ?? (context?.conversationId ? getConversation(context.conversationId)?.bot_id : undefined);
  return id ? savedChecks()?.find(bot => bot.id === id)?.jevChecks : undefined;
}
export function jevAgentEnabled(settings: HarnessSettings, context?: JevContext) {
  const row = agentChecks(context);
  return settings.typeSafeEnabled && (!row || row.start || row.assist || row.review);
}
/** The shared local server may be needed by another agent even if the current one uses no checks. */
export function anyJevChecks(settings: HarnessSettings) {
  const defaults = settings.jevStartChecks || settings.jevAssistance || settings.jevAnswerReview;
  return settings.typeSafeEnabled && (savedChecks()?.some(({ jevChecks: row }) => row ? row.start || row.assist || row.review : defaults) ?? defaults);
}

/**
 * Whether one of Jev's jobs runs. One switch labelled "Review completed answers" used to turn off routing,
 * clarification, skill suggestions, content checks and search re-ranking as well, so keeping the useful early checks
 * meant keeping the noisy final review (docs/reports/JEV-AUDIT-2026-10-11.md, audit 2026-10-21). typeSafeEnabled is Jev
 * itself, which needs its key; each part can be turned off under it.
 */
export function jevEnabled(part: JevPart, settings: HarnessSettings = harnessSettings(), context?: JevContext): boolean {
  if (!settings.typeSafeEnabled) return false;
  const row = agentChecks(context);
  if (row) return row[part];
  return part === "start" ? settings.jevStartChecks : part === "assist" ? settings.jevAssistance : settings.jevAnswerReview;
}

/** The record of the changes the app made by itself (lib/storage/selfAdjustments.ts), oldest first: kept beside the
 * settings the changes are laid over, and in every backup with them. */
export const selfAdjustments = (): SelfAdjustment[] => parseAdjustments(getSetting("self.adjustments") || "");
export const saveSelfAdjustments = (list: readonly SelfAdjustment[]) => setSetting("self.adjustments", serializeAdjustments(list));

/**
 * Since when the app has been the version it is now (process.env.SPARK_APP_VERSION, set when it was built; "" where it
 * runs from source). What runs met under an earlier version may be what the update fixed: in the owner's own profile
 * eight unfinished runs of one evening, of a fault fixed the next day, still stood against a bot a week later
 * (2026-12-15). A rule that acts on the experience book therefore reads the runs from here on.
 * 0: this profile has seen no change of version, so nothing is left out. The first reading after an update notes `now`.
 */
export function versionSince(now = Date.now()): number {
  const version = process.env.SPARK_APP_VERSION || "";
  let seen: { version?: unknown; since?: unknown } | null = null;
  try { seen = JSON.parse(getSetting("app.version_seen") || "null"); } catch { /* A note that cannot be read is no note. */ }
  const since = seen && typeof seen.version === "string" && typeof seen.since === "number" && Number.isFinite(seen.since) && seen.since >= 0
    ? seen.since : null;
  if (since !== null && seen!.version === version) return since;
  const from = since === null ? 0 : now;
  setSetting("app.version_seen", JSON.stringify({ version, since: from }));
  return from;
}

/**
 * When "Let Relay adjust itself from experience" was last saved off; 0 when it never was. A request sent up to then is
 * one the user said not to keep: the recorded moments of such requests go at the next daily pass, also when the switch
 * is on again by then (lib/review/recordedMoments.ts). Stored, so that the app closing before that pass loses nothing.
 */
export const adjustFromExperienceOffAt = (): number => Number(getSetting("adjust.off_at")) || 0;

/**
 * Turning the outcome counts off also deletes the ones kept so far: the switch is how they are cleared.
 * Saving "Let Relay adjust itself from experience" off is the user's word that no request of theirs is kept as a
 * recorded moment: what is held in memory for one is let go at once (lib/models/sentRequest.ts), and the time is noted
 * for the moments already on disk (adjustFromExperienceOffAt). now: the time of the save.
 */
export function saveHarnessSettings(settings: HarnessSettings, now = Date.now()) {
  setSetting("harness.settings", JSON.stringify(settings));
  if (settings.keepTeamOutcomes === false) clearTeamOutcomeArchive();
  if (settings.adjustFromExperience === false) { forgetSentRequests(); setSetting("adjust.off_at", String(now)); }
}
