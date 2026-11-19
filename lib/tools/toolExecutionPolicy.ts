/**
 * Server-owned execution metadata, independent of UI groups and MCP annotations.
 * This does not grant permission: live admission/approval checks still own that.
 * "read" describes intended user-data effects, not absence of billing or caches.
 * Operation tracking covers the workspace ledger; some native tools own their
 * settlement elsewhere. No whole-tool automatic replay is authorized here.
 * Each tool's policy is its `execution` in lib/tools/toolRegistry.ts.
 */
export type ToolExecutionPolicy = Readonly<{
  effect: "read" | "write" | "mixed" | "control" | "unknown";
  tracksWorkspaceOperation: boolean;
  invalidatesVerification: boolean;
  retryScope: "none" | "plain-http-get";
  /** Only adapters consisting of bounded local operations may settle a plain
   * exception. Other adapters must provide typed effects or remain uncertain. */
  failureSettlement: "adapter" | "bounded-local";
}>;
export const policy = (effect: ToolExecutionPolicy["effect"], tracksWorkspaceOperation = false, invalidatesVerification = false,
  retryScope: ToolExecutionPolicy["retryScope"] = "none", failureSettlement: ToolExecutionPolicy["failureSettlement"] = "adapter"): ToolExecutionPolicy =>
  Object.freeze({ effect, tracksWorkspaceOperation, invalidatesVerification, retryScope, failureSettlement });
export const READ = policy("read"), WRITE = policy("write"), MIXED = policy("mixed"), CONTROL = policy("control");
export const WORKSPACE_WRITE = policy("write", true, true);
export const LOCAL_WRITE = policy("write", true, true, "none", "bounded-local");
/** A tool without a policy is handled like a write: tracked as a workspace operation, and it invalidates verification. */
export const UNKNOWN = policy("unknown", true, true);
