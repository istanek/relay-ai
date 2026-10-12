import type { MessageRow } from "./db";
import type { Verification } from "./types";
import { splitHandle } from "./observations";

/** Bounded recorded observations, not a worker's claim that the UI passed. */
export function codingWorkerEvidence(rows: MessageRow[], runId: string, verification: Verification | null, verificationCurrent = false) {
  const own = rows.filter(row => row.run_id === runId);
  const calls = new Map<string, { action?: string }>();
  for (const row of own) {
    try {
      for (const call of JSON.parse(row.tool_calls || "[]")) if (call.function?.name === "browser") {
        const args = JSON.parse(call.function.arguments);
        calls.set(call.id, { action: typeof args.action === "string" ? args.action.slice(0, 40) : undefined });
      }
    } catch { /* No fabricated arguments for incomplete calls. */ }
  }
  let lastEdit = -1;
  own.forEach((row, index) => {
    // A failed command/write can still have changed files before it failed.
    if (row.role === "tool" && ["write_file", "edit_file", "run_command"].includes(row.name)) lastEdit = index;
  });
  const browser = own.flatMap((row, index) => {
    if (row.role !== "tool" || row.name !== "browser") return [];
    let value: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(splitHandle(row.content).content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = parsed;
    } catch { /* Summary remains available. */ }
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
  return {
    browser: { total: browser.length, omitted: browser.length - selected.length, observations: selected,
      note: "Tool observations only, not an acceptance verdict. Excerpts and observations before later edits/commands may need fresh checks." },
    verification: verification ? { passed: verification.passed, current: verificationCurrent, checkedAt: verification.checkedAt,
      omitted: Math.max(0, verification.results.length - 12),
      results: verification.results.slice(0, 12).map(result => ({ passed: result.passed, kind: result.check.kind,
        description: result.check.description.slice(0, 180), detail: result.detail.slice(0, 200) })) } : null,
  };
}
