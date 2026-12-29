import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { integrationBusy } from "../storage/integrationState";
import { canSaveTelegramLink, readTelegramLink, removeTelegramLink, saveTelegramLink } from "../storage/telegramLink";
import { handleTelegramText, privateMessage, telegramAnswer, telegramHelp, telegramQuestion, telegramRunClosed } from "./telegramChat";
import { inspectBot, pollTelegram, sendRichTelegram, sendTelegram, TelegramError, validToken, type TelegramText, type TelegramUpdate } from "./telegramApi";
import { telegramDelivery } from "./telegramFormat";
import { answerFromText, pressButton, showAgents, showModelSettings, showQuestion, type MenuSession } from "./telegramMenus";
import { currentAgent } from "./telegramAgents";
import { startTyping, updatesOrCompletion } from "./telegramActivity";
import { isPortableFixer } from "./portableFixer";

type Session = MenuSession & {
  persistent: boolean;
  typing?: AbortController;
  pairing?: { code: string; expires: number }; error?: string;
};
type Gateway = { expired?: boolean; started?: boolean; session?: Session; connecting?: AbortController; error?: string };
const host = globalThis as typeof globalThis & { __relayTelegram?: Gateway };
const gateway = (): Gateway => host.__relayTelegram ??= {};
const now = () => Math.floor(Date.now() / 1000);

function checkpoint(session: Session) {
  session.controller.signal.throwIfAborted();
  if (session.persistent && !session.pairing) saveTelegramLink(session.link);
}

function reply(session: Session, text: string | TelegramText) {
  const { token, chatId } = session.link;
  return sendTelegram(token, chatId, text, session.controller.signal);
}

function stopTyping(session: Session) {
  session.typing?.abort();
  delete session.typing;
}

async function receive(session: Session, update: TelegramUpdate) {
  const { link, pairing } = session;
  session.controller.signal.throwIfAborted();
  if (!Number.isSafeInteger(update.update_id) || update.update_id < link.offset) return;
  link.offset = update.update_id + 1;
  if (update.callback_query && !pairing) return pressButton(session, update.callback_query, () => checkpoint(session));
  const message = privateMessage(update, link.since, now());
  if (!message) return;
  if (pairing) {
    if (Date.now() >= pairing.expires || message.text !== "/start " + pairing.code) return;
    link.chatId = message.chatId;
    link.since = update.message!.date;
    delete session.pairing;
    checkpoint(session);
    await reply(session, "Connected to Relay. " + telegramHelp);
    return;
  }
  if (message.chatId !== link.chatId) return;
  if (!link.commandId && (message.text === "/agent" || message.text === "/agents")) {
    checkpoint(session);
    return showAgents(session);
  }
  if (!link.commandId && (message.text === "/thinking" || /^\/model(?:\s|$)/.test(message.text))) {
    checkpoint(session);
    return showModelSettings(session, message.text);
  }
  if (message.text === "/status" && link.commandId) {
    const question = telegramQuestion(link);
    if (question) {
      stopTyping(session);
      checkpoint(session);
      return showQuestion(session, question, true);
    }
  }
  if (answerFromText(session, message.text, update.message?.message_id)) {
    checkpoint(session);
    return;
  }
  const response = await handleTelegramText(link, message.text, update.update_id, () => {
    checkpoint(session);
    session.typing ??= startTyping(link, session.controller.signal);
  });
  if (!link.commandId) stopTyping(session);
  if ((link.commandId || message.text === "/new") && session.menu?.kind !== "question") delete session.menu;
  checkpoint(session);
  if (response) await reply(session, response);
}

async function deliverAnswer(session: Session) {
  const { link, controller } = session;
  const answer = link.commandId ? telegramAnswer(link) : undefined;
  if (answer === null) {
    const question = telegramQuestion(link);
    if (question) {
      stopTyping(session);
      return showQuestion(session, question);
    }
    session.typing ??= startTyping(link, controller.signal);
    return;
  }
  stopTyping(session);
  if (!answer) return;
  delete session.menu;
  const { parts, html } = telegramDelivery(answer, link.token);
  const sent = !link.delivered && html && await sendRichTelegram(link.token, link.chatId, html, controller.signal);
  for (let index = link.delivered ?? 0; !sent && index < parts.length; index++) {
    if (index) await sleep(1050, undefined, { signal: controller.signal, ref: false });
    await reply(session, parts[index]);
    link.delivered = index + 1;
    checkpoint(session);
  }
  delete link.commandId;
  delete link.delivered;
  checkpoint(session);
}

async function listen(session: Session) {
  const { controller: { signal }, link } = session;
  while (!signal.aborted) {
    if (session.pairing && Date.now() >= session.pairing.expires) {
      gateway().session = undefined;
      gateway().expired = true;
      return;
    }
    try {
      await deliverAnswer(session);
      signal.throwIfAborted();
      const timeout = link.commandId ? 2 : session.pairing ? 5 : 20;
      const closed = link.commandId ? telegramRunClosed(link) : undefined;
      const poll = pollTelegram(link.token, link.offset, timeout, signal);
      const updates = closed ? await updatesOrCompletion(poll, closed, () => deliverAnswer(session)) : await poll;
      for (const update of updates) await receive(session, update);
      session.error = undefined;
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof TelegramError)) {
        stopTyping(session);
        gateway().error = "Telegram paused. Disconnect and pair again to recover.";
        gateway().session = undefined;
        return;
      }
      session.error = error.message;
      await sleep(error.retrySeconds * 1000, undefined, { signal, ref: false }).catch(() => {});
    }
  }
}

function launch(session: Session) {
  gateway().session = session;
  gateway().error = undefined;
  void listen(session);
}

export function startTelegram() {
  const state = gateway();
  if (state.started || isPortableFixer()) return;
  state.started = true;
  try {
    const link = readTelegramLink();
    if (!link) return;
    if (!validToken(link.token)) throw new Error("Invalid link.");
    launch({ link, controller: new AbortController(), persistent: true });
  } catch { state.error = "Could not open the saved Telegram link. Restart or disconnect to pair again."; }
}

function status() {
  const { session, error, connecting } = gateway();
  return {
    state: session ? session.pairing ? "pairing" : "connected" : connecting ? "checking" : "disconnected",
    expired: gateway().expired, username: session?.link.username, expires: session?.pairing?.expires, working: Boolean(session?.link.commandId),
    agent: session?.link.chatId ? currentAgent(session.link)?.name : undefined,
    account: session?.link.chatId ? "••••" + String(session.link.chatId).slice(-4) : undefined,
    persistent: session?.persistent ?? canSaveTelegramLink(), error: error || session?.error,
  };
}

async function pair(token: string) {
  const state = gateway();
  if (state.session || state.connecting || state.error) throw new TelegramError("Disconnect the existing link first.");
  if (integrationBusy()) throw new TelegramError("Finish or stop active agents before pairing.");
  const controller = new AbortController();
  state.expired = false;
  state.connecting = controller;
  try {
    const username = await inspectBot(token, controller.signal);
    controller.signal.throwIfAborted();
    if (integrationBusy()) throw new TelegramError("Finish or stop active agents before pairing.");
    const pairing = { code: randomBytes(16).toString("base64url"), expires: Date.now() + 300000 };
    const link = { token, username, id: randomBytes(16).toString("hex"), since: now(), chatId: 0, offset: 0 };
    launch({ link, pairing, controller, persistent: canSaveTelegramLink() });
    return { ...status(), command: "/start " + pairing.code };
  } finally { if (state.connecting === controller) state.connecting = undefined; }
}

function disconnect() {
  const state = gateway();
  state.connecting?.abort();
  state.session?.controller.abort();
  state.session = state.connecting = undefined;
  state.error = "Polling stopped. Remove the saved link before restarting Relay.";
  removeTelegramLink();
  state.error = undefined;
  return status();
}

export async function telegramSettings(operation: unknown, token: unknown) {
  const headers = { "cache-control": "no-store" };
  if (isPortableFixer()) return Response.json({ error: "Telegram requires the desktop profile." }, { status: 403, headers });
  try {
    startTelegram();
    if (operation === "status") return Response.json(status(), { headers });
    if (operation === "disconnect") return Response.json(disconnect(), { headers });
    if (operation === "pair" && typeof token === "string") return Response.json(await pair(token.trim()), { headers });
    throw new TelegramError("Unknown Telegram action.");
  } catch (error) {
    const message = error instanceof TelegramError ? error.message : gateway().error || "Could not change Telegram settings.";
    return Response.json({ error: message }, { status: 400, headers });
  }
}
