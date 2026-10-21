import { db } from "./db";
import { hasGoogleSources } from "./googleWorkspacePolicy";
import { userNamedHost } from "./pageFetch";
import type { CommandRisk } from "./types";

/**
 * Approval escalation after untrusted content (2026-10-21; docs/AUTONOMY.md, "After untrusted content").
 *
 * Text that someone else wrote - an email, a document, a web page, an MCP result - can carry instructions, and the
 * model may follow them. Until this existed nothing changed once it had been read: a crafted email read with
 * gmail_read_thread could have the model fetch_page an address of the sender's with mailbox text in the query, with
 * no click even in Ask mode (fetch_page never asks), and a nightly scheduled "summarise my inbox" in Auto mode could
 * run a command the email asked for. The provenance guard (lib/googleWorkspacePolicy.ts) covered only the app's own
 * stores.
 *
 * Conservative on purpose: the approval modes and their defaults are unchanged, and only these pause, in Ask and Auto
 * alike, with the reason on the card:
 *
 * - Carrying out. In a chat that holds Gmail, Drive or Calendar content: fetch_page or a browser `open` of a web
 *   address whose host the user's own message does not name, and every mcp_call.
 * - Running. run_command, install_mcp_server, install_skill, ensure_runtime and mcp_call, when the chat holds
 *   Google content, or when an unattended (scheduled) run has read a web page, search results, the browser, a
 *   Chrome tab or an MCP result. Nobody is watching a scheduled run, and its answer is the only place a surprise
 *   would show.
 *
 * Not covered, and said so in the docs: web_search and x_search queries (they go to the configured search provider,
 * not to an address the content chose), a link the browser follows by a click, and commands in an interactive Auto run
 * after reading the web, where the existing destructive-command checks (lib/commandSafety.ts) still apply.
 */

/** Tools whose results are text from outside the conversation. Google tools count through their recorded provenance. */
export const UNTRUSTED_RESULT_TOOLS = ["fetch_page", "browser", "read_chrome_tab", "mcp_call", "web_search", "x_search"] as const;
const RUNNERS = new Set(["run_command", "install_mcp_server", "install_skill", "ensure_runtime", "mcp_call"]);
const GOOGLE = "Gmail, Drive or Calendar content";

/** The web address a call would send a request to, when the model chose it. */
function webTarget(tool: string, args: Record<string, unknown>): URL | null {
  const raw = tool === "fetch_page" ? args.url : tool === "browser" && args.action === "open" ? args.url : undefined;
  if (typeof raw !== "string") return null;
  try { const url = new URL(raw.trim()); return /^https?:$/.test(url.protocol) ? url : null; } catch { return null; }
}

/** The run, or the run its delegated or coding worker belongs to, was started by a schedule rather than a person. */
export function unattendedRun(runId?: string): boolean {
  let id = runId;
  for (let depth = 0; id && depth < 8; depth++) {
    if (db().prepare("SELECT 1 FROM scheduled_task_runs WHERE run_id=?").get(id)) return true;
    id = (db().prepare("SELECT parent_run_id FROM delegated_runs WHERE run_id=?").get(id) as { parent_run_id: string } | undefined)?.parent_run_id;
  }
  return false;
}

/** The first tool in this run whose result was outside text, or null. */
export function untrustedResultInRun(conversationId: string, runId?: string): string | null {
  if (!runId) return null;
  const row = db().prepare(`SELECT name FROM messages WHERE conversation_id=? AND run_id=? AND role='tool' AND state='done' AND name IN (${UNTRUSTED_RESULT_TOOLS.map(() => "?").join(",")}) ORDER BY rowid LIMIT 1`)
    .get(conversationId, runId, ...UNTRUSTED_RESULT_TOOLS) as { name: string } | undefined;
  return row?.name ?? null;
}

/** Why this call pauses for the user, in either approval mode, because of what the chat or run has read; or null. */
export function untrustedContentRisk(tool: string, args: Record<string, unknown>, context: { conversationId: string; runId?: string }): CommandRisk | null {
  const google = hasGoogleSources(context.conversationId);
  if (google) {
    const target = webTarget(tool, args);
    if (target && !userNamedHost(context.conversationId, target.hostname)) {
      return { kind: "untrusted-content", match: target.host, reason: `This chat holds ${GOOGLE}, and ${target.host} is not an address you named. A request there could carry that content out in its address.` };
    }
    if (tool === "mcp_call") return { kind: "untrusted-content", match: `${String(args.server)} / ${String(args.tool)}`, reason: `This chat holds ${GOOGLE}, and an MCP tool can send what it is given anywhere.` };
  }
  if (!RUNNERS.has(tool)) return null;
  if (google) return { kind: "untrusted-content", match: GOOGLE, reason: `This chat holds ${GOOGLE}, which can contain instructions written by someone else.` };
  const source = unattendedRun(context.runId) ? untrustedResultInRun(context.conversationId, context.runId) : null;
  return source ? { kind: "untrusted-content", match: `${source} result`, reason: "This scheduled run has read outside content that can contain instructions written by someone else, and nobody is watching it." } : null;
}
