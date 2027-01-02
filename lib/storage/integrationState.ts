import { createConversation, db, getConversation, getRun, hasRunningRun, listMessages, scheduleReceipts, scheduleOwners } from "./db";
import { taskTransaction } from "./taskSchema";
export { telegramScheduledRuns, telegramDelegates } from "./db";
import { commandStore } from "../agent/userCommands";
import { splitHandle } from "../prompt/observations";
import type { TelegramLink } from "./telegramLink";

/** Replacing credentials or a session would interrupt the agent using it. */
export function integrationBusy() {
  return hasRunningRun();
}

/** A remote chat starts fresh. A deleted or reassigned conversation is never followed to a different bot. */
export function telegramSource(link: TelegramLink) {
  const prior = link.conversationId && getConversation(link.conversationId);
  if (prior && prior.bot_id === link.agentId) return { id: prior.id, updated: prior.updated };
}

export function createTelegramChat(username: string, agent: { id: string; name: string }, bind: (id: string) => void) {
  return taskTransaction(db(), () => {
    const { id } = createConversation("Telegram · @" + username + " · " + agent.name, agent.id);
    bind(id);
    return id;
  });
}

export function integrationRun(conversationId: string, runId: string) {
  const run = getRun(runId);
  return run?.conversation_id === conversationId ? run : null;
}

export function integrationMessages(conversationId: string) {
  return listMessages(conversationId);
}

// Keep schedule ownership in the sealed link. A chat title, the schedule's name and the current
// conversation are never evidence of origin. Also recover older schedules on upgrading Relay.
export function rememberTelegramSchedules(link: TelegramLink, commandId?: string) {
  const prefix = "telegram_" + link.id + "_";
  if (commandId && !commandId.startsWith(prefix)) return false;
  commandStore();
  const owners = scheduleOwners();
  const saved = new Map((link.schedules ?? []).filter(task => owners.get(task.id) === task.owner).map(task => [task.id, task.owner]));
  const owner = commandId && commandId === link.commandId ? link.routed?.agentId ?? link.agentId : link.agentId;
  for (const row of scheduleReceipts(owner, prefix, commandId)) {
    try {
      const { status, approved, task } = JSON.parse(splitHandle(String(row.content)).content);
      if (status === "created" && approved === true && typeof task?.bot_id === "string" && owners.get(task.id) === task.bot_id) {
        saved.set(task.id, task.bot_id);
      }
    } catch { /* An incomplete receipt cannot link a task. */ }
  }
  const next = Array.from(saved, ([id, owner]) => ({ id, owner }));
  if (JSON.stringify(next) === JSON.stringify(link.schedules ?? [])) return false;
  link.schedules = next;
  return true;
}
