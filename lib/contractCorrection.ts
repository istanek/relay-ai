import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolveInside } from "./workspace";
import { assertContractCoverage } from "./contractCoverage";
import type { TaskContract, Verification } from "./types";

export type CheckCorrection = { index: number; reason: string };
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const pathKey = (path: string) => process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path.replaceAll("\\", "/");

/** Only an owner-authored browser check is repairable here. No requirement,
 * command, predicate type, existing setup action or review is removed. One
 * mistaken setup selector may change while its action and inputs stay fixed.
 * A reason is an accountable claim, not machine proof of semantic correctness;
 * independent final review and a fresh verification remain mandatory. */
export function correctedContract(previous: TaskContract, additions: Pick<TaskContract, "checks" | "coverage">, reason: unknown) {
  if (typeof reason !== "string" || reason.trim().length < 20 || reason.length > 1500) throw new Error("correct_check requires correctionReason explaining the wrong self-authored expectation/setup and the unchanged user requirement (20–1500 characters).");
  if (additions.checks.length !== 1 || additions.coverage?.length !== 1) throw new Error("correct_check takes exactly one saved requirement and one corrected check; keep its description unchanged.");
  const check = additions.checks[0], matches = previous.checks.map((c, i) => c.description === check.description ? i : -1).filter(i => i >= 0);
  if (matches.length !== 1) throw new Error("The corrected check description must match exactly one existing check.");
  const index = matches[0], mapping = additions.coverage[0];
  if (!previous.coverage?.some(c => c.acceptanceIndex === mapping.acceptanceIndex && c.kind === mapping.kind && c.checkIndexes.includes(index))
    || !same(mapping.checkIndexes, [0]) || mapping.projectChecks?.length) throw new Error("Keep the exact saved requirement, its kind and one corrected browser check. Project checks cannot change.");
  const next = structuredClone(previous); next.checks[index] = structuredClone(check);
  const correction = { index, reason: reason.trim() };
  assertCorrectionShape(previous, next, correction);
  return { contract: next, correction };
}

export function assertCorrectionShape(previous: TaskContract, next: TaskContract, correction: CheckCorrection) {
  if (typeof correction.reason !== "string" || correction.reason.trim().length < 20 || correction.reason.length > 1500) throw new Error("A check correction requires a recorded explanation (20–1500 characters).");
  const index = correction.index, old = previous.checks[index], check = next.checks[index];
  if (!Number.isInteger(index) || !old || !check || old.kind !== "browser" || !old.assertion) throw new Error("Only an existing explicit browser acceptance check can be corrected.");
  const unchanged = structuredClone(next); unchanged.checks[index] = structuredClone(old);
  if (!same({ ...unchanged, runId: undefined }, { ...previous, runId: undefined })) throw new Error("Check correction must preserve every goal, coverage link, other check and final reviewer.");
  const exact = ["text_equals", "value"].includes(old.assertion);
  const fixed = (c: typeof old) => Object.fromEntries(Object.entries(c).filter(([key]) => !["expected", "steps", ...(exact ? ["selector"] : [])].includes(key)));
  if (!same(fixed(old), fixed(check))) throw new Error("Keep the kind, target file, assertion, description and bounds; selector correction is limited to exact text/value checks.");
  const expectedChanged = old.expected !== check.expected || old.selector !== check.selector, stepsChanged = !same(old.steps ?? [], check.steps ?? []);
  if (expectedChanged === stepsChanged) throw new Error("Correct one exact text/value target and expectation OR one setup selector OR append missing setup; do not change both expectation and setup or submit an unchanged check.");
  if (expectedChanged && (!exact || !check.expected?.trim() || !check.selector?.trim())) throw new Error("Only a nonempty exact text/form-value expectation may change; substring checks cannot be weakened.");
  if (stepsChanged) {
    const before = old.steps ?? [], after = check.steps ?? [];
    const appended = after.length > before.length && before.every((step, i) => same(step, after[i]));
    const changed = before.map((step, i) => same(step, after[i]) ? -1 : i).filter(i => i >= 0);
    const index = changed[0], prior = before[index], replacement = after[index];
    const selectorOnly = after.length === before.length && changed.length === 1 && prior?.selector?.trim() && replacement?.selector?.trim()
      && same({ ...prior, selector: undefined }, { ...replacement, selector: undefined });
    if (!appended && !selectorOnly) throw new Error("Preserve setup action count/order and every action input. Correct only one setup selector, or preserve all steps and append missing setup. The assertion and expected result must stay unchanged.");
  }
  if (!next.finalReviews?.some(review => review.paths.some(path => pathKey(path) === pathKey(check.target))))
    throw new Error("Add an independent final reviewer for this file with extend_verification before correcting the check.");
  assertContractCoverage(next);
}

/** Recheck inside the same transaction which records the next contract version. */
export function assertCorrectionEvidence(previous: TaskContract, next: TaskContract, correction: CheckCorrection, verification: Verification | null, root: string) {
  assertCorrectionShape(previous, next, correction);
  const contractHash = createHash("sha256").update(JSON.stringify(previous)).digest("hex");
  if (!verification || verification.passed || verification.cancelled || verification.contractHash !== contractHash
    || !verification.results.some(result => !result.passed && same(result.check, previous.checks[correction.index])))
    throw new Error("Run verify_task as owner first: correction needs a recorded failure of this exact current check, not a worker's report or a passing/cancelled check.");
  if (!verification.artifacts?.some(file => pathKey(file.path) === pathKey(previous.checks[correction.index].target))) throw new Error("The failed verification must identify the tested file bytes.");
  for (const file of verification.artifacts) {
    const bytes = readFileSync(resolveInside(file.path, root));
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new Error("Verification inputs changed. Run verify_task again before correcting its check.");
  }
}
