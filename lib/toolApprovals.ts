import { randomUUID } from "node:crypto";
import { getAgentState, getRun } from "./db";
import { harnessSettings } from "./harnessSettings";
import { pauseRunForApproval, stopRun } from "./runs";
import type { ToolContext } from "./tools";
import type { ToolApprovalRequest } from "./types";
import type { BotHandoff } from "./botTypes";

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
  if (!approved && !entry.request.handoff) stopRun(runId);
  entry.decide(approved);
}

/** Responsibility changes always require consent, regardless of coding approval mode. */
export async function approveBotHandoff(handoff: BotHandoff, context: ToolContext, workspace: string): Promise<boolean> {
  if (!context.runId) throw new Error("A bot transfer requires an active run and user confirmation.");
  const { signal, resume } = pauseRunForApproval(context.runId);
  const request: ToolApprovalRequest = { id: randomUUID(), runId: context.runId, conversationId: context.conversationId,
    tool: "handoff_to_bot", workspace, args: { bot_id: handoff.to.id, reason: handoff.reason }, handoff: structuredClone(handoff), created: Date.now() };
  const abortSignal = context.signal ? AbortSignal.any([context.signal, signal]) : signal;
  try {
    abortSignal.throwIfAborted();
    const approved = await new Promise<boolean>((resolve, reject) => {
      const abort = () => { pending().delete(request.id); reject(abortSignal.reason); };
      const decide = (value: boolean) => {
        abortSignal.removeEventListener("abort", abort);
        if (abortSignal.aborted) reject(abortSignal.reason); else resolve(value);
      };
      pending().set(request.id, { request, decide });
      abortSignal.addEventListener("abort", abort, { once: true });
    });
    abortSignal.throwIfAborted();
    return approved;
  } finally { pending().delete(request.id); resume(); }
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
