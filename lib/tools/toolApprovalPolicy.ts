import type { ToolApprovalRequest } from "../types";
import { isRegistered, toolSpec } from "./toolRegistry";

/** Shared by the card and decision endpoint: Auto cannot replace consent required by a separate policy. */
export function canStopAskingForApproval(request: ToolApprovalRequest): boolean {
  return !request.requiredReason && !request.risk && !request.handoff && !request.schedule && !request.browser
    && (!isRegistered(request.tool) || toolSpec(request.tool).stopAsking);
}
