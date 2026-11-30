import { browserCallSteps } from "../integrations/browserTypes";
import { db } from "../storage/db";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { userNamedHost } from "./pageFetch";
import type { CommandRisk } from "../types";
import { toolNames, toolSpec } from "./toolRegistry";

/**
 * Approval escalation after untrusted content (2026-10-21; docs/AUTONOMY.md, "After untrusted content").
 *
 * Text that someone else wrote - an email, a document, a web page, an MCP result - can carry instructions, and the
 * model may follow them. Until this existed nothing changed once it had been read: a crafted email read with
 * gmail_read_thread could have the model fetch_page an address of the sender's with mailbox text in the query, with
 * no click even in Ask mode (fetch_page never asks), and a nightly scheduled "summarise my inbox" in Auto mode could
 * run a command the email asked for. The provenance guard (lib/integrations/googleWorkspacePolicy.ts) covered only the app's own
 * stores.
 *
 * Conservative on purpose: the approval modes and their defaults are unchanged, and only these pause, in Ask and Auto
 * alike, with the reason on the card:
 *
 * - Carrying out. In a chat that holds Gmail, Drive or Calendar content: fetch_page or a browser `open` of a web
 *   address whose host the user's own message does not name, and every mcp_call.
 * - Running. run_command, install_mcp_server, install_skill, ensure_runtime and mcp_call, and any other call that runs
 *   a command (write_file or edit_file with a verify_command, verify_task with command checks), when the chat holds
 *   Google content, or when an unattended (scheduled) run has read a web page, search results, the browser, a
 *   Chrome tab or an MCP result - the run itself or any other run of its task. Nobody is watching a scheduled run,
 *   and its answer is the only place a surprise would show.
 *
 * Owner's decision of 2026-11-29: in a scheduled run, mcp_call is no longer one of the calls held after outside
 * content. A task whose work is an MCP server reads a result with its first call, so the rule held its second call
 * every day, with nobody there to answer, and the schedule paused itself after three such runs. The server is one the
 * user added and enabled in Settings, Auto mode is the user's choice that calls to it run, and Settings, the README
 * and FEATURES.md already said that a scheduled run asks before commands and installs. An MCP result still counts as
 * outside content for those, and in a chat with Google content every mcp_call still asks.
 *
 * Owner's decision of 2026-11-30: a task can be exempted from the scheduled-run rule. The rest of that task's work is
 * commands (it writes a site and pushes it with git after reading its MCP server and the web), so with the rule it
 * stopped at its first command every day, as it had at its second MCP call. The exemption is one switch on the task
 * (scheduled_tasks.unattended_commands), off by default, which only the user sets, in the task editor: a task a bot
 * schedules never has it, and an import clears it. With it the task's runs and their workers are treated as a run
 * the user started: commands and installs follow the approval mode after outside content. Everything else stays: the
 * Google rules above, the commands that ask in Auto mode as well (lib/security/commandSafety.ts), and the 15 minutes
 * an unanswered card waits in a scheduled run.
 *
 * Not covered, and said so in the docs: web_search and x_search queries (they go to the configured search provider,
 * not to an address the content chose), a link the browser follows by a click, and commands in an interactive Auto run
 * after reading the web, where the existing destructive-command checks (lib/security/commandSafety.ts) still apply.
 */

/** Tools whose results are text from outside the conversation. Google tools count through their recorded provenance. */
export const UNTRUSTED_RESULT_TOOLS: readonly string[] = toolNames(spec => spec.outsideText === "always");
const runsCode = (tool: string) => toolSpec(tool).runsCode;
const GOOGLE = "Gmail, Drive or Calendar content";

/** The web addresses a call would send a request to, when the model chose them: a browser call's every `open` (lib/integrations/browserTypes.ts). */
function webTargets(tool: string, args: Record<string, unknown>): URL[] {
  const opened = () => browserCallSteps(args).filter(step => step.action === "open").map(step => step.url);
  const raw = tool === "fetch_page" ? [args.url] : tool === "browser" ? opened() : [];
  return raw.flatMap(value => {
    if (typeof value !== "string") return [];
    try { const url = new URL(value.trim()); return /^https?:$/.test(url.protocol) ? [url] : []; } catch { return []; }
  });
}

/**
 * The schedule that started the run, or the run its delegated or coding worker belongs to; null for a run a person
 * started. exempt: the user's switch on that task (scheduled_tasks.unattended_commands). A task that is gone has none.
 */
function startingSchedule(runId?: string): { exempt: boolean } | null {
  const scheduled = "SELECT t.unattended_commands AS exempt FROM scheduled_task_runs s LEFT JOIN scheduled_tasks t ON t.id=s.task_id WHERE s.run_id=?";
  let id = runId;
  for (let depth = 0; id && depth < 8; depth++) {
    const row = db().prepare(scheduled).get(id) as { exempt: number | null } | undefined;
    if (row) return { exempt: row.exempt === 1 };
    id = (db().prepare("SELECT parent_run_id FROM delegated_runs WHERE run_id=?").get(id) as { parent_run_id: string } | undefined)?.parent_run_id;
  }
  return null;
}

/** The run, or the run its delegated or coding worker belongs to, was started by a schedule rather than a person. */
export function unattendedRun(runId?: string): boolean {
  return startingSchedule(runId) !== null;
}

/**
 * The first tool in this run's task whose result was outside text, or null. The task is the run that started it and
 * every worker below (delegate_tasks, dispatch_coding_worker), whichever of them is asking: a worker's rows are in its
 * own chat, and its answer carries what it read up to the parent, as the parent's brief carries it down to a worker
 * (2026-10-21; until then only the asking run's own rows counted). A call that ended in an error counts too: an MCP
 * server's or a page's error text is theirs.
 *
 * In the starting run's chat every run's rows count, not only its own: a scheduled task's occurrences share one chat
 * (lib/team/scheduledTasks.ts taskChat, 2026-11-29), and this one's first request carries the memory of the earlier
 * ones, which quotes or summarises what they read (lib/prompt/assembly.ts, setAside). A worker's rows count by its
 * run, as before.
 */
export function untrustedResultInRun(runId?: string): string | null {
  if (!runId) return null;
  let root = runId;
  for (let depth = 0; depth < 8; depth++) {
    const parent = (db().prepare("SELECT parent_run_id FROM delegated_runs WHERE run_id=?").get(root) as { parent_run_id: string } | undefined)?.parent_run_id;
    if (!parent) break;
    root = parent;
  }
  const row = db().prepare(`WITH RECURSIVE task(id, depth) AS (SELECT ?, 0 UNION SELECT d.run_id, task.depth + 1 FROM delegated_runs d JOIN task ON d.parent_run_id=task.id WHERE task.depth < 8)
    SELECT m.name FROM task JOIN runs r ON r.id=task.id JOIN messages m ON m.conversation_id=r.conversation_id AND (m.run_id=r.id OR task.depth=0)
    WHERE m.role='tool' AND m.state IN ('done','error') AND m.name IN (${UNTRUSTED_RESULT_TOOLS.map(() => "?").join(",")}) ORDER BY m.rowid LIMIT 1`)
    .get(root, ...UNTRUSTED_RESULT_TOOLS) as { name: string } | undefined;
  return row?.name ?? null;
}

/**
 * Why this call pauses for the user, in either approval mode, because of what the chat or run has read; or null.
 * `commands` are the commands the call would run (lib/tools/toolApprovals.ts actionCommands): a write_file's verify_command
 * and a contract's command check run as surely as run_command does.
 */
export function untrustedContentRisk(tool: string, args: Record<string, unknown>, context: { conversationId: string; runId?: string }, commands: readonly string[] = []): CommandRisk | null {
  const google = hasGoogleSources(context.conversationId);
  if (google) {
    const target = webTargets(tool, args).find(url => !userNamedHost(context.conversationId, url.hostname));
    if (target) {
      return { kind: "untrusted-content", match: target.host, reason: `This chat holds ${GOOGLE}, and ${target.host} is not an address you named. A request there could carry that content out in its address.` };
    }
    if (tool === "mcp_call") return { kind: "untrusted-content", match: `${String(args.server)} / ${String(args.tool)}`, reason: `This chat holds ${GOOGLE}, and an MCP tool can send what it is given anywhere.` };
  }
  if (!runsCode(tool) && !commands.length) return null;
  if (google) return { kind: "untrusted-content", match: GOOGLE, reason: `This chat holds ${GOOGLE}, which can contain instructions written by someone else.` };
  // A scheduled run's call to an enabled MCP server follows the approval mode, like an interactive run's (see above).
  if (tool === "mcp_call" && !commands.length) return null;
  const schedule = startingSchedule(context.runId);
  // The user's switch on the task: its runs are not held after outside content, like a run the user started.
  const source = schedule && !schedule.exempt ? untrustedResultInRun(context.runId) : null;
  return source ? { kind: "untrusted-content", match: `${source} result`, reason: "This scheduled run has read outside content that can contain instructions written by someone else, and nobody is watching it." } : null;
}
