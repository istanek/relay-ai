import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { db, getHeadSnapshot, listMessages, runContextBlocks, saveHeadSnapshot, saveRunContextBlock } from "./db";
import { agentDocument, agentSnapshot, listAgentMemories, memorySafeText } from "./agentMemory";
import { withoutMemoryChanges } from "./runContext";

/**
 * The identity and memory part of the prompt head, frozen per conversation and
 * bot (speed plan step 4). Prompt caches reuse only an unchanged prefix, so a
 * follow-up run must start with the same head as the run before it. Notes
 * written or edited later are told in the run block instead. The snapshot is
 * rebuilt when SOUL/USER, the workspace or the bot changes, when a note it
 * contains was deleted (a forgotten note must leave the prompt), or when the
 * later changes no longer fit in a run block.
 * A forgotten note told in run blocks leaves them too: those blocks lose their
 * memory part and the new run's block tells the remaining changes again. A
 * rebuilt snapshot does the same to every block told against the old one,
 * whose "newer than the snapshot" notes it would otherwise contradict.
 */
/** told: run id → ids of the notes that run's block told as changed since this snapshot. */
type HeadEntry = { documents: string; workspace: string; takenAt: number; identity: string; memory: string; notes: string[]; told?: Record<string, string[]>;
  memoryProjection?: { sha256: string; limit: number } };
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

function missingIds(ids: string[]): Set<string> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Set();
  const present = db().prepare(`SELECT id FROM agent_memories WHERE id IN (${unique.map(() => "?").join(",")})`).all(...unique) as { id: string }[];
  const found = new Set(present.map(row => row.id));
  return new Set(unique.filter(id => !found.has(id)));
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
function memoryChanges(entry: HeadEntry, workspace: string, botId: string): { text: string; ids: string[] } {
  const changed = listAgentMemories(workspace, "", botId).filter(note => note.updated > entry.takenAt);
  const text = changed.length ? memorySafeText(JSON.stringify({ notes: changed.map(note => ({ key: note.key, value: note.value, updated: note.updated, author: note.author, source: note.source_conversation_id })) })) : "";
  return { text, ids: changed.map(note => note.id) };
}

const save = (conversationId: string, entries: Record<string, HeadEntry>) => saveHeadSnapshot(conversationId, JSON.stringify({ version: 1, bots: entries }));

/** maxChanges: how much changed memory the caller can put in its run block; more rebuilds the snapshot (0: rebuild on any change).
 * runId: the run whose block will tell the changes, so a later forget can take them out of it. */
export function conversationHead(conversationId: string, workspace: string, botId: string, maxChanges = MAX_MEMORY_CHANGE_CHARS, runId?: string): ConversationHead {
  const entries = storedEntries(conversationId), documents = documentsHash(), key = workspaceKey(workspace);
  const stored = entries[botId];
  const told: Record<string, string[]> = Object.fromEntries(Object.entries(stored?.told && typeof stored.told === "object" ? stored.told : {}).filter(([, ids]) => Array.isArray(ids)));
  if (stored && stored.documents === documents && stored.workspace === key && Array.isArray(stored.notes) && !missingIds(stored.notes).size) {
    const forgotten = missingIds(Object.values(told).flat());
    const stale = Object.keys(told).filter(run => told[run].some(id => forgotten.has(id)));
    dropToldMemory(conversationId, stale);
    const rest = Object.fromEntries(Object.entries(told).filter(([run]) => !stale.includes(run)));
    const changes = memoryChanges(stored, workspace, botId);
    if (changes.text.length <= maxChanges) {
      if (runId && changes.ids.length) rest[runId] = changes.ids; else if (runId) delete rest[runId];
      if (JSON.stringify(rest) !== JSON.stringify(told)) { entries[botId] = { ...stored, told: rest }; save(conversationId, entries); }
      return { identity: stored.identity, memory: stored.memory, changes: changes.text };
    }
  }
  // The new snapshot has current memory, so the blocks told against the old one lose their memory part.
  dropToldMemory(conversationId, Object.keys(told));
  // Ranked by the conversation's first request, which never changes; this conversation's own runs are already in its history.
  const request = listMessages(conversationId).find(row => row.role === "user")?.content ?? "";
  const takenAt = Date.now();
  const snapshot = agentSnapshot(workspace, request, botId, { excludeConversation: conversationId });
  entries[botId] = { documents, workspace: key, takenAt, identity: snapshot.identity, memory: snapshot.memory, notes: snapshot.included, told: {} };
  save(conversationId, entries);
  return { identity: snapshot.identity, memory: snapshot.memory, changes: "" };
}
