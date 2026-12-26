import { existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { getAgentState, listMessages, saveVerification } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { readWorkspaceFile, resolveInside, runWorkspaceCommand } from "../tools/workspace";
import { excerpt } from "../platform/limits";
import type { CheckResult, Emit, Verification } from "../types";
import { artifactPaths, artifactManifest, contractDigest, independentArtifactChecks, retainVerificationEvidence, hasVerifiableArtifacts, taskAcceptanceCoverage, projectCoverageResults, projectCheckScope } from "./artifactVerification";
import { assertProjectCheckInputs, planProjectChecks, runProjectChecks } from "./projectChecks";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { sourcePageIssue } from "./sourcePageQuality";
import { sameSourceDocument } from "./sourceUrlIdentity";
import { NO_ACCEPTANCE_CHECKS, notStarted } from "../tools/failures";
import { htmlVersionEvidence, htmlVerificationTarget, HTML_VERSION_COMMAND_BLOCKER } from "./htmlVersionVerification";
import { codingTask } from "../team/codingOrchestrationState";
import { coordinatorProjectChecks, recordCoordinatorVerification } from "./codingVerification";
import { artifactScopeAcknowledged, unresolvedArtifactScope } from "./artifactRegistry";
import { uniqueArtifactPaths } from "./artifactPaths";
import { browserAssertion, HELD_BEFORE_STEPS, htmlVerifier, type HtmlRuntimeResult } from "./browserAcceptance";
import { MAX_ASSERTIONS_PER_LOAD } from "../../electron/browser-acceptance-contract.js";
import { assertReviewRecoveryVerification } from "./reviewRecoveryScope";
import { activeChecks, statusForModel, type ContractCheck } from "../harness/contract";
import { pathDigest } from "./pathDigest";
import { sourceReadEvidence } from "./sourceReadEvidence";
import { verificationScope } from "./verificationScope";

/** Freeze discovery before the approval dialog; execution never substitutes a newly discovered command. */
export function prepareVerificationPlan(conversationId: string, root: string, runId?: string) {
  const contract = structuredClone(getAgentState(conversationId).contract);
  const coordinator = codingTask(runId);
  // A coding coordinator never runs commands of its own; its behavior evidence is the project checks pinned at the worker's handback.
  if (coordinator && contract && activeChecks(contract).some(check => check.kind === "command"))
    throw notStarted(new Error("A coding coordinator's contract cannot contain command checks. Replace them with revise_checks (file, browser or project checks)."));
  const versions = htmlVersionEvidence(conversationId, root, runId);
  const paths = uniqueArtifactPaths(artifactPaths(conversationId, runId).map(path => htmlVerificationTarget(path, root, versions)), root);
  // Existence/content checks can protect input/reference files. Keep them in
  // the immutable manifest and execute their exact checks, but do not demand
  // that an untouched input page also be repaired and load as a deliverable.
  // All actual mutations, declared outputs and explicit browser/review targets
  // still receive independent checks. Verification-only tasks retain full scope.
  const outputs = artifactPaths(conversationId, runId, false);
  const independentPaths = outputs.length ? uniqueArtifactPaths(outputs.map(path => htmlVerificationTarget(path, root, versions)), root) : paths;
  return { contract, paths, independentPaths, versions, contractHash: contractDigest(conversationId), projectChecks: coordinator ? coordinatorProjectChecks(runId!) : planProjectChecks(paths, root,
    (contract ? activeChecks(contract) : []).filter(check => check.kind === "command").map(check => check.target), projectCheckScope(conversationId, root, runId)) };
}
export type VerificationPlan = ReturnType<typeof prepareVerificationPlan>;

/**
 * Digest of everything a verification's result depends on: the contract, each deliverable as it is now (a missing one
 * counts as missing), the project checks with their inputs, and what the source checks have to go on. It is saved
 * with the verification (Verification.inputs). The same digest later means that running the checks again would
 * repeat the result; it never turns a failed result into a passed one.
 */
export async function verificationInputsDigest(plan: VerificationPlan, conversationId: string, root: string, runId?: string, signal?: AbortSignal): Promise<string> {
  const files = plan.paths.map(path => {
    try { return artifactManifest([path], root)[0]; }
    catch { return { path, missingOrUnreadable: true }; }
  });
  const checks = plan.contract ? activeChecks(plan.contract) : [];
  const sources: unknown[] = checks.some(check => check.kind === "source_url" || check.kind === "source_read")
    ? listMessages(conversationId).filter(row => row.name === "fetch_page" && row.state === "done").map(row => row.content) : [];
  // Rereading an unrelated source must not look like a change: a source_read check counts by its own result.
  for (const check of checks) if (check.kind === "source_read") sources.push(await sourceReadEvidence(check, root, runId, signal));
  return createHash("sha256").update(JSON.stringify({ contract: plan.contractHash, files, projectChecks: plan.projectChecks.checks,
    projectInputs: plan.projectChecks.inputs, sources })).digest("hex");
}

/** Raw input manifests and process bookkeeping stay in the persisted receipt;
 * a bounded derived version identifies the inputs. Keep every check, actual
 * command, nonempty output and error so the agent can repair failures. */
export function verificationForModel(verification: Verification) {
  // This identity is derived from the verifier's existing input receipt, never
  // supplied by the model. Equivalent manifest ordering/path spelling is inert.
  const versions = (files: NonNullable<Verification["artifacts"]>) => files.map(file => {
    const path = posix.normalize(file.path.replaceAll("\\", "/"));
    return { path: process.platform === "win32" ? path.toLowerCase() : path, sha256: file.sha256, bytes: file.bytes,
      ...("missing" in file && file.missing === true ? { missing: true } : {}) };
  }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const evidenceVersion = verification.contractHash && verification.artifacts
    ? createHash("sha256").update(JSON.stringify({ contract: verification.contractHash, artifacts: versions(verification.artifacts),
      projectInputs: versions(verification.projectChecks?.configFiles ?? []) })).digest("hex") : undefined;
  return {
    passed: verification.passed,
    ...(!verification.passed && !verification.cancelled && verification.results.some(result => !result.passed && result.checkId) ? {
      ifACheckIsWrong: "Fix the implementation when the check is right. When the check itself is wrong (selector, expectation), the task owner replaces it with revise_checks and a reason; the old check stays visible. Never weaken correct code to satisfy a wrong check.",
    } : {}),
    ...(evidenceVersion ? { evidenceVersion } : {}),
    ...(verification.cancelled ? { cancelled: true } : {}),
    checksPassed: verification.checksPassed ?? verification.results.every(result => result.passed),
    scope: verificationScope(verification),
    ...(verification.acceptanceCoverage ? { acceptanceCoverage: statusForModel(verification.acceptanceCoverage) } : {}),
    results: verification.results.map(result => {
      if (!result.evidence || typeof result.evidence !== "object" || Array.isArray(result.evidence)) return result;
      const evidence = Object.fromEntries(Object.entries(result.evidence).filter(([key, value]) => {
        if (key === "command" && value === result.check.target) return false;
        if (key === "terminationProof" || key === "ms") return false;
        if (["timedOut", "cancelled", "outputTruncated"].includes(key) && value === false) return false;
        return !["stdout", "stderr", "terminationError"].includes(key) || value !== "";
      }));
      // A browser observation's detail is the result's own detail: said once, so a failed assertion is not reported twice.
      if (evidence.assertion && typeof evidence.assertion === "object") {
        const { detail: _said, ...seen } = evidence.assertion as Record<string, unknown>;
        evidence.assertion = seen;
      }
      if (evidence.lineBreakMismatch && !result.passed && result.checkId && !verification.cancelled) {
        const { target, expected } = result.check;
        if (expected && expected.length <= 1024) return { ...result, evidence,
          reviseIfLineBreaksIntended: { checks: [{ check: result.checkId, reason: "The expectation encoded line breaks as literal text.",
            kind: "file_contains", target, expected: expected.replaceAll("\\n", "\n") }] } };
      }
      return { ...result, evidence };
    }),
    ...(verification.projectChecks ? { projectChecks: { notes: verification.projectChecks.notes } } : {}),
  };
}

/** Checks run in code. The model cannot set their outcome to "passed". */
export async function verifyTask(conversationId: string, root: string, signal?: AbortSignal, emit?: Emit, runId?: string, prepared?: VerificationPlan): Promise<Verification> {
  const plan = prepared ?? prepareVerificationPlan(conversationId, root, runId);
  const contract = plan.contract;
  let commandIssues: Awaited<ReturnType<typeof acceptanceCommandSyntax>>;
  try {
    signal?.throwIfAborted();
    assertReviewRecoveryVerification(plan);
    if (!contract && !hasVerifiableArtifacts(conversationId, runId) && !artifactScopeAcknowledged(runId)) throw new Error(NO_ACCEPTANCE_CHECKS);
    assertProjectCheckInputs(plan.projectChecks, root);
    if (plan.contractHash !== contractDigest(conversationId)) throw new Error("Acceptance criteria changed after verification was prepared. Prepare a new verification.");
    if (JSON.stringify(plan.versions) !== JSON.stringify(htmlVersionEvidence(conversationId, root, runId))) throw new Error("The HTML version changed after verification was prepared. Prepare a new verification.");
    // The fixed syntax parser never invokes the candidate commands. No task
    // check has started yet, so refusal here cannot leave a workspace writer.
    commandIssues = await acceptanceCommandSyntax(contract ? activeChecks(contract) : [], signal, root);
  } catch (error) { throw notStarted(error); }
  const results: CheckResult[] = [];
  if (unresolvedArtifactScope(runId)) results.push({ check: { kind: "file_exists", target: ".", description: "Declared output scope" }, passed: false,
    detail: "A command or MCP action did not declare its file outputs. Call verify_task with outputs listing its deliverables, or [] if it produced no files. Do not repeat the action.",
    evidence: { outputScopeUnspecified: true } });
  for (const detail of plan.versions.issues) results.push({ check: { kind: "file_exists", target: ".", description: "HTML version creation evidence" }, passed: false, detail, evidence: { htmlVersionReviewRequired: true } });
  const paths = plan.paths, contractHash = plan.contractHash;
  // At check boundaries all awaited adapters have returned. Preserve their
  // actual cancellation/termination evidence instead of turning a settled
  // command into an unknown action by throwing the run's AbortError here.
  // In-flight exceptions still propagate; they have no returned settlement.
  const stopped = (): Verification => {
    const verification: Verification = { passed: false, checksPassed: false, cancelled: true, checkedAt: Date.now(), contractHash, artifacts: [],
      results: [...results, { check: { kind: "file_exists", target: ".", description: "Verification interrupted" }, passed: false,
        detail: "Stopped before verification finished. Remaining checks were not run; no completion or artifact freshness is claimed.", evidence: { cancelled: true, notRun: true } }] };
    saveVerification(conversationId, verification);
    return verification;
  };
  const browserResults = new Map<string, HtmlRuntimeResult>();
  let unsettledCommand = false;
  const notRun = (check: CheckResult["check"]): CheckResult => ({ check, passed: false,
    detail: "Not run: a previous command's local termination was not confirmed. Its process identity and write reservation must be retained.",
    evidence: { notRun: true, localTerminationUnconfirmed: true } });
  let initialArtifacts: string;
  try { initialArtifacts = JSON.stringify(artifactManifest(paths, root)); }
  catch { initialArtifacts = "missing-or-unreadable"; }
  // An HTML deliverable saved under a new version filename: a saved command or project script has no binding to the new file.
  const redirected = plan.versions.bindings.length > 0 || plan.versions.issues.length > 0;
  const checks = contract ? activeChecks(contract) : [];
  const browserBatches = browserCheckBatches(checks, check => uniqueArtifactPaths([htmlVerificationTarget(check.target, root, plan.versions)], root)[0]);
  for (const [index, check] of checks.entries()) {
    if (signal?.aborted) return stopped();
    const stage = `acceptance-${check.id}`;
    if (unsettledCommand) {
      const result = { ...notRun(check), checkId: check.id }; results.push(result);
      emit?.({ type: "stage", id: stage, label: check.description, detail: result.detail, icon: "chart", state: "error" });
      continue;
    }
    emit?.({ type: "stage", id: stage, label: check.description, icon: "chart", state: "active" });
    if (signal?.aborted) return stopped();
    let passed = false, detail = "";
    let evidence: unknown;
    try {
      if (check.kind === "source_read") {
        const result = await sourceReadEvidence(check, root, runId, signal);
        passed = result.passed; detail = result.detail; evidence = result.evidence;
      } else if (check.kind === "command") {
        const issue = commandIssues.find(problem => problem.checkIndex === index);
        if (redirected) {
          evidence = { htmlVersionReviewRequired: true, versions: plan.versions.bindings };
          detail = HTML_VERSION_COMMAND_BLOCKER;
        } else if (issue) {
          evidence = { invalidAcceptanceCommand: issue };
          detail = `Saved command was not run: ${issue.message}. Replace the check with revise_checks.`;
        } else {
          const outcome = await runWorkspaceCommand(check.target, 120000, root, signal);
          const wantedExit = check.exitCode ?? 0;
          passed = outcome.exitCode === wantedExit && !outcome.timedOut && !outcome.cancelled && !outcome.terminationError;
          if (check.expected) passed &&= outcome.stdout.includes(check.expected);
          evidence = { ...outcome, stdout: excerpt(outcome.stdout, 6000), stderr: excerpt(outcome.stderr, 6000) };
          detail = outcome.terminationError || `Exit ${outcome.exitCode}${wantedExit ? ` (expected ${wantedExit})` : ""}${outcome.timedOut ? "; timed out" : ""}${outcome.cancelled ? "; stopped" : ""}`
            + (check.expected && !outcome.stdout.includes(check.expected) ? "; expected output not found" : "")
            + (passed ? "" : missingScriptNote(check.target, root));
          unsettledCommand = Boolean(outcome.terminationError);
        }
      } else if (check.kind === "file_exists" || check.kind === "file_absent") {
        const actualTarget = htmlVerificationTarget(check.target, root, plan.versions);
        const target = resolveInside(actualTarget, root);
        const exists = existsSync(target) && statSync(target).isFile();
        passed = check.kind === "file_exists" ? exists : !existsSync(target);
        evidence = { path: actualTarget, ...(actualTarget !== check.target ? { declaredTarget: check.target } : {}), exists };
        detail = check.kind === "file_exists" ? (exists ? "File exists" : "File is missing") : (passed ? "Path does not exist, as required" : "Path exists but must not");
      } else if (check.kind === "file_contains" || check.kind === "file_not_contains") {
        if (!check.expected) throw new Error(`${check.kind} needs a non-empty expected string.`);
        const actualTarget = htmlVerificationTarget(check.target, root, plan.versions);
        const file = readWorkspaceFile(actualTarget, root);
        const found = file.content.includes(check.expected);
        passed = check.kind === "file_contains" ? found : !found;
        // Diagnose double escaping without changing either the assertion or its result.
        const mismatch = check.kind === "file_contains" && !found && check.expected.includes("\\n")
          && file.content.includes(check.expected.replaceAll("\\n", "\n"));
        evidence = { path: file.path, ...(actualTarget !== check.target ? { declaredTarget: check.target } : {}),
          sha256: file.sha256, expected: check.expected, ...(mismatch ? { lineBreakMismatch: true } : {}) };
        detail = mismatch ? "Expected text uses literal backslash-n where the file has line breaks. Confirm the intended format before revising this check."
          : check.kind === "file_contains" ? (found ? "Expected text found" : "Expected text is missing")
          : (found ? "Forbidden text is present" : "Text is absent, as required");
      } else if (check.kind === "file_unchanged") {
        const current = pathDigest(check.target, root);
        passed = Boolean(check.baseline) && current === check.baseline;
        evidence = { path: check.target, baseline: check.baseline ?? null, current };
        detail = !check.baseline ? "No baseline was recorded for this check"
          : passed ? "Unchanged since the check was added" : current === "absent" ? "The path was removed" : "The content changed since the check was added";
      } else if (check.kind === "browser") {
        const batch = browserBatches.get(check.id)!;
        const verifier = htmlVerifier();
        if (!verifier) throw new Error("Browser acceptance checks require the desktop browser verifier; syntax checks cannot prove this behavior.");
        let runtime = browserResults.get(batch.key);
        if (!runtime) {
          runtime = await verifier({ file: resolveInside(batch.page, root), root, assertions: batch.checks.map(browserAssertion),
            ...(check.steps?.length ? { steps: check.steps } : {}) }, signal);
          browserResults.set(batch.key, runtime);
        }
        const observed = runtime.assertions?.[batch.checks.indexOf(check)];
        const stepsDone = !check.steps?.length || runtime.completedSteps === check.steps.length;
        // Each assertion is judged on its own. Console errors and failed loads are reported once, by the
        // page's own artifact check or an explicit no_console_errors assertion, not appended to every result.
        passed = !runtime.cancelled && stepsDone && observed?.passed === true;
        // No observation: the page's own account says why (a timeout names the phase it reached), not only that nothing came.
        const unobserved = stepsDone && runtime.errors?.length ? `: ${runtime.errors.slice(0, 2).join("; ").slice(0, 600)}` : ".";
        detail = observed?.detail ?? `The browser did not return evidence for this assertion${unobserved}`;
        if (!stepsDone) detail += `; setup stopped after ${runtime.completedSteps ?? 0}/${check.steps!.length} steps: ${(runtime.errors ?? []).slice(0, 2).join("; ").slice(0, 600)}`;
        if (passed && observed?.heldBeforeSteps) detail += `; ${HELD_BEFORE_STEPS}`;
        evidence = { path: batch.page, ...(batch.page !== check.target ? { declaredTarget: check.target } : {}), assertion: observed ?? null,
          ...(runtime.cancelled ? { cancelled: true, terminationProof: runtime.terminationProof } : {}),
          execution: { mode: check.steps?.length ? "isolated_scenario" : "fresh_page", setupActions: runtime.completedSteps ?? 0, interactiveSessionReused: false },
          pageErrors: runtime.pageErrors ?? [], blockedRequests: runtime.blockedRequests ?? 0, externalRequests: runtime.externalRequests ?? [] };
      } else {
        const pages = listMessages(conversationId).filter(row => row.role === "tool" && row.name === "fetch_page" && row.state === "done").map(row => {
          try { return JSON.parse(splitHandle(row.content).content); } catch { return null; }
        }).filter(page => page && !page.error && typeof page.url === "string" && typeof page.text === "string"
          && page.text.trim() && (page.url === check.target || sameSourceDocument(page.url, check.target)));
        const source = pages.reverse().find(page => !sourcePageIssue(page));
        const issue = pages.map(page => sourcePageIssue(page)).find(Boolean);
        passed = Boolean(source); evidence = source ? { url: source.url, title: source.title,
          ...(source.url !== check.target ? { requestedUrl: check.target } : {}) } : { url: check.target, ...(issue ? { issue: issue.code } : {}) };
        detail = passed ? "Source was fetched and its text is archived" : issue?.message ?? "No successful page read for this URL or its supported document equivalent";
      }
    } catch (error) { signal?.throwIfAborted(); detail = error instanceof Error ? error.message : String(error); evidence = { error: detail }; }
    results.push({ checkId: check.id, check, passed, detail, evidence });
    emit?.({ type: "stage", id: stage, label: check.description, detail, icon: "chart", state: passed ? "done" : "error" });
  }
  if (signal?.aborted) return stopped();
  // Generated syntax checks target the actual paths above. Arbitrary project
  // scripts have no such binding and cannot certify a renamed deliverable.
  const projectPlan = redirected ? { ...plan.projectChecks, checks: plan.projectChecks.checks.filter(item => item.kind === "syntax") } : plan.projectChecks;
  // One verify_task owns one process identity. Never replace an unresolved
  // command's identity with a later checker, even if that later checker exits.
  const project = unsettledCommand ? { results: [] as CheckResult[], notes: [...projectPlan.notes] }
    : await runProjectChecks(projectPlan, root, signal, emit);
  unsettledCommand ||= project.results.some(result => Boolean((result.evidence as { terminationError?: string } | undefined)?.terminationError));
  if (unsettledCommand) {
    for (const item of projectPlan.checks) if (!project.results.some(result => result.check === item.check)) project.results.push(notRun(item.check));
    project.notes.push("Remaining checks were not run because local command termination is unconfirmed. No passing completion or artifact freshness is claimed.");
  }
  if (!contract && !paths.length && artifactScopeAcknowledged(runId)) project.notes.push("No file deliverables were declared. No acceptance or artifact checks ran; this records output scope only, not verification of semantic requirements.");
  results.push(...project.results);
  if (signal?.aborted) return stopped();
  try { if (!unsettledCommand) assertProjectCheckInputs(plan.projectChecks, root); }
  catch (error) { results.push({ check: { kind: "file_exists", target: ".", description: "Stable source and project configuration" }, passed: false,
    detail: String(error), evidence: { sourceChangedDuringChecks: true } }); }
  if (redirected) for (const item of plan.projectChecks.checks.filter(item => item.kind === "project")) results.push({ check: item.check, passed: false, detail: HTML_VERSION_COMMAND_BLOCKER, evidence: { htmlVersionReviewRequired: true, versions: plan.versions.bindings } });
  let artifacts: Verification["artifacts"] = [];
  if (unsettledCommand) {
    for (const path of paths) results.push(notRun({ kind: "file_exists", target: path, description: `Independent artifact check: ${path}` }));
    results.push(notRun({ kind: "file_exists", target: ".", description: "Stable artifact evidence" }));
  } else try {
    const before = artifactManifest(paths, root);
    results.push(...await independentArtifactChecks(plan.independentPaths, root, signal, browserResults));
    if (signal?.aborted) return stopped();
    artifacts = artifactManifest(paths, root);
    if (initialArtifacts !== JSON.stringify(artifacts) || JSON.stringify(before) !== JSON.stringify(artifacts) || contractHash !== contractDigest(conversationId)
      || JSON.stringify(plan.versions) !== JSON.stringify(htmlVersionEvidence(conversationId, root, runId))) throw new Error("Artifacts, version targets or criteria changed during verification. Verify the current version again.");
  } catch (error) {
    signal?.throwIfAborted();
    // A deliverable that no longer exists: say which one and both ways out, not a raw ENOENT.
    const exists = (path: string) => { try { return existsSync(resolveInside(path, root)); } catch { return true; } };
    const gone = (error as NodeJS.ErrnoException)?.code === "ENOENT" ? paths.find(path => !exists(path)) : undefined;
    results.push({ check: { kind: "file_exists", target: gone ?? ".", description: "Stable artifact evidence" }, passed: false, evidence: {},
      detail: gone ? `${gone} was written earlier in this task and no longer exists. Create it again, or, if it was removed or renamed on purpose, `
        + "record that with a file_absent check (revise_checks)." : String(error) });
  }
  // What this result depends on. Inputs that cannot be read leave it out, and the result is then never taken for current.
  let inputs: string | undefined;
  try { inputs = await verificationInputsDigest(plan, conversationId, root, runId, signal); } catch { /* No digest. */ }
  if (signal?.aborted) return stopped();
  const checksPassed = results.every(result => result.passed);
  const acceptanceCoverage = taskAcceptanceCoverage(conversationId, results, projectCoverageResults(project.results, projectPlan), runId);
  const verification: Verification = { passed: checksPassed && (!acceptanceCoverage || acceptanceCoverage.complete), checksPassed,
    ...(acceptanceCoverage ? { acceptanceCoverage } : {}), results, checkedAt: Date.now(), contractHash, artifacts, ...(inputs ? { inputs } : {}),
    ...(plan.projectChecks.inputs.length || project.notes.length ? { projectChecks: { notes: project.notes, configFiles: plan.projectChecks.inputs } } : {}) };
  try { retainVerificationEvidence(conversationId, root, verification); }
  catch (error) { verification.passed = false; verification.checksPassed = false; verification.results.push({ check: { kind: "file_exists", target: ".", description: "Retain evidence" }, passed: false, detail: String(error), evidence: {} }); }
  saveVerification(conversationId, verification);
  recordCoordinatorVerification(runId, verification);
  return verification;
}

type BrowserBatch = { key: string; page: string; checks: ContractCheck[] };

/**
 * Browser checks that open the same page with the same setup steps share one page load. The verifier observes at
 * most MAX_ASSERTIONS_PER_LOAD assertions per load, so larger groups are split into several loads instead of failing as a whole.
 */
function browserCheckBatches(checks: ContractCheck[], pageOf: (check: ContractCheck) => string): Map<string, BrowserBatch> {
  const groups = new Map<string, { page: string; checks: ContractCheck[] }>();
  for (const check of checks.filter(item => item.kind === "browser")) {
    const page = pageOf(check), scenario = JSON.stringify(check.steps ?? []);
    const key = check.steps?.length ? `${page}\n${scenario}` : page;
    const group = groups.get(key) ?? { page, checks: [] };
    group.checks.push(check);
    groups.set(key, group);
  }
  const batches = new Map<string, BrowserBatch>();
  for (const [key, group] of groups) {
    for (let start = 0; start < group.checks.length; start += MAX_ASSERTIONS_PER_LOAD) {
      // The first batch keeps the plain key: the page's independent artifact check reuses that load.
      const batch = { key: start ? `${key}#${start / MAX_ASSERTIONS_PER_LOAD}` : key, page: group.page,
        checks: group.checks.slice(start, start + MAX_ASSERTIONS_PER_LOAD) };
      for (const check of batch.checks) batches.set(check.id, batch);
    }
  }
  return batches;
}

/** A command check that runs a workspace script fails when the script was deleted; say so instead of only "exit 1". */
function missingScriptNote(command: string, root: string): string {
  const scripts = [...command.matchAll(/(?:^|[\s"'])([\w./\-]+\.(?:ps1|py|js|mjs|cjs|ts|sh|bat|cmd))(?=$|[\s"'])/gi)].map(match => match[1]);
  const missing = scripts.filter(script => {
    try { return !existsSync(resolveInside(script, root)); } catch { return false; }
  });
  return missing.length ? `; the script ${missing.join(", ")} it runs does not exist in the workspace (keep files that a check runs)` : "";
}
