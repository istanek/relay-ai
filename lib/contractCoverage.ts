import type { AcceptanceCheck, CheckResult, TaskContract } from "./types";

export type AcceptanceCoverage = { acceptanceIndex: number; kind: "behavior" | "artifact" | "source"; checkIndexes: number[]; projectChecks?: string[] };
export type ContractCoverage = {
  version: 1 | null; complete: boolean; errors: string[];
  requirements: { acceptanceIndex: number; requirement: string; kind?: AcceptanceCoverage["kind"]; checkIndexes: number[]; projectChecks: string[];
    status: "covered" | "failed" | "unverified"; detail: string; limitation?: "source_read_collection_unsupported" }[];
};

/** Old non-coding histories keep their prior semantics. Newly declared mappings
 * and coding tasks must prove coverage; loading history never invents a mapping. */
export const requiresContractCoverage = (contract: TaskContract | null | undefined, coding: boolean) => Boolean(contract && (coding || contract.coverageVersion !== undefined || contract.coverage !== undefined));

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export const VERIFICATION_EXTENSION_GUIDANCE = 'As owner, call set_task_contract with operation: "extend_verification" and requirements entries containing exact saved requirement text, its kind, and nested additional checks or projectChecks. No numeric indices. The server preserves the goal and all existing checks. For a legacy contract without a valid map, define once preserving all original fields/checks and mapping each requirement. Do not delegate registration to a worker; then run verify_task.';

/** An owner adds evidence without reconstructing the frozen task in model output.
 * The normal coverage, permission and durable contract checks still apply.
 * Repeated additions reuse existing checks/links instead of manufacturing a new
 * contract version (and false progress) on every retry. */
export function extendContractVerification(previous: TaskContract, additions: Pick<TaskContract, "checks" | "coverage" | "coverageVersion" | "finalReviews">): TaskContract {
  assertContractCoverage(previous);
  if (additions.coverageVersion !== 1 || !Array.isArray(additions.checks) || !Array.isArray(additions.coverage))
    throw new Error("Verification extension requires checks, coverageVersion: 1 and coverage additions.");
  const next = structuredClone(previous), indexes = additions.checks.map(check => {
    const existing = next.checks.findIndex(item => same(item, check));
    if (existing !== -1) return existing;
    next.checks.push(structuredClone(check));
    return next.checks.length - 1;
  });
  const seen = new Set<number>();
  for (const addition of additions.coverage) {
    const entry = next.coverage!.find(item => item.acceptanceIndex === addition.acceptanceIndex);
    if (!entry || seen.has(addition.acceptanceIndex)) throw new Error("Coverage additions must identify distinct existing acceptance indexes.");
    seen.add(addition.acceptanceIndex);
    if (entry.kind !== addition.kind) throw new Error("Verification extension cannot change an existing coverage kind.");
    if (!Array.isArray(addition.checkIndexes) || new Set(addition.checkIndexes).size !== addition.checkIndexes.length
      || addition.checkIndexes.some(index => !Number.isInteger(index) || index < 0 || index >= indexes.length))
      throw new Error(`Extension checkIndexes ${JSON.stringify(addition.checkIndexes)} must identify distinct checks supplied in this call (zero-based), range 0..${indexes.length - 1}. Prefer requirements with nested checks to avoid indices.`);
    entry.checkIndexes = [...new Set([...entry.checkIndexes, ...addition.checkIndexes.map(index => indexes[index])])];
    if (addition.projectChecks !== undefined) {
      if (!Array.isArray(addition.projectChecks) || new Set(addition.projectChecks).size !== addition.projectChecks.length)
        throw new Error("Extension projectChecks must contain distinct existing pinned project names.");
      if (addition.projectChecks.length) entry.projectChecks = [...new Set([...(entry.projectChecks ?? []), ...addition.projectChecks])];
    }
  }
  for (const review of additions.finalReviews ?? []) {
    const existing = next.finalReviews?.find(item => item.botId === review.botId);
    if (existing) existing.paths = [...new Set([...existing.paths, ...review.paths].map(path => path.replaceAll("\\", "/")))];
    else (next.finalReviews ??= []).push(structuredClone(review));
  }
  assertContractCoverage(next);
  return next;
}

function supports(kind: AcceptanceCoverage["kind"], check: AcceptanceCheck): boolean {
  if (kind === "source") return check.kind === "source_url";
  if (kind === "artifact") return ["file_exists", "file_contains", "command", "browser"].includes(check.kind);
  return check.kind === "source_read" || check.kind === "command" || check.kind === "browser" && Boolean(check.assertion
    && (check.steps?.length || check.assertion === "images_loaded" || check.assertion === "webgl_rendered"));
}

/** Validates declared links, not the meaning or exhaustiveness of natural-language
 * requirements. With results, only recorded checks can satisfy those links. No
 * agent-supplied pass flag or independent file-presence check supplies coverage. */
export function contractCoverage(contract: TaskContract | null | undefined, results?: readonly CheckResult[], projectResults: readonly CheckResult[] = []): ContractCoverage {
  const errors: string[] = [], acceptance = contract?.acceptance ?? [], checks = contract?.checks ?? [];
  const reviews = contract?.finalReviews;
  if (reviews !== undefined) {
    if (!Array.isArray(reviews) || reviews.length > 12) errors.push("finalReviews must contain at most twelve explicit reviewer obligations.");
    else {
      const bots = new Set<string>();
      for (const review of reviews) {
        if (!review || typeof review.botId !== "string" || !review.botId.trim() || review.botId.length > 100 || bots.has(review.botId)) {
          errors.push("Each final review needs a distinct existing botId."); continue;
        }
        bots.add(review.botId);
        if (Array.isArray(review.paths) && review.paths.some(path => typeof path === "string" && /[*?]/.test(path)))
          errors.push(`Final reviewer ${review.botId}: paths must name exact files, not globs. Use list_files to enumerate the requested files before saving finalReviews. The contract was not saved.`);
        if (!Array.isArray(review.paths) || !review.paths.length || review.paths.length > 32
          || review.paths.some(path => typeof path !== "string" || !path.trim() || path.length > 512 || /[:\x00]/.test(path)
            || path.replaceAll("\\", "/").split("/").some(part => !part || part === "." || part === ".."))
          || new Set(review.paths.map(path => path.replaceAll("\\", "/"))).size !== review.paths.length)
          errors.push(`Final reviewer ${review.botId} needs distinct workspace-relative artifact paths without traversal.`);
      }
    }
  }
  const version = contract?.coverageVersion === 1 ? 1 : null;
  if (version !== 1 || !Array.isArray(contract?.coverage)) errors.push("Acceptance coverage is not mapped. Keep the original requirements and checks; add coverageVersion: 1 and a coverage entry for every acceptance item.");
  if (!Array.isArray(acceptance) || !acceptance.length || acceptance.length > 64) errors.push("Acceptance must contain 1 to 64 separate requirements.");
  if (!Array.isArray(checks) || checks.length > 64) errors.push("Checks must contain at most 64 executable criteria.");
  const byRequirement = new Map<number, AcceptanceCoverage>();
  const invalid = new Set<number>();
  for (const entry of Array.isArray(contract?.coverage) ? contract.coverage : []) {
    if (!entry || !Number.isInteger(entry.acceptanceIndex) || entry.acceptanceIndex < 0 || entry.acceptanceIndex >= acceptance.length) {
      errors.push(`Coverage acceptanceIndex ${JSON.stringify(entry?.acceptanceIndex)} must identify an existing acceptance item (zero-based): valid range 0..${acceptance.length - 1}. Prefer requirements with nested checks to avoid indices.`); continue;
    }
    if (byRequirement.has(entry.acceptanceIndex)) { errors.push(`Acceptance ${entry.acceptanceIndex} has duplicate coverage entries.`); invalid.add(entry.acceptanceIndex); continue; }
    byRequirement.set(entry.acceptanceIndex, entry);
    const previousErrors = errors.length;
    if (!["behavior", "artifact", "source"].includes(entry.kind)) errors.push(`Acceptance ${entry.acceptanceIndex} has an invalid coverage kind.`);
    const projectChecks = entry.projectChecks ?? [];
    if (!Array.isArray(projectChecks) || projectChecks.length > 64 || projectChecks.some(name => typeof name !== "string" || !name.trim())
      || new Set(projectChecks).size !== projectChecks.length) errors.push(`Acceptance ${entry.acceptanceIndex} projectChecks must name distinct existing pinned project checks.`);
    if (!Array.isArray(entry.checkIndexes) || entry.checkIndexes.length > 64
      || entry.checkIndexes.some(index => !Number.isInteger(index) || index < 0 || index >= checks.length)
      || new Set(entry.checkIndexes).size !== entry.checkIndexes.length) errors.push(`Acceptance ${entry.acceptanceIndex} needs distinct checkIndexes pointing to existing checks.`);
    else if ((entry.checkIndexes.length || projectChecks.length) && !entry.checkIndexes.some(index => supports(entry.kind, checks[index])) && !(projectChecks.length && entry.kind !== "source")) {
      const browserChecks = entry.checkIndexes.map(index => checks[index]).filter(check => check.kind === "browser");
      const repair = entry.kind === "behavior" && browserChecks.some(check => !check.assertion)
        ? ' The browser check is missing the "assertion" field. A selector, expected value and steps alone do not assert anything. Set assertion explicitly, for example "text_equals" with selector and expected, "focused" with selector, or "no_horizontal_overflow". Keep the original requirement and steps; do not relabel behavior as artifact.'
        : entry.kind === "behavior" && browserChecks.length
          ? ' Browser behavior needs scenario steps followed by an explicit assertion (or images_loaded/webgl_rendered). Include the interaction or viewport setup being tested.' : "";
      errors.push(`Acceptance ${entry.acceptanceIndex} (${entry.kind}) lacks a matching check: behavior needs a command, source_read, pinned project check or explicit browser interaction/render assertion; source needs source_url; artifact needs a file, browser or command check.${repair}`);
    }
    if (errors.length !== previousErrors) invalid.add(entry.acceptanceIndex);
  }
  const requirements: ContractCoverage["requirements"] = acceptance.map((requirement, acceptanceIndex) => {
    const entry = byRequirement.get(acceptanceIndex), checkIndexes = Array.isArray(entry?.checkIndexes) ? entry.checkIndexes : [], projectChecks = Array.isArray(entry?.projectChecks) ? entry.projectChecks : [];
    if (!entry) { errors.push(`Acceptance ${acceptanceIndex} has no check coverage.`); return { acceptanceIndex, requirement, checkIndexes, projectChecks, status: "unverified", detail: "No coverage declared." }; }
    const base = { acceptanceIndex, requirement, kind: entry.kind, checkIndexes, projectChecks };
    if (invalid.has(acceptanceIndex) || version !== 1) return { ...base, status: "unverified", detail: "Coverage must identify suitable checks for this requirement." };
    if (!checkIndexes.length && !projectChecks.length) return { ...base, status: "unverified", detail: "No checks linked yet. Add suitable evidence before completion." };
    if (!results) return { ...base, status: "unverified", detail: "Declared checks have not run." };
    const matched = checkIndexes.map(index => checks[index] ? results.filter(result => same(result.check, checks[index])) : []);
    // The caller supplies only actual results matched against the trusted
    // prepared/pinned plan's project entries, never arbitrary result labels.
    for (const name of projectChecks) matched.push(projectResults.filter(result => result.check.description === name));
    if (!matched.length || matched.some(items => !items.length)) return { ...base, status: "unverified", detail: "At least one declared check has no recorded result." };
    if (matched.some(items => items.some(result => !result.passed))) return { ...base, status: "failed", detail: "At least one declared check did not pass." };
    if (entry.kind === "behavior" && !checkIndexes.some(index => supports("behavior", checks[index]))
      && !projectResults.some(result => projectChecks.includes(result.check.description)
        && (result.evidence as { projectCheckPurpose?: string } | null)?.projectCheckPurpose === "test"))
      return { ...base, status: "unverified", detail: "Build/typecheck results establish compilation, not runtime behavior. Preserve this requirement and extend its verification with an actual project test or a supported behavioral check. Do not relabel it as artifact. If required credentials or services are unavailable, report the exact blocker and leave this requirement unfinished." };
    // A model-authored mapping from an output check to an explicit per-file
    // read requirement cannot prove the requested tool calls took place. In
    // particular, a row count or a unique-key count says nothing about which
    // source files were exposed to the agent. Require the task-scoped source_read
    // check for this narrow obligation even if every command passed. This is
    // a negative-evidence guard, not a general semantic parser or proof that
    // other requirements are actually covered by their declared checks.
    if (/\bread_file\b/i.test(requirement) && /\b(?:all|each|every|individually|individual|per[- ]file)\b/i.test(requirement)
      && !checkIndexes.some(index => checks[index]?.kind === "source_read"))
      return { ...base, status: "unverified", detail: "Output counts do not prove the files were read. Extend this requirement with a source_read check targeting the required input file/directory and expected exact file count; interpretation and output correctness need separate checks." };
    return { ...base, status: "covered", detail: "All linked checks passed." };
  });
  return { version, complete: !errors.length && results !== undefined && requirements.every(item => item.status === "covered"), requirements, errors };
}

export function assertContractCoverage(contract: TaskContract, projectNames?: readonly string[]) {
  const coverage = contractCoverage(contract);
  if (coverage.errors.length) {
    const hint = projectNames ? ` Available projectChecks: ${JSON.stringify(projectNames)}. Link relevant exact names in the requirement's projectChecks array. Keep behavior requirements as behavior; file presence or a written claim of success does not prove values. Discovery does not run checks or establish success.` : "";
    const pending = coverage.errors.some(error => error.includes("lacks a matching check"))
      ? " If the required runtime test does not exist yet, declare this same requirement with checks: [] and projectChecks: []; it will stay unverified while implementation proceeds. Extend verification after the worker adds a real test. Do not substitute file presence or source_read for runtime correctness." : "";
    throw new Error(`The contract was not saved: ${coverage.errors.join(" ")}${pending}${hint}`);
  }
  if (projectNames) {
    const unknown = [...new Set((contract.coverage ?? []).flatMap(entry => entry.projectChecks ?? []))].filter(name => !projectNames.includes(name));
    if (unknown.length) throw new Error(`The contract was not saved: unknown or unavailable project checks: ${unknown.join(", ")}. Available projectChecks: ${JSON.stringify(projectNames)}. Use these exact names; syntax checks cannot prove behavior.`);
  }
}

/** A frozen task may gain evidence, never a weaker interpretation of its goal. */
export function assertContractStrengthening(previous: TaskContract, next: TaskContract) {
  const frozen = "The task's acceptance criteria are frozen, including across Continue.";
  for (const field of ["objective", "scope", "constraints", "acceptance", "decisions", "risks", "proposedBy"] as const)
    if (!same(previous[field], next[field])) throw new Error(`${frozen} Verification strengthening must preserve ${field} exactly.`);
  if (next.checks.length < previous.checks.length || previous.checks.some((check, index) => !same(check, next.checks[index])))
    throw new Error(`${frozen} Keep every original check unchanged and in order; only append checks.`);
  try { assertContractCoverage(next); }
  catch (error) { throw new Error(`${frozen} ${error instanceof Error ? error.message : String(error)}`); }
  for (const entry of previous.coverage ?? []) {
    const replacement = next.coverage!.find(item => item.acceptanceIndex === entry.acceptanceIndex);
    if (!replacement || replacement.kind !== entry.kind || entry.checkIndexes.some(index => !replacement.checkIndexes.includes(index))
      || (entry.projectChecks ?? []).some(name => !replacement.projectChecks?.includes(name)))
      throw new Error(`${frozen} Existing coverage kinds and check references cannot be removed or weakened.`);
  }
  for (const review of previous.finalReviews ?? []) {
    const replacement = next.finalReviews?.find(item => item.botId === review.botId);
    if (!replacement || review.paths.some(path => !replacement.paths.some(value => value.replaceAll("\\", "/") === path.replaceAll("\\", "/"))))
      throw new Error(`${frozen} Existing final reviewer identities and artifact paths cannot be removed or weakened.`);
  }
  const addedCoverage = previous.coverageVersion !== 1 || (next.coverage ?? []).some(entry => {
    const original = previous.coverage?.find(item => item.acceptanceIndex === entry.acceptanceIndex);
    return !original || entry.checkIndexes.some(index => !original.checkIndexes.includes(index)) || (entry.projectChecks ?? []).some(name => !original.projectChecks?.includes(name));
  });
  const addedReview = (next.finalReviews ?? []).some(review => {
    const prior = previous.finalReviews?.find(item => item.botId === review.botId);
    return !prior || review.paths.some(path => !prior.paths.some(value => value.replaceAll("\\", "/") === path.replaceAll("\\", "/")));
  });
  if (next.checks.length === previous.checks.length && !addedCoverage && !addedReview) throw new Error(`${frozen} No verification strengthening was supplied.`);
}
