import { db, getConversation, getConversationDelegation } from "../storage/db";
import { hasSelectedSharedScreen, screenPicker } from "./sharedScreen";
import { isWorker } from "../team/workerPolicy";

/** `requestedOnly`: this user turn called read_chrome_tab, but no tab is selected for it - the read failed, was
 * cancelled, or its sharing ended before a frame arrived. The turn is pinned all the same. `inherited`: a delegated or
 * coding worker, pinned by its parent's turn. */
export type BrowserTarget = Readonly<{ kind: "chrome" | "window" | "screen"; connected: boolean; requestedOnly?: true; inherited?: true }>;
type Entry = { userMessageId: string; kind: BrowserTarget["kind"] };
const MAX_SCOPES = 256;
const host = globalThis as typeof globalThis & { __sparkBrowserTargets?: Map<string, Entry> };
const entries = () => host.__sparkBrowserTargets ??= new Map<string, Entry>();

/**
 * A read_chrome_tab call recorded after this user message, whatever its outcome.
 *
 * The pin used to exist only while a tab was selected, so a read that failed before a frame arrived pinned nothing
 * and the private browser stayed on offer. On 20 October that is exactly what happened: the preflight read failed
 * 3 s after the tab connected, and the run spent ten rounds driving the private browser on an old workspace page.
 * dispatchToolCall writes one row per call (lib/agent/runLoopDispatch.ts), the automatic preflight included, so this
 * survives a failed, cancelled or stopped read, a Continue (see turnUserMessage) and a restart. The next user message
 * releases it. Never cached: the map holds live selections only.
 */
const chromeReadThisTurn = (conversationId: string, userMessageId: string) => Boolean(db().prepare(
  "SELECT 1 FROM messages WHERE conversation_id=? AND role='tool' AND name='read_chrome_tab' AND rowid > (SELECT rowid FROM messages WHERE id=?) LIMIT 1",
).get(conversationId, userMessageId));

/**
 * The user message that opened this turn. Continue task is stored as a user message too (app/api/chat/route.ts), but
 * it resumes the turn it continues instead of opening one: it is the first user row of a run started with resume
 * (task_attempts.resume_bound). Without this a Continue released the pin and offered the private browser again - the
 * 20 October substitution, reached through one button (review, 2026-10-20). A message the user types while a run
 * works is not a run's first user row, so it still opens a new turn.
 */
const turnUserMessage = (conversationId: string) => (db().prepare(
  `SELECT m.id FROM messages m WHERE m.conversation_id=? AND m.role='user'
     AND NOT (m.run_id<>'' AND EXISTS (SELECT 1 FROM task_attempts a WHERE a.run_id=m.run_id AND a.resume_bound=1)
       AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.conversation_id=m.conversation_id AND e.run_id=m.run_id AND e.role='user' AND e.rowid<m.rowid))
   ORDER BY m.rowid DESC LIMIT 1`,
).get(conversationId) as { id: string } | undefined)?.id;

const CHROME_REQUESTED ="This user turn asked for the user's paired Chrome tab with read_chrome_tab, and no Chrome tab is shared now: the read failed or its sharing ended. That failure does not authorize a replacement. Do not use the browser tool, a browser CLI or any other browser to continue this task, do not retry the Chrome read in this turn, and do not present workspace files or earlier projects as the page. Tell the user in their language what the read_chrome_tab result reported, that no other tab or browser was opened, and that they can check Chrome and its automatic reading and send a new request, or ask in a new message to use another browser. Earlier images are historical evidence, not a current page or control permission.";
/** The same pin while read_chrome_tab can still start for this turn: its earlier call never reached Chrome (rejected
 * arguments), or the user pressed Continue. Telling the model then that "the read failed, do not retry" was untrue. */
const CHROME_RETRY = "This user turn asked for the user's paired Chrome tab with read_chrome_tab, and no Chrome tab is shared now. Do not use the browser tool, a browser CLI or any other browser to continue this task, and do not present workspace files or earlier projects as the page. read_chrome_tab may be tried once more: if it is among the tools offered to you now and the task still needs the page, call it with no arguments. Otherwise, or if it fails, tell the user in their language what happened, that no other tab or browser was opened, and wait for their reply.";

/** A selected source is a workflow choice, not a permission. Keep that choice
 * for this bot's user turn even after its pixels, input grant or transport end.
 * This module never starts capture, reconnects, grants control or stores page
 * data. `connected` means a scoped source remains selected, not that its image
 * is fresh or input is allowed. Call before initial capture/catalog creation. */
export function pinBrowserTarget(conversationId?: string, botId?: string): BrowserTarget | undefined {
  if (!conversationId || !botId) return;
  if (isWorker()) {
    // A worker has no user turn of its own; it works inside its parent's. A coding worker has browser and run_command,
    // and returning early here left both open while its parent's turn was pinned (audit, 2026-10-21).
    const parent = getConversationDelegation(conversationId);
    const parentBot = parent ? getConversation(parent.parentConversationId)?.bot_id : undefined;
    const pinned = parent && parentBot ? pinTurn(parent.parentConversationId, parentBot) : undefined;
    return pinned && { ...pinned, inherited: true };
  }
  return pinTurn(conversationId, botId);
}
function pinTurn(conversationId: string, botId: string): BrowserTarget | undefined {
  if (getConversation(conversationId)?.bot_id !== botId) return;
  const userMessageId = turnUserMessage(conversationId);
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
  // A Chrome read asked for in this turn pins it even if no tab was ever selected. This is the one gate the catalog,
  // the executor, the prompt note, handoff and Jev's tool suggestions all consult, so closing it here closes them all.
  if (!entry) return chromeReadThisTurn(conversationId, userMessageId) ? { kind: "chrome", connected: false, requestedOnly: true } : undefined;
  // Refresh only used scopes; old chats never pin a future user request. The
  // process-local cache is deliberately bounded and contains no URL or title.
  stored.delete(key); stored.set(key, entry);
  while (stored.size > MAX_SCOPES) stored.delete(stored.keys().next().value!);
  return { kind: entry.kind, connected };
}

export const hasSelectedBrowserTarget = (conversationId?: string, botId?: string) => Boolean(pinBrowserTarget(conversationId, botId));

/** `chromeReadOffered`: whether read_chrome_tab can start now (lib/integrations/chromeAuto.ts canStartChromeRead, which imports
 * this module, so its callers pass it). It changes only the advice about retrying the read, never the pin. */
export function browserTargetDescription(conversationId?: string, botId?: string, chromeReadOffered = false): string | undefined {
  const target = pinBrowserTarget(conversationId, botId);
  if (!target) return;
  const source = target.kind === "chrome" ? "Chrome tab" : target.kind === "window" ? "shared window" : "shared screen";
  if (target.inherited) return `The user turn this task belongs to uses the user's own ${source}. As a worker you cannot see or control it, and the browser tool, a browser CLI, a URL or HTML file opened in another browser, or a page fetched separately are not substitutes for it. Do not open them, and do not present workspace files or earlier projects as that page. Report to the parent what you need from the page.`;
  if (target.requestedOnly) return chromeReadOffered ? CHROME_RETRY : CHROME_REQUESTED;
  return target.connected
    ? `The user selected a ${source} for this turn. Use view_shared_screen to inspect that source and control_shared_window only with its separate user grant. The browser tool creates a different private browser; do not open it or a browser CLI as a substitute, including when the user names a URL. If the selected source is paused, unavailable or lacks control permission, explain that limitation and ask the user to restore the source or enable the required control. Do not switch browsers to work around it.`
    : `The ${source} selected for this user turn is no longer shared. Its disappearance does not authorize a replacement browser or a retry of input. Do not use browser or a browser CLI to continue this task. Explain that the selected source disconnected and ask the user to reconnect it or explicitly start a new request with another browser. Earlier images are historical evidence, not a current page or control permission.`;
}

/** Call at execution as well as catalog time: a stale model request may arrive
 * after sharing expired or disconnected. Hiding the tool alone is insufficient. */
export function assertBrowserTarget(conversationId?: string, botId?: string, chromeReadOffered = false): void {
  const description = browserTargetDescription(conversationId, botId, chromeReadOffered);
  if (description) throw Object.assign(new Error(description), { code: "browser_target_selected" });
}

// The pin used to bind only the browser tool. A model that ignored the note could still open another browser, an old
// workspace page or a URL through run_command - unprompted in Auto mode, where commandSafety lets `start index.html`
// or `Start-Process https://...` through - or an MCP server that drives a browser (audit, 2026-10-21).
const LAUNCHER = String.raw`(?:start(?:-process)?|saps|invoke-item|ii|explorer(?:\.exe)?|xdg-open|wslview|open|rundll32(?:\.exe)?\s+url\.dll,\w+)`;
const PAGE = String.raw`\.(?:x?html?|svg|url)`;
const OPENED = String.raw`(?:https?:\/\/|file:\/\/|www\.|microsoft-edge:|[^\s"'|;&<>]*${PAGE}(?![\w.]))`;
const BROWSER = String.raw`(?:chrome|msedge|firefox|brave|opera|vivaldi|iexplore|chromium)`;
// Where a command starts: the line, a statement, a pipeline stage, a block or subexpression (`if (...) { ... }`,
// `$(...)`), or the body of cmd /c, a shell's -c/-Command or Invoke-Expression. Missing `{`, `=` and those bodies let
// `& { Start-Process https://... }` or `cmd /c "start ..."` through, and matching a browser's .exe anywhere refused
// `tasklist /FI "IMAGENAME eq chrome.exe"` while repairing Chrome (review, 2026-10-21).
const STATEMENT = String.raw`(?:^|[;&|({\n]|\bcmd(?:\.exe)?(?:\s+\/\w+)*?\s+\/[ck]\b|\s-c(?:ommand)?\s|\b(?:invoke-expression|iex)\s)\s*`;
const END = String.raw`(?=$|[\s;&|)}])`;
// A browser by name or path, unquoted or quoted: `msedge`, `chrome.exe`, `"C:\Program Files\...\chrome.exe"`.
const BROWSER_PROGRAM = String.raw`(?:"[^"\n]*[\\\/]|'[^'\n]*[\\\/]|["']|[^\s"'|;&<>(){}]*[\\\/])?${BROWSER}(?:\.exe)?["']?${END}`;
const BROWSER_LAUNCH = [
  // A launcher verb in command position, or assigned (`$p = Start-Process ...`), whose statement opens a web address or an HTML file.
  new RegExp(String.raw`(?:${STATEMENT}|=\s*)["']?(${LAUNCHER}\s[^;&|\n]*${OPENED}[^\s"'|;&<>)}]*)`, "i"),
  // A browser run directly, through `&`, or as what a launcher verb starts. Naming one elsewhere (tasklist, Test-Path,
  // Get-Item) launches nothing.
  new RegExp(String.raw`${STATEMENT}(${BROWSER_PROGRAM})|(?:${STATEMENT}|=\s*)["']?(${LAUNCHER}\s+(?:-\w+\s+)*(?:(?:""|'')\s+)?${BROWSER_PROGRAM})`, "i"),
  // A page itself in command position, which PowerShell and cmd open in the default browser: `.\dist\index.html`,
  // `& "C:\out\report.html"`. Quoted only after `&` or cmd /c: alone, a quoted string is just a value in PowerShell.
  new RegExp(String.raw`${STATEMENT}((?<=(?:&|\/[ck])\s*)(?:"[^"\n]*${PAGE}"|'[^'\n]*${PAGE}')|(?:\.\s+)?[^\s"'|;&<>(){}]*${PAGE})${END}`, "i"),
  // .NET's process start with a web address or an HTML file.
  new RegExp(String.raw`\[(?:system\.)?diagnostics\.process\]::start\s*\([^;\n]*${OPENED}`, "i"),
  // Dev servers told to open a browser: `npx vite --open`, `ng serve -o`, `npx http-server -o`.
  new RegExp(String.raw`[^;&|\n]*\s--open(?:=\S*)?(?=$|[\s;&|)}"'])|\b(?:http-server|ng(?:\.cmd)?\s+serve)\b[^;&|\n]*\s-o(?=$|[\s;&|)}"'])`, "i"),
  // Browser automation run as a command, not a file or package that only bears its name.
  new RegExp(String.raw`${STATEMENT}((?:(?:npx|bunx|pnpm(?:\s+(?:dlx|exec))?|yarn(?:\s+dlx)?)\s+(?:-\S+\s+)*)?agent-browser(?:\.cmd)?)${END}`, "i"),
  /\bplaywright(?:\.cmd)?\s+(?:open|codegen|cr|ff|wk|screenshot|pdf)\b|\blighthouse(?:\.cmd)?\s+(?:https?:|www\.)|\bpython[\d.]*(?:\.exe)?\s+-m\s+webbrowser\b/i,
];
/** The part of a run_command line that opens a browser, a web address or an HTML file, or null. */
export function browserLaunch(command: string): string | null {
  const text = command.replace(/\^(?=[^\r\n])/g, "");
  for (const pattern of BROWSER_LAUNCH) {
    const match = pattern.exec(text);
    if (match) return (match.slice(1).find(Boolean) ?? match[0]).trim().replace(/^[;&|({]\s*/, "").slice(0, 120);
  }
  return null;
}
/** The first command acceptance check that would open a browser: verify_task runs it through the same shell. */
export function acceptanceCheckLaunch(checks: unknown): string | null {
  for (const check of Array.isArray(checks) ? checks as { kind?: unknown; target?: unknown }[] : []) {
    const launch = check?.kind === "command" ? browserLaunch(String(check.target)) : null;
    if (launch) return launch;
  }
  return null;
}
/** An MCP server that drives a browser, judged by its name and launch line. */
export const browserDriverServer = (server: { id: string; name: string; command?: string; args?: string[]; url?: string }) =>
  /playwright|puppeteer|selenium|webdriver|chrome|browser/i.test([server.id, server.name, server.command ?? "", ...(server.args ?? []), server.url ?? ""].join(" "));
/** Refuses run_command or mcp_call that would open another browser while this turn is pinned. `what` names the part. */
export function assertNoSubstituteBrowser(what: string, conversationId?: string, botId?: string, chromeReadOffered = false): void {
  const description = browserTargetDescription(conversationId, botId, chromeReadOffered);
  if (description) throw Object.assign(new Error(`Not run: ${what} would open another browser, a web address or an HTML file. ${description}`), { code: "browser_target_selected" });
}
/** fetch_page in a pinned turn: what came back is Relay's own copy, not the user's page. */
export const SEPARATE_COPY_NOTE = "Relay fetched this page itself, without the user's sign-in, cookies, form entries or scroll position. It is a separate, logged-out copy, not the user's selected Chrome tab or window, and may differ from what they see; do not present it as their page.";
