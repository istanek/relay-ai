import { mkdirSync, readdirSync, readSync, openSync, closeSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { agentHome } from "../memory/agentMemory";
import { adjustFromExperienceOffAt, harnessSettings } from "../storage/harnessSettings";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { maskKnownSecrets } from "../security/secretValues";
import { describeError, log } from "../platform/log";
import { takePendingMoments, type MomentOrigin, type PendingMoment } from "../models/sentRequest";

/**
 * Recorded moments: the request a run sent when a guard of the run loop acted on the response to it. The first step
 * of trying a change of the harness before it is made (the owner's word of 2026-12-18 to B1 of
 * reports/harness2-plan-b.md): the experience book counts that a guard acted, and a moment is the case itself, which
 * scripts/request-replay.mjs can send again, as it was and with a change.
 *
 * - **What is kept.** The request as it went over the wire (messages, tools, model, limits), with the secrets the app
 *   knows masked, and which run, chat, bot, connection, model and guard it is of. Never the headers, so never a key,
 *   and never the response. One file each, in the format of scripts/request-recorder.mjs (recorded-request-v1), in
 *   the folder "moments" of the agent's home, written for this user only.
 * - **Which guards.** Two, each of which acts on one response to one request, so the moment is not in doubt. The
 *   output recovery (lib/agent/runLoopTurn.ts recordOutputRecovery): a response that spent its limit on thinking, an
 *   answer or a tool call cut off at the limit, a thought ended at the thinking limit. And the held answer
 *   (lib/agent/runLoopCompletion.ts handleBlocked, the guard completion-blocked): an answer given while the task was
 *   not finished. The second is the one that acts in the owner's own runs; the first had not acted there once in
 *   thirty days when this was written.
 * - **When.** The run loop only marks the request (lib/models/sentRequest.ts). The app's tick writes the file within
 *   seconds; a moment marked just before the app closes is lost, which costs nothing.
 * - **Bounds.** The newest MOMENTS_KEPT, none older than MOMENT_DAYS days, and none whose run is gone: a moment goes
 *   with its chat when the chat is deleted, and with its run when an exchange is taken back.
 * - **When nothing is kept.** For a chat with Google sources, for a request over the size sentRequest.ts holds, and
 *   of a request sent while the user has "Let Relay adjust itself from experience" off. The choice is the one in
 *   force when the request is sent: the provider does not hand over a request that goes out while the switch is off,
 *   so no later tick can write it, whatever the switch says by then.
 * - **Turning the switch off.** What is held in memory goes at once (lib/storage/harnessSettings.ts
 *   saveHarnessSettings), and the time is stored. The moments kept so far go at the next daily pass at the latest,
 *   which is also the first tick after a start: all of them while the switch is off, and those of a request sent up
 *   to that time when it is on again, so that the removal does not depend on a pass falling into the time the switch
 *   was off.
 *
 * Nothing here sends a request to a model. This module is called by the scheduler's tick and by the route that deletes
 * a chat, and by nothing the run loop imports.
 */
export const MOMENT_SCHEMA = "recorded-request-v1";
export const MOMENTS_KEPT = 40, MOMENT_DAYS = 30;
const DAY_MS = 86_400_000;
/** A moment's file: when it was sent, its chat and its run, so that neither has to be read from a large file. */
const FILE = /^(\d{13})_([A-Za-z0-9-]{1,64})_([A-Za-z0-9-]{1,64})\.json$/;
export type MomentFile = { file: string; at: number; conversationId: string; runId: string };
const ORIGIN_FIELDS = ["runId", "conversationId", "botId", "endpoint", "model", "guard", "variant"] as const;

/** The folder of the moments, or null where the app has no home on disk (a database in memory). */
export const momentsDir = (home: string | null = agentHome()): string | null => home ? join(home, "moments") : null;

/** The moments in a folder, newest first. Files of another name are not moments and are left alone. */
export function listMoments(dir: string): MomentFile[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.flatMap(name => {
    const match = FILE.exec(name);
    return match ? [{ file: join(dir, name), at: Number(match[1]), conversationId: match[2], runId: match[3] }] : [];
  }).sort((a, b) => b.at - a.at || a.file.localeCompare(b.file));
}

/**
 * Writes one moment and returns its file, or null when its ids cannot name a file. body is the request's own JSON
 * text and is put into the file as it is, after what the moment is of, so that origin can be read from the start.
 */
export function keepMoment(dir: string, moment: PendingMoment): string | null {
  const { origin } = moment, name = `${String(Math.trunc(moment.at)).padStart(13, "0")}_${origin.conversationId}_${origin.runId}.json`;
  if (!FILE.test(name)) return null;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name), temp = `${file}.${randomUUID()}.tmp`;
  const head = JSON.stringify({ schema: MOMENT_SCHEMA, at: new Date(moment.at).toISOString(), path: moment.path, moment: origin });
  try {
    writeFileSync(temp, `${head.slice(0, -1)},"body":${moment.body}}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally { try { unlinkSync(temp); } catch { /* Renamed. */ } }
  return file;
}

/** What a moment is of, read from the start of its file; null for a file that does not say. */
export function momentOrigin(file: string): MomentOrigin | null {
  let handle: number | undefined;
  try {
    handle = openSync(file, "r");
    const buffer = Buffer.alloc(4096), read = readSync(handle, buffer, 0, buffer.length, 0);
    const found = /"moment":(\{[^{}]*\})/.exec(buffer.toString("utf8", 0, read));
    const origin = found ? JSON.parse(found[1]) as Partial<MomentOrigin> : null;
    return origin && ORIGIN_FIELDS.every(key => typeof origin[key] === "string") ? origin as MomentOrigin : null;
  } catch { return null; }
  finally { if (handle !== undefined) closeSync(handle); }
}

const remove = (file: string): boolean => { try { unlinkSync(file); return true; } catch { return false; } };

/**
 * Removes the moments that are over the bounds: older than MOMENT_DAYS, beyond the newest MOMENTS_KEPT, and those
 * whose run `runExists` says is gone. forgotten: a moment of a request sent up to then goes too, which is how turning
 * the switch off is kept to (keepRecordedMoments). Returns how many went. Pure but for the folder.
 */
export function pruneMoments(dir: string, now: number, runExists: (runId: string) => boolean = () => true, forgotten = 0): number {
  let kept = 0, removed = 0;
  for (const moment of listMoments(dir)) {
    if (moment.at > forgotten && moment.at >= now - MOMENT_DAYS * DAY_MS && kept < MOMENTS_KEPT && runExists(moment.runId)) kept++;
    else if (remove(moment.file)) removed++;
  }
  return removed;
}

/** Removes the moments of these chats, for a chat that is being deleted. Returns how many went. */
export function forgetMoments(dir: string, conversationIds: readonly string[]): number {
  const gone = new Set(conversationIds);
  return listMoments(dir).filter(moment => gone.has(moment.conversationId) && remove(moment.file)).length;
}

/** The route that deletes a chat: its moments go with it. Never a reason for the deletion to fail. */
export function forgetConversationMoments(conversationIds: readonly string[]): number {
  try { const dir = momentsDir(); return dir && conversationIds.length ? forgetMoments(dir, conversationIds) : 0; }
  catch (error) { log("warn", "moment.forget_failed", describeError(error)); return 0; }
}

const shared = globalThis as typeof globalThis & { sparkMomentPassNext?: number };

/**
 * The tick's part: writes the moments the run loop marked since the last tick and, once a day and at the first tick,
 * goes over the bounds. runExists is the caller's, which already reads the runs. Returns the files written.
 * Never throws: a moment that cannot be kept is not kept.
 */
export function keepRecordedMoments(now: number, runExists: (runId: string) => boolean): string[] {
  const marked = takePendingMoments(), daily = now >= (shared.sparkMomentPassNext ?? 0);
  if (!marked.length && !daily) return [];
  const written: string[] = [];
  try {
    const dir = momentsDir();
    if (!dir) return written;
    if (daily) shared.sparkMomentPassNext = now + DAY_MS;
    // What the user said not to keep: every request while the switch is off, and those sent up to the last time it
    // was off once it is on again. None of them is written, and the kept ones go at the daily pass.
    const forgotten = harnessSettings().adjustFromExperience ? adjustFromExperienceOffAt() : Infinity;
    for (const moment of marked) {
      if (moment.at <= forgotten || !runExists(moment.origin.runId) || hasGoogleSources(moment.origin.conversationId)) continue;
      const file = keepMoment(dir, { ...moment, body: maskKnownSecrets(moment.body) });
      if (!file) continue;
      written.push(file);
      log("info", "moment.kept", { runId: moment.origin.runId, guard: moment.origin.guard, variant: moment.origin.variant, chars: moment.body.length });
    }
    if (written.length || daily) pruneMoments(dir, now, runExists, forgotten);
  } catch (error) { log("warn", "moment.keep_failed", describeError(error)); }
  return written;
}
