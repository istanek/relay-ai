import type { ComputerAccess } from "../team/botTypes";
import { toolSpec } from "../tools/toolRegistry";

/** Apply before dispatch as well as catalog discovery. Each tool's `computer` (lib/tools/toolRegistry.ts); unknown tools fail
 * closed for protected bots. */
export function computerToolAllowed(name: string, access?: ComputerAccess): boolean {
  if (!access) return name !== "computer_info" && name !== "computer_files";
  // Window input has its own live user grant and mandatory per-action approval.
  const { computer } = toolSpec(name);
  return computer === "window" || computer === "diagnostic" || access.commands === "ask" && computer === "command";
}

/** Shape-only validation also works for exports from another machine; never probes imported paths. */
export function parseComputerAccess(input: unknown): ComputerAccess {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Choose valid computer access settings.");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => key !== "commands" && key !== "readFolders") || typeof value.commands !== "string" || !["disabled", "ask"].includes(value.commands)) throw new Error("Computer commands must be disabled or require approval.");
  if (!Array.isArray(value.readFolders) || value.readFolders.length > 8 || value.readFolders.some(path => typeof path !== "string" || !path.trim() || path.length > 4096 || /[\0\r\n]/.test(path))) throw new Error("Choose up to eight read-only folders.");
  return { commands: value.commands as ComputerAccess["commands"], readFolders: [...value.readFolders] as string[] };
}
