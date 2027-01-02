import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { integrationBusy, rememberTelegramSchedules } from "../storage/integrationState";
import { canSaveTelegramLink, readTelegramLinks, removeTelegramLink, saveTelegramLink, telegramBotId } from "../storage/telegramLink";
import { handleTelegramText, linkedRun, privateMessage, sendTelegramDraft, telegramAnswer, telegramHelp,
  telegramQuestion, telegramRunClosed } from "./telegramChat";
import { inspectBot, pollTelegram, sendRichTelegram, sendTeamUpdate, sendTelegram, TelegramError, validToken, type TelegramText,
  type TelegramUpdate } from "./telegramApi";
import { telegramDelivery } from "./telegramFormat";
import { answerFromText, cancelRoute, expireRoute, pressButton, showApprovals, showModelSettings, showQuestion, showRoute,
  type MenuSession } from "./telegramMenus";
import { currentAgent } from "./telegramAgents";
import { startTyping, updatesOrCompletion } from "./telegramActivity";
import { loadingNotice, localPreference, prepareLocalModel } from "./telegramLocalModels";
import { planTelegramMessage, type TelegramDraft } from "./telegramRouting";
import type { telegramTeam } from "./telegramTeam";
import { deliverTelegramFiles } from "./telegramFiles";
import { isPortableFixer } from "./portableFixer";

type Session = MenuSession & {
  persistent: boolean;
  typing?: AbortController;
  loading?: AbortController;
  preparing?: Promise<void>;
  routing?: boolean;
  team?: ReturnType<typeof telegramTeam>;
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
  expireRoute(session);
  if (update.callback_query && !pairing) {
    const choice = await pressButton(session, update.callback_query, () => checkpoint(session));
    if (choice) await dispatch(session, choice.draft, choice);
    return;
  }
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
  if (message.text === "/status") {
    checkpoint(session);
    const pending = await showApprovals(session, true);
    const question = telegramQuestion(link);
    if (question || pending.direct) stopTyping(session);
    if (question) return showQuestion(session, question, true);
    if (session.menu?.kind === "route") return showRoute(session, session.menu.draft, session.menu.expires);
    if (pending.any) return;
  }
  if (session.menu?.kind === "route") {
    checkpoint(session);
    if (message.text === "/new" || message.text === "/stop") {
      cancelRoute(session);
      if (message.text === "/stop") return reply(session, "Zrušeno. Úkol se nespustil.");
    } else return reply(session, "Vyber možnost tlačítkem, použij /status nebo /stop. Další zpráva se neuložila.");
  }
  if (session.loading && !link.commandId) {
    checkpoint(session);
    if (message.text === "/stop") {
      session.loading.abort();
      stopTyping(session);
      if (session.routing) return reply(session, "Task stopped. No work was started.");
      return reply(session, "Message cancelled. The local server may finish loading.");
    }
    if (session.routing) return reply(session, message.text === "/status" ? "Working on team selection. The task has not started."
      : "Checking the available team. This message was not queued.");
    return reply(session, message.text === "/status" ? loadingNotice : "The model is loading. This message was not queued.");
  }
  if (!link.commandId && (message.text === "/thinking" || /^\/model(?:\s|$)/.test(message.text))) {
    checkpoint(session);
    return showModelSettings(session, message.text);
  }
  if (answerFromText(session, message.text, update.message?.message_id)) {
    checkpoint(session);
    return;
  }
  if (session.approvals?.size && /^(yes|no|ok|approve|decline|reject|ano|jo|ne|povolit|schvaluji|zamítnout)[.!]?$/i.test(message.text)) {
    checkpoint(session);
    return reply(session, "Use the buttons on the approval request. Text cannot grant permission. Use /status to show the request again.");
  }
  const response = handleTelegramText(link, message.text, session.team?.summary());
  checkpoint(session);
  if (message.text === "/new" && !link.commandId) delete session.menu;
  if (response) return reply(session, response);
  prepareMessage(session, message.text, update.update_id);
}

// Both model startup and the desktop routing decision can take time. Poll for /stop and approvals throughout.
function prepareMessage(session: Session, text: string, updateId: number) {
  const { link } = session;
  delete session.menu;
  const loading = session.loading = new AbortController();
  const signal = AbortSignal.any([loading.signal, session.controller.signal]);
  session.typing ??= startTyping(link, session.controller.signal);
  async function prepare() {
    if (localPreference(link)) {
      const error = await prepareLocalModel(link, () => { void reply(session, loadingNotice).catch(() => {}); }, signal);
      signal.throwIfAborted();
      if (error) { await reply(session, error); return; }
    }
    session.routing = true;
    const draft = await planTelegramMessage(link, text, updateId, signal);
    signal.throwIfAborted();
    if (typeof draft === "string") { await reply(session, draft); return; }
    if (!draft.proposal) return dispatch(session, draft);
    stopTyping(session);
    await showRoute(session, draft);
    if (signal.aborted) cancelRoute(session);
  }
  session.preparing = prepare().catch(async () => {
    if (!signal.aborted) {
      session.error = "Unable to prepare this message. Check Relay before retrying.";
      await reply(session, session.error).catch(() => {});
    }
  }).finally(() => {
    if (!link.commandId) stopTyping(session);
    delete session.loading;
    delete session.preparing;
    delete session.routing;
  });
}

async function dispatch(session: Session, draft: TelegramDraft, choice?: { accept: boolean; messageId: number }) {
  const { link, controller } = session;
  const response = await sendTelegramDraft(link, draft, controller.signal, team => {
    checkpoint(session);
    session.team = team;
    session.typing ??= startTyping(link, controller.signal);
  }, choice?.accept, choice?.messageId);
  checkpoint(session);
  if (response) {
    stopTyping(session);
    delete session.team;
    if (choice) void sendTeamUpdate(link.token, link.chatId, response, controller.signal, choice.messageId).catch(() => {});
    await reply(session, response);
  }
}

async function deliverAnswer(session: Session) {
  const { link, controller } = session;
  if (session.pairing) return;
  expireRoute(session);
  // A local prompt is admitted asynchronously. The checkpoint can precede the committed run.
  if (link.commandId && !session.loading && rememberTelegramSchedules(link, link.commandId)) checkpoint(session);
  const pending = await showApprovals(session);
  if (session.loading) return;
  session.team?.refresh(linkedRun(link)?.id);
  const answer = link.commandId ? telegramAnswer(link) : undefined;
  if (answer === null) {
    const question = telegramQuestion(link);
    if (question) {
      stopTyping(session);
      return showQuestion(session, question);
    }
    if (pending.direct) return stopTyping(session);
    session.typing ??= startTyping(link, controller.signal);
    return;
  }
  stopTyping(session);
  if (!answer) return;
  delete session.menu;
  const { text, files } = typeof answer === "string" ? { text: answer, files: [] } : answer;
  const { parts, html } = telegramDelivery(text, link.token);
  const sent = !link.delivered && html && await sendRichTelegram(link.token, link.chatId, html, controller.signal);
  if (sent && files.length) {
    link.delivered = parts.length;
    checkpoint(session);
  }
  for (let index = link.delivered ?? 0; !sent && index < parts.length; index++) {
    if (index) await sleep(1050, undefined, { signal: controller.signal, ref: false });
    await reply(session, parts[index]);
    link.delivered = index + 1;
    checkpoint(session);
  }
  await deliverTelegramFiles(files, link, controller.signal, () => checkpoint(session));
  if (link.fileProblem) await reply(session, "Some attachments could not be confirmed. Check the original files in Relay on the desktop.");
  delete link.filesDelivered;
  delete link.fileProblem;
  delete session.team;
  delete link.routed;
  delete link.commandId;
  delete link.delivered;
  checkpoint(session);
}

// A fast run can start and finish while a preflight poll is still pending.
// Retain the same poll so updates delivered during admission are consumed exactly once.
async function pollSession(session: Session) {
  const { link, controller } = session;
  const timeout = link.commandId || session.loading || session.approvals?.size ? 2 : session.pairing || link.schedules?.length ? 5 : 20;
  const poll = pollTelegram(link.token, link.offset, timeout, controller.signal);
  if (session.preparing) {
    const updates = await Promise.race([poll, session.preparing]);
    if (updates) return updates;
    if (link.commandId) await deliverAnswer(session);
  }
  const closed = link.commandId ? telegramRunClosed(link) : undefined;
  return closed ? updatesOrCompletion(poll, closed, () => deliverAnswer(session)) : poll;
}

async function listen(state: Gateway, session: Session) {
  const { controller: { signal } } = session;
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
      const updates = await pollSession(session);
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
      if (rememberTelegramSchedules(link)) saveTelegramLink(link);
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
