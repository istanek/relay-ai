import { addMessage, createConversation, db, finishRun, getAgentState, getRun, listMessages, saveContract, saveVerification } from "./db";
import { beginRun, stopRun } from "./runs";
import { asCodingWorker, isWorker } from "./workerPolicy";
import { getBot } from "./bots";
import { resolveEndpoint } from "./provider";
import { localModelChanging } from "./localModels";
import { assertGoogleConversationAccess, bindGoogleWorkerConversation, inheritGoogleSources } from "./googleWorkspacePolicy";
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter } from "./toolOperations";
import { artifactManifest, artifactPaths, verificationIsCurrent } from "./artifactVerification";
import { codingArtifactPaths, codingChildren, codingConnectionHash, codingStore, codingTask } from "./codingOrchestrationState";
import { markTaskAction, taskContext } from "./taskCoordinator";
import { taskTransaction } from "./taskSchema";
import { splitHandle } from "./observations";
import { realpathSync } from "node:fs";
import { resolveInside } from "./workspace";
import type { ToolContext } from "./tools";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { invalidCheckerReason } from "./verificationFailure";
import { codingParentReviewReserve } from "./codingReviewBudget";
import { codingWorkerEvidence } from "./codingWorkerEvidence";

/** One synchronous reservation and an awaited child: the parent never executes tools alongside its writer. */
export async function dispatchCodingWorker(input: { title: string; prompt: string }, context: ToolContext) {
  const parent = context.runId ? getRun(context.runId) : null, config = codingTask(context.runId);
  if (isWorker() || !parent || !config || parent.status !== "running" || parent.conversation_id !== context.conversationId || !context.signal) throw new Error("A coding worker requires an explicitly enabled, active parent coding run.");
  context.signal.throwIfAborted();
  if (context.bot && context.bot.id !== config.orchestratorBotId) throw new Error("Only the selected orchestrator can dispatch this task.");
  if (!input.title.trim() || input.title.length > 100 || !input.prompt.trim() || input.prompt.length > 12000) throw new Error("Supply a bounded coding task title and prompt.");
  const contract = getAgentState(context.conversationId).contract;
  if (!contract?.checks.some(check => check.kind === "command")) throw new Error("Define the original task contract with a real command check before dispatching the coding worker.");
  const checkerFailure = invalidCheckerReason(getAgentState(context.conversationId).verification);
  if (checkerFailure) throw new Error(`The saved checker could not run: ${checkerFailure}. No worker was started. Report this verification blocker; do not manufacture a replacement command or wrapper to turn it into a pass.`);
  const invalidCheck = (await acceptanceCommandSyntax(contract.checks, context.signal, parent.workspace))[0];
  if (invalidCheck) throw new Error(`The saved acceptance command in check ${invalidCheck.checkIndex + 1} is invalid: ${invalidCheck.message}. No worker was started. Do not create a replacement executable just to satisfy a placeholder check. If the contract is frozen, report the blocker and start a new task with an executable check.`);
  if (!contract.checks.some(check => ["file_exists", "file_contains"].includes(check.kind) && check.target.trim()) && !codingArtifactPaths(parent.id).length) {
    const frozen = taskContext(parent.id)?.actionsStarted;
    throw new Error(frozen
      ? "This coding task has no expected output file check or recorded worker artifact, and its acceptance criteria are already frozen. No worker was started. Start a new task with explicit file_exists/file_contains targets to establish reviewable scope."
      : "Before dispatching the coding worker, add an expected output file as a file_exists or file_contains check. A scope label or command alone cannot define which resulting files the main bot must review. No worker was started and the criteria are still editable.");
  }
  const children = codingChildren(parent.id);
  if (children.some(child => child.status === "running")) throw new Error("A coding worker is already running. Wait for it; parallel writers are not allowed.");
  if (config.repairPolicy !== "budget" && children.length >= 1 + config.maxRepairs) throw new Error("The task's coding repair limit is exhausted, including earlier attempts. Report the remaining failures; Continue cannot reset this limit.");
  const remainingRequests = taskContext(parent.id)?.roundsRemaining ?? 0;
  if (remainingRequests < 5) throw new Error("Insufficient shared requests for a worker and parent review; at least five are required and no worker was started.");
  const parentReserve = codingParentReviewReserve(remainingRequests);
  const worker = getBot(config.workerBotId), endpoint = resolveEndpoint(config.endpoint);
  if (JSON.stringify(worker) !== JSON.stringify(config.worker) || codingConnectionHash(endpoint) !== config.connectionHash) throw new Error("The pinned worker or connection changed. Start a new coding task with the intended settings; the worker was not silently replaced.");
  if (localModelChanging(endpoint.baseUrl)) throw new Error("The coding worker's model is still loading.");
  assertGoogleConversationAccess(context.conversationId, config.orchestratorBotId);
  assertGoogleConversationAccess(context.conversationId, worker.id);
  if (!releaseWorkspaceWriter(parent.id)) throw new Error("The parent's earlier operation is still running or has an unknown outcome. Inspect it before starting a coding worker.");
  let entry: ReturnType<typeof beginRun> | undefined;
  try {
    taskTransaction(db(), () => {
      const current = codingChildren(parent.id);
      if (current.some(child => child.status === "running") || config.repairPolicy !== "budget" && current.length >= 1 + config.maxRepairs) throw new Error("The serial coding worker allowance is already reserved.");
      markTaskAction(parent.id); // Freeze original criteria before a child can change any files.
      const conversation = createConversation(`Coding worker: ${input.title}`, worker.id);
      bindGoogleWorkerConversation(conversation.id);
      inheritGoogleSources(context.conversationId, conversation.id, worker.id);
      entry = beginRun(conversation.id, parent.workspace, endpoint.id, config.model, 300, { parentRunId: parent.id, botId: worker.id });
      db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(entry.run.id, parent.id, input.title);
      codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(entry.run.id, config.taskId, parent.id, current.length + 1);
      codingStore().prepare("INSERT INTO coding_worker_budgets (run_id,parent_reserve) VALUES (?,?)").run(entry.run.id, parentReserve);
      saveContract(conversation.id, structuredClone(contract));
      addMessage(conversation.id, "user", `${input.prompt}\n\nFixed original acceptance contract (do not weaken or replace):\n${JSON.stringify(contract)}`, { runId: entry.run.id });
      saveVerification(context.conversationId, null);
      acquireWorkspaceWriter(entry.run.id, parent.workspace);
    });
  } catch (error) { entry?.dispose(); throw error; }
  const child = entry!;
  const cancel = () => child.controller.abort(context.signal!.reason);
  context.signal.addEventListener("abort", cancel, { once: true });
  if (context.signal.aborted) cancel();
  context.emit?.({ type: "stage", id: child.run.id, label: `${worker.name}: ${input.title}`, icon: "draft", state: "active", detail: `Coding worker ${children.length + 1}${config.repairPolicy === "budget" ? "" : `/${1 + config.maxRepairs}`}; ${getBot(config.orchestratorBotId).name} remains responsible.` });
  try {
    // Loaded only after the loop/catalog have initialized; completion also imports the evidence gate below.
    const { executeRun } = await import("./execution");
    const result = await asCodingWorker(() => executeRun(child, event => {
      if (event.type === "code_preview") context.emit?.(event);
      if (event.type === "browser_view" && event.runId === child.run.id && event.conversationId === child.run.conversation_id) {
        context.emit?.({ type: "browser_view", conversationId: child.run.conversation_id, runId: child.run.id,
          parent: { conversationId: parent.conversation_id, runId: parent.id } });
      }
    // The normal configured/Auto attempt limit still applies in executeRun. Do not
    // impose a hidden 12-round ceiling on interactive UI tests; reserve the parent's
    // source review and closing requests within the original shared task allowance.
    }, { maxRounds: remainingRequests - parentReserve - 1, modelReasoning: context.modelReasoning }));
    context.signal.throwIfAborted();
    if (result.run.status === "stopped") { stopRun(parent.id); context.signal.throwIfAborted(); }
    const uncertain = operationsForRun(child.run.id).some(operation => ["executing", "outcome_unknown"].includes(operation.state));
    if (uncertain || !releaseWorkspaceWriter(child.run.id)) throw new Error("The worker left an operation with an unknown outcome. Writer ownership is retained; automatic repair is blocked.");
    // Reclaim before the parent reads/verifies so another chat cannot mutate between review steps.
    acquireWorkspaceWriter(parent.id, parent.workspace);
    saveVerification(context.conversationId, null);
    let artifacts: ReturnType<typeof artifactManifest> = [], evidenceError = "";
    try { artifacts = artifactManifest(artifactPaths(context.conversationId, parent.id), parent.workspace); }
    catch (error) { evidenceError = error instanceof Error ? error.message : String(error); }
    context.emit?.({ type: "stage", id: child.run.id, label: input.title, icon: "draft", state: result.run.status === "completed" ? "done" : "warning", detail: `Worker ${result.run.status}; main bot must read artifacts and verify.` });
    return { result: { runId: child.run.id, conversationId: child.run.conversation_id, workerBotId: worker.id, status: result.run.status,
      error: result.run.error, answer: result.answer.slice(0, 4000), truncated: result.answer.length > 4000, artifacts, evidenceError,
      workerEvidence: codingWorkerEvidence(listMessages(child.run.conversation_id), child.run.id,
        getAgentState(child.run.conversation_id).verification, verificationIsCurrent(child.run.conversation_id, parent.workspace)),
      ...(config.repairPolicy === "budget" ? { repairPolicy: "orchestrator_decides_within_shared_budget", remainingRequests: taskContext(parent.id)?.roundsRemaining ?? 0 } : { remainingRepairs: config.maxRepairs - children.length }),
      requiredNext: "Read current files yourself, inspect recorded workerEvidence, then run verify_task. Use the browser to cover gaps and check risky behavior; do not blindly repeat every worker step. Missing, excerpted or stale evidence is not proof. Verify before your final answer; worker completion is only a handback for your review." }, detail: `Coding worker returned ${result.run.status}; parent review and verification are required.` };
  } catch (error) {
    if (getRun(child.run.id)?.status === "running") finishRun(child.run.id, context.signal.aborted ? "stopped" : "failed", String(error));
    throw error;
  } finally { context.signal.removeEventListener("abort", cancel); releaseWorkspaceWriter(child.run.id); child.dispose(); }
}

export type CodingReviewState = { phase: "worker" | "read" | "verification" | "blocked"; childRunId?: string; reason: string };

/** Deterministic evidence gate. Its phase is code-owned; never parse the human-readable reason to route a repair. */
export function codingReviewState(runId: string, requireVerification = false): CodingReviewState | null {
  const config = codingTask(runId), parent = getRun(runId); if (!config || !parent) return null;
  const children = codingChildren(runId), child = children.at(-1);
  const gap = (phase: CodingReviewState["phase"], reason: string): CodingReviewState => ({ phase, ...(child ? { childRunId: child.id } : {}), reason });
  if (!child) return gap("worker", "No coding worker has run. Define concrete command checks and dispatch the configured coding worker before claiming completion.");
  if (!child.ended || child.status === "running") return gap("blocked", "The coding worker has not finished.");
  if (children.some(run => operationsForRun(run.id).some(op => ["executing", "outcome_unknown"].includes(op.state)))) return gap("blocked", "A coding worker operation has an unknown outcome and needs user review.");
  const paths = [...new Set([...codingArtifactPaths(runId), ...(getAgentState(parent.conversation_id).contract?.checks ?? []).filter(check => ["file_exists", "file_contains"].includes(check.kind)).map(check => check.target)])];
  if (!paths.length) return gap("blocked", "No resulting artifact paths are recorded. Inspect and record the actual resulting files; worker prose alone is insufficient.");
  let current;
  try { current = artifactManifest(paths, parent.workspace); } catch { return gap("blocked", "A resulting artifact is missing or unreadable. Inspect the actual files and report or repair the failure."); }
  const reads = listMessages(parent.conversation_id).filter(row => row.run_id === runId && row.name === "read_file" && row.state === "done" && row.created >= child.ended!);
  const canonical = (path: string) => { const value = realpathSync(resolveInside(path, parent.workspace)); return process.platform === "win32" ? value.toLowerCase() : value; };
  const inspected = new Map<string, { first: number; last: number }[]>();
  const totalLines = new Map<string, number>();
  for (const row of reads) {
    try {
      const value = JSON.parse(splitHandle(row.content).content), identity = canonical(value.path);
      if (typeof value.content !== "string" || !Number.isSafeInteger(value.startLine) || value.startLine < 1 || !Number.isSafeInteger(value.totalLines) || value.totalLines < 1) continue;
      if (!current.some(file => canonical(file.path) === identity && file.sha256 === value.sha256)) continue;
      const ranges = inspected.get(identity) ?? [];
      ranges.push({ first: value.startLine, last: Math.min(value.totalLines, value.startLine + value.content.split("\n").length - 1) });
      inspected.set(identity, ranges); totalLines.set(identity, value.totalLines);
    } catch { /* Uninspectable evidence cannot count as reviewed. */ }
  }
  const unread = paths.flatMap(path => {
    const identity = canonical(path), ranges = inspected.get(identity) ?? [];
    let covered = 0; const missing: string[] = [], total = totalLines.get(identity);
    for (const range of ranges.sort((a, b) => a.first - b.first)) {
      if (range.first > covered + 1) missing.push(`${covered + 1}-${range.first - 1}`);
      covered = Math.max(covered, range.last);
    }
    if (total === undefined) return [path];
    if (covered < total) missing.push(`${covered + 1}-${total}`);
    return missing.length ? [`${path} (missing lines ${missing.join(", ")})`] : [];
  });
  if (unread.length) return gap("read", `The main bot must read the current resulting files after the worker with read_file: ${unread.slice(0, 8).join(", ")}${unread.length > 8 ? " (and remaining artifacts)" : ""}. Read all missing lines before verify_task; a hash command or worker report does not show the source.`);
  if (requireVerification) {
    const verification = getAgentState(parent.conversation_id).verification;
    if (!verification?.results.some(result => result.check.kind === "command") || verification.checkedAt < child.ended || !verificationIsCurrent(parent.conversation_id, parent.workspace)) return gap("verification", "The main bot has not passed fresh command checks against the current artifacts after the worker finished.");
  }
  return null;
}

/** Compatibility for callers that only need the evidence explanation. */
export const codingReviewGap = (runId: string, requireVerification = false): string | null => codingReviewState(runId, requireVerification)?.reason ?? null;
