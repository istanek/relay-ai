import { excerpt } from "./limits";

/** A bounded view of a saved verifier receipt, not a new verdict. Large test
 * output must not evict the requirements needed for the next repair. Full
 * original bytes stay in the ordinary observation archive and recall pages. */
export function projectVerificationObservation(tool: string, content: string, handle: string, bytes: number, pageBytes: number): string | null {
  if (tool !== "verify_task" || bytes <= 8192) return null;
  let value: Record<string, unknown>;
  try { value = JSON.parse(content); } catch { return null; }
  if (!value || typeof value !== "object" || typeof value.passed !== "boolean" || !Array.isArray(value.results)) return null;
  const object = (input: unknown): Record<string, unknown> => input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const results = value.results.map((input, index) => {
    const result = object(input), check = object(result.check), evidence = object(result.evidence);
    return { index, passed: result.passed, kind: check.kind, description: excerpt(String(check.description ?? ""), 160),
      target: excerpt(String(check.target ?? ""), 220), detail: excerpt(String(result.detail ?? ""), result.passed === true ? 100 : 400),
      ...(result.passed !== true ? { evidence: Object.fromEntries(Object.entries(evidence).filter(([key]) =>
        ["exitCode", "error", "stderr", "stdout", "timedOut", "cancelled", "notRun", "outputTruncated", "outputScopeUnspecified", "terminationError", "valid"].includes(key)
        && !(key === "error" && evidence[key] === result.detail))
        .map(([key, item]) => [key, typeof item === "string" ? excerpt(item, 1400) : item])) } : {}) };
  });
  const failed = results.filter(result => result.passed !== true);
  const failureCount = failed.length;
  const coverage = object(value.acceptanceCoverage);
  const gaps = (Array.isArray(coverage.requirements) ? coverage.requirements : []).map((input, index): Record<string, unknown> & { index: number } => ({ ...object(input), index }))
    .filter(item => item.status !== "covered").map(item => ({ index: item.index,
      requirement: excerpt(String(item.requirement ?? ""), 220), status: item.status,
      detail: excerpt(String(item.detail ?? ""), 300), limitation: item.limitation }));
  const output: Record<string, unknown> = {
    passed: value.passed, checksPassed: value.checksPassed, cancelled: value.cancelled,
    evidenceVersion: value.evidenceVersion, scope: value.scope,
    checkCounts: { total: results.length, passed: results.length - failed.length, failed: failed.length },
    acceptanceCoverage: { complete: coverage.complete, errors: Array.isArray(coverage.errors)
      ? coverage.errors.slice(0, 4).map(error => excerpt(String(error), 250)) : coverage.errors,
      ...(Array.isArray(coverage.errors) && coverage.errors.length > 4 ? { omittedErrors: coverage.errors.length - 4 } : {}), gaps },
    ...(value.selfTestCorrection ? { selfTestCorrection: value.selfTestCorrection } : {}),
    projectNotes: excerpt(JSON.stringify(object(value.projectChecks).notes) ?? "", 500),
    error: typeof value.error === "string" ? excerpt(value.error, 500) : value.error,
    results: failed,
    omittedPassedChecks: results.length - failed.length,
    fullReceipt: { handle, pages: Math.ceil(bytes / pageBytes), bytes,
      note: "Bounded verifier evidence; diagnostic text may be excerpted. Omitted passing checks do not prove complete acceptance. Use obs_recall with this handle and page for exact original results, command output and criteria. Repair actual failures and missing work; do not repeat unchanged verification merely to retrieve its output." },
  };
  // A very large set of failures is paged explicitly, never relabelled passing.
  while (Buffer.byteLength(JSON.stringify(output), "utf8") > 8192 && failed.length > 1) {
    failed.pop(); output.omittedFailedChecks = failureCount - failed.length;
  }
  while (Buffer.byteLength(JSON.stringify(output), "utf8") > 8192 && gaps.length > 0) {
    gaps.pop(); output.omittedCoverageGaps = true;
  }
  if (Buffer.byteLength(JSON.stringify(output), "utf8") > 8192) {
    // Keep verdict/counts/recall even for an unusually large scope or notes.
    output.projectNotes = excerpt(JSON.stringify(output.projectNotes) ?? "", 400);
    output.scope = excerpt(JSON.stringify(output.scope) ?? "", 600);
    if (output.selfTestCorrection) output.selfTestCorrection = excerpt(String(output.selfTestCorrection), 1000);
  }
  if (Buffer.byteLength(JSON.stringify(output), "utf8") > 8192) {
    output.results = failed.map(({ evidence: _evidence, ...result }) => result);
    output.diagnosticsOmitted = "Read the fullReceipt pages for the exact failed-check evidence.";
  }
  return JSON.stringify(output);
}
