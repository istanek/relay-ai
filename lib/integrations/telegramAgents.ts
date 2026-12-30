import { bots } from "../team/bots";
import type { TelegramLink } from "../storage/telegramLink";

export function currentAgent(link: Pick<TelegramLink, "agentId">) {
  return bots().find(agent => agent.id === link.agentId);
}
