/**
 * The two contract tools the model uses, connected to this app's storage:
 *  - set_task_contract: what the user asked for (requirements) and the checks that prove each one;
 *  - revise_checks: add checks, replace a wrong check with a reason, correct a requirement's kind, link project checks,
 *    add reviewers.
 *
 * The rules live in lib/harness/contract.ts and lib/harness/checks.ts. This file only gathers what those pure
 * modules need (the saved contract, whether work has started, the role, the workspace) and saves the result.
 */
import { BROWSER_ASSERTIONS, BROWSER_LIMITS, BROWSER_STEP_ACTIONS, MAX_STEP_WAIT_MS, PRESS_KEYS } from "../../electron/browser-acceptance-contract.js";
import { getAgentState, getRun, listMessages, saveContract } from "../storage/db";
import { bots, getBot } from "../team/bots";
import { behaviorProofInWords, CHECK_KINDS, CHECK_LIMITS, REQUIREMENT_KINDS, type CheckSpec } from "../harness/checks";
import { activeChecks, CONTRACT_LIMITS, ContractError, contractForModel, contractStatus, correctedKinds, defineContract, KIND_CORRECTION,
  reviseChecks, type ContractUpdate, type DefineInput, type Rejection, type ReviseInput, type TaskContract } from "../harness/contract";
import { spansHint, unquotedSpans } from "../harness/requestedSpans";
import { requestedOutputs } from "../harness/requestedOutputs";
import { pathDigest } from "./pathDigest";
import { codingChildren, codingTask, contractTakesCommands } from "../team/codingOrchestrationState";
import { coordinatorProjectChecks } from "./codingVerification";
import { planProjectChecks, projectCheckHelp } from "./projectChecks";
import { recordTaskContract, savedTaskContract, taskContext, taskMessages } from "../team/taskCoordinator";
import { toolExecutionPolicy } from "../tools/toolRegistry";
import { assertGoogleConversationAccess } from "../integrations/googleWorkspacePolicy";
import { resolveInside } from "../tools/workspace";
import { statSync } from "node:fs";
import type { BotProfile } from "../team/botTypes";
import type { Schema, ToolDefinition } from "../tools/toolTypes";
import type { Emit } from "../types";

export const CONTRACT_TOOLS = ["set_task_contract", "revise_checks"] as const;

// ---------------------------------------------------------------------------------------------------------
// Tool definitions. Property order matters for grammar-constrained local models: a value comes after the field
// that gives it meaning (assertion, then selector, then expected). Every bound is the one the harness enforces
// (CONTRACT_LIMITS, CHECK_LIMITS, BROWSER_LIMITS).

const text = (description: string, maxLength: number): Schema => ({ type: "string", description, maxLength });

function checkProperties(allowCommands: boolean): Record<string, Schema> {
  return {
    kind: { type: "string", enum: CHECK_KINDS.filter(kind => allowCommands || kind !== "command") },
    target: text("File or folder path, URL, shell command, or the workspace .html page for browser checks.", CHECK_LIMITS.target),
    description: text("Optional short label.", CHECK_LIMITS.description),
    assertion: { type: "string", enum: [...BROWSER_ASSERTIONS], description: "Browser checks only." },
    selector: text("Plain CSS selector (no text= or :has-text). Omit to check the whole page: text, overflow, console errors, requests.",
      BROWSER_LIMITS.selector),
    expected: text("Text to find or forbid; stdout substring for command; exact number for count and source_read.", CHECK_LIMITS.expected),
    ...(allowCommands ? { exitCode: { type: "integer", minimum: 0, maximum: CHECK_LIMITS.exitCode, description: "command: exit code that passes; default 0." } } : {}),
    minCount: { type: "integer", minimum: 1, maximum: BROWSER_LIMITS.minCount },
    animated: { type: "boolean", description: "webgl_rendered only: pixels keep changing." },
    steps: { type: "array", maxItems: BROWSER_LIMITS.steps, description: "Browser setup on a fresh page, before the assertion.", items: { type: "object", properties: {
      action: { type: "string", enum: [...BROWSER_STEP_ACTIONS] },
      selector: { type: "string", maxLength: BROWSER_LIMITS.selector },
      value: { type: "string", maxLength: BROWSER_LIMITS.value,
        description: "fill: text for a text or number field, value for a slider, date or colour; select: option value or label." },
      ms: { type: "integer", minimum: 1, maximum: MAX_STEP_WAIT_MS, description: "wait: how long; wait_for: timeout." },
      width: { type: "integer", minimum: BROWSER_LIMITS.width.min, maximum: BROWSER_LIMITS.width.max },
      height: { type: "integer", minimum: BROWSER_LIMITS.height.min, maximum: BROWSER_LIMITS.height.max },
      key: { type: "string", enum: [...PRESS_KEYS] },
    }, required: ["action"] } },
  };
}

const reviewsSchema: Schema = { type: "array", maxItems: CONTRACT_LIMITS.reviews, description: "Each teammate review the user asked for. The task finishes only after that review of the current files.", items: { type: "object", properties: {
  reviewer: text("Teammate id.", CONTRACT_LIMITS.reviewer),
  paths: { type: "array", maxItems: CONTRACT_LIMITS.reviewPaths, description: "Workspace files the reviewer reads; they may be created later.",
    items: { type: "string", maxLength: CONTRACT_LIMITS.path } },
}, required: ["reviewer", "paths"] } };

// A required first field keeps constrained generation from skipping the choice between adding and replacing.
// Execution accepts the old field names as well. The ledger checks links and reasons per item
// so an invalid reference does not discard valid siblings from the same call.
function revisionItem(check: Schema & { required: string[] }, execution: boolean): Schema {
  const links: Record<string, Schema> = execution ? {
    requirement: text("Requirement id or text.", CONTRACT_LIMITS.requirement),
    check: text("Check id.", CONTRACT_LIMITS.checkId),
  } : {};
  return { type: "object", properties: {
    ref: text("Copy one saved id. Use r2 to add to requirement r2 or c3 to replace check c3.", CONTRACT_LIMITS.checkId),
    reason: text("Explain the missing evidence or why the old check is wrong in a short sentence.", CONTRACT_LIMITS.reason),
    ...links, ...check.properties,
  }, required: execution ? check.required : ["ref", "reason", ...check.required] };
}

export function contractToolDefinitions(allowCommands: boolean, audience: "model" | "execution" = "model"): ToolDefinition[] {
  const check = { type: "object", properties: checkProperties(allowCommands), required: ["kind", "target"] };
  return [
    { type: "function", function: { name: "set_task_contract",
      description: "Record what the user asked for and how each part will be checked, before changing anything. "
        + "requirements: the user's request in short items (behavior = a program or page that must work when run; artifact = a file or its content, including its length or wording; "
        + "source = cited web sources or files to read in full), each with checks that prove it. "
        // A role without command checks is not told about them (audit 2026-11-11, A12): the coding coordinator has none.
        + `A behavior is proven only by a check that uses it: ${behaviorProofInWords({ allowCommands })}. `
        + "Negative wishes use negative checks (file_not_contains, absent). A teammate review the user asked for goes in reviews now. "
        + (allowCommands ? "A command check may run a script you write: keep that script in the workspace, it is part of the check. " : "")
        + "Use only fields for the chosen kind. File text checks need kind, target and expected. "
        + "After work starts the requirements are fixed; use revise_checks to add or correct checks.",
      parameters: { type: "object", properties: {
        objective: text("The goal in one sentence.", CONTRACT_LIMITS.objective),
        requirements: { type: "array", maxItems: CONTRACT_LIMITS.requirements, items: { type: "object", properties: {
          requirement: text("One thing the user asked for.", CONTRACT_LIMITS.requirement),
          kind: { type: "string", enum: [...REQUIREMENT_KINDS] },
          checks: { type: "array", maxItems: CONTRACT_LIMITS.checksPerRequirement, items: check },
          projectChecks: { type: "array", maxItems: CONTRACT_LIMITS.projectCheckNames, description: "Names of discovered project tests/builds that prove it.",
            items: { type: "string", maxLength: CONTRACT_LIMITS.projectCheckName } },
        }, required: ["requirement", "kind"] } },
        reviews: reviewsSchema,
      }, required: ["objective", "requirements"] } } },
    { type: "function", function: { name: "revise_checks",
      description: "Change the saved checks. Start each checks item with ref and reason, then kind, target and only fields for that kind. "
        + "An r id adds a check. A c id replaces a wrong check on its original requirement and keeps its history. "
        + "Never replace a correct check to hide a real defect: fix the work instead. "
        + "Reading a file proves source coverage only. "
        // The one correction of a kind (KIND_CORRECTION in lib/harness/contract.ts). Short, because an 8K window pays for every word.
        + `kinds: corrects a ${KIND_CORRECTION.from} that is about what a file says, which no use could show (a value computed, not written as a `
        + `constant), to ${KIND_CORRECTION.to}, with the reason and a file_contains or file_not_contains check. `
        + `A ${KIND_CORRECTION.from} that can be used stays one.`,
      parameters: { type: "object", properties: {
        checks: { type: "array", maxItems: CONTRACT_LIMITS.reviseItems, items: revisionItem(check, audience === "execution") },
        kinds: { type: "array", maxItems: CONTRACT_LIMITS.kindCorrections, items: { type: "object", properties: {
          requirement: text("Requirement id.", CONTRACT_LIMITS.requirement),
          kind: { type: "string", enum: [KIND_CORRECTION.to] },
          reason: text("Why no use could show it.", CONTRACT_LIMITS.reason) },
        required: ["requirement", "kind", "reason"] } },
        projectChecks: { type: "array", maxItems: CONTRACT_LIMITS.projectCheckLinks, items: { type: "object", properties: {
          requirement: text("Requirement id.", CONTRACT_LIMITS.requirement),
          names: { type: "array", maxItems: CONTRACT_LIMITS.projectCheckNames, items: { type: "string", maxLength: CONTRACT_LIMITS.projectCheckName } } },
        required: ["requirement", "names"] } },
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
  if (name === "revise_checks") return (args.checks ?? []) as CheckSpec[];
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
  const discovered = referencesProjectChecks(args) ? discoveredProjectChecks(context, coding, [...(previous?.checks ?? []), ...contractInputChecks(name, args)]) : undefined;
  const ctx = {
    runId: context.runId ?? "",
    policy: { allowCommands: contractTakesCommands(context.runId), isFolder: (target: string) => isFolder(target, context.root),
      insideWorkspace: (target: string) => { try { resolveInside(target, context.root); return true; } catch { return false; } } },
    frozen: workStarted(context),
    actions: previous ? undefined : actionsSoFar(context),
    ...(discovered ? { knownProjectChecks: discovered.names, projectCheckHelp: projectCheckHelp(discovered.plan, coding) } : {}),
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
  // Kinds corrected in this call: a requirement keeps its id, so the one before it is the same row of the saved contract.
  const kinds = correctedKinds(contract.requirements.filter(requirement => !previous?.requirements.find(old => old.id === requirement.id)?.corrected));
  const recorded = update.changed
    ? context.runId ? recordTaskContract(context.runId, contract, { revisions, kinds }, context.bot?.id) : saveContract(context.conversationId, contract)
    : undefined;
  if (update.changed) context.emit?.({ type: "contract", contract });

  const status = contractStatus(contract, null, ctx.policy);
  const needsChecks = status.requirements.filter(item => item.needsCheck);
  const overlap = update.overlaps?.length
    ? ` ${update.overlaps.map(item => `${item.added} asserts the same as ${item.existing} after other steps`).join("; ")}: both stay active, so if the older one is outdated, replace it instead.` : "";
  // The note says what to do next. Refused changes come first, in one sentence whether none of the call was saved or a
  // part of it: a call saved in part used to answer "Saved. Run verify_task", and the model went on without the check
  // it had been refused (live run of 2026-11-19). Unchanged because the contract already said this is a third case.
  const correct = "notSaved says why for each; correct them and send them again.";
  const needs = needsChecks.length ? ` ${needsChecks.map(item => item.id).join(", ")} still need a check that can prove them; add one with revise_checks.` : "";
  const note = !update.changed
    ? (rejected.length ? `Nothing was saved: every change in this call was refused. ${correct}` : "Nothing changed: the contract already says this.")
    : (rejected.length ? `Saved in part: ${rejected.length} of this call's changes ${rejected.length === 1 ? "was" : "were"} refused. ${correct}${needs}`
      : `Saved.${needs || " Run verify_task once the work is ready; it runs every active check."}`) + overlap
    + (name === "set_task_contract" && update.changed ? spansHint(lostSpans(contract, previous, context), ctx.frozen) : "");
  return {
    result: {
      saved: update.changed,
      ...(recorded && typeof recorded === "object" ? { version: recorded.version } : {}),
      contract: contractForModel(contract),
      ...(rejected.length ? { notSaved: rejected, ...checkRepair(rejected, needsChecks.find(item => item.kind === "artifact")?.id) } : {}),
      note,
    },
    detail: `${contract.requirements.length} requirements, ${activeChecks(contract).length} checks`
      + (revisions.length ? `; ${revisions.length} replaced` : "") + (kinds.length ? `; ${kinds.length} kind${kinds.length === 1 ? "" : "s"} corrected` : "")
      + (rejected.length ? `; ${rejected.length} not saved` : ""),
  };
}

/** The contract this run works under: the task's latest version, else this run's own projection. */
function currentContract(context: ContractToolContext): TaskContract | null {
  const saved = savedTaskContract(context.runId);
  if (saved) return saved;
  const projection = getAgentState(context.conversationId).contract;
  return projection && (!context.runId || projection.runId === context.runId) ? projection : null;
}

/**
 * What the user wrote in backticks that this contract does not say word for word (lib/harness/requestedSpans.ts). Named
 * once: a span the saved contract already lacked was named when that one was set, and the agent decided about it.
 */
function lostSpans(contract: TaskContract, previous: TaskContract | null, context: ContractToolContext): string[] {
  const requests = userRequests(context), outputs = requestedOutputs(requests);
  const known = previous ? unquotedSpans(requests, previous, context.root, outputs) : [];
  // Warn while the requirements can still be corrected, even for an unquoted filename.
  return unquotedSpans(requests, contract, context.root, outputs).filter(span => !known.includes(span));
}

/** Small models sometimes repeat an entire rejected batch. Show one minimal
 * revision without inferring an association or relaxing validation. */
function checkRepair(rejected: Rejection[], uncoveredArtifact?: string) {
  const shape = rejected.some(item => item.problems.some(problem => problem.includes("browser checks only")
    || problem.includes("exitCode belongs to command checks only") || problem.includes("name the requirement this check proves")));
  if (!shape) return {};
  return {
    repair: "Send one corrected check at a time. Copy the saved id into ref. Use an r id to add coverage or a c id "
      + "to replace an incorrect check with a reason. Include only fields for its kind. Never repeat an unchanged refused batch.",
    exampleShape: { checks: [{ ref: uncoveredArtifact ?? "<saved id>", reason: "<why this check is needed>",
      kind: "file_contains", target: "<output path>", expected: "<expected text>" }] },
  };
}

/** The chat's rows of this task: all of its attempts, or this run alone where it belongs to no task. */
function taskRows(context: ContractToolContext) {
  return taskMessages(context.conversationId, context.runId);
}
const userRequests = (context: ContractToolContext): string[] => taskRows(context).filter(row => row.role === "user").map(row => row.content);
/** The task's calls so far that could change the workspace or the world, commands included: nothing says that one only read. */
const actionsSoFar = (context: ContractToolContext): number =>
  taskRows(context).filter(row => row.role === "tool" && toolExecutionPolicy(row.name).invalidatesVerification).length;

/**
 * The action with whose result a task without a contract is asked for one. The first two may be the look around a good
 * contract starts with; from LATE_CONTRACT_FROM (lib/harness/contract.ts) on the user is told that it came late.
 */
export const ASK_FOR_CONTRACT_AT = 3;
/**
 * What that result says. The prompt asks for the contract before the first write, and two of 27 runs of Terminal-Bench
 * (2026-12-23, finding 4) still wrote it after the work, from what they had done: one had extracted an archive to another
 * folder than the one asked for, and its checks named that folder. So it asks for the user's words, and in time. A real
 * model that was asked "before the next action" expected a value from a file it had not read, and later changed the right
 * file to fit that check (gpt-oss 20B, 2026-12-25): what is not known yet is read first.
 */
export const CONTRACT_REQUEST = "The user's requirements are not recorded yet, and work has started. If this task makes or changes files, or its"
  + " result can be checked, call set_task_contract before the next change: take every requirement from the user's message with its exact"
  + " names, paths, formats and numbers, not from what has been done so far. Expect only values the message states or you have read; read"
  + " what is missing first. A question or read-only research needs none.";
/** Whether the call that has just run is the one to say it with: its own row is not stored yet. */
export const contractRequestDue = (name: string, context: ContractToolContext): boolean =>
  toolExecutionPolicy(name).invalidatesVerification && !currentContract(context) && actionsSoFar(context) + 1 >= ASK_FOR_CONTRACT_AT;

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
 * (a coding coordinator uses those pinned at the worker's handback), with the plan they come from: its notes say
 * why a script was left out. */
function discoveredProjectChecks(context: ContractToolContext, coding: boolean, checks: CheckSpec[]) {
  const plan = coding && context.runId && codingChildren(context.runId).length
    ? coordinatorProjectChecks(context.runId)
    : planProjectChecks(checks.filter(check => ["file_exists", "file_contains", "file_not_contains", "browser"].includes(check.kind))
      .map(check => check.target), context.root);
  return { plan, names: plan.checks.filter(item => item.kind === "project").map(item => item.check.description) };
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
