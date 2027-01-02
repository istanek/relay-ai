import { pendingQuestion, answerQuestion } from "../agent/userQuestions";
import { currentAgent } from "./telegramAgents";
import { modelSummary } from "./telegramModels";
import { runAnswer } from "../agent/execution";
import { sendToChat } from "../agent/queuedContinuations";
import { runClosedSignal, stopRun } from "../agent/runs";
import { getUserCommand } from "../agent/userCommands";
import { integrationMessages, integrationRun, telegramDelegates, telegramScheduledRuns } from "../storage/integrationState";
import { telegramDestination, type TelegramDraft } from "./telegramRouting";
import { telegramTeam } from "./telegramTeam";
import type { TelegramLink } from "../storage/telegramLink";
import type { TelegramUpdate } from "./telegramApi";
import { inlineTelegramFile, telegramFiles } from "./telegramFiles";

export const telegramHelp = "/new · Start a fresh chat\n/model · Choose a model or thinking level\n/status · Show pending requests\n/stop · Stop the chat task";

export function privateMessage(update: TelegramUpdate, since: number, now: number) {
  const msg = update.message;
  if (msg?.chat?.type !== "private" || !Number.isSafeInteger(msg.chat.id) || msg.chat.id <= 0 ||
    msg.from?.id !== msg.chat.id || msg.from.is_bot !== false || msg.forward_origin || msg.sender_chat || msg.via_bot ||
    msg.business_connection_id || typeof msg.text !== "string" || !Number.isSafeInteger(msg.date) ||
    msg.date < Math.max(since, now - 600) || msg.date > now + 60) return null;
  const text = msg.text.trim();
  return text ? { chatId: msg.chat.id, text } : null;
}

// A desktop task in the same conversation is never a Telegram task.
export function linkedRun(link: TelegramLink) {
  const conversationId = link.routed?.conversationId ?? link.conversationId;
  if (!link.commandId?.startsWith("telegram_" + link.id + "_") || !conversationId) return null;
  const command = getUserCommand(link.commandId);
  if (!command?.run_id || command.kind !== "chat" || command.conversation_id !== conversationId) return null;
  return integrationRun(conversationId, command.run_id);
}

export function telegramRunClosed(link: TelegramLink) {
  const run = linkedRun(link);
  return run?.status === "running" ? runClosedSignal(run.id) : undefined;
}

export function telegramPromptRuns(link: TelegramLink) {
  const run = linkedRun(link);
  const direct = run?.status === "running" && run.cancel_requested == null ? [run] : [];
  return [...direct, ...telegramScheduledRuns(link)].flatMap(root =>
    [root, ...telegramDelegates(root.id)].map(item => ({
      id: item.id, conversationId: item.conversation_id, delegated: item.id !== root.id,
      schedule: "task" in root ? root.name : undefined,
    })));
}

export function telegramQuestion(link: TelegramLink) {
  // Only an interactive owner can ask_user. The scheduler and its workers use approval cards.
  const run = linkedRun(link);
  return run?.status === "running" ? pendingQuestion(run.conversation_id, run.id) : undefined;
}

export function replyToQuestion(link: TelegramLink, id: string, answer: string | number) {
  const question = telegramQuestion(link);
  return Boolean(question && question.id === id && answerQuestion(question.conversationId, question.runId, id, answer));
}

export function telegramAnswer(link: TelegramLink) {
  const run = linkedRun(link);
  if (!run) return "This task is unavailable. Check Relay on the desktop before retrying.";
  if (run.status === "running") return null;
  if (run.status === "stopped") return "Task stopped.";
  if (run.status !== "completed" && run.status !== "needs_review") return "Task did not finish. Check Relay on the desktop.";
  const answer = runAnswer(integrationMessages(run.conversation_id), run.id);
  const files = telegramFiles(run);
  const inline = inlineTelegramFile(answer);
  if (inline && !files.some(file => file.mime === inline.mime)) files.push(inline);
  const text = inline ? "" : answer.trim() ? answer : files.length ? "" : "There is no final text answer. Check Relay on the desktop.";
  return { text: run.status === "needs_review" ? "Needs review\n\n" + text : text, files };
}

export function handleTelegramText(link: TelegramLink, text: string, team?: string) {
  if (text === "/help" || text === "/start") return telegramHelp;
  if (text === "/status") {
    if (!link.commandId) return "Current agent: " + (currentAgent(link)?.name ?? "unavailable") + "\n" + modelSummary(link);
    return linkedRun(link)?.status === "running" ? team || "Working." : "Sending the result.";
  }
  if (text === "/stop") {
    const run = linkedRun(link);
    if (run?.status !== "running") return "No Telegram task is running.";
    try { stopRun(run.id); return "Stop requested."; }
    catch { return "Could not stop the task. Check the desktop."; }
  }
  if (link.commandId) return "A task is already in progress. This message was not queued. Use /status or /stop.";
  const agent = currentAgent(link);
  if (!agent) return "This agent is unavailable. Check Relay on the desktop.";
  if (text === "/new") {
    delete link.conversationId;
    return "Your next message starts a new chat with " + agent.name + ".";
  }
  if (text.startsWith("/")) return telegramHelp;
  if (text.includes(link.token)) return "That message contains the bot token. Revoke it in @BotFather and pair again.";
}

export async function sendTelegramDraft(link: TelegramLink, draft: TelegramDraft, signal: AbortSignal,
  checkpoint: (team: ReturnType<typeof telegramTeam>) => void, accept = false, messageId?: number) {
  signal.throwIfAborted();
  const previous = link.conversationId;
  let destination;
  try { destination = telegramDestination(link, draft, accept); }
  catch { return "Tým, chat nebo přístup se změnil. Úkol se nespustil. Pošli zadání znovu."; }
  const { conversationId, selection, options, coding, specialist } = destination;
  const team = telegramTeam(link, signal, coding ? "coding" : specialist ? "specialist" : "single", messageId);
  // Admission always uses the original update, even after a button press or a repeated /status.
  link.commandId = "telegram_" + link.id + "_" + draft.updateId;
  checkpoint(team);
  let accepted = false;
  try {
    const response = await sendToChat({
      conversationId, commandId: link.commandId, message: { content: draft.text }, ...options,
    }, selection, team.observe);
    accepted = response?.ok === true;
  } catch { /* A committed command still belongs to Relay even if its response was interrupted. */ }
  if (accepted || linkedRun(link)) return null;
  // An unsuccessful first admission must not bind subsequent messages to an empty coding chat.
  link.conversationId = previous;
  delete link.commandId;
  delete link.routed;
  return "Relay could not start this task. Check the model, workspace and active chats on the desktop.";
}
