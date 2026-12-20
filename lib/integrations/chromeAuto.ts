import { randomUUID } from "node:crypto";
import { db, getConversation, getConversationDelegation, listMessages } from "../storage/db";
import { chromeTabBridge, cancelChromePair, chromeInvitationProof, chromeScope } from "./chromeTab";
import { activeRunSignal } from "../agent/runs";
import { hasSelectedSharedScreen, readSharedScreen, screenPicker, sharedScreenFrameGeneration, stopSharedScreen } from "./sharedScreen";
import { isWorker } from "../team/workerPolicy";
import { pinBrowserTarget } from "./browserTarget";
import { CHROME_READ_NEXT, chromeReadFailure } from "./chromeReadEnd";

export type ChromeReadRequest = { requestId: string; conversationId: string; botId: string; expiresAt: number; replaceSourceId?: string };
type Pending = ChromeReadRequest & { complete(id?: string): void; fail(reason: string): void };
const host = globalThis as typeof globalThis & {
  __sparkChromeRequestTab?: (request: ChromeReadRequest) => void;
  __sparkChromeCancelRequest?: (request: ChromeReadRequest) => void;
  __sparkChromeReadPending?: Pending;
  __sparkChromeReadChecking?: object;
  __sparkChromeReadBlocked?: Map<string, string>;
  __sparkChromeReadSelections?: Map<string, string>;
  __sparkChromeSharingEnded?: (ended: { sourceId?: string; reason?: string }) => void;
};
// Relay remembering a browser does not mean the extension still holds that pairing (Forget in the extension, or Chrome
// paired with Fixer instead), so this no longer says "browser pairing is remembered" (audit, 2026-10-21).
const unavailable = `Could not read the active Chrome tab. Check that Chrome is running and automatic tab reading is enabled in the paired Relay Tab extension; no per-tab Connect or Share action is needed. If the extension was paired with another Relay or Fixer, or its pairing was removed, pair the browser again in Add source > Chrome > Pair Chrome browser.${CHROME_READ_NEXT}`;
/** Why no tab connected for this request, from what the bridge saw of the extension during its invitation. Only an
 * extension that proved its pairing ("accepted"), or no record at all, keeps the caller's own wording. */
function noTabFailure(request: ChromeReadRequest, otherwise = unavailable) {
  const proof = chromeInvitationProof(chromeScope(request.requestId, request.conversationId, request.botId));
  return (proof === "rejected" ? chromeReadFailure("pairing_unknown") : proof === "none" ? chromeReadFailure("no_contact") : undefined) ?? otherwise;
}
/**
 * The bridge ended the Chrome session on its own. A pending read can only complete through a live session, so it is
 * settled here with the bridge's own end code - before the page's later report, which used to win and called every
 * end "the selected chat, bot or model changed". electron/main.js calls this the moment the session ends.
 */
export function chromeSharingEnded(ended: { reason?: unknown }) {
  host.__sparkChromeReadPending?.fail(chromeReadFailure("sharing_ended", ended?.reason) ?? unavailable);
}
host.__sparkChromeSharingEnded = chromeSharingEnded;
export function rememberedChromeAvailable() {
  try { return Boolean(host.__sparkChromeRequestTab && chromeTabBridge()?.hasRemembered?.()); } catch { return false; }
}
const currentUser = (conversationId: string) => listMessages(conversationId).filter(row => row.role === "user").at(-1)?.id ?? "";
const selectionKey = (conversationId: string, botId: string) => JSON.stringify([conversationId, botId]);
function recordSelection(conversationId: string, botId: string, userId: string) {
  const selections = host.__sparkChromeReadSelections ??= new Map();
  const key = selectionKey(conversationId, botId);
  selections.delete(key); selections.set(key, userId);
  while (selections.size > 128) selections.delete(selections.keys().next().value!);
}
/** Never reconnect as an implicit retry of uncertain input or a failed request.
 * A later user message can explicitly start a new read; grants stay independent. */
export function blockChromeReadAfterInput(conversationId: string) {
  const blocked = host.__sparkChromeReadBlocked ??= new Map();
  blocked.set(conversationId, currentUser(conversationId));
  while (blocked.size > 128) blocked.delete(blocked.keys().next().value!);
}
export function canReadChromeTab(conversationId?: string, botId?: string) {
  if (!conversationId || !botId || isWorker() || !rememberedChromeAvailable()) return false;
  const blockedAt = host.__sparkChromeReadBlocked?.get(conversationId);
  if (blockedAt !== undefined && blockedAt === currentUser(conversationId)) return false;
  const conversation = getConversation(conversationId);
  if (!conversation || conversation.bot_id !== botId || getConversationDelegation(conversationId)) return false;
  return !db().prepare("SELECT 1 FROM scheduled_task_runs s JOIN runs r ON r.id=s.run_id WHERE r.conversation_id=? LIMIT 1").get(conversationId);
}
/** A narrow routing hint, never permission: the extension's stored user choice
 * and the live renderer scope still decide whether any tab can be read. */
export function refersToCurrentChrome(message: string) {
  const text = message.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const currentReference = /\b(?:this|current|active|open|tuhle|tuto|teto|tehle|tahle|tato|tenhle|tento|ten|aktualni|otevrenou|otevrena)\s+(?:(?:web|webovou)\s+)?(?:page|tab|website|article|web|strank\w*|kart\w*|clanek|clanku)\b|\b(?:in|v|z)\s+chrom(?:e|u)\b/.test(text);
  // Concrete page inspection and form interaction are browser tasks even without
  // "this/current". This only keeps the task with its bot; it neither authorizes
  // input nor turns generic research or website implementation into tab access.
  const inspectSite = /\b(?:projdi|projed|prohledni|zkontroluj|review|inspect)\s+(?:(?:mi|prosim|ten|tu|the|a)\s+){0,2}(?:web|website|site|stranku|page)\b/.test(text);
  const useForm = /\b(?:spocitej|vypln|zadej|nastav|calculate|fill|enter|set)\b[^.!?\n]{0,80}\b(?:ve?\s+formulari|(?:in|into|on)\s+(?:the\s+)?form)\b/.test(text);
  return currentReference || inspectSite || useForm;
}
export function chromeReadRequested(message: string, conversationId?: string, botId?: string) {
  return refersToCurrentChrome(message) && (conversationId ? canReadChromeTab(conversationId, botId) : rememberedChromeAvailable());
}
/** A selected Chrome chat checks the active tab on every new user turn, without
 * guessing intent from particular words. Initial automatic preflight remains a
 * narrow hint; the model can also choose its ordinary scoped read tool. Native
 * sources and other owners are never retargeted, nor is a running task. */
export function shouldSelectCurrentChromeTab(conversationId?: string, botId?: string) {
  if (!conversationId || !botId || !canReadChromeTab(conversationId, botId) || host.__sparkChromeReadPending || host.__sparkChromeReadChecking) return false;
  const message = listMessages(conversationId).filter(row => row.role === "user").at(-1);
  if (!message || host.__sparkChromeReadSelections?.get(selectionKey(conversationId, botId)) === message.id) return false;
  const selected = hasSelectedSharedScreen(conversationId, botId), source = screenPicker()?.target?.();
  return selected ? Boolean(source?.id.startsWith("chrome:")) : !screenPicker()?.active() && refersToCurrentChrome(message.content);
}
/** Initial reads may be chosen semantically by the model's scoped tool call;
 * selecting the active tab never requires a particular phrase. */
export function canStartChromeRead(conversationId?: string, botId?: string) {
  if (!conversationId || !botId || !canReadChromeTab(conversationId, botId) || host.__sparkChromeReadPending || host.__sparkChromeReadChecking) return false;
  if (hasSelectedSharedScreen(conversationId, botId)) return shouldSelectCurrentChromeTab(conversationId, botId);
  const userId = currentUser(conversationId);
  return Boolean(userId && !screenPicker()?.active() && host.__sparkChromeReadSelections?.get(selectionKey(conversationId, botId)) !== userId);
}
export function completeChromeRead(requestId: unknown, conversationId: string, botId: string, id?: unknown, reason?: unknown, code?: unknown) {
  const pending = host.__sparkChromeReadPending;
  if (!pending || pending.requestId !== requestId || pending.conversationId !== conversationId || pending.botId !== botId || Date.now() >= pending.expiresAt) return false;
  if (typeof id === "string") pending.complete(id);
  // The page's own 40 s limit reports pairing_ended. With no tab connected, what the bridge saw is the truer cause.
  else if (reason === "pairing_ended" && !chromeTabBridge()?.active?.()) pending.fail(noTabFailure(pending, chromeReadFailure("pairing_ended")!));
  // The cause the page reports, worded from one table; an unknown reason reads as the generic "could not read".
  else pending.fail(chromeReadFailure(reason, code) ?? unavailable);
  return true;
}
export async function readChromeTab(context: { conversationId: string; botId: string; runId?: string; signal?: AbortSignal }) {
  if (!canReadChromeTab(context.conversationId, context.botId)) throw new Error("Reading a paired Chrome tab is available only in the active interactive bot chat. Pair the Relay Tab extension first.");
  const runSignal = activeRunSignal(context.runId, context.conversationId);
  const signal = context.signal ? AbortSignal.any([context.signal, runSignal]) : runSignal;
  signal.throwIfAborted();
  if (host.__sparkChromeReadPending || host.__sparkChromeReadChecking) throw new Error("Another Chrome tab read is being prepared. Wait for that request; no source was replaced.");
  const selectCurrent = shouldSelectCurrentChromeTab(context.conversationId, context.botId);
  const selected = hasSelectedSharedScreen(context.conversationId, context.botId);
  if (selected) pinBrowserTarget(context.conversationId, context.botId);
  if (selected && !selectCurrent) {
    return readSharedScreen(context.conversationId, signal, context.botId);
  }
  if (screenPicker()?.active() && !selectCurrent) throw new Error("Another screen or Chrome connection is already selected or being prepared. No source was replaced.");
  if (!canStartChromeRead(context.conversationId, context.botId)) throw new Error("The active Chrome tab can be selected once for an explicit new user request about the current page. Keep the existing source; do not reconnect or choose a substitute automatically.");
  const userId = currentUser(context.conversationId);
  const replaceSourceId = selected ? screenPicker()?.target?.()?.id : undefined;
  recordSelection(context.conversationId, context.botId, userId);
  const bridge = chromeTabBridge();
  if (replaceSourceId && bridge?.currentTab) {
    const checking = {}; host.__sparkChromeReadChecking = checking;
    try {
      const sameTab = await bridge.currentTab(signal);
      signal.throwIfAborted();
      if (currentUser(context.conversationId) !== userId || !hasSelectedSharedScreen(context.conversationId, context.botId)
        || screenPicker()?.target?.()?.id !== replaceSourceId) throw new Error("The selected Chrome source or user request changed. No replacement tab was selected.");
      if (sameTab) return await readSharedScreen(context.conversationId, signal, context.botId);
    } catch (error) {
      // A failed identity check must not become a reconnect or an input retry.
      // Do not block a later user turn which arrived while this read was pending.
      if (currentUser(context.conversationId) === userId) {
        blockChromeReadAfterInput(context.conversationId);
        // We could not establish that this is still the active requested tab.
        // Dropping only this exact owned source also revokes input; periodic
        // capture must not revive old pixels as evidence for the new request.
        // Browser trust survives, so a later request needs no pairing dialog.
        if (hasSelectedSharedScreen(context.conversationId, context.botId)
          && screenPicker()?.target?.()?.id === replaceSourceId) stopSharedScreen();
      }
      throw error;
    } finally {
      if (host.__sparkChromeReadChecking === checking) host.__sparkChromeReadChecking = undefined;
    }
  }
  const request: ChromeReadRequest = { requestId: randomUUID(), conversationId: context.conversationId, botId: context.botId, expiresAt: Date.now() + 40_000, ...(replaceSourceId ? { replaceSourceId } : {}) };
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true; clearTimeout(timer); signal.removeEventListener("abort", aborted);
      if (host.__sparkChromeReadPending === pending) host.__sparkChromeReadPending = undefined;
      if (error) {
        if (currentUser(request.conversationId) === userId) blockChromeReadAfterInput(request.conversationId);
        cancelChromePair(chromeScope(request.requestId, request.conversationId, request.botId));
        try { host.__sparkChromeCancelRequest?.(request); } catch { /* Scoped server cancellation already revoked the invitation. */ }
        reject(error);
      } else resolve();
    };
    const pending: Pending = { ...request,
      complete(id) {
        try {
          signal.throwIfAborted();
          if (currentUser(request.conversationId) !== userId) throw new Error("Chrome tab reading was canceled because the user request changed.");
          if (!id || !screenPicker()?.target?.()?.id.startsWith("chrome:")) throw new Error("The requested Chrome tab did not supply a frame.");
          if (request.replaceSourceId && screenPicker()?.target?.()?.id === request.replaceSourceId) throw new Error("The previous Chrome tab was not replaced. Read the selected source before continuing.");
          sharedScreenFrameGeneration(id, request.conversationId, request.botId);
          pinBrowserTarget(request.conversationId, request.botId);
          finish();
        } catch (error) { finish(error instanceof Error ? error : new Error(unavailable)); }
      },
      fail(reason) { finish(new Error(reason)); },
    };
    const aborted = () => finish(signal.reason instanceof Error ? signal.reason : new Error("Chrome tab reading was canceled."));
    // A tab that connected but never sent a frame is not a missing Chrome, and saying so sends the user the wrong way.
    const timer = setTimeout(() => finish(new Error(chromeTabBridge()?.active?.() ? chromeReadFailure("no_frame")! : noTabFailure(request))),
      Math.max(1, request.expiresAt - Date.now()));
    host.__sparkChromeReadPending = pending;
    signal.addEventListener("abort", aborted, { once: true });
    try { signal.throwIfAborted(); host.__sparkChromeRequestTab!(request); }
    catch (error) { finish(error instanceof Error ? error : new Error(unavailable)); }
  });
  return readSharedScreen(context.conversationId, signal, context.botId);
}
