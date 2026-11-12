/** A coordinator cannot receive arbitrary executable strings through another tool. */
const implementationTools = new Set(["write_file", "edit_file", "run_command", "mcp_call", "ensure_runtime", "install_skill", "install_mcp_server", "handoff_to_bot"]);
export const codingCoordinatorToolAllowed = (name: string) => !implementationTools.has(name);
