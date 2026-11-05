import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { Script } from "node:vm";
import { db, getAgentState, listMessages, listRuns } from "./db";
import { splitHandle } from "./observations";
import { resolveInside } from "./workspace";
import type { CheckResult, Verification } from "./types";
import { isCodeArtifact, planProjectChecks, projectCheckInputsCurrent, type ProjectCheckPlan } from "./projectChecks";
import { codingArtifactPaths, codingTask } from "./codingOrchestrationState";
import { contractCoverage, requiresContractCoverage } from "./contractCoverage";
import { coordinatorProjectChecks } from "./codingVerification";
import { deliverableArtifactPaths, registeredArtifacts, unresolvedArtifactScope } from "./artifactRegistry";
import { uniqueArtifactPaths } from "./artifactPaths";
import { htmlVerifier, type HtmlRuntimeResult } from "./browserAcceptance";
import { sourceReadEvidence } from "./sourceReadEvidence";

export type ArtifactManifest = { path: string; sha256: string; bytes: number }[];
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const contractDigest = (conversationId: string) => digest(JSON.stringify(getAgentState(conversationId).contract));

/** New contracts and legacy coding tasks must account for every requirement.
 * Existing noncoding legacy receipts retain their original scoped semantics. */
export function taskAcceptanceCoverage(conversationId: string, results: readonly CheckResult[], runId?: string, projectResults: readonly CheckResult[] = []) {
  const contract = getAgentState(conversationId).contract;
  if (!requiresContractCoverage(contract, Boolean(codingTask(runId ?? listRuns(conversationId).at(-1)?.id)))) return undefined;
  return contractCoverage(contract, results, projectResults);
}

/** Only checks selected by the harness's trusted current project plan qualify;
 * a matching model-authored description or a syntax pass is not a project test. */
export function projectCoverageResults(results: readonly CheckResult[], plan: ProjectCheckPlan): CheckResult[] {
  const checks = new Set(plan.checks.filter(item => item.kind === "project").map(item => JSON.stringify(item.check)));
  return results.filter(result => checks.has(JSON.stringify(result.check)));
}

/** Scope is explicit check targets and files actually returned by mutation tools.
 * It does not assert that arbitrary commands cannot affect other OS files. */
export function artifactPaths(conversationId: string, runId?: string, includeCheckOnly = true): string[] {
  const state = getAgentState(conversationId), paths = new Set<string>(codingArtifactPaths(runId ?? listRuns(conversationId).at(-1)?.id));
  const registryRun = runId ?? listRuns(conversationId).at(-1)?.id;
  if (registryRun) for (const artifact of registeredArtifacts(registryRun, true)) paths.add(artifact.path);
  const messages = listMessages(conversationId);
  const contractRun = state.contract?.runId;
  const start = contractRun ? messages.find(message => message.run_id === contractRun)?.created ?? 0 : 0;
  const activeRun = runId ?? listRuns(conversationId).at(-1)?.id;
  const attempts = new Set<string>();
  if (!contractRun && activeRun) {
    attempts.add(activeRun);
    for (const row of db().prepare("SELECT run_id FROM task_attempts WHERE task_id=(SELECT task_id FROM task_attempts WHERE run_id=?) AND work_key=?").all(activeRun, conversationId) as { run_id: string }[]) attempts.add(row.run_id);
  }
  for (const row of messages) {
    if (row.role !== "tool" || !["write_file", "edit_file", "generate_image"].includes(row.name)) continue;
    // Include earlier attempts of the same contract, but do not validate unrelated old chats.
    if (start && row.created < start) continue;
    if (!contractRun && activeRun && !attempts.has(row.run_id ?? "")) continue;
    try { const value = JSON.parse(splitHandle(row.content).content); if (typeof value.path === "string") paths.add(value.path); } catch { /* Archived/missing evidence is not invented. */ }
  }
  const deliverables = new Set(deliverableArtifactPaths(registryRun, [...paths]));
  // Contract/review targets are always required, even if wrongly labelled temporary.
  for (const check of state.contract?.checks ?? []) if ((includeCheckOnly && ["file_exists", "file_contains"].includes(check.kind)) || check.kind === "browser") deliverables.add(check.target);
  for (const review of state.contract?.finalReviews ?? []) for (const path of review.paths) deliverables.add(path);
  return uniqueArtifactPaths([...deliverables]);
}

const supportedArtifact = (path: string) => [".json", ".html", ".htm", ".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(extname(path).toLowerCase());
export function hasVerifiableArtifacts(conversationId: string, runId?: string): boolean {
  return unresolvedArtifactScope(runId ?? listRuns(conversationId).at(-1)?.id)
    || artifactPaths(conversationId, runId).some(path => supportedArtifact(path) || isCodeArtifact(path));
}

export function artifactManifest(paths: string[], root: string): ArtifactManifest {
  return uniqueArtifactPaths(paths, root).map(path => {
    const file = resolveInside(path, root), info = statSync(file);
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error(`Cannot verify ${path}: expected a file of at most 64 MiB.`);
    const bytes = readFileSync(file);
    return { path, sha256: digest(bytes), bytes: bytes.length };
  });
}

function verificationSnapshotIsCurrent(conversationId: string, root: string): boolean {
  const state = getAgentState(conversationId), verification = state.verification;
  const runId = listRuns(conversationId).at(-1)?.id;
  if (unresolvedArtifactScope(runId)) return false;
  if (!verification?.passed || !verification.contractHash || !verification.artifacts) return false;
  if (contractDigest(conversationId) !== verification.contractHash) return false;
  if (verification.projectChecks && !projectCheckInputsCurrent(verification.projectChecks.configFiles, root)) return false;
  try {
    let projectResults: CheckResult[] = [];
    if (state.contract?.coverage?.some(item => item.projectChecks?.length)) {
      const plan = codingTask(runId) ? coordinatorProjectChecks(runId!) : planProjectChecks(verification.artifacts.map(file => file.path), root,
        state.contract.checks.filter(check => check.kind === "command").map(check => check.target));
      if (!projectCheckInputsCurrent(plan.inputs, root)) return false;
      projectResults = projectCoverageResults(verification.results, plan);
    }
    // Recompute from criteria and actual results: neither a pre-upgrade pass nor
    // a stored coverage badge can silently bypass current completion evidence.
    const coverage = taskAcceptanceCoverage(conversationId, verification.results, runId, projectResults);
    if (coverage && !coverage.complete) return false;
    return JSON.stringify(artifactManifest(verification.artifacts.map(file => file.path), root)) === JSON.stringify(verification.artifacts);
  }
  catch { return false; }
}

/** Synchronous callers cannot certify a collection without checking its bytes.
 * Completion uses the cancellable async version below; no cached green badge. */
export function verificationIsCurrent(conversationId: string, root: string): boolean {
  return !getAgentState(conversationId).contract?.checks.some(check => check.kind === "source_read") && verificationSnapshotIsCurrent(conversationId, root);
}
export async function verificationWithSourcesIsCurrent(conversationId: string, root: string, signal?: AbortSignal): Promise<boolean> {
  const saved = getAgentState(conversationId).verification;
  if (!verificationSnapshotIsCurrent(conversationId, root)) return false;
  const runId = listRuns(conversationId).at(-1)?.id;
  for (const check of getAgentState(conversationId).contract?.checks.filter(item => item.kind === "source_read") ?? []) {
    const result = saved!.results.find(item => JSON.stringify(item.check) === JSON.stringify(check));
    if (!result?.passed) return false;
    signal?.throwIfAborted();
    const current = await sourceReadEvidence(result.check, root, runId, signal);
    if (!current.passed || (current.evidence as { sourceVersion?: string }).sourceVersion !== (result.evidence as { sourceVersion?: string } | null)?.sourceVersion) return false;
  }
  signal?.throwIfAborted();
  return getAgentState(conversationId).verification?.checkedAt === saved!.checkedAt && verificationSnapshotIsCurrent(conversationId, root);
}

/** Where a passing page loaded public subresources from (CDN scripts, fonts), so the detail says it needed the network. */
function externalDetail(requests: string[] | undefined): string {
  if (!requests?.length) return "";
  const origins = [...new Set(requests.map(item => { try { return new URL(item).origin; } catch { return item; } }))];
  return `; loaded ${requests.length} external resource${requests.length === 1 ? "" : "s"} from ${origins.slice(0, 3).join(", ")}${origins.length > 3 ? ` and ${origins.length - 3} more` : ""}`;
}

/** Parse data and compile scripts without executing generated code in Node. */
export async function independentArtifactChecks(paths: string[], root: string, signal?: AbortSignal, browserResults?: Map<string, HtmlRuntimeResult>): Promise<CheckResult[]> {
  signal?.throwIfAborted();
  const checks: CheckResult[] = [];
  for (const path of uniqueArtifactPaths(paths, root)) {
    if (signal?.aborted) break; // Preserve a returned native teardown receipt; start no next artifact check.
    const ext = extname(path).toLowerCase();
    if (!supportedArtifact(path)) continue;
    let passed = true, detail = "", evidence: Record<string, unknown> = { path };
    try {
      const file = resolveInside(path, root), info = statSync(file);
      if (info.size > 64 * 1024 * 1024) throw new Error("Artifact is too large for the bounded independent check.");
      const bytes = readFileSync(file); evidence.sha256 = digest(bytes);
      if (ext === ".json") { JSON.parse(bytes.toString("utf8")); detail = "JSON parsed successfully"; }
      else if (ext === ".html" || ext === ".htm") {
        const html = bytes.toString("utf8"); let scripts = 0, data = 0;
        for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
          const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[1]);
          const mime = (type?.[1] ?? type?.[2] ?? type?.[3] ?? "").trim().toLowerCase();
          if (["application/json", "application/ld+json", "importmap"].includes(mime)) {
            try { JSON.parse(match[2]); data++; }
            catch (error) {
              const line = html.slice(0, match.index).split("\n").length;
              const id = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(match[1]);
              throw new Error(`${path}: invalid inline JSON${id ? ` in #${id[1] || id[2]}` : ""}, script starts at HTML line ${line}. ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          else if (!["module"].includes(mime) && (!mime || /(?:java|ecma)script/.test(mime))) { new Script(match[2], { filename: path }); scripts++; }
        }
        detail = `Parsed ${data} inline JSON blocks and compiled ${scripts} classic scripts`;
        const verifier = htmlVerifier();
        if (verifier) {
          const runtime = browserResults?.get(path) ?? await verifier({ file, root }, signal); evidence.runtime = runtime;
          // Every failure names its reason: a blocked or failed request is listed in errors, never only counted.
          const reasons = runtime.errors.join("; ") || `${runtime.blockedRequests ?? 0} blocked request(s)`;
          passed = !runtime.cancelled && runtime.passed; detail += passed ? `; isolated browser loaded without JavaScript errors${externalDetail(runtime.externalRequests)}` : `; browser check failed: ${reasons.slice(0, 1200)}`;
        } else { evidence.runtime = "unavailable"; detail += "; browser behavior not checked in this process"; }
        evidence.limit = "Syntax and page-load checks do not prove requested functional behavior; acceptance checks must exercise it.";
      } else {
        const { default: sharp } = await import("sharp");
        const image = sharp(bytes, { limitInputPixels: 40_000_000 });
        const metadata = await image.metadata(); await image.stats();
        evidence.width = metadata.width; evidence.height = metadata.height; detail = "Image decoded successfully";
      }
    } catch (error) { signal?.throwIfAborted(); passed = false; detail = error instanceof Error ? error.message : String(error); }
    checks.push({ check: { kind: "file_exists", target: path, description: `Independent artifact check: ${path}` }, passed, detail, evidence });
  }
  return checks;
}

export function retainVerificationEvidence(conversationId: string, root: string, verification: Verification) {
  const store = db();
  store.exec(`CREATE TABLE IF NOT EXISTS artifact_evidence (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    path TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, content BLOB, created INTEGER NOT NULL);`);
  // Keep immutable bytes for bounded source artifacts, and hashes for large images.
  let retained = 0;
  for (const artifact of verification.artifacts ?? []) {
    let content: Buffer | null = null;
    if (artifact.bytes <= 2 * 1024 * 1024 && retained + artifact.bytes <= 16 * 1024 * 1024) {
      const bytes = readFileSync(resolveInside(artifact.path, root));
      if (digest(bytes) !== artifact.sha256) throw new Error("Artifact changed while retaining verification evidence. Verify again.");
      content = bytes; retained += bytes.length;
    }
    if (!store.prepare("SELECT 1 FROM artifact_evidence WHERE conversation_id=? AND path=? AND sha256=? LIMIT 1").get(conversationId, artifact.path, artifact.sha256)) {
      store.prepare("INSERT INTO artifact_evidence VALUES (?,?,?,?,?,?,?)").run(randomUUID(), conversationId, artifact.path, artifact.sha256, artifact.bytes, content, verification.checkedAt);
    }
  }
}
