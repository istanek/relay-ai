import { addMessage, getRun } from "../storage/db";
import { log } from "../platform/log";
import { commandDigest, commandId, commandStore, existingCommand, type UserCommand } from "./userCommands";
import { taskTransaction } from "../storage/taskSchema";
import { retainUncontinuableMessages } from "./queuedContinuations";
import { userWrote } from "../team/detachedBatch";

/**
 * Messages the user types while an agent is working, as in Claude Code: they
 * wait here and the run loop delivers them at the start of its next round,
 * after every tool call of the current round has its result, so the stored
 * conversation keeps the provider-valid order assistant(tool_calls) → tool →
 * user. The server admits an undelivered follow-up only against its original
 * task. Stop, a failure, or a newer task retain the text for explicit user
 * action. The renderer only restores retained drafts; it never owns execution.
 * Acceptance and delivery are durable until a new transcript row commits.
 */
export type QueuedMessage = { id: string; runId: string; conversationId: string; content: string; created: number; state: string; messageId?: string };

export const QUEUE_LIMIT = 10;
const QUEUED_MESSAGE_CHARS = 20_000;
type Run = NonNullable<ReturnType<typeof getRun>>;
/** A run that still takes messages: it runs and nobody asked it to stop. */
const accepting = (run: Run | null): run is Run => Boolean(run && run.status === "running" && !run.cancel_requested);
const queuedView = (row: UserCommand): QueuedMessage => ({ id: row.id, runId: row.run_id || "", conversationId: row.conversation_id,
  content: row.content, created: row.created, state: row.state, ...(row.message_id ? { messageId: row.message_id } : {}) });

/** Queue a message for the running agent of this conversation; refuses a run that is not running. */
export function queueMessage(conversationId: string, runId: string, content: string, requestId?: unknown): QueuedMessage {
  const text = typeof content === "string" ? content.trim() : "";
  if (!text) throw new Error("Write a message first.");
  if (text.length > QUEUED_MESSAGE_CHARS) throw new Error(`A message for a running agent can have at most ${QUEUED_MESSAGE_CHARS.toLocaleString("en-US")} characters.`);
  const id = commandId(requestId), hash = commandDigest({ conversationId, runId, content: text }), handle = commandStore();
  const queued = taskTransaction(handle, (): QueuedMessage => {
    const saved = existingCommand(id, conversationId, "steering", hash);
    if (saved) return { ...queuedView(saved), content: text };
    const run = getRun(runId);
    if (!accepting(run) || run.conversation_id !== conversationId) throw new Error("The agent is no longer running. Send the message as a new request.");
    const count = (handle.prepare("SELECT count(*) AS n FROM user_commands WHERE conversation_id=? AND state IN ('queued','retained')").get(conversationId) as { n: number }).n;
    if (count >= QUEUE_LIMIT) throw new Error(`At most ${QUEUE_LIMIT} messages can wait for the agent. Wait for it to take the earlier ones.`);
    const created = Date.now();
    handle.prepare("INSERT INTO user_commands(id,conversation_id,kind,payload_hash,content,state,run_id,created,updated) VALUES (?,?,'steering',?,?,'queued',?,?,?)")
      .run(id, conversationId, hash, text, runId, created, created);
    log("info", "steering.queued", { runId, conversationId, queued: count + 1, chars: text.length });
    return { id, runId, conversationId, content: text, created, state: "queued" };
  });
  // An owner that is waiting for its teammates takes the message now and they go on (lib/team/detachedBatch.ts). Any
  // other step is left to finish, or to "Send now".
  if (userWrote(runId)) log("info", "steering.teammates_go_on", { runId });
  return queued;
}

/** What is still waiting in this conversation, oldest first. */
export function queuedMessages(conversationId: string): QueuedMessage[] {
  return (commandStore().prepare("SELECT * FROM user_commands WHERE conversation_id=? AND kind='steering' AND state IN ('queued','retained') ORDER BY rowid").all(conversationId) as UserCommand[]).map(queuedView);
}

export const hasQueuedMessages = (runId: string | undefined) => Boolean(runId && !getRun(runId)?.cancel_requested &&
  commandStore().prepare("SELECT 1 FROM user_commands WHERE run_id=? AND state='queued' LIMIT 1").get(runId));

/** Delivery and consumption commit together, preserving tool-result → user order at the next round boundary. */
export function takeQueuedMessages(runId: string | undefined): QueuedMessage[] {
  if (!runId) return [];
  const handle = commandStore();
  return taskTransaction(handle, () => {
    const run = getRun(runId);
    if (!accepting(run)) return [];
    const queue = (handle.prepare("SELECT * FROM user_commands WHERE run_id=? AND state='queued' ORDER BY rowid").all(runId) as UserCommand[]).map(queuedView);
    for (const item of queue) {
      const message = addMessage(item.conversationId, "user", item.content, { runId });
      handle.prepare("UPDATE user_commands SET state='consumed',content='',message_id=?,consumed_run_id=?,updated=? WHERE id=? AND state='queued'")
        .run(message.id, runId, Date.now(), item.id);
      item.messageId = message.id;
    }
    return queue;
  });
}

/** Withdraw one queued message before the agent takes it; false when it was already delivered. */
export function removeQueuedMessage(conversationId: string, id: string): boolean {
  return Boolean(commandStore().prepare("UPDATE user_commands SET state='withdrawn',content='',updated=? WHERE id=? AND conversation_id=? AND kind='steering' AND state IN ('queued','retained')")
    .run(Date.now(), id, conversationId).changes);
}

/**
 * After a run ends, the chat claims what it did not deliver. Refused while a run
 * of this conversation is still running, so the loop and the chat never both
 * take the same message.
 */
export function claimLeftovers(conversationId: string): { items: QueuedMessage[]; runStatus: string | null; cancelRequested: boolean } {
  const handle = commandStore();
  return taskTransaction(handle, () => {
    if (handle.prepare("SELECT 1 FROM runs WHERE conversation_id=? AND status='running' LIMIT 1").get(conversationId)) throw new Error("The agent is still running; it takes queued messages at its next step.");
    retainUncontinuableMessages(conversationId);
    const items = queuedMessages(conversationId).filter(item => item.state === "retained"), runs = items.map(item => getRun(item.runId));
    const cancelled = runs.some(run => Boolean(run?.cancel_requested) || run?.status === "stopped");
    return { items, runStatus: cancelled ? "stopped" : runs.some(run => !run) ? "interrupted" : runs.find(run => run?.status !== "completed")?.status ?? runs.at(-1)?.status ?? null, cancelRequested: cancelled };
  });
}

/**
 * "Send now": the queued messages should not wait for the current step. Each
 * round of the loop registers one step controller; interrupting it aborts the
 * model request or the running tool of that round (not the run), every call of
 * the round still gets a result that says it was interrupted, and the next
 * round starts with the queued messages. Closing rounds are not interruptible:
 * the run must still end with its summary.
 */
export const INTERRUPTED_BY_USER = "Interrupted by the user, who added a message. This step may be incomplete; check its effects before repeating it.";
type Step = { controller: AbortController; interruptible: boolean };
const stepStore = globalThis as typeof globalThis & { sparkSteeringSteps?: Map<string, Step> };
const steps = (): Map<string, Step> => stepStore.sparkSteeringSteps ??= new Map<string, Step>();

/** Start the step of a round; the returned signal combines the run's own signal with this step's. */
export function beginStep(runId: string | undefined, runSignal: AbortSignal | undefined, interruptible: boolean): { signal: AbortSignal | undefined; interrupted: () => boolean } {
  if (!runId) return { signal: runSignal, interrupted: () => false };
  const controller = new AbortController();
  steps().set(runId, { controller, interruptible });
  const signal = runSignal ? AbortSignal.any([runSignal, controller.signal]) : controller.signal;
  return { signal, interrupted: () => controller.signal.aborted && !runSignal?.aborted };
}
export function endStep(runId: string | undefined) { if (runId) steps().delete(runId); }

/** Interrupt the current step so waiting messages arrive now; false when nothing waits or the step cannot be interrupted. */
export function interruptStep(conversationId: string, runId: string): boolean {
  const run = getRun(runId);
  if (!accepting(run) || run.conversation_id !== conversationId) throw new Error("The agent is no longer running.");
  const step = steps().get(runId);
  if (!step || !step.interruptible || step.controller.signal.aborted || !hasQueuedMessages(runId)) return false;
  step.controller.abort(Object.assign(new Error(INTERRUPTED_BY_USER), { name: "AbortError", interrupted: true }));
  log("info", "steering.interrupt", { runId, queued: queuedMessages(conversationId).filter(item => item.runId === runId).length });
  return true;
}
