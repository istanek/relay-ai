import type { ResponsePart } from "../client/responsePresentation";
import type { RunStatus } from "../types";

type DispatchMessage = { id: string; run_id: string; role: string; name: string; tool_call_id: string; tool_calls: string; content: string; created: number };
const dispatchCalls = (message: DispatchMessage): string[] => {
  try {
    const calls = JSON.parse(message.tool_calls);
    return Array.isArray(calls) ? calls.filter(call => call?.function?.name === "dispatch_coding_worker" && typeof call.id === "string").map(call => call.id) : [];
  } catch { return []; }
};

/** Durable placement: completed dispatches link by tool-call ID; live dispatches use their already-saved parent round. */
export function codingDispatchMessage(messages: readonly DispatchMessage[], parentRunId: string, worker: { id: string; started: number }): string | undefined {
  const parent = messages.filter(message => message.run_id === parentRunId);
  const dispatches = parent.filter(message => message.role === "assistant" && dispatchCalls(message).length > 0);
  for (const result of parent) {
    if (result.role !== "tool" || result.name !== "dispatch_coding_worker") continue;
    try {
      if (JSON.parse(result.content)?.runId !== worker.id) continue;
      const message = dispatches.find(message => dispatchCalls(message).includes(result.tool_call_id));
      if (message) return message.id;
    } catch { /* A live or older incomplete result still has its dispatch round below. */ }
  }
  return dispatches.reverse().find(message => message.created <= worker.started)?.id;
}

/** The stream already attaches the child's run ID to the round which dispatched it. Never infer order from prose. */
export function codingWorkerAnchor(parts: readonly ResponsePart[], worker: { id: string; parentMessageId?: string }): string | undefined {
  return parts.find(part => part.id === worker.parentMessageId)?.id
    ?? parts.find(part => part.steps?.some(step => step.id === worker.id))?.id;
}

/** A worker's completion is separate from the main bot's acceptance of the task. */
export function codingWorkerPhase(status: RunStatus, parentStatus: RunStatus, reviewer: string, latest = true, parentPhase?: string | null): { label: string; note?: string } {
  if (status === "running") return { label: "Implementation in progress" };
  if (!latest) return { label: "Earlier implementation · Further work requested" };
  if (parentStatus === "running") return {
    label: `${status === "completed" ? "Implementation returned" : "Partial implementation"} · ${parentPhase === "review" ? "Reviewing results" : "Task in progress"}`,
    note: `The coding step has ended. ${reviewer} ${parentPhase === "review" ? "is reviewing the result" : "is continuing the task"}; the task is not finished.`,
  };
  if (parentStatus === "completed") return { label: "Implementation returned · Review complete" };
  return { label: `Implementation ${status.replaceAll("_", " ")} · ${parentStatus === "stopped" ? "Task stopped" : "Review incomplete"}`,
    note: "The task has not been accepted as complete. See the main bot's result and Run details for the remaining checks." };
}
