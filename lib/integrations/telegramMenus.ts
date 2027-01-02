import { randomBytes } from "node:crypto";
import type { TelegramLink } from "../storage/telegramLink";
import { acknowledgeButton, safeTelegramText, sendTeamUpdate, sendTelegram, type TelegramUpdate } from "./telegramApi";
import { replyToQuestion, type telegramQuestion } from "./telegramChat";
import { answerApproval, approvalCard, telegramApprovals } from "./telegramApprovals";
import { applyModelPick, modelMenu, thinkingMenu, type ModelMenu } from "./telegramModels";
import { proposalCard, type TelegramDraft } from "./telegramRouting";

type Menu = { messageId: number; keys: string[] } & (
  | { kind: "models"; agentId: string; rows: ModelMenu["rows"]; expires: number }
  | { kind: "question"; id: string }
  | { kind: "route"; draft: TelegramDraft; expires: number }
);
type ApprovalMenu = { messageId: number; keys: string[]; runId: string; text: string };
export type MenuSession = { link: TelegramLink; controller: AbortController; menu?: Menu; approvals?: Map<string, ApprovalMenu> };

// Telegram can return arbitrary callback data. Only keys issued for this private message have a meaning.
async function keyboard(session: MenuSession, text: string, labels: string[]) {
  const { link, controller } = session;
  const keys = labels.map(() => randomBytes(16).toString("hex"));
  const buttons = labels.map((label, index) => [{ text: safeTelegramText(label, link.token), callback_data: keys[index] }]);
  const messageId = await sendTelegram(link.token, link.chatId, text, controller.signal, buttons);
  return { messageId, keys };
}

const catalogError = "Could not read the model settings. Check Connections in Relay.";

function closeChoice(session: MenuSession, menu: Menu, notice: string) {
  const { link, controller } = session;
  delete session.menu;
  void sendTeamUpdate(link.token, link.chatId, notice, controller.signal, menu.messageId).catch(() => {});
}

export async function showRoute(session: MenuSession, draft: TelegramDraft, expires = Date.now() + 600000) {
  const card = proposalCard(draft);
  const sent = await keyboard(session, card.text, card.labels);
  if (session.menu?.kind === "route") closeChoice(session, session.menu, "Nová nabídka je níže.");
  session.menu = { ...sent, kind: "route", draft, expires };
}

export function expireRoute(session: MenuSession) {
  const { menu } = session;
  if (menu?.kind === "route" && Date.now() >= menu.expires) {
    closeChoice(session, menu, "Nabídka vypršela. Úkol se nespustil. Pošli zadání znovu.");
  }
}

export function cancelRoute(session: MenuSession) {
  if (session.menu?.kind === "route") closeChoice(session, session.menu, "Zrušeno. Úkol se nespustil.");
}

// Remove spent buttons on a best-effort basis. Access always depends on the live server request.
function closeCard(session: MenuSession, id: string, notice: string) {
  const card = session.approvals?.get(id);
  if (!card) return;
  session.approvals!.delete(id);
  const { link, controller } = session;
  void sendTeamUpdate(link.token, link.chatId, notice + "\n\n" + card.text, controller.signal, card.messageId).catch(() => {});
}

// A scheduled task or several teammates can ask while the chat has a question or a model menu open.
export async function showApprovals(session: MenuSession, repeat = false) {
  const { link, controller } = session;
  const cards = session.approvals ??= new Map<string, ApprovalMenu>();
  const live = telegramApprovals(link);
  for (const id of cards.keys()) if (!live.some(item => item.request.id === id)) closeCard(session, id, "Request closed.");
  for (const item of live) {
    const { id, runId } = item.request;
    if (!repeat && cards.has(id)) continue;
    const { parts, labels } = approvalCard(item, link.token);
    for (const part of parts.slice(0, -1)) await sendTelegram(link.token, link.chatId, part, controller.signal);
    const text = parts.at(-1)!;
    const sent = await keyboard(session, text, labels);
    closeCard(session, id, "Replaced by a newer request.");
    cards.set(id, { ...sent, runId, text });
  }
  return { any: live.length > 0, direct: live.some(item => item.schedule === undefined) };
}

function decideFromButton(session: MenuSession, messageId: number, key?: string) {
  for (const [id, card] of session.approvals ?? []) {
    if (card.messageId !== messageId || !key) continue;
    const index = card.keys.indexOf(key);
    if (index < 0) return;
    const accepted = answerApproval(session.link, id, card.runId, index === 1);
    const notice = accepted ? (index === 1 ? "Approved." : "Declined.") : "Request closed or changed.";
    closeCard(session, id, notice);
    return notice;
  }
}

async function showModelRows(session: MenuSession, menu: ModelMenu) {
  const { link, controller } = session;
  delete session.menu;
  if (!menu.rows.length) {
    await sendTelegram(link.token, link.chatId, menu.text, controller.signal);
    return;
  }
  const sent = await keyboard(session, menu.text, menu.rows.map(row => row.label));
  session.menu = { ...sent, kind: "models", agentId: link.agentId, rows: menu.rows, expires: Date.now() + 600000 };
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
  if (menu?.kind === "route" && index >= 0 && Date.now() < menu.expires && !link.commandId) {
    const accept = index === 0;
    const label = proposalCard(menu.draft).labels[index];
    delete session.menu;
    save();
    void acknowledgeButton(link.token, query.id, safeTelegramText(label, link.token), controller.signal).catch(() => {});
    if (index === 2) {
      closeChoice(session, menu, "Zrušeno. Úkol se nespustil.");
      return;
    }
    return { draft: menu.draft, accept, messageId: menu.messageId };
  }
  expireRoute(session);
  let notice = decideFromButton(session, message.message_id, query.data) ?? "That choice has expired. Open the menu again or use /status.";
  let next: ModelMenu | undefined;
  let confirm = false;
  if (menu && index >= 0) {
    delete session.menu;
    if (menu.kind === "models" && Date.now() < menu.expires && link.agentId === menu.agentId) {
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
