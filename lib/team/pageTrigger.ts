import { createHash } from "node:crypto";
import { fetchPublicPage, type PageResponse } from "../tools/pageFetch";
import { log } from "../platform/log";
import type { ScheduledTask, TriggerChange } from "./taskTypes";

/**
 * A scheduled task's condition on a web page (lib/team/taskTrigger.ts): the task runs only when the page's text
 * changed since it was last checked.
 *
 * The scheduler reads the page itself, at the task's scheduled time, without a model and without a browser: one plain
 * GET through fetch_page's own network boundary (lib/tools/pageFetch.ts fetchPublicPage), which connects to public
 * addresses only, follows at most five checked redirects and caps the body. It keeps a fingerprint of the page's
 * words, nothing of the page itself, and the run is told the address and nothing the page says: what the page says
 * reaches a model only when the run reads it, under the rules for outside content that every run has.
 *
 * - The first check records the page and starts nothing.
 * - A page that cannot be read (no answer, an error status, an address that is not public) starts nothing either:
 *   the occurrence is passed over, what was last seen stays, and the task's card says the check failed.
 * - The read takes time and the tick does not wait: it starts the read and looks at its result on a later tick.
 * - A page whose text differs on every load (a clock, a counter, rotating teasers) starts a run every time. The words
 *   are compared, without scripts, styles and markup, which keeps most pages still; it cannot keep those.
 */
export const PAGE_CHECK_MS = 20_000, PAGE_URL_CHARS = 2000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";
const HEADERS = { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain" };
export type PageConfig = { url: string };
/** hash: the fingerprint of the page's words when it was last read; '' before the first reading. error: why the last check failed. */
export type PageState = { hash: string; checked: number; error?: string };
type Read = Pick<PageResponse, "ok" | "status" | "body" | "contentType">;
type Reader = (url: URL, signal: AbortSignal) => Promise<Read>;
type PageCheck = { occurrence: number; result?: { state: string; changed: boolean } };
const shared = globalThis as typeof globalThis & { sparkPageChecks?: Map<string, PageCheck>; sparkPageReader?: Reader };

/** The address a task is saved with: http or https, without a name and password in it. */
export function pageInput(page: unknown): string {
  if (typeof page !== "string" || !page.trim() || page.length > PAGE_URL_CHARS) {
    throw new Error(`Give the page's address (up to ${PAGE_URL_CHARS} characters).`);
  }
  let url: URL;
  try { url = new URL(page.trim()); } catch { throw new Error("Give the page's full address, starting with https://."); }
  if (!/^https?:$/.test(url.protocol)) throw new Error("Only http and https pages can be watched.");
  if (url.username || url.password) throw new Error("An address with a name and password in it cannot be watched.");
  return url.toString();
}
/** The page a task watches, or null. */
export function triggerPage(task: Pick<ScheduledTask, "trigger_kind" | "trigger_config">): string | null {
  if (task.trigger_kind !== "page") return null;
  try {
    const url = (JSON.parse(task.trigger_config) as Partial<PageConfig>).url;
    return typeof url === "string" && url ? url : null;
  } catch { return null; }
}
export function pageState(stored: string): PageState | null {
  try {
    const state = JSON.parse(stored) as Partial<PageState>;
    if (!state || typeof state.hash !== "string") return null;
    return { hash: state.hash, checked: Number(state.checked) || 0, ...(typeof state.error === "string" ? { error: state.error } : {}) };
  } catch { return null; }
}

/** A page's words: no scripts, styles, comments or markup, spaces run together. What two readings are compared by. */
export const pageWords = (body: string): string => body.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
  .replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
export const pageHash = (page: Pick<PageResponse, "body" | "contentType">): string =>
  createHash("sha256").update(/html/i.test(page.contentType) ? pageWords(page.body) : page.body).digest("hex");

const read: Reader = (url, signal) => (shared.sparkPageReader
  ?? ((target, limit) => fetchPublicPage(target, { signal: limit, headers: HEADERS })))(url, signal);

/**
 * The tick's check of a page condition. "wait": the page is being read; ask again on a later tick. Otherwise what the
 * task stores, and `changed` when the page's words differ from the last reading. One read an occurrence.
 */
export function checkPageTrigger(task: Pick<ScheduledTask, "id" | "next_run" | "trigger_state">, url: string, now = Date.now()):
  "wait" | { state: string; change?: TriggerChange } {
  const checks = shared.sparkPageChecks ??= new Map<string, PageCheck>(), current = checks.get(task.id);
  if (current && current.occurrence === task.next_run) {
    if (!current.result) return "wait";
    checks.delete(task.id);
    return { state: current.result.state, ...(current.result.changed ? { change: { kind: "page", url, changed: true } } : {}) };
  }
  const check: PageCheck = { occurrence: task.next_run }, before = pageState(task.trigger_state)?.hash ?? "";
  checks.set(task.id, check);
  void Promise.resolve().then(() => read(new URL(url), AbortSignal.timeout(PAGE_CHECK_MS))).then(page => {
    if (!page.ok) throw new Error(`The page answered ${page.status}.`);
    const hash = pageHash(page);
    // The first reading is the baseline: there is nothing to compare it with.
    check.result = { state: JSON.stringify({ hash, checked: now } satisfies PageState), changed: Boolean(before) && before !== hash };
  }).catch(error => {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    log("info", "task.trigger_unreadable", { taskId: task.id });
    check.result = { state: JSON.stringify({ hash: before, checked: now, error: message } satisfies PageState), changed: false };
  });
  return "wait";
}
