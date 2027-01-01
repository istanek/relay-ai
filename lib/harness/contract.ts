/**
 * Task contract: what the user asked for, and the checks that prove it.
 *
 * Pure module (no database, no Electron, no run loop). Storage, file hashing and check execution are injected
 * by the caller, so another harness can use the same contract model.
 *
 * The model of integrity is simple:
 *  1. Requirements are the user's request in the agent's words. Once work has started ("frozen"), their text
 *     never changes. Only a new user message can change what is being asked. A requirement's kind says how it is
 *     proven, and one correction of it exists (KIND_CORRECTION): recorded as a behavior, but about what a file says,
 *     it becomes an artifact, with a stated reason and a check that reads the file. The kind it had stays next to it,
 *     like a replaced check.
 *  2. Checks are the agent's tests of those requirements. They are a ledger: checks can be added at any time,
 *     and a wrong check can be replaced with a stated reason. Nothing is ever deleted; a replaced check stays
 *     as "superseded" next to its replacement, so every change of a test is visible.
 *  3. Whether a check passes is never the model's claim: it is computed by running the check.
 *  4. A requirement counts as covered only when it has at least one active check able to prove it, and every
 *     active check for it passed.
 */
import { createHash } from "node:crypto";
import { gameOnlyRequirement, sceneRequirements, sceneAdvice } from "./sceneRequirements";
import { behaviorProofInWords, checkProblems, checkProves, normalizeCheck, REQUIREMENT_KINDS, SPEC_FIELDS, type CheckPolicy, type CheckSpec,
  type RequirementKind } from "./checks";

export type { CheckSpec, RequirementKind } from "./checks";

export type Requirement = {
  /** "r1", "r2", ... assigned by the harness in the order given. */
  id: string;
  text: string;
  kind: RequirementKind;
  /** Verbatim delivery instruction from the user. This records intent and never grants permission. */
  delivery?: string;
  /** Names of project checks (discovered build/test commands) that prove this requirement. */
  projectChecks?: string[];
  /** On a requirement whose kind was corrected: the kind it was recorded with, and why that was wrong. */
  corrected?: KindCorrection;
};

/** The kind a requirement was recorded with before its correction, and the reason given for the correction. */
export type KindCorrection = { from: RequirementKind; reason: string };

/**
 * The one correction of a requirement's kind. "The total is computed, not written as a constant" recorded as a
 * behavior can never be proven: the total is 100 in every state, so no step makes a check of it false first, and a
 * check of the source proves only an artifact. In three live runs the model got around it: it changed the page's
 * visible text (2026-11-20), covered the requirement with a check that read another element (2026-11-24), and had a
 * worker add an attribute nobody asked for, after two extra batches (2026-11-25). The other direction and the other
 * kinds would change what is asked, not how it is proven.
 *
 * What proves it afterwards is a check of what the file says (`readsContent`), and nothing weaker: "the app is difficult
 * to run" with a check that app.js exists is a behavior nobody tried, not a requirement about a file.
 */
export const KIND_CORRECTION = { from: "behavior", to: "artifact" } as const satisfies { from: RequirementKind; to: RequirementKind };
const readsContent = (check: CheckSpec) => check.kind === "file_contains" || check.kind === "file_not_contains";
const CONTENT_CHECK = "a check of what the file says (file_contains or file_not_contains)";

export type ContractCheck = CheckSpec & {
  /** Always set: the model's label, or one derived from the check. */
  description: string;
  /** "c1", "c2", ... assigned by the harness, never reused. */
  id: string;
  /** The requirement this check proves. */
  requirement: string;
  state: "active" | "superseded";
  /** On a replacement: the check it replaced, and why. */
  replaces?: string;
  reason?: string;
  /** On a superseded check: its replacement. */
  supersededBy?: string;
  /** Set when the check was replaced after work started; such revisions are always shown in the result. */
  revisedAfterFreeze?: true;
  /** file_unchanged: the content digest captured when the check was added. */
  baseline?: string;
};

export type ReviewObligation = {
  /** Teammate (bot id) asked to review. */
  reviewer: string;
  /** Workspace files the reviewer must read. They must exist when the review runs; a reviewer cannot create them. */
  paths: string[];
};

export type TaskContract = {
  version: 2;
  objective: string;
  requirements: Requirement[];
  checks: ContractCheck[];
  reviews: ReviewObligation[];
  proposedBy: "agent";
  runId: string;
  /** How many of the task's actions had run when the contract was first set. Absent: none, or an earlier build saved it. */
  afterActions?: number;
};

/**
 * From this many actions before it, a contract is said to have come late. A look around first (list the archive, read a
 * version) is how a good contract starts, so the first few are not worth a word. A choice, not a measurement: in the
 * recorded runs of 2026-12-23 the contracts that described the work came at messages 64 of 72 and 66 of 77.
 */
export const LATE_CONTRACT_FROM = 5;
/** What the user reads of a contract that came late, or "" for one that did not. */
export const lateContractNote = (afterActions?: number): string => (afterActions ?? 0) < LATE_CONTRACT_FROM ? ""
  : `The requirements were written down only after ${afterActions} actions, so they may describe what was done instead of what was asked. `
    + "Compare them with the request.";

/** set_task_contract input, as the model writes it. */
export type DefineInput = {
  objective: string;
  requirements: { requirement: string; kind: RequirementKind; delivery?: string; checks?: CheckSpec[]; projectChecks?: string[] }[];
  reviews?: ReviewObligation[];
};

/**
 * The model names one ledger entry in ref. A requirement id adds a check and a check id replaces it.
 * Calls from earlier runs can still use the separate requirement and check fields.
 */
export type RevisedCheck = CheckSpec & { ref?: string; requirement?: string; check?: string; reason?: string };
export type RevisedKind = { requirement?: string; kind?: RequirementKind; reason?: string };
export type ReviseInput = {
  checks?: RevisedCheck[];
  kinds?: RevisedKind[];
  projectChecks?: { requirement: string; names: string[] }[];
  reviews?: ReviewObligation[];
};

export type ContractContext = {
  runId: string;
  userRequests?: readonly string[];
  policy: CheckPolicy;
  /** Work has started: requirements are fixed and check replacements are recorded as revisions. */
  frozen: boolean;
  /** The task's actions that have run so far, kept with a contract that is first set after them. */
  actions?: number;
  /** Project checks that exist in this workspace; unknown names are rejected. Omit to accept any name. */
  knownProjectChecks?: readonly string[];
  /** What a refusal of an unknown project check adds: why discovery has none, and what one is (lib/review/projectChecks.ts). */
  projectCheckHelp?: string;
  /** Content digest of a workspace path (file or folder), for file_unchanged baselines. */
  digest?: (target: string) => string;
};

/** A part of the input that was not saved, with what to change. The rest of the contract is saved. */
export type Rejection = { at: string; problems: string[] };
/** An added check that asserts the same thing as an active one, only after other setup steps: often a newer version of it. */
export type Overlap = { added: string; existing: string };
export type ContractUpdate = { contract: TaskContract; rejected: Rejection[]; changed: boolean; overlaps?: Overlap[] };

/** An input error that prevents saving anything. Its message tells the model what to do instead. */
export class ContractError extends Error {}

/**
 * The bounds of a contract. contract.ts enforces those its rules read; the argument validator enforces all of them
 * against the contract tools' schemas, which take them from here (lib/review/taskContractTools.ts). requirement bounds a
 * requirement's text and a reference to one; projectCheckNames, the project checks one requirement names.
 */
export const CONTRACT_LIMITS = { objective: 1000, requirements: 64, requirement: 300, checksPerRequirement: 32, projectCheckNames: 16,
  projectCheckName: 300, reviseItems: 32, kindCorrections: 16, projectCheckLinks: 16, checkId: 20, reason: 1500, reviews: 12,
  reviewer: 100, reviewPaths: 32, path: 512 } as const;
/** Checks in force. Replacing a check keeps this number, so a full contract can still be corrected. */
const MAX_CHECKS = 200;
/** The whole ledger, replaced checks included: a storage bound, far above what a task reaches. */
const MAX_LEDGER = 2000;
const overLimit = (contract: TaskContract) => activeChecks(contract).length > MAX_CHECKS || contract.checks.length > MAX_LEDGER;

/**
 * set_task_contract. Before work starts it defines (or fully redefines) the contract. After work started, the
 * requirements are fixed: calling it again with the same requirements only adds new checks, and calling it with
 * different requirements is refused with a pointer to revise_checks.
 */
export function defineContract(input: DefineInput, previous: TaskContract | null, ctx: ContractContext): ContractUpdate {
  const objective = text(input?.objective, "objective", CONTRACT_LIMITS.objective);
  const rows = Array.isArray(input?.requirements) ? input.requirements : [];
  if (!rows.length) throw new ContractError("Give at least one requirement: what the user asked for, each with the checks that prove it.");
  if (rows.length > CONTRACT_LIMITS.requirements) throw new ContractError(`At most ${CONTRACT_LIMITS.requirements} requirements.`);
  const texts = rows.map((row, index) => text(row?.requirement, `requirements[${index}].requirement`, CONTRACT_LIMITS.requirement));
  const duplicate = texts.find((value, index) => texts.indexOf(value) !== index);
  if (duplicate) throw new ContractError(`Requirement ${JSON.stringify(duplicate)} appears twice; give it once with all its checks.`);
  rows.forEach((row, index) => {
    if (!REQUIREMENT_KINDS.includes(row.kind)) throw new ContractError(`requirements[${index}].kind must be artifact, behavior or source.`);
  });

  if (previous && ctx.frozen) return redefineFrozen(input, texts, previous, ctx);
  const rejected: Rejection[] = [];
  // During planning, report a refused downgrade alongside any invalid checks in the new draft. A kind is corrected with
  // revise_checks, where it takes a reason; a correction made there stays on record when the contract is sent again.
  const before = new Map(previous?.requirements.map(item => [item.text, item]));
  const requirements: Requirement[] = rows.map(({ kind }, index) => {
    const old = before.get(texts[index]);
    if (old?.kind === "behavior" && kind !== "behavior") {
      rejected.push({ at: `requirements[${index}].kind`, problems: ["This requirement still needs a behavior check."] });
      kind = "behavior";
    }
    return { id: `r${index + 1}`, text: texts[index], kind, ...(old?.corrected && old.kind === kind ? { corrected: old.corrected } : {}) };
  });
  const contract: TaskContract = { version: 2, objective, requirements, checks: [], reviews: [], proposedBy: "agent", runId: ctx.runId,
    ...(!previous && ctx.actions ? { afterActions: ctx.actions } : {}) };
  rows.forEach((row, index) => {
    const requirement = requirements[index];
    if (row.delivery !== undefined) {
      const quote = text(row.delivery, `requirements[${index}].delivery`, CONTRACT_LIMITS.requirement);
      if (ctx.userRequests?.some(request => request.includes(quote))) requirement.delivery = quote;
      else rejected.push({ at: `requirements[${index}].delivery`, problems: ["Quote the user's delivery instruction exactly or omit it."] });
    }
    for (const [checkIndex, spec] of (row.checks ?? []).entries()) {
      const at = `requirements[${index}].checks[${checkIndex}]`;
      const problems = checkProblems(spec, ctx.policy);
      if (problems.length) rejected.push({ at, problems });
      else contract.checks.push(newCheck(contract, spec, requirement.id, ctx));
    }
    const names = projectNames(row.projectChecks, `requirements[${index}].projectChecks`, ctx, rejected);
    if (names.length) requirement.projectChecks = names;
  });
  contract.reviews = mergeReviews([], input.reviews ?? [], rejected);
  if (overLimit(contract)) throw new ContractError(`At most ${MAX_CHECKS} checks.`);
  return { contract, rejected, changed: !previous || contractDigest(previous) !== contractDigest(contract) };
}

/** Same requirements after work started: keep everything, add the checks that are new. Different ones: refuse. */
function redefineFrozen(input: DefineInput, texts: string[], previous: TaskContract, ctx: ContractContext): ContractUpdate {
  // A requirement whose kind was corrected is the same requirement under either kind: the correction stands.
  const sameKind = (requirement: Requirement, kind: RequirementKind) => requirement.kind === kind || requirement.corrected?.from === kind;
  const sameRequirements = texts.length === previous.requirements.length
    && previous.requirements.every((requirement, index) => requirement.text === texts[index] && sameKind(requirement, input.requirements[index].kind)
      && (input.requirements[index].delivery === undefined || input.requirements[index].delivery?.trim() === requirement.delivery));
  if (!sameRequirements || input.objective.trim() !== previous.objective) {
    throw new ContractError("Work has started, so the requirements are fixed (only a new user message can change them). "
      + "To add or fix checks, call revise_checks with the requirement or check ids shown in the task state.");
  }
  const checks = input.requirements.flatMap((row, index) => (row.checks ?? []).map(spec => ({ ...spec, requirement: previous.requirements[index].id })));
  const projectChecks = input.requirements.map((row, index) => ({ requirement: previous.requirements[index].id, names: row.projectChecks ?? [] }));
  return reviseChecks({ checks, projectChecks, reviews: input.reviews }, previous, ctx);
}

/** revise_checks: add checks, replace wrong ones with a reason, correct a requirement's kind, link project checks, add reviews. */
export function reviseChecks(input: ReviseInput, previous: TaskContract | null, ctx: ContractContext): ContractUpdate {
  if (!previous) throw new ContractError("There is no task contract yet. Define it first with set_task_contract.");
  const contract = structuredClone(previous);
  const rejected: Rejection[] = [];
  const overlaps: Overlap[] = [];

  // In the order given: a check added earlier in the call can be the replacement of one named later.
  for (const [index, item] of (input?.checks ?? []).entries()) {
    const at = `checks[${index}]`;
    const problems = reviseCheck(contract, item ?? {} as RevisedCheck, ctx, overlaps);
    if (problems.length) rejected.push({ at, problems });
  }

  // After the checks: the one that reads the file can come in the same call.
  for (const [index, item] of (input?.kinds ?? []).entries()) {
    const problems = correctKind(contract, item ?? {});
    if (problems.length) rejected.push({ at: `kinds[${index}]`, problems });
  }

  for (const [index, item] of (input?.projectChecks ?? []).entries()) {
    const requirement = findRequirement(contract, item?.requirement);
    if (!requirement) { rejected.push({ at: `projectChecks[${index}]`, problems: [unknownRequirement(contract, item?.requirement)] }); continue; }
    const names = projectNames(item.names, `projectChecks[${index}].names`, ctx, rejected);
    if (names.length) requirement.projectChecks = [...new Set([...(requirement.projectChecks ?? []), ...names])];
  }

  contract.reviews = mergeReviews(contract.reviews, input?.reviews ?? [], rejected);
  if (overLimit(contract)) throw new ContractError(`At most ${MAX_CHECKS} active checks. Replace a check instead of adding one.`);
  return { contract, rejected, changed: contractDigest(previous) !== contractDigest(contract), ...(overlaps.length ? { overlaps } : {}) };
}

/** A requirement's kind corrected (KIND_CORRECTION), with the reason; the problems that kept the kind it has, if any. */
function correctKind(contract: TaskContract, item: RevisedKind): string[] {
  const { from, to } = KIND_CORRECTION;
  const requirement = findRequirement(contract, item.requirement);
  if (!requirement) return [unknownRequirement(contract, item.requirement)];
  if (item.kind !== to) return [`a requirement's kind is corrected only from ${from} to ${to}; ${requirement.id} stays ${requirement.kind}`];
  // Correcting what is already corrected is a no-op, not a new version: retries must not look like progress.
  if (requirement.kind === to) return [];
  if (requirement.kind !== from) return [`only a requirement recorded as ${from} is corrected to ${to}; ${requirement.id} is ${requirement.kind}`];
  const reason = typeof item.reason === "string" ? item.reason.trim() : "";
  if (reason.length < 10) return [`say in reason why nothing done with the page or program could show ${requirement.id} (at least a short sentence)`];
  if (!checksOf(contract, requirement.id).some(readsContent)) {
    return [`${requirement.id} is corrected to ${to} only with ${CONTENT_CHECK}; add it in checks, or keep the ${from} and use the page or program`];
  }
  requirement.corrected = { from, reason: reason.slice(0, CONTRACT_LIMITS.reason) };
  requirement.kind = to;
  return [];
}

/** Resolve an explicit ledger id only. Checks may share a path and kind, even under the same requirement. */
function reviseCheck(contract: TaskContract, item: RevisedCheck, ctx: ContractContext, overlaps: Overlap[]): string[] {
  const { ref, reason, requirement, check, ...spec } = item;
  if (ref === undefined) {
    if (check !== undefined) return replaceCheck(contract, check, requirement, reason, spec, ctx);
    return addCheck(contract, requirement, spec, ctx, overlaps);
  }
  if (requirement !== undefined || check !== undefined) return ["use ref alone, without requirement or check"];
  if (typeof reason !== "string" || !reason.trim()) return ["give a reason for this change"];
  if (contract.requirements.some(row => row.id === ref)) return addCheck(contract, ref, spec, ctx, overlaps);
  if (contract.checks.some(row => row.id === ref)) return replaceCheck(contract, ref, undefined, reason, spec, ctx);
  const ids = contract.requirements.map(row => row.id).join(", ");
  return [`unknown ref ${JSON.stringify(ref)}. Add to a requirement (${ids}) or replace an active check (${activeIds(contract)}) with a reason.`];
}

/** A new check for a requirement; the problems that kept it out, if any. */
function addCheck(contract: TaskContract, requirementRef: string | undefined, spec: CheckSpec, ctx: ContractContext, overlaps: Overlap[]): string[] {
  if (requirementRef === undefined) return ["name the requirement this check proves (requirement), or the check it replaces (check, with reason)"];
  const requirement = findRequirement(contract, requirementRef);
  if (!requirement) return [unknownRequirement(contract, requirementRef)];
  const problems = checkProblems(spec, ctx.policy);
  if (problems.length) return problems;
  const normalized = normalizeCheck(spec);
  // Adding the same check twice is a no-op, not a new version: retries must not look like progress.
  if (contract.checks.some(check => check.state === "active" && check.requirement === requirement.id && sameSpec(check, normalized))) return [];
  const existing = contract.checks.find(check => check.state === "active" && check.requirement === requirement.id && sameSubject(check, normalized));
  const added = newCheck(contract, spec, requirement.id, ctx);
  contract.checks.push(added);
  if (existing) overlaps.push({ added: added.id, existing: existing.id });
  return [];
}

/** A wrong check replaced, with the reason; the old one stays visible as superseded. The problems that kept it, if any. */
function replaceCheck(contract: TaskContract, id: string, requirementRef: string | undefined, why: string | undefined, spec: CheckSpec,
  ctx: ContractContext): string[] {
  const old = contract.checks.find(check => check.id === id);
  if (!old) return [`unknown check ${JSON.stringify(id)}; active checks: ${activeIds(contract)}`];
  if (old.state !== "active") {
    // One wrong check is often corrected into two, both sent as its replacement. The second was told only "replace
    // that one instead", which would have removed the first: the check that read the other slider was lost, and the
    // requirement stayed covered by the slider the keys moved (live run of 2026-11-19). Both ways on are named.
    const current = inForce(contract, old);
    return [`${old.id} was already replaced by ${current.id}: to correct that check, replace ${current.id}; `
      + `to add another check to ${old.requirement}, name the requirement (requirement) and leave out check and reason`];
  }
  if (requirementRef !== undefined && findRequirement(contract, requirementRef)?.id !== old.requirement) {
    return [`${old.id} proves ${old.requirement}, and its replacement stays there; to add a check to ${requirementRef}, leave out check and reason`];
  }
  const reason = typeof why === "string" ? why.trim() : "";
  if (reason.length < 10) return ["say in reason why the old check was wrong (at least a short sentence)"];
  const problems = checkProblems(spec, ctx.policy);
  if (problems.length) return problems;
  const normalized = normalizeCheck(spec);
  if (sameSpec(old, normalized)) return ["the replacement is identical to the current check"];
  // The corrected check is often there already: added first, and only then is the wrong one replaced by the same
  // text. A second copy would run every scenario twice on each verification (6 of 26 in a live run, 2026-11-11), so
  // the check that exists becomes the replacement. One that already replaces another check keeps that link.
  const twin = contract.checks.find(check => check.state === "active" && check.requirement === old.requirement && !check.replaces
    && sameSpec(check, normalized));
  const replacement = twin ?? newCheck(contract, spec, old.requirement, ctx);
  replacement.replaces = old.id;
  replacement.reason = reason.slice(0, CONTRACT_LIMITS.reason);
  if (ctx.frozen) replacement.revisedAfterFreeze = true;
  old.state = "superseded";
  old.supersededBy = replacement.id;
  if (!twin) contract.checks.push(replacement);
  return [];
}

/** The check in force for a replaced one: the active end of its replacements, since a replacement can be replaced too. */
function inForce(contract: TaskContract, check: ContractCheck): ContractCheck {
  const next = check.state === "active" ? undefined : contract.checks.find(item => item.id === check.supersededBy);
  return next ? inForce(contract, next) : check;
}

// ---------------------------------------------------------------------------------------------------------
// Status: which requirements are proven by a set of check results.

/**
 * One check's computed outcome. Keyed by check id; project checks by their name. heldBeforeSteps: a browser check that
 * passed, and was already true before every one of its steps that uses the page (lib/review/browserAcceptance.ts).
 */
export type CheckOutcome = { passed: boolean; detail: string; heldBeforeSteps?: true };
export type Outcomes = { checks: Record<string, CheckOutcome>; projectChecks?: Record<string, CheckOutcome> };

export type RequirementStatus = {
  id: string;
  text: string;
  kind: RequirementKind;
  state: "covered" | "failed" | "unverified";
  detail: string;
  /** No active check can prove the requirement: it needs a check, not another verification. Absent otherwise. */
  needsCheck?: true;
  /** The requirement's kind was corrected: the kind it was recorded with and the reason. Always shown with the result. */
  corrected?: KindCorrection;
};

/** A check that replaced another after work started, and the reason given for it. */
export type Revision = { check: string; replaces: string; reason: string };

export type ContractStatus = {
  requirements: RequirementStatus[];
  /** Game behavior explicitly deferred by the user. Never count it as tested. */
  deferredUnreal?: string[];
  /** Every requirement covered. */
  complete: boolean;
  /** Checks replaced after work started; always shown with the result. */
  revisions: Revision[];
  /** TaskContract.afterActions: the requirements were written after this many actions (lateContractNote). */
  afterActions?: number;
};

/**
 * A project test runs the project's behavior; a build or typecheck only proves that it compiles. The name is the label
 * lib/review/projectChecks.ts generates ("Existing project test: <folder>"): the word "test" in a folder name does not count.
 */
const projectCheckRunsBehavior = (name: string) => /^Existing project test: /.test(name);

/** How the sentence of a requirement that needs a check opens. A saved status without `needsCheck` says it only this way. */
const NEEDS = "needs ";

/** What the contract's owner may write. The sentence of a requirement that needs a check names only those checks. */
type StatusPolicy = Pick<CheckPolicy, "allowCommands"> & { deferUnreal?: boolean };

/** `policy` is the contract owner's; without it the sentences name every kind of check. */
export function contractStatus(contract: TaskContract, outcomes: Outcomes | null, policy: StatusPolicy = { allowCommands: true }): ContractStatus {
  const deferredUnreal: string[] = [];
  const requirements = contract.requirements.flatMap(requirement => {
    const probes = sceneRequirements(requirement.text, contract.objective + " " + requirement.text);
    const defer = policy.deferUnreal && requirement.corrected && gameOnlyRequirement(requirement.text, probes);
    const result = requirementStatus(contract, requirement, outcomes, policy, defer ? [] : probes);
    if (!defer || result.state !== "covered") return [result];
    deferredUnreal.push(requirement.id);
    return [];
  });
  const revisions = contract.checks
    .filter(check => check.revisedAfterFreeze && check.replaces)
    .map(check => ({ check: check.id, replaces: check.replaces!, reason: check.reason ?? "" }));
  return { requirements, complete: (!deferredUnreal.length || requirements.length > 0) && requirements.every(item => item.state === "covered"), revisions,
    ...(deferredUnreal.length ? { deferredUnreal } : {}),
    ...(contract.afterActions ? { afterActions: contract.afterActions } : {}) };
}

function requirementStatus(contract: TaskContract, requirement: Requirement, outcomes: Outcomes | null,
  policy: StatusPolicy, probes: ReturnType<typeof sceneRequirements>): RequirementStatus {
  const base = { id: requirement.id, text: requirement.text, kind: requirement.kind, ...(requirement.corrected ? { corrected: requirement.corrected } : {}) };
  const checks = checksOf(contract, requirement.id);
  const { kind, corrected } = requirement;
  const projects = requirement.projectChecks ?? [];
  const proofOfAction = probes.filter(key => key !== "scene-reference" && kind === "behavior");
  const provers = [
    ...proofOfAction,
    ...checks.filter(check => corrected ? readsContent(check) : checkProves(kind, check)).map(check => check.id),
    ...projects.filter(name => (kind === "artifact" && !corrected) || (kind === "behavior" && projectCheckRunsBehavior(name))),
  ];
  if (!provers.length) {
    const need = kind === "behavior" ? `a check that uses it (${behaviorProofInWords(policy)})`
      : kind === "source" ? "a source_url or source_read check" : corrected ? CONTENT_CHECK : "a check";
    return { ...base, state: "unverified", detail: `${NEEDS}${need}; add one with revise_checks`, needsCheck: true };
  }
  if (!outcomes && probes.length) return { ...base, state: "unverified", detail: probes.map(key => sceneAdvice[key]).join(" ") };
  if (!outcomes) return { ...base, state: "unverified", detail: "not verified yet; run verify_task" };
  const results = [
    ...probes.map(id => ({ id, outcome: outcomes.checks[id] })),
    ...checks.map(check => ({ id: check.id, outcome: outcomes.checks[check.id] })),
    ...projects.map(name => ({ id: name, outcome: outcomes.projectChecks?.[name] })),
  ];
  const failed = results.filter(item => item.outcome && !item.outcome.passed);
  if (failed.length) return { ...base, state: "failed", detail: failed.map(item => `${item.id}: ${item.outcome!.detail}`).join("; ").slice(0, 600) };
  const missing = results.filter(item => !item.outcome);
  // A verification that ran reports every check of the contract, but only the project checks the project still has.
  // "Run verify_task" for one that is gone sent the model round in circles (audit 2026-11-11).
  const gone = missing.filter(item => projects.includes(item.id));
  if (gone.length) return { ...base, state: "unverified", detail: `${gone.map(item => item.id).join(", ")} did not run in the last verification: `
    + `the project no longer has it, or it was left out. Link a project check that runs${policy.allowCommands ? ", or add a command check," : ""} with revise_checks` };
  if (missing.length) return { ...base, state: "unverified", detail: `no result yet for ${missing.map(item => item.id).join(", ")}; run verify_task` };
  // A behavior is proven by a check whose steps made it true. One that held before every step that uses the page would
  // pass on a page whose controls do nothing: it stays a passed check, and does not prove the behavior (live run of
  // 2026-11-12, finding 1). Every other kind of requirement is about what is there, not what happens.
  if (kind === "behavior" && results.every(item => !provers.includes(item.id) || item.outcome!.heldBeforeSteps)) {
    const held = results.filter(item => item.outcome!.heldBeforeSteps).map(item => item.id);
    return { ...base, state: "unverified", needsCheck: true, detail: `${NEEDS}a check whose steps make it true: ${held.join(", ")} `
      + `${held.length === 1 ? "was" : "were"} already true before the steps ran; replace it with revise_checks so that it asserts what only the steps make true` };
  }
  return { ...base, state: "covered", detail: `${results.length} check${results.length === 1 ? "" : "s"} passed` };
}

// ---------------------------------------------------------------------------------------------------------
// Helpers shared with the app.

export const activeChecks = (contract: TaskContract) => contract.checks.filter(check => check.state === "active");
/** The active checks of one requirement, in the order they were added. */
const checksOf = (contract: TaskContract, requirement: string) => activeChecks(contract).filter(check => check.requirement === requirement);

/** Stable digest of what is being verified: requirements, the check ledger (replaced checks included) and reviews. Run ids do not count. */
export function contractDigest(contract: TaskContract): string {
  const essence = { objective: contract.objective, requirements: contract.requirements, checks: contract.checks, reviews: contract.reviews };
  return createHash("sha256").update(canonicalJson(essence)).digest("hex");
}

/** Compact text for the model's task state: ids it can reference, without superseded history. */
export function contractForModel(contract: TaskContract, status?: ContractStatus): string {
  const lines = [`Objective: ${contract.objective}`];
  for (const requirement of contract.requirements) {
    const state = status?.requirements.find(item => item.id === requirement.id);
    const kind = `${requirement.kind}${requirement.corrected ? `, was ${requirement.corrected.from}` : ""}`;
    lines.push(`${requirement.id} [${kind}${state ? `, ${state.state}` : ""}] ${requirement.text}${state && state.state !== "covered" ? ` — ${state.detail}` : ""}`);
    if (requirement.delivery) lines.push(`  Delivery instruction: ${JSON.stringify(requirement.delivery)}`);
    for (const check of checksOf(contract, requirement.id)) {
      lines.push(`  ${check.id} ${check.description}${check.replaces ? ` (replaces ${check.replaces})` : ""}`);
    }
    if (requirement.projectChecks?.length) lines.push(`  project: ${requirement.projectChecks.join(", ")}`);
  }
  for (const review of contract.reviews) lines.push(`Review by ${review.reviewer}: ${review.paths.join(", ")}`);
  return lines.join("\n");
}

/**
 * A status as a model reads it. The sentence of a requirement already says that it needs a check, and the model gave
 * the reason of a corrected kind itself, so the fields code and people read stay out: the status in a verify_task
 * result keeps its five fields, and a reason of up to 1,500 characters is not repeated with every verification. When
 * the contract was set is for the user, too.
 */
export function statusForModel(status: ContractStatus): ContractStatus {
  const { afterActions: _set, ...rest } = status;
  if (!Array.isArray(status.requirements)) return rest;
  return { ...rest, requirements: status.requirements.map(item => {
    if (!item?.needsCheck && !item?.corrected) return item;
    const { needsCheck: _said, corrected: _recorded, ...shown } = item;
    return shown;
  }) };
}

/** A requirement whose kind was corrected, as a result and the task's record list it next to the replaced checks. */
export type CorrectedKind = { requirement: string; from: RequirementKind; to: RequirementKind; reason: string };
/** Reads requirements or their statuses: both carry the id, the kind in force and the correction. */
export const correctedKinds = (rows: readonly Pick<Requirement, "id" | "kind" | "corrected">[] | null | undefined): CorrectedKind[] =>
  (rows ?? []).flatMap(row => row.corrected ? [{ requirement: row.id, from: row.corrected.from, to: row.kind, reason: row.corrected.reason }] : []);

/**
 * Reads a stored contract of any age. Contracts saved before version 2 had numbered "acceptance" items, a flat
 * check list and an optional index map ("coverage"); they are converted on read, so no migration is needed.
 */
export function readContract(value: unknown): TaskContract | null {
  if (!value || typeof value !== "object") return null;
  const stored = value as Record<string, unknown>;
  if (stored.version === 2) {
    const complete = ["requirements", "checks", "reviews"].every(key => Array.isArray(stored[key]));
    if (complete) return stored as TaskContract;
    return { ...stored, requirements: listOf(stored.requirements), checks: listOf(stored.checks), reviews: listOf(stored.reviews) } as TaskContract;
  }
  type LegacyCheck = CheckSpec & Record<string, unknown>;
  const acceptance = Array.isArray(stored.acceptance) ? stored.acceptance.map(String) : [];
  const legacyChecks = listOf(stored.checks).filter(spec => spec && typeof spec === "object") as LegacyCheck[];
  const coverage = (Array.isArray(stored.coverage) ? stored.coverage : []) as { acceptanceIndex: number; kind: RequirementKind; checkIndexes: number[]; projectChecks?: string[] }[];
  // The oldest contracts had no map. Their checks are kept under r1 and the other requirements stay unverified until
  // the owner links checks with revise_checks: that fails closed instead of guessing which check proves what.
  // A research contract whose checks are all source reads keeps its "source" meaning.
  const sourceOnly = !coverage.length && legacyChecks.length > 0 && legacyChecks.every(spec => spec.kind === "source_url" || spec.kind === "source_read");
  const requirements: Requirement[] = (acceptance.length ? acceptance : [String(stored.objective ?? "Task")]).map((textValue, index) => {
    const entry = coverage.find(item => item.acceptanceIndex === index);
    return { id: `r${index + 1}`, text: textValue, kind: entry?.kind ?? (sourceOnly ? "source" : "artifact"), ...(entry?.projectChecks?.length ? { projectChecks: entry.projectChecks } : {}) };
  });
  const checks: ContractCheck[] = [];
  legacyChecks.forEach((spec, index) => {
    const linked = coverage.filter(item => item.checkIndexes?.includes(index)).map(item => `r${item.acceptanceIndex + 1}`);
    for (const [copy, requirement] of (linked.length ? linked : ["r1"]).entries()) {
      checks.push({ ...storedCheck(spec), id: copy ? `c${index + 1}-${copy + 1}` : `c${index + 1}`, requirement, state: "active" });
    }
  });
  const reviews = (listOf(stored.finalReviews) as { botId?: unknown; paths?: unknown }[]).filter(review => review && typeof review.botId === "string")
    .map(review => ({ reviewer: review.botId as string, paths: listOf(review.paths).map(String) }));
  return { version: 2, objective: String(stored.objective ?? ""), requirements, checks, reviews, proposedBy: "agent", runId: String(stored.runId ?? "") };
}

const listOf = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/**
 * A check as an older build stored it. Reading never fails: a check today's vocabulary would refuse (a Playwright
 * selector in a step) is kept as written, fails when verified with the verifier's own message, and can be replaced.
 * Throwing here made the whole conversation's state unreadable (audit 2026-11-11).
 */
function storedCheck(spec: CheckSpec): CheckSpec & { description: string } {
  try { return normalizeCheck(spec); }
  catch {
    const kept = Object.fromEntries(SPEC_FIELDS.filter(field => spec[field] !== undefined).map(field => [field, spec[field]])) as CheckSpec;
    const described = typeof spec.description === "string" && spec.description.trim();
    return { ...kept, description: described ? spec.description!.trim() : `${spec.kind} ${spec.target}`.slice(0, 160) };
  }
}

/**
 * Reads a stored requirement status of any age: receipts written before version 2 used acceptanceIndex/status, and a
 * saved status without `needsCheck` says that it needs a check only in its sentence.
 */
export function readContractStatus(value: unknown): ContractStatus | null {
  if (!value || typeof value !== "object") return null;
  const stored = value as Partial<ContractStatus>;
  const deferredUnreal = Array.isArray(stored.deferredUnreal) ? stored.deferredUnreal.filter(id => typeof id === "string") : [];
  const requirements = (Array.isArray(stored.requirements) ? stored.requirements : []).map((item, index): RequirementStatus => {
    const row = (item ?? {}) as Record<string, unknown>;
    const state = String(row.state ?? row.status ?? "unverified"), detail = String(row.detail ?? "");
    return {
      id: typeof row.id === "string" ? row.id : `r${Number(row.acceptanceIndex ?? index) + 1}`,
      text: String(row.text ?? row.requirement ?? ""),
      kind: (row.kind as RequirementKind) ?? "artifact",
      state: state === "covered" || state === "failed" ? state : "unverified",
      detail,
      ...(row.needsCheck === true || detail.startsWith(NEEDS) ? { needsCheck: true as const } : {}),
      ...(readCorrection(row.corrected) ?? {}),
    };
  });
  return { requirements, complete: stored.complete === true, revisions: Array.isArray(stored.revisions) ? stored.revisions : [],
    ...(deferredUnreal.length ? { deferredUnreal } : {}),
    ...(typeof stored.afterActions === "number" ? { afterActions: stored.afterActions } : {}) };
}

/** A stored correction of a kind, as the field of the row it belongs to; nothing for a row without a well-formed one. */
function readCorrection(value: unknown): { corrected: KindCorrection } | null {
  const stored = (value ?? {}) as Record<string, unknown>;
  if (!REQUIREMENT_KINDS.includes(stored.from as RequirementKind)) return null;
  return { corrected: { from: stored.from as RequirementKind, reason: String(stored.reason ?? "") } };
}

function newCheck(contract: TaskContract, spec: CheckSpec, requirement: string, ctx: ContractContext): ContractCheck {
  const check: ContractCheck = { ...normalizeCheck(spec), id: nextCheckId(contract), requirement, state: "active" };
  // "Unchanged" means since the task first said so. A check for the same path, however it is spelled, keeps the first
  // baseline: replacing the check after editing the file would otherwise record the edited file as the original.
  if (check.kind === "file_unchanged" && ctx.digest)
    check.baseline = contract.checks.find(earlier => earlier.kind === "file_unchanged" && earlier.baseline && samePath(earlier.target, check.target))?.baseline
      ?? ctx.digest(check.target);
  return check;
}

const pathSpelling = (path: string) => String(path).trim().replaceAll("\\", "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "").toLowerCase();
const samePath = (a: string, b: string) => pathSpelling(a) === pathSpelling(b);

function nextCheckId(contract: TaskContract): string {
  const used = contract.checks.map(check => Number(/^c(\d+)/.exec(check.id)?.[1] ?? 0));
  return `c${Math.max(0, ...used) + 1}`;
}

function findRequirement(contract: TaskContract, reference: unknown): Requirement | undefined {
  if (typeof reference !== "string") return undefined;
  const value = reference.trim();
  return contract.requirements.find(requirement => requirement.id === value) ?? contract.requirements.find(requirement => requirement.text === value);
}

const unknownRequirement = (contract: TaskContract, reference: unknown) =>
  `unknown requirement ${JSON.stringify(reference)}; use one of ${contract.requirements.map(requirement => requirement.id).join(", ")}`;

const activeIds = (contract: TaskContract) => activeChecks(contract).map(check => check.id).join(", ") || "none";

function projectNames(names: unknown, at: string, ctx: ContractContext, rejected: Rejection[]): string[] {
  if (names === undefined) return [];
  if (!Array.isArray(names) || names.some(name => typeof name !== "string" || !name.trim())) {
    rejected.push({ at, problems: ["project checks are a list of names"] });
    return [];
  }
  const unknown = ctx.knownProjectChecks ? names.filter(name => !ctx.knownProjectChecks!.includes(name)) : [];
  if (unknown.length) {
    const known = ctx.knownProjectChecks!.length ? ctx.knownProjectChecks!.join("; ") : "none in this workspace yet";
    const help = ctx.projectCheckHelp ? `. ${ctx.projectCheckHelp}` : "";
    rejected.push({ at, problems: [`unknown project check ${unknown.map(name => JSON.stringify(name)).join(", ")}; available: ${known}${help}`] });
  }
  return [...new Set(names.filter(name => !unknown.includes(name)))];
}

function mergeReviews(existing: ReviewObligation[], additions: ReviewObligation[], rejected: Rejection[]): ReviewObligation[] {
  const reviews = structuredClone(existing);
  for (const [index, review] of (Array.isArray(additions) ? additions : []).entries()) {
    const at = `reviews[${index}]`;
    const reviewer = typeof review?.reviewer === "string" ? review.reviewer.trim() : "";
    const paths = Array.isArray(review?.paths) ? review.paths.map(path => String(path).trim().replaceAll("\\", "/")) : [];
    const problems: string[] = [];
    if (!reviewer || reviewer.length > CONTRACT_LIMITS.reviewer) problems.push("reviewer is the teammate's id");
    if (!paths.length || paths.length > CONTRACT_LIMITS.reviewPaths)
      problems.push(`paths lists 1-${CONTRACT_LIMITS.reviewPaths} workspace files the reviewer must read`);
    for (const path of paths) {
      if (/[*?]/.test(path)) problems.push(`${path}: list exact files, not patterns`);
      else if (!path || path.length > CONTRACT_LIMITS.path || path.includes("\0") || /^[a-z]:|^\//i.test(path) || path.split("/").some(part => part === ".."))
        problems.push(`${path}: use a path relative to the workspace`);
    }
    if (problems.length) { rejected.push({ at, problems }); continue; }
    const current = reviews.find(item => item.reviewer === reviewer);
    if (current) current.paths = [...new Set([...current.paths, ...paths])];
    else reviews.push({ reviewer, paths: [...new Set(paths)] });
  }
  if (reviews.length > CONTRACT_LIMITS.reviews) throw new ContractError(`At most ${CONTRACT_LIMITS.reviews} reviewers.`);
  return reviews;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new ContractError(`${field} is required.`);
  if (value.length > max) throw new ContractError(`${field} is longer than ${max} characters.`);
  return value.trim();
}

const sameSpec = (a: CheckSpec, b: CheckSpec) => SPEC_FIELDS.every(field => canonicalJson(a[field] ?? null) === canonicalJson(b[field] ?? null));
/** The same assertion on the same thing; only the setup steps (or wait times) differ. */
const sameSubject = (a: CheckSpec, b: CheckSpec) => SPEC_FIELDS.filter(field => field !== "steps").every(field => canonicalJson(a[field] ?? null) === canonicalJson(b[field] ?? null));

function canonicalJson(value: unknown): string {
  const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical)
    : item && typeof item === "object"
      ? Object.fromEntries(Object.entries(item).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]))
      : item;
  return JSON.stringify(canonical(value));
}
