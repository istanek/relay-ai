import { commandDigest, commandStore, CommandConflict, type UserCommand } from "./userCommands";
import { taskTransaction } from "../storage/taskSchema";
import { log } from "../platform/log";
import type { RunParticipant } from "../types";
import type { ModelReference } from "../storage/uiPreferenceTypes";
import type { ModelReasoningChoice } from "../models/reasoning";

const shared = globalThis as typeof globalThis & { relayQueueDraining?: Set<string>; relayQueueStopped?: boolean };
type Source = { id: string; conversation_id: string; status: string; cancel_requested: number | null };
function eligible(source: Source | undefined): boolean {
  if (!source || source.cancel_requested !== null || !["completed", "needs_review"].includes(source.status)) return false;
  const handle = commandStore();
  const latest = handle.prepare("SELECT id FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1").get(source.conversation_id) as { id: string } | undefined;
  return latest?.id === source.id && !handle.prepare("SELECT 1 FROM task_attempts WHERE run_id=? AND parent_run_id IS NOT NULL").get(source.id)
    && !handle.prepare("SELECT 1 FROM delegated_runs WHERE run_id=?").get(source.id);
}

/** Checked in the same transaction that admits the next run and consumes its
 * queued messages. Stop, withdrawal, and a newer task always win this race. */
export function assertQueuedContinuation(conversationId: string, sourceId: string, ids: string[], content: string) {
  const handle = commandStore();
  const source = handle.prepare("SELECT id,conversation_id,status,cancel_requested FROM runs WHERE id=? AND conversation_id=?").get(sourceId, conversationId) as Source | undefined;
  const items = handle.prepare("SELECT * FROM user_commands WHERE run_id=? AND conversation_id=? AND kind='steering' AND state='queued' ORDER BY rowid").all(sourceId, conversationId) as UserCommand[];
  if (shared.relayQueueStopped || !eligible(source) || !items.length || items.length !== ids.length
    || items.some((item, index) => item.id !== ids[index]) || items.map(item => item.content).join("\n\n") !== content) {
    throw new CommandConflict("The queued continuation was stopped, changed, or superseded. Its undelivered text remains available in this chat.", "queue_source_changed");
  }
}

/** Only failed, stopped or superseded sources become drafts. Successful queued
 * steering belongs to the server, even when no renderer is open. */
export function retainUncontinuableMessages(conversationId?: string) {
  const handle = commandStore();
  taskTransaction(handle, () => {
    const rows = handle.prepare(`SELECT DISTINCT r.id,r.conversation_id,r.status,r.cancel_requested FROM user_commands q
      JOIN runs r ON r.id=q.run_id WHERE q.kind='steering' AND q.state='queued' AND r.status<>'running'
      ${conversationId ? "AND q.conversation_id=?" : ""}`).all(...(conversationId ? [conversationId] : [])) as Source[];
    for (const row of rows) if (!eligible(row)) handle.prepare("UPDATE user_commands SET state='retained',updated=? WHERE run_id=? AND kind='steering' AND state='queued'").run(Date.now(), row.id);
  });
}

export type ChatModelSelection = ModelReference & { agentId: string; reasoning?: ModelReasoningChoice };

export type ParticipantObserver = (participant: RunParticipant | { role: "loading" }) => void;

/** A server-owned selection for this invocation. JSON and headers from the renderer cannot set it. */
export class InternalChatRequest extends Request {
  readonly selection?: ChatModelSelection;
  readonly onParticipant?: ParticipantObserver;

  constructor(body: Record<string, unknown>, selection?: ChatModelSelection, onParticipant?: ParticipantObserver) {
    super("http://127.0.0.1/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    this.selection = selection;
    this.onParticipant = onParticipant;
  }
}

/** A message the app sends by itself takes the ordinary chat admission, as a window's does: there is no second way to
 * start a run. Its answer is not followed, the server owns the run. null: the app is closing and nothing was sent. */
export async function sendToChat(body: Record<string, unknown>, selection?: ChatModelSelection, onParticipant?: ParticipantObserver): Promise<Response | null> {
  const { POST } = await import("../../app/api/chat/route");
  if (shared.relayQueueStopped) return null;
  const response = await POST(new InternalChatRequest(body, selection, onParticipant));
  await response.body?.cancel();
  return response;
}

/** Uses ordinary chat admission; no alternate run engine and no renderer-owned
 * auto-send. Stable command identity makes repeated scheduler ticks harmless. */
export async function drainQueuedContinuations(conversationId?: string): Promise<void> {
  if (shared.relayQueueStopped) return;
  const handle = commandStore(), busy = shared.relayQueueDraining ??= new Set<string>();
  retainUncontinuableMessages(conversationId);
  const rows = handle.prepare(`SELECT DISTINCT r.id,r.conversation_id,r.status,r.cancel_requested FROM user_commands q
    JOIN runs r ON r.id=q.run_id WHERE q.kind='steering' AND q.state='queued' AND r.status IN ('completed','needs_review')
    ${conversationId ? "AND q.conversation_id=?" : ""}`).all(...(conversationId ? [conversationId] : [])) as Source[];
  for (const source of rows) {
    if (shared.relayQueueStopped || busy.has(source.conversation_id) || !eligible(source)) continue;
    busy.add(source.conversation_id);
    try {
      const items = handle.prepare("SELECT * FROM user_commands WHERE run_id=? AND kind='steering' AND state='queued' ORDER BY rowid").all(source.id) as UserCommand[];
      if (!items.length) continue;
      const ids = items.map(item => item.id);
      const response = await sendToChat({
        conversationId: source.conversation_id, commandId: `queued_${commandDigest({ source: source.id, ids })}`,
        resume: true, queueSourceRunId: source.id, queuedMessageIds: ids, message: { content: items.map(item => item.content).join("\n\n") },
      });
      if (!response) return;
      if (!response.ok) handle.prepare("UPDATE user_commands SET state='retained',updated=? WHERE run_id=? AND kind='steering' AND state='queued'").run(Date.now(), source.id);
      log(response.ok ? "info" : "warn", "steering.continuation", { sourceRunId: source.id, conversationId: source.conversation_id, status: response.status, messages: ids.length });
    } catch (error) {
      handle.prepare("UPDATE user_commands SET state='retained',updated=? WHERE run_id=? AND kind='steering' AND state='queued'").run(Date.now(), source.id);
      log("warn", "steering.continuation_failed", { sourceRunId: source.id, error: error instanceof Error ? error.message : String(error) });
    } finally { busy.delete(source.conversation_id); }
  }
}
export function stopQueuedContinuations() { shared.relayQueueStopped = true; }
