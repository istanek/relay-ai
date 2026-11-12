import type { ToolApprovalRequest } from "../types";

/** Shared by the card and decision endpoint: Auto cannot replace consent required by a separate policy. */
export function canStopAskingForApproval(request: ToolApprovalRequest): boolean {
  return !request.requiredReason && !request.risk && !request.handoff && !request.schedule && !request.browser &&
    !["control_shared_window", "handoff_to_bot", "schedule_task", "browser"].includes(request.tool);
}
