import https from "node:https";
import { maskKnownSecrets } from "../security/secretValues";

export type TelegramUpdate = {
  update_id: number;
  callback_query?: {
    id: string; from: { id: number; is_bot: boolean }; data?: string;
    message?: { message_id: number; chat: { id: number; type: string }; date: number };
  };
  message?: {
    message_id?: number; date: number; text?: string; chat: { id: number; type: string }; from?: { id: number; is_bot: boolean };
    forward_origin?: unknown; via_bot?: unknown; sender_chat?: unknown; business_connection_id?: string;
  };
};
export class TelegramError extends Error {
  readonly retrySeconds: number;
  constructor(message: string, retrySeconds = 5) { super(message); this.retrySeconds = retrySeconds; }
}

export function validToken(token: unknown): token is string {
  return typeof token === "string" && /^\d{5,20}:[A-Za-z0-9_-]{20,128}$/.test(token);
}

type Method = "getMe" | "getWebhookInfo" | "getUpdates" | "sendMessage" | "editMessageText" | "sendRichMessage" | "sendChatAction" | "answerCallbackQuery";

// A bot token is part of the path. Keep it out of Next's fetch traces and never follow a redirect.
function post(token: string, method: Method, data: object, signal: AbortSignal) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = https.request({
      hostname: "api.telegram.org", path: "/bot" + token + "/" + method, method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(method === "getUpdates" ? 35000 : 12000)]),
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("error", reject);
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 2000000) response.destroy(new Error("Response too long."));
      });
      response.on("end", () => resolve({ status: response.statusCode || 0, body }));
    });
    request.on("error", reject);
    request.end(JSON.stringify(data));
  });
}

class RichMessageRejected extends TelegramError {}

async function call<T>(token: string, method: Method, data: object, signal: AbortSignal): Promise<T> {
  if (!validToken(token)) throw new TelegramError("Enter the bot token from @BotFather.");
  try {
    const response = await post(token, method, data, signal);
    if (method === "sendRichMessage" && (response.status === 400 || response.status === 404) && JSON.parse(response.body)?.ok === false) {
      throw new RichMessageRejected("Telegram rejected the rich message.");
    }
    if (response.status === 401 || response.status === 404) throw new TelegramError("Telegram rejected the token. Check it in @BotFather.", 60);
    if (response.status === 409) throw new TelegramError("Another service is using this bot. Use a dedicated bot for Relay.", 60);
    const result = JSON.parse(response.body);
    if (response.status === 429) {
      const after = Number(result?.parameters?.retry_after);
      throw new TelegramError("Telegram is rate limiting this bot.", Number.isFinite(after) ? Math.max(1, after) : 30);
    }
    if (response.status === 400 && method === "sendMessage" && result?.ok === false && "entities" in data) {
      // Only a definitive rejection can be retried without risking a duplicate message.
      const plain = { ...data };
      delete plain.entities;
      return call<T>(token, method, plain, signal);
    }
    if (response.status === 200 && result?.ok === true) return result.result;
  } catch (error) {
    if (error instanceof TelegramError) throw error;
  }
  throw new TelegramError("Could not reach the Telegram bot. Check the connection and bot settings.");
}

export async function inspectBot(token: string, signal: AbortSignal) {
  const bot = await call<{ is_bot: boolean; username: string }>(token, "getMe", {}, signal);
  if (!bot?.is_bot || !/^[a-zA-Z0-9_]{3,64}$/.test(bot.username || "")) throw new TelegramError("Telegram did not identify this bot.");
  const webhook = await call<{ url: string }>(token, "getWebhookInfo", {}, signal);
  if (webhook?.url !== "") throw new TelegramError("This bot already has a webhook. Create a dedicated bot in @BotFather.");
  return bot.username;
}

export async function pollTelegram(token: string, offset: number, timeout: number, signal: AbortSignal) {
  const updates = await call<TelegramUpdate[]>(token, "getUpdates", { offset, timeout, allowed_updates: ["message", "callback_query"], limit: 20 }, signal);
  if (!Array.isArray(updates)) throw new TelegramError("Unexpected update from Telegram.");
  return updates;
}

export const safeTelegramText = (text: string, token: string) => maskKnownSecrets(text.replaceAll(token, "[redacted]"));

export function telegramParts(text: string, token: string) {
  const safe = safeTelegramText(text, token).trim();
  const parts: string[] = [];
  for (let at = 0; at < safe.length;) {
    let end = Math.min(safe.length, at + 3800);
    if (end < safe.length) {
      const line = safe.lastIndexOf("\n", end - 1);
      if (line > at + 2000) end = line + 1;
      if (/[\uD800-\uDBFF]/.test(safe[end - 1])) end--;
    }
    const part = safe.slice(at, end);
    if (part.trim()) parts.push(part);
    at = end;
  }
  return parts;
}

export type TelegramButton = { text: string; callback_data: string };
export type TelegramEntity = {
  type: "bold" | "italic" | "strikethrough" | "code" | "pre" | "text_link";
  offset: number; length: number; url?: string;
};
export type TelegramText = { text: string; entities?: TelegramEntity[] };

export async function sendTelegram(token: string, chatId: number, message: string | TelegramText, signal: AbortSignal, buttons?: TelegramButton[][]) {
  const { text, entities } = typeof message === "string" ? { text: message } : message;
  const safe = safeTelegramText(text, token);
  const result = await call<{ message_id: number }>(token, "sendMessage", {
    chat_id: chatId, text: safe, link_preview_options: { is_disabled: true },
    ...(entities?.length && text === safe && { entities }),
    ...(buttons && { reply_markup: { inline_keyboard: buttons } }),
  }, signal);
  return result.message_id;
}

// Fall back only after a negative acknowledgement. A timeout may already have delivered the message.
export async function sendTeamUpdate(token: string, chatId: number, text: string, signal: AbortSignal, messageId?: number) {
  const data = { chat_id: chatId, text: safeTelegramText(text, token), link_preview_options: { is_disabled: true } };
  const result = await call<{ message_id: number }>(token, messageId ? "editMessageText" : "sendMessage", {
    ...data, ...(messageId ? { message_id: messageId } : { disable_notification: true }),
  }, signal);
  return result.message_id;
}

export async function sendRichTelegram(token: string, chatId: number, html: string, signal: AbortSignal) {
  if (safeTelegramText(html, token) !== html) return false;
  try {
    await call(token, "sendRichMessage", { chat_id: chatId, rich_message: { html, skip_entity_detection: true } }, signal);
    return true;
  } catch (error) {
    if (error instanceof RichMessageRejected) return false;
    throw error;
  }
}

export async function sendTyping(token: string, chatId: number, signal: AbortSignal) {
  await call(token, "sendChatAction", { chat_id: chatId, action: "typing" }, signal);
}

export async function acknowledgeButton(token: string, id: string, text: string, signal: AbortSignal) {
  await call(token, "answerCallbackQuery", { callback_query_id: id, text }, signal);
}
