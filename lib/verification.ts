import { statSync } from "node:fs";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { getAgentState, listMessages, saveVerification } from "./db";
import { splitHandle } from "./observations";
import { readWorkspaceFile, resolveInside, runWorkspaceCommand } from "./workspace";
import { excerpt } from "./limits";
import type { CheckResult, Emit, Verification } from "./types";
import { artifactPaths, artifactManifest, contractDigest, independentArtifactChecks, retainVerificationEvidence, hasVerifiableArtifacts, taskAcceptanceCoverage, projectCoverageResults } from "./artifactVerification";
import { assertProjectCheckInputs, planProjectChecks, runProjectChecks } from "./projectChecks";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { sourcePageIssue } from "./sourcePageQuality";
import { sameSourceDocument } from "./sourceUrlIdentity";
import { NO_ACCEPTANCE_CHECKS, notStarted } from "./failures";
import { htmlVersionEvidence, htmlVerificationTarget, HTML_VERSION_COMMAND_BLOCKER } from "./htmlVersionVerification";
import { codingTask } from "./codingOrchestrationState";
import { coordinatorProjectChecks } from "./codingVerification";
import { assertCodingChecks } from "./codingCapabilities";
import { artifactScopeAcknowledged, unresolvedArtifactScope } from "./artifactRegistry";
import { uniqueArtifactPaths } from "./artifactPaths";
import { browserAssertion, htmlVerifier, validateBrowserChecks, type HtmlRuntimeResult } from "./browserAcceptance";
import { assertReviewRecoveryVerification } from "./reviewRecoveryScope";
import { requiresContractCoverage } from "./contractCoverage";
import { sourceReadEvidence } from "./sourceReadEvidence";
import { verificationScope } from "./verificationScope";

/** Freeze discovery before the approval dialog; execution never substitutes a newly discovered command. */
export function prepareVerificationPlan(conversationId: string, root: string, runId?: string) {
  const contract = structuredClone(getAgentState(conversationId).contract);
  const coordinator = codingTask(runId);
  if (coordinator) assertCodingChecks(contract?.checks ?? []);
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
    (contract?.checks ?? []).filter(check => check.kind === "command").map(check => check.target)) };
}
export type VerificationPlan = ReturnType<typeof prepareVerificationPlan>;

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
    ...(!verification.passed && !verification.cancelled && verification.results.some(r => !r.passed && r.check.kind === "browser" && r.check.assertion) ? {
      selfTestCorrection: 'Fix implementation defects. If the browser self-test is wrong, owner must verify_task then set_task_contract operation="correct_check", correctionReason, finalReviews:[], and ONE exact saved requirement with ONE corrected check (same description). Only an exact text/value selector and expectation, one setup selector with actions/inputs unchanged, or appended missing setup may change. Independent final reviewer for this file is required. Workers return this finding to owner; do not repeat unchanged checks or alter correct code to satisfy a bad test.',
    } : {}),
    ...(evidenceVersion ? { evidenceVersion } : {}),
    ...(verification.cancelled ? { cancelled: true } : {}),
    checksPassed: verification.checksPassed ?? verification.results.every(result => result.passed),
    scope: verificationScope(verification),
    ...(verification.acceptanceCoverage ? { acceptanceCoverage: verification.acceptanceCoverage } : {}),
    results: verification.results.map(result => {
      if (!result.evidence || typeof result.evidence !== "object" || Array.isArray(result.evidence)) return result;
      const evidence = Object.fromEntries(Object.entries(result.evidence).filter(([key, value]) => {
        if (key === "command" && value === result.check.target) return false;
        if (key === "terminationProof" || key === "ms") return false;
        if (["timedOut", "cancelled", "outputTruncated"].includes(key) && value === false) return false;
        return !["stdout", "stderr", "terminationError"].includes(key) || value !== "";
      }));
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
    validateBrowserChecks(contract?.checks ?? []);
    if (!contract?.checks.length && !requiresContractCoverage(contract, false)
      && !hasVerifiableArtifacts(conversationId, runId) && !artifactScopeAcknowledged(runId)) throw new Error(NO_ACCEPTANCE_CHECKS);
    assertProjectCheckInputs(plan.projectChecks, root);
    if (plan.contractHash !== contractDigest(conversationId)) throw new Error("Acceptance criteria changed after verification was prepared. Prepare a new verification.");
    if (JSON.stringify(plan.versions) !== JSON.stringify(htmlVersionEvidence(conversationId, root, runId))) throw new Error("The HTML version changed after verification was prepared. Prepare a new verification.");
    // The fixed syntax parser never invokes the candidate commands. No task
    // check has started yet, so refusal here cannot leave a workspace writer.
    commandIssues = await acceptanceCommandSyntax(contract?.checks ?? [], signal, root);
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
  for (const [index, check] of (contract?.checks ?? []).entries()) {
    if (signal?.aborted) return stopped();
    const id = `acceptance-${index}`;
    if (unsettledCommand) {
      const result = notRun(check); results.push(result);
      emit?.({ type: "stage", id, label: check.description, detail: result.detail, icon: "chart", state: "error" });
      continue;
    }
    emit?.({ type: "stage", id, label: check.description, icon: "chart", state: "active" });
    if (signal?.aborted) return stopped();
    let passed = false, detail = "";
    let evidence: unknown;
    try {
      if (check.kind === "source_read") {
        const result = await sourceReadEvidence(check, root, runId, signal);
        passed = result.passed; detail = result.detail; evidence = result.evidence;
      } else if (check.kind === "command") {
        const issue = commandIssues.find(problem => problem.checkIndex === index);
        if (plan.versions.bindings.length || plan.versions.issues.length) {
          evidence = { htmlVersionReviewRequired: true, versions: plan.versions.bindings };
          detail = HTML_VERSION_COMMAND_BLOCKER;
        } else if (issue) {
          evidence = { invalidAcceptanceCommand: issue };
          detail = `Saved command was not run: ${issue.message}`;
        } else {
          const outcome = await runWorkspaceCommand(check.target, 120000, root, signal);
          passed = outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled && !outcome.terminationError;
          if (check.expected) passed &&= outcome.stdout.includes(check.expected);
          evidence = { ...outcome, stdout: excerpt(outcome.stdout, 6000), stderr: excerpt(outcome.stderr, 6000) };
          detail = outcome.terminationError || `Exit ${outcome.exitCode}${outcome.timedOut ? "; timed out" : ""}${outcome.cancelled ? "; stopped" : ""}`;
          // A scalar measurement is not a passing assertion just because its
          // process exited successfully. If the check itself states an exact
          // count and prints one integer, a mismatch is direct negative
          // evidence even when the model omitted the expected field. This does
          // not infer a pass from prose or replace real executable checks.
          const count = /\b(?:count|rows?|lines?|unique)\b[^\r\n]{0,100}?(?:=|equals?)\s*([0-9][0-9,]*)\b/i.exec(check.description);
          const measured = /^\s*([0-9]+)\s*$/.exec(outcome.stdout);
          const canonicalCount = (value: string) => value.replaceAll(",", "").replace(/^0+(?=\d)/, "");
          if (passed && count && measured && !outcome.outputTruncated && canonicalCount(count[1]) !== canonicalCount(measured[1])) {
            passed = false; detail += `; measured ${measured[1]}, but the check states ${count[1]}`;
          }
          unsettledCommand = Boolean(outcome.terminationError);
        }
      } else if (check.kind === "file_exists") {
        const actualTarget = htmlVerificationTarget(check.target, root, plan.versions);
        const target = resolveInside(actualTarget, root);
        const info = statSync(target);
        passed = info.isFile(); evidence = { path: actualTarget, ...(actualTarget !== check.target ? { declaredTarget: check.target } : {}), bytes: info.size }; detail = passed ? "File exists" : "Target is not a file";
      } else if (check.kind === "file_contains") {
        if (!check.expected) throw new Error("file_contains needs a non-empty expected string.");
        const actualTarget = htmlVerificationTarget(check.target, root, plan.versions);
        const file = readWorkspaceFile(actualTarget, root);
        passed = file.content.includes(check.expected);
        evidence = { path: file.path, ...(actualTarget !== check.target ? { declaredTarget: check.target } : {}), sha256: file.sha256, expected: check.expected }; detail = passed ? "Expected text found" : "Expected text is missing";
      } else if (check.kind === "browser") {
        const actualTarget = uniqueArtifactPaths([htmlVerificationTarget(check.target, root, plan.versions)], root)[0];
        const verifier = htmlVerifier();
        if (!verifier) throw new Error("Browser acceptance checks require the desktop browser verifier; syntax checks cannot prove this behavior.");
        const scenario = JSON.stringify(check.steps ?? []);
        const cacheKey = check.steps?.length ? `${actualTarget}\n${scenario}` : actualTarget;
        const related = (contract?.checks ?? []).filter(candidate => candidate.kind === "browser" && JSON.stringify(candidate.steps ?? []) === scenario
          && uniqueArtifactPaths([htmlVerificationTarget(candidate.target, root, plan.versions)], root)[0] === actualTarget);
        let runtime = browserResults.get(cacheKey);
        if (!runtime) {
          runtime = await verifier({ file: resolveInside(actualTarget, root), root, assertions: related.map(browserAssertion), ...(check.steps?.length ? { steps: check.steps } : {}) }, signal);
          browserResults.set(cacheKey, runtime);
        }
        const observed = runtime.assertions?.[related.indexOf(check)];
        passed = !runtime.cancelled && runtime.pagePassed === true && observed?.passed === true && (!check.steps?.length || runtime.completedSteps === check.steps.length);
        detail = observed?.detail ?? "The browser did not return evidence for this assertion.";
        if (!passed && runtime.errors.length) detail += `; ${runtime.errors.join("; ").slice(0, 1000)}`;
        if (!passed) detail += check.steps?.length ? `; Completed ${runtime.completedSteps ?? 0}/${check.steps.length} declared setup steps in an isolated page.` : "; Checked a fresh page with empty storage and no setup clicks. Earlier interactive browser actions are not reused.";
        evidence = { path: actualTarget, ...(actualTarget !== check.target ? { declaredTarget: check.target } : {}), assertion: observed ?? null,
          ...(runtime.cancelled ? { cancelled: true, terminationProof: runtime.terminationProof } : {}),
          execution: { mode: check.steps?.length ? "isolated_scenario" : "fresh_page", setupActions: runtime.completedSteps ?? 0, interactiveSessionReused: false },
          runtimeErrors: runtime.errors, blockedRequests: runtime.blockedRequests ?? 0, externalRequests: runtime.externalRequests ?? [] };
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
    results.push({ check, passed, detail, evidence });
    emit?.({ type: "stage", id, label: check.description, detail, icon: "chart", state: passed ? "done" : "error" });
  }
  if (signal?.aborted) return stopped();
  // Generated syntax checks target the actual paths above. Arbitrary project
  // scripts have no such binding and cannot certify a renamed deliverable.
  const redirected = plan.versions.bindings.length > 0 || plan.versions.issues.length > 0;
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
  if (!contract?.checks.length && !paths.length && artifactScopeAcknowledged(runId)) project.notes.push("No file deliverables were declared. No acceptance or artifact checks ran; this records output scope only, not verification of semantic requirements.");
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
    results.push({ check: { kind: "file_exists", target: ".", description: "Stable artifact evidence" }, passed: false, detail: String(error), evidence: {} });
  }
  if (signal?.aborted) return stopped();
  const checksPassed = results.every(result => result.passed), acceptanceCoverage = taskAcceptanceCoverage(conversationId, results, runId, projectCoverageResults(project.results, projectPlan));
  const verification: Verification = { passed: checksPassed && (!acceptanceCoverage || acceptanceCoverage.complete), checksPassed,
    ...(acceptanceCoverage ? { acceptanceCoverage } : {}), results, checkedAt: Date.now(), contractHash, artifacts,
    ...(plan.projectChecks.inputs.length || project.notes.length ? { projectChecks: { notes: project.notes, configFiles: plan.projectChecks.inputs } } : {}) };
  try { retainVerificationEvidence(conversationId, root, verification); }
  catch (error) { verification.passed = false; verification.checksPassed = false; verification.results.push({ check: { kind: "file_exists", target: ".", description: "Retain evidence" }, passed: false, detail: String(error), evidence: {} }); }
  saveVerification(conversationId, verification);
  return verification;
}
