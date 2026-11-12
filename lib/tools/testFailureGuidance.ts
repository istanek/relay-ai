import { resolve } from "node:path";

/** Recovery advice, never permission to weaken a check or a fabricated result. */
export const TEST_FAILURE_GUIDANCE = "A failing assertion can be an implementation defect or an incorrect self-written test. Inspect the exact input and expected/actual values. Derive the expected result independently from the original requirement (for integer arithmetic, calculate it exactly), not by copying the implementation's output. If your disposable test is demonstrably wrong, correct that test and rerun it plus the original project tests. Do not edit user-provided tests, frozen requirements, or remove assertions to obtain a pass. Explain the corrected expectation and retain the failed result as evidence. If the original requirement is ambiguous, report the precise uncertainty. Do not repeat the unchanged failing command.";

export function testFailureGuidance(result: { exitCode?: number | null; stdout?: string; stderr?: string }, helpers: readonly string[] = [], root?: string) {
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.exitCode === undefined || result.exitCode === null || result.exitCode === 0
    || !/AssertionError|ERR_ASSERTION|assertion failed|Expected values to be|not deeply equal/i.test(output)) return;
  const key = (value: string) => process.platform === "win32" ? value.replaceAll("\\", "/").toLowerCase() : value;
  const referenced = root ? helpers.filter(path => key(output).includes(`${key(resolve(root, path))}:`)) : [];
  return `${referenced.length ? `This failure references your temporary self-test ${referenced.map(path => JSON.stringify(path)).join(", ")}. Read that test first; its expected values are not user requirements. ` : ""}${TEST_FAILURE_GUIDANCE}`;
}
