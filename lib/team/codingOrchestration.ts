import { addMessage, createConversation, db, finishRun, getAgentState, getRun, listMessages, listRuns, saveContract, saveVerification } from "../storage/db";
import { beginRun, stopRun } from "../agent/runs";
import { asCodingWorker, isWorker } from "./workerPolicy";
import { getBot } from "./bots";
import { resolveEndpoint } from "../models/provider";
import { assertGoogleConversationAccess, bindGoogleWorkerConversation, inheritGoogleSources } from "../integrations/googleWorkspacePolicy";
import { operationsForRun, releaseWorkspaceWriter } from "../tools/toolOperations";
import { quiesceRunResources } from "../agent/runResources";
import { artifactManifest, artifactPaths, contractDigest, verificationIsCurrent, verificationWithSourcesIsCurrent,
  type ArtifactManifest } from "../review/artifactVerification";
import { isContinuePrompt } from "../agent/continuePrompt";
import { detectCodingDeadEnd, failedChecks, type BatchVerificationOutcome, type CodingDeadEnd } from "../harness/codingDeadEnd";
import type { CheckResult } from "../types";
import { uniqueArtifactPaths } from "../review/artifactPaths";
import { codingChildren, codingConnectionHash, codingContractRequirement, codingStore, codingTask } from "./codingOrchestrationState";
import { markTaskAction, taskContext } from "./taskCoordinator";
import { taskTransaction } from "../storage/taskSchema";
import { splitHandle } from "../prompt/observations";
import { readFileSync, realpathSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { readableAsText, resolveInside } from "../tools/workspace";
import { childWriteProgress } from "../agent/codeProgress";
import type { CodingPhase } from "../harness/completion";
import type { TaskContract } from "../harness/contract";
import { getFileChange, listFileChanges } from "../tools/fileChanges";
import { lineDiff } from "../platform/lineDiff";
import type { ToolContext } from "../tools/tools";
import { invalidCheckerReason } from "../review/verificationFailure";
import { codingParentReviewReserve } from "./codingReviewBudget";
import { codingWorkerEvidence } from "./codingWorkerEvidence";
import { sourceReadCoverage } from "../review/sourceReadCoverage";
import { codingAssignment } from "./codingAssignment";
import { GATE_REASONS, type GateReason } from "./codingReviewReasons";

/** A worker batch that ended because its model did not answer (HTTP 5xx/429, a connection that failed or dropped, no output). */
export function workerModelUnavailable(run: { status: string; error?: string | null }): boolean {
  return run.status === "failed"
    && /returned (?:429|5\d\d)\b|fetch failed|ECONNRE(?:SET|FUSED)|Could not reach the model connection|stopped producing output|produced no output/i.test(run.error ?? "");
}

const MAX_UNAVAILABLE_BATCHES = 6;
type EndedBatch = { id: string; status: string; error?: string | null; ended?: number | null };

/**
 * What to do before the next batch when the latest ones failed only because the worker's model did not answer: how
 * long to wait still (30 s, doubling, at most 5 min, counted from when the last batch ended) and whether to give up.
 * A local model being restarted or still loading is not a coding failure, so the coordinator neither burns batches
 * against it nor is locked out: once the wait has passed, for instance after the server was fixed and the task
 * continued, the next batch starts at once, however many failed before (audit 2026-11-11).
 */
export function workerModelWait(children: EndedBatch[], now = Date.now()): { streak: number; waitMs: number; giveUp: boolean } {
  let streak = 0;
  for (const child of [...children].reverse()) { if (!workerModelUnavailable(child)) break; streak++; }
  if (!streak) return { streak, waitMs: 0, giveUp: false };
  const waitMs = Math.max(0, Math.min(300_000, 30_000 * 2 ** Math.min(streak - 1, 8)) - (now - (children.at(-1)!.ended ?? now)));
  return { streak, waitMs, giveUp: streak >= MAX_UNAVAILABLE_BATCHES && waitMs > 0 };
}

/** Batches that count against the repair limit: one whose model never answered did no work, so it is not an attempt. */
export const repairAttempts = <Batch extends { status: string; error?: string | null }>(children: readonly Batch[]) =>
  children.filter(child => !workerModelUnavailable(child));

/** How many batches a task may run: the first and its repairs. No fixed number when the shared budget decides. */
const batchLimit = (config: { repairPolicy?: "budget"; maxRepairs: number }) => (config.repairPolicy === "budget" ? Infinity : 1 + config.maxRepairs);

async function waitForWorkerModel(children: EndedBatch[], context: ToolContext) {
  const { streak, waitMs, giveUp } = workerModelWait(children);
  if (giveUp) throw new Error(`The coding worker's model has not answered for ${streak} batches in a row. No worker was started. Report this blocker: the worker's model server needs attention.`);
  if (!waitMs) return;
  context.emit?.({ type: "stage", id: `worker_model_wait_${children.at(-1)?.id ?? ""}`, label: "Waiting for the worker's model", icon: "draft", state: "warning",
    detail: `The last ${streak === 1 ? "batch" : `${streak} batches`} failed because the model did not answer. Retrying in ${Math.round(waitMs / 1000)} s.` });
  await new Promise<void>((resolveWait, reject) => {
    const timer = setTimeout(resolveWait, waitMs);
    context.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(context.signal!.reason); }, { once: true });
  });
}

type VerificationRow = { passed?: boolean; cancelled?: boolean; results?: CheckResult[] };

function parsedToolJson<T>(content: string): T | null {
  try {
    const parsed = JSON.parse(splitHandle(content).content);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as T : null;
  } catch { return null; }
}

/**
 * Cross-batch dead-end detection across settled work batches after the latest
 * non-Continue user guidance. Prefers the coordinator's post-batch verify_task
 * when present and falls back to the worker's own recorded verification.
 */
export function codingDeadEndState(parentId: string): CodingDeadEnd | null {
  const parent = getRun(parentId);
  if (!parent) return null;
  const work = repairAttempts(codingChildren(parentId)).filter(child => Boolean(child.ended));
  if (work.length < 2) return null;
  const parentRows = listMessages(parent.conversation_id);
  const latestGuidance = parentRows
    .filter(row => row.role === "user" && !isContinuePrompt(row.content))
    .reduce((max, row) => Math.max(max, row.created), 0);
  const recent = work.filter(child => child.started >= latestGuidance);
  if (recent.length < 2) return null;
  const currentHash = contractDigest(parent.conversation_id);
  const parentVerifyRows = parentRows
    .filter(row => row.role === "tool" && row.name === "verify_task")
    .map(row => ({ created: row.created, data: parsedToolJson<VerificationRow>(row.content) }))
    .filter((entry): entry is { created: number; data: VerificationRow } =>
      Boolean(entry.data && Array.isArray(entry.data.results) && !entry.data.cancelled));
  const latestParentVerification = getAgentState(parent.conversation_id).verification;
  const reviseRows = parentRows.filter(row => row.role === "tool" && row.name === "revise_checks" && row.state === "done");
  const outcomes: BatchVerificationOutcome[] = recent.map((child, index) => {
    const nextStart = recent[index + 1]?.started ?? Infinity;
    const postParent = parentVerifyRows.filter(row => row.created >= child.ended! && row.created < nextStart).at(-1);
    const childHash = contractDigest(child.conversation_id);
    if (postParent) {
      const revisedAfterChild = reviseRows.some(row => row.created >= child.ended! && row.created <= postParent.created);
      const hash = index === recent.length - 1 && latestParentVerification?.contractHash
        ? latestParentVerification.contractHash
        : revisedAfterChild ? (recent[index + 1] ? contractDigest(recent[index + 1].conversation_id) : currentHash) : childHash;
      return { ordinal: child.ordinal, contractHash: hash, passed: Boolean(postParent.data.passed),
        failedChecks: failedChecks(postParent.data.results) };
    }
    const childVerify = getAgentState(child.conversation_id).verification;
    if (childVerify && !childVerify.cancelled && childVerify.results.length) {
      return { ordinal: child.ordinal, contractHash: childVerify.contractHash || childHash,
        passed: childVerify.passed, failedChecks: failedChecks(childVerify.results) };
    }
    return { ordinal: child.ordinal, contractHash: childHash, passed: false, failedChecks: [] };
  });
  return detectCodingDeadEnd(outcomes, currentHash);
}

/**
 * The dead-end texts say what was counted, the same checks failing batch after batch, and not that nothing moved:
 * the rule does not look at the files (lib/harness/codingDeadEnd.ts). Replacing a check is named last and only for a
 * check that is wrong, because it is also the cheapest way to be allowed another batch.
 */
const WRONG_CHECK_ONLY = "Only if a check itself is wrong (selector, expectation), replace it with revise_checks and a reason";
const DEAD_END_WAYS_OUT = `report the remaining failures and the blocker to the user. ${WRONG_CHECK_ONLY}; a corrected check allows another batch.`;

function assertNotDeadEnd(parentId: string): void {
  const deadEnd = codingDeadEndState(parentId);
  if (deadEnd?.level !== "stopped") return;
  throw new Error(
    `Dead end detected: the same checks failed in ${deadEnd.streak} consecutive coding batches (${deadEnd.checks.join("; ")}). `
    + `No worker was started. Now ${DEAD_END_WAYS_OUT}`,
  );
}

function deadEndNote(deadEnd: CodingDeadEnd | null): string {
  if (!deadEnd) return "";
  const list = deadEnd.checks.join("; ");
  // At a handback the latest batch counts by the worker's own result; the coordinator's verify_task replaces it.
  return deadEnd.level === "stopped"
    ? ` Dead end reached: the same checks failed in ${deadEnd.streak} consecutive batches (${list}). `
      + `Unless your own verify_task shows a different result, no further worker starts: ${DEAD_END_WAYS_OUT}`
    : ` Warning: the same checks failed in ${deadEnd.streak} consecutive batches (${list}). `
      + "One more batch that ends with the same failures stops further dispatches: give the next batch the work these checks need, "
      + `or a different approach to it. ${WRONG_CHECK_ONLY}.`;
}

async function buildCodingHandback(params: {
  parent: CodingRun;
  child: ReturnType<typeof beginRun>;
  worker: ReturnType<typeof getBot>;
  children: CodingChildren;
  config: NonNullable<ReturnType<typeof codingTask>>;
  limit: number;
  result: { run: CodingRun; answer: string };
  context: ToolContext;
}) {
  const { parent, child, worker, children, config, limit, result, context } = params;
  let artifacts: ArtifactManifest = [], evidenceError = "";
  try { artifacts = artifactManifest(artifactPaths(context.conversationId, parent.id), parent.workspace); }
  catch (error) { evidenceError = error instanceof Error ? error.message : String(error); }
  const review = handbackReview(parent.id), deadEnd = codingDeadEndState(parent.id);
  const current = await verificationWithSourcesIsCurrent(child.run.conversation_id, parent.workspace, context.signal);
  const unavailable = workerModelUnavailable(result.run);
  return {
    result: {
      runId: child.run.id, conversationId: child.run.conversation_id, workerBotId: worker.id, status: result.run.status,
      // A settled worker's failed checks are delivered evidence, not a failed dispatch.
      workerError: result.run.error, answer: result.answer.slice(0, 4000), truncated: result.answer.length > 4000, artifacts, evidenceError,
      ...(review?.sourceToRead.length ? { sourceToRead: review.sourceToRead } : {}),
      ...(review?.imagesToView.length ? { imagesToView: review.imagesToView } : {}),
      ...(deadEnd ? { deadEnd } : {}),
      workerEvidence: codingWorkerEvidence(listMessages(child.run.conversation_id), child.run.id,
        getAgentState(child.run.conversation_id).verification, current),
      ...(config.repairPolicy === "budget"
        ? { repairPolicy: "orchestrator_decides_within_shared_budget", remainingRequests: taskContext(parent.id)?.roundsRemaining }
        : { remainingRepairs: limit - repairAttempts([...children, result.run]).length }),
      requiredNext: unavailable
        ? "The worker's model did not answer, so this batch did nothing. Dispatch the same batch again; "
          + "the harness waits before starting it. If the model stays unavailable, report that as the blocker."
        : `${reviewFirst(review)} ${HANDBACK_NEXT}${deadEndNote(deadEnd)}`,
    },
    detail: `Coding worker returned ${result.run.status}; parent review and verification are required.`,
  };
}

/** Refuses a dispatch while the task's contract lacks something; after it, the contract is known to exist. */
function assertContractReady(contract: TaskContract | null | undefined): asserts contract is TaskContract {
  const requirement = codingContractRequirement(contract);
  if (requirement) throw new Error(`${requirement} No worker was started.`);
}

/** One synchronous reservation and an awaited child: the parent never executes tools alongside its writer. */
export async function dispatchCodingWorker(input: { title: string; prompt: string }, context: ToolContext) {
  const parent = context.runId ? getRun(context.runId) : null, config = codingTask(context.runId);
  if (isWorker() || !parent || !config || parent.status !== "running" || parent.conversation_id !== context.conversationId || !context.signal) throw new Error("A coding worker requires an explicitly enabled, active parent coding run.");
  context.signal.throwIfAborted();
  if (context.bot && context.bot.id !== config.orchestratorBotId) throw new Error("Only the selected orchestrator can dispatch this task.");
  if (!input.title.trim() || input.title.length > 100 || !input.prompt.trim() || input.prompt.length > 12000) throw new Error("Supply a bounded coding task title and prompt.");
  const contract = getAgentState(context.conversationId).contract;
  assertContractReady(contract);
  const checkerFailure = invalidCheckerReason(getAgentState(context.conversationId).verification);
  if (checkerFailure) throw new Error(`The saved checker could not run: ${checkerFailure}. No worker was started. Report this verification blocker; do not manufacture a replacement command or wrapper to turn it into a pass.`);
  const children = codingChildren(parent.id), limit = batchLimit(config);
  if (children.some(child => child.status === "running")) throw new Error("A coding worker is already running. Wait for it; parallel writers are not allowed.");
  // Refuse before waiting: a call that cannot start a worker should not first sit out the model's back-off.
  if (repairAttempts(children).length >= limit) throw new Error("The task's coding repair limit is exhausted, including earlier attempts. Report the remaining failures; Continue cannot reset this limit.");
  assertNotDeadEnd(parent.id);
  await waitForWorkerModel(children, context);
  const parentTask = taskContext(parent.id);
  const remainingRequests = parentTask ? parentTask.roundsRemaining : 0;
  if (remainingRequests !== null && remainingRequests < 5) throw new Error("Insufficient shared requests for a worker and parent review; at least five are required and no worker was started.");
  const parentReserve = codingParentReviewReserve(remainingRequests);
  // Model-process management belongs to dispatch, not read-only review queries.
  const { localModelChanging } = await import("../models/localModels");
  context.signal.throwIfAborted();
  const worker = getBot(config.workerBotId), endpoint = resolveEndpoint(config.endpoint);
  if (JSON.stringify(worker) !== JSON.stringify(config.worker) || codingConnectionHash(endpoint) !== config.connectionHash) throw new Error("The pinned worker or connection changed. Start a new coding task with the intended settings; the worker was not silently replaced.");
  if (localModelChanging(endpoint.baseUrl)) throw new Error("The coding worker's model is still loading.");
  assertGoogleConversationAccess(context.conversationId, config.orchestratorBotId);
  assertGoogleConversationAccess(context.conversationId, worker.id);
  const resources = await quiesceRunResources(parent.id, new Error("Quiescing preview processes before coding handoff."));
  context.signal.throwIfAborted();
  if (!resources.settled || !releaseWorkspaceWriter(parent.id)) throw new Error("A local process from the earlier step has not settled. Coding handoff waits for its termination proof; no worker started.");
  let entry: ReturnType<typeof beginRun> | undefined;
  try {
    taskTransaction(db(), () => {
      const current = codingChildren(parent.id);
      if (current.some(child => child.status === "running") || repairAttempts(current).length >= limit) throw new Error("The serial coding worker allowance is already reserved.");
      markTaskAction(parent.id); // Freeze original criteria before a child can change any files.
      const conversation = createConversation(`Coding worker: ${input.title}`, worker.id);
      bindGoogleWorkerConversation(conversation.id);
      inheritGoogleSources(context.conversationId, conversation.id, worker.id);
      entry = beginRun(conversation.id, parent.workspace, endpoint.id, config.model, undefined, { parentRunId: parent.id, botId: worker.id });
      db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(entry.run.id, parent.id, input.title);
      codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(entry.run.id, config.taskId, parent.id, current.length + 1);
      codingStore().prepare("INSERT INTO coding_worker_budgets (run_id,parent_reserve) VALUES (?,?)").run(entry.run.id, parentReserve);
      saveContract(conversation.id, structuredClone(contract));
      addMessage(conversation.id, "user", codingAssignment(parent.id, conversation.id, input.prompt, current.at(-1)?.id), { runId: entry.run.id });
      saveVerification(context.conversationId, null);
    });
  } catch (error) { entry?.dispose(); throw error; }
  const child = entry!;
  const cancel = () => child.controller.abort(context.signal!.reason);
  context.signal.addEventListener("abort", cancel, { once: true });
  if (context.signal.aborted) cancel();
  const step = { id: child.run.id, label: `${worker.name}: ${input.title}`, icon: "draft" };
  const batch = `${repairAttempts(children).length + 1}${limit === Infinity ? "" : `/${limit}`}`;
  const stepDetail = `Coding worker ${batch}; ${getBot(config.orchestratorBotId).name} remains responsible.`;
  context.emit?.({ type: "stage", ...step, state: "active", detail: stepDetail });
  const writeProgress = childWriteProgress(context.emit, step, stepDetail);
  try {
    // Loaded only after the loop/catalog have initialized; completion also imports the evidence gate below.
    const { executeRun } = await import("../agent/execution");
    // The normal configured/Auto attempt limit still applies in executeRun. This cap only reserves the parent's source
    // review and closing requests within the original shared task allowance.
    const runOptions = { maxRounds: remainingRequests === null ? undefined : remainingRequests - parentReserve - 1, modelReasoning: context.modelReasoning };
    const result = await asCodingWorker(() => executeRun(child, event => {
      if (event.type === "code_preview") { context.emit?.(event); writeProgress(event); }
      if (event.type === "browser_view" && event.runId === child.run.id && event.conversationId === child.run.conversation_id) {
        context.emit?.({ type: "browser_view", conversationId: child.run.conversation_id, runId: child.run.id,
          parent: { conversationId: parent.conversation_id, runId: parent.id } });
      }
    }, runOptions));
    context.signal.throwIfAborted();
    if (result.run.status === "stopped") { stopRun(parent.id); context.signal.throwIfAborted(); }
    // Each mutating/check operation owns its write lease. Model waits and source
    // review do not reserve the whole workspace; manifest checks reject changes
    // between verification and completion. Remote uncertainty blocks replay only.
    if (!releaseWorkspaceWriter(child.run.id)) throw new Error("The worker left an unconfirmed local process. Writer ownership is retained until it has stopped.");
    // What was verified for the parent before this handback does not cover the worker's changes.
    saveVerification(context.conversationId, null);
    context.emit?.({ type: "stage", id: child.run.id, label: input.title, icon: "draft",
      state: result.run.status === "completed" ? "done" : "warning", detail: `Worker ${result.run.status}; main bot must read artifacts and verify.` });
    return await buildCodingHandback({ parent, child, worker, children, config, limit, result, context });
  } catch (error) {
    if (getRun(child.run.id)?.status === "running") finishRun(child.run.id, context.signal.aborted ? "stopped" : "failed", String(error));
    throw error;
  } finally { context.signal.removeEventListener("abort", cancel); releaseWorkspaceWriter(child.run.id); child.dispose(); }
}

/** What every handback tells the main bot after the sentence about its source (reviewFirst). */
const HANDBACK_NEXT = "Required outputs that do not exist yet belong to the next unfinished batch: dispatch_coding_worker rather than repeatedly reading missing files. "
  + "Partial check failures do not expand a worker's assigned scope or complete the task. Use the browser to cover gaps and check risky behavior; "
  + "do not blindly repeat every worker step. Missing, excerpted or stale evidence is not proof. Verify before your final answer; "
  + "worker completion is only a handback for your review.";

type HandbackReview = { sourceToRead: { path: string; start_line?: number; max_lines?: number }[]; imagesToView: string[] };

/**
 * What the review needs, said with the handback: the main bot used to learn the lines from a refused verify_task, one
 * refusal after another (12 of 27 of its rounds in a live run, audit 2026-11-11, D4). The answer is the gate's own
 * (reviewNeeds), so what the handback names is exactly what the gate will accept; the gate itself is unchanged, and the
 * main bot still reads the source. Each entry of `sourceToRead` is the arguments of one read_file call. null: it cannot
 * be told now, and the handback says what it always said.
 */
function handbackReview(parentId: string): HandbackReview | null {
  const parent = getRun(parentId), children = codingChildren(parentId), child = children.at(-1);
  const needs = parent && child ? reviewNeeds(parentId, parent, children, child) : null;
  if (!needs || "blocked" in needs) return null;
  // read_file returns at most 2,000 lines a call: a longer range is several entries.
  const calls = (path: string, { first, last }: LineRange) => Array.from({ length: Math.ceil((last - first + 1) / 2000) }, (_, index) =>
    ({ path, start_line: first + index * 2000, max_lines: Math.min(2000, last - first + 1 - index * 2000) }));
  const sourceToRead = needs.unread.flatMap(({ path, lines }) => (lines === "all" ? [{ path }] : lines.flatMap(range => calls(path, range))));
  return { sourceToRead, imagesToView: needs.unviewed };
}

/** The handback's first instruction: what to do about the source, given what the review needs of it. */
function reviewFirst(review: HandbackReview | null): string {
  if (!review) return "Read current existing output files yourself, inspect recorded workerEvidence, then run verify_task.";
  const images = review.imagesToView.length ? " Before verify_task, view the images named in imagesToView with view_image." : "";
  const read = review.sourceToRead.length
    ? "Read the source the review needs yourself: each entry of sourceToRead is one read_file call, and they can all go in one round. "
      + "Then inspect recorded workerEvidence and run verify_task."
    : "The source is as you last saw it, so there is nothing to read again: inspect recorded workerEvidence, then run verify_task.";
  return read + images;
}

export type CodingReviewState = { phase: CodingPhase; childRunId?: string; reason: string };

/** Lines read around each change, and the size under which an artifact is simply read whole. */
const REVIEW_MARGIN = 30, SMALL_ARTIFACT_LINES = 300;
type LineRange = { first: number; last: number };
/** The parts of `needed` that `ranges` (sorted by first line) leave unread. */
function missingLines(ranges: LineRange[], needed: LineRange[]): LineRange[] {
  const missing: LineRange[] = [];
  for (const need of needed) {
    let next = need.first;
    for (const range of ranges) {
      if (range.last < next) continue;
      if (range.first > need.last) break;
      if (range.first > next) missing.push({ first: next, last: range.first - 1 });
      next = range.last + 1;
      if (next > need.last) break;
    }
    if (next <= need.last) missing.push({ first: next, last: need.last });
  }
  return missing;
}

type RecordedChange = ReturnType<typeof listFileChanges>["changes"][number];
/** A file's name in the change store: its path below the workspace. */
const storedPath = (path: string, workspace: string) => relative(resolve(workspace), resolveInside(path, workspace));

/**
 * The recorded writes and edits of one artifact by these runs, newest first; null when the store lists only a part.
 * One writer at a time (lib/tools/toolOperations.ts), so the main bot's and its workers' edits never interleave.
 */
function recordedChanges(stored: string, runIds: string[]): RecordedChange[] | null {
  const changes: RecordedChange[] = [];
  for (const id of runIds) {
    const listed = listFileChanges(id, stored);
    if (listed.limited) return null;
    changes.push(...listed.changes);
  }
  return changes.sort((a, b) => b.createdAt - a.createdAt);
}

/** The text of a version one of the recorded changes produced, when its snapshot was kept. */
function versionText(sha256: string, changes: RecordedChange[]): string | null {
  const change = changes.find(item => item.state === "completed" && item.available && item.after.sha256 === sha256);
  return change ? getFileChange(change.id)?.after.content ?? null : null;
}

/**
 * The lines of one version of an artifact the main bot must read. All of them, unless the file is large and recorded
 * edits account for every difference from a version the main bot knows: then the lines they changed with 30 around
 * each, or none for a version it knows. Re-reading a large single-file demo whole after every worker pass cost 50k+
 * tokens a review cycle; 14 reviews were held back for missing lines and one task reached 3.2M prompt tokens (audit
 * 2026-10-21). The edits are those of every worker of this attempt and of the main bot, from this version back to the
 * known one, so a repair worker's one line does not stand in for an earlier worker's rewrite (review 2026-10-21). A
 * change outside them - a command, a snapshot the store could not keep, no known version behind it - asks for the
 * whole file again.
 */
function changedLines(version: { sha256: string; text: string }, changes: RecordedChange[] | null, known: Set<string>): LineRange[] | "all" {
  const { text } = version, total = text.split(/\r?\n/).length;
  if (total <= SMALL_ARTIFACT_LINES) return "all";
  if (known.has(version.sha256)) return [];
  if (!changes) return "all";
  let link = version.sha256, reached = false, base: string | null = null;
  for (const change of changes) {
    // An operation that failed is not a link in the chain. If it wrote nothing, the completed changes still join hash to
    // hash from this version back to one the main bot knows, and that proves nothing else changed; if it did write
    // something, they do not join, and the whole file is read. One refused edit used to ask for all 739 lines of a
    // page whose worker had changed three places (live run, 2026-11-11).
    if (change.state === "failed") continue;
    // Changes made after this version are not on its way back.
    if (!reached && change.after.sha256 !== link) continue;
    reached = true;
    if (change.state !== "completed" || !change.available || change.after.sha256 !== link || !change.before.exists || !change.before.sha256) return "all";
    link = change.before.sha256;
    if (known.has(link)) { base = getFileChange(change.id)?.before.content ?? null; break; }
  }
  return base === null ? "all" : linesAround(lineDiff(base, text), total);
}

/** The lines a diff added or changed, and those beside a removed one, with REVIEW_MARGIN around each; "all" when the diff is too large. */
function linesAround(diff: ReturnType<typeof lineDiff>, total: number): LineRange[] | "all" {
  if (diff.tooLarge) return "all";
  // A removed line has no number in the current file: the lines on either side of where it was are read instead.
  const marks: number[] = [];
  let at = 0;
  for (const line of diff.lines) {
    if (line.after !== null) at = line.after;
    if (line.kind === "added") marks.push(at);
    else if (line.kind === "removed") marks.push(Math.max(1, at), Math.min(total, at + 1));
  }
  const ranges: LineRange[] = [];
  for (const mark of marks.sort((a, b) => a - b)) {
    const range = { first: Math.max(1, mark - REVIEW_MARGIN), last: Math.min(total, mark + REVIEW_MARGIN) }, previous = ranges.at(-1);
    if (previous && range.first <= previous.last + 1) previous.last = Math.max(previous.last, range.last); else ranges.push(range);
  }
  return ranges;
}

/** The lines of the artifact as it is now that the main bot must read after the worker (changedLines). */
function reviewScope(path: string, workspace: string, sha256: string, known: Set<string>, runIds: string[]): LineRange[] | "all" {
  try { return changedLines({ sha256, text: readFileSync(resolveInside(path, workspace), "utf8") }, recordedChanges(storedPath(path, workspace), runIds), known); }
  catch { return "all"; }
}

/**
 * The versions of the deliverables the main bot knows: one it read whole, one it wrote whole, its own edit of a version
 * it knows, and one it reviewed the way the gate asks, by reading every line in which that version differed from one
 * it knew. Each rule can build on the others, so they are applied until nothing is added. Without the last rule every
 * worker pass was measured from the last version read whole: after five repairs of a few lines each, the main bot had
 * read some 500 of a page's 570 lines five times (live run, 2026-11-12). Reads count up to `before`, the start of the
 * latest worker; a few lines read to diagnose do not review the rest. `owners` are the main bot's runs, `runIds` those
 * and its workers'.
 */
function knownVersions(ownerRows: ReturnType<typeof listMessages>, before: number, owners: string[], runIds: string[], workspace: string): Set<string> {
  const seen = new Map<string, { path: string; total: number; ranges: LineRange[] }>();
  for (const row of ownerRows) {
    if (row.name !== "read_file" || row.state !== "done" || row.created >= before) continue;
    try {
      const value = JSON.parse(splitHandle(row.content).content);
      if (typeof value.path !== "string" || typeof value.sha256 !== "string" || typeof value.content !== "string" || !Number.isSafeInteger(value.startLine) || value.startLine < 1 || !Number.isSafeInteger(value.totalLines) || value.totalLines < 1) continue;
      const entry = seen.get(value.sha256) ?? { path: value.path, total: value.totalLines, ranges: [] as LineRange[] };
      entry.ranges.push({ first: value.startLine, last: Math.min(value.totalLines, value.startLine + value.content.split("\n").length - 1) });
      seen.set(value.sha256, entry);
    } catch { /* Not a version it saw. */ }
  }
  for (const entry of seen.values()) entry.ranges.sort((a, b) => a.first - b.first);
  const ownChanges = owners.flatMap(id => listFileChanges(id).changes).sort((a, b) => a.createdAt - b.createdAt);
  const known = new Set([...seen].filter(([, entry]) => !missingLines(entry.ranges, [{ first: 1, last: entry.total }]).length).map(([sha256]) => sha256));
  for (let grew = true; grew;) {
    grew = false;
    const learn = (sha256: string) => { known.add(sha256); grew = true; };
    for (const change of ownChanges) {
      if (change.state === "completed" && change.after.sha256 && !known.has(change.after.sha256)
        && (change.operation === "write_file" || (change.before.sha256 && known.has(change.before.sha256)))) learn(change.after.sha256);
    }
    for (const [sha256, entry] of seen) {
      if (known.has(sha256)) continue;
      let changes: RecordedChange[] | null;
      try { changes = recordedChanges(storedPath(entry.path, workspace), runIds); } catch { continue; }
      const text = changes && versionText(sha256, changes);
      if (!changes || text === null) continue;
      const scope = changedLines({ sha256, text }, changes, known);
      if (scope !== "all" && !missingLines(entry.ranges, scope).length) learn(sha256);
    }
  }
  return known;
}

/** A deliverable's source the main bot has not been shown: the lines, or "all" of a file it has read nothing of. */
type UnreadSource = { path: string; lines: LineRange[] | "all" };
const lineRanges = (ranges: LineRange[]) => ranges.map(range => `${range.first}-${range.last}`).join(", ");
const unreadText = (item: UnreadSource) => (item.lines === "all" ? item.path : `${item.path} (missing lines ${lineRanges(item.lines)})`);
/** What the review of the current deliverables still needs: source to read, images to view, and required outputs that do not exist yet. */
type ReviewNeeds = { unread: UnreadSource[]; unviewed: string[]; missingOutputs: string[] };
/** Why the review cannot be told what it needs: one of the gate's reasons, and what follows its opening. */
type ReviewRefusal = { blocked: GateReason; rest: string };
type CodingRun = NonNullable<ReturnType<typeof getRun>>;
type CodingChildren = ReturnType<typeof codingChildren>;

/**
 * What the main bot has not been shown of the deliverables as they are now, or why that cannot be told (`blocked`).
 * The review gate asks this before verify_task; it is one question with one answer, whoever asks.
 */
function reviewNeeds(runId: string, parent: CodingRun, children: CodingChildren, child: CodingChildren[number]): ReviewNeeds | ReviewRefusal {
  // The same deliverables verification checks (lib/review/artifactVerification.ts artifactPaths): one list, so the review can
  // never ask about a file verification no longer counts, such as the target of a replaced check (live ABYSS run, 2026-11-10).
  let paths: string[];
  try { paths = uniqueArtifactPaths(artifactPaths(parent.conversation_id, runId), parent.workspace); }
  catch { return { blocked: "pathUnavailable", rest: " Inspect the actual files before review." }; }
  if (!paths.length) return { blocked: "noPaths", rest: " Inspect and record the actual resulting files; worker prose alone is insufficient." };
  // The whole-task contract includes future batches. Missing outputs are work
  // still to assign, not unread source. Review every existing file first and
  // allow partial verification to retain real failures; completion stays gated.
  const current: ArtifactManifest = [], missingOutputs: string[] = [];
  for (const path of paths) {
    try { current.push(...artifactManifest([path], parent.workspace)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") missingOutputs.push(path);
      else return { blocked: "unreadable", rest: ` ${error instanceof Error ? error.message : String(error)}. Inspect the actual files and report or repair the failure.` };
    }
  }
  paths = current.map(file => file.path);
  // Review belongs to an artifact version, not to the latest worker timestamp.
  // A later worker changing one source file must not invalidate already-reviewed
  // images/other source at the same hash. That includes unchanged inputs read
  // before the first worker: handback does not alter bytes or erase exposure.
  // Only the main bot's own recorded tool results count, matched to current content: those of this run and of its
  // earlier runs in this chat. Counted for the current run alone, a task that was continued had to read every file
  // and view every image again, although nothing had changed since it last did (live run, 2026-11-12: twice).
  const ownerRows = listMessages(parent.conversation_id), ownerRuns = listRuns(parent.conversation_id).map(run => run.id);
  const inspectedRows = ownerRows.filter(row => row.role === "tool" && row.state === "done");
  const reads = inspectedRows.filter(row => row.name === "read_file");
  // Resolve each spelling once in this synchronous inspection. Comparing every
  // journal page with every artifact used to repeat thousands of path checks
  // on the main thread. Nothing is cached across calls: the next inspection
  // must revalidate paths, current hashes and exact source bytes.
  const canonicalPaths = new Map<string, string>();
  const canonical = (path: string) => {
    const cached = canonicalPaths.get(path);
    if (cached !== undefined) return cached;
    const resolved = realpathSync(resolveInside(path, parent.workspace));
    const value = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    canonicalPaths.set(path, value);
    return value;
  };
  const currentByIdentity = new Map(current.map(file => [canonical(file.path), file]));
  const imagePath = (path: string) => [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(extname(path).toLowerCase());
  const viewedImages = new Set<string>();
  for (const row of inspectedRows.filter(row => row.name === "view_image")) {
    try {
      const value = JSON.parse(splitHandle(row.content).content), identity = canonical(value.path), artifact = currentByIdentity.get(identity);
      if (!imagePath(value.path) || !artifact || artifact.sha256 !== value.sha256) continue;
      // Metadata alone, a worker's view or an earlier version is not visual review.
      // Query existence rather than loading every retained image blob into memory.
      if (!db().prepare("SELECT 1 FROM attachments WHERE message_id=? AND kind='image' AND mime='image/webp' AND data LIKE 'data:image/webp;base64,%' AND length(data)>32 LIMIT 1").get(row.id)) continue;
      viewedImages.add(identity);
    } catch { /* Missing or uninspectable image evidence cannot count as reviewed. */ }
  }
  const inspected = new Map<string, LineRange[]>();
  const totalLines = new Map<string, number>();
  const sourcePages = new Map<string, Record<string, unknown>[]>();
  for (const row of reads) {
    try {
      const value = JSON.parse(splitHandle(row.content).content), identity = canonical(value.path), artifact = currentByIdentity.get(identity);
      if (!artifact || artifact.sha256 !== value.sha256) continue;
      const pages = sourcePages.get(identity) ?? [];
      pages.push(value); sourcePages.set(identity, pages);
    } catch { /* Uninspectable evidence cannot count as reviewed. */ }
  }
  for (const [identity, pages] of sourcePages) {
    try {
      const coverage = sourceReadCoverage(pages, readFileSync(identity, "utf8"));
      inspected.set(identity, coverage.ranges); totalLines.set(identity, coverage.totalLines);
    } catch { /* Missing current source cannot be treated as inspected. */ }
  }
  const owners = [...new Set([...ownerRuns, runId])], runIds = [...owners, ...children.map(run => run.id)];
  const known = knownVersions(ownerRows, child.started, owners, runIds, parent.workspace);
  const unread = paths.flatMap((path, index): UnreadSource[] => {
    // Source review is for what read_file can show. A binary or legacy-encoded deliverable is covered by its hash and
    // its checks; demanding a read of it left verify_task refused for good (audit 2026-11-11).
    if (imagePath(path) || !readableAsText(path, parent.workspace)) return [];
    const identity = canonical(path), ranges = (inspected.get(identity) ?? []).sort((a, b) => a.first - b.first), total = totalLines.get(identity);
    const scope = reviewScope(path, parent.workspace, current[index].sha256, known, runIds);
    if (scope === "all" && total === undefined) return [{ path, lines: "all" as const }];
    const missing = missingLines(ranges, scope === "all" ? [{ first: 1, last: total! }] : scope);
    return missing.length ? [{ path, lines: missing }] : [];
  });
  const unviewed = paths.filter(path => imagePath(path) && !viewedImages.has(canonical(path)));
  return { unread, unviewed, missingOutputs };
}

/** Deterministic evidence gate. Its phase is code-owned; never parse the human-readable reason to route a repair. */
export function codingReviewState(runId: string, requireVerification = false, verificationCurrent?: boolean): CodingReviewState | null {
  const config = codingTask(runId), parent = getRun(runId); if (!config || !parent) return null;
  const children = codingChildren(runId), child = children.at(-1);
  // Every reason leads with one of the gate's openings: the notice on the finished run recognises it by that (lib/team/codingReviewReasons.ts).
  const gap = (kind: GateReason, rest = ""): CodingReviewState =>
    ({ phase: GATE_REASONS[kind].phase, ...(child ? { childRunId: child.id } : {}), reason: `${GATE_REASONS[kind].opening}${rest}` });
  if (!child) return gap("noWorker", " Define structured output criteria and dispatch the configured coding worker before claiming completion.");
  if (!child.ended || child.status === "running") return gap("workerRunning");
  if (children.some(run => operationsForRun(run.id).some(op => !op.local_settled && ["executing", "outcome_unknown"].includes(op.state)))) return gap("operationUnsettled", " Inspect its recorded result before continuing writes.");
  const needs = reviewNeeds(runId, parent, children, child);
  if ("blocked" in needs) return gap(needs.blocked, needs.rest);
  const { unread, unviewed, missingOutputs } = needs;
  if (unread.length || unviewed.length) return gap(unread.length ? "unreadSource" : "unviewedImages", ` ${[
    ...(unread.length ? [`with read_file: ${unread.slice(0, 8).map(unreadText).join(", ")}${unread.length > 8 ? " (and remaining artifacts)" : ""}. Read all missing lines before verify_task; a hash command or worker report does not show the source.`] : []),
    ...(unviewed.length ? [`${unread.length ? `${GATE_REASONS.unviewedImages.opening} ` : ""}with view_image: ${unviewed.slice(0, 8).join(", ")}${unviewed.length > 8 ? " (and remaining images)" : ""}. Actual attached pixels of the current file version are required before verify_task; binary images cannot be reviewed with read_file.`] : []),
    ...(missingOutputs.length ? [`Other required outputs do not exist yet: ${missingOutputs.slice(0, 8).join(", ")}. Do not try to read them. After reviewing existing source, verify the partial work and dispatch the next unfinished batch.`] : []),
  ].join(" ")}`);
  if (missingOutputs.length) return gap("missingOutputs", ` ${missingOutputs.slice(0, 8).join(", ")}${missingOutputs.length > 8 ? " (and remaining contract outputs)" : ""}. Existing output source is inspected. Use verify_task to record partial results, then dispatch_coding_worker for the next unfinished batch within the shared budget. Do not reread unchanged files or claim completion; retain all original acceptance criteria.`);
  if (requireVerification) {
    const verification = getAgentState(parent.conversation_id).verification;
    if (!verification?.results.length || verification.checkedAt < child.ended || !(verificationCurrent ?? verificationIsCurrent(parent.conversation_id, parent.workspace))) return gap("unverified", " structured and harness-owned checks against the current artifacts after the worker finished.");
  }
  return null;
}

/** Compatibility for callers that only need the evidence explanation. */
export const codingReviewGap = (runId: string, requireVerification = false): string | null => codingReviewState(runId, requireVerification)?.reason ?? null;
