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
    workspace: run.workspace, ...(run.error ? { error: run.error } : {}), changes: [], viewed: [], commands: [], sources: [], failures: [], contract: state.contract,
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
    // What the run looked at but did not write. A picture it only viewed is still the one thing it has to show when
    // it wrote nothing at all, and the panel opens it by path (lib/chatTurns.ts).
    if (message.name === "view_image" && typeof result.path === "string" && result.imageMime
      && !receipt.viewed!.some(seen => seen.path === result.path)) receipt.viewed!.push({ path: result.path, ...(typeof result.sha256 === "string" ? { sha256: result.sha256 } : {}) });
    // A picture an MCP server produced is a file this run saved, so it belongs with the rest of them: the receipt lists
    // it and the chat shows it, the way a generated image is shown (lib/mcpImages.ts, lib/chatTurns.ts).
    if (message.name === "mcp_call" && Array.isArray(result.pictures)) for (const picture of result.pictures) {
      if (typeof picture?.path !== "string" || typeof picture?.sha256 !== "string") continue;
      if (receipt.changes.some(change => change.path === picture.path && change.sha256 === picture.sha256)) continue;
      receipt.changes.push({ path: picture.path, sha256: picture.sha256, operation: "mcp_call" });
    }
    // A repeated background call only read the output of the copy already listed. A call that failed before it ran
    // (invalid arguments, a busy workspace, Stop) has only an error: it is among the failures, not a command that ran.
    if (message.name === "run_command" && !result.poll && typeof result.command === "string") receipt.commands.push({ command: result.command, exitCode: result.exitCode, timedOut: result.timedOut, cancelled: result.cancelled, ...(result.running ? { background: true } : {}) });
    if (["write_file", "edit_file"].includes(message.name) && result.verification) receipt.commands.push({ command: result.verification.command, exitCode: result.verification.exitCode, timedOut: Boolean(result.verification.timedOut), cancelled: Boolean(result.verification.cancelled) });
    if (message.name === "fetch_page" && result.url && result.text) receipt.sources.push({ url: result.url, title: result.title });
    if (message.name === "x_search" && Array.isArray(result.sources)) receipt.sources.push(...result.sources);
  }
  return receipt;
}
