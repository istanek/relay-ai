import type { Verification } from "../types";

/** Describe executed evidence, not the truth of a model's answer. Shared by
 * tool feedback and receipts, including older receipts. Never a new loop gate:
 * an explicitly requested existence/read check can legitimately be sufficient.
 * A command's exit code also cannot establish the quality of its assertions. */
export function verificationScope(verification?: Pick<Verification, "results" | "passed"> | null) {
  const results = verification?.results;
  if (!Array.isArray(results) || !results.length) return null;
  const counts = { sourceReads: 0, sourceUrls: 0, fileChecks: 0, syntaxChecks: 0, textAssertions: 0, commands: 0, browserAssertions: 0 };
  for (const result of results) {
    if (result.check?.kind === "source_read") counts.sourceReads++;
    else if (result.check?.kind === "source_url") counts.sourceUrls++;
    // Includes automatic format/decode/load checks, not functional assertions.
    else if (result.check?.kind === "file_exists" || result.check?.kind === "file_absent" || result.check?.kind === "file_unchanged") counts.fileChecks++;
    else if (result.check?.kind === "file_contains" || result.check?.kind === "file_not_contains") counts.textAssertions++;
    else if (result.check?.kind === "command") {
      if (result.evidence && typeof result.evidence === "object" && "kind" in result.evidence && result.evidence.kind === "syntax") counts.syntaxChecks++;
      else counts.commands++;
    }
    else if (result.check?.kind === "browser" && result.check.assertion) counts.browserAssertions++;
  }
  const basicOnly = !counts.textAssertions && !counts.commands && !counts.browserAssertions;
  const allPassed = verification?.passed === true && results.every(result => result.passed);
  return { ...counts, basicOnly, allPassed,
    detail: basicOnly
      ? "Only source access, file presence or basic format checks ran. Output values, source interpretation and requested behavior were not tested."
      : "Results apply only to the listed text assertions, commands and browser checks. They do not establish correctness beyond those checks.",
  };
}
