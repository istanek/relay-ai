import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { experienceRows, type ExperienceRow } from "./jevOutcomeEvaluation";
import { OBSERVE_FROM, OBSERVE_SHARE } from "./experienceBook";
import { harnessSettings, saveSelfAdjustments, selfAdjustments, versionSince } from "../storage/harnessSettings";
import { adjustmentFor, adjustmentTitle, appliesNow, levelWords, type AdjustmentCounts, type AdjustmentRole, type SelfAdjustment }
  from "../storage/selfAdjustments";
import { choiceName, laidOver, modelReasoningSnapshot, ownReasoning, type RunReasoning } from "../models/modelReasoning";
import { readConfig, resolveEndpoint } from "../models/provider";
import { effectiveChoice, reasoningFamily } from "../models/reasoning";
import { needsAttention } from "../platform/attention";
import { log } from "../platform/log";

/**
 * The first change the app makes by itself from the experience book (owner's tiers of 2026-12-10, the first tier:
 * at once, with a way back): the depth a model thinks at.
 *
 * What it reads: of a model's newest runs whose guards were counted, those in which a response spent its whole limit
 * on thinking (the guard output-recovery, case reasoning). A model's own tasks and the tasks it does as a teammate are
 * counted apart, and a change is made for the one the counts are about: thinking that is wasted on a teammate's small
 * task may be what an owner's planning needs. The run recovers by asking again without thinking, but the
 * response it lost is paid in full, and the next run starts at the same depth and loses one again.
 *
 * What it does: new runs of that model think one step lower, Medium where the user's choice thinks without a cap
 * (Auto, On, High, Max) and Low after Medium. Never Off: whether a model thinks at all stays the user's choice. The
 * change is a record laid over the user's setting (lib/storage/selfAdjustments.ts), announced through the attention
 * channel and listed with Undo in Settings > Backup & restore.
 *
 * How it goes back: by the user (Undo), by the user choosing another level (the record ends), and by itself when the
 * runs since the change end worse than those before it, or when the change did not help at its lowest step.
 *
 * Every number here is a choice, not a test of significance. Lowering a cap bounds time, not difficulty
 * (lib/models/reasoning.ts enforcedThinkingLimit), which is why the runs after a change are watched.
 */
export const THINKING_SPENT = "output-recovery:reasoning";
/** A model's newest counted runs that are looked at, and how many of them the guard must have acted in. */
export const ADJUST_WINDOW = 10, ADJUST_HITS = 3;
/** A change is judged from this many runs since (the book's own number), and is kept for good after this many. */
export const ADJUST_FROM = OBSERVE_FROM, ADJUST_SETTLED = 20;
/** Taken back when at least this many runs since ended badly and their share rose by at least this much. */
export const WORSE_FROM = 2, WORSE_BY = 0.25;
const WINDOW_DAYS = 30, WINDOW_TASKS = 500;

/** A model as a change sees it: the user's own choice, the level it comes to, and whether the app knows what a lower
 * level sends this kind of server. null: the connection is gone. */
export type Subject = { own: RunReasoning; effective: string; adjustable: boolean };
export type Decision =
  | { act: "make"; endpoint: string; model: string; role: AdjustmentRole; from: string; source: "model" | "connection"; to: string; evidence: AdjustmentCounts }
  | { act: "step"; id: string; to: string; evidence: AdjustmentCounts }
  | { act: "return"; id: string; since: AdjustmentCounts; reason: string }
  | { act: "end"; id: string; reason: string }
  | { act: "keep"; id: string; since: AdjustmentCounts }
  | { act: "count"; id: string; since: AdjustmentCounts };

/** One step lower than a level, where the app goes by itself. */
export const lowerStep = (level: string): "medium" | "low" | null =>
  ["auto", "on", "high", "max"].includes(level) ? "medium" : level === "medium" ? "low" : null;
const spent = (row: ExperienceRow) => (row.difficulties?.guards?.[THINKING_SPENT] ?? 0) > 0;
/** The task's own run is the model's own work; every run below it is delegated work. */
const roleOf = (row: ExperienceRow): AdjustmentRole => row.role === "owner" ? "own" : "delegated";
/** A run that ended badly: failed, out of budget or needing attention, with a concern of Jev, or with saved checks
 * that failed. A run the user stopped or the app's end interrupted is not one, and neither is a run without checks. */
const bad = (row: ExperienceRow) => ["failed", "needs_review", "budget_exhausted"].includes(row.status) || row.semantic === "concern"
  || row.verification === "failed_checks";
const count = (rows: readonly ExperienceRow[]): AdjustmentCounts => ({ runs: rows.length, hits: rows.filter(spent).length, bad: rows.filter(bad).length });
const share = (counts: AdjustmentCounts, of: "hits" | "bad") => counts.runs ? counts[of] / counts.runs : 0;
/** A record without counts has had no run since. */
const sameCounts = (a: AdjustmentCounts = { runs: 0, hits: 0, bad: 0 }, b: AdjustmentCounts) => a.runs === b.runs && a.hits === b.hits && a.bad === b.bad;

/**
 * What to do now, from the rows of the experience book and the records there are. Pure: `subject` says what the user
 * has set for a model. paused: work without the user is paused, so nothing new is changed; a change is still taken back.
 */
export function decideAdjustments(rows: readonly ExperienceRow[], records: readonly SelfAdjustment[],
  subject: (endpoint: string, model: string) => Subject | null, options: { paused?: boolean } = {}): Decision[] {
  const decisions: Decision[] = [], byModel = new Map<string, ExperienceRow[]>();
  for (const row of rows) {
    if (!row.difficulties?.guards) continue;
    const key = `${row.endpoint}\0${row.model}\0${roleOf(row)}`;
    byModel.set(key, [...byModel.get(key) ?? [], row]);
  }
  // A record without a role is from before roles were told apart and is judged on all of the model's runs.
  const runsOf = (item: SelfAdjustment) => (item.role ? [item.role] : ["own", "delegated"] as const)
    .flatMap(role => byModel.get(`${item.endpoint}\0${item.model}\0${role}`) ?? []);
  for (const item of records) {
    if (item.kind !== "reasoning" || !appliesNow(item)) continue;
    const facts = subject(item.endpoint, item.model);
    if (!facts) continue;
    if (!laidOver(item, facts.own)) { decisions.push({ act: "end", id: item.id, reason: "You chose another level." }); continue; }
    if (item.state !== "active") continue;
    const since = count(runsOf(item).filter(row => row.started >= item.made));
    const before = `${item.evidence.bad} of ${item.evidence.runs} before`;
    if (since.bad >= WORSE_FROM && share(since, "bad") - share(item.evidence, "bad") >= WORSE_BY) {
      decisions.push({ act: "return", id: item.id, since, reason: `Runs since ended worse: ${since.bad} of ${since.runs}, against ${before}.` });
    } else if (since.runs >= ADJUST_FROM && since.hits >= ADJUST_HITS && share(since, "hits") >= OBSERVE_SHARE) {
      const next = lowerStep(item.to);
      if (!next) decisions.push({ act: "return", id: item.id, since,
        reason: `It did not help: a response still spent its whole limit on thinking in ${since.hits} of ${since.runs} runs.` });
      else if (!options.paused) decisions.push({ act: "step", id: item.id, to: next, evidence: since });
    } else if (since.runs >= ADJUST_SETTLED) decisions.push({ act: "keep", id: item.id, since });
    else if (!sameCounts(item.since, since)) decisions.push({ act: "count", id: item.id, since });
  }
  if (options.paused) return decisions;
  for (const [key, group] of byModel) {
    const [endpoint, model, role] = key.split("\0") as [string, string, AdjustmentRole];
    if (adjustmentFor(records, "reasoning", endpoint, model, role)) continue;
    const newest = [...group].sort((a, b) => b.started - a.started).slice(0, ADJUST_WINDOW), evidence = count(newest);
    if (evidence.runs < ADJUST_FROM || evidence.hits < ADJUST_HITS || share(evidence, "hits") < OBSERVE_SHARE) continue;
    const facts = subject(endpoint, model), to = facts?.adjustable ? lowerStep(facts.effective) : null;
    if (!facts || !to) continue;
    const source = facts.own.reasoningSource === "model" ? "model" : "connection";
    decisions.push({ act: "make", endpoint, model, role, from: choiceName(facts.own), source, to, evidence });
  }
  return decisions;
}

/** What the user has set for a model now. A lower level is only laid over a server whose reasoning parameter the app
 * knows: not a hosted API it sends none to by default, and not Anthropic, where thinking is always off. */
function subjectNow(): (endpoint: string, model: string) => Subject | null {
  const choices = modelReasoningSnapshot(), legacyEnable = readConfig().enableThinking;
  return (id, model) => {
    try {
      const endpoint = resolveEndpoint(id);
      if (endpoint.id !== id) return null;
      const own = ownReasoning(endpoint, model, choices), family = reasoningFamily(endpoint, model);
      return { own, effective: effectiveChoice({ choice: own.reasoningChoice, legacyEnable }), adjustable: family !== "hosted" && family !== "anthropic" };
    } catch { return null; }
  };
}

const told = (item: SelfAdjustment, reason: string) => needsAttention({ kind: "self_adjusted", title: adjustmentTitle(item), reason });
const UNDO = "Undo in Settings > Backup & restore.";

/** Carries the decisions out: the list is saved once, each change is logged, and one that changes what runs use is announced. */
function carryOut(decisions: readonly Decision[], now: number) {
  if (!decisions.length) return;
  const list = selfAdjustments();
  const patch = (id: string, change: Partial<SelfAdjustment>) => {
    const index = list.findIndex(item => item.id === id);
    if (index >= 0) list[index] = { ...list[index], ...change };
    return list[index];
  };
  for (const decision of decisions) {
    if (decision.act === "make") {
      const { act: _, ...subject } = decision, item: SelfAdjustment = { ...subject, kind: "reasoning", id: randomUUID(), made: now, state: "active" };
      list.push(item);
      log("info", "self.adjusted", { kind: item.kind, endpoint: item.endpoint, model: item.model, from: item.from, to: item.to, ...item.evidence });
      told(item, `A response spent its whole limit on thinking in ${item.evidence.hits} of its last ${item.evidence.runs} runs. ${UNDO}`);
    } else if (decision.act === "step") {
      const item = patch(decision.id, { to: decision.to, made: now, evidence: decision.evidence, since: undefined });
      if (!item) continue;
      log("info", "self.adjusted", { kind: item.kind, endpoint: item.endpoint, model: item.model, from: item.from, to: item.to, ...item.evidence, step: true });
      told(item, `One step lower: thinking still spent a whole response in ${item.evidence.hits} of ${item.evidence.runs} runs. ${UNDO}`);
    } else if (decision.act === "return") {
      const item = patch(decision.id, { state: "returned", ended: now, since: decision.since, reason: decision.reason });
      if (!item) continue;
      log("info", "self.returned", { kind: item.kind, endpoint: item.endpoint, model: item.model, from: item.from, to: item.to, ...decision.since });
      needsAttention({ kind: "self_adjusted", title: `Thinking of ${item.model} is back at ${levelWords(item.from)}`,
        reason: `Relay took its change back. ${decision.reason}` });
    } else if (decision.act === "end") {
      const item = patch(decision.id, { state: "ended", ended: now, reason: decision.reason });
      if (item) log("info", "self.ended", { kind: item.kind, endpoint: item.endpoint, model: item.model });
    } else if (decision.act === "keep") {
      const item = patch(decision.id, { state: "kept", since: decision.since });
      if (item) log("info", "self.kept", { kind: item.kind, endpoint: item.endpoint, model: item.model, ...decision.since });
    } else patch(decision.id, { since: decision.since });
  }
  saveSelfAdjustments(list);
}

/**
 * Reads the experience book of the last 30 days and does what it calls for. Nothing while the user has the switch off
 * (adjustFromExperience): then no record applies either (lib/models/modelReasoning.ts). A profile the book cannot be
 * read from changes nothing. Of those 30 days only the runs since the app became the version it is now are read
 * (versionSince): what an earlier version met may be what the update fixed.
 */
export function reviewSelfAdjustments(handle: DatabaseSync, now = Date.now(), options: { paused?: boolean } = {}): Decision[] {
  if (!harnessSettings().adjustFromExperience) return [];
  const read = experienceRows(handle, { since: Math.max(now - WINDOW_DAYS * 86_400_000, versionSince(now)), limit: WINDOW_TASKS });
  if (!read.available) return [];
  const decisions = decideAdjustments(read.rows, selfAdjustments(), subjectNow(), options);
  carryOut(decisions, now);
  return decisions;
}

/** How often the scheduler's tick reads the book for this, and how long after the app's start the first time. */
export const REVIEW_EVERY_MS = 10 * 60_000, REVIEW_FIRST_MS = 60_000;
const shared = globalThis as typeof globalThis & { sparkSelfAdjustNext?: number };
/** The tick's call: the book is read at most every ten minutes, and a reading that fails changes nothing. */
export function reviewSelfAdjustmentsIfDue(handle: DatabaseSync, now = Date.now(), options: { paused?: boolean } = {}) {
  shared.sparkSelfAdjustNext ??= now + REVIEW_FIRST_MS;
  if (now < shared.sparkSelfAdjustNext) return;
  shared.sparkSelfAdjustNext = now + REVIEW_EVERY_MS;
  try { reviewSelfAdjustments(handle, now, options); }
  catch (error) { log("warn", "self.review_failed", { error: error instanceof Error ? error.message : String(error) }); }
}

/** The user takes a change back: the setting it was laid over applies again, and the app does not make the change again. */
export function undoSelfAdjustment(id: string, now = Date.now()): boolean {
  const list = selfAdjustments(), index = list.findIndex(item => item.id === id);
  if (index < 0 || !appliesNow(list[index])) return false;
  list[index] = { ...list[index], state: "undone", ended: now, reason: "You took it back." };
  saveSelfAdjustments(list);
  log("info", "self.undone", { kind: list[index].kind, endpoint: list[index].endpoint, model: list[index].model });
  return true;
}
/** Removes a record that no longer applies, which lets the app decide about its subject afresh. */
export function forgetSelfAdjustment(id: string): boolean {
  const list = selfAdjustments(), item = list.find(entry => entry.id === id);
  if (!item || appliesNow(item)) return false;
  saveSelfAdjustments(list.filter(entry => entry.id !== id));
  return true;
}
