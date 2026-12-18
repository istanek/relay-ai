import { anyRunWorking, archiveAgentMemory, exportAgentMemories, lastMemoryUpkeep, markMemoryUpkeep, memoryUpkeepNotes } from "./agentMemory";
import { harnessSettings } from "../storage/harnessSettings";
import { needsAttention } from "../platform/attention";
import { log } from "../platform/log";
import type { AgentMemoryEntry } from "../types";

/**
 * The upkeep of a bot's memory, which the app does by itself once a day (owner's tiers of 2026-12-10, the first tier:
 * memory and procedures, at once, with a way back). A bot may keep a hundred notes for a workspace and a hundred for
 * all chats; nobody looked after them, so a scope filled with repeats and with notes no run was ever given, and a full
 * scope refuses the next lesson.
 *
 * Two rules, and no model request:
 *
 * - **A duplicate.** Notes of one bot that say the same thing, compared without case, spacing and closing
 *   punctuation: one is kept, the others are set aside. A note for all chats covers the same note of a workspace.
 * - **An unused note in a scope that is filling up.** From UPKEEP_FULL notes on, the notes that were written, and last
 *   supplied to a run, more than UPKEEP_UNUSED_DAYS days ago are set aside, the longest unused first, until the scope
 *   is under that number.
 *
 * What it never touches: a note the user wrote, and a note with a copy in project knowledge. Nothing is deleted: a
 * note is moved to the archive (agent_memory_archive) as it was, and Settings > Identity & memory puts it back. At most
 * UPKEEP_CHANGES notes a pass, so that one pass cannot empty a memory.
 *
 * Notes that say nearly the same in different words need a model's reading: that is the step after this pass, where
 * the user turned it on (lib/memory/memoryMerge.ts). What neither does: retire a note that a newer one contradicts.
 */
export const UPKEEP_FULL = 70, UPKEEP_UNUSED_DAYS = 60, UPKEEP_CHANGES = 5;
export const UPKEEP_EVERY_MS = 24 * 3_600_000;
/** No pass in the first minutes of the app's run: the user is starting work, and can still turn the switch off. */
export const UPKEEP_FIRST_MS = 10 * 60_000;
export type UpkeepNote = AgentMemoryEntry & { shared: boolean; supplied: number | null };
export type UpkeepChange = { id: string; botId: string; reason: "duplicate" | "unused"; keptId: string };

/** What two notes are compared by: the words, not their case, spacing or closing punctuation. */
export const sameWords = (value: string): string => value.toLocaleLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?…;,:]+$/u, "").trim();
const movable = (note: UpkeepNote) => note.author === "agent" && !note.shared;
/** When a note was last of use: written, or supplied to a run. */
const lastUse = (note: UpkeepNote) => Math.max(note.updated, note.supplied ?? 0);

/** The notes to set aside now, duplicates first. Pure: the notes in, the changes out. */
export function upkeepChanges(notes: readonly UpkeepNote[], now: number): UpkeepChange[] {
  const changes: UpkeepChange[] = [], gone = new Set<string>();
  const byBot = new Map<string, UpkeepNote[]>();
  for (const note of notes) byBot.set(note.bot_id, [...byBot.get(note.bot_id) ?? [], note]);
  for (const [botId, own] of byBot) {
    const said = new Map<string, UpkeepNote[]>();
    for (const note of own) { const words = sameWords(note.value); if (words) said.set(words, [...said.get(words) ?? [], note]); }
    for (const group of said.values()) {
      // Within one scope the note to keep is the user's, else a shared one, else the newest. A note for all chats also
      // stands for the same note of any workspace.
      const order = (a: UpkeepNote, b: UpkeepNote) => Number(movable(a)) - Number(movable(b)) || b.updated - a.updated || a.id.localeCompare(b.id);
      const best = (list: UpkeepNote[]) => [...list].sort(order)[0];
      const everywhere = group.filter(note => note.scope === "global"), kept = everywhere.length ? best(everywhere) : null;
      for (const scope of new Set(group.map(note => note.scope))) {
        const members = group.filter(note => note.scope === scope), keep = kept ?? best(members);
        for (const note of members) {
          if (note.id === keep.id || !movable(note)) continue;
          changes.push({ id: note.id, botId, reason: "duplicate", keptId: keep.id }); gone.add(note.id);
        }
      }
    }
  }
  const old = now - UPKEEP_UNUSED_DAYS * 86_400_000, byScope = new Map<string, UpkeepNote[]>();
  for (const note of notes) if (!gone.has(note.id)) { const key = `${note.bot_id}\0${note.scope}`; byScope.set(key, [...byScope.get(key) ?? [], note]); }
  for (const members of byScope.values()) {
    const over = members.length - UPKEEP_FULL + 1;
    if (over <= 0) continue;
    const unused = members.filter(note => movable(note) && lastUse(note) < old).sort((a, b) => lastUse(a) - lastUse(b) || a.id.localeCompare(b.id));
    for (const note of unused.slice(0, over)) changes.push({ id: note.id, botId: note.bot_id, reason: "unused", keptId: "" });
  }
  return changes.slice(0, UPKEEP_CHANGES);
}

const shared = globalThis as typeof globalThis & { sparkMemoryUpkeepNext?: number; sparkMemoryUpkeepStart?: number };
const count = (changes: readonly UpkeepChange[], reason: UpkeepChange["reason"]) => changes.filter(change => change.reason === reason).length;
const notes = (n: number) => `${n} note${n === 1 ? "" : "s"}`;

/**
 * One pass: the changes are made, the bots' MEMORY.md files written again, and the user told. Returns what was set
 * aside. A note that changed between the reading and the move is left where it is (archiveAgentMemory).
 */
export function memoryUpkeep(now = Date.now()): UpkeepChange[] {
  const done = upkeepChanges(memoryUpkeepNotes(), now).filter(change => archiveAgentMemory(change.id, change.reason, change.keptId, now));
  markMemoryUpkeep(now);
  if (!done.length) return done;
  for (const botId of new Set(done.map(change => change.botId))) exportAgentMemories(botId);
  const duplicates = count(done, "duplicate"), unused = count(done, "unused");
  log("info", "memory.upkeep", { duplicates, unused, bots: new Set(done.map(change => change.botId)).size });
  const what = [duplicates ? `${notes(duplicates)} that repeated another` : "",
    unused ? `${notes(unused)} no run was given for ${UPKEEP_UNUSED_DAYS} days` : ""].filter(Boolean).join(" and ");
  needsAttention({ kind: "self_adjusted", title: `Relay set aside ${notes(done.length)} of memory`,
    reason: `${what}. Nothing was deleted: Settings > Identity & memory puts a note back.` });
  return done;
}

/**
 * The scheduler's tick: once a day, in a quiet moment. Not in the first ten minutes of the app's run, not while the
 * user has the switch off (adjustFromExperience), not while work without the user is paused, and not while any run is
 * working; then it is asked again in a minute. A pass that fails changes nothing and is tried again the next day.
 * Returns what a pass set aside, and null when no pass ran on this tick: the model step follows a pass
 * (memoryMergeIfDue in lib/memory/memoryMerge.ts).
 */
export function memoryUpkeepIfDue(now = Date.now(), options: { paused?: boolean } = {}): UpkeepChange[] | null {
  const first = (shared.sparkMemoryUpkeepStart ??= now) + UPKEEP_FIRST_MS;
  if (now < Math.max(first, shared.sparkMemoryUpkeepNext ?? 0)) return null;
  // The stored date is read once a process and then once a day, not on every tick.
  const dueAt = lastMemoryUpkeep() + UPKEEP_EVERY_MS;
  if (dueAt > now) { shared.sparkMemoryUpkeepNext = dueAt; return null; }
  // Due, but perhaps not now: asked again in a minute.
  shared.sparkMemoryUpkeepNext = now + 60_000;
  if (options.paused || !harnessSettings().adjustFromExperience || anyRunWorking()) return null;
  shared.sparkMemoryUpkeepNext = now + UPKEEP_EVERY_MS;
  try { return memoryUpkeep(now); }
  catch (error) { log("warn", "memory.upkeep_failed", { error: error instanceof Error ? error.message : String(error) }); return null; }
}
