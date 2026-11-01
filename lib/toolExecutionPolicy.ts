/**
 * Server-owned execution metadata, independent of UI groups and MCP annotations.
 * This does not grant permission: live admission/approval checks still own that.
 * "read" describes intended user-data effects, not absence of billing or caches.
 * Operation tracking covers the workspace ledger; some native tools own their
 * settlement elsewhere. No whole-tool automatic replay is authorized here.
 */
export type ToolExecutionPolicy = Readonly<{
  effect: "read" | "write" | "mixed" | "control" | "unknown";
  tracksWorkspaceOperation: boolean;
  invalidatesVerification: boolean;
  retryScope: "none" | "plain-http-get";
}>;
const policy = (effect: ToolExecutionPolicy["effect"], tracksWorkspaceOperation = false, invalidatesVerification = false,
  retryScope: ToolExecutionPolicy["retryScope"] = "none"): ToolExecutionPolicy =>
  Object.freeze({ effect, tracksWorkspaceOperation, invalidatesVerification, retryScope });
const read = policy("read"), write = policy("write"), mixed = policy("mixed"), control = policy("control");
const workspaceWrite = policy("write", true, true);
export const TOOL_EXECUTION_POLICIES: Readonly<Record<string, ToolExecutionPolicy>> = Object.freeze({
  read_chrome_tab: mixed, view_shared_screen: read, computer_info: read, computer_files: read,
  // Native screen input has its own live grant and settlement path.
  control_shared_window: policy("write", false, true),
  google_list_accounts: read, gmail_search: read, gmail_read_messages: read, gmail_read_thread: read,
  gmail_read_attachment: read, drive_search: read, drive_read_document: read, calendar_list_calendars: read, calendar_list_events: read,
  list_files: read, read_file: read, search_files: read, view_image: read, read_skill: read,
  obs_recall: read, history_recall: read, session_search: read,
  web_search: read, x_search: read,
  // The renderer may run page scripts. Only the inner, bounded GET transport retries.
  fetch_page: policy("mixed", false, false, "plain-http-get"),
  write_file: workspaceWrite, edit_file: workspaceWrite, generate_image: workspaceWrite,
  run_command: policy("mixed", true, true), mcp_call: policy("unknown", true, true),
  // Verification may execute commands; it must never inherit read retry semantics.
  verify_task: policy("mixed", true),
  ensure_runtime: policy("write", true), install_skill: policy("write", true), install_mcp_server: policy("write", true),
  mcp_list_servers: read, mcp_list_tools: mixed, browser: mixed,
  memory: mixed, user_profile: mixed, create_bot: write, update_bot: write,
  set_task_contract: control, update_plan: control, handoff_to_bot: control,
  delegate_tasks: control, dispatch_coding_worker: control, team_message: control, schedule_task: write,
});
const unknown = policy("unknown", true, true);
export function toolExecutionPolicy(name: string): ToolExecutionPolicy {
  return Object.hasOwn(TOOL_EXECUTION_POLICIES, name) ? TOOL_EXECUTION_POLICIES[name] : unknown;
}
