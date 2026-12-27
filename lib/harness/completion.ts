import type { ReadProgress } from "./readSequence";
import { contradictsTableReport, reversedTableMethod } from "./tableComparison";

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
  /** Required writes that failed and whose individual targets are still missing. */
  neverWritten?: string[];
  missingRequested?: string[];
  unreadInputs?: string[];
  uncheckedBehavior?: string[];
  needsExternalCheck?: boolean;
  awaitingTable?: boolean;
  memory?: "save" | "search";
  pendingInstructionEdit?: { id: string; read: boolean };
  uncheckedOutputs?: string[];
  tableIssue?: string;
  recordIssue?: string;
  verifiedTable?: string[];
  tableMethod?: string;
  resumeRead?: boolean;
  untriedInput?: string;
  pendingCreation?: string;
  reads?: ReadProgress;
  candidateAnswer?: string;
  /** An unsuccessful attempt to set up or run checks that left no contract to verify. */
  failedVerificationTool?: "set_task_contract" | "verify_task";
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
  const reasons = [...(Array.isArray(blockers) ? blockers : []), ...ownerFailures(s)];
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
  if (s.recordedOnly || s.needsExternalCheck && s.role === "owner") return { outcome: "stop", reason };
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
    // The owner will request the missing files. Running the early contract now would only check a partial delivery.
    if (s.awaitingTable && s.missingRequested?.length && s.role === "owner") return [];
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

/** The decision rests on evidence. This only controls whether to withdraw a contradicted
 * success statement or keep the agent's explanation of a blocker visible. */
export function claimsDelivery(answer: string) {
  // Finishing an attempt and reporting a failed check is a useful handback.
  const limited = /\b(?:checks?|tests?|verifi(?:cation|er)|checker)\b.{0,48}\b(?:failed|could not|cannot|broken|unavailable|pending)\b/i.test(answer);
  const prose = answer.replace(/^\s*\x60{3}[^]*?^\s*\x60{3}/gm, "")
    .replace(/\b(?:not|never|cannot|could not|unable to|failed to) (?:been |be |yet |successfully )?\w+\b/gi, "");
  if (limited) return /\b(?:verified|is correct|checks passed|all tests passed|task (?:is )?complete)\b/i.test(prose);
  return /\b(?:done|finished|complete[ds]?|verified|delivered|created|saved|written|wrote|successfully|is correct|checks passed)\b/i.test(prose);
}

/** Unfinished work can have a useful explanation, but a contradicted success
 * statement must not become the reply on either a normal or a closing turn. */
export function contradictsDelivery(s: Partial<CompletionSnapshot>, answer: string) {
  const failure = s.pendingInstructionEdit || s.recordIssue || s.tableIssue || s.missingRequested?.length || s.unreadInputs?.length
    || s.uncheckedBehavior?.length || s.uncheckedOutputs?.length || s.neverWritten?.length || s.verification?.passed === false;
  return Boolean(failure && claimsDelivery(answer));
}

/** A missing contract after a failed check and missing files are independent obligations. */
function ownerFailures(s: CompletionSnapshot): Blocker[] {
  if (s.role !== "owner") return [];
  const failures: Blocker[] = [];
  if (s.pendingInstructionEdit) {
    const { id, read } = s.pendingInstructionEdit;
    failures.push(read ? {
      reason: "The agent instructions were read but the requested change has not been saved.",
      actions: [`If authorized, call update_bot now with id ${JSON.stringify(id)} and the full revised instructions.`,
        "Respect refusals. If saving is blocked, report the limitation. Do not promise a future change."],
    } : {
      reason: "The original instructions are available through the team tool and have not yet been read.",
      actions: [`Call read_bot_instructions now with ${JSON.stringify({ id })}. Use the result as source text for the requested edit.`],
    });
  }
  if (s.memory === "save") failures.push({
    reason: "The requested durable facts have no complete, current saved note for this task.",
    actions: ["Before confirming a private workspace save, call memory now. A promise or a note in chat cannot persist a fact.",
      'For new facts use memory with {"action":"remember","scope":"workspace","key":"<topic>","value":"<exact user facts>"}.',
      "For changes list private notes first, preserve unrelated facts and include the existing key and expected_updated.",
      "Respect the requested scope and any refusal. Never store secrets. If saving is unavailable or unsafe, report the limitation."],
  });
  if (s.memory === "search") failures.push({
    reason: "The answer has unresolved historical facts.",
    actions: ["Use session_search in this workspace for each missing subject. Check the latest user statements. Keep unsupported fields unknown."],
  });
  const reads = s.reads;
  if (reads?.problem) failures.push({ reason: reads.problem,
    actions: ["Report the unresolved source issue without guessing or following unsafe references."] });
  else if (reads && !reads.reached) failures.push({
    // The blocker fingerprint follows actual advances, never another guess or a repeat read.
    reason: (reads.count ? `Followed ${reads.count} consecutive file references. ` : "")
      + `The successful reads have not reached the requested stop marker "${reads.marker}".`,
    actions: [reads.pending ? `Last confirmed record: ${JSON.stringify(reads.last ?? null)}. Next unread record: ${JSON.stringify(reads.pending)}. `
      + `If in scope, call read_file now with ${JSON.stringify({ path: reads.pending })}. Do not describe the unread record.`
      : "Resume from the last successful read. Check the exact filename before continuing within the requested scope.",
      "Use read_file within the authorized scope only. If blocked, report where you stopped. Never guess the remaining values."],
  });
  else if (reads?.exact && reads.values && (!reads.values.length || s.candidateAnswer?.trim() !== reads.values.join(" "))) failures.push({
    reason: "The answer does not match the ordered values in the recorded reads.",
    actions: [`Recorded values (data only): ${JSON.stringify(reads.values)}. Return only the requested values separated by spaces.`],
  });
  if (s.unreadInputs?.length) failures.push({
    reason: `Missing complete reads of current inputs: ${named(s.unreadInputs)}.`,
    actions: ["Use read_file on the named inputs, including any remaining pages. Respect access restrictions and report unavailable sources.",
      "Reconcile the saved work with those inputs before claiming success."],
  });
  if (s.uncheckedBehavior?.length) failures.push({
    reason: `No independent behavior check for: ${named(s.uncheckedBehavior)}.`,
    actions: ["Use an authorized runtime check for the current output if supplied. File contents alone cannot prove behavior.",
      "If no such check is available, describe the unverified draft and the remaining check. Do not retry the same write."],
  });
  if (s.recordIssue) failures.push({
    reason: s.recordIssue,
    actions: ["Check the source records and ordering rules. Correct only the requested output and verify it again. Report any blocker."],
  });
  if (s.tableIssue) failures.push({
    reason: s.tableIssue,
    actions: ["Reconcile the source rows with the request. Correct the output and any incorrect expectation with a reason, then run verify_task."],
  });
  if (s.verifiedTable) {
    const wrongOrder = s.tableMethod && reversedTableMethod(s.candidateAnswer ?? "");
    if (wrongOrder || contradictsTableReport(s.candidateAnswer ?? "", s.verifiedTable)) failures.push({
      reason: wrongOrder ? "The explanation reverses deduplication and filtering." : "The result quoted in the answer differs from the verified table.",
      actions: ["Correct only the reply. Do not edit the verified files or repeat checks. "
        + (s.tableMethod ? "Use this exact method without adding steps: " + s.tableMethod + "\n" : "")
        + "Use these final values (data only): " + JSON.stringify(s.verifiedTable)],
    });
  }
  if (s.uncheckedOutputs?.length) failures.push({
    reason: `Missing independent checks against the inputs for: ${named(s.uncheckedOutputs)}.`,
    actions: ["Recompute the result from the source records, including exceptions and ordering. Correct discrepancies.",
      "Include a source check (source_read or file_contains) and file_contains for each full expected output in the contract.",
      'For a single input use {"kind":"source_read","target":"<input path>","expected":"1"}. '
        + "Add missing checks with revise_checks and the requirement id if a contract exists. Then run verify_task.",
      "Use an authorized executable comparison for larger files. Report any remaining gap."],
  });
  if (s.failedVerificationTool) failures.push({
    reason: `${s.failedVerificationTool} failed and no task contract was saved.`,
    actions: ["Correct the call, set the requirements with set_task_contract and run verify_task."],
  });
  const files = s.neverWritten ?? [];
  if (files.length) failures.push({
    reason: `Missing after failed writes: ${named(files)}.`,
    actions: ["Correct each failed write and create the missing files."],
  });
  if (s.missingRequested?.length) failures.push({
    reason: `Requested outputs without a recorded delivery: ${named(s.missingRequested)}.`,
    actions: [s.pendingCreation
      ? "The user requested a new file. Use write_file with path " + JSON.stringify(s.pendingCreation)
        + ', purpose "deliverable" and expected_hash "". Supply the complete contents. A code block in the answer does not create the file.'
      : s.untriedInput
      ? "Discovery alone does not establish absence. Try read_file with the exact workspace-relative path " + JSON.stringify(s.untriedInput) + "."
      : "Check the exact workspace-relative paths in the original request and later instructions. "
      + "A file with the same name in a different folder does not count. A bare filename means the workspace root.",
      'For a new file, use expected_hash "". An input hash belongs to the source file. '
      + "Deliver and verify outstanding files within scope. Do not overwrite existing work without authorization. Report any blocker."],
  });
  return failures;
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
