import { googleApiRequest } from "../integrations/googleWorkspace";
import { googleResponseError } from "../integrations/googleWorkspaceErrors";
import { googleTaskMailAccounts } from "../integrations/googleWorkspacePolicy";
import { log } from "../platform/log";
import type { ScheduledTask, TriggerChange } from "./taskTypes";

/**
 * A scheduled task's condition on new mail (lib/team/taskTrigger.ts): the task runs only when mail that matches a
 * Gmail search arrived since it was last checked. N5 of the owner's plan for persistent agents; built on his word of
 * 2026-12-18, and what it reads is his decision of the same day (googleTaskMailAccounts in
 * lib/integrations/googleWorkspacePolicy.ts).
 *
 * The scheduler asks Gmail itself, at the task's scheduled time, without a model and without a run: for each Google
 * account the task may read mail of, which messages match the search and arrived since the last check. It asks for
 * their ids and nothing else, keeps those ids, and the run is told the search, which is the user's own text, and how
 * many messages are new: no subject, sender or word of a message. What the mail says reaches a model only when the
 * run reads it with its Gmail tools, under the rules a chat with Google content has.
 *
 * - The first check records what is there and starts nothing.
 * - A check that fails (no account the task's bot may read, Gmail not reachable, access taken away) starts nothing
 *   either: the occurrence is passed over, what was last seen stays, and the task's card says why.
 * - The request takes time and the tick does not wait: it starts it and looks at the answer on a later tick. One
 *   question to Gmail an occurrence: an occurrence that cannot start yet keeps the answer it has.
 * - Only what arrived since the last check counts (the search gets an `after:` of that time, less MAIL_MARGIN_MS for
 *   mail that was still on its way), so a message that is deleted does not make an older one look new. At most
 *   MAIL_IDS messages an account are looked at; beyond that the run is told "at least".
 */
export const MAIL_CHECK_MS = 20_000, MAIL_QUERY_CHARS = 500, MAIL_IDS = 50, MAIL_MARGIN_MS = 15 * 60_000;
export type MailConfig = { query: string };
/**
 * since: when Gmail last answered; 0 before that. seen: for each account, the ids of the messages its last answers
 * listed, the newest first and at most twice MAIL_IDS. error: why the last check failed. Nothing a message says.
 */
export type MailState = { since: number; seen: Record<string, string[]>; checked: number; error?: string };
type Lister = (accountId: string, url: string, signal: AbortSignal) => Promise<Response>;
type MailCheck = { occurrence: number; query: string; result?: { state: string; change?: TriggerChange } };
const shared = globalThis as typeof globalThis & { sparkMailChecks?: Map<string, MailCheck>; sparkMailLister?: Lister };
const DATES = /(?:^|[\s({-])(?:after|before|older|newer|older_than|newer_than):/i;

/** The search a task is saved with: one line of Gmail's search language, without a date of its own. */
export function mailInput(mail: unknown): string {
  if (typeof mail !== "string" || !mail.trim() || mail.length > MAIL_QUERY_CHARS) {
    throw new Error(`Give a Gmail search (up to ${MAIL_QUERY_CHARS} characters), for example from:billing@example.com.`);
  }
  const query = mail.trim().replace(/\s+/g, " ");
  if (/[\u0000-\u001f\u007f]/.test(query)) throw new Error("The Gmail search cannot hold control characters.");
  if (DATES.test(query)) {
    throw new Error("Leave after:, before:, older_than: and newer_than: out of the search: the app asks for mail since its last check itself.");
  }
  return query;
}
/** The search a task watches, or null. */
export function triggerMail(task: Pick<ScheduledTask, "trigger_kind" | "trigger_config">): string | null {
  if (task.trigger_kind !== "mail") return null;
  try {
    const query = (JSON.parse(task.trigger_config) as Partial<MailConfig>).query;
    return typeof query === "string" && query ? query : null;
  } catch { return null; }
}
export function mailState(stored: string): MailState | null {
  try {
    const state = JSON.parse(stored) as Partial<MailState>;
    if (!state || typeof state.seen !== "object" || state.seen === null || Array.isArray(state.seen)) return null;
    const seen: MailState["seen"] = {};
    for (const [account, ids] of Object.entries(state.seen)) if (Array.isArray(ids)) seen[account] = ids.filter(id => typeof id === "string");
    return { since: Number(state.since) || 0, seen, checked: Number(state.checked) || 0, ...(typeof state.error === "string" ? { error: state.error } : {}) };
  } catch { return null; }
}

/** The ids of an account's messages that match, the newest first, and whether Gmail has more than it listed. */
async function matching(account: string, search: string, signal: AbortSignal): Promise<{ ids: string[]; more: boolean }> {
  const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
  url.searchParams.set("q", search); url.searchParams.set("maxResults", String(MAIL_IDS)); url.searchParams.set("fields", "messages(id),nextPageToken");
  const ask: Lister = shared.sparkMailLister ?? ((id, target, limit) => googleApiRequest(id, target, { method: "GET", signal: limit }));
  const response = await ask(account, url.toString(), signal);
  // A fixed sentence for each status: nothing of an error's body is passed on.
  if (!response.ok) throw new Error(await googleResponseError("gmail", response));
  const body = await response.text();
  if (body.length > 65_536) throw new Error("Gmail returned an invalid response.");
  let listed: { messages?: unknown; nextPageToken?: unknown };
  try { listed = JSON.parse(body) as typeof listed; } catch { throw new Error("Gmail returned an invalid response."); }
  const ids = (Array.isArray(listed?.messages) ? listed.messages : []).map(message => (message as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id)).slice(0, MAIL_IDS);
  return { ids, more: Boolean(listed?.nextPageToken) };
}

/** One check: what the task stores afterwards, and the change when mail arrived that the last check had not listed. */
async function newMail(task: Pick<ScheduledTask, "id" | "bot_id">, query: string, before: MailState | null, now: number) {
  const accounts = googleTaskMailAccounts(task.id, task.bot_id);
  if (!accounts.length) {
    throw new Error("No Google account whose mail this task's bot may read. Allow it in Settings > Google Workspace, then save the task again.");
  }
  // The first answer is the baseline: there is nothing to compare it with.
  const baseline = !before?.since, from = Math.floor(((baseline ? now : before.since) - MAIL_MARGIN_MS) / 1000);
  const signal = AbortSignal.timeout(MAIL_CHECK_MS), seen: MailState["seen"] = {};
  let count = 0, more = false;
  for (const account of accounts) {
    const listed = await matching(account, `(${query}) after:${from}`, signal), known = before?.seen[account] ?? [];
    const fresh = listed.ids.filter(id => !known.includes(id));
    count += fresh.length; more ||= listed.more && fresh.length > 0;
    seen[account] = [...listed.ids, ...known.filter(id => !listed.ids.includes(id))].slice(0, MAIL_IDS * 2);
  }
  const state = JSON.stringify({ since: now, seen, checked: now } satisfies MailState);
  return baseline || !count ? { state } : { state, change: { kind: "mail", query, count, more } satisfies TriggerChange };
}

/**
 * The tick's check of a mail condition. "wait": Gmail is being asked; look again on a later tick. Otherwise what the
 * task stores, and `change` when new mail matched.
 */
export function checkMailTrigger(task: Pick<ScheduledTask, "id" | "bot_id" | "next_run" | "trigger_state">, query: string, now = Date.now()):
  "wait" | { state: string; change?: TriggerChange } {
  const checks = shared.sparkMailChecks ??= new Map<string, MailCheck>(), current = checks.get(task.id);
  if (current && current.occurrence === task.next_run && current.query === query) return current.result ?? "wait";
  const check: MailCheck = { occurrence: task.next_run, query }, before = mailState(task.trigger_state);
  checks.set(task.id, check);
  void Promise.resolve().then(() => newMail(task, query, before, now)).then(result => { check.result = result; }).catch(error => {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    log("info", "task.trigger_unreadable", { taskId: task.id });
    check.result = { state: JSON.stringify({ since: before?.since ?? 0, seen: before?.seen ?? {}, checked: now, error: message } satisfies MailState) };
  });
  return "wait";
}
