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
 * Nobody will answer an approval in this process. Whoever starts the app where no person watches it says so with
 * AGENT_NOBODY_ANSWERS=1: a benchmark, a container, a job that runs the agent loop headless. What would raise a card
 * is then refused at once (lib/tools/toolApprovals.ts): nothing is executed, the model is told why, and the run goes
 * on; an action that outside content holds ends the run instead (stopAfterOutsideContent there; a consultation or a
 * specialist held by that rule alone is refused before it). Any other value, or
 * none, leaves every card waiting as before; a blank around the 1 does not count (cmd's `set X=1 && ...` stores one),
 * and another value is said once in the log, since it leaves the switch off without a sign
 * (lib/tools/toolApprovals.ts). It holds for every run of the process, a scheduled one too, and is read each time a
 * card would be raised. The process is the one that runs the agent loop: the app's server.
 *
 * Owner's decision of 2026-12-21, a tightening under rule 3 of AGENTS.md. Terminal-Bench, 2026-12-20: Relay's loop
 * ran headless in a task container, and a run waited about an hour on a card until the benchmark ended it. A card
 * waits 24 hours, in a scheduled run 15 minutes, and the app cannot tell that nobody will come. Asked "Mám postavit
 * okamžité odmítnutí schválení tam, kde nemá kdo odpovědět?", the owner answered "Ano, postavit".
 *
 * It lets nothing more run: an action that waited for an answer does not happen. What changes for the model is
 * that it learns the reason and may go on another way, where before the run stood still. A command written another
 * way that the rules do not catch runs then, as it would have run written so the first time.
 */
export function nobodyAnswers(): boolean {
  return process.env.AGENT_NOBODY_ANSWERS?.trim() === "1";
}

/**
 * A command that fetches what it then runs or installs brings something else on every run. The card says so before
 * the user allows such a command for a task. Words on the card only: nothing is decided by this.
 */
const DOWNLOADS = new RegExp(`(?:^|[\\s;&|(])(?:${["git\\s+(?:pull|fetch|clone|submodule)", "npm\\s+(?:i|install|ci|update|exec)", "npx", "pnpm", "yarn",
  "pip3?\\s+install", "uv\\s+(?:pip|sync|add)", "curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "winget", "choco", "scoop",
  "docker\\s+(?:pull|run)", "go\\s+(?:get|install)", "cargo\\s+install"].join("|")})(?=$|[\\s;&|)])`, "i");
export const commandDownloads = (command: string): boolean => DOWNLOADS.test(command);
