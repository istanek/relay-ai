import { displayUrl, urlScope } from "../../electron/browser-policy.js";
import { browserBridge } from "./browserGuidance";
import { USER_ENDED, browserViewSession, endBrowserSession } from "./browserTool";
import type { BrowserFrame, BrowserViewStatus } from "./browserTypes";

/**
 * The live view of a conversation's browser session (app/BrowserView.tsx, docs/BROWSER.md "Live view"), behind
 * GET/POST /api/browser and GET /api/browser/frame. It reads main's session (electron/browser-sessions.js view and
 * frame) and the tool's line of what the agent does (lib/integrations/browserTool.ts); it never acts on the page. Frames exist only
 * in main's memory while a viewer polls, go out with no-store and are never written anywhere or given to the model.
 * Pages are origin and path, workspace files relative to the workspace: never a query string, never typed text.
 * With a run id, each function sees only that run's session, so a run's view never shows a later run's page.
 */

/** A conversation or run id as the routes accept it, else null. */
export const idParam = (value: unknown): string | null => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null;

const CLOSED: BrowserViewStatus = Object.freeze({ active: false, page: "", title: "", scope: null, status: "closed", activity: "", errorCount: 0, errors: [], failedCount: 0, seq: 0 }) as BrowserViewStatus;
const cut = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max - 1)}…`;
// A console message can quote a URL with its query (a token, an id): the view shows origin and path, as the address does.
const withoutQueries = (text: string) => text.replace(/\b((?:https?|wss?|file):\/\/[^\s?#'"]*)[?#][^\s'"]*/gi, "$1");
/** Why main closed the session, as the user reads it. */
function endedLine(reason?: string): string {
  if (reason === USER_ENDED) return "You ended the browser session.";
  if (!reason || reason === "closed") return "The browser session has ended.";
  return cut(`The browser session has ended: ${reason}.`, 200);
}

export function browserViewStatus(conversationId: string, runId?: string): BrowserViewStatus {
  const bridge = browserBridge(), session = browserViewSession(conversationId, runId);
  if (!bridge || !session) return CLOSED;
  const facts = bridge.view(session.key), run = session.runId ? { runId: session.runId } : {};
  // The run's first open is under way and main has no window yet: starting, not ended.
  if (!facts.active && session.status !== "idle") return { ...CLOSED, ...run, active: true, status: session.status, activity: session.activity };
  if (!facts.active) return { ...CLOSED, ...run, activity: endedLine(facts.reason) };
  const blank = !facts.url || facts.url === "about:blank", scope = blank ? null : urlScope(facts.url, session.root);
  // Main's wait after an action can outlast the tool's line by nothing; a page that loads by itself shows as loading.
  const status = session.status !== "idle" ? session.status : facts.loading ? "loading" : "idle";
  return { active: true, ...run, page: blank ? "" : displayUrl(facts.url, session.root), title: cut(facts.title, 200), scope: scope === "blocked" ? null : scope, status, activity: session.activity,
    errorCount: facts.errorCount, errors: facts.errors.map(entry => cut(withoutQueries(`${entry.source ? `${entry.source}${entry.line ? `:${entry.line}` : ""} ` : ""}${entry.text}`), 300)),
    failedCount: facts.failedCount, seq: facts.frameSeq };
}

/** The newest frame above `after` for the conversation's (or run's) session, or null; asking renews the viewer's lease in main. */
export function browserViewFrame(conversationId: string, after: number, runId?: string): BrowserFrame | null {
  const bridge = browserBridge(), session = browserViewSession(conversationId, runId);
  return bridge && session ? bridge.frame(session.key, after) : null;
}

/** "End browser session": closes it in main; the agent's next action is told the user ended it. */
export async function endBrowserView(conversationId: string, runId?: string): Promise<{ closed: boolean }> {
  return { closed: await endBrowserSession(conversationId, runId) };
}
