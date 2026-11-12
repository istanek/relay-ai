import type { ComputerAccess } from "../team/botTypes";

const diagnosticTools = new Set([
  "computer_info", "computer_files", "list_files", "read_file", "search_files", "view_image", "view_shared_screen", "read_chrome_tab",
  "web_search", "fetch_page", "x_search", "obs_recall", "read_skill", "update_plan", "history_recall", "session_search",
]);
const commandTools = new Set(["run_command", "ensure_runtime"]);

/** Apply before dispatch as well as catalog discovery. Unknown tools fail closed for protected bots. */
export function computerToolAllowed(name: string, access?: ComputerAccess): boolean {
  if (!access) return name !== "computer_info" && name !== "computer_files";
  // Window input has its own live user grant and mandatory per-action approval.
  return name === "control_shared_window" || diagnosticTools.has(name) || access.commands === "ask" && commandTools.has(name);
}

/** Shape-only validation also works for exports from another machine; never probes imported paths. */
export function parseComputerAccess(input: unknown): ComputerAccess {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Choose valid computer access settings.");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => key !== "commands" && key !== "readFolders") || typeof value.commands !== "string" || !["disabled", "ask"].includes(value.commands)) throw new Error("Computer commands must be disabled or require approval.");
  if (!Array.isArray(value.readFolders) || value.readFolders.length > 8 || value.readFolders.some(path => typeof path !== "string" || !path.trim() || path.length > 4096 || /[\0\r\n]/.test(path))) throw new Error("Choose up to eight read-only folders.");
  return { commands: value.commands as ComputerAccess["commands"], readFolders: [...value.readFolders] as string[] };
}
