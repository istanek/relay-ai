import { pendingQuestion, answerQuestion } from "../agent/userQuestions";
import { currentAgent } from "./telegramAgents";
import { modelSummary, telegramSelection } from "./telegramModels";
import { runAnswer } from "../agent/execution";
import { sendToChat } from "../agent/queuedContinuations";
import { runClosedSignal, stopRun } from "../agent/runs";
import { getUserCommand } from "../agent/userCommands";
import { integrationMessages, integrationRun, telegramConversation } from "../storage/integrationState";
import type { TelegramLink } from "../storage/telegramLink";
import type { TelegramUpdate } from "./telegramApi";

export const telegramHelp = [
  "/agent · Choose an agent", "/model · Choose a model", "/thinking · Change reasoning depth",
  "/new · Start a fresh chat", "/status · Check progress", "/stop · Cancel the task",
].join("\n");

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
function linkedRun(link: TelegramLink) {
  if (!link.commandId?.startsWith("telegram_" + link.id + "_") || !link.conversationId) return null;
  const command = getUserCommand(link.commandId);
  if (!command?.run_id || command.kind !== "chat" || command.conversation_id !== link.conversationId) return null;
  return integrationRun(link.conversationId, command.run_id);
}

export function telegramRunClosed(link: TelegramLink) {
  const run = linkedRun(link);
  return run?.status === "running" ? runClosedSignal(run.id) : undefined;
}

export function telegramQuestion(link: TelegramLink) {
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
  if (!answer.trim()) return "There is no final text answer. Check Relay on the desktop.";
  return run.status === "needs_review" ? "Needs review\n\n" + answer : answer;
}

export async function handleTelegramText(link: TelegramLink, text: string, updateId: number, checkpoint: () => void) {
  if (text === "/help" || text === "/start") return telegramHelp;
  if (text === "/status") {
    if (!link.commandId) return "Current agent: " + (currentAgent(link)?.name ?? "unavailable") + "\n" + modelSummary(link) + "\nUse /agent to switch.";
    return linkedRun(link)?.status === "running" ? "Working. Check the desktop for any approval requests." : "Sending the result.";
  }
  if (text === "/stop") {
    const run = linkedRun(link);
    if (run?.status !== "running") return "No Telegram task is running.";
    try { stopRun(run.id); return "Stop requested."; }
    catch { return "Could not stop the task. Check the desktop."; }
  }
  if (link.commandId) return "A task is already in progress. This message was not queued. Use /status or /stop.";
  const agent = currentAgent(link);
  if (!agent) return "This agent is unavailable. Choose another with /agent.";
  if (text === "/new") {
    delete link.conversationId;
    return "Your next message starts a new chat with " + agent.name + ".";
  }
  if (text.startsWith("/")) return telegramHelp;
  if (text.includes(link.token)) return "That message contains the bot token. Revoke it in @BotFather and pair again.";

  const selection = telegramSelection(link);
  if (selection === null) return "This model or connection is unavailable. Use /model to choose another.";
  link.conversationId = telegramConversation(link.conversationId, link.username, agent.id, agent.name);
  link.commandId = "telegram_" + link.id + "_" + updateId;
  // Save before admission. A crash or retry must never run the same instruction twice.
  checkpoint();
  let accepted = false;
  try {
    const response = await sendToChat({
      conversationId: link.conversationId, commandId: link.commandId, message: { content: text }, keepCurrentBot: true,
    }, selection);
    accepted = response?.ok === true;
  } catch { /* A committed command still belongs to Relay even if its response was interrupted. */ }
  if (accepted || linkedRun(link)) return null;
  delete link.commandId;
  return "Relay could not start this task. Check the model, workspace and active chats on the desktop.";
}
