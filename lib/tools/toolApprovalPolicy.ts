import type { ToolApprovalRequest } from "../types";
import { toolSpec } from "./toolRegistry";

/** Shared by the card and decision endpoint: Auto cannot replace consent required by a separate policy. */
export function canStopAskingForApproval(request: ToolApprovalRequest): boolean {
  return !request.requiredReason && !request.risk && !request.handoff && !request.schedule && !request.browser && toolSpec(request.tool).stopAsking;
}
