export type FailureClass = "cancelled" | "budget" | "invalid_arguments" | "environment_changed" | "policy" | "transient" | "verification" | "tool_error" | "workspace_busy" | "configuration";

/**
 * An action that failed before it started anything: a background command over its run's limit, Stop before the process
 * was spawned. lib/tools/toolOperations.ts records its operation as failed, not as an unknown outcome that reserves the
 * workspace until someone reviews it. Same message and name as the error it stands for.
 */
export class ActionNotStarted extends Error {}
/** Stable preflight refusal, also used to reconcile the narrowly identifiable legacy lease bug. */
export const NO_ACCEPTANCE_CHECKS = "No acceptance checks are defined. Set a task contract with concrete checks first.";
export function notStarted(error: unknown): ActionNotStarted {
  if (error instanceof ActionNotStarted) return error;
  const wrapped = new ActionNotStarted(error instanceof Error ? error.message : String(error), { cause: error });
  if (error instanceof Error) wrapped.name = error.name;
  return wrapped;
}
/**
 * Whether nobody will answer in this process: the same reading of AGENT_NOBODY_ANSWERS as nobodyAnswers in
 * lib/tools/toolApprovalPolicy.ts. Read here a second time because importing that module would add this one to the
 * import cycle that scripts/architecture-baseline.json counts; tests/approvals-nobody-answers.test.mjs holds the two
 * readings together. Nothing is allowed or refused by this one: it chooses words of advice.
 */
const nobodyAnswersHere = (): boolean => process.env.AGENT_NOBODY_ANSWERS?.trim() === "1";
export function classifyFailure(message: string): { class: FailureClass; recovery: string } {
  // Refused because nobody can approve it in this run (nobodyAnswers in lib/tools/toolApprovalPolicy.ts): a command or a
  // write, a schedule, a transfer. The error says how to go on, differently for each, so the advice holds what is true
  // of all of them. Checked first: the error carries the reason of the rule that refused and what it matched, and until
  // 2026-12-22 those words chose the advice. "outside" in a deletion's reason gave "ask the user" beside "Nobody is
  // there to approve it", and the key store's reason, which names config.secrets.json, "Correct the arguments".
  // Only where nobody answers: the check goes by words, and an error can quote words from outside (an MCP server's own
  // text). Where a person is there, such a text is not answered "do not ask the user". For the same reason the advice
  // does not point at the error: the app's own refusal says how to go on and the model reads it, and beside someone
  // else's text "go on as the error says" would be the app sending the model to their instructions.
  // First the run that ended at an action held after outside content (stopAfterOutsideContent in
  // lib/tools/toolApprovals.ts). Its reason opens like a refusal's, but there is nothing to do another way: the run is
  // over. The row, and the rows of the calls after it in the same turn, stay in the chat for a run that continues the
  // task, and the chat tells the user that the action then follows the approval mode.
  if (nobodyAnswersHere() && /^Nobody is there to approve an action that follows outside content, so this run stopped without it\./.test(message)) {
    return { class: "policy", recovery: "This run was stopped at this action and nothing was executed. It is not a refusal to work around: "
      + "if the task is continued, the app decides again whether the action may run." };
  }
  if (nobodyAnswersHere() && /\bNobody is there to (?:approve|confirm) /.test(message)) return { class: "policy",
    recovery: "Nobody can approve it in this run: do not ask the user and do not repeat the action unchanged. Do not bypass the check." };
  // A Chrome tab read that did not complete (lib/integrations/chromeReadEnd.ts). Only the user's own cancellation is "cancelled";
  // a session the extension ended is the environment changing. Either way the recovery is the same and it is not
  // "inspect the last action": nothing was done, and the one wrong move is reaching for another browser. Checked
  // before the generic rules, because these sentences would otherwise be taken by the cancel/stopped rule below.
  if (/do not open the private browser tool/.test(message)) return {
    class: /^Chrome tab reading was cancelled because the user/.test(message) ? "cancelled" : "environment_changed",
    recovery: "Tell the user what happened to their Chrome tab. Do not substitute the private browser, a browser CLI or native input, and do not retry automatically." };
  // Another run holds the workspace (lib/tools/toolOperations.ts) and was already waited for. Repeating the action at once
  // meets the same reservation: on 2026-09-25 a model did that until the identical-calls guard ended its run.
  if (/\bWorkspace busy: /.test(message)) return { class: "workspace_busy", recovery: "Do not repeat this action right away. Continue with work that changes no files, or tell the user why the workspace is busy." };
  // A service refused the saved credentials (lib/tools/search.ts). From 2026-10-19 the owner's refused Ollama search key came
  // back as a generic tool error whose recovery invited another try; every retry meets the same refusal.
  if (/rejected the API key|rejected this request\. Check the API key/i.test(message)) return { class: "configuration",
    recovery: "Only the user can fix this, in Settings. Tell them once what to change; do not retry this action in this run." };
  // DuckDuckGo answered with something else than results (lib/tools/search.ts). Other words meet the same page: it refused
  // all 17 searches of the Terminal-Bench runs, and two different ones from another network on 2026-12-23.
  if (/DuckDuckGo (?:refused this search|sent a page without a result list)/.test(message)) return { class: "configuration",
    recovery: "Do not search again in this run. Read pages whose address you already know, and do not say that nothing was found. "
      + "If the task needs a search, tell the user once that it was refused and that Settings > Search offers other providers." };
  if (message === "The file changed since it was read. Read it again before writing.") return {
    class: "environment_changed",
    recovery: 'Read the current file and reconcile any changes. For an authorized replacement use expected_hash "last_read" after that read. '
      + 'An empty expected_hash only creates a new file.' };
  if (/^edit_file\.expected_hash must be/.test(message)) return { class: "invalid_arguments",
    recovery: "Read the existing file before editing. For an authorized new file use write_file with complete content and an empty expected_hash." };
  if (/^memory\.expected_updated must be/.test(message)) return { class: "invalid_arguments",
    recovery: "Omit expected_updated for a new note. To update a private note, list it and copy its exact updated number. Never guess a timestamp." };
  if (/^Shared project knowledge is read-only/.test(message)) return { class: "tool_error",
    recovery: "Shared knowledge cannot be changed here. For a private workspace preference, list with scope workspace and use that same scope for remember." };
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
