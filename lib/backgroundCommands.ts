import { randomUUID } from "node:crypto";
import { ActionNotStarted, notStarted } from "./failures";
import { log } from "./log";
import { handoffCodingBackgroundOperations, settleOperation } from "./toolOperations";
import { startWorkspaceCommand, type CommandResult } from "./workspace";
import { getRun } from "./db";
import { activeRunSignal } from "./runs";

/**
 * run_command with `background`: a dev server or a watcher keeps running while the agent tests against it.
 * Same path as a foreground command (approvals and lib/commandSafety.ts before it, the && rewrite, the Windows job
 * or the process group), but the call returns with the pid and the first output, and the process belongs to its
 * run: lib/execution.ts stops it when the run ends. A coding worker may transfer its live processes to its
 * coordinator for review; they then stop with that coordinator or before its next repair worker.
 * It does not outlive the app either: the app's shutdown stops it,
 * an exit hook kills it, and on Windows even a killed app ends the job (lib/windowsJob.ts); lib/db.ts then settles
 * its operation. Only an app killed hard on macOS or Linux leaves its process group running, as it would a
 * foreground command. Repeating the exact call reads the output since the last report instead of starting a copy.
 */
type Stream = "stdout" | "stderr";
type Entry = {
  id: string; runId: string; command: string; pid: number | null; started: number;
  /** out: the newest output, at most 2 × KEEP characters a stream; total: every character; reported: those a result showed. */
  out: Record<Stream, string>; total: Record<Stream, number>; reported: Record<Stream, number>; lastOutput: number; readyAt: number;
  controller: AbortController; done?: Promise<CommandResult>; result?: CommandResult; endReported: boolean;
  stopping: boolean; operationId?: string; killNow?: () => void; wake?: () => void;
  adoptedFromRunId?: string; removeOwnerAbort?: () => void;
};

export const BACKGROUND_PER_RUN = 4;
/** First output: back at once when the process exits, half a second after a line that says it is ready (so a URL
 * printed after it is included), two seconds after output stops, and after ten seconds at the latest. A blank line
 * starts no timer. A repeated call waits up to two seconds for newer output, a moment longer once some arrives. */
const FIRST_OUTPUT_MS = 10_000, READY_GRACE_MS = 500, QUIET_MS = 2_000, POLL_WAIT_MS = 2_000, POLL_GRACE_MS = 300;
// A backstop only: the run's end stops the process long before (runs last at most two hours plus approvals).
const LIFETIME_MS = 24 * 60 * 60 * 1000, STOP_WAIT_MS = 20_000;
/** Characters of each stream a result shows; ended processes a run keeps for their last report. */
const KEEP = 16 * 1024, ENDED_KEPT = 8;
const READY = /\b(?:listening|ready|serving|running (?:at|on)|started|compiled|watching for)\b|https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])|\bport\s+\d{2,5}\b/i;

const shared = globalThis as typeof globalThis & { sparkBackgroundCommands?: Map<string, Entry> };
function registry(): Map<string, Entry> {
  if (!shared.sparkBackgroundCommands) {
    shared.sparkBackgroundCommands = new Map();
    // The last resort when the app exits before its runs have ended.
    process.once("exit", () => { for (const entry of shared.sparkBackgroundCommands?.values() ?? []) if (!entry.result) entry.killNow?.(); });
  }
  return shared.sparkBackgroundCommands;
}
const ofRun = (runId: string) => [...registry().values()].filter(entry => entry.runId === runId);

function capture(entry: Entry, stream: Stream, text: string) {
  entry.out[stream] += text; entry.total[stream] += text.length;
  if (entry.out[stream].length > 2 * KEEP) entry.out[stream] = entry.out[stream].slice(-KEEP);
  if (text.trim()) {
    entry.lastOutput = Date.now();
    if (!entry.readyAt && READY.test(entry.out[stream].slice(-(text.length + 200)))) entry.readyAt = entry.lastOutput;
  }
  entry.wake?.();
}

const unreported = (entry: Entry) => entry.total.stdout > entry.reported.stdout || entry.total.stderr > entry.reported.stderr;
/** The output no result has shown yet, its newest KEEP characters; cut when more arrived than is kept. */
function fresh(entry: Entry, stream: Stream) {
  const count = entry.total[stream] - entry.reported[stream], kept = count ? entry.out[stream].slice(-Math.min(count, KEEP)) : "";
  return { text: kept, cut: kept.length < count };
}

/** What a result says about the process: its output since the last report, which this marks as reported. */
function report(entry: Entry, extra: Record<string, unknown>) {
  const result = entry.result, stdout = fresh(entry, "stdout"), stderr = fresh(entry, "stderr");
  entry.reported = { ...entry.total };
  if (result) entry.endReported = true;
  return { command: entry.command, background: true, running: !result, pid: entry.pid, exitCode: result?.exitCode ?? null,
    timedOut: false, cancelled: result?.cancelled ?? false, stdout: stdout.text, stderr: stderr.text, ms: Date.now() - entry.started,
    outputTruncated: stdout.cut || stderr.cut, terminationError: result?.terminationError ?? "", ...(result?.terminationProof ? { terminationProof: result.terminationProof } : {}), ...extra };
}

/** Wait until `until()` (re-read on every wake) has passed, the process has ended or the signal aborts. */
async function waitWhile(entry: Entry, until: () => number, signal?: AbortSignal) {
  while (!entry.result && !signal?.aborted) {
    const deadline = until();
    if (Date.now() >= deadline) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(wake, deadline - Date.now());
      const stop = () => wake();
      signal?.addEventListener("abort", stop, { once: true });
      function wake() { clearTimeout(timer); signal?.removeEventListener("abort", stop); entry.wake = undefined; resolve(); }
      entry.wake = wake;
    });
  }
}

function settle(entry: Entry) {
  const result = entry.result!;
  const detail = result.terminationError ? "Background process termination was not confirmed; writer ownership retained."
    : entry.stopping ? "Background process stopped by its owning run." : `Background process ended by itself with exit code ${result.exitCode ?? "unknown"}.`;
  settleOperation(entry.operationId!, Boolean(result.terminationError), detail);
}

/** The process this run started with exactly this command that a repeated call reports on: one still running, or one
 * that has ended since its last report. After that last report the same call starts the command anew. */
function reportable(runId: string, command: string) {
  return ofRun(runId).filter(entry => entry.command === command && (!entry.result || !entry.endReported)).at(-1);
}

/** Whether repeating this background call only reads output (lib/runLoopDispatch.ts treats it as an inspection). */
export const isBackgroundPoll = (runId: string, command: string) => Boolean(reportable(runId, command));

/** Over the run's limit a background command is refused before its approval, and before an operation is recorded. */
export function backgroundLimitError(runId: string): string | undefined {
  return ofRun(runId).filter(entry => !entry.result).length >= BACKGROUND_PER_RUN
    ? `At most ${BACKGROUND_PER_RUN} background commands can run at once in one run; this one was not started. Repeat a running one's exact call to read its output, or run this command without background.`
    : undefined;
}

/**
 * A repeated call: no new action (no approval, no operation), the output since the last report. With none yet, it
 * waits up to POLL_WAIT_MS for some. null: nothing to report on, so the call starts the command.
 */
export async function pollBackgroundCommand(runId: string, command: string, signal?: AbortSignal): Promise<{ result: ReturnType<typeof report>; detail: string } | null> {
  const entry = reportable(runId, command);
  if (!entry) return null;
  if (!entry.result && !unreported(entry)) {
    const asked = Date.now(), seen = entry.lastOutput;
    await waitWhile(entry, () => entry.lastOutput > seen ? Math.min(asked + POLL_WAIT_MS, entry.lastOutput + POLL_GRACE_MS) : asked + POLL_WAIT_MS, signal);
  }
  // Stopped meanwhile: this result is not shown, so the output stays for the next report.
  signal?.throwIfAborted();
  const short = command.slice(0, 60), pid = entry.pid ? ` (pid ${entry.pid})` : "";
  if (entry.result) {
    const result = report(entry, { poll: true, note: "It has ended: this is its last output since the previous report. The same call again starts it anew." });
    return { result, detail: entry.result.terminationError || `${short} - ended in the background (${entry.result.cancelled ? "stopped" : `exit ${entry.result.exitCode}`})${pid}` };
  }
  const result = report(entry, { poll: true, note: "Still running in the background, not started again: stdout and stderr hold its output since the previous report. It stops when the run ends." });
  return { result, detail: `${short} - still running in the background${pid}` };
}

export type BackgroundStart = { result: ReturnType<typeof report>; detail: string; holdOperation?: (id: string) => void };

/** Start the command and return once its first output is in. Stop or Send now during that wait stops it again. */
export async function startBackgroundCommand(command: string, root: string, runId: string, signal?: AbortSignal): Promise<BackgroundStart> {
  if (signal?.aborted) throw notStarted(signal.reason);
  // Checked again here, as nothing has started: executeTool refuses the call before it is recorded.
  const full = backgroundLimitError(runId);
  if (full) throw new ActionNotStarted(full);
  const entry: Entry = { id: randomUUID(), runId, command, pid: null, started: Date.now(), out: { stdout: "", stderr: "" }, total: { stdout: 0, stderr: 0 },
    reported: { stdout: 0, stderr: 0 }, lastOutput: 0, readyAt: 0, controller: new AbortController(), endReported: false, stopping: false };
  const ended = (result: CommandResult) => {
    entry.result = result;
    entry.removeOwnerAbort?.(); entry.removeOwnerAbort = undefined;
    // After its run has ended no call reports on it; while the run goes on, its last output waits for one.
    if (entry.stopping) registry().delete(entry.id);
    else for (const old of ofRun(entry.runId).filter(item => item.result).slice(0, -ENDED_KEPT)) registry().delete(old.id);
    if (entry.operationId) settle(entry);
    entry.wake?.();
    return result;
  };
  // Unbuffered Python output: a server's "Serving HTTP on ..." arrives now, not when a block fills.
  try {
    entry.done = startWorkspaceCommand(command, LIFETIME_MS, root, entry.controller.signal, {
      env: { PYTHONUNBUFFERED: "1" },
      onStart: pid => { entry.pid = pid; },
      onSpawn: kill => { entry.killNow = kill; },
      onOutput: (stream, text) => capture(entry, stream, text),
    }).then(ended, error => ended({ command, exitCode: null, timedOut: false, cancelled: false, stdout: "", stderr: String(error), ms: Date.now() - entry.started,
      outputTruncated: false, terminationError: `The command runner failed, so the process may still run: ${error instanceof Error ? error.message : String(error)}` }));
  } catch (error) { throw notStarted(error); }
  registry().set(entry.id, entry);
  const stop = () => { entry.controller.abort(signal?.reason); entry.wake?.(); };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await waitWhile(entry, () => Math.min(entry.started + FIRST_OUTPUT_MS, entry.readyAt ? entry.readyAt + READY_GRACE_MS : Infinity, entry.lastOutput ? entry.lastOutput + QUIET_MS : Infinity), signal);
  } finally { signal?.removeEventListener("abort", stop); }
  // Interrupted while starting: like a foreground command, the result says how the stopped process ended.
  if (signal?.aborted) await entry.done;
  log("info", "command.background", { runId, pid: entry.pid, running: !entry.result, ms: Date.now() - entry.started, exitCode: entry.result?.exitCode ?? null });
  const short = command.slice(0, 60);
  if (entry.result) {
    const result = entry.result;
    return { result: report(entry, {}), detail: result.terminationError || `${short} - ${result.cancelled ? "stopped" : `exited (${result.exitCode})`} before it was left running` };
  }
  return {
    result: report(entry, { note: "Keeps running in the background until this run ends; it is then stopped. Repeat this exact call to read its newer output." }),
    detail: `${short} - running in the background${entry.pid ? ` (pid ${entry.pid})` : ""}`,
    holdOperation: id => { entry.operationId = id; if (entry.result) settle(entry); },
  };
}

/** A synchronous durable handoff before the coding child becomes terminal; never adopts a PID found outside this registry. */
export function handoffCodingBackgroundCommands(childRunId: string, parentRunId: string, parentSignal: AbortSignal): number {
  parentSignal.throwIfAborted();
  const entries = ofRun(childRunId).filter(entry => !entry.result);
  if (!entries.length) return 0;
  const child = getRun(childRunId), parent = getRun(parentRunId);
  if (!child || !parent) throw new Error("The coding handoff's child or parent no longer exists.");
  activeRunSignal(childRunId, child.conversation_id).throwIfAborted();
  const ownerSignal = AbortSignal.any([parentSignal, activeRunSignal(parentRunId, parent.conversation_id)]);
  ownerSignal.throwIfAborted();
  if (entries.some(entry => entry.stopping || entry.controller.signal.aborted || !entry.operationId || !entry.pid || !entry.killNow || !entry.done)) {
    throw new Error("A worker background process is not live and fully owned; handoff was refused.");
  }
  if (ofRun(parentRunId).filter(entry => !entry.result).length + entries.length > BACKGROUND_PER_RUN) throw new Error("The coordinator's background process limit would be exceeded.");
  const transferred = handoffCodingBackgroundOperations(childRunId, parentRunId, entries.map(entry => ({ operationId: entry.operationId!, pid: entry.pid! })));
  // No await separates the database commit from cleanup ownership. Exit handlers
  // keep the same OS job/controller and settle the new parent's operation.
  for (const entry of entries) {
    const adopted = transferred.find(item => item.sourceOperationId === entry.operationId)!;
    entry.runId = parentRunId; entry.operationId = adopted.targetOperationId; entry.adoptedFromRunId = childRunId;
    const stop = () => { entry.stopping = true; entry.controller.abort(ownerSignal.reason); entry.wake?.(); };
    entry.removeOwnerAbort = () => ownerSignal.removeEventListener("abort", stop);
    ownerSignal.addEventListener("abort", stop, { once: true });
    if (ownerSignal.aborted) stop();
  }
  log("info", "command.background_handoff", { childRunId, parentRunId, count: entries.length });
  return entries.length;
}

/**
 * The run has ended: stop its processes and wait until each one's operation is settled. Never throws, and never
 * holds the run's end longer than STOP_WAIT_MS: a process whose end is not confirmed by then keeps its operation
 * executing, so the workspace stays reserved for it (Windows confirms or force-closes within about 8 s).
 */
export async function stopBackgroundCommands(runId: string): Promise<void> {
  return stopEntries(runId, ofRun(runId));
}

/** A new repair cannot run alongside the previous worker's server/watcher. Unknown termination keeps the writer held. */
export async function stopAdoptedBackgroundCommands(runId: string): Promise<void> {
  return stopEntries(runId, ofRun(runId).filter(entry => entry.adoptedFromRunId));
}

async function stopEntries(runId: string, entries: Entry[]): Promise<void> {
  if (!entries.length) return;
  for (const entry of entries) {
    entry.stopping = true;
    if (entry.result) { entry.removeOwnerAbort?.(); registry().delete(entry.id); }
    else entry.controller.abort(new DOMException("The run ended.", "AbortError"));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled(entries.map(entry => entry.done)), new Promise(resolve => { timer = setTimeout(resolve, STOP_WAIT_MS); })]);
  clearTimeout(timer);
  log("info", "command.background_stopped", { runId, count: entries.length, unconfirmed: entries.filter(entry => !entry.result || entry.result.terminationError).length });
}

/** App shutdown, after the runs were asked to stop. */
export async function stopAllBackgroundCommands(): Promise<void> {
  await Promise.allSettled([...new Set([...registry().values()].map(entry => entry.runId))].map(stopBackgroundCommands));
}
