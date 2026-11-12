import type { AcceptanceCheck } from "../types";

/** A coordinator cannot receive arbitrary executable strings through another tool. */
const implementationTools = new Set(["write_file", "edit_file", "run_command", "mcp_call", "ensure_runtime", "install_skill", "install_mcp_server", "handoff_to_bot"]);
export const codingCoordinatorToolAllowed = (name: string) => !implementationTools.has(name);
export function assertCodingChecks(checks: readonly AcceptanceCheck[]) {
  if (checks.some(check => check.kind === "command")) throw new Error("Coding coordinators cannot supply executable command checks. Declare file_exists/file_contains/browser/source_url criteria and delegate implementation. verify_task runs the harness-owned syntax checks and project tests pinned to the worker handoff; arbitrary shell belongs to the worker.");
}
