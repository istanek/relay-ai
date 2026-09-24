import { randomUUID } from "node:crypto";
import { getRun } from "./db";
import { log } from "./log";

/**
 * Messages the user types while an agent is working, as in Claude Code: they
 * wait here and the run loop delivers them at the start of its next round,
 * after every tool call of the current round has its result, so the stored
 * conversation keeps the provider-valid order assistant(tool_calls) → tool →
 * user. Whatever a run did not deliver (Stop, a limit, a failure) is claimed by
 * the chat when the run ends and sent as a follow-up or put back into the
 * composer. In memory only: a queued message never outlives the process.
 */
export type QueuedMessage = { id: string; runId: string; conversationId: string; content: string; created: number };

export const QUEUE_LIMIT = 10, QUEUED_MESSAGE_CHARS = 20_000;
const shared = globalThis as typeof globalThis & { sparkSteering?: Map<string, QueuedMessage[]> };
const queues = (): Map<string, QueuedMessage[]> => shared.sparkSteering ??= new Map<string, QueuedMessage[]>();

/** Queue a message for the running agent of this conversation; refuses a run that is not running. */
export function queueMessage(conversationId: string, runId: string, content: string): QueuedMessage {
  const text = typeof content === "string" ? content.trim() : "";
  if (!text) throw new Error("Write a message first.");
  if (text.length > QUEUED_MESSAGE_CHARS) throw new Error(`A message for a running agent can have at most ${QUEUED_MESSAGE_CHARS.toLocaleString("en-US")} characters.`);
  const run = getRun(runId);
  if (!run || run.conversation_id !== conversationId || run.status !== "running") throw new Error("The agent is no longer running. Send the message as a new request.");
  const queue = queues().get(runId) ?? [];
  if (queue.length >= QUEUE_LIMIT) throw new Error(`At most ${QUEUE_LIMIT} messages can wait for the agent. Wait for it to take the earlier ones.`);
  const item: QueuedMessage = { id: randomUUID(), runId, conversationId, content: text, created: Date.now() };
  queues().set(runId, [...queue, item]);
  log("info", "steering.queued", { runId, conversationId, queued: queue.length + 1, chars: text.length });
  return item;
}

/** What is still waiting in this conversation, oldest first. */
export function queuedMessages(conversationId: string): QueuedMessage[] {
  return [...queues().values()].flat().filter(item => item.conversationId === conversationId).sort((a, b) => a.created - b.created);
}

export const hasQueuedMessages = (runId: string | undefined) => Boolean(runId && queues().get(runId)?.length);

/** The run loop takes everything queued for its run, in order. */
export function takeQueuedMessages(runId: string | undefined): QueuedMessage[] {
  if (!runId) return [];
  const queue = queues().get(runId) ?? [];
  queues().delete(runId);
  return queue;
}

/** Withdraw one queued message before the agent takes it; false when it was already delivered. */
export function removeQueuedMessage(conversationId: string, id: string): boolean {
  for (const [runId, queue] of queues()) {
    const index = queue.findIndex(item => item.id === id && item.conversationId === conversationId);
    if (index < 0) continue;
    const rest = queue.filter((_, position) => position !== index);
    if (rest.length) queues().set(runId, rest); else queues().delete(runId);
    return true;
  }
  return false;
}

/**
 * After a run ends, the chat claims what it did not deliver. Refused while a run
 * of this conversation is still running, so the loop and the chat never both
 * take the same message.
 */
export function claimLeftovers(conversationId: string): { items: QueuedMessage[]; runStatus: string | null } {
  const items = queuedMessages(conversationId);
  if (items.some(item => getRun(item.runId)?.status === "running")) throw new Error("The agent is still running; it takes queued messages at its next step.");
  for (const item of items) removeQueuedMessage(conversationId, item.id);
  const last = items.at(-1);
  return { items, runStatus: last ? getRun(last.runId)?.status ?? null : null };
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
  if (!run || run.conversation_id !== conversationId || run.status !== "running") throw new Error("The agent is no longer running.");
  const step = steps().get(runId);
  if (!step || !step.interruptible || step.controller.signal.aborted || !hasQueuedMessages(runId)) return false;
  step.controller.abort(Object.assign(new Error(INTERRUPTED_BY_USER), { name: "AbortError", interrupted: true }));
  log("info", "steering.interrupt", { runId, queued: queues().get(runId)?.length ?? 0 });
  return true;
}
