/**
 * Completion: may this answer end the task, and if not, what can the agent still do?
 *
 * Pure module. The caller collects one snapshot of the recorded evidence (lib/agent/runLoopCompletion.ts does it for
 * this app) and gets exactly one decision back:
 *
 *   completed  the work is verified (or needs no verification) and every requested review is current
 *   verify     verification is due and the harness should run verify_task itself now
 *   blocked    something is missing that the agent can still fix; `actions` lists what (never empty)
 *   stop       nothing the agent does can change the outcome now; the run ends as needs_review with the reason
 *
 * How often a blocked answer may be retried is the caller's policy (lib/agent/runLoopCompletion.ts allows it while
 * the unfinished state keeps changing). `state` names that state: the reason, and for a review that went stale the
 * review it follows, because that sentence reads the same after every review.
 */
import { correctedKinds, lateContractNote, readContractStatus, type ContractStatus } from "./contract";
import { listed } from "./wording";

/**
 * Where a coding task stands for its coordinator: no worker has run yet, a batch is still to be assigned, the
 * worker's files are to be read, they are to be verified, or something outside these steps is in the way.
 */
export type CodingPhase = "worker" | "implementation" | "read" | "verification" | "blocked";

/** The next step of each phase, as the coordinator is told it. */
const CODING_ACTIONS: Record<CodingPhase, string[]> = {
  worker: ["Record the task contract (set_task_contract) if it is missing, then give the work to the coding worker (dispatch_coding_worker)."],
  implementation: ["Parts are still missing: dispatch the next coding batch for them (dispatch_coding_worker)."],
  read: ["Read the files the worker changed (read_file), then run verify_task."],
  verification: ["Run verify_task."],
  blocked: ["Do what the reason names. If that is not in your hands, say exactly what remains unfinished and why."],
};

/** The last action of every blocked answer: the way out when something cannot be done. */
const SAY_WHAT_REMAINS = "If something truly cannot be done, say exactly what remains unfinished and why.";

export type Role = "owner" | "implementation" | "consultation" | "specialist";

export type CompletionSnapshot = {
  role: Role;
  /** The agent produces files or changes that verification has to cover (false for research or advice). */
  artifactDuty: boolean;
  /** A contract or a verifiable deliverable exists, so a passing verification is required to finish. */
  verificationRequired: boolean;
  /** The latest verification, if any. fresh: it ran on the current contract and current files. */
  verification: null | {
    fresh: boolean;
    passed: boolean;
    /** The checker itself could not run (missing verifier, broken environment). */
    checkerProblem?: string;
    /** Failed checks, short. */
    failures: string[];
    requirements?: ContractStatus;
  };
  /** Inputs did not change since the last verification, so running it again would repeat the same result. */
  inputsUnchangedSinceVerification: boolean;
  /** A coding coordinator's work is not yet in a reviewable, verified state; `phase` says which step is next. */
  codingReview: null | { reason: string; phase: CodingPhase };
  /** Reviews the user asked for that are not current yet. `after`: the review the files have changed since, if one was given. */
  pendingReviews: { reviewer: string; reason: string; after?: string }[];
  /** specialist: assigned output files this run has not written yet. */
  missingOutputs?: string[];
  /** Files the run tried to create and did not: every write of it failed, and they are not there. */
  neverWritten?: string[];
  /** The files this task made or changed, as recorded: what a result without any check leaves unverified. */
  outputs?: string[];
  /** An action whose outcome is unknown (a command still running, a write not confirmed). */
  unresolvedOperation: boolean;
  /** Local processes started by this run have stopped, so files can no longer change under verification. */
  cleanupSettled: boolean;
  /** The answer is a closing summary: no further checks may run, only recorded evidence counts. */
  recordedOnly: boolean;
};

export type Completion =
  | { outcome: "completed"; notes: string[]; unverified?: string }
  | { outcome: "verify" }
  | { outcome: "blocked"; reason: string; actions: string[]; state: string }
  | { outcome: "stop"; reason: string };

export function evaluateCompletion(s: CompletionSnapshot): Completion {
  if (s.unresolvedOperation) return { outcome: "stop", reason: "An action's outcome is still unknown, so the result cannot be confirmed." };
  if (!s.cleanupSettled) return { outcome: "stop", reason: "A local process from this run has not stopped, so verified files could still change." };

  // A specialist is done when the files it was asked for exist; the coordinator verifies them.
  if (s.role === "specialist" && s.missingOutputs?.length) {
    const reason = `Not written yet: ${s.missingOutputs.join(", ")}.`;
    return s.recordedOnly ? { outcome: "stop", reason }
      : { outcome: "blocked", reason, state: reason, actions: ["Create each missing file: generate_image with path for an image, write_file for a text.",
        SAY_WHAT_REMAINS] };
  }
  const blockers = s.artifactDuty ? workBlockers(s) : [];
  if (blockers === "verify") return s.recordedOnly ? { outcome: "stop", reason: "The work has not been verified on its current version." } : { outcome: "verify" };
  if (typeof blockers === "object" && "stop" in blockers) return { outcome: "stop", reason: blockers.stop };

  const reviews = s.role === "owner" ? s.pendingReviews : [];
  const reasons = [...(Array.isArray(blockers) ? blockers : []), ...nothingWritten(s)];
  const actions: string[] = [];
  for (const blocker of reasons) actions.push(...blocker.actions);
  for (const review of reviews) {
    reasons.push({ reason: `Review by ${review.reviewer}: ${review.reason}`, actions: [] });
    actions.push(`Ask ${review.reviewer} for the review with delegate_tasks, then read the answer and address real findings.`);
  }
  if (!reasons.length) return { outcome: "completed", notes: completionNotes(s), ...unverifiedResult(s) };

  const reason = reasons.map(item => item.reason).join(" ");
  // A coding worker does not repair outside its batch: it hands the actual results back to the coordinator.
  if (s.role === "implementation") return { outcome: "stop", reason: `Worker handback: ${reason} The coordinator decides the next batch.` };
  if (s.recordedOnly) return { outcome: "stop", reason };
  actions.push(SAY_WHAT_REMAINS);
  // Asked for again after a newer review, a review is a new state: the agent did what it was told in between.
  const state = [reason, ...reviews.map(review => review.after ?? "")].join("\n");
  return { outcome: "blocked", reason, state, actions: [...new Set(actions)] };
}

type Blocker = { reason: string; actions: string[] };

function workBlockers(s: CompletionSnapshot): Blocker[] | "verify" | { stop: string } {
  if (s.codingReview) {
    const { phase, reason } = s.codingReview;
    // Only a handed-back result can be "not reviewed yet"; before a worker has run there is nothing to review.
    const handedBack = phase === "read" || phase === "verification";
    return [{ reason: handedBack ? `The worker's result has not been reviewed yet: ${reason}` : reason, actions: CODING_ACTIONS[phase] }];
  }
  if (!s.verificationRequired) return [];
  const verification = s.verification;
  if (verification?.checkerProblem) return { stop: `The checks could not run: ${verification.checkerProblem}` };
  if (!verification || !verification.fresh) {
    // A failed verification on unchanged inputs would fail again; running it is not progress.
    if (verification && !verification.passed && s.inputsUnchangedSinceVerification) return [failedVerification(verification)];
    return "verify";
  }
  if (verification.passed && verification.requirements?.complete !== false) return [];
  return [failedVerification(verification)];
}

function failedVerification(verification: NonNullable<CompletionSnapshot["verification"]>): Blocker {
  // The status in a snapshot was saved with its verification, so it is read as a stored one.
  const uncovered = readContractStatus(verification.requirements)?.requirements.filter(item => item.state !== "covered") ?? [];
  const failures = verification.failures.slice(0, 4);
  const parts = [
    failures.length ? `Failed checks: ${listed(failures, " | ")}${verification.failures.length > 4 ? ` (and ${verification.failures.length - 4} more)` : ""}.` : "",
    uncovered.length ? `Not yet proven: ${uncovered.slice(0, 4).map(item => `${item.id} (${item.detail})`).join("; ")}.` : "",
  ].filter(Boolean);
  const actions = ["Fix the work where a check is right, then run verify_task."];
  if (failures.length) actions.push("If a check itself is wrong (selector, expectation), replace it with revise_checks and a reason.");
  if (uncovered.some(item => item.needsCheck)) actions.push("Add a check that can prove each unproven requirement with revise_checks.");
  return { reason: parts.join(" ") || "The verification did not pass.", actions };
}

/** How many files a sentence names before it counts the rest. */
const NAMED_FILES = 3;
const named = (files: string[]) => `${files.slice(0, NAMED_FILES).join(", ")}${files.length > NAMED_FILES ? ` and ${files.length - NAMED_FILES} more` : ""}`;

/**
 * A run whose every write failed and that answers all the same has not done what it set out to do. A small model wrote
 * three files fifteen times, was refused each time, said which files it had written, and the run was completed
 * (2026-12-25).
 */
function nothingWritten(s: CompletionSnapshot): Blocker[] {
  const files = s.neverWritten ?? [];
  if (s.role !== "owner" || !files.length || s.outputs?.length) return [];
  return [{ reason: `No file was written: every write of this run failed, and ${named(files)} ${files.length === 1 ? "does" : "do"} not exist.`,
    actions: ["Read what the last failed write says, correct the call as it says, and write each file that is needed."] }];
}

/**
 * A task that made files and ends without any check says so. Verification is required only for a contract and for files
 * the app can check itself (JSON, pages, pictures, code), so a result in a text file completes on the agent's word: a run
 * of 2026-12-23 misread a picture, wrote the wrong move into a text file and called it the only one. It still completes,
 * since most such files are notes nobody wants a check of. A specialist's files are its coordinator's to verify.
 */
function unverifiedResult(s: CompletionSnapshot): { unverified?: string } {
  const files = s.outputs ?? [];
  if (s.role !== "owner" || s.verification || !files.length) return {};
  return { unverified: `No check ran on the files of this task (${named(files)}), `
    + "so nothing shows that they are right." };
}

/** What the user must see with a completed result: a contract that came after the work, the checks the agent replaced
 * along the way, and the requirement kinds it corrected. */
function completionNotes(s: CompletionSnapshot): string[] {
  const revisions = s.verification?.requirements?.revisions ?? [], kinds = correctedKinds(s.verification?.requirements?.requirements);
  const replaced = revisions.map(item => `${item.check} replaced ${item.replaces} (${item.reason})`).join("; ");
  const corrected = kinds.map(item => `${item.requirement} from ${item.from} to ${item.to} (${item.reason})`).join("; ");
  const late = lateContractNote(s.verification?.requirements?.afterActions);
  return [
    ...(late ? [late] : []),
    ...(replaced ? [`Checks replaced during the task: ${replaced}.`] : []),
    ...(corrected ? [`Requirement kinds corrected during the task: ${corrected}.`] : []),
  ];
}
