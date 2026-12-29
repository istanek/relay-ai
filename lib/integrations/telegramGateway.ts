import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { integrationBusy } from "../storage/integrationState";
import { canSaveTelegramLink, readTelegramLinks, removeTelegramLink, saveTelegramLink, telegramBotId } from "../storage/telegramLink";
import { handleTelegramText, privateMessage, telegramAnswer, telegramHelp, telegramQuestion, telegramRunClosed } from "./telegramChat";
import { inspectBot, pollTelegram, sendRichTelegram, sendTelegram, TelegramError, validToken, type TelegramText, type TelegramUpdate } from "./telegramApi";
import { telegramDelivery } from "./telegramFormat";
import { answerFromText, pressButton, showModelSettings, showQuestion, type MenuSession } from "./telegramMenus";
import { currentAgent } from "./telegramAgents";
import { startTyping, updatesOrCompletion } from "./telegramActivity";
import { loadingNotice, localPreference, prepareLocalModel } from "./telegramLocalModels";
import { telegramTeam } from "./telegramTeam";
import { isPortableFixer } from "./portableFixer";

type Session = MenuSession & {
  persistent: boolean;
  typing?: AbortController;
  loading?: AbortController;
  pairing?: { code: string; expires: number }; error?: string;
};
type Gateway = { expired?: boolean; botId?: string; session?: Session; connecting?: AbortController; error?: string };
type Registry = { entries: Map<string, Gateway>; error?: string };
const host = globalThis as typeof globalThis & { __relayTelegram?: Registry };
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
  if (update.callback_query && !pairing && !session.loading) return pressButton(session, update.callback_query, () => checkpoint(session));
  const message = privateMessage(update, link.since, now());
  if (!message) return;
  if (pairing) {
    if (Date.now() >= pairing.expires || message.text !== "/start " + pairing.code) return;
    link.chatId = message.chatId;
    link.since = update.message!.date;
    delete session.pairing;
    checkpoint(session);
    await reply(session, "Connected to " + (currentAgent(link)?.name ?? "Relay") + ".\n\n" + telegramHelp);
    return;
  }
  if (message.chatId !== link.chatId) return;
  if (session.loading && !link.commandId) {
    checkpoint(session);
    if (message.text === "/stop") {
      session.loading.abort();
      stopTyping(session);
      return reply(session, "Message cancelled. The local server may finish loading.");
    }
    return reply(session, message.text === "/status" ? loadingNotice : "The model is loading. This message was not queued.");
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
  if (!link.commandId && !message.text.startsWith("/") && !message.text.includes(link.token) && localPreference(link) && currentAgent(link)) {
    // A cold start can take minutes. Keep polling this bot so /stop can withdraw the prompt.
    delete session.menu;
    checkpoint(session);
    const loading = session.loading = new AbortController();
    const signal = AbortSignal.any([loading.signal, session.controller.signal]);
    void prepareLocalModel(link, () => {
      session.typing ??= startTyping(link, signal);
      void reply(session, loadingNotice).catch(() => {});
    }, signal).then(async error => {
      if (signal.aborted) return;
      if (error) {
        stopTyping(session);
        return reply(session, error);
      }
      await dispatch(session, message.text, update.update_id);
    }).catch(() => {
      stopTyping(session);
      session.error = "Unable to send the local message. Check Relay before retrying.";
    }).finally(() => { delete session.loading; });
    return;
  }
  await dispatch(session, message.text, update.update_id);
}

async function dispatch(session: Session, text: string, updateId: number) {
  const { link } = session;
  const response = await handleTelegramText(link, text, updateId, () => {
    checkpoint(session);
    session.typing ??= startTyping(link, session.controller.signal);
  }, telegramTeam(link, session.controller.signal));
  if (!link.commandId) stopTyping(session);
  if ((link.commandId || text === "/new") && session.menu?.kind !== "question") delete session.menu;
  checkpoint(session);
  if (response) await reply(session, response);
}

async function deliverAnswer(session: Session) {
  const { link, controller } = session;
  // A local prompt is admitted asynchronously. The checkpoint can precede the committed run.
  if (session.loading) return;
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

async function listen(state: Gateway, session: Session) {
  const { controller: { signal }, link } = session;
  while (!signal.aborted) {
    if (session.pairing && Date.now() >= session.pairing.expires) {
      state.session = undefined;
      state.botId = undefined;
      state.expired = true;
      return;
    }
    try {
      await deliverAnswer(session);
      signal.throwIfAborted();
      const timeout = link.commandId || session.loading ? 2 : session.pairing ? 5 : 20;
      const closed = link.commandId ? telegramRunClosed(link) : undefined;
      const poll = pollTelegram(link.token, link.offset, timeout, signal);
      const updates = closed ? await updatesOrCompletion(poll, closed, () => deliverAnswer(session)) : await poll;
      for (const update of updates) await receive(session, update);
      session.error = undefined;
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof TelegramError)) {
        stopTyping(session);
        state.error = "Telegram paused. Disconnect and pair again to recover.";
        state.session = undefined;
        return;
      }
      session.error = error.message;
      await sleep(error.retrySeconds * 1000, undefined, { signal, ref: false }).catch(() => {});
    }
  }
}

function launch(state: Gateway, session: Session) {
  state.session = session;
  state.botId = telegramBotId(session.link.token);
  state.error = undefined;
  void listen(state, session);
}

export function startTelegram() {
  if (host.__relayTelegram || isPortableFixer()) return;
  const registry: Registry = { entries: new Map() };
  host.__relayTelegram = registry;
  try {
    const links = readTelegramLinks();
    if (links.some(link => !validToken(link.token))) throw new Error("Invalid link.");
    for (const link of links) {
      const state: Gateway = {};
      registry.entries.set(link.agentId, state);
      launch(state, { link, controller: new AbortController(), persistent: true });
    }
  } catch { registry.error = "Could not open the saved Telegram connections. Check secure storage and restart Relay."; }
}

function status({ session, error, connecting, expired }: Gateway) {
  return {
    state: session ? session.pairing ? "pairing" : "connected" : connecting ? "checking" : "disconnected",
    expired, username: session?.link.username, expires: session?.pairing?.expires, working: Boolean(session?.link.commandId || session?.loading),
    agent: session?.link.chatId ? currentAgent(session.link)?.name : undefined,
    account: session?.link.chatId ? "••••" + String(session.link.chatId).slice(-4) : undefined,
    persistent: session?.persistent ?? canSaveTelegramLink(), error: error || session?.error,
  };
}

async function pair(registry: Registry, agentId: string, state: Gateway, token: string) {
  if (!validToken(token)) throw new TelegramError("Enter the bot token from @BotFather.");
  if (state.session || state.connecting || state.error) throw new TelegramError("Disconnect the existing link first.");
  if (integrationBusy()) throw new TelegramError("Finish or stop active agents before pairing.");
  // Reserve the identity before the first await, including attempts with a rotated token.
  const botId = telegramBotId(token);
  if ([...registry.entries.values()].some(entry => entry.botId === botId)) {
    throw new TelegramError("This Telegram bot is already in use. Create a separate bot in @BotFather.");
  }
  const controller = new AbortController();
  state.botId = botId;
  state.expired = false;
  state.connecting = controller;
  try {
    const username = await inspectBot(token, controller.signal);
    controller.signal.throwIfAborted();
    if (integrationBusy()) throw new TelegramError("Finish or stop active agents before pairing.");
    if (!currentAgent({ agentId })) throw new TelegramError("This agent is unavailable.");
    const pairing = { code: randomBytes(16).toString("base64url"), expires: Date.now() + 300000 };
    const link = { agentId, token, username, id: randomBytes(16).toString("hex"), since: now(), chatId: 0, offset: 0 };
    launch(state, { link, pairing, controller, persistent: canSaveTelegramLink() });
    return { ...status(state), command: "/start " + pairing.code };
  } finally {
    if (state.connecting === controller) {
      state.connecting = undefined;
      if (!state.session) state.botId = undefined;
    }
  }
}

function disconnect(agentId: string, state: Gateway) {
  state.connecting?.abort();
  state.session?.controller.abort();
  state.session = state.connecting = undefined;
  state.error = "Polling stopped. Remove the saved link before restarting Relay.";
  removeTelegramLink(agentId);
  state.error = state.botId = undefined;
  state.expired = false;
  return status(state);
}

export async function telegramSettings(operation: unknown, token: unknown, agentId: unknown = "spark") {
  const headers = { "cache-control": "no-store" };
  if (isPortableFixer()) return Response.json({ error: "Telegram requires the desktop profile." }, { status: 403, headers });
  try {
    startTelegram();
    const registry = host.__relayTelegram!;
    if (registry.error) throw new TelegramError(registry.error);
    if (typeof agentId !== "string" || (!registry.entries.has(agentId) && !currentAgent({ agentId }))) {
      throw new TelegramError("This agent is unavailable.");
    }
    const state = registry.entries.get(agentId) ?? {};
    registry.entries.set(agentId, state);
    if (operation === "status") return Response.json(status(state), { headers });
    if (operation === "disconnect") return Response.json(disconnect(agentId, state), { headers });
    if (operation === "pair" && typeof token === "string") return Response.json(await pair(registry, agentId, state, token.trim()), { headers });
    throw new TelegramError("Unknown Telegram action.");
  } catch (error) {
    const message = error instanceof TelegramError ? error.message : "Could not change Telegram settings.";
    return Response.json({ error: message }, { status: 400, headers });
  }
}
