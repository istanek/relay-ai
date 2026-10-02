import { getAgentState, getJudgment, getRun, listMessages } from "./db";
import { splitHandle } from "./observations";
import { classifyFailure } from "./failures";
import type { RunReceipt } from "./types";
import { taskContext } from "./taskCoordinator";
import { operationsForRun } from "./toolOperations";

export function buildReceipt(runId: string): RunReceipt {
  const run = getRun(runId);
  if (!run) throw new Error("No such run.");
  const messages = listMessages(run.conversation_id).filter(row => row.run_id === runId);
  const state = getAgentState(run.conversation_id);
  const receipt: RunReceipt = { status: run.status, objective: state.contract?.objective ?? "", userRequest: messages.find(row => row.role === "user")?.content ?? "",
    workspace: run.workspace, ...(run.error ? { error: run.error } : {}), changes: [], commands: [], sources: [], failures: [], contract: state.contract,
    verification: state.verification, semanticReview: getJudgment(runId) ? JSON.parse(getJudgment(runId)!.response) : null, stats: run.stats ? JSON.parse(run.stats) : null,
    task: taskContext(runId), operations: operationsForRun(runId) };
  for (const message of messages) {
    if (message.role !== "tool") continue;
    let result;
    try { result = JSON.parse(splitHandle(message.content).content); } catch { continue; }
    if (message.state === "error" || message.state === "stopped") receipt.failures.push({ tool: message.name, class: classifyFailure(message.detail).class, detail: message.detail });
    if (["write_file", "edit_file", "generate_image"].includes(message.name) && result.verified) receipt.changes.push({ path: result.path, sha256: result.sha256, operation: message.name });
    // A browser screenshot is a file the run saved in the workspace; the same picture again is the same file, listed once.
    if (message.name === "browser" && result.verified === true && typeof result.path === "string" && typeof result.sha256 === "string"
      && !receipt.changes.some(change => change.path === result.path && change.sha256 === result.sha256)) receipt.changes.push({ path: result.path, sha256: result.sha256, operation: "browser" });
    // A repeated background call only read the output of the copy already listed. A call that failed before it ran
    // (invalid arguments, a busy workspace, Stop) has only an error: it is among the failures, not a command that ran.
    if (message.name === "run_command" && !result.poll && typeof result.command === "string") receipt.commands.push({ command: result.command, exitCode: result.exitCode, timedOut: result.timedOut, cancelled: result.cancelled, ...(result.running ? { background: true } : {}) });
    if (["write_file", "edit_file"].includes(message.name) && result.verification) receipt.commands.push({ command: result.verification.command, exitCode: result.verification.exitCode, timedOut: Boolean(result.verification.timedOut), cancelled: Boolean(result.verification.cancelled) });
    if (message.name === "fetch_page" && result.url && result.text) receipt.sources.push({ url: result.url, title: result.title });
    if (message.name === "x_search" && Array.isArray(result.sources)) receipt.sources.push(...result.sources);
  }
  return receipt;
}
