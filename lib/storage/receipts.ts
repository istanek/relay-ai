import { getAgentState, getJudgment, getRun, jevSkip, listMessages } from "./db";
import { splitHandle } from "../prompt/observations";
import { classifyFailure } from "../tools/failures";
import type { RunReceipt } from "../types";
import { taskContext } from "../team/taskCoordinator";
import { operationsForRun } from "../tools/toolOperations";
import { codingStore, codingTask } from "../team/codingOrchestrationState";
import { codingReviewApplicability } from "../review/reviewApplicability";
import { sourcePageIssue } from "../review/sourcePageQuality";
import { jevUsageForRun } from "../review/jevUsage";
import { actionFingerprint, successfulToolResult } from "../agent/failureCorrelation";
import { registeredArtifacts } from "../review/artifactRegistry";
import { pinWorkerProjectChecks } from "../review/codingVerification";
import { artifactPaths } from "../review/artifactVerification";
import { FILE_WRITERS } from "../tools/toolRegistry";

/**
 * Why the run's completion did not send its answer to Jev: it rests on pixels Jev never receives, or it is the notice
 * of a task the user confirmed (lib/review/reviewApplicability.ts).
 */
function picturesOnly(reason: string): RunReceipt["jevReview"] {
  return reason === "screen_evidence" || reason === "image_evidence" || reason === "scheduled_task" ? { applicability: "not_applicable", reason } : undefined;
}
const artifactKey = (path: string) => process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path;

export function buildReceipt(runId: string): RunReceipt {
  const run = getRun(runId);
  if (!run) throw new Error("No such run.");
  const messages = listMessages(run.conversation_id).filter(row => row.run_id === runId);
  const state = getAgentState(run.conversation_id);
  const receipt: RunReceipt = { status: run.status, objective: state.contract?.objective ?? "", userRequest: messages.find(row => row.role === "user")?.content ?? "",
    workspace: run.workspace, ...(run.error ? { error: run.error } : {}), changes: [], viewed: [], commands: [], sources: [], failures: [], contract: state.contract,
    verification: state.verification, semanticReview: getJudgment(runId) ? JSON.parse(getJudgment(runId)!.response) : null, stats: run.stats ? JSON.parse(run.stats) : null,
    task: taskContext(runId), operations: operationsForRun(runId), jevUsage: jevUsageForRun(runId) };
  // Preserve real judgments on older runs when their receipt is rebuilt.
  // N/A describes the workflow even if a coding run stopped or its checks failed.
  if (!receipt.semanticReview) {
    // Not checked for its screen evidence only where the run's completion decided not to send the answer: never for a run
    // that failed or stopped before it or one Jev skipped for another reason, nor by the Jev setting of a later rebuild.
    const applicability = codingReviewApplicability(runId)
      ?? picturesOnly(jevSkip(runId));
    if (applicability) receipt.jevReview = applicability;
  }
  // Keep worker authorship separate from this run's changes. Only direct children belong to this receipt;
  // a Continue attempt must not count workers from earlier attempts of the same root task again.
  if (codingTask(runId)) {
    const workers = codingStore().prepare(`SELECT r.id,r.conversation_id,r.status,r.receipt FROM coding_workers w
      JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? ORDER BY w.ordinal`).all(runId) as {
      id: string; conversation_id: string; status: RunReceipt["status"]; receipt: string | null;
    }[];
    receipt.codingWorkers = workers.map(worker => {
      let recordedChanges: number | null = null;
      try {
        const saved = JSON.parse(worker.receipt ?? "null");
        if (Array.isArray(saved?.changes) && saved.changes.every((change: unknown) => {
          if (!change || typeof change !== "object") return false;
          const item = change as Record<string, unknown>;
          return typeof item.path === "string" && typeof item.sha256 === "string" && typeof item.operation === "string";
        })) recordedChanges = saved.changes.length;
      } catch { /* Missing or malformed evidence is unknown, never zero. */ }
      return { runId: worker.id, conversationId: worker.conversation_id, status: worker.status, recordedChanges };
    });
  }
  const calls = new Map<string, { name: string; fingerprint?: string }>();
  for (const row of messages) {
    if (row.role !== "assistant" || !row.tool_calls) continue;
    try { for (const call of JSON.parse(row.tool_calls)) {
      if (typeof call.id === "string" && typeof call.function?.name === "string" && typeof call.function?.arguments === "string") {
        const value = { name: call.function.name, fingerprint: actionFingerprint(call.function.name, call.function.arguments) };
        // Duplicate call IDs are ambiguous evidence, never authorization to hide a failure.
        calls.set(call.id, calls.has(call.id) ? { name: "" } : value);
      }
    } } catch { /* Missing arguments cannot establish recovery. */ }
  }
  for (const message of messages) {
    if (message.role !== "tool") continue;
    let result;
    try { result = JSON.parse(splitHandle(message.content).content); } catch { continue; }
    const call = message.tool_call_id ? calls.get(message.tool_call_id) : undefined;
    const inputHash = call?.name === message.name ? call.fingerprint : undefined;
    if (message.state === "done" && inputHash && successfulToolResult(result)) {
      for (const failure of receipt.failures) if (!failure.recovered && failure.tool === message.name && failure.inputHash === inputHash && failure.callId !== message.tool_call_id) {
        failure.recovered = true; failure.resolvedBy = message.tool_call_id;
      }
    }
    if (message.state === "error" || message.state === "stopped") receipt.failures.push({ tool: message.name, class: classifyFailure(message.detail).class, detail: message.detail,
      ...(message.tool_call_id ? { callId: message.tool_call_id } : {}), ...(inputHash ? { inputHash } : {}) });
    if (FILE_WRITERS.includes(message.name) && result.verified) receipt.changes.push({ path: result.path, sha256: result.sha256, operation: message.name,
      ...(typeof result.changeId === "string" ? { changeId: result.changeId } : {}) });
    // A browser screenshot is a file the run saved in the workspace; the same picture again is the same file, listed once.
    if (message.name === "browser" && result.verified === true && typeof result.path === "string" && typeof result.sha256 === "string"
      && !receipt.changes.some(change => change.path === result.path && change.sha256 === result.sha256)) receipt.changes.push({ path: result.path, sha256: result.sha256, operation: "browser" });
    // What the run looked at but did not write. A picture it only viewed is still the one thing it has to show when
    // it wrote nothing at all, and the panel opens it by path (lib/client/chatTurns.ts).
    if (message.name === "view_image" && typeof result.path === "string" && result.imageMime
      && !receipt.viewed!.some(seen => seen.path === result.path)) receipt.viewed!.push({ path: result.path, ...(typeof result.sha256 === "string" ? { sha256: result.sha256 } : {}) });
    // A picture an MCP server produced is a file this run saved, so it belongs with the rest of them: the receipt lists
    // it and the chat shows it, the way a generated image is shown (lib/integrations/mcpImages.ts, lib/client/chatTurns.ts).
    if (message.name === "mcp_call" && Array.isArray(result.pictures)) for (const picture of result.pictures) {
      if (typeof picture?.path !== "string" || typeof picture?.sha256 !== "string") continue;
      if (receipt.changes.some(change => change.path === picture.path && change.sha256 === picture.sha256)) continue;
      receipt.changes.push({ path: picture.path, sha256: picture.sha256, operation: "mcp_call" });
    }
    // A repeated background call only read the output of the copy already listed. A call that failed before it ran
    // (invalid arguments, a busy workspace, Stop) has only an error: it is among the failures, not a command that ran.
    if (message.name === "run_command" && !result.poll && result.action !== "stop" && typeof result.command === "string") receipt.commands.push({ command: result.command, exitCode: result.exitCode, timedOut: result.timedOut, cancelled: result.cancelled, ...(result.running ? { background: true } : {}) });
    if (["write_file", "edit_file"].includes(message.name) && result.verification) receipt.commands.push({ command: result.verification.command, exitCode: result.verification.exitCode, timedOut: Boolean(result.verification.timedOut), cancelled: Boolean(result.verification.cancelled) });
    if (message.name === "fetch_page" && message.state === "done" && !result.error
      && result.url && result.text && !sourcePageIssue(result)) receipt.sources.push({ url: result.url, title: result.title });
    if (message.name === "x_search" && Array.isArray(result.sources)) receipt.sources.push(...result.sources);
  }
  for (const artifact of registeredArtifacts(runId, true)) {
    if (!artifact.temporary && artifact.sha256 && artifact.bytes !== null) (receipt.artifacts ??= []).push({ path: artifact.path, sha256: artifact.sha256, bytes: artifact.bytes, producer: artifact.producer, runId: artifact.runId });
  }
  for (const artifact of registeredArtifacts(runId)) {
    if ([...FILE_WRITERS, "browser"].includes(artifact.producer) && artifact.sha256 && !receipt.changes.some(change => artifactKey(change.path) === artifactKey(artifact.path) && change.sha256 === artifact.sha256)) {
      receipt.changes.push({ path: artifact.path, sha256: artifact.sha256, operation: artifact.producer });
    }
  }
  pinWorkerProjectChecks(runId, artifactPaths(run.conversation_id, runId));
  return receipt;
}
