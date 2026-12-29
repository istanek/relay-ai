import { bots } from "../team/bots";
import type { TelegramLink } from "../storage/telegramLink";

export const selectedAgentId = (link: TelegramLink) => link.agentId ?? "spark";

export function telegramAgents() {
  const roster = bots();
  return roster.map(({ id, name }) => ({
    id, name: roster.some(other => other.id !== id && other.name === name) ? name + " (" + id + ")" : name,
  }));
}

export function currentAgent(link: TelegramLink) {
  return telegramAgents().find(agent => agent.id === selectedAgentId(link));
}

// Keep only chats started by this link. A missing agent must never silently route a message to another one.
export function selectAgent(link: TelegramLink, id: string) {
  if (link.commandId) return "Finish or stop the current task first.";
  const roster = telegramAgents(), next = roster.find(agent => agent.id === id);
  if (!next) return "This agent is unavailable. Use /agent to choose again.";
  const previous = selectedAgentId(link);
  if (previous !== id) {
    const chats = (link.otherChats ?? []).filter(chat => roster.some(agent => agent.id === chat.agentId));
    link.otherChats = chats.filter(chat => chat.agentId !== id && chat.agentId !== previous);
    if (link.conversationId && roster.some(agent => agent.id === previous)) {
      link.otherChats.push({ agentId: previous, conversationId: link.conversationId });
    }
    link.agentId = id;
    link.conversationId = chats.find(chat => chat.agentId === id)?.conversationId;
  }
  return "Chatting with " + next.name + ". Use /new for a fresh chat.";
}
