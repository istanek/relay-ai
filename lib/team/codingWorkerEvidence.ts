import type { MessageRow } from "../storage/db";
import type { Verification } from "../types";
import { splitHandle } from "../prompt/observations";
import { browserCallLabel } from "../integrations/browserTypes";
import { CODE_CHANGING_TOOLS } from "../tools/toolRegistry";

/** Where a run last edited a file or ran a command; -1 when it did neither. A failed command or write can still have changed files. */
function lastEditIndex(own: readonly MessageRow[]): number {
  let lastEdit = -1;
  own.forEach((row, index) => {
    if (row.role === "tool" && CODE_CHANGING_TOOLS.includes(row.name)) lastEdit = index;
  });
  return lastEdit;
}

/** A tool row's recorded result as an object; empty when it is missing, not JSON or not an object. */
function recordedResult(row: MessageRow): Record<string, unknown> {
  try {
    const parsed = JSON.parse(splitHandle(row.content).content);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* An unreadable result is an unknown one. */ }
  return {};
}

/** A recorded command that did not succeed: an error, a non-zero or unknown exit code, a timeout or a stop. */
export const commandFailed = (item: { state: string; exitCode: number | null; error?: string; timedOut: boolean; cancelled: boolean }) =>
  Boolean(item.state === "error" || item.exitCode !== 0 || item.error || item.timedOut || item.cancelled);

/** The same bounded command receipts serve handback and in-run compaction.
 * They quote recorded streams; a successful command is not an acceptance verdict. */
export function recordedCommandOutcomes(rows: readonly MessageRow[], runId: string) {
  const own = rows.filter(row => row.run_id === runId), lastEdit = lastEditIndex(own);
  const commands = own.flatMap((row, index) => {
    if (row.role !== "tool" || row.name !== "run_command") return [];
    // Missing results remain unknown, never a successful exit.
    const value = recordedResult(row);
    // Stopping an owned resource does not execute its original command. Its
    // management success must never become evidence of a passing build/check.
    if (value.action === "stop") return [];
    const stdout = typeof value.stdout === "string" ? value.stdout : "";
    const stderr = typeof value.stderr === "string" ? value.stderr : "";
    const command = typeof value.command === "string" ? value.command : "";
    return [{ messageId: row.id, state: row.state,
      command: command.slice(0, 400), commandExcerpted: command.length > 400,
      exitCode: typeof value.exitCode === "number" ? value.exitCode : null,
      timedOut: value.timedOut === true, cancelled: value.cancelled === true,
      error: typeof value.error === "string" ? value.error.slice(0, 400) : undefined,
      stdoutTail: stdout.slice(-1000), stderrHead: stderr.slice(0, 1500),
      stdoutOmittedChars: Math.max(0, stdout.length - 1000), stderrOmittedChars: Math.max(0, stderr.length - 1500),
      beforeLaterEditOrCommand: index < lastEdit }];
  });
  const failures = commands.filter(commandFailed).slice(-2);
  const selected = commands.filter(item => item === commands.at(-1) || failures.includes(item));
  return { total: commands.length, omitted: commands.length - selected.length, observations: selected,
    note: "Recorded command outcomes only, not an acceptance verdict. Output is excerpted where indicated. Later edits/commands may change inputs; do not automatically rerun every prior command. Use verify_task for current acceptance after the assigned repairs; the parent must still review files and verify the fixed contract." };
}

/** Bounded recorded observations, not a worker's claim that the UI passed. */
export function codingWorkerEvidence(rows: MessageRow[], runId: string, verification: Verification | null, verificationCurrent = false) {
  const own = rows.filter(row => row.run_id === runId);
  const calls = new Map<string, { action?: string }>();
  for (const row of own) {
    try {
      for (const call of JSON.parse(row.tool_calls || "[]")) if (call.function?.name === "browser") {
        const args = JSON.parse(call.function.arguments);
        calls.set(call.id, { action: browserCallLabel(args) });
      }
    } catch { /* No fabricated arguments for incomplete calls. */ }
  }
  const lastEdit = lastEditIndex(own);
  const browser = own.flatMap((row, index) => {
    if (row.role !== "tool" || row.name !== "browser") return [];
    // Without a readable result the row's own summary remains available.
    const value = recordedResult(row);
    const observed = [value.page, value.changed, ...(Array.isArray(value.newElements) ? value.newElements : [])]
      .filter(item => typeof item === "string").join("\n");
    return [{ messageId: row.id, ...calls.get(row.tool_call_id),
      state: row.state, error: typeof value.error === "string" ? value.error.slice(0, 160) : undefined,
      errorCount: typeof value.errorCount === "number" ? value.errorCount : undefined,
      errors: Array.isArray(value.errors) ? value.errors.filter(item => typeof item === "string").slice(0, 2).map(item => item.slice(0, 160)) : [],
      failedRequests: Array.isArray(value.failedRequests) ? value.failedRequests.filter(item => typeof item === "string").slice(0, 2).map(item => item.slice(0, 160)) : [],
      summary: (typeof value.summary === "string" ? value.summary : row.detail).slice(0, 160),
      observationExcerpt: observed.slice(0, 240), excerpted: observed.length > 240,
      beforeLaterEditOrCommand: index < lastEdit }];
  });
  // Keep early errors as well as the latest page observations. Missing coverage stays explicit.
  const selected = [...new Set([...browser.filter(item => item.error || item.errorCount || item.errors.length || item.failedRequests.length || item.state === "error").slice(0, 3), ...browser.slice(-5)])];
  // A worker can stop before verify_task. Preserve its actual test failures so
  // the coordinator can request a specific repair instead of starting diagnosis
  // from scratch. Command success is not an acceptance verdict.
  return {
    commands: recordedCommandOutcomes(rows, runId),
    browser: { total: browser.length, omitted: browser.length - selected.length, observations: selected,
      note: "Tool observations only, not an acceptance verdict. Excerpts and observations before later edits/commands may need fresh checks." },
    verification: verification ? { passed: verification.passed, current: verificationCurrent, checkedAt: verification.checkedAt,
      omitted: Math.max(0, verification.results.length - 12),
      results: verification.results.slice(0, 12).map(result => ({ passed: result.passed, kind: result.check.kind,
        description: result.check.description.slice(0, 180), detail: result.detail.slice(0, 200) })) } : null,
  };
}
