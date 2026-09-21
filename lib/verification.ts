import { statSync } from "node:fs";
import { getAgentState, listMessages, saveVerification } from "./db";
import { splitHandle } from "./observations";
import { readWorkspaceFile, resolveInside, runWorkspaceCommand } from "./workspace";
import { excerpt } from "./limits";
import type { CheckResult, Emit, Verification } from "./types";

/** Checks run in code. The model cannot set their outcome to "passed". */
export async function verifyTask(conversationId: string, root: string, signal?: AbortSignal, emit?: Emit): Promise<Verification> {
  const contract = getAgentState(conversationId).contract;
  if (!contract?.checks.length) throw new Error("No acceptance checks are defined. Set a task contract with concrete checks first.");
  const results: CheckResult[] = [];
  for (const [index, check] of contract.checks.entries()) {
    signal?.throwIfAborted();
    const id = `acceptance-${index}`;
    emit?.({ type: "stage", id, label: check.description, icon: "chart", state: "active" });
    let passed = false, detail = "";
    let evidence: unknown;
    try {
      if (check.kind === "command") {
        const outcome = await runWorkspaceCommand(check.target, 120000, root, signal);
        passed = outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled && !outcome.terminationError;
        if (check.expected) passed &&= outcome.stdout.includes(check.expected);
        evidence = { ...outcome, stdout: excerpt(outcome.stdout, 6000), stderr: excerpt(outcome.stderr, 6000) };
        detail = outcome.terminationError || `Exit ${outcome.exitCode}${outcome.timedOut ? "; timed out" : ""}${outcome.cancelled ? "; stopped" : ""}`;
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
        const source = listMessages(conversationId).filter(row => row.name === "fetch_page" && row.state === "done").map(row => {
          try { return JSON.parse(splitHandle(row.content).content); } catch { return null; }
        }).find(page => page?.url === check.target && page.text?.length);
        passed = Boolean(source); evidence = source ? { url: source.url, title: source.title } : { url: check.target };
        detail = passed ? "Source was fetched and its text is archived" : "No successful page read for this exact URL";
      }
    } catch (error) { signal?.throwIfAborted(); detail = error instanceof Error ? error.message : String(error); evidence = { error: detail }; }
    results.push({ check, passed, detail, evidence });
    emit?.({ type: "stage", id, label: check.description, detail, icon: "chart", state: passed ? "done" : "error" });
  }
  signal?.throwIfAborted();
  const verification = { passed: results.every(result => result.passed), results, checkedAt: Date.now() };
  saveVerification(conversationId, verification);
  return verification;
}
