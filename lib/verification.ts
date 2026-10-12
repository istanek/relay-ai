import { statSync } from "node:fs";
import { getAgentState, listMessages, saveVerification } from "./db";
import { splitHandle } from "./observations";
import { readWorkspaceFile, resolveInside, runWorkspaceCommand } from "./workspace";
import { excerpt } from "./limits";
import type { CheckResult, Emit, Verification } from "./types";
import { artifactPaths, artifactManifest, contractDigest, independentArtifactChecks, retainVerificationEvidence, hasVerifiableArtifacts } from "./artifactVerification";
import { assertProjectCheckInputs, planProjectChecks, runProjectChecks } from "./projectChecks";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { sourcePageIssue } from "./sourcePageQuality";
import { sameSourceDocument } from "./sourceUrlIdentity";

/** Freeze discovery before the approval dialog; execution never substitutes a newly discovered command. */
export function prepareVerificationPlan(conversationId: string, root: string, runId?: string) {
  const contract = structuredClone(getAgentState(conversationId).contract);
  const paths = artifactPaths(conversationId, runId);
  return { contract, paths, contractHash: contractDigest(conversationId), projectChecks: planProjectChecks(paths, root,
    (contract?.checks ?? []).filter(check => check.kind === "command").map(check => check.target)) };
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
  };
}

/** Checks run in code. The model cannot set their outcome to "passed". */
export async function verifyTask(conversationId: string, root: string, signal?: AbortSignal, emit?: Emit, runId?: string, prepared?: VerificationPlan): Promise<Verification> {
  const plan = prepared ?? prepareVerificationPlan(conversationId, root, runId);
  const contract = plan.contract;
  if (!contract?.checks.length && !hasVerifiableArtifacts(conversationId, runId)) throw new Error("No acceptance checks are defined. Set a task contract with concrete checks first.");
  assertProjectCheckInputs(plan.projectChecks, root);
  if (plan.contractHash !== contractDigest(conversationId)) throw new Error("Acceptance criteria changed after verification was prepared. Prepare a new verification.");
  // Legacy contracts can predate validation. Report invalid saved commands without executing or rewriting them.
  const commandIssues = await acceptanceCommandSyntax(contract?.checks ?? [], signal, root);
  const results: CheckResult[] = [];
  const paths = plan.paths, contractHash = plan.contractHash;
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
        if (issue) {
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
        const target = resolveInside(check.target, root);
        const info = statSync(target);
        passed = info.isFile(); evidence = { path: check.target, bytes: info.size }; detail = passed ? "File exists" : "Target is not a file";
      } else if (check.kind === "file_contains") {
        if (!check.expected) throw new Error("file_contains needs a non-empty expected string.");
        const file = readWorkspaceFile(check.target, root);
        passed = file.content.includes(check.expected);
        evidence = { path: file.path, sha256: file.sha256, expected: check.expected }; detail = passed ? "Expected text found" : "Expected text is missing";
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
  const project = await runProjectChecks(plan.projectChecks, root, signal, emit);
  results.push(...project.results);
  let artifacts: Verification["artifacts"] = [];
  try {
    const before = artifactManifest(paths, root);
    results.push(...await independentArtifactChecks(paths, root, signal));
    artifacts = artifactManifest(paths, root);
    if (initialArtifacts !== JSON.stringify(artifacts) || JSON.stringify(before) !== JSON.stringify(artifacts) || contractHash !== contractDigest(conversationId)) throw new Error("Artifacts or criteria changed during verification. Verify the current version again.");
  } catch (error) {
    signal?.throwIfAborted();
    results.push({ check: { kind: "file_exists", target: ".", description: "Stable artifact evidence" }, passed: false, detail: String(error), evidence: {} });
  }
  const verification: Verification = { passed: results.every(result => result.passed), results, checkedAt: Date.now(), contractHash, artifacts,
    ...(plan.projectChecks.inputs.length || project.notes.length ? { projectChecks: { notes: project.notes, configFiles: plan.projectChecks.inputs } } : {}) };
  try { retainVerificationEvidence(conversationId, root, verification); }
  catch (error) { verification.passed = false; verification.results.push({ check: { kind: "file_exists", target: ".", description: "Retain evidence" }, passed: false, detail: String(error), evidence: {} }); }
  saveVerification(conversationId, verification);
  return verification;
}
