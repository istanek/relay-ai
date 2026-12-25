import type { BotProfile } from "../team/botTypes";
import type { Conversation, EndpointModels } from "../types";
import type { BotActivity } from "./botActivity";

export type AgentRow = {
  model: string; connection: string; access: string; detail: string;
  state: "working" | "attention" | "waiting" | "ready"; status: string; tasks: string;
};
type Context = {
  bots: BotProfile[]; endpoints: EndpointModels[] | null; choice: { endpoint: string; model: string } | null;
  conversations: Conversation[]; activity: BotActivity | null;
};
const count = (number: number, thing: string) => `${number} ${thing}${number === 1 ? "" : "s"}`;

/** What the Agents page says about one agent: its model, what it may do and what it does now. */
export function agentRow(bot: BotProfile, { bots, endpoints, choice, conversations, activity }: Context): AgentRow {
  const own = Boolean(bot.endpoint && bot.model);
  const connection = endpoints?.find(endpoint => endpoint.id === bot.endpoint)?.label
    ?? (endpoints ? `${bot.endpoint} (unavailable)` : bot.endpoint);
  // A bot that was deleted can still be in another one's list.
  const teammates = bots.filter(item => item.id !== bot.id && bot.teammates.includes(item.id)).length;
  const computer = bot.computerAccess;
  const running = conversations.filter(chat => chat.running && (chat.bot_id || "spark") === bot.id).length;
  const state = !activity || activity.kind === "completed" ? "ready" : activity.kind;
  return {
    model: own ? bot.model : "App default", connection: own ? connection : choice?.model ?? "No model chosen",
    access: computer ? "Computer access" : bot.tools ? count(bot.tools.length, "selected tool") : "All tools",
    detail: computer ? computer.commands === "ask" ? "Commands always ask" : "Commands off"
      : bot.handoffs && teammates ? `Works with ${count(teammates, "agent")}` : "",
    state, status: state === "ready" ? "Ready" : activity!.label, tasks: running ? `${count(running, "task")} running` : "",
  };
}
