import { browserCallSteps } from "../integrations/browserTypes";
import { ALLOWED_TASK_COMMANDS, allowedTaskCommands, db, scheduledTaskOf, taskCommandHold } from "../storage/db";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { userNamedHost } from "./pageFetch";
import type { CommandRisk } from "../types";
import { toolNames, toolSpec } from "./toolRegistry";
import { changedFile, sameFolder, storedFiles } from "./taskCommands";
import { resolveInside } from "./workspace";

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
 * Owner's decision of 2026-12-05: a read of the team board (team_board, lib/team/teamBoard.ts) is one of the results
 * that count as outside content. What a teammate noted or answered can repeat a page it read, and the board also shows
 * workers of the task's earlier attempts, whose rows the query below does not reach.
 *
 * Owner's decision of 2026-12-16: a scheduled run that is given its task's previous answer counts as having read
 * outside content when the run that wrote that answer had. A task can be set to tell each run what the last one
 * reported (lib/team/lastReport.ts), so that a daily summary does not repeat itself. That answer can repeat what its
 * run read, and it reaches the next run in the run's own context, where no tool result marks it: without this rule
 * a page read on Monday could have Tuesday's run execute a command, with nothing held. Asked "Smím N10 postavit jako
 * volbu u úlohy, včetně zpřísnění ochrany před cizím obsahem?", the owner answered "Ano, postav". The rule only
 * tightens: the mark passes from run to run for as long as answers are passed on, the task's own switch
 * (unattended_commands) exempts it as it exempts any outside content, and an answer from a chat that holds Google
 * content is never passed on at all.
 *
 * Owner's decision of 2026-12-18: a scheduled run counts what earlier runs in its chat read.
 * Until now every occurrence had a chat of its own, and the one run that shared a chat with another, the continuation
 * of an interrupted occurrence (continueTask in lib/team/scheduledTasks.ts), did not count what the run it continues
 * had read: the rows are the same chat's, under another run. A task that keeps to one chat, and a reminder a bot sets
 * for its own chat (scheduled_tasks.same_chat), put a whole chat before a run nobody watches: its earlier answers
 * and tool results can repeat a page, as a passed-on report can. Asked "Schvalujete zpřísnění ochrany: naplánovaný běh
 * počítá i cizí obsah z dřívějších běhů v témž chatu?", the owner answered "Ano, schvaluji". The rule only tightens,
 * and the task's own switch exempts it as it exempts any outside content.
 *
 * Owner's decision of 2026-12-18: a scheduled run counts an excerpt of an earlier run that the bot's memory put
 * before it. The prompt head of every run ends with excerpts of the bot's two most relevant
 * journal entries: an earlier run's request and answers (agentSnapshot in lib/memory/agentMemory.ts). An answer can
 * repeat what its run read, and the excerpt reaches a scheduled run in its own context, where no tool result marks
 * it, as a passed-on report did before 2026-12-16. Which run was given whose excerpts is recorded when the head is
 * handed to it (memory_excerpts, lib/prompt/promptHead.ts). A run started by a schedule counts as having read outside
 * content when it, or a worker below it, was given an excerpt of a run that had; that run then counts in turn, so the
 * mark goes on from run to run as a report's does. It was built as a proposal on the owner's general word of that
 * night ("ok, pokracuj, jdu spat, do dalsiho release udelej vsechny zbyvajici body co na chybi"). Asked afterwards
 * "Schvalujete zpřísnění: úryvek paměti z běhu, který četl cizí obsah, se počítá jako cizí obsah?", he answered
 * "Ano, schvaluji". The rule only tightens: nothing changes for a run a person started, and the task's own switch
 * exempts it as it exempts any outside content.
 *
 * Owner's decision of 2026-12-18: a scheduled task can be allowed commands. Until now the only way round the
 * scheduled-run rule was the task's switch, which lifts the whole rule for that task. Between the two stands a list
 * the user keeps for the task: a run that the schedule started, and that would wait because of outside content, runs
 * a command without waiting when its exact text is on its task's list. Asked "Schvalujete, aby úloha po cizím obsahu
 * směla bez čekání spustit příkazy ze svého seznamu?", the owner answered "Ano, schvaluji". This loosens the rule
 * for a task without the switch, so it is his exception to rule 3 of AGENTS.md, in a commit of its own. What keeps it
 * narrow, as it was proposed to him:
 *
 * - A command reaches the list only by the user's answer on a card, and leaves it by the user's hand in Tasks: on
 *   the card of a command that waits for this very reason (lib/tools/toolApprovals.ts,
 *   lib/tools/toolApprovalPolicy.ts), or on the card that confirms a task a bot schedules, where the bot may ask for
 *   commands and the user allows all, some or none (asked "Smí bot navrhnout příkazy už na kartě plánu, kterou
 *   potvrzujete?", the owner answered "udelej oba dva body", 2026-12-18). No bot, no import and no setting writes one.
 * - The text is exact, with no patterns, and the call is run_command in the foreground. A command that another call
 *   runs with it (a write's verify_command, a contract's checks), a background server, an installation and a
 *   worker's command wait as before.
 * - It is the list of one task, bound to the bot and the folder the task had when the command was allowed.
 * - The places in the folder that the command names are kept with their fingerprints, and the command waits again
 *   when one differs (lib/tools/taskCommands.ts). The whole list waits again once a run of the task that had read
 *   outside content writes a script or a file that steers commands, until the user lifts that hold
 *   (lib/tools/toolApprovals.ts).
 * - The rules beside this one are untouched: a chat with Google content, and the commands that ask in every run
 *   (lib/security/commandSafety.ts), ask for a listed command as for any other.
 *
 * A scheduled run is told the commands of its task's list that would run now (commandsToTell in
 * lib/team/scheduledTasks.ts; asked "Smí naplánovaný běh dostat ve svém zadání seznam příkazů, které má povolené?", he
 * answered "Ano, smí"). Telling allows nothing: what runs is decided here, at the call.
 *
 * Not covered, and said so in the docs: web_search and x_search queries (they go to the configured search provider,
 * not to an address the content chose), a link the browser follows by a click, and commands in an interactive Auto run
 * after reading the web, where the existing destructive-command checks (lib/security/commandSafety.ts) still apply.
 * Nor what else of earlier work reaches a run: the notes and learned procedures in the bot's memory, which a model
 * wrote from a run that may have read outside content, and what session_search and history_recall return of earlier
 * chats (lib/tools/toolRegistry.ts counts both as never outside text).
 */

/** What a run is said to have read when its task's previous answer was put before it and the run that wrote that
 * answer had read outside content (carried_reports, written when the run was claimed, as lib/team/lastReport.ts decided). */
export const CARRIED_REPORT = "the previous run's report";
/** What a scheduled run is said to have read when a run that worked in its chat before it had read outside content. */
export const EARLIER_IN_CHAT = "an earlier run in this chat";
/** What a scheduled run is said to have read when its prompt head, or a worker's, held an excerpt of an earlier run
 * from the bot's memory and that run had read outside content (memory_excerpts, written when the head was handed out). */
export const MEMORY_EXCERPT = "an excerpt of an earlier run in the bot's memory";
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
 * server's or a page's error text is theirs. Where no tool of the task read outside text, CARRIED_REPORT when the
 * task's previous answer was put before the run and came from a run that had (2026-12-16), and then, for a run started
 * by a schedule, EARLIER_IN_CHAT when a run that worked in its chat before it had (2026-12-18) and MEMORY_EXCERPT when
 * the task was given an excerpt of such a run from the bot's memory (2026-12-18).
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
    SELECT m.name FROM task JOIN runs r ON r.id=task.id JOIN messages m ON m.conversation_id=r.conversation_id AND m.run_id=r.id
    WHERE m.role='tool' AND m.state IN ('done','error') AND m.name IN (${UNTRUSTED_RESULT_TOOLS.map(() => "?").join(",")}) ORDER BY m.rowid LIMIT 1`)
    .get(root, ...UNTRUSTED_RESULT_TOOLS) as { name: string } | undefined;
  if (row) return row.name;
  const carried = db().prepare("SELECT outside FROM carried_reports WHERE run_id=?").get(root) as { outside: number } | undefined;
  if (carried?.outside === 1) return CARRIED_REPORT;
  if (!startingSchedule(root)) return null;
  if (earlierRunReadOutside(root)) return EARLIER_IN_CHAT;
  return givenOutsideExcerpt(root) ? MEMORY_EXCERPT : null;
}

/**
 * What this chat had read from outside before the run's present call, in words for a card, or null. For the schedule
 * card, which says so when a bot asks there for commands to be allowed (lib/tools/toolApprovals.ts): the run's own
 * task as untrustedResultInRun sees it, an earlier run in the chat whoever started this one, and Google content.
 * It reads only; nothing is held or let through by it.
 */
export function outsideContentBefore(context: { conversationId: string; runId?: string }): string | null {
  if (hasGoogleSources(context.conversationId)) return GOOGLE;
  const source = untrustedResultInRun(context.runId);
  if (source) return [CARRIED_REPORT, EARLIER_IN_CHAT, MEMORY_EXCERPT].includes(source) ? source : `a ${source} result`;
  return context.runId && earlierRunReadOutside(context.runId) ? EARLIER_IN_CHAT : null;
}

/**
 * Whether the run, or a worker below it, was handed a prompt head with an excerpt of an earlier run that had read
 * outside content. The record was written when the head was handed out; this reads it for the whole task.
 */
function givenOutsideExcerpt(root: string): boolean {
  return Boolean(db().prepare(`WITH RECURSIVE task(id, depth) AS (SELECT ?, 0
      UNION SELECT d.run_id, task.depth + 1 FROM delegated_runs d JOIN task ON d.parent_run_id=task.id WHERE task.depth < 8)
    SELECT 1 FROM task JOIN memory_excerpts e ON e.run_id=task.id WHERE e.outside=1 LIMIT 1`).get(root));
}

/**
 * Whether a run that worked in this run's chat before it read outside text: by its own tools, by a worker below it, or
 * by a report that was passed to it. The chat's history is before this run as that report would be.
 */
function earlierRunReadOutside(runId: string): boolean {
  return Boolean(db().prepare(`WITH RECURSIVE task(id, depth) AS (
      SELECT earlier.id, 0 FROM runs mine JOIN runs earlier ON earlier.conversation_id=mine.conversation_id
        WHERE mine.id=? AND earlier.rowid<mine.rowid
      UNION SELECT d.run_id, task.depth + 1 FROM delegated_runs d JOIN task ON d.parent_run_id=task.id WHERE task.depth < 8)
    SELECT 1 FROM task JOIN runs r ON r.id=task.id
    WHERE EXISTS (SELECT 1 FROM carried_reports c WHERE c.run_id=r.id AND c.outside=1)
      OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=r.conversation_id AND m.run_id=r.id AND m.role='tool' AND m.state IN ('done','error')
        AND m.name IN (${UNTRUSTED_RESULT_TOOLS.map(() => "?").join(",")})) LIMIT 1`).get(runId, ...UNTRUSTED_RESULT_TOOLS));
}

/** The one call a task can be allowed: a command run in the foreground, by its exact text. */
const plainCommand = (tool: string, args: Record<string, unknown>): string | null => tool === "run_command" && typeof args.command === "string"
  && args.command !== "" && args.background !== true && args.stop !== true ? args.command : null;

/**
 * Whether the command is one the user allowed the task whose schedule started this run. null: it is not on that task's
 * list, or the call or the run is not one a list covers. waits: null when it runs, otherwise why it waits all the same,
 * as the card says it after the rule's own reason.
 */
export function allowedForTask(tool: string, args: Record<string, unknown>, runId?: string, workspace?: string): { waits: string | null } | null {
  const command = plainCommand(tool, args), task = command !== null && runId && workspace ? scheduledTaskOf(runId) : undefined;
  if (command === null || !task?.own || !workspace) return null;
  const row = allowedTaskCommands(task.id).find(item => item.command === command);
  if (!row) return null;
  const mine = "You allowed this command for the task, but";
  if (row.bot_id !== task.bot_id || !sameFolder(row.workspace, workspace) || !sameFolder(task.workspace, workspace)) {
    return { waits: `${mine} for another bot or folder than the task has now.` };
  }
  const hold = taskCommandHold(task.id);
  if (hold) {
    return { waits: `${mine} the task's allowed commands are on hold: a run of it that had read outside content wrote ${hold.path}.`
      + " Look at that file, then lift the hold under More on the task in Tasks." };
  }
  const changed = changedFile(storedFiles(row.files), workspace, resolveInside);
  return { waits: changed ? `${mine} ${changed}.` : null };
}

/**
 * The task a card may offer this command for (the request's taskAllow, lib/tools/toolApprovals.ts): the scheduled task
 * whose own run asks, in the task's folder, while its allowed commands are not on hold and its list has room or holds
 * the command already. Never in a chat with Google content, whose rule no list lifts.
 */
export function taskToAllowFor(tool: string, args: Record<string, unknown>, context: { conversationId: string; runId?: string },
  workspace: string): { id: string; name: string } | null {
  const command = plainCommand(tool, args), task = command !== null && context.runId ? scheduledTaskOf(context.runId) : undefined;
  if (command === null || !task?.own || !sameFolder(task.workspace, workspace)) return null;
  if (hasGoogleSources(context.conversationId) || taskCommandHold(task.id)) return null;
  const rows = allowedTaskCommands(task.id);
  return rows.length < ALLOWED_TASK_COMMANDS || rows.some(row => row.command === command) ? { id: task.id, name: task.name } : null;
}

/**
 * Why this call pauses for the user, in either approval mode, because of what the chat or run has read; or null.
 * `commands` are the commands the call would run (lib/tools/toolApprovals.ts actionCommands): a write_file's verify_command
 * and a contract's command check run as surely as run_command does. `workspace`: the folder the call works in; without
 * it no command counts as one its task was allowed.
 */
export function untrustedContentRisk(tool: string, args: Record<string, unknown>, context: { conversationId: string; runId?: string },
  commands: readonly string[] = [], workspace?: string): CommandRisk | null {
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
  // A command the user allowed this task runs as it would have before anything was read (2026-12-18, above).
  const listed = source ? allowedForTask(tool, args, context.runId, workspace) : null;
  if (listed && listed.waits === null) return null;
  const also = listed?.waits ? ` ${listed.waits}` : "";
  if (source === CARRIED_REPORT) {
    return { kind: "untrusted-content", match: source, reason: "This scheduled run was told what the task's previous run reported, and that run"
      + ` had read outside content, which can contain instructions written by someone else. Nobody is watching it.${also}` };
  }
  if (source === EARLIER_IN_CHAT) {
    return { kind: "untrusted-content", match: source, reason: "This scheduled run works in a chat where an earlier run read outside content, which can"
      + ` contain instructions written by someone else. Nobody is watching it.${also}` };
  }
  if (source === MEMORY_EXCERPT) {
    return { kind: "untrusted-content", match: source, reason: "This scheduled run was given an excerpt of an earlier run from the bot's memory, and that run"
      + ` had read outside content, which can contain instructions written by someone else. Nobody is watching it.${also}` };
  }
  return source ? { kind: "untrusted-content", match: `${source} result`,
    reason: `This scheduled run has read outside content that can contain instructions written by someone else, and nobody is watching it.${also}` } : null;
}
