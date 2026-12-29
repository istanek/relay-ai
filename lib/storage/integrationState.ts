import { createConversation, getConversation, getRun, hasRunningRun, listMessages } from "./db";

/** Replacing credentials or a session would interrupt the agent using it. */
export function integrationBusy() {
  return hasRunningRun();
}

/** A remote chat starts fresh. A deleted or reassigned conversation is never followed to a different bot. */
export function telegramConversation(id: string | undefined, username: string, agentId: string, agentName: string) {
  const prior = id && getConversation(id);
  if (prior && prior.bot_id === agentId) return prior.id;
  return createConversation("Telegram · @" + username + " · " + agentName, agentId).id;
}

export function integrationRun(conversationId: string, runId: string) {
  const run = getRun(runId);
  return run?.conversation_id === conversationId ? run : null;
}

export function integrationMessages(conversationId: string) {
  return listMessages(conversationId);
}
