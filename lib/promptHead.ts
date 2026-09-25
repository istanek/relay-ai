import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { db, getHeadSnapshot, listMessages, saveHeadSnapshot } from "./db";
import { agentDocument, agentSnapshot, listAgentMemories, memorySafeText } from "./agentMemory";

/**
 * The identity and memory part of the prompt head, frozen per conversation and
 * bot (speed plan step 4). Prompt caches reuse only an unchanged prefix, so a
 * follow-up run must start with the same head as the run before it. Notes
 * written or edited later are told in the run block instead. The snapshot is
 * rebuilt when SOUL/USER, the workspace or the bot changes, when a note it
 * contains was deleted (a forgotten note must leave the prompt), or when the
 * later changes no longer fit in a run block.
 */
type HeadEntry = { documents: string; workspace: string; takenAt: number; identity: string; memory: string; notes: string[] };
export type ConversationHead = { identity: string; memory: string; changes: string };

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

const allPresent = (ids: string[]) => !ids.length || (db().prepare(`SELECT count(*) AS n FROM agent_memories WHERE id IN (${ids.map(() => "?").join(",")})`).get(...ids) as { n: number }).n === ids.length;

/** Notes of this bot written or edited after the snapshot, as JSON; "" when none. */
function memoryChanges(entry: HeadEntry, workspace: string, botId: string): string {
  const changed = listAgentMemories(workspace, "", botId).filter(note => note.updated > entry.takenAt)
    .map(note => ({ key: note.key, value: note.value, updated: note.updated, author: note.author, source: note.source_conversation_id }));
  return changed.length ? memorySafeText(JSON.stringify({ notes: changed })) : "";
}

/** maxChanges: how much changed memory the caller can put in its run block; more rebuilds the snapshot (0: rebuild on any change). */
export function conversationHead(conversationId: string, workspace: string, botId: string, maxChanges = MAX_MEMORY_CHANGE_CHARS): ConversationHead {
  const entries = storedEntries(conversationId), documents = documentsHash(), key = workspaceKey(workspace);
  const stored = entries[botId];
  if (stored && stored.documents === documents && stored.workspace === key && Array.isArray(stored.notes) && allPresent(stored.notes)) {
    const changes = memoryChanges(stored, workspace, botId);
    if (changes.length <= maxChanges) return { identity: stored.identity, memory: stored.memory, changes };
  }
  // Ranked by the conversation's first request, which never changes; this conversation's own runs are already in its history.
  const request = listMessages(conversationId).find(row => row.role === "user")?.content ?? "";
  const takenAt = Date.now();
  const snapshot = agentSnapshot(workspace, request, botId, { excludeConversation: conversationId });
  entries[botId] = { documents, workspace: key, takenAt, identity: snapshot.identity, memory: snapshot.memory, notes: snapshot.included };
  saveHeadSnapshot(conversationId, JSON.stringify({ version: 1, bots: entries }));
  return { identity: snapshot.identity, memory: snapshot.memory, changes: "" };
}
