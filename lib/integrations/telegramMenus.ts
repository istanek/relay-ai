import { randomBytes } from "node:crypto";
import type { TelegramLink } from "../storage/telegramLink";
import { acknowledgeButton, safeTelegramText, sendTelegram, type TelegramUpdate } from "./telegramApi";
import { selectedAgentId, selectAgent, telegramAgents } from "./telegramAgents";
import { replyToQuestion, type telegramQuestion } from "./telegramChat";
import { applyModelPick, modelMenu, thinkingMenu, type ModelMenu } from "./telegramModels";

type Menu = { messageId: number; keys: string[] } & (
  | { kind: "agents"; ids: string[]; expires: number }
  | { kind: "models"; agentId: string; rows: ModelMenu["rows"]; expires: number }
  | { kind: "question"; id: string }
);
export type MenuSession = { link: TelegramLink; controller: AbortController; menu?: Menu };

// Telegram can return arbitrary callback data. Only keys issued for this private message have a meaning.
async function keyboard(session: MenuSession, text: string, labels: string[]) {
  const { link, controller } = session;
  const keys = labels.map(() => randomBytes(16).toString("hex"));
  const buttons = labels.map((label, index) => [{ text: safeTelegramText(label, link.token), callback_data: keys[index] }]);
  const messageId = await sendTelegram(link.token, link.chatId, text, controller.signal, buttons);
  return { messageId, keys };
}

export async function showAgents(session: MenuSession) {
  const selected = selectedAgentId(session.link), roster = telegramAgents();
  const rows = roster.map(agent => (selected === agent.id ? "✓ " : "") + agent.name);
  const sent = await keyboard(session, "Choose a Relay agent. Each keeps a separate chat.", rows);
  session.menu = { ...sent, kind: "agents", ids: roster.map(agent => agent.id), expires: Date.now() + 600000 };
}

const catalogError = "Could not read the model settings. Check Connections in Relay.";

async function showModelRows(session: MenuSession, menu: ModelMenu) {
  const { link, controller } = session;
  delete session.menu;
  if (!menu.rows.length) {
    await sendTelegram(link.token, link.chatId, menu.text, controller.signal);
    return;
  }
  const sent = await keyboard(session, menu.text, menu.rows.map(row => row.label));
  session.menu = { ...sent, kind: "models", agentId: selectedAgentId(link), rows: menu.rows, expires: Date.now() + 600000 };
}

export async function showModelSettings(session: MenuSession, command: string) {
  const result = command === "/thinking" ? thinkingMenu(session.link) : modelMenu(session.link, command.slice(6).trim().slice(0, 128));
  return showModelRows(session, await result.catch(() => ({ text: catalogError, rows: [] })));
}

export async function showQuestion(session: MenuSession, question: NonNullable<ReturnType<typeof telegramQuestion>>, repeat = false) {
  if (!repeat && session.menu?.kind === "question" && session.menu.id === question.id) return;
  const choices = question.options.map((text, i) => (i + 1) + ". " + text);
  const text = [question.question, ...choices, "Choose an option or type your own answer."].join("\n");
  const sent = await keyboard(session, text, choices);
  session.menu = { ...sent, kind: "question", id: question.id };
}

export function answerFromText(session: MenuSession, text: string, messageId?: number) {
  const { link, menu } = session;
  if (!link.commandId || menu?.kind !== "question" || text.startsWith("/") || text.includes(link.token)) return false;
  // A message sent while the model was still working must not become an answer on the next poll.
  if (!messageId || !Number.isSafeInteger(messageId) || messageId <= menu.messageId) return false;
  if (!replyToQuestion(link, menu.id, text)) return false;
  delete session.menu;
  return true;
}

export async function pressButton(session: MenuSession, query: NonNullable<TelegramUpdate["callback_query"]>, save: () => void) {
  const { link, menu, controller } = session, message = query.message;
  if (!query.id || query.from?.is_bot !== false || query.from.id !== link.chatId ||
    message?.chat?.type !== "private" || message.chat.id !== link.chatId || !Number.isSafeInteger(message.message_id)) return;
  const index = menu && message.message_id === menu.messageId ? menu.keys.indexOf(query.data ?? "") : -1;
  let notice = "That choice has expired. Open the menu again or use /status.";
  let next: ModelMenu | undefined;
  let confirm = false;
  if (menu && index >= 0) {
    delete session.menu;
    if (menu.kind === "agents" && Date.now() < menu.expires) {
      notice = selectAgent(link, menu.ids[index]);
      confirm = true;
    } else if (menu.kind === "models" && Date.now() < menu.expires && selectedAgentId(link) === menu.agentId) {
      const result = await applyModelPick(link, menu.rows[index].pick).catch(() => catalogError);
      if (typeof result === "string") {
        notice = result;
        confirm = true;
      } else {
        notice = "Models";
        next = result;
      }
    } else if (menu.kind === "question" && replyToQuestion(link, menu.id, index)) {
      notice = "Answer received.";
    }
  }
  save();
  // An expired Telegram notification must not prevent a committed selection from being shown.
  await acknowledgeButton(link.token, query.id, safeTelegramText(notice, link.token).slice(0, 190), controller.signal).catch(() => {});
  if (next) return showModelRows(session, next);
  if (confirm) await sendTelegram(link.token, link.chatId, notice, controller.signal);
}
