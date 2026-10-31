import { statSync } from "node:fs";
import { getAgentState, listMessages, listRuns, saveVerification } from "./db";
import { splitHandle } from "./observations";
import { readWorkspaceFile, resolveInside, runWorkspaceCommand } from "./workspace";
import { excerpt } from "./limits";
import type { CheckResult, Emit, Verification } from "./types";
import { artifactPaths, artifactManifest, contractDigest, independentArtifactChecks, retainVerificationEvidence, hasVerifiableArtifacts } from "./artifactVerification";
import { assertProjectCheckInputs, planProjectChecks, projectChecksAfterRemovals, runProjectChecks } from "./projectChecks";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { sourcePageIssue } from "./sourcePageQuality";
import { sameSourceDocument } from "./sourceUrlIdentity";
import { NO_ACCEPTANCE_CHECKS, notStarted } from "./failures";
import { htmlVersionEvidence, htmlVerificationTarget, HTML_VERSION_COMMAND_BLOCKER } from "./htmlVersionVerification";
import { codingTask } from "./codingOrchestrationState";
import { coordinatorProjectChecks } from "./codingVerification";
import { assertCodingChecks } from "./codingCapabilities";
import { artifactRemovals, assertArtifactRemovals, artifactScopeAcknowledged, missingArtifactRemovalHint, unresolvedArtifactScope } from "./artifactRegistry";
import { uniqueArtifactPaths } from "./artifactPaths";
import { browserAssertion, htmlVerifier, isBrowserUrl, validateBrowserChecks, type HtmlRuntimeResult } from "./browserAcceptance";
import { browserBlockedOrigins } from "./browserOrigins";
import { servedVerificationUrl } from "../electron/browser-policy.js";
import { assertReviewRecoveryVerification } from "./reviewRecoveryScope";

/** Freeze discovery before the approval dialog; execution never substitutes a newly discovered command. */
export function prepareVerificationPlan(conversationId: string, root: string, runId?: string) {
  const contract = structuredClone(getAgentState(conversationId).contract);
  const coordinator = codingTask(runId);
  if (coordinator) assertCodingChecks(contract?.checks ?? []);
  const versions = htmlVersionEvidence(conversationId, root, runId);
  const paths = uniqueArtifactPaths(artifactPaths(conversationId, runId).map(path => htmlVerificationTarget(path, root, versions)), root);
  const removedArtifacts = artifactRemovals(runId ?? listRuns(conversationId).at(-1)?.id);
  const projectChecks = coordinator ? coordinatorProjectChecks(runId!) : planProjectChecks(paths, root,
    (contract?.checks ?? []).filter(check => check.kind === "command").map(check => check.target));
  return { contract, paths, versions, removedArtifacts, contractHash: contractDigest(conversationId), projectChecks: projectChecksAfterRemovals(projectChecks, removedArtifacts.map(removal => removal.path)) };
}
export type VerificationPlan = ReturnType<typeof prepareVerificationPlan>;

/** Freshness hashes and process bookkeeping stay in the persisted receipt, not the model's context.
 * Keep every check, actual command, nonempty output and error so the agent can repair failures. */
export function verificationForModel(verification: Verification) {
  return {
    passed: verification.passed,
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
    ...(verification.removedArtifacts?.length ? { removedArtifacts: verification.removedArtifacts } : {}),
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
    if (!contract?.checks.length && !hasVerifiableArtifacts(conversationId, runId) && !artifactScopeAcknowledged(runId)) throw new Error(NO_ACCEPTANCE_CHECKS);
    assertProjectCheckInputs(plan.projectChecks, root);
    if (plan.contractHash !== contractDigest(conversationId)) throw new Error("Acceptance criteria changed after verification was prepared. Prepare a new verification.");
    if (JSON.stringify(plan.removedArtifacts) !== JSON.stringify(artifactRemovals(runId ?? listRuns(conversationId).at(-1)?.id))) throw new Error("Recorded cleanup changed after verification was prepared. Prepare a new verification.");
    if (JSON.stringify(plan.versions) !== JSON.stringify(htmlVersionEvidence(conversationId, root, runId))) throw new Error("The HTML version changed after verification was prepared. Prepare a new verification.");
    // The fixed syntax parser never invokes the candidate commands. No task
    // check has started yet, so refusal here cannot leave a workspace writer.
    commandIssues = await acceptanceCommandSyntax(contract?.checks ?? [], signal, root);
  } catch (error) { throw notStarted(error); }
  const results: CheckResult[] = [];
  if (plan.removedArtifacts.length) {
    let passed = true, detail = "Recorded temporary outputs remain absent; prior hashes and cleanup reasons are retained.";
    try { assertArtifactRemovals(plan.removedArtifacts, root); }
    catch (error) { passed = false; detail = String(error); }
    results.push({ check: { kind: "file_exists", target: ".", description: "Recorded output removals" }, passed, detail, evidence: { removedArtifacts: plan.removedArtifacts } });
  }
  if (unresolvedArtifactScope(runId)) results.push({ check: { kind: "file_exists", target: ".", description: "Declared output scope" }, passed: false,
    detail: "A command or MCP action did not declare its file outputs. Call verify_task with outputs listing its deliverables, or [] if it produced no files. Do not repeat the action.",
    evidence: { outputScopeUnspecified: true } });
  for (const detail of plan.versions.issues) results.push({ check: { kind: "file_exists", target: ".", description: "HTML version creation evidence" }, passed: false, detail, evidence: { htmlVersionReviewRequired: true } });
  const paths = plan.paths, contractHash = plan.contractHash;
  const browserResults = new Map<string, HtmlRuntimeResult>();
  let initialArtifacts: string;
  try { initialArtifacts = JSON.stringify(artifactManifest(paths, root)); }
  catch { initialArtifacts = "missing-or-unreadable"; }
  for (const [index, check] of (contract?.checks ?? []).entries()) {
    signal?.throwIfAborted();
    const id = `acceptance-${index}`;
    emit?.({ type: "stage", id, label: check.description, icon: "chart", state: "active" });
    let passed = false, detail = "";
    let evidence: unknown;
    try {
      if (check.kind === "command") {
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
        const blockedOrigins = browserBlockedOrigins();
        const resolveBrowserTarget = (target: string) => isBrowserUrl(target) ? servedVerificationUrl(target)
          : uniqueArtifactPaths([htmlVerificationTarget(target, root, plan.versions)], root)[0];
        const actualTarget = resolveBrowserTarget(check.target), served = isBrowserUrl(actualTarget);
        if (served) servedVerificationUrl(actualTarget, blockedOrigins);
        const verifier = htmlVerifier();
        if (!verifier) throw new Error("Browser acceptance checks require the desktop browser verifier; syntax checks cannot prove this behavior.");
        const related = (contract?.checks ?? []).filter(candidate => candidate.kind === "browser"
          && resolveBrowserTarget(candidate.target) === actualTarget && (check.assertion === "flow" ? candidate === check : candidate.assertion !== "flow"));
        // Each interactive scenario gets fresh isolated storage. Static checks
        // still share one load; one flow must never seed another one's result.
        const browserKey = check.assertion === "flow" ? `${actualTarget}\0flow:${index}` : actualTarget;
        let runtime = browserResults.get(browserKey);
        if (!runtime) {
          runtime = await verifier({ ...(served ? { url: actualTarget, blockedOrigins } : { file: resolveInside(actualTarget, root) }), root, assertions: related.map(browserAssertion) }, signal);
          browserResults.set(browserKey, runtime);
        }
        const observed = runtime.assertions?.[related.indexOf(check)];
        passed = runtime.pagePassed === true && observed?.passed === true;
        detail = observed?.detail ?? "The browser did not return evidence for this assertion.";
        if (!passed && runtime.errors.length) detail += `; ${runtime.errors.join("; ").slice(0, 1000)}`;
        evidence = { ...(served ? { url: actualTarget, coverage: "served-url" } : { path: actualTarget, coverage: "file-preview" }), ...(actualTarget !== check.target ? { declaredTarget: check.target } : {}), assertion: observed ?? null,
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
  signal?.throwIfAborted();
  // Generated syntax checks target the actual paths above. Arbitrary project
  // scripts have no such binding and cannot certify a renamed deliverable.
  const redirected = plan.versions.bindings.length > 0 || plan.versions.issues.length > 0;
  const project = await runProjectChecks(redirected ? { ...plan.projectChecks, checks: plan.projectChecks.checks.filter(item => item.kind === "syntax") } : plan.projectChecks, root, signal, emit);
  if (!contract?.checks.length && !paths.length && artifactScopeAcknowledged(runId)) project.notes.push("No file deliverables were declared. No acceptance or artifact checks ran; this records output scope only, not verification of semantic requirements.");
  results.push(...project.results);
  try { assertProjectCheckInputs(plan.projectChecks, root); }
  catch (error) { results.push({ check: { kind: "file_exists", target: ".", description: "Stable source and project configuration" }, passed: false,
    detail: String(error), evidence: { sourceChangedDuringChecks: true } }); }
  if (redirected) for (const item of plan.projectChecks.checks.filter(item => item.kind === "project")) results.push({ check: item.check, passed: false, detail: HTML_VERSION_COMMAND_BLOCKER, evidence: { htmlVersionReviewRequired: true, versions: plan.versions.bindings } });
  let artifacts: Verification["artifacts"] = [];
  try {
    const before = artifactManifest(paths, root);
    results.push(...await independentArtifactChecks(paths, root, signal, browserResults));
    artifacts = artifactManifest(paths, root);
    assertArtifactRemovals(plan.removedArtifacts, root);
    if (initialArtifacts !== JSON.stringify(artifacts) || JSON.stringify(before) !== JSON.stringify(artifacts) || contractHash !== contractDigest(conversationId)
      || JSON.stringify(plan.removedArtifacts) !== JSON.stringify(artifactRemovals(runId ?? listRuns(conversationId).at(-1)?.id))
      || JSON.stringify(plan.versions) !== JSON.stringify(htmlVersionEvidence(conversationId, root, runId))) throw new Error("Artifacts, version targets or criteria changed during verification. Verify the current version again.");
  } catch (error) {
    signal?.throwIfAborted();
    results.push({ check: { kind: "file_exists", target: ".", description: "Stable artifact evidence" }, passed: false, detail: String(error) + missingArtifactRemovalHint(runId, root, paths), evidence: {} });
  }
  const verification: Verification = { passed: results.every(result => result.passed), results, checkedAt: Date.now(), contractHash, artifacts,
    ...(plan.removedArtifacts.length ? { removedArtifacts: plan.removedArtifacts } : {}),
    ...(plan.projectChecks.inputs.length || project.notes.length ? { projectChecks: { notes: project.notes, configFiles: plan.projectChecks.inputs } } : {}) };
  try { retainVerificationEvidence(conversationId, root, verification); }
  catch (error) { verification.passed = false; verification.results.push({ check: { kind: "file_exists", target: ".", description: "Retain evidence" }, passed: false, detail: String(error), evidence: {} }); }
  saveVerification(conversationId, verification);
  return verification;
}
