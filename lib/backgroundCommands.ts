import { randomUUID } from "node:crypto";
import { log } from "./log";
import { settleOperation } from "./toolOperations";
import { startWorkspaceCommand, type CommandResult } from "./workspace";

/**
 * run_command with `background`: a dev server or a watcher keeps running while the agent tests against it.
 * Same path as a foreground command (approvals and lib/commandSafety.ts before it, the && rewrite, the Windows
 * job or the process group), but the call returns with the pid and the first output, and the process belongs to
 * its run: lib/execution.ts stops it when the run ends. It does not outlive the app either: the app's shutdown
 * stops it, an exit hook kills it, and on Windows even a killed app ends the job (lib/windowsJob.ts). Only an
 * app killed hard on macOS or Linux leaves its process group running, as it would a foreground command.
 */
type Entry = {
  id: string; runId: string; command: string; pid: number | null; started: number;
  stdout: string; stderr: string; truncated: boolean; lastOutput: number; readyAt: number;
  controller: AbortController; done?: Promise<CommandResult>; result?: CommandResult;
  stopping: boolean; operationId?: string; killNow?: () => void; wake?: () => void;
};

export const BACKGROUND_PER_RUN = 4;
/** First output: back at once when the process exits, half a second after a line that says it is ready (so a
 * URL printed after it is included), two seconds after output stops, and after ten seconds at the latest. */
const FIRST_OUTPUT_MS = 10_000, READY_GRACE_MS = 500, QUIET_MS = 2_000;
// A backstop only: the run's end stops the process long before (runs last at most two hours plus approvals).
const LIFETIME_MS = 24 * 60 * 60 * 1000, STOP_WAIT_MS = 20_000;
const KEEP = 16 * 1024;
const READY = /\b(?:listening|ready|serving|running (?:at|on)|started|compiled|watching for)\b|https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])|\bport\s+\d{2,5}\b/i;

const shared = globalThis as typeof globalThis & { sparkBackgroundCommands?: Map<string, Entry> };
function registry(): Map<string, Entry> {
  if (!shared.sparkBackgroundCommands) {
    shared.sparkBackgroundCommands = new Map();
    // The last resort when the app exits before its runs have ended.
    process.once("exit", () => { for (const entry of shared.sparkBackgroundCommands?.values() ?? []) entry.killNow?.(); });
  }
  return shared.sparkBackgroundCommands;
}

function capture(entry: Entry, stream: "stdout" | "stderr", text: string) {
  entry[stream] += text;
  if (entry[stream].length > 2 * KEEP) { entry[stream] = entry[stream].slice(-KEEP); entry.truncated = true; }
  entry.lastOutput = Date.now();
  if (!entry.readyAt && READY.test(entry[stream].slice(-(text.length + 200)))) entry.readyAt = entry.lastOutput;
  entry.wake?.();
}

const tail = (text: string) => text.length > KEEP ? text.slice(-KEEP) : text;
function snapshot(entry: Entry, extra: Record<string, unknown> = {}) {
  const result = entry.result;
  return { command: entry.command, background: true, running: !result, pid: entry.pid, exitCode: result?.exitCode ?? null,
    timedOut: false, cancelled: result?.cancelled ?? false, stdout: tail(entry.stdout), stderr: tail(entry.stderr), ms: Date.now() - entry.started,
    outputTruncated: entry.truncated || entry.stdout.length > KEEP || entry.stderr.length > KEEP || Boolean(result?.outputTruncated),
    terminationError: result?.terminationError ?? "", ...(result?.terminationProof ? { terminationProof: result.terminationProof } : {}), ...extra };
}

function settle(entry: Entry) {
  const result = entry.result!;
  const detail = result.terminationError ? "Background process termination was not confirmed; writer ownership retained."
    : entry.stopping ? "Background process stopped when its run ended." : `Background process ended by itself with exit code ${result.exitCode ?? "unknown"}.`;
  settleOperation(entry.operationId!, Boolean(result.terminationError), detail);
}

/** This run's background process started with exactly this command, if it still runs. */
export function runningBackgroundCommand(runId: string, command: string) {
  const entry = [...registry().values()].find(item => item.runId === runId && item.command === command && !item.result);
  return entry ? snapshot(entry, { alreadyRunning: true, note: "Already running in the background for this run; this is its latest output. It stops when the run ends." }) : null;
}

export type BackgroundStart = { result: ReturnType<typeof snapshot>; detail: string; holdOperation?: (id: string) => void };

/** Start the command and return once its first output is in. Stop or Send now during that wait stops it again. */
export async function startBackgroundCommand(command: string, root: string, runId: string, signal?: AbortSignal): Promise<BackgroundStart> {
  signal?.throwIfAborted();
  if ([...registry().values()].filter(entry => entry.runId === runId).length >= BACKGROUND_PER_RUN) {
    throw new Error(`At most ${BACKGROUND_PER_RUN} background commands can run in one run; the running ones stop when the run ends.`);
  }
  const entry: Entry = { id: randomUUID(), runId, command, pid: null, started: Date.now(), stdout: "", stderr: "", truncated: false,
    lastOutput: 0, readyAt: 0, controller: new AbortController(), stopping: false };
  const ended = (result: CommandResult) => {
    entry.result = result;
    registry().delete(entry.id);
    if (entry.operationId) settle(entry);
    entry.wake?.();
    return result;
  };
  // Unbuffered Python output: a server's "Serving HTTP on ..." arrives now, not when a block fills.
  entry.done = startWorkspaceCommand(command, LIFETIME_MS, root, entry.controller.signal, {
    env: { PYTHONUNBUFFERED: "1" },
    onStart: pid => { entry.pid = pid; },
    onSpawn: kill => { entry.killNow = kill; },
    onOutput: (stream, text) => capture(entry, stream, text),
  }).then(ended, error => ended({ command, exitCode: null, timedOut: false, cancelled: false, stdout: "", stderr: String(error), ms: Date.now() - entry.started,
    outputTruncated: false, terminationError: `The command runner failed, so the process may still run: ${error instanceof Error ? error.message : String(error)}` }));
  registry().set(entry.id, entry);
  const stop = () => { entry.controller.abort(signal?.reason); entry.wake?.(); };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    while (!entry.result && !signal?.aborted) {
      const until = Math.min(entry.started + FIRST_OUTPUT_MS, entry.readyAt ? entry.readyAt + READY_GRACE_MS : Infinity, entry.lastOutput ? entry.lastOutput + QUIET_MS : Infinity);
      if (Date.now() >= until) break;
      await new Promise<void>(resolve => {
        const timer = setTimeout(wake, until - Date.now());
        function wake() { clearTimeout(timer); entry.wake = undefined; resolve(); }
        entry.wake = wake;
      });
    }
  } finally { signal?.removeEventListener("abort", stop); }
  // Interrupted while starting: like a foreground command, the result says how the stopped process ended.
  if (signal?.aborted) await entry.done;
  log("info", "command.background", { runId, pid: entry.pid, running: !entry.result, ms: Date.now() - entry.started, exitCode: entry.result?.exitCode ?? null });
  const short = command.slice(0, 60);
  if (entry.result) {
    const result = entry.result;
    return { result: snapshot(entry), detail: result.terminationError || `${short} - ${result.cancelled ? "stopped" : `exited (${result.exitCode})`} before it was left running` };
  }
  return {
    result: snapshot(entry, { note: "Keeps running in the background until this run ends; it is then stopped." }),
    detail: `${short} - running in the background${entry.pid ? ` (pid ${entry.pid})` : ""}`,
    holdOperation: id => { entry.operationId = id; if (entry.result) settle(entry); },
  };
}

/**
 * The run has ended: stop its processes and wait until each one's operation is settled. Never throws, and never
 * holds the run's end longer than STOP_WAIT_MS: a process whose end is not confirmed by then keeps its operation
 * executing, so the workspace stays reserved for it (Windows confirms or force-closes within about 8 s).
 */
export async function stopBackgroundCommands(runId: string): Promise<void> {
  const entries = [...registry().values()].filter(entry => entry.runId === runId);
  if (!entries.length) return;
  for (const entry of entries) { entry.stopping = true; entry.controller.abort(new DOMException("The run ended.", "AbortError")); }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled(entries.map(entry => entry.done)), new Promise(resolve => { timer = setTimeout(resolve, STOP_WAIT_MS); })]);
  clearTimeout(timer);
  log("info", "command.background_stopped", { runId, count: entries.length, unconfirmed: entries.filter(entry => !entry.result || entry.result.terminationError).length });
}

/** App shutdown, after the runs were asked to stop. */
export async function stopAllBackgroundCommands(): Promise<void> {
  await Promise.allSettled([...new Set([...registry().values()].map(entry => entry.runId))].map(stopBackgroundCommands));
}
