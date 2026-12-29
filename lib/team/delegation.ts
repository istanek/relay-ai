import { addAttachment, addMessage, createConversation, db, finishRun, getRun, listAttachments, listMessages, saveVerification } from "../storage/db";
import { guardFired } from "../storage/db";
import { beginRun, ownRunSignal, stopRun } from "../agent/runs";
import { detachBatch, detachedBatch, STOPPED_BY_OWNER, takeDetachedBatch, watchForUser } from "./detachedBatch";
import { hasQueuedMessages } from "../agent/steering";
import { executeRun, runAnswer } from "../agent/execution";
import { asCommandWorker, asDelegatingSpecialist, asDelegatingWorker, asSpecialist, asWorker, delegatesFurther, isWorker } from "./workerPolicy";
import type { Emit, StreamEvent } from "../types";
import { existsSync } from "node:fs";
import { resolveInside } from "../tools/workspace";
import { quiesceRunResources } from "../agent/runResources";
import { releaseWorkspaceWriter } from "../tools/toolOperations";
import { declaredArtifactPaths, recordRunArtifacts, writtenByRun } from "../review/artifactRegistry";
import { codingTask } from "./codingOrchestrationState";
import { childWriteProgress } from "../agent/codeProgress";
import { isCodeArtifact } from "../review/projectChecks";
import type { ToolContext } from "../tools/tools";
import type { AgentRun, Attachment } from "../types";
import { getBot } from "./bots";
import { botIdentity, type BotProfile } from "./botTypes";
import { localModelChanging } from "../models/localModels";
import { harnessSettings } from "../storage/harnessSettings";
import { hybridConsultation, hybridTarget } from "./hybridAgents";
import { contextLimit, readConfig, resolveEndpoint } from "../models/provider";
import { statedConcurrency } from "../models/inferenceAdmission";
import { BASE_WIDTH, MAX_WIDTH, placesServed, widthProblem, type WorkerSeat } from "./delegationWidth";
import { hasGoogleSources, assertGoogleConversationAccess, bindGoogleWorkerConversation, inheritGoogleSources } from "../integrations/googleWorkspacePolicy";
import { attachmentImageEvidence, MAX_DELEGATED_IMAGES, readImageEvidence } from "../tools/imageEvidence";
import { NOT_VERIFIED, reviewReason, reviewRoute, reviewSummary, runReview } from "../review/reviewPresentation";
import { BYTES_PER_TOKEN } from "../harness/tokenBudget";
import { finalReviewEvidence } from "../review/finalReviewEvidence";
import { endReadingAllowance, grantReadingAllowance, readingNote } from "./readingAllowance";
import { endedStalled, STALL_LOOK_MS, STALLED_TASK, stalledFor, stalledReason, type TeammateSigns } from "./stalledTeammate";
import { firstByteMs, MODEL_SEMANTIC_IDLE_MS } from "../models/modelStreamWatchdog";

/**
 * outputs: files the teammate is to create in its specialty; without them the teammate only reads and advises.
 * commands: the teammate may also run commands in the workspace to test or check what it reports (workerPolicy.ts
 * asCommandWorker, owner's sign-off 2026-12-10). A command can change anything there, so it has the folder to itself
 * (workspaceTurns below).
 * delegate: the teammate may give parts of its task to up to three teammates of its own, who only read
 * (workerPolicy.ts asDelegatingWorker, owner's sign-off 2026-12-14). One level: nobody below it delegates. With
 * outputs it also writes those files from what they return (asDelegatingSpecialist, owner's sign-off 2026-12-15);
 * with commands it is refused.
 */
export type DelegatedTask = { title: string; prompt: string; bot_id?: string; image_paths?: string[]; image_attachment_ids?: string[]; outputs?: string[];
  commands?: boolean; delegate?: boolean };

const MAX_OUTPUTS = 8;

/** Assigned output files: workspace-relative, exact, and no two teammates writing the same file. */
function assignedOutputs(tasks: DelegatedTask[], workspace: string, codingTeam: boolean): string[][] {
  const claimed = new Map<string, string>();
  return tasks.map(task => {
    const requested = (task.outputs ?? []).map(path => String(path).trim().replaceAll("\\", "/")).filter(Boolean);
    if (requested.length > MAX_OUTPUTS) throw new Error(`A teammate can be assigned at most ${MAX_OUTPUTS} output files.`);
    for (const path of requested) {
      if (/[*?]/.test(path)) throw new Error(`${path}: name the exact file, not a pattern.`);
      if (path.endsWith("/")) throw new Error(`${path}: name the file to create, not a folder.`);
    }
    // The same validation as every declared output: inside the workspace, not an existing folder, one spelling.
    const outputs = declaredArtifactPaths(requested, workspace);
    for (const path of outputs) {
      // With a coding team, code is the coding worker's: its batches are reviewed and verified before they count
      // (live ABYSS run, 2026-11-10: the page went to a specialist and its first version skipped that review).
      if (codingTeam && isCodeArtifact(path)) {
        throw new Error(`${path} is code: in a coding task the coding worker writes it (dispatch_coding_worker). `
          + "Give specialists the files of their field, such as images and texts. Nothing was started.");
      }
      const key = resolveInside(path, workspace).toLowerCase();
      if (claimed.has(key)) throw new Error(`${path} is assigned to two teammates ("${claimed.get(key)}" and "${task.title}"); each file has one author.`);
      claimed.set(key, task.title);
    }
    return outputs;
  });
}

/** Per assigned file: whether this specialist wrote it; an older file it left untouched is reported as such. */
function specialistOutputReport(runId: string, outputs: string[], workspace: string) {
  const written = new Set(writtenByRun(runId, outputs));
  return outputs.map(path => ({ path, created: written.has(path),
    ...(!written.has(path) && existsSync(resolveInside(path, workspace)) ? { existedUnchanged: true } : {}) }));
}

async function taskImages(task: DelegatedTask, context: ToolContext, workspace: string): Promise<Attachment[]> {
  const paths = task.image_paths ?? [], requested = task.image_attachment_ids ?? [];
  if (![paths, requested].every(values => Array.isArray(values) && values.length <= MAX_DELEGATED_IMAGES && values.every(value => typeof value === "string" && value.length > 0 && value.length <= 4096))) throw new Error("Provide at most four valid image paths or attachment IDs per worker.");
  // Inspect names first, without loading every parent's image blob into memory.
  const candidates = db().prepare("SELECT a.id,a.name,a.message_id FROM attachments a JOIN messages m ON m.id=a.message_id WHERE m.conversation_id=? AND a.kind='image'").all(context.conversationId) as { id: string; name: string; message_id: string }[];
  if (requested.some(id => !candidates.some(attachment => attachment.id === id))) throw new Error("Referenced image attachment does not belong to the parent conversation.");
  const explicitSelection = paths.length > 0 || requested.length > 0;
  const selected = candidates.filter(attachment => requested.includes(attachment.id) || !explicitSelection && attachment.name.length >= 4 && task.prompt.includes(attachment.name));
  const uniquePaths = [...new Set(paths)];
  if (uniquePaths.length + selected.length > MAX_DELEGATED_IMAGES) throw new Error("A delegated worker can receive at most four images. Select the exact image paths or attachment IDs needed.");
  const images: Attachment[] = [];
  for (const path of uniquePaths) images.push((await readImageEvidence(path, workspace, context.signal)).attachment);
  for (const candidate of selected) {
    const attachment = listAttachments([candidate.message_id]).find(item => item.id === candidate.id);
    if (!attachment) throw new Error("Referenced image attachment is no longer available.");
    images.push((await attachmentImageEvidence(attachment, context.signal)).attachment);
  }
  return images;
}

/**
 * How much of each worker's answer the parent reads in the tool result. A batch's answers together may take about a
 * quarter of the parent's window (at BYTES_PER_TOKEN), at most 18,000 characters each and at least 2,000: at 32k one
 * worker returns up to 18,000, three return 8,192 each. The full answer stays in the worker's conversation.
 */
const ANSWER_WINDOW_SHARE = 0.25, MAX_ANSWER_CHARS = 18000, MIN_ANSWER_CHARS = 2000;
export function answerAllowance(windowTokens: number, workers: number): number {
  const share = Math.floor(windowTokens * BYTES_PER_TOKEN * ANSWER_WINDOW_SHARE / Math.max(1, workers));
  return Math.max(MIN_ANSWER_CHARS, Math.min(MAX_ANSWER_CHARS, share));
}

/**
 * The parent's view of a finished consultation: the answer first, then how it ended, then Jev's advisory reading of
 * it, then identifiers. A review that reached no conclusion says so plainly; it is not a finding about the answer.
 */
function consultationResult(task: { title: string }, worker: BotProfile, run: AgentRun, answer: string, allowance: number) {
  const review = runReview(run), route = review ? reviewRoute(review) : null;
  const uncertain = run.status === "completed" && review?.status === "uncertain";
  return {
    title: task.title, answer: answer.slice(0, allowance), truncated: answer.length > allowance,
    ...(answer.length > allowance ? { answerChars: answer.length } : {}),
    status: run.status, error: run.error,
    // Stopped by the app for giving no sign of life: the owner is told that the task is its own again.
    ...(endedStalled(run.error) ? { stalled: STALLED_TASK } : {}),
    ...(uncertain ? {
      review: route === "not_verified" ? "Jev's review reached no conclusion about this answer; judge it by its evidence."
        : `The consultation completed and returned findings. Jev's uncertainty is advisory; assess the findings and recorded evidence against the owner's requirements. ${reviewReason(review)}`,
      reviewAdvisory: { status: review.status, route, coverage: review.coverage, detail: reviewReason(review) },
    } : {}),
    bot: botIdentity(worker, false), runId: run.id, conversationId: run.conversation_id,
    usage: run.stats ? workerUsage(run.stats) : null,
  };
}

/** The worker's usage as the parent model sees it; speed telemetry is for Diagnostics, not the parent's prompt. */
function workerUsage(stats: string) {
  const { speed: _speed, ...usage } = JSON.parse(stats);
  return usage;
}

/** A connection's name for a message; its ID when it is no longer configured. */
const connectionLabel = (id: string) => { try { return resolveEndpoint(id).label; } catch { return id; } };

/**
 * Where each task's requests wait, as the batch resolves it (the teammate's own connection, else the owner's), and the
 * check that the batch fits beside the parent's active workers: three at once, and more only on a connection the user
 * set to serve several requests at once (delegationWidth.ts).
 */
function batchPlaces(tasks: DelegatedTask[], parent: AgentRun, context: ToolContext, sender: BotProfile) {
  const owner = context.endpoint || parent.endpoint;
  const consult = () => {
    const settings = harnessSettings().hybridAgents;
    if (!settings.enabled || isWorker() || !tasks.some(task => hybridConsultation(task, sender.id))
      || hasGoogleSources(parent.conversation_id)) return;
    return hybridTarget(settings, resolveEndpoint(owner), readConfig().endpoints);
  };
  const hybrid = consult();
  const route = (task: DelegatedTask, target: BotProfile) => hybrid && hybridConsultation(task, sender.id) ? { ...hybrid, advisor: true } : {
    advisor: false,
    endpoint: resolveEndpoint((task.bot_id ? target.endpoint : "") || owner),
    model: (task.bot_id ? target.model : "") || context.model || parent.model,
  };
  const seat = (connection: string, label: string): WorkerSeat => ({ connection, label, serves: placesServed(statedConcurrency(connection)) });
  const added = tasks.map(task => {
    const { endpoint } = route(task, task.bot_id ? getBot(task.bot_id) : sender);
    return seat(endpoint.id, endpoint.label);
  });
  const active = () => (db().prepare("SELECT r.endpoint FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=? AND r.status='running'")
    .all(parent.id) as { endpoint: string }[]).map(row => seat(row.endpoint, connectionLabel(row.endpoint)));
  return { route, assertCapacity: () => {
    if (hybrid) {
      const current = consult();
      if (current?.model !== hybrid.model || current.endpoint.id !== hybrid.endpoint.id || current.endpoint.baseUrl !== hybrid.endpoint.baseUrl) {
        throw new Error("Hybrid settings changed before delegation. No teammate was started.");
      }
    }
    const problem = widthProblem(active(), added);
    if (problem) throw new Error(problem);
  } };
}

/**
 * Which tasks of a batch let their teammate delegate parts of them, and what a teammate that delegates may ask for.
 * nested: the batch is a teammate's own (delegatesFurther). Its teammates only read: a file, a command or a third
 * level below a teammate would be work the owner neither assigned nor reviews.
 */
function delegatingTasks(tasks: DelegatedTask[], outputsByTask: string[][], nested: boolean): boolean[] {
  const delegates = tasks.map(task => task.delegate === true);
  const more = (index: number) => tasks[index].commands === true || outputsByTask[index].length > 0;
  if (nested) {
    if (tasks.length > BASE_WIDTH) throw new Error(`A teammate gives tasks to at most ${BASE_WIDTH} teammates of its own. Nothing was started.`);
    if (tasks.some((_, index) => delegates[index] || more(index))) {
      throw new Error("Teammates of a teammate only read and advise: no outputs, no commands and no further delegation. Nothing was started.");
    }
  }
  if (delegates.some((flag, index) => flag && tasks[index].commands === true)) {
    throw new Error("A task that may delegate (delegate) runs no commands (commands). Nothing was started.");
  }
  return delegates;
}
const NO_PARENT = "Delegation requires an active parent run.";
/** What a task of a batch lets its teammate do beyond reading: write these files, run commands, or delegate. */
type BatchEntry = { outputs: string[]; commands: boolean; delegates: boolean };
/** Runs one teammate in the role its task gave it (lib/team/workerPolicy.ts). A worker is part of its parent's task: a
 * Reasoning change made while the task runs applies from the next message. */
function runTeammate(entry: ReturnType<typeof beginRun>, kind: BatchEntry, context: ToolContext, progress: (event: StreamEvent) => void) {
  const emit = kind.delegates ? nestedSteps(context.emit, entry.run.id, progress) : progress;
  const run = () => executeRun(entry, emit, { modelReasoning: context.modelReasoning });
  if (kind.outputs.length) return kind.delegates ? asDelegatingSpecialist(kind.outputs, run) : asSpecialist(kind.outputs, run);
  if (kind.commands || kind.delegates) return kind.commands ? asCommandWorker(run) : asDelegatingWorker(run);
  // Called in the role of the run that delegates: a worker's own teammate reads within a page allowance.
  if (!isWorker()) return asWorker(run);
  grantReadingAllowance(entry.run.id);
  return asWorker(run).finally(() => endReadingAllowance(entry.run.id));
}
/** The steps of a delegating teammate's own teammates pass up to the chat that shows the teammate: nothing runs out
 * of sight. Nothing else of the teammate's stream does. */
function nestedSteps(emit: Emit | undefined, runId: string, also: (event: StreamEvent) => void) {
  return (event: StreamEvent) => {
    also(event);
    if (emit && event.type === "stage" && delegatedRuns(runId).some(run => run.id === event.id)) emit(event);
  };
}

/**
 * Which tasks of a batch let their teammate run commands, after the parent has let go of the workspace for the
 * teammates that will use it. A specialist writes files and a command can change them, so the coordinator must not
 * hold the folder while it waits for either; a task cannot be both.
 */
async function freeWorkspace(parentId: string, tasks: DelegatedTask[], outputsByTask: string[][]): Promise<boolean[]> {
  const commandsByTask = tasks.map(task => task.commands === true);
  if (commandsByTask.some((commands, index) => commands && outputsByTask[index].length)) {
    throw new Error("A task either creates files (outputs) or runs commands (commands), not both. Nothing was started.");
  }
  if (outputsByTask.some(outputs => outputs.length) || commandsByTask.some(Boolean)) {
    const resources = await quiesceRunResources(parentId, new Error("Settling processes before a teammate uses the workspace."));
    if (!resources.settled || !releaseWorkspaceWriter(parentId)) {
      throw new Error("A local process from an earlier step has not settled, so no teammate that writes or runs commands was started. "
        + "Wait for it, then delegate again.");
    }
  }
  return commandsByTask;
}

/**
 * What a delegated teammate may do in the workspace, as its task was given: only read, also run commands, or write
 * the files assigned to it. Recorded for the Team view (teamActivitySnapshot.ts); the rules themselves are in
 * workerPolicy.ts and read nothing from here.
 */
export type DelegatedWork = "read" | "commands" | "files";
function recordDelegatedWork(runId: string, work: DelegatedWork) {
  db().prepare("INSERT INTO delegated_work VALUES (?, ?)").run(runId, work);
}

/**
 * The order in which the teammates of one batch use the working folder (the owner's word of 2026-12-11: three
 * reviewers, each with a file of its own to write, had worked one after another, 19 and 16 minutes, and the third
 * never started).
 * - files: a teammate with assigned files writes only those, no two of a batch share a file, and each write reserves
 *   its one file for as long as it takes (toolOperations.ts fileScope). Such teammates work at the same time.
 * - commands: a command can change anything in the folder. A teammate that runs commands starts when every earlier
 *   teammate that uses the folder has finished, and the later ones wait for it.
 * - read: a teammate that only reads waits for nobody.
 */
export type WorkspaceUse = "read" | "files" | "commands";
export function workspaceTurns() {
  let commandsDone: Promise<unknown> = Promise.resolve(), filesDone: Promise<unknown>[] = [];
  return (use: WorkspaceUse): { start: Promise<unknown>; finish: () => void } => {
    if (use === "read") return { start: Promise.resolve(), finish: () => {} };
    let finish = () => {};
    const done = new Promise<void>(resolve => { finish = resolve; });
    if (use === "files") { filesDone.push(done); return { start: commandsDone, finish }; }
    const start = Promise.all([commandsDone, ...filesDone]);
    commandsDone = done; filesDone = [];
    return { start, finish };
  };
}

export function delegatedRuns(parentRunId: string): (AgentRun & { title: string })[] {
  return db().prepare(`SELECT r.*, d.title FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=? ORDER BY r.started, r.id`).all(parentRunId) as (AgentRun & { title: string })[];
}

/** What delegate_tasks returns when the user interrupted the step ("Send now") while the batch was working: the
 * teammates were not stopped, and these are the titles of their tasks (lib/team/detachedBatch.ts). */
export type StillWorking = { stillWorking: string[]; teammates: TeammateState[] };
/** How one teammate of a batch stands, as the owner is told while the batch goes on: names, a state and times, no text
 * of its work. quietSeconds: since its run last gave a sign of life. */
export type TeammateState = { title: string; bot: string; state: string; doing?: string; minutes: number; quietSeconds?: number };
const PHASE_WORDS: Record<string, string> = { model_wait: "waiting for its model", model_output: "its model is answering", finishing: "finishing" };
/** The teammates of a run, in the order they were given their tasks. */
export function teammateStates(parentRunId: string, now = Date.now()): TeammateState[] {
  const rows = db().prepare(`SELECT d.title, r.status, r.started, r.ended, r.bot_snapshot, a.phase, a.step_label, a.last_signal
    FROM delegated_runs d JOIN runs r ON r.id=d.run_id LEFT JOIN run_activity a ON a.run_id=r.id WHERE d.parent_run_id=? ORDER BY d.rowid`)
    .all(parentRunId) as { title: string; status: string; started: number; ended: number | null; bot_snapshot: string | null; phase: string | null;
      step_label: string | null; last_signal: number | null }[];
  return rows.map(row => {
    let bot = ""; try { bot = String(JSON.parse(row.bot_snapshot || "{}").name ?? ""); } catch { /* An old run without a snapshot has no name to give. */ }
    const working = row.status === "running";
    const doing = !working ? undefined : row.phase === "step" ? row.step_label || "working" : PHASE_WORDS[row.phase ?? ""] ?? "starting";
    return { title: row.title, bot, state: working ? "working" : row.status, ...(doing ? { doing } : {}),
      minutes: Math.round(((row.ended ?? now) - row.started) / 6000) / 10,
      ...(working && row.last_signal ? { quietSeconds: Math.max(0, Math.round((now - row.last_signal) / 1000)) } : {}) };
  });
}

/**
 * The owner stops one teammate of the batch it keeps, by the title it gave the task (stop_teammate). The teammate ends
 * as stopped and the batch goes on with the rest; its result says who stopped it.
 */
export function stopTeammate(title: unknown, context: ToolContext) {
  if (!context.runId || !detachedBatch(context.runId)) throw new Error("No teammates are working for this run; nothing was stopped.");
  const working = delegatedRuns(context.runId).filter(run => run.status === "running"), wanted = String(title ?? "").trim().toLowerCase();
  const found = working.filter(run => run.title.trim().toLowerCase() === wanted);
  if (found.length !== 1) {
    // In the order the tasks were given: delegatedRuns orders by start time, and two teammates can start in one millisecond.
    const names = teammateStates(context.runId).filter(mate => mate.state === "working").map(mate => `"${mate.title}"`).join(", ") || "none";
    throw new Error(`No working teammate has the task "${String(title ?? "")}". Working now: ${names}. Nothing was stopped.`);
  }
  stopRun(found[0].id, STOPPED_BY_OWNER);
  return { stopped: found[0].title, teammates: teammateStates(context.runId) };
}
/**
 * Stops the teammates of a run that stand still (lib/team/stalledTeammate.ts), and returns the titles of their tasks.
 * Each ends as stopped with the reason in its run, the batch goes on with the rest, and the guard is counted with the
 * teammate's own run, so the experience book has it by bot and model.
 */
export function stopStalledTeammates(parentRunId: string, now = Date.now()): string[] {
  const working = db().prepare(`SELECT r.id, d.title, r.cancel_requested AS stopping, a.phase, a.step_label AS step, a.last_signal AS signal,
      (SELECT max(p.decided) FROM task_approvals p WHERE p.run_id=r.id) AS decided,
      EXISTS (SELECT 1 FROM task_approvals p WHERE p.run_id=r.id AND p.state='pending' AND p.expires>?) AS asking,
      EXISTS (SELECT 1 FROM delegated_runs c JOIN runs w ON w.id=c.run_id WHERE c.parent_run_id=r.id AND w.status='running') AS waitsForTeam
    FROM delegated_runs d JOIN runs r ON r.id=d.run_id LEFT JOIN run_activity a ON a.run_id=r.id
    WHERE d.parent_run_id=? AND r.status='running' ORDER BY d.rowid`).all(now, parentRunId) as (TeammateSigns & { id: string; title: string })[];
  // How long the model stream itself lets a request stay silent before it cuts it.
  const modelSilence = Math.max(MODEL_SEMANTIC_IDLE_MS, firstByteMs());
  const stopped: string[] = [];
  for (const mate of working) {
    const quiet = stalledFor(mate, now, modelSilence);
    if (quiet === null) continue;
    // A run of another app process cannot be stopped from here: nothing is counted, and it is looked at again.
    try { stopRun(mate.id, stalledReason(quiet)); } catch { continue; }
    guardFired(mate.id, "stalled-teammate", { parent: parentRunId, phase: mate.phase, quietMinutes: Math.floor(quiet / 60_000) }, "warn",
      mate.phase === "step" ? "step" : "request");
    stopped.push(mate.title);
  }
  return stopped;
}
/** The batch, looked at for teammates that stand still for as long as any of them works. */
function watched<Result>(parentRunId: string, batch: Promise<Result>): Promise<Result> {
  const look = setInterval(() => { try { stopStalledTeammates(parentRunId); } catch { /* The next look tries again. */ } }, STALL_LOOK_MS);
  look.unref?.();
  const done = () => clearInterval(look);
  batch.then(done, done);
  return batch;
}

/**
 * The owner is wanted though its teammates still work: the user wrote a message while it waits for them, or just
 * before, or interrupted its step ("Send now"). Never for a run that is being stopped. `done` ends the watch.
 */
function ownerWanted(runId: string, step: AbortSignal, run: AbortSignal): { wanted: Promise<"interrupted">; done: () => void } {
  const watch = watchForUser(runId);
  const wanted = new Promise<"interrupted">(resolve => {
    const check = () => { if (!run.aborted) resolve("interrupted"); };
    void watch.wrote.then(check);
    if (step.aborted || hasQueuedMessages(runId)) check(); else step.addEventListener("abort", check, { once: true });
  });
  return { wanted, done: watch.done };
}

/** Waits for the batch, or, when the user writes or interrupts the step, keeps it for the run to collect: the owner
 * answers the user and the teammates go on. */
async function batchOrStillWorking<Result>(parent: { id: string; conversation_id: string }, titles: string[], batch: Promise<Result[]>,
  cancel: (reason: unknown) => void, step: AbortSignal, run: AbortSignal): Promise<Result[] | StillWorking> {
  const parentId = parent.id;
  const owner = ownerWanted(parentId, step, run);
  const first = await Promise.race([batch, owner.wanted]).finally(owner.done);
  if (first !== "interrupted") return first;
  detachBatch(parentId, parent.conversation_id, titles, batch, cancel);
  return { stillWorking: titles, teammates: teammateStates(parentId) };
}

/**
 * The batch that went on while the owner answered the user, collected by the run once it has. Waits for the
 * teammates that still work; when the user writes or interrupts again, it leaves them working again.
 */
export async function collectDetachedBatch(context: ToolContext): Promise<unknown[] | StillWorking> {
  const batch = detachedBatch(context.runId), run = context.runId ? ownRunSignal(context.runId) : undefined;
  if (!batch || !context.runId || !context.signal || !run) throw new Error("No teammates are working for this run.");
  const owner = ownerWanted(context.runId, context.signal, run);
  const first = await Promise.race([batch.results, owner.wanted]).finally(owner.done);
  if (first === "interrupted") return { stillWorking: batch.titles, teammates: teammateStates(context.runId) };
  takeDetachedBatch(context.runId);
  return first;
}

function announceTeammate(run: AgentRun, title: string, sender: string, advisor: boolean, connection: string, emit?: Emit) {
  const worker = JSON.parse(run.bot_snapshot!) as BotProfile;
  const label = advisor ? "Hybrid advisor · " + run.model : worker.avatar + " " + worker.name;
  const step = { id: run.id, label: label + ": " + title, icon: "list" };
  const stepDetail = advisor ? connection + " · Requested by " + sender : "Delegated by " + sender;
  emit?.({ type: "stage", ...step, detail: stepDetail, state: "active",
    participant: { role: advisor ? "advisor" : "teammate", name: worker.name, model: run.model, connection } });
  return { step, stepDetail, worker };
}

/** Parent awaits the whole batch, so it cannot mutate the shared workspace
 * while its workers read. Child policy is enforced at tool dispatch as well. A step the user interrupts returns
 * while the teammates go on (StillWorking); the run's own signal, not the step's, is what stops them. */
export async function delegateTasks(tasks: DelegatedTask[], context: ToolContext) {
  const parent = context.runId ? getRun(context.runId) : null;
  // A teammate delegates only when its own task said so (workerPolicy.ts delegatesFurther).
  const nested = isWorker(), refused = nested && !delegatesFurther();
  if (refused || !parent || parent.status !== "running" || parent.conversation_id !== context.conversationId || !context.signal) throw new Error(NO_PARENT);
  context.signal.throwIfAborted();
  if (detachedBatch(parent.id)) throw new Error("Teammates of the earlier batch are still working. Their results arrive first; no new batch was started.");
  // Stop, the run's time limit and the app's end stop the teammates. "Send now" interrupts the owner's step only.
  const stepSignal = context.signal, runSignal = ownRunSignal(parent.id) ?? stepSignal;
  if (tasks.length > MAX_WIDTH) throw new Error(`Delegate at most ${MAX_WIDTH} tasks per batch.`);
  const sender: BotProfile = context.bot ?? (parent.bot_snapshot ? JSON.parse(parent.bot_snapshot) : getBot());
  const { route: taskRoute, assertCapacity } = batchPlaces(tasks, parent, context, sender);
  assertCapacity();
  // Validate the destination and source-account grants before decoding/copying images.
  // Image reads await outside the SQLite transaction; the complete batch is still
  // reserved synchronously before any provider request or child execution.
  const prepared = [];
  for (const task of tasks) {
    const target = task.bot_id ? getBot(task.bot_id) : sender;
    if (target.id !== sender.id && !sender.teammates.includes(target.id)) throw new Error("This bot is not an allowed teammate. Check the team settings.");
    assertGoogleConversationAccess(context.conversationId, sender.id);
    assertGoogleConversationAccess(context.conversationId, target.id);
    prepared.push({ task, images: await taskImages(task, context, parent.workspace) });
  }
  const outputsByTask = assignedOutputs(tasks, parent.workspace, Boolean(codingTask(parent.id)));
  const delegatesByTask = delegatingTasks(tasks, outputsByTask, nested);
  const commandsByTask = await freeWorkspace(parent.id, tasks, outputsByTask);
  context.signal.throwIfAborted();
  const allowance = answerAllowance(contextLimit(resolveEndpoint(context.endpoint || parent.endpoint)), tasks.length);
  // Reserve the complete batch synchronously, before any provider request.
  const entries: (BatchEntry & { advisor: boolean; connection: string; entry: ReturnType<typeof beginRun>; task: { title: string; prompt: string } })[] = [];
  db().exec("BEGIN IMMEDIATE");
  try {
    assertGoogleConversationAccess(context.conversationId, sender.id);
    assertCapacity();
    for (const [index, { task, images }] of prepared.entries()) {
      const target = task.bot_id ? getBot(task.bot_id) : sender;
      if (target.id !== sender.id && !sender.teammates.includes(target.id)) throw new Error("This bot is not an allowed teammate. Check the team settings.");
      assertGoogleConversationAccess(context.conversationId, target.id);
      const { endpoint, model, advisor } = taskRoute(task, target);
      if (localModelChanging(endpoint.baseUrl)) throw new Error("The teammate's model is still loading.");
      const conversation = createConversation(`Worker: ${task.title}`, target.id);
      bindGoogleWorkerConversation(conversation.id);
      inheritGoogleSources(context.conversationId, conversation.id, target.id);
      // Consultations inherit the configured deadline and shared task allowance,
      // including unlimited settings; read-only work has no separate hidden timer.
      const entry = beginRun(conversation.id, parent.workspace, endpoint.id, model, undefined, { parentRunId: parent.id });
      entries.push({ entry, task, advisor, connection: endpoint.label,
        outputs: outputsByTask[index], commands: commandsByTask[index], delegates: delegatesByTask[index] });
      db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(entry.run.id, parent.id, task.title);
      recordDelegatedWork(entry.run.id, outputsByTask[index].length ? "files" : commandsByTask[index] ? "commands" : "read");
      const message = addMessage(conversation.id, "user", nested ? task.prompt + readingNote() : task.prompt, { runId: entry.run.id });
      for (const image of images) addAttachment(message.id, image);
    }
    db().exec("COMMIT");
  } catch (error) {
    db().exec("ROLLBACK"); for (const { entry } of entries) entry.dispose(); throw error;
  }
  const turn = workspaceTurns();
  const batch = Promise.all(entries.map(async ({ entry, task, advisor, connection, outputs, commands, delegates }) => {
    const specialist = outputs.length > 0, { start, finish } = turn(specialist ? "files" : commands ? "commands" : "read");
    const cancel = () => entry.controller.abort(runSignal.reason);
    runSignal.addEventListener("abort", cancel, { once: true });
    if (runSignal.aborted) cancel();
    try {
      const { step, stepDetail, worker } = announceTeammate(entry.run, task.title, sender.name, advisor, connection, context.emit);
      await start;
      const result = await runTeammate(entry, { outputs, commands, delegates }, context, childWriteProgress(context.emit, step, stepDetail));
      // A command may have changed the files: the parent's earlier verification no longer covers them.
      if (commands) { releaseWorkspaceWriter(entry.run.id); saveVerification(context.conversationId, null); }
      if (specialist) {
        releaseWorkspaceWriter(entry.run.id);
        // What the specialist wrote, not what happens to exist: an untouched older file is not its work.
        const written = writtenByRun(entry.run.id, outputs);
        recordRunArtifacts(parent.id, parent.workspace, written, "specialist");
        // New bytes among the deliverables: the parent's earlier verification no longer covers them.
        if (written.length) saveVerification(context.conversationId, null);
      }
      inheritGoogleSources(result.run.conversation_id, context.conversationId, sender.id);
      // Completed means the consultation returned findings, not that Jev verified
      // them. Preserve both ordinary abstentions and uncertain negative leans.
      const review = runReview(result.run), route = review ? reviewRoute(review) : null;
      const uncertain = result.run.status === "completed" && review?.status === "uncertain";
      context.emit?.({ type: "stage", id: entry.run.id, label: advisor ? step.label : task.title,
        detail: `Worker ${result.run.status}${uncertain ? ` · ${reviewSummary(review)?.label ?? NOT_VERIFIED}` : ""}`, state: result.run.status === "completed" ? uncertain ? route === "needs_review" ? "warning" : "unverified" : "done" : "warning", icon: "list" });
      return { ...consultationResult(task, worker, result.run, result.answer, allowance),
        ...(specialist ? { outputs: specialistOutputReport(entry.run.id, outputs, parent.workspace) } : {}) };
    } catch (error) {
      // Wait for every sibling even if persisting one worker failed; the parent
      // must not resume workspace mutations while another worker is still reading.
      const message = error instanceof Error ? error.message : String(error);
      try { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed", message); } catch { /* Preserve the original error. */ }
      entry.dispose();
      return { title: task.title, answer: "", truncated: false, status: "failed", error: message, runId: entry.run.id, conversationId: entry.run.conversation_id, usage: null };
    } finally { finish(); runSignal.removeEventListener("abort", cancel); }
  })).then(results => withRequestedReviews(parent.id, results));
  const stopAll = (reason: unknown) => { for (const { entry } of entries) entry.controller.abort(reason); };
  return batchOrStillWorking(parent, entries.map(({ task }) => task.title), watched(parent.id, batch), stopAll, stepSignal, runSignal);
}

/**
 * What the owner reads with a review the task asks for, once it covers the current files: that it is that review,
 * and that changing the files afterwards calls for another one. The owner decides what to repair; it should know what
 * a repair costs when it does. Without this an owner had two cosmetic findings of an otherwise clean review repaired
 * and went through two more rounds of review and repair, some twenty minutes (live run, 2026-11-12).
 */
export function requestedReviewNote(paths: string[]): string {
  return `This is the review the task asks for, and it covers ${paths.join(", ")} as ${paths.length === 1 ? "it is" : "they are"} now. `
    + "Repair what has to be repaired: a change to these files then needs one more review of the changed version before the task can finish. "
    + "A finding you leave as it is belongs in your final answer.";
}

/** A batch's results, with the note on each that is the current review of a task's review obligation. */
function withRequestedReviews<Result extends { runId: string }>(parentRunId: string, results: Result[]): (Result & { requestedReview?: string })[] {
  const reviews = finalReviewEvidence(parentRunId).reviews.filter(review => review.status === "current");
  return results.map(result => {
    const review = reviews.find(item => item.runId === result.runId);
    return review ? { ...result, requestedReview: requestedReviewNote(review.paths) } : result;
  });
}

export function workerResult(runId: string) {
  return runAnswer(listMessages(getRun(runId)?.conversation_id ?? ""), runId);
}
