export type FailureClass = "cancelled" | "budget" | "invalid_arguments" | "environment_changed" | "policy" | "transient" | "verification" | "tool_error" | "workspace_busy";
export function classifyFailure(message: string): { class: FailureClass; recovery: string } {
  // Another run holds the workspace (lib/toolOperations.ts) and was already waited for. Repeating the action at once
  // meets the same reservation: on 2026-09-25 a model did that until the identical-calls guard ended its run.
  if (/\bWorkspace busy: /.test(message)) return { class: "workspace_busy", recovery: "Do not repeat this action right away. Continue with work that changes no files, or tell the user why the workspace is busy." };
  // AbortSignal.timeout says "aborted due to timeout". The limit, not a user
  // cancellation, is the cause; receipts and recovery guidance must agree.
  if (/time.?limit|timed? ?out/i.test(message)) return { class: "budget", recovery: "Narrow the action or adjust the relevant limit before retrying." };
  if (/cancel|stopped|abort|interrupt/i.test(message)) return { class: "cancelled", recovery: "Inspect the last action before resuming; it may already have taken effect." };
  if (/budget|time.?limit|timed? ?out|context|token limit|output limit/i.test(message)) return { class: "budget", recovery: "Narrow the action or adjust the relevant limit before retrying." };
  if (/outside|not allowed|permission|EACCES|EPERM|denied/i.test(message)) return { class: "policy", recovery: "Use an authorized path or ask the user; do not bypass the boundary." };
  if (/changed since|changed immediately|not found|ENOENT|missing/i.test(message)) return { class: "environment_changed", recovery: "Inspect the current environment and update the action before retrying." };
  if (/argument|JSON|is required|must be|matches more than once|unknown tool|unknown handle/i.test(message)) return { class: "invalid_arguments", recovery: "Correct the arguments using the tool contract or available handles; do not repeat them unchanged." };
  if (/429|502|503|504|ECONNRESET|ECONNREFUSED|fetch failed/i.test(message)) return { class: "transient", recovery: "Check service availability; use a bounded retry." };
  if (/verification|check failed|exit [1-9]/i.test(message)) return { class: "verification", recovery: "Inspect the failed check, repair the cause and rerun it." };
  return { class: "tool_error", recovery: "Inspect the error and change the relevant condition before trying again." };
}
