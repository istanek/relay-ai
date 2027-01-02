import { randomUUID, createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { AsyncResource } from "node:async_hooks";
import { db, delegatedParentRun, getAgentState, getRun } from "../storage/db";
import { ALLOWED_TASK_COMMANDS, allowTaskCommand, allowedTaskCommands, holdTaskCommands, scheduledTaskOf, taskCommandHold } from "../storage/db";
import { harnessSettings, saveHarnessSettings } from "../storage/harnessSettings";
import { canAllowForTask, canStopAskingForApproval, nobodyAnswers } from "./toolApprovalPolicy";
import { toolSpec } from "./toolRegistry";
import { pauseRunForApproval, stopRun } from "../agent/runs";
import type { ToolContext } from "./tools";
import type { ScheduledTaskPreview, ToolApprovalRequest } from "../types";
import type { BotHandoff } from "../team/botTypes";
import type { BrowserApprovalPreview } from "../integrations/browserTypes";
import { taskContext } from "../team/taskCoordinator";
import { appendTaskEvent, taskTransaction } from "../storage/taskSchema";
import { getBot } from "../team/bots";
import { resolveEndpoint } from "../models/provider";
import { assertGoogleConversationAccess, googleAccountsForBot } from "../integrations/googleWorkspacePolicy";
import { resolveInside, liesBelow, MAX_READ_BYTES, readWorkspaceFile, previewTextEdit, previewLineEdit } from "./workspace";
import { destructiveCommand, hostPersistenceRisk, keyStoreReach, mcpServerReach } from "../security/commandSafety";
import type { CommandRisk } from "../types";
import { log } from "../platform/log";
import { codingParentRun } from "../team/codingOrchestrationState";
import { assertComputerToolAccess } from "../security/computerAccess";
import { assertProjectCheckInputs, type ProjectCheckPlan } from "../review/projectChecks";
import { taskToAllowFor, unattendedRun, untrustedContentRisk, untrustedResultInRun } from "./untrustedContent";
import { changedFile, commandFiles, sameFolder, steersCommands } from "./taskCommands";
import { needsAttention } from "../platform/attention";
import { isCodingWorker, isWorker } from "../team/workerPolicy";
import { assertRunMayAct } from "../agent/runLifecycle";

/** commands: what the user allowed with a schedule card's second answer (offeredCommands below); none for any other card. */
type Pending = { request: ToolApprovalRequest; decide: (approved: boolean, commands?: readonly string[]) => void; verify: () => string };
const shared = globalThis as typeof globalThis & { sparkToolApprovals?: Map<string, Pending> };
const pending = () => shared.sparkToolApprovals ??= new Map();
/**
 * The desktop shell is told that a run is waiting, so it can say so outside the app: the window may be behind
 * something else or minimised, and a paused run is silent. Installed by electron/main.js; absent in the browser
 * and in tests, where this does nothing.
 */
const announceApproval = (request: ToolApprovalRequest) => {
  try { (globalThis as { __sparkChatApprovalWaiting?: (request: ToolApprovalRequest) => void }).__sparkChatApprovalWaiting?.(request); }
  catch { /* A shell that cannot be told must never hold up the run. */ }
  // A run nobody started by hand waits in a chat nobody has open, and only for minutes (UNATTENDED_APPROVAL_MS). The
  // hook above speaks up only while the window is not in front; this says it either way (lib/platform/attention.ts).
  // What is approved, by whom and for how long is unchanged.
  try {
    if (unattendedRun(request.runId)) {
      needsAttention({ kind: "unattended_approval", title: "A scheduled run waits for your approval", conversationId: request.conversationId,
        reason: `It asks to use ${request.tool}. It waits ${UNATTENDED_APPROVAL_MS / 60_000} minutes, then stops without that action.` });
    }
  } catch { /* As above. */ }
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function approvalBinding(request: ToolApprovalRequest, context: ToolContext): string {
  const run = getRun(request.runId);
  if (!run || run.status !== "running") throw new Error("This approval's attempt is no longer running.");
  assertRunMayAct(db(), request.runId);
  const actor = context.bot?.id ?? request.handoff?.from.id ?? (run.bot_snapshot ? JSON.parse(run.bot_snapshot).id : "spark");
  assertGoogleConversationAccess(request.conversationId, actor);
  const profile = getBot(actor), endpoint = resolveEndpoint(context.endpoint || profile.endpoint || run.endpoint);
  // A schedule binds the bot that will own it: a model or connection change before the decision invalidates the request.
  const target = request.handoff ? getBot(request.handoff.to.id) : request.schedule ? getBot(request.schedule.bot.id) : null;
  const targetEndpoint = target ? resolveEndpoint(target.endpoint || endpoint.id) : null;
  if (request.tool === "verify_task" && request.args.projectChecks) assertProjectCheckInputs(request.args.projectChecks as ProjectCheckPlan, request.workspace);
  let file: unknown = null;
  if (["write_file", "edit_file"].includes(request.tool) && typeof request.args.path === "string") {
    const target = resolveInside(request.args.path, request.workspace);
    try {
      const info = statSync(target);
      if (!info.isFile() || info.size > MAX_READ_BYTES) throw new Error("Approval requires an inspectable workspace text file.");
      file = { path: target, sha256: createHash("sha256").update(readFileSync(target)).digest("hex") };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      file = { path: target, absent: true };
    }
  }
  // Never persist credentials; hash the effective recipient configuration and
  // permission set. OAuth credential refresh is not a grant change.
  return digest({ runId: run.id, actor, profile, endpoint, model: context.model || profile.model || run.model,
    target, targetEndpoint, targetModel: target ? target.model || context.model || run.model : null,
    grants: googleAccountsForBot(actor).map(account => ({ id: account.id, services: account.services, calendarIds: account.calendarIds })), file,
    ...(request.tool === "verify_task" ? { contract: getAgentState(request.conversationId).contract } : {}) });
}

function persistApproval(request: ToolApprovalRequest, context: ToolContext): () => string {
  const task = taskContext(request.runId)!;
  const verify = AsyncResource.bind(() => approvalBinding(request, context));
  const binding = verify();
  taskTransaction(db(), () => {
    db().prepare("INSERT INTO task_approvals (id,run_id,task_id,request,action_digest,actor_binding,state,created,expires) VALUES (?,?,?,?,?,?,'pending',?,?)")
      .run(request.id, request.runId, task.taskId, JSON.stringify(request), digest(request), binding, request.created, request.created + (unattendedRun(request.runId) ? UNATTENDED_APPROVAL_MS : 24 * 60 * 60 * 1000));
    appendTaskEvent(db(), task.taskId, request.runId, "approval_requested", { approvalId: request.id, tool: request.tool });
  });
  return verify;
}

function expireApproval(id: string, reason: string) {
  const row = db().prepare("SELECT task_id,run_id FROM task_approvals WHERE id=? AND state IN ('pending','approved')").get(id) as { task_id: string; run_id: string } | undefined;
  if (!row) return;
  taskTransaction(db(), () => {
    db().prepare("UPDATE task_approvals SET state='expired',reason=? WHERE id=? AND state IN ('pending','approved')").run(reason, id);
    appendTaskEvent(db(), row.task_id, row.run_id, "approval_expired", { approvalId: id, reason });
  });
}

export function pendingApprovals(conversationId: string) {
  return [...pending().values()].map(entry => {
    // A teammate's own chat is hidden while it works. Its request belongs in the chat of the run that delegated it:
    // a specialist's or consultant's used to wait there unseen, with the parent's clock running (audit 2026-11-11).
    const parentRunId = delegatedParentRun(entry.request.runId);
    if (!parentRunId) return entry.request;
    return { ...entry.request, parentRunId, ...(codingParentRun(entry.request.runId) ? {} : { teammate: true }) };
  }).filter(request => getRun(request.runId)?.status === "running" &&
    (request.conversationId === conversationId || getRun(request.parentRunId ?? "")?.conversation_id === conversationId));
}

/**
 * The user's "Approve and allow for this task" (owner's decision of 2026-12-18; lib/tools/toolApprovalPolicy.ts says
 * which card may be answered so, lib/tools/untrustedContent.ts what the list then does). Asked "Schvalujete, aby
 * úloha po cizím obsahu směla bez čekání spustit příkazy ze svého seznamu?", the owner answered "Ano, schvaluji"; his
 * exception to rule 3 of AGENTS.md, in a commit of its own.
 *
 * Written inside the decision's transaction, so a list that cannot be written leaves the action unapproved, and only
 * with what the card showed: the task, the folder and the command are the request's, which the caller cannot edit,
 * and the fingerprints are those taken when the card was raised. A file that changed while the card waited, a task
 * that changed, a hold or a full list refuse the decision like any other change under a card: the run stops and
 * nothing is executed.
 */
function allowForTask(request: ToolApprovalRequest) {
  const offer = request.taskAllow!, task = scheduledTaskOf(request.runId), command = String(request.args.command);
  const refuse = (what: string) => new Error(`${what} No action was executed and nothing was allowed.`);
  if (!task?.own || task.id !== offer.taskId || !sameFolder(task.workspace, request.workspace)) throw refuse("This command's task changed while it waited.");
  if (taskCommandHold(task.id)) throw refuse("The task's allowed commands were put on hold while this command waited.");
  const rows = allowedTaskCommands(task.id);
  if (rows.length >= ALLOWED_TASK_COMMANDS && !rows.some(row => row.command === command)) {
    throw refuse(`This task already has ${ALLOWED_TASK_COMMANDS} allowed commands; remove one under More on the task in Tasks.`);
  }
  const changed = changedFile(offer.files, request.workspace, resolveInside, "when this card was raised");
  if (changed) throw refuse(`While this command waited, a file it names changed: ${changed}.`);
  allowTaskCommand(task, request.workspace, command, JSON.stringify(offer.files), Date.now());
}

/**
 * The look at the disk the command review gets for one command of an action: only for a command that starts in the
 * working folder, which is run_command's own and a write's verify_command. A check of verify_task may run in its
 * package's folder, which is not told here, so its commands are judged as they are written.
 *
 * What a task may be allowed in advance gets the same look: the list a card raised by outside content offers
 * (taskAllowance), by this function, and a schedule card's offer (offeredCommands), whose commands a later run starts
 * in the working folder. Owner's decision of 2026-12-21 under rule 3 of AGENTS.md: asked "Smí karta plánu nabízet
 * úklid úplnou cestou mezi příkazy povolené úloze?", the owner answered "Ano, i na kartě". Before the rule on full
 * paths such a cleanup was refused there as a command that asks in every run. The disk is looked at when the card
 * is made, and the run judges the command again before it starts it.
 */
const diskFor = (tool: string, args: Record<string, unknown>, workspace: string, checks: { target: string; script?: string }[]) => {
  const elsewhere = new Set(checks.flatMap(check => [check.target, ...(check.script ? [check.script] : [])]));
  const here = new Set([tool === "run_command" ? args.command : undefined, args.verify_command].filter(command => typeof command === "string"));
  const below = liesBelow(workspace);
  return (command: string) => here.has(command) && !elsewhere.has(command) ? below : undefined;
};

/** How many commands one schedule card may offer, and how long one may be: what a run can be told (lib/team/scheduledTasks.ts). */
export const SCHEDULE_COMMANDS = 5, SCHEDULE_COMMAND_CHARS = 300;
type OfferedCommand = NonNullable<ScheduledTaskPreview["commands"]>[number];
/**
 * The commands a bot asks to have allowed for the task it schedules (schedule_task's allowed_commands), as the
 * schedule card carries them: each with the places it names and their fingerprints as they are now.
 *
 * Owner's decision of 2026-12-18, his exception to rule 3 of AGENTS.md like the list itself. Asked "Smí bot navrhnout
 * příkazy už na kartě plánu, kterou potvrzujete?", he answered "udelej oba dva body". It is a second way for a
 * command to reach a task's list, and like the first it is the user's answer on a card: the card lists the commands,
 * "Create task" allows none of them, and its second answer allows those the user left ticked. What a bot may ask for
 * is what the other card may offer: not a command that asks in every run (lib/security/commandSafety.ts), not one
 * whose files cannot be kept, one line of a length a run can be told, and few. A request that breaks one of these is
 * refused whole, with the reason for the model, before the user is asked anything.
 */
export function offeredCommands(proposed: unknown, workspace: string): OfferedCommand[] {
  if (proposed === undefined) return [];
  if (!Array.isArray(proposed) || proposed.some(item => typeof item !== "string")) throw new Error("allowed_commands must be a list of command texts.");
  const commands = [...new Set(proposed as string[])];
  if (commands.length > SCHEDULE_COMMANDS) {
    throw new Error(`allowed_commands takes at most ${SCHEDULE_COMMANDS} commands. Name only those the task cannot do without.`);
  }
  return commands.map(command => {
    if (!command.trim() || command.length > SCHEDULE_COMMAND_CHARS || /[\u0000-\u001f\u007f]/.test(command)) {
      throw new Error(`A command in allowed_commands must be one line of at most ${SCHEDULE_COMMAND_CHARS} characters.`);
    }
    const risk = destructiveCommand(command, workspace, liesBelow(workspace)) ?? hostPersistenceRisk(command);
    const refused = (why: string) => new Error(`This command cannot be allowed in advance: ${command} (${why}) Leave it out of allowed_commands.`);
    if (risk) throw refused(`it asks the user in every run. ${risk.reason}`);
    try { return { command, files: commandFiles(command, workspace, resolveInside) }; }
    catch (error) { throw refused(error instanceof Error ? error.message : String(error)); }
  });
}
/**
 * The commands the user allowed on the schedule card, written to the list of the task that was just created. Only
 * commands that card offered, only for a task in the folder the card's fingerprints were taken in, and not one whose
 * file changed since: that one is left out and waits like any command. Returns what was written.
 */
export function allowOfferedCommands(task: { id: string; bot_id: string; workspace: string }, offers: readonly OfferedCommand[],
  chosen: readonly string[], workspace: string): string[] {
  if (!chosen.length || !sameFolder(task.workspace, workspace)) return [];
  const written: string[] = [];
  for (const offer of offers.slice(0, SCHEDULE_COMMANDS)) {
    if (!chosen.includes(offer.command) || changedFile(offer.files, workspace, resolveInside)) continue;
    allowTaskCommand(task, task.workspace, offer.command, JSON.stringify(offer.files), Date.now());
    written.push(offer.command);
  }
  return written;
}
/** A file that changed while a schedule card waited refuses the answer that allows its command, as on the other card. */
function assertOffersUnchanged(request: ToolApprovalRequest, commands: readonly string[]) {
  for (const offer of request.schedule?.commands ?? []) {
    const changed = commands.includes(offer.command) ? changedFile(offer.files, request.workspace, resolveInside, "when this card was raised") : null;
    if (changed) {
      throw new Error(`While this card waited, a file one of its commands names changed: ${changed}. Nothing was scheduled and nothing was allowed.`);
    }
  }
}

/**
 * What the user's answer to a card carries beyond yes or no. stopAsking: "Approve and enable Auto for all" (Auto mode
 * from here on). forTask: "Approve and allow for this task". commands: those of a schedule card that "Create task and
 * allow N commands" allows. Each is refused below unless the card is one that may be answered so.
 */
export type ApprovalAnswer = { stopAsking?: boolean; forTask?: boolean; commands?: readonly string[] };

export function decideApproval(id: string, runId: string, approved: boolean, answer: ApprovalAnswer = {}) {
  const { stopAsking = false, forTask = false, commands = [] } = answer;
  const entry = pending().get(id);
  if (!entry || entry.request.runId !== runId || getRun(runId)?.status !== "running") throw new Error("This approval request has expired or was already answered.");
  if (stopAsking && (!approved || !canStopAskingForApproval(entry.request))) {
    throw new Error("This action requires individual approval. Choose Approve once; Auto mode does not remove this requirement.");
  }
  if (forTask && (!approved || !canAllowForTask(entry.request))) {
    throw new Error("This command cannot be allowed for a task. Choose Approve once.");
  }
  const offered: readonly OfferedCommand[] = entry.request.schedule?.commands ?? [];
  if (commands.length && (!approved || commands.some(command => !offered.some(offer => offer.command === command)))) {
    throw new Error("Only commands this card lists can be allowed with it, and only by creating the task.");
  }
  try {
    const currentBinding = approved ? entry.verify() : null;
    taskTransaction(db(), () => {
      const stored = db().prepare("SELECT * FROM task_approvals WHERE id=? AND run_id=? AND state='pending'").get(id, runId) as { task_id: string; action_digest: string; actor_binding: string; expires: number } | undefined;
      if (!stored || stored.expires <= Date.now() || stored.action_digest !== digest(entry.request) || approved && stored.actor_binding !== currentBinding) throw new Error("This approval expired or its action, model, permissions or file changed. No action was executed.");
      const changed = db().prepare("UPDATE task_approvals SET state=?,decided=?,consumed=? WHERE id=? AND state='pending'")
        .run(approved ? "consumed" : "denied", Date.now(), approved ? Date.now() : null, id);
      if (changed.changes !== 1) throw new Error("This approval was already consumed.");
      appendTaskEvent(db(), stored.task_id, runId, "approval_decided", { approvalId: id, approved, consumed: approved });
      if (forTask) { allowForTask(entry.request); appendTaskEvent(db(), stored.task_id, runId, "command_allowed_for_task", { approvalId: id }); }
      if (commands.length) assertOffersUnchanged(entry.request, commands);
      // The mode changes only with a valid decision, before the waiting action resumes. A stale or invalid card
      // must not change approvals for other bots, and a failed save must not leave the action approved.
      if (stopAsking) saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
    });
  } catch (error) {
    expireApproval(id, error instanceof Error ? error.message : String(error));
    stopRun(runId);
    throw error;
  }
  // Consume the exact pending request once; callers cannot edit its arguments.
  pending().delete(id);
  log("info", "approval.decided", { runId, tool: entry.request.tool, approved, risk: entry.request.risk?.kind ?? null, ...(forTask ? { forTask: true } : {}),
    ...(commands.length ? { allowedCommands: commands.length } : {}) });
  // Declining a transfer, a schedule or a browser action is an answer the agent continues from; declining an action stops the run.
  if (!approved && !entry.request.handoff && !entry.request.schedule && !entry.request.browser) {
    stopRun(runId);
    const parent = codingParentRun(runId); if (parent) stopRun(parent);
  }
  entry.decide(approved, commands);
}

/** Commands an action would run: the command itself, a fused verification, or the contract's command checks. */
function actionCommands(tool: string, args: Record<string, unknown>, checks: { target: string; script?: string }[]): string[] {
  const commands = checks.flatMap(check => [check.target, ...(check.script ? [check.script] : [])]);
  if (tool === "run_command" && typeof args.command === "string") commands.push(args.command);
  if (typeof args.verify_command === "string") commands.push(args.verify_command);
  return commands;
}

/**
 * install_mcp_server starts a stdio server the model chose: its command, arguments and folder are judged like
 * run_command's, and a folder it is given that holds the profile too (lib/security/commandSafety.ts); commandEnvironment counts
 * such servers among the processes the model controls (lib/security/commandEnvironment.ts).
 */
function serverRisk(tool: string, args: Record<string, unknown>, workspace: string): CommandRisk | null {
  if (tool !== "install_mcp_server" || typeof args.command !== "string" || !args.command) return null;
  const parts = Array.isArray(args.args) ? args.args.filter((arg): arg is string => typeof arg === "string") : [];
  return mcpServerReach(args.command, parts, typeof args.cwd === "string" ? args.cwd : "", workspace);
}

// Files a runtime, shell or package manager runs as written. Reports and data (md, txt, html, json, csv, xml, yaml) are
// not judged: a security digest names DPAPI or Local State without running anything.
const SCRIPT = /\.(?:[cm]?[jt]sx?|pyw?|ipynb|ps[dm]?1|bat|cmd|sh|bash|zsh|fish|vb[se]|jse|wsf|hta|rb|pl|php|lua|go|cs|csx|java|kts?)$|(?:^|[\\/])(?:package\.json|makefile|justfile|dockerfile)$/i;
/**
 * The text a write would place in a script. In Auto mode its reach for the key files or DPAPI is checked, since a model
 * can write a script and then run it with an innocuous-looking command (`node x.js`). A file without an extension counts
 * when the new file starts with `#!` (a hook, a bin entry).
 */
function writtenText(tool: string, args: Record<string, unknown>, workspace: string): string | null {
  const path = typeof args.path === "string" ? args.path : "", text = tool === "write_file" ? args.content : tool === "edit_file" ? args.new_text : undefined;
  if (typeof text !== "string") return null;
  const extensionless = !/\.[^\\/]*$/.test(path);
  if (!SCRIPT.test(path) && !extensionless) return null;
  if (tool === "edit_file") {
    // A fragment can turn Get-ScheduledTask into Register-ScheduledTask. Judge the resulting script using the same
    // pure replacement as the writer; approvalBinding binds its current hash, and the writer checks freshness again.
    try {
      const file = readWorkspaceFile(path, workspace), existing = file.content;
      if (!SCRIPT.test(path) && !existing.startsWith("#!")) return null;
      if (args.start_line !== undefined || args.end_line !== undefined)
        return previewLineEdit(existing, Number(args.start_line), Number(args.end_line), text);
      if (typeof args.old_text === "string") {
        const result = previewTextEdit(existing, args.old_text, text);
        // Auto mode may return immediately. Bind that inspected post-image to the same file version too.
        if (args.expected_hash === undefined) args.expected_hash = file.sha256;
        return result;
      }
    } catch { /* Invalid edits still fail in the writer; inspect any independently risky new text before that. */ }
  }
  return SCRIPT.test(path) || text.startsWith("#!") ? text : null;
}

/**
 * A run of a scheduled task that has read outside content is about to write a script, or a file that steers commands
 * (lib/tools/taskCommands.ts). From here on the commands the user allowed that task wait again, until the user lifts
 * the hold under the task in Tasks: an allowed `node scripts/report.mjs` is bound to that one file and not to a module
 * it loads, so a run that a page talked into it could otherwise write the module and then call the allowed command.
 * A worker's write counts for its task. Recorded before the write is asked about or made, whether or not it then
 * happens. A task with no allowed command has nothing to hold, and a write of a report, a table or notes holds nothing.
 */
function holdAllowedCommands(tool: string, args: Record<string, unknown>, context: ToolContext, runnable: boolean) {
  if (!["write_file", "edit_file"].includes(tool) || typeof args.path !== "string" || !context.runId) return;
  if (!runnable && !steersCommands(args.path)) return;
  const task = scheduledTaskOf(context.runId);
  if (!task || !allowedTaskCommands(task.id).length || taskCommandHold(task.id) || !untrustedResultInRun(context.runId)) return;
  holdTaskCommands(task.id, args.path.trim().slice(0, 300), context.runId, Date.now());
  log("info", "task.commands_held", { runId: context.runId, taskId: task.id, tool });
}

/** Responsibility changes always require consent, regardless of coding approval mode. */
export async function approveBotHandoff(handoff: BotHandoff, context: ToolContext, workspace: string): Promise<boolean> {
  if (!context.runId) throw new Error("A bot transfer requires an active run and user confirmation.");
  return (await askConsent({ id: randomUUID(), runId: context.runId, conversationId: context.conversationId,
    tool: "handoff_to_bot", workspace, args: { bot_id: handoff.to.id, reason: handoff.reason }, handoff: structuredClone(handoff), created: Date.now() }, context)).approved;
}

/**
 * A schedule outlives the run, so the user confirms it in Ask and Auto mode alike; a decline is an answer, not a stop.
 * allowed: the commands of the card that the user allowed with it (offeredCommands above); none with "Create task".
 */
export async function approveScheduledTask(schedule: ScheduledTaskPreview, context: ToolContext,
  workspace: string): Promise<{ approved: boolean; allowed: readonly string[] }> {
  if (!context.runId) throw new Error("Scheduling a task requires an active run and user confirmation.");
  const answer = await askConsent({ id: randomUUID(), runId: context.runId, conversationId: context.conversationId,
    tool: "schedule_task", workspace, args: { bot_id: schedule.bot.id, name: schedule.name, timing: schedule.timing, prompt: schedule.prompt }, schedule: structuredClone(schedule), created: Date.now() }, context);
  return { approved: answer.approved, allowed: answer.approved ? answer.commands : [] };
}

/**
 * A request the built-in browser holds in Ask mode (lib/integrations/browserTool.ts): the agent's click, typing or key made a page
 * send something with a method other than GET, HEAD or OPTIONS to an external site. Auto mode sends it without asking
 * (lib/integrations/browserPolicy.ts decideRequest). A decline is an answer, not a stop: the request is cancelled and the run
 * continues. One answer covers every request of the batch to that address, and the request line says how many.
 */
export async function approveBrowserAction(preview: BrowserApprovalPreview, context: ToolContext, workspace: string): Promise<boolean> {
  if (!context.runId) throw new Error("A request to an external site needs the user's approval, which is only possible during an agent run.");
  const { method, target, count, differ } = preview.request;
  return (await askConsent({ id: randomUUID(), runId: context.runId, conversationId: context.conversationId, tool: "browser", workspace,
    args: { action: preview.action, site: preview.site, element: `${preview.element.role}${preview.element.name ? `: ${preview.element.name}` : ""}`,
      request: `${method} ${target}${count && count > 1 ? ` (${count} requests${differ ? " with different contents" : ""})` : ""}`, ...(preview.text !== undefined ? { text: preview.text } : {}) },
    browser: structuredClone(preview), created: Date.now() }, context)).approved;
}

/**
 * nobodyAnswers for the two places below that would wait for an answer. When the variable holds something else than
 * 1 the switch is off and a card will wait; that is said once in the log, for whoever set it and wonders.
 */
let unheededSaid = false;
function nobodyWillAnswer(): boolean {
  const value = process.env.AGENT_NOBODY_ANSWERS?.trim();
  if (value && value !== "1" && !unheededSaid) {
    unheededSaid = true;
    log("warn", "approval.nobody_answers_unheeded", { value: value.slice(0, 16), heeded: "1" });
  }
  return nobodyAnswers();
}

/**
 * Consent questions: the run pauses, the user answers once, and either answer is returned to the caller. Where nobody
 * will answer (nobodyAnswers), the answer is no at once and no card is raised; the caller tells the model why.
 */
async function askConsent(request: ToolApprovalRequest, context: ToolContext): Promise<{ approved: boolean; commands: readonly string[] }> {
  if (nobodyWillAnswer()) {
    log("info", "approval.refused", { runId: request.runId, tool: request.tool, mode: "consent", risk: null, reason: "nobody-answers" });
    return { approved: false, commands: [] };
  }
  const { signal, resume } = pauseRunForApproval(request.runId);
  log("info", "approval.requested", { runId: request.runId, tool: request.tool, mode: "consent", risk: null });
  const abortSignal = context.signal ? AbortSignal.any([context.signal, signal]) : signal;
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  try {
    abortSignal.throwIfAborted();
    const verify = persistApproval(request, context);
    const answer = await new Promise<{ approved: boolean; commands: readonly string[] }>((resolve, reject) => {
      const abort = () => { pending().delete(request.id); reject(abortSignal.reason); };
      const decide = (approved: boolean, commands: readonly string[] = []) => {
        abortSignal.removeEventListener("abort", abort);
        if (abortSignal.aborted) reject(abortSignal.reason); else resolve({ approved, commands });
      };
      pending().set(request.id, { request, decide, verify });
      announceApproval(request);
      abortSignal.addEventListener("abort", abort, { once: true });
      unanswered = armApprovalDeadline(request);
    });
    abortSignal.throwIfAborted();
    return answer;
  } finally { clearTimeout(unanswered); pending().delete(request.id); expireApproval(request.id, "The waiting run ended; approval cannot authorize a later attempt."); resume(); }
}

export async function approveCodingAction(tool: string, args: Record<string, unknown>, context: ToolContext, workspace: string): Promise<void> {
  const computerAccess = assertComputerToolAccess(tool, context);
  const google = tool === "drive_write" ? "Google Drive" : tool === "gmail_write" ? "Gmail" : tool === "calendar_write" ? "Google Calendar" : "";
  const ask = !!google || tool === "control_shared_window" || Boolean(computerAccess) || harnessSettings().approvalMode === "ask";
  const checks = tool === "verify_task" ? Array.isArray(args.checks) ? args.checks as { target: string; script?: string }[]
    : getAgentState(context.conversationId).contract?.checks.filter(check => check.state === "active" && check.kind === "command") ?? [] : [];
  // Auto mode still pauses for a command that reaches beyond the task: ending other processes, deleting outside the
  // workspace, power, disks or registry, host tasks/services, the app's saved keys, or an encoded command; and for
  // runnable script writes that reach for keys or change host tasks/services.
  const written = writtenText(tool, args, workspace), commands = actionCommands(tool, args, checks), disk = diskFor(tool, args, workspace, checks);
  holdAllowedCommands(tool, args, context, written !== null);
  // After Gmail, Drive or Calendar content, or outside content in a scheduled run, some actions pause in Ask and Auto
  // mode alike, including fetch_page and the browser's open, which otherwise never ask (lib/tools/untrustedContent.ts).
  const untrusted = untrustedContentRisk(tool, args, context, commands, workspace);
  const server = serverRisk(tool, args, workspace);
  // Host mutations require individual consent in either mode; an Ask card must not offer "Stop asking" for them.
  const host = commands.map(command => hostPersistenceRisk(command)).find((item): item is CommandRisk => Boolean(item))
    ?? (written ? hostPersistenceRisk(written, { script: true }) : null) ?? (server?.kind === "host-persistence" ? server : null);
  const risk: CommandRisk | null = host ?? (ask ? null
    : commands.map(command => destructiveCommand(command, workspace, disk(command))).find((item): item is CommandRisk => Boolean(item))
      ?? server ?? (written ? keyStoreReach(written, { command: false, workspace }) : null)) ?? untrusted;
  if (!ask && !risk) return;
  const asked = toolSpec(tool).asksFirst || checks.length > 0;
  if (!asked && !untrusted) return;
  // A read-only research worker's approvals reach no card in the parent chat: refuse rather than wait unseen.
  if (risk === untrusted && untrusted && isWorker() && !isCodingWorker()) throw new Error(`${untrusted.reason} A delegated worker cannot ask for that; return the address to the parent instead. No request was sent.`);
  // Nobody will answer in this process (nobodyAnswers): refuse now rather than wait for an answer that cannot come.
  // An error and not a rejection: a rejected card stops the run, and here the model is to go on another way.
  if (nobodyWillAnswer()) {
    const told = risk ? `${risk.reason} (matched: ${risk.match})` : "This action needs the user's approval.";
    // Not after outside content, which may be why the model reaches for this: there the run ends (stopAfterOutsideContent).
    const ends = context.runId && untrusted ? context.runId : null;
    log("info", "approval.refused", { runId: context.runId, tool, mode: ask ? "ask" : "auto", risk: risk?.kind ?? null, reason: "nobody-answers",
      ...(ends ? { stopped: true } : {}) });
    if (ends) throw stopAfterOutsideContent(ends, told);
    throw new Error(`${told} ${NOBODY_APPROVES}`);
  }
  if (!context.runId) throw new Error("Ask for approval requires an active agent run; no action was executed.");
  const { signal, resume } = pauseRunForApproval(context.runId);
  const taskAllow = untrusted && risk === untrusted && !ask && !computerAccess ? taskAllowance(tool, args, context, workspace, commands, disk) : null;
  const request: ToolApprovalRequest = { id: randomUUID(), runId: context.runId, conversationId: context.conversationId,
    tool, workspace, args: structuredClone(checks.length ? { ...args, checks } : args), created: Date.now(), ...(risk ? { risk } : {}),
    ...(taskAllow ? { taskAllow } : {}),
    ...(google ? { requiredReason: "Every " + google + " change requires your approval, including in Auto mode." } : {}),
    ...(computerAccess ? { requiredReason: "This bot's computer access settings require approval for every repair command or installation, even in Auto mode." } : {}) };
  log("info", "approval.requested", { runId: context.runId, tool, mode: ask ? "ask" : "auto", risk: risk?.kind ?? null });
  const abortSignal = context.signal ? AbortSignal.any([context.signal, signal]) : signal;
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  try {
    abortSignal.throwIfAborted();
    const verify = persistApproval(request, context);
    await new Promise<void>((resolve, reject) => {
      const abort = () => { pending().delete(request.id); reject(abortSignal.reason); };
      const decide = (approved: boolean) => {
        abortSignal.removeEventListener("abort", abort);
        if (approved && !abortSignal.aborted) resolve();
        else reject(abortSignal.reason ?? new DOMException("Action rejected by the user.", "AbortError"));
      };
      pending().set(request.id, { request, decide, verify });
      announceApproval(request);
      abortSignal.addEventListener("abort", abort, { once: true });
      unanswered = armApprovalDeadline(request);
    });
    abortSignal.throwIfAborted();
    assertComputerToolAccess(tool, context);
  } finally { clearTimeout(unanswered); pending().delete(request.id); expireApproval(request.id, "The waiting run ended; approval cannot authorize a later attempt."); resume(); }
}

/** How the reason of a stop after outside content opens (below). lib/review/reviewPresentation.ts knows the run by these words. */
const STOPPED_AFTER_OUTSIDE_CONTENT = "Nobody is there to approve an action that follows outside content, so this run stopped without it.";
/** What the model is told when an action is refused because nobody can approve it (nobodyAnswers). */
const NOBODY_APPROVES = "Nobody is there to approve it in this run, so it was refused and nothing was executed. "
  + "Reach the goal in a way that needs no approval, or leave this step out and say so in your answer.";

/**
 * Where nobody will answer, an action that outside content holds (untrustedContentRisk) ends the run instead of being
 * refused with NOBODY_APPROVES. What the run has read may carry someone else's instructions, and "reach the goal in a
 * way that needs no approval" would invite the model to do another way what they ask. The run stops as it does when
 * its card is rejected or, in a scheduled run, left unanswered for UNATTENDED_APPROVAL_MS: this run and, for a coding
 * worker, its coordinator's, and stopRun takes the runs below them along. Nothing is executed and no card is raised.
 * The owner's decision of 2026-12-22, a tightening: asked "Má se běh zastavit, když je akce odmítnuta po obsahu
 * zvenčí?", they answered "Ano, zastavit".
 *
 * It holds wherever the rule holds the action and this point is reached (a consultation or a specialist held by that
 * rule alone is refused above, and no run ends), also where the run's own task read nothing from outside and was only
 * handed an earlier run's words (the previous run's report, an excerpt from the bot's memory). Built first without
 * those two, as the narrower reading; the owner's second decision of 2026-12-22: asked "Má běh skončit i tehdy, když
 * obsah zvenčí dostal jen ze slov dřívějšího běhu?", they answered "Ano, i tehdy". A scheduled run in a chat where an
 * earlier run read outside content was among them only until an independent reading of that day: as a rule that
 * chat's earlier tool results stand in the run's context, the page itself among them.
 */
function stopAfterOutsideContent(runId: string, told: string): DOMException {
  const reason = `${STOPPED_AFTER_OUTSIDE_CONTENT} ${told}`;
  for (const id of [runId, codingParentRun(runId)]) {
    try { if (id) stopRun(id, reason); } catch { /* A run another process owns ends with that process. */ }
  }
  return new DOMException(reason, "AbortError");
}

/**
 * What a card carries when its command can be allowed for the scheduled task (lib/tools/toolApprovalPolicy.ts): the
 * task, and the places the command names with their fingerprints as they are now. Only in Auto mode, where the card
 * waits for nothing but the outside content: in Ask mode the next run would ask for the command all the same. Never
 * for a command that asks in every run (lib/security/commandSafety.ts), which Ask mode does not judge above, and not
 * for one whose files cannot be kept (too many, or one too large).
 */
function taskAllowance(tool: string, args: Record<string, unknown>, context: ToolContext, workspace: string,
  commands: string[], disk: ReturnType<typeof diskFor>): ToolApprovalRequest["taskAllow"] | null {
  const task = taskToAllowFor(tool, args, context, workspace);
  if (!task || commands.some(command => destructiveCommand(command, workspace, disk(command)) || hostPersistenceRisk(command))) return null;
  try { return { taskId: task.id, taskName: task.name, files: commandFiles(String(args.command), workspace, resolveInside) }; } catch { return null; }
}

/**
 * How long any scheduled run waits for a human (including Ask, handoff and browser consent). The scheduler runs
 * one scheduled task at a time (lib/team/scheduledTasks.ts claimTask) and a waiting run's time limit stops, so an unanswered
 * card held every other schedule until someone came back to it, a weekend if need be (2026-10-21). After this the card
 * expires and the run stops as if rejected; the task records the stop like any other failed run.
 */
export const UNATTENDED_APPROVAL_MS = 15 * 60_000;
function armApprovalDeadline(request: ToolApprovalRequest) {
  const row = db().prepare("SELECT expires FROM task_approvals WHERE id=? AND state='pending'").get(request.id) as { expires: number } | undefined;
  return row ? setTimeout(() => stopUnanswered(request), Math.max(0, row.expires - Date.now())) : undefined;
}

/** Timers are only a wake-up mechanism. The scheduler also reconciles durable
 * deadlines after a suspended laptop wakes, before claiming another occurrence. */
export function expirePendingApprovals(now = Date.now()) {
  for (const { request } of [...pending().values()]) {
    const row = db().prepare("SELECT expires FROM task_approvals WHERE id=? AND state='pending'").get(request.id) as { expires: number } | undefined;
    if (row && row.expires <= now) stopUnanswered(request);
  }
}
function stopUnanswered(request: ToolApprovalRequest) {
  const reason = unattendedRun(request.runId)
    ? `Nobody answered the approval within ${UNATTENDED_APPROVAL_MS / 60_000} minutes, so this scheduled run stopped without that action and other scheduled tasks can run.`
    : "The unanswered approval expired after 24 hours. This run stopped without that action; a new request needs new approval.";
  expireApproval(request.id, reason);
  log("warn", "approval.unanswered", { runId: request.runId, tool: request.tool });
  for (const id of [request.runId, codingParentRun(request.runId)]) {
    try { if (id) stopRun(id, reason); } catch { /* A run another process owns ends with that process. */ }
  }
}
