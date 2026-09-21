import { randomUUID } from "node:crypto";
import { getAgentState, getRun } from "./db";
import { harnessSettings } from "./harnessSettings";
import { pauseRunForApproval, stopRun } from "./runs";
import type { ToolContext } from "./tools";
import type { ToolApprovalRequest } from "./types";

type Pending = { request: ToolApprovalRequest; decide: (approved: boolean) => void };
const shared = globalThis as typeof globalThis & { sparkToolApprovals?: Map<string, Pending> };
const pending = () => shared.sparkToolApprovals ??= new Map();

export function pendingApprovals(conversationId: string) {
  return [...pending().values()].map(entry => entry.request).filter(request => request.conversationId === conversationId && getRun(request.runId)?.status === "running");
}

export function decideApproval(id: string, runId: string, approved: boolean) {
  const entry = pending().get(id);
  if (!entry || entry.request.runId !== runId || getRun(runId)?.status !== "running") throw new Error("This approval request has expired or was already answered.");
  // Consume the exact pending request once; callers cannot edit its arguments.
  pending().delete(id);
  if (!approved) stopRun(runId);
  entry.decide(approved);
}

export async function approveCodingAction(tool: string, args: Record<string, unknown>, context: ToolContext, workspace: string): Promise<void> {
  if (harnessSettings().approvalMode !== "ask") return;
  const checks = tool === "verify_task" ? getAgentState(context.conversationId).contract?.checks.filter(check => check.kind === "command") ?? [] : [];
  if (!["write_file", "edit_file", "run_command", "mcp_call", "ensure_runtime", "install_skill", "install_mcp_server"].includes(tool) && !checks.length) return;
  if (!context.runId) throw new Error("Ask for approval requires an active agent run; no action was executed.");
  const { signal, resume } = pauseRunForApproval(context.runId);
  const request: ToolApprovalRequest = { id: randomUUID(), runId: context.runId, conversationId: context.conversationId,
    tool, workspace, args: structuredClone(checks.length ? { checks } : args), created: Date.now() };
  const abortSignal = context.signal ? AbortSignal.any([context.signal, signal]) : signal;
  try {
    abortSignal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => { pending().delete(request.id); reject(abortSignal.reason); };
      const decide = (approved: boolean) => {
        abortSignal.removeEventListener("abort", abort);
        if (approved && !abortSignal.aborted) resolve();
        else reject(abortSignal.reason ?? new DOMException("Action rejected by the user.", "AbortError"));
      };
      pending().set(request.id, { request, decide });
      abortSignal.addEventListener("abort", abort, { once: true });
    });
    abortSignal.throwIfAborted();
  } finally { pending().delete(request.id); resume(); }
}
