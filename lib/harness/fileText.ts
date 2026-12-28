/** Evaluate a text assertion without reading or changing the workspace. */
export function checkFileText(kind: "file_contains" | "file_not_contains", content: string, expected: string) {
  const found = content.includes(expected);
  const passed = kind === "file_contains" ? found : !found;
  // Diagnose double escaping without changing either the assertion or its result.
  const mismatch = kind === "file_contains" && !found && expected.includes("\\n")
    && content.includes(expected.replaceAll("\\n", "\n"));
  const detail = mismatch ? "Expected text uses literal backslash-n where the file has line breaks. Confirm the intended format before revising this check."
    : kind === "file_contains" ? (found ? "Expected text found" : "Expected text is missing")
    : (found ? "Forbidden text is present" : "Text is absent, as required");
  return { passed, detail, evidence: mismatch ? { lineBreakMismatch: true } : {} };
}
