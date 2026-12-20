/**
 * The changes the app made to its own settings by itself (owner's tiers of 2026-12-10: the first tier is changed at
 * once, with a way back). A change is a record laid over the user's setting, never a rewrite of it: while the record
 * applies, a run uses its value, and taking it back leaves the setting as the user had it.
 *
 * - A record applies only while the user's own setting is still the one it was made over. A setting the user changes
 *   afterwards is the user's word: the record ends.
 * - One record a subject (kind, connection, model, and whether the model works on its own tasks or on delegated
 *   ones). While it exists the app makes no other change to that subject by itself, whatever the record's state:
 *   a change the user undid, or one the app took back, is not made again until the user removes the record.
 * - Records hold names, levels and counts, no text of any task.
 *
 * This module is the record's shape and its rules, without storage: lib/storage/harnessSettings.ts reads and writes the
 * list, lib/review/selfAdjust.ts decides a change and takes it back, lib/models/modelReasoning.ts applies it to a run.
 */
export type AdjustmentKind = "reasoning";
/** The work a record is about: a model's own tasks, or the tasks it does as a teammate. A model that thinks too long
 * as a teammate and usefully as an owner is changed for the first only. */
export type AdjustmentRole = "own" | "delegated";
/** Counted runs of the subject, those of them in which what the change is about happened, and those that ended badly. */
export type AdjustmentCounts = { runs: number; hits: number; bad: number };
/**
 * active: applies, and the runs since are watched. kept: applies; enough runs since showed no harm. undone: the user
 * took it back. returned: the app took it back. ended: the user changed the setting it was laid over.
 */
export type AdjustmentState = "active" | "kept" | "undone" | "returned" | "ended";
export type SelfAdjustment = {
  id: string; kind: AdjustmentKind; endpoint: string; model: string;
  /** Absent in a record made before roles were told apart: it covers both. */
  role?: AdjustmentRole;
  /** The user's own setting the change is laid over ("auto" where none is set), whose it is, and what runs use instead. */
  from: string; source: "model" | "connection"; to: string;
  /** When the value in `to` began to apply: a change that went one step further counts its runs from that step. */
  made: number;
  /** What was counted when the change was made, and in the runs since. */
  evidence: AdjustmentCounts; since?: AdjustmentCounts;
  state: AdjustmentState; ended?: number; reason?: string;
};

/** The most records kept. Past it the oldest ones that no longer apply go first. */
export const ADJUSTMENT_LIMIT = 50;
const STATES: readonly AdjustmentState[] = ["active", "kept", "undone", "returned", "ended"];
const name = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const counts = (value: unknown): value is AdjustmentCounts => typeof value === "object" && value !== null
  && ["runs", "hits", "bad"].every(key => Number.isInteger((value as Record<string, unknown>)[key]) && (value as Record<string, number>)[key] >= 0);
function valid(value: unknown): value is SelfAdjustment {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return name(item.id) && item.kind === "reasoning" && name(item.endpoint) && name(item.model) && name(item.from) && name(item.to)
    && (item.source === "model" || item.source === "connection") && Number.isFinite(item.made) && counts(item.evidence)
    && (item.since === undefined || counts(item.since)) && STATES.includes(item.state as AdjustmentState)
    && (item.role === undefined || item.role === "own" || item.role === "delegated");
}

/** Whether a record changes what a run uses. */
export const appliesNow = (item: Pick<SelfAdjustment, "state">): boolean => item.state === "active" || item.state === "kept";
/** The subject's record, whatever its state: the one for this role, or one without a role, which covers both. */
export const adjustmentFor = (list: readonly SelfAdjustment[], kind: AdjustmentKind, endpoint: string, model: string,
  role?: AdjustmentRole): SelfAdjustment | undefined =>
  list.find(item => item.kind === kind && item.endpoint === endpoint && item.model === model && (!item.role || !role || item.role === role));

/** Every record of a stored list, oldest first. A record that cannot be read is left out: it changes nothing. */
export function parseAdjustments(stored: string): SelfAdjustment[] {
  try {
    const list: unknown = JSON.parse(stored || "[]");
    return Array.isArray(list) ? list.filter(valid) : [];
  } catch { return []; }
}
/** The list as it is stored, within its limit. */
export function serializeAdjustments(list: readonly SelfAdjustment[]): string {
  const kept = [...list];
  while (kept.length > ADJUSTMENT_LIMIT) {
    const index = kept.findIndex(item => !appliesNow(item));
    kept.splice(index < 0 ? 0 : index, 1);
  }
  return JSON.stringify(kept);
}

const LEVEL_WORDS: Record<string, string> = { auto: "Auto", on: "On", off: "Off", low: "Low", medium: "Medium", high: "High", max: "Max" };
/** A Reasoning level as the model menu names it. */
export const levelWords = (level: string): string => LEVEL_WORDS[level] ?? level;
/** What a change is, in a line: for the notice and the list in Settings > Backup & restore. */
const ROLE_WORDS: Record<AdjustmentRole, string> = { own: " on its own tasks", delegated: " as a teammate" };
export const adjustmentTitle = (item: Pick<SelfAdjustment, "model" | "from" | "to" | "role">): string =>
  `Thinking of ${item.model}${item.role ? ROLE_WORDS[item.role] : ""}: ${levelWords(item.to)} instead of ${levelWords(item.from)}`;
/** Why it was made, from what was counted then. */
export const adjustmentEvidence = (item: Pick<SelfAdjustment, "evidence">): string =>
  `a response spent its whole limit on thinking in ${item.evidence.hits} of ${item.evidence.runs} runs`;
