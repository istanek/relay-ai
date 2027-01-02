import { createHash, randomUUID } from "node:crypto";
import { db, getConversation, getRun } from "../storage/db";
import { taskTransaction } from "../storage/taskSchema";
import { requestRunCancellation } from "./runLifecycle";
import type { DatabaseSync } from "node:sqlite";

const ready = new WeakSet<DatabaseSync>();
/** Durable user intent. The transcript owns delivered contents; pending steering keeps its own copy until delivery. */
export function commandStore() {
  const handle = db();
  if (!ready.has(handle)) {
    handle.exec(`CREATE TABLE IF NOT EXISTS user_commands (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('chat','steering')), payload_hash TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '', state TEXT NOT NULL CHECK(state IN ('accepted','queued','retained','consumed','withdrawn','cancelled')),
      run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
      message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      consumed_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS commands_pending ON user_commands(conversation_id,state,created);`);
    ready.add(handle);
  }
  return handle;
}
export type UserCommand = { id: string; conversation_id: string; kind: "chat" | "steering"; payload_hash: string;
  content: string; state: "accepted" | "queued" | "retained" | "consumed" | "withdrawn" | "cancelled";
  run_id: string | null; message_id: string | null; consumed_run_id: string | null; created: number; updated: number };
export class CommandConflict extends Error {
  readonly code: string;
  constructor(message = "This request ID was already used for another message. Refresh the chat before sending again.", code = "command_conflict") { super(message); this.name = "CommandConflict"; this.code = code; }
}
export function commandId(value: unknown, internal = false): string {
  if (value === undefined) return randomUUID(); // Older clients still work; new clients retain their own ID across reconnect.
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{16,128}$/.test(value)) throw new Error("A valid commandId is required.");
  // Only the in-process gateway can establish the origin of a Telegram schedule.
  if (!internal && value.startsWith("telegram_")) throw new Error("Reserved command ID.");
  return value;
}
export const commandDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const getUserCommand = (id: string) => commandStore().prepare("SELECT * FROM user_commands WHERE id=?").get(id) as UserCommand | undefined;
/** Whether messages written for this run never reached it; they are offered in the composer (claimLeftovers in ./steering.ts). */
export const hasUndeliveredMessages = (runId: string): boolean => Boolean(commandStore()
  .prepare("SELECT 1 FROM user_commands WHERE run_id=? AND kind='steering' AND state IN ('queued','retained') LIMIT 1").get(runId));
/** Whether the run was started by a command whose id begins like this: the app's own commands have a prefix, a client's none. */
export const startedByCommand = (runId: string, prefix: string): boolean => Boolean(commandStore()
  .prepare("SELECT 1 FROM user_commands WHERE run_id=? AND kind='chat' AND substr(id,1,?)=? LIMIT 1").get(runId, prefix.length, prefix));
export function existingCommand(id: string, conversationId: string, kind: UserCommand["kind"], hash: string) {
  const saved = getUserCommand(id);
  if (saved?.conversation_id === conversationId && saved.kind === kind && saved.state === "cancelled") throw new CommandConflict("This message was stopped before it started. Send a new message if you want to start again.", "command_cancelled");
  if (saved && (saved.conversation_id !== conversationId || saved.kind !== kind || saved.payload_hash !== hash)) throw new CommandConflict();
  return saved;
}
export function commandProjection(saved: UserCommand) {
  if (saved.state === "cancelled") return { accepted: false, cancelled: true, commandId: saved.id, conversationId: saved.conversation_id };
  const run = saved.run_id ? getRun(saved.run_id) : null;
  return { accepted: true, commandId: saved.id, conversationId: saved.conversation_id,
    runId: saved.run_id, status: run?.status ?? "interrupted", cancelRequested: Boolean(run?.cancel_requested) };
}

/** Stop before the SSE run event has arrived. The tombstone and acceptance use
 * the same SQLite transaction boundary, so a late original POST cannot win. */
export function cancelChatCommand(conversationId: string, id: string) {
  const handle = commandStore();
  return taskTransaction(handle, () => {
    if (!getConversation(conversationId)) throw new Error("No such conversation.");
    const saved = getUserCommand(id);
    if (saved && (saved.kind !== "chat" || saved.conversation_id !== conversationId)) throw new CommandConflict();
    if (saved?.run_id) {
      const run = getRun(saved.run_id);
      requestRunCancellation(handle, saved.run_id);
      return { accepted: true, cancelled: run?.status === "running" || run?.status === "stopped", commandId: id, conversationId, runId: saved.run_id };
    }
    if (!saved) {
      const now = Date.now();
      handle.prepare("INSERT INTO user_commands(id,conversation_id,kind,payload_hash,state,created,updated) VALUES (?,?,'chat','','cancelled',?,?)")
        .run(id, conversationId, now, now);
    }
    return { accepted: false, cancelled: true, commandId: id, conversationId };
  });
}
/** Called inside the run + first message transaction, never before the durable message exists. */
export function recordChatCommand(id: string, conversationId: string, hash: string, runId: string, messageId: string) {
  const now = Date.now();
  commandStore().prepare(`INSERT INTO user_commands(id,conversation_id,kind,payload_hash,state,run_id,message_id,created,updated)
    VALUES (?,?,'chat',?,'accepted',?,?,?,?)`).run(id, conversationId, hash, runId, messageId, now, now);
}
export function queuedCommandIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10 || value.some(id => typeof id !== "string" || !/^[a-zA-Z0-9_-]{16,128}$/.test(id))) throw new Error("Invalid queuedMessageIds.");
  return [...new Set(value as string[])];
}
/** An explicit send may edit a retained draft. Its chosen queue IDs are consumed only with the new transcript row. */
export function consumeRetainedCommands(conversationId: string, ids: string[], runId: string, messageId: string) {
  const handle = commandStore();
  return taskTransaction(handle, () => {
    for (const id of ids) {
      const item = getUserCommand(id), source = item?.run_id ? getRun(item.run_id) : null;
      if (!item || item.kind !== "steering" || item.conversation_id !== conversationId || !["queued", "retained"].includes(item.state)
        || source?.status === "running") throw new CommandConflict("A queued message was already delivered, withdrawn, or still belongs to a running task. Refresh the chat; no new task was started.");
      handle.prepare("UPDATE user_commands SET state='consumed',message_id=?,consumed_run_id=?,content='',updated=? WHERE id=?")
        .run(messageId, runId, Date.now(), id);
    }
  });
}
