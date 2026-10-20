import { db, getConversation } from "./db";
import { hasSelectedSharedScreen, screenPicker } from "./sharedScreen";
import { isWorker } from "./workerPolicy";

export type BrowserTarget = Readonly<{ kind: "chrome" | "window" | "screen"; connected: boolean }>;
type Entry = { userMessageId: string; kind: BrowserTarget["kind"] };
const MAX_SCOPES = 256;
const host = globalThis as typeof globalThis & { __sparkBrowserTargets?: Map<string, Entry> };
const entries = () => host.__sparkBrowserTargets ??= new Map<string, Entry>();

/** A selected source is a workflow choice, not a permission. Keep that choice
 * for this bot's user turn even after its pixels, input grant or transport end.
 * This module never starts capture, reconnects, grants control or stores page
 * data. `connected` means a scoped source remains selected, not that its image
 * is fresh or input is allowed. Call before initial capture/catalog creation. */
export function pinBrowserTarget(conversationId?: string, botId?: string): BrowserTarget | undefined {
  if (!conversationId || !botId || isWorker()) return;
  if (getConversation(conversationId)?.bot_id !== botId) return;
  const userMessageId = (db().prepare("SELECT id FROM messages WHERE conversation_id=? AND role='user' ORDER BY rowid DESC LIMIT 1").get(conversationId) as { id: string } | undefined)?.id;
  const key = JSON.stringify([conversationId, botId]);
  const stored = entries();
  let entry = stored.get(key);
  if (!userMessageId || entry?.userMessageId !== userMessageId) {
    stored.delete(key); entry = undefined;
  }
  if (!userMessageId) return;
  const connected = hasSelectedSharedScreen(conversationId, botId);
  if (connected) {
    const id = screenPicker()?.target?.()?.id;
    entry = { userMessageId, kind: id?.startsWith("chrome:") ? "chrome" : id?.startsWith("window:") ? "window" : "screen" };
  }
  if (!entry) return;
  // Refresh only used scopes; old chats never pin a future user request. The
  // process-local cache is deliberately bounded and contains no URL or title.
  stored.delete(key); stored.set(key, entry);
  while (stored.size > MAX_SCOPES) stored.delete(stored.keys().next().value!);
  return { kind: entry.kind, connected };
}

export const hasSelectedBrowserTarget = (conversationId?: string, botId?: string) => Boolean(pinBrowserTarget(conversationId, botId));

export function browserTargetDescription(conversationId?: string, botId?: string): string | undefined {
  const target = pinBrowserTarget(conversationId, botId);
  if (!target) return;
  const source = target.kind === "chrome" ? "Chrome tab" : target.kind === "window" ? "shared window" : "shared screen";
  return target.connected
    ? `The user selected a ${source} for this turn. Use view_shared_screen to inspect that source and control_shared_window only with its separate user grant. The browser tool creates a different private browser; do not open it or a browser CLI as a substitute, including when the user names a URL. If the selected source is paused, unavailable or lacks control permission, explain that limitation and ask the user to restore the source or enable the required control. Do not switch browsers to work around it.`
    : `The ${source} selected for this user turn is no longer shared. Its disappearance does not authorize a replacement browser or a retry of input. Do not use browser or a browser CLI to continue this task. Explain that the selected source disconnected and ask the user to reconnect it or explicitly start a new request with another browser. Earlier images are historical evidence, not a current page or control permission.`;
}

/** Call at execution as well as catalog time: a stale model request may arrive
 * after sharing expired or disconnected. Hiding the tool alone is insufficient. */
export function assertBrowserTarget(conversationId?: string, botId?: string): void {
  const description = browserTargetDescription(conversationId, botId);
  if (description) throw Object.assign(new Error(description), { code: "browser_target_selected" });
}
