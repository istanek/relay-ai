import https from "node:https";
import { randomBytes } from "node:crypto";
import { typeSafeTransportFailure } from "../review/typeSafeTransport";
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

export type TelegramFile = { name: string; mime: string; bytes: Buffer };
type Upload = "sendPhoto" | "sendDocument" | "sendAnimation";

// Keep a separate socket pool for each Bot API route. Only address selection changes.
// The HTTP Host, TLS server name and certificate identity are always api.telegram.org.
const apiHost = "api.telegram.org";
function telegramAgent(address?: string) {
  const options: https.AgentOptions = { keepAlive: true, timeout: 5000, rejectUnauthorized: true };
  if (address) {
    options.family = 4;
    options.lookup = (_host, opts, done) => opts.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4);
  }
  return new https.Agent(options);
}
const routes = [telegramAgent("149.154.166.110"), telegramAgent("149.154.167.220"), telegramAgent()];
let preferred = routes[0];

// A bot token is part of the path. Keep it out of Next's fetch traces and never follow a redirect.
async function post(token: string, method: Method | Upload, data: object, signal: AbortSignal, boundary?: string) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(boundary ? 90000 : method === "getUpdates" ? 35000 : 12000)]);
  const payload = Buffer.isBuffer(data) ? data : JSON.stringify(data);
  const order = [preferred, ...routes.filter(route => route !== preferred)];
  for (const agent of order) {
    deadline.throwIfAborted();
    try {
      return await postOnce(agent, token, method, payload, deadline, boundary);
    } catch (error) {
      // Once TLS is up even a missing response can mean a successful send. Never replay it here.
      if (!(error instanceof ConnectFailure)) throw error;
      if (deadline.aborted || agent === order.at(-1)) throw error.cause;
    }
  }
  throw new TelegramError("No Telegram route available.");
}

class ConnectFailure extends Error {}

function postOnce(route: https.Agent, token: string, method: Method | Upload, payload: Buffer | string, deadline: AbortSignal, boundary?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    let connecting = false;
    const request = https.request({
      agent: route, hostname: apiHost, servername: apiHost, path: "/bot" + token + "/" + method, method: "POST",
      headers: { "content-type": boundary ? "multipart/form-data; boundary=" + boundary : "application/json" },
      signal: deadline,
    }, response => {
      connecting = false;
      preferred = route;
      let body = "";
      response.setEncoding("utf8");
      response.on("error", reject);
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 2000000) response.destroy(new Error("Response too long."));
      });
      response.on("end", () => resolve({ status: response.statusCode || 0, body }));
    });
    request.once("socket", socket => {
      if (request.reusedSocket) return;
      connecting = true;
      const timer = setTimeout(() => request.destroy(new Error("Telegram connect timeout.")), 3200);
      timer.unref();
      socket.once("secureConnect", () => { connecting = false; clearTimeout(timer); });
      request.once("close", () => clearTimeout(timer));
    });
    request.on("error", error => reject(connecting ? new ConnectFailure("Telegram connection failed.", { cause: error }) : error));
    request.end(payload);
  });
}

class RichMessageRejected extends TelegramError {}
export class TelegramThrottled extends TelegramError {}
class MediaRejected extends TelegramError {}

async function call<T>(token: string, method: Method | Upload, data: object, signal: AbortSignal, boundary?: string): Promise<T> {
  if (!validToken(token)) throw new TelegramError("Enter the bot token from @BotFather.");
  try {
    const response = await post(token, method, data, signal, boundary);
    if (method === "sendRichMessage" && (response.status === 400 || response.status === 404) && JSON.parse(response.body)?.ok === false) {
      throw new RichMessageRejected("Telegram rejected the rich message.");
    }
    if (response.status === 401 || response.status === 404) throw new TelegramError("Telegram rejected the token. Check it in @BotFather.", 60);
    if (response.status === 409) throw new TelegramError("Another service is using this bot. Use a dedicated bot for Relay.", 60);
    const result = JSON.parse(response.body);
    if (response.status === 429) {
      const after = Number(result?.parameters?.retry_after);
      throw new TelegramThrottled("Telegram is rate limiting this bot.", Number.isFinite(after) ? Math.max(1, after) : 30);
    }
    if (boundary && response.status === 400 && result?.ok === false) throw new MediaRejected("Telegram rejected the attachment.");
    if (response.status === 400 && method === "sendMessage" && result?.ok === false && "entities" in data) {
      // Only a definitive rejection can be retried without risking a duplicate message.
      const plain = { ...data };
      delete plain.entities;
      return call<T>(token, method, plain, signal);
    }
    if (response.status === 200 && result?.ok === true) return result.result;
  } catch (error) {
    if (error instanceof TelegramError) throw error;
    if (typeSafeTransportFailure(error).certificate) {
      throw new TelegramError("Relay could not verify the certificate for api.telegram.org. Check your network or VPN with your administrator.", 60);
    }
  }
  throw new TelegramError("Could not reach the Telegram bot. Check the connection and bot settings.");
}

export async function sendTelegramFile(token: string, chatId: number, file: TelegramFile, signal: AbortSignal) {
  const upload = (method: Upload) => {
    const field = method.slice(4).toLowerCase();
    const boundary = "relay-" + randomBytes(24).toString("hex");
    const name = file.name.replace(/["\\/\x00-\x1f\x7f]/g, "_");
    const header = [
      "--" + boundary, 'Content-Disposition: form-data; name="chat_id"', "", String(chatId),
      "--" + boundary, 'Content-Disposition: form-data; name="' + field + '"; filename="' + name + '"',
      "Content-Type: " + file.mime, "", "",
    ].join("\r\n");
    const body = Buffer.concat([Buffer.from(header), file.bytes, Buffer.from("\r\n--" + boundary + "--\r\n")]);
    return call(token, method, body, signal, boundary);
  };
  const photo = ["image/jpeg", "image/png", "image/webp"].includes(file.mime) && file.bytes.length <= 10_000_000;
  if (photo || file.mime === "image/gif") {
    try { await upload(photo ? "sendPhoto" : "sendAnimation"); return; }
    catch (error) { if (!(error instanceof MediaRejected)) throw error; }
  }
  await upload("sendDocument");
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
