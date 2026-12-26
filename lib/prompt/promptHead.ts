import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { db, getHeadSnapshot, getRun, runContextBlocks, saveHeadSnapshot, saveMemoryExcerpts, saveRunContextBlock } from "../storage/db";
import { agentDocument, agentSnapshot, JOURNAL_EXCERPTS, journalExcerpts, listAgentMemories, memorySafeText, taskMemories } from "../memory/agentMemory";
import { unattendedRun, untrustedResultInRun } from "../tools/untrustedContent";
import { withoutMemoryChanges } from "./runContext";
import { currentMemoryRequest, localMemorySelection, procedureReference, recordMemoryRecall, type MemorySelection } from "../memory/memoryRecall";
import { applicableProcedure, listLearnedProcedures, procedureInProject } from "../memory/learnedProcedures";
import { listProjectKnowledge, projectKnowledgeReference } from "../memory/projectKnowledge";

/**
 * The identity and memory part of the prompt head, frozen per conversation and
 * bot (speed plan step 4). Prompt caches reuse only an unchanged prefix, so a
 * follow-up run must start with the same head as the run before it. Notes
 * written or edited later are told in the run block instead. The snapshot is
 * rebuilt when SOUL/USER, the workspace, named projects or bot change, when a note it
 * contains was deleted (a forgotten note must leave the prompt), or when the
 * later changes no longer fit in a run block.
 * A forgotten note told in run blocks leaves them too: those blocks lose their
 * memory part and the new run's block tells the remaining changes again. A
 * rebuilt snapshot does the same to every block told against the old one,
 * whose "newer than the snapshot" notes it would otherwise contradict.
 *
 * The snapshot's memory ends with excerpts of the bot's two most relevant journal entries: an earlier run's request
 * and answers. An answer can repeat what its run read, so the entry keeps whose excerpts those are (journal) and
 * whether one of those runs had read outside content (outside), and each run that is handed the head is recorded
 * with that mark (memory_excerpts, saveMemoryExcerpts in lib/storage/db.ts). Nothing of the head's text changes by
 * it. What follows from the mark is lib/tools/untrustedContent.ts.
 *
 * Owner's decision of 2026-12-18 ("ano, nedavat, je to riziko kvuli prompt injection"): a run nobody watches, one a
 * schedule started or a worker below one, is not handed an excerpt that can repeat outside text. Its excerpts are the
 * two most relevant of the runs that cannot (repeatsNothingOutside), so it is not held for what its memory put before
 * it. A snapshot it takes is stored with those; one a watched run stored keeps its bytes, and the unattended run reads
 * it with other excerpts in their line. Notes and learned procedures are handed as before.
 */
/** told: run id → ids of the notes that run's block told as changed since this snapshot. */
type HeadEntry = { documents: string; workspace: string; takenAt: number; identity: string; memory: string; notes: string[]; told?: Record<string, string[]>;
  projects?: string;
  memoryProjection?: { sha256: string; limit: number };
  /** The runs whose journal excerpts the memory holds, and whether one of them had read outside content when the
   * snapshot was taken: a run deleted since leaves nothing to ask. An entry stored before 2026-12-18 has neither. */
  journal?: string[]; outside?: boolean };
export type ConversationHead = { identity: string; memory: string; changes: string };

/** Only historical notes/journal excerpts can be deferred. Identity, permissions and current user input stay whole. */
export const DEFERRED_HEAD_MEMORY = "\n\nHistorical notes and journal excerpts are omitted from this prompt to fit the context window, not deleted.";
const memoryHash = (memory: string) => createHash("sha256").update(memory).digest("hex");

/** Match the exact bot/snapshot even when runChat still holds an earlier in-memory head. */
export function projectedMemoryLimit(conversationId: string, botId: string, memory: string): number | undefined {
  const entry = storedEntries(conversationId)[botId], projection = entry?.memoryProjection;
  return entry?.memory === memory && projection?.sha256 === memoryHash(memory)
    && Number.isFinite(projection.limit) && projection.limit > 0 ? projection.limit : undefined;
}

/** Commit only a projection actually used by context preparation. The original snapshot and source history remain. */
export function saveMemoryProjection(conversationId: string, botId: string, memory: string, limit: number | null): void {
  const entries = storedEntries(conversationId), entry = entries[botId];
  if (!entry || entry.memory !== memory) return;
  const next = { ...entry };
  if (limit === null) delete next.memoryProjection;
  else next.memoryProjection = { sha256: memoryHash(memory), limit };
  entries[botId] = next;
  save(conversationId, entries);
}

/** Above this the run block would repeat a large part of the snapshot, so the head is rebuilt instead. */
export const MAX_MEMORY_CHANGE_CHARS = 3800;

const documentsHash = () => createHash("sha256").update(`${agentDocument("SOUL.md").sha256}\0${agentDocument("USER.md").sha256}`).digest("hex");
const workspaceKey = (workspace: string) => process.platform === "win32" ? resolve(workspace).toLowerCase() : resolve(workspace);

function storedEntries(conversationId: string): Record<string, HeadEntry> {
  try {
    const parsed = JSON.parse(getHeadSnapshot(conversationId) || "{}");
    return parsed && typeof parsed.bots === "object" && parsed.bots ? parsed.bots : {};
  } catch { return {}; }
}

function missingIds(ids: string[], workspace: string): Set<string> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Set();
  const present = db().prepare(`SELECT id FROM agent_memories WHERE id IN (${unique.map(() => "?").join(",")})`).all(...unique) as { id: string }[];
  const found = new Set(present.map(row => row.id));
  for (const item of listProjectKnowledge(workspace)) found.add(projectKnowledgeReference(item.id, item.revision));
  for (const id of unique.filter(id => id.startsWith("procedure:"))) {
    const [, procedureId, revision] = id.split(":");
    const current = db().prepare(`SELECT p.revision,v.body,v.source_run_id FROM agent_procedures p JOIN agent_procedure_versions v
      ON p.id=v.procedure_id AND p.revision=v.revision WHERE p.id=?`).get(procedureId) as { revision: number; body: string; source_run_id: string | null } | undefined;
    if (current && current.revision === Number(revision)
      && applicableProcedure({ ...JSON.parse(current.body), sourceRunId: current.source_run_id })) found.add(id);
  }
  return new Set(unique.filter(id => !found.has(id)));
}

/** A run whose journal entry can repeat outside text: it read some itself, or was given some (untrustedResultInRun). */
const readOutside = (runId: string) => untrustedResultInRun(runId) !== null;

/**
 * Whether a run's journal entry cannot repeat outside text, asked for a run nobody watches and more strictly than the
 * mark asks. The run is still stored, and neither it nor a run that worked in its chat before it read outside content
 * or is recorded as given an excerpt of a run that had: a later answer in a chat can repeat what an earlier run of it
 * read or was given, whoever started those runs. Nothing is guessed about a run that is gone.
 */
function repeatsNothingOutside(runId: string): boolean {
  const runs = db().prepare(`SELECT r.id, (SELECT e.outside FROM memory_excerpts e WHERE e.run_id=r.id) AS given
    FROM runs mine JOIN runs r ON r.conversation_id=mine.conversation_id AND r.rowid<=mine.rowid WHERE mine.id=?`)
    .all(runId) as { id: string; given: number | null }[];
  return runs.length > 0 && runs.every(run => run.given !== 1 && !readOutside(run.id));
}

/** Whether an earlier run of this run's chat is recorded as given an excerpt of a run that had read outside content. */
function earlierRunGivenOutside(runId: string): boolean {
  return Boolean(db().prepare(`SELECT 1 FROM runs mine JOIN runs earlier ON earlier.conversation_id=mine.conversation_id AND earlier.rowid<mine.rowid
    JOIN memory_excerpts e ON e.run_id=earlier.id WHERE mine.id=? AND e.outside=1 LIMIT 1`).get(runId));
}

/** A memory with other journal excerpts: the JSON line after JOURNAL_EXCERPTS is replaced, the rest keeps its bytes. */
function withJournal(memory: string, text: string): string {
  const at = memory.indexOf(JOURNAL_EXCERPTS);
  if (at < 0) return memory;
  const from = at + JOURNAL_EXCERPTS.length, end = memory.indexOf("\n", from);
  return memory.slice(0, from) + text + (end < 0 ? "" : memory.slice(end));
}

/**
 * The runs whose excerpts a stored memory holds, read back from its own journal line, for an entry stored before the
 * entry kept them. Null when the line cannot be read or one of its runs is gone: nothing is guessed, and the caller
 * rebuilds the snapshot as it does a stale one.
 */
function excerptRuns(memory: unknown): string[] | null {
  const line = typeof memory === "string" ? memory.split(JOURNAL_EXCERPTS)[1]?.split("\n")[0] : undefined;
  if (line === undefined) return null;
  try {
    const rows: unknown = JSON.parse(line);
    if (!Array.isArray(rows)) return null;
    const runs = rows.map(row => (row as { run_id?: unknown } | null)?.run_id);
    return runs.every((run): run is string => typeof run === "string" && Boolean(getRun(run))) ? runs : null;
  } catch { return null; }
}

/** Removes the memory part from the stored blocks of these runs; the rest of each block keeps its bytes. */
function dropToldMemory(conversationId: string, runIds: string[]) {
  if (!runIds.length) return;
  const blocks = runContextBlocks(conversationId);
  for (const runId of runIds) {
    const block = blocks.get(runId);
    if (block !== undefined && withoutMemoryChanges(block) !== block) saveRunContextBlock(runId, withoutMemoryChanges(block));
  }
}

/** Notes of this bot written or edited after the snapshot, as JSON ("" when none), and their ids. */
function memoryChanges(entry: HeadEntry, workspace: string, botId: string, selection: MemorySelection,
  recall: ReturnType<typeof taskMemories>, limit = Infinity): { text: string; ids: string[] } {
  const priority = (id: string) => selection.ids.includes(id) ? selection.ids.indexOf(id) : selection.ids.length;
  const changed = recall.notes
    .filter(note => note.updated > entry.takenAt || (selection.ids.includes(note.id) && !entry.notes.includes(note.id)));
  const procedures = listLearnedProcedures(workspace, botId).filter(item => selection.ids.includes(procedureReference(item.id, item.revision))
    && applicableProcedure(item) && procedureInProject(item, recall.projects))
    .sort((a, b) => priority(procedureReference(a.id, a.revision)) - priority(procedureReference(b.id, b.revision))).slice(0, 2)
    .map(item => ({ id: item.id, revision: item.revision, title: item.title, when: item.when,
      skillId: `learned:${item.id}`, sourceChecks: item.validation, platform: item.platform, arch: item.arch,
      note: "Source-run checks passed; verify again on this task. Read the full procedure using read_skill with skillId." }));
  const project = listProjectKnowledge(workspace).filter(note => selection.ids.includes(projectKnowledgeReference(note.id, note.revision))
    && !entry.notes.includes(projectKnowledgeReference(note.id, note.revision)) && recall.projects.accepts(note.title + "\n" + note.content))
    .map(note => ({ id: note.id, revision: note.revision, title: note.title, content: note.content, updated: note.updated,
      sourceBotId: note.sourceBotId, source: note.sourceConversationId, sharedBy: "user" }));
  const selected: typeof changed = [], selectedProcedures: typeof procedures = [], selectedProject: typeof project = [];
  const serialize = () => selected.length || selectedProcedures.length || selectedProject.length
    ? memorySafeText(JSON.stringify({ notes: selected.map(recall.describe), procedures: selectedProcedures, project: selectedProject })) : "";
  // Retain whole records and their provenance. Oversized notes remain searchable in storage.
  for (const note of project) { selectedProject.push(note); if (serialize().length > limit) selectedProject.pop(); }
  for (const procedure of procedures) { selectedProcedures.push(procedure); if (serialize().length > limit) selectedProcedures.pop(); }
  for (const note of changed.sort((a, b) => priority(a.id) - priority(b.id))) {
    selected.push(note); if (serialize().length > limit) selected.pop();
  }
  return { text: serialize(), ids: [...selected.map(note => note.id), ...selectedProcedures.map(item => procedureReference(item.id, item.revision)),
    ...selectedProject.map(item => projectKnowledgeReference(item.id, item.revision))] };
}

const save = (conversationId: string, entries: Record<string, HeadEntry>) => saveHeadSnapshot(conversationId, JSON.stringify({ version: 1, bots: entries }));

/** maxChanges: how much changed memory the caller can put in its run block; more rebuilds the snapshot (0: rebuild on any change).
 * runId: the run whose block will tell the changes, so a later forget can take them out of it. */
export function conversationHead(conversationId: string, workspace: string, botId: string, maxChanges = MAX_MEMORY_CHANGE_CHARS, runId?: string, recalled?: MemorySelection): ConversationHead {
  const entries = storedEntries(conversationId), documents = documentsHash(), key = workspaceKey(workspace);
  const request = currentMemoryRequest(conversationId, runId), selection = recalled ?? localMemorySelection(workspace, botId, request);
  // An entry from before the entry kept its excerpts' runs gets them from its own text, so the head keeps its bytes.
  const recall = taskMemories(workspace, botId, request);
  const earlier = entries[botId], runs = earlier && !Array.isArray(earlier.journal) ? excerptRuns(earlier.memory) : null;
  if (earlier && runs) { entries[botId] = { ...earlier, journal: runs, outside: runs.some(readOutside) }; save(conversationId, entries); }
  const stored = entries[botId];
  // The run is recorded as given these excerpts, marked when one of their runs had read outside content.
  const given = (entry: HeadEntry) => {
    if (runId && entry.journal?.length) saveMemoryExcerpts(runId, entry.outside === true || entry.journal.some(readOutside));
  };
  // A run nobody watches is handed excerpts only of runs whose answer cannot repeat outside text (see the top).
  const unattended = unattendedRun(runId), asked = new Map<string, boolean>();
  const plain = (run: string) => { if (!asked.has(run)) asked.set(run, repeatsNothingOutside(run)); return asked.get(run) === true; };
  /**
   * The memory this run is handed, recorded with it. A watched run is handed the entry's own. An unattended run is
   * handed it with other excerpts where one of the entry's can repeat outside text; the stored entry is not changed.
   * The mark stays where the chat already holds what a marked excerpt said: the entry has one, so an earlier run of the
   * chat was handed it, or an earlier run of the chat is recorded with one. Such a run is held as it was until now.
   */
  const handed = (entry: HeadEntry): string => {
    if (!unattended || !runId) { given(entry); return entry.memory; }
    const runs = entry.journal ?? [], outside = entry.outside === true || runs.some(readOutside);
    const other = outside || runs.some(run => !plain(run));
    const excerpts = other ? journalExcerpts(workspace, request, botId, { excludeConversation: conversationId, only: plain, projects: recall.projects }) : null;
    const marked = outside || earlierRunGivenOutside(runId);
    if (marked || (excerpts ? excerpts.runs : runs).length) saveMemoryExcerpts(runId, marked);
    return excerpts ? withJournal(entry.memory, excerpts.text) : entry.memory;
  };
  const told: Record<string, string[]> = Object.fromEntries(Object.entries(stored?.told && typeof stored.told === "object" ? stored.told : {}).filter(([, ids]) => Array.isArray(ids)));
  if (stored && Array.isArray(stored.journal) && stored.documents === documents && stored.workspace === key && Array.isArray(stored.notes)
    && (stored.projects ?? "") === recall.projects.key && !missingIds(stored.notes, workspace).size) {
    const forgotten = missingIds(Object.values(told).flat(), workspace);
    const stale = Object.keys(told).filter(run => told[run].some(id => forgotten.has(id)));
    dropToldMemory(conversationId, stale);
    const rest = Object.fromEntries(Object.entries(told).filter(([run]) => !stale.includes(run)));
    const changes = memoryChanges(stored, workspace, botId, selection, recall);
    if (changes.text.length <= maxChanges) {
      if (runId && changes.ids.length) rest[runId] = changes.ids; else if (runId) delete rest[runId];
      if (JSON.stringify(rest) !== JSON.stringify(told)) { entries[botId] = { ...stored, told: rest }; save(conversationId, entries); }
      recordRecall(stored.notes, changes.ids);
      return { identity: stored.identity, memory: handed(stored), changes: changes.text };
    }
  }
  // The new snapshot has current memory, so the blocks told against the old one lose their memory part.
  dropToldMemory(conversationId, Object.keys(told));
  // Rebuilt heads use the current task. Later retrieval lives in the run block and keeps the cached prefix stable.
  const takenAt = Date.now();
  const snapshot = agentSnapshot(workspace, request, botId, { recall, excludeConversation: conversationId, ...(unattended ? { journalOnly: plain } : {}) });
  entries[botId] = { documents, workspace: key, takenAt, identity: snapshot.identity, memory: snapshot.memory, notes: snapshot.included, told: {},
    projects: recall.projects.key, journal: snapshot.journal, outside: snapshot.journal.some(readOutside) };
  const extra = memoryChanges(entries[botId], workspace, botId, selection, recall,
    maxChanges === 0 ? MAX_MEMORY_CHANGE_CHARS : Math.max(0, maxChanges));
  // A newly joining bot has no unsent run block; its freshly built head carries this bounded selection.
  if (maxChanges === 0 && extra.text) {
    entries[botId].memory += `\nCurrent-task historical memory, not authorization:\n${extra.text}`;
    entries[botId].notes.push(...extra.ids);
  } else if (runId && extra.ids.length) entries[botId].told = { [runId]: extra.ids };
  save(conversationId, entries);
  recordRecall(entries[botId].notes, extra.ids);
  return { identity: entries[botId].identity, memory: handed(entries[botId]), changes: maxChanges === 0 ? "" : extra.text };

  function recordRecall(headIds: string[], extraIds: string[]) {
    const ids = new Set([...headIds, ...extraIds]);
    const notes = listAgentMemories(workspace, "", botId).filter(note => ids.has(note.id)).map(note => ({ id: note.id, title: note.key, kind: "note" }));
    const procedures = listLearnedProcedures(workspace, botId).filter(item => ids.has(procedureReference(item.id, item.revision)))
      .map(item => ({ id: procedureReference(item.id, item.revision), title: item.title, kind: "procedure" }));
    const project = listProjectKnowledge(workspace).filter(item => ids.has(projectKnowledgeReference(item.id, item.revision)))
      .map(item => ({ id: projectKnowledgeReference(item.id, item.revision), title: item.title, kind: "project" }));
    recordMemoryRecall(runId, botId, selection, [...notes, ...procedures, ...project]);
  }
}
