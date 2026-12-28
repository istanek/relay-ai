/** Evaluate a text assertion without reading or changing the workspace. */
export function checkFileText(kind: "file_contains" | "file_not_contains", content: string, expected: string) {
  const found = content.includes(expected);
  if (kind === "file_contains" && !found && wholeFileTexts(expected).includes(content)) {
    return { passed: true, detail: "Entire file matches apart from the final newline", evidence: { finalNewlineDifference: true } };
  }
  const passed = kind === "file_contains" ? found : !found;
  // Diagnose double escaping without changing either the assertion or its result.
  const mismatch = kind === "file_contains" && !found && expected.includes("\\n")
    && content.includes(expected.replaceAll("\\n", "\n"));
  const detail = mismatch ? "Expected text uses literal backslash-n where the file has line breaks. Confirm the intended format before revising this check."
    : kind === "file_contains" ? (found ? "Expected text found" : "Expected text is missing")
    : (found ? "Forbidden text is present" : "Text is absent, as required");
  return { passed, detail, evidence: mismatch ? { lineBreakMismatch: true } : {} };
}

/** A single final LF or CRLF is optional for whole-file comparisons. Blank
 * lines, whitespace-only assertions and all other characters stay literal.
 * Both text checks and delivery digests use these same candidates. */
export function wholeFileTexts(expected: string): string[] {
  const body = expected.replace(/\r?\n$/, "");
  if (!/\S/.test(body) || /[\r\n]$/.test(body)) return [expected];
  return [body, body + "\n", body + "\r\n"];
}
