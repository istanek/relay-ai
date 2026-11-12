/**
 * The two contract tools the model uses, connected to this app's storage:
 *  - set_task_contract: what the user asked for (requirements) and the checks that prove each one;
 *  - revise_checks: add checks, replace a wrong check with a reason, link project checks, add reviewers.
 *
 * The rules live in lib/harness/contract.ts and lib/harness/checks.ts. This file only gathers what those pure
 * modules need (the saved contract, whether work has started, the role, the workspace) and saves the result.
 */
import { BROWSER_ASSERTIONS, BROWSER_STEP_ACTIONS, MAX_STEP_WAIT_MS, PRESS_KEYS } from "../../electron/browser-acceptance-contract.js";
import { getAgentState, getRun, listMessages, saveContract } from "../storage/db";
import { bots, getBot } from "../team/bots";
import { CHECK_KINDS, REQUIREMENT_KINDS, type CheckSpec } from "../harness/checks";
import { activeChecks, ContractError, contractForModel, contractStatus, defineContract, reviseChecks, type ContractUpdate, type DefineInput, type Rejection,
  type ReviseInput, type TaskContract } from "../harness/contract";
import { pathDigest } from "./pathDigest";
import { codingChildren, codingTask } from "../team/codingOrchestrationState";
import { coordinatorProjectChecks } from "./codingVerification";
import { planProjectChecks } from "./projectChecks";
import { recordTaskContract, savedTaskContract, taskContext } from "../team/taskCoordinator";
import { toolExecutionPolicy } from "../tools/toolExecutionPolicy";
import { assertGoogleConversationAccess } from "../integrations/googleWorkspacePolicy";
import { resolveInside } from "../tools/workspace";
import { statSync } from "node:fs";
import type { BotProfile } from "../team/botTypes";
import type { Schema, ToolDefinition } from "../tools/toolTypes";
import type { Emit } from "../types";

export const CONTRACT_TOOLS = ["set_task_contract", "revise_checks"] as const;

// ---------------------------------------------------------------------------------------------------------
// Tool definitions. Property order matters for grammar-constrained local models: a value comes after the field
// that gives it meaning (assertion, then selector, then expected).

const text = (description: string, maxLength: number): Schema => ({ type: "string", description, maxLength });

function checkProperties(allowCommands: boolean): Record<string, Schema> {
  return {
    kind: { type: "string", enum: CHECK_KINDS.filter(kind => allowCommands || kind !== "command") },
    target: text("File or folder path, URL, shell command, or the workspace .html page for browser checks.", 2000),
    description: text("Optional short label.", 160),
    assertion: { type: "string", enum: [...BROWSER_ASSERTIONS], description: "Browser checks only." },
    selector: text("Plain CSS selector (no text= or :has-text). Omit to check the whole page: text, overflow, console errors, requests.", 300),
    expected: text("Text to find or forbid; stdout substring for command; exact number for count and source_read.", 1000),
    ...(allowCommands ? { exitCode: { type: "integer", minimum: 0, maximum: 255, description: "command: exit code that passes; default 0." } } : {}),
    minCount: { type: "integer", minimum: 1, maximum: 32 },
    animated: { type: "boolean", description: "webgl_rendered only: pixels keep changing." },
    steps: { type: "array", maxItems: 24, description: "Browser setup on a fresh page, before the assertion.", items: { type: "object", properties: {
      action: { type: "string", enum: [...BROWSER_STEP_ACTIONS] },
      selector: { type: "string", maxLength: 300 },
      value: { type: "string", maxLength: 2000, description: "fill: text; select: option value or label." },
      ms: { type: "integer", minimum: 1, maximum: MAX_STEP_WAIT_MS, description: "wait: how long; wait_for: timeout." },
      width: { type: "integer", minimum: 240, maximum: 2560 }, height: { type: "integer", minimum: 240, maximum: 1600 },
      key: { type: "string", enum: [...PRESS_KEYS] },
    }, required: ["action"] } },
  };
}

const reviewsSchema: Schema = { type: "array", maxItems: 12, description: "Each teammate review the user asked for. The task finishes only after that review of the current files.", items: { type: "object", properties: {
  reviewer: text("Teammate id.", 100),
  paths: { type: "array", maxItems: 32, description: "Workspace files the reviewer reads; they may be created later.", items: { type: "string", maxLength: 512 } },
}, required: ["reviewer", "paths"] } };

export function contractToolDefinitions(allowCommands: boolean): ToolDefinition[] {
  const check: Schema = { type: "object", properties: checkProperties(allowCommands), required: ["kind", "target"] };
  return [
    { type: "function", function: { name: "set_task_contract",
      description: "Record what the user asked for and how each part will be checked, before changing anything. "
        + "requirements: the user's request in short items (behavior = a program or page that must work when run; artifact = a file or its content, including its length or wording; "
        + "source = cited web sources), each with checks that prove it. A behavior is proven only by a check that uses it: a browser check with a click, fill, select, press, focus or reload step, "
        // A role without command checks is not told about them (audit 2026-11-11, A12): the coding coordinator has none.
        + `${allowCommands ? "a command or a project test" : "or a project test"}. `
        + "Negative wishes use negative checks (file_not_contains, absent). A teammate review the user asked for goes in reviews now. "
        + (allowCommands ? "A command check may run a script you write: keep that script in the workspace, it is part of the check. " : "")
        + "After work starts the requirements are fixed; use revise_checks to add or correct checks.",
      parameters: { type: "object", properties: {
        objective: text("The goal in one sentence.", 1000),
        requirements: { type: "array", maxItems: 64, items: { type: "object", properties: {
          requirement: text("One thing the user asked for.", 300),
          kind: { type: "string", enum: [...REQUIREMENT_KINDS] },
          checks: { type: "array", maxItems: 32, items: check },
          projectChecks: { type: "array", maxItems: 16, description: "Names of discovered project tests/builds that prove it.", items: { type: "string", maxLength: 300 } },
        }, required: ["requirement", "kind"] } },
        reviews: reviewsSchema,
      }, required: ["objective", "requirements"] } } },
    { type: "function", function: { name: "revise_checks",
      description: "Change the checks of the saved task contract, using the ids from the task state. add: new checks for a requirement. "
        + "replace: a check that is itself wrong (bad selector or expectation), with the reason; the old check stays visible as replaced. "
        + "Never replace a correct check to hide a real defect: fix the work instead.",
      parameters: { type: "object", properties: {
        add: { type: "array", maxItems: 32, items: { type: "object", properties: { requirement: text("Requirement id, e.g. r2.", 300), ...check.properties },
          required: ["requirement", "kind", "target"] } },
        replace: { type: "array", maxItems: 16, items: { type: "object", properties: { check: text("Id of the check to replace, e.g. c3.", 20),
          reason: text("Why the old check was wrong.", 1500), ...check.properties }, required: ["check", "reason", "kind", "target"] } },
        projectChecks: { type: "array", maxItems: 16, items: { type: "object", properties: { requirement: text("Requirement id.", 300),
          names: { type: "array", maxItems: 16, items: { type: "string", maxLength: 300 } } }, required: ["requirement", "names"] } },
        reviews: reviewsSchema,
      } } } },
  ];
}

/** A bot whose toolset names set_task_contract also gets revise_checks: saved bots predate the second tool. */
export const impliedContractTool = (tools: readonly string[] | undefined, name: string) =>
  name === "revise_checks" && Boolean(tools?.includes("set_task_contract"));

/** Every check a contract tool call would save, for the shell/browser launch guard in tools.ts. */
export function contractInputChecks(name: string, args: Record<string, unknown>): CheckSpec[] {
  if (name === "set_task_contract") return ((args.requirements ?? []) as { checks?: CheckSpec[] }[]).flatMap(row => row.checks ?? []);
  if (name === "revise_checks") return [...((args.add ?? []) as CheckSpec[]), ...((args.replace ?? []) as CheckSpec[])];
  return [];
}

// ---------------------------------------------------------------------------------------------------------
// Execution.

function isFolder(target: string, root: string): boolean {
  try { return statSync(resolveInside(target, root)).isDirectory(); } catch { return false; }
}

export type ContractToolContext = { conversationId: string; runId?: string; bot?: BotProfile; emit?: Emit; root: string };

export async function runContractTool(name: string, args: Record<string, unknown>, context: ContractToolContext) {
  const coding = Boolean(codingTask(context.runId));
  const previous = currentContract(context);
  const projectNames = referencesProjectChecks(args) ? knownProjectChecks(context, coding, [...(previous?.checks ?? []), ...contractInputChecks(name, args)]) : undefined;
  const ctx = {
    runId: context.runId ?? "",
    policy: { allowCommands: !coding, isFolder: (target: string) => isFolder(target, context.root),
      insideWorkspace: (target: string) => { try { resolveInside(target, context.root); return true; } catch { return false; } } },
    frozen: workStarted(context),
    ...(projectNames ? { knownProjectChecks: projectNames } : {}),
    digest: (target: string) => pathDigest(target, context.root),
  };
  let update: ContractUpdate;
  try {
    update = name === "set_task_contract" ? defineContract(args as unknown as DefineInput, previous, ctx) : reviseChecks(args as ReviseInput, previous, ctx);
  } catch (error) {
    if (error instanceof ContractError) throw new Error(`${error.message} Nothing was saved.`);
    throw error;
  }
  const contract = update.contract, rejected = [...update.rejected];
  rejected.push(...dropInvalidReviews(contract, previous, context));

  // New in this call: a new check that replaces one, or an existing check that now does (lib/harness/contract.ts, reviseChecks).
  const replacedBefore = (check: TaskContract["checks"][number]) => previous?.checks.some(old => old.id === check.id && old.replaces === check.replaces);
  const revisions = contract.checks.filter(check => check.revisedAfterFreeze && check.replaces && !replacedBefore(check))
    .map(check => ({ check: check.id, replaces: check.replaces!, reason: check.reason ?? "" }));
  const recorded = update.changed ? context.runId ? recordTaskContract(context.runId, contract, revisions) : saveContract(context.conversationId, contract) : undefined;
  if (update.changed) context.emit?.({ type: "contract", contract });

  const status = contractStatus(contract, null);
  const needsChecks = status.requirements.filter(item => item.detail.startsWith("needs "));
  const overlap = update.overlaps?.length
    ? ` ${update.overlaps.map(item => `${item.added} asserts the same as ${item.existing} after other steps`).join("; ")}: both stay active, so if the older one is outdated, replace it instead.` : "";
  // Unchanged because it already said this, or because every change was refused: two different things to do next.
  const refused = "Nothing was saved: every change in this call was refused. notSaved says why for each; correct them and send them again.";
  const note = !update.changed ? (rejected.length ? refused : "Nothing changed: the contract already says this.")
    : (needsChecks.length ? `Saved. ${needsChecks.map(item => item.id).join(", ")} still need a check that can prove them; add one with revise_checks.`
      : "Saved. Run verify_task once the work is ready; it runs every active check.") + overlap;
  return {
    result: {
      saved: update.changed,
      ...(recorded && typeof recorded === "object" ? { version: recorded.version } : {}),
      contract: contractForModel(contract),
      ...(rejected.length ? { notSaved: rejected } : {}),
      note,
    },
    detail: `${contract.requirements.length} requirements, ${activeChecks(contract).length} checks`
      + (revisions.length ? `; ${revisions.length} replaced` : "") + (rejected.length ? `; ${rejected.length} not saved` : ""),
  };
}

/** The contract this run works under: the task's latest version, else this run's own projection. */
function currentContract(context: ContractToolContext): TaskContract | null {
  const saved = savedTaskContract(context.runId);
  if (saved) return saved;
  const projection = getAgentState(context.conversationId).contract;
  return projection && (!context.runId || projection.runId === context.runId) ? projection : null;
}

/** Work has started once a tool that changes the workspace or the world ran in this task. */
function workStarted(context: ContractToolContext): boolean {
  const task = taskContext(context.runId);
  if (task) return task.actionsStarted;
  return listMessages(context.conversationId).some(row => row.run_id === context.runId && row.role === "tool" && toolExecutionPolicy(row.name).invalidatesVerification);
}

function referencesProjectChecks(args: Record<string, unknown>): boolean {
  const rows = (args.requirements ?? []) as { projectChecks?: string[] }[];
  return rows.some(row => row.projectChecks?.length) || ((args.projectChecks ?? []) as unknown[]).length > 0;
}

/** Project checks the harness discovered for this workspace, around the files the saved and the new checks name
 * (a coding coordinator uses those pinned at the worker's handback). */
function knownProjectChecks(context: ContractToolContext, coding: boolean, checks: CheckSpec[]): string[] {
  const plan = coding && context.runId && codingChildren(context.runId).length
    ? coordinatorProjectChecks(context.runId)
    : planProjectChecks(checks.filter(check => ["file_exists", "file_contains", "file_not_contains", "browser"].includes(check.kind))
      .map(check => check.target), context.root);
  return plan.checks.filter(item => item.kind === "project").map(item => item.check.description);
}

/** A reviewer must be a teammate of the task owner, and its files must stay inside the workspace. */
function dropInvalidReviews(contract: TaskContract, previous: TaskContract | null, context: ContractToolContext) {
  const rejected: Rejection[] = [];
  const added = contract.reviews.filter(review => !previous?.reviews.some(old => old.reviewer === review.reviewer && review.paths.every(path => old.paths.includes(path))));
  if (!added.length) return rejected;
  const run = context.runId ? getRun(context.runId) : null;
  const sender: BotProfile = context.bot ?? (run?.bot_snapshot ? JSON.parse(run.bot_snapshot) : getBot());
  for (const review of added) {
    const problems: string[] = [];
    if (sender.tools && !sender.tools.includes("delegate_tasks")) problems.push(`${sender.name} cannot ask teammates for reviews (no delegate_tasks)`);
    // An id no bot has is one refused review, like any other problem with it: looking it up used to throw "This bot no
    // longer exists" and the whole contract went with it (audit 2026-11-11, A12).
    const reviewer = bots().find(bot => bot.id === review.reviewer);
    if (!reviewer || reviewer.id === sender.id || !sender.teammates.includes(reviewer.id)) problems.push(`${review.reviewer} is not one of ${sender.name}'s teammates (${sender.teammates.join(", ") || "none"})`);
    if (reviewer) try { assertGoogleConversationAccess(context.conversationId, reviewer.id); } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
    for (const path of review.paths) {
      try { resolveInside(path, context.root); } catch { problems.push(`${path} is outside the workspace`); }
    }
    if (!problems.length) continue;
    rejected.push({ at: `reviews (${review.reviewer})`, problems });
    const kept = previous?.reviews.find(old => old.reviewer === review.reviewer);
    contract.reviews = contract.reviews.filter(item => item !== review);
    if (kept) contract.reviews.push(structuredClone(kept));
  }
  return rejected;
}
