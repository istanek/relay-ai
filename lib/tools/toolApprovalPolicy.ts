import type { ToolApprovalRequest } from "../types";
import { toolSpec } from "./toolRegistry";

/** Shared by the card and decision endpoint: Auto cannot replace consent required by a separate policy. */
export function canStopAskingForApproval(request: ToolApprovalRequest): boolean {
  return !request.requiredReason && !request.risk && !request.handoff && !request.schedule && !request.browser && toolSpec(request.tool).stopAsking;
}

/**
 * Shared by the card and the decision endpoint: the user may answer this card with "Approve and allow for this task",
 * after which later runs of that scheduled task run this exact command without waiting once they have read outside
 * content (lib/tools/untrustedContent.ts).
 *
 * Owner's decision of 2026-12-18. Asked "Schvalujete, aby úloha po cizím obsahu směla bez čekání spustit příkazy ze
 * svého seznamu?", the owner answered "Ano, schvaluji". It loosens what a task without its switch
 * (scheduled_tasks.unattended_commands) may do, so it is his exception to rule 3 of AGENTS.md and stands in a commit
 * of its own. It is kept as narrow as it was proposed to him: only a card that carries the task (taskAllow, which
 * the server sets where the card waits because of outside content in a scheduled run and no other rule asks about
 * the command), only run_command, and never a card that a bot's computer access, a transfer, a schedule or a browser
 * request raised.
 */
export function canAllowForTask(request: ToolApprovalRequest): boolean {
  return Boolean(request.taskAllow) && request.tool === "run_command" && request.risk?.kind === "untrusted-content"
    && !request.requiredReason && !request.handoff && !request.schedule && !request.browser;
}

/**
 * A command that fetches what it then runs or installs brings something else on every run. The card says so before
 * the user allows such a command for a task. Words on the card only: nothing is decided by this.
 */
const DOWNLOADS = new RegExp(`(?:^|[\\s;&|(])(?:${["git\\s+(?:pull|fetch|clone|submodule)", "npm\\s+(?:i|install|ci|update|exec)", "npx", "pnpm", "yarn",
  "pip3?\\s+install", "uv\\s+(?:pip|sync|add)", "curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "winget", "choco", "scoop",
  "docker\\s+(?:pull|run)", "go\\s+(?:get|install)", "cargo\\s+install"].join("|")})(?=$|[\\s;&|)])`, "i");
export const commandDownloads = (command: string): boolean => DOWNLOADS.test(command);
