import type { Verification } from "../types";

/** A shell could not start the saved checker. This is not a failed assertion
 * about the product. Preserve the recorded failure even if a later wrapper makes
 * the same command name resolve. Conservative: ambiguous application errors stay
 * in ordinary bounded repair, and this classification can never turn a check green. */
export function invalidCheckerReason(verification: Verification | null | undefined): string | null {
  for (const result of verification?.results ?? []) {
    if (result.passed || result.check.kind !== "command") continue;
    // This marker is emitted by our preflight, not parsed from a program's output.
    const evidence = result.evidence as { stderr?: unknown; error?: unknown; invalidAcceptanceCommand?: { code?: unknown; message?: unknown } } | null;
    const rejected = evidence?.invalidAcceptanceCommand;
    if (rejected && typeof rejected.code === "string" && typeof rejected.message === "string") {
      return `${result.check.description}: ${rejected.message.slice(0, 350)}`;
    }
    // Attribute only a simple bare invocation's own missing command. A parser or
    // dependency error inside .\check.ps1 / node check.js belongs to normal repair.
    const invocation = /^\s*([a-z][a-z0-9_.-]*)(?:\s+[a-z0-9_.-]+)*\s*$/i.exec(result.check.target);
    if (!invocation) continue;
    const diagnostic = typeof evidence?.stderr === "string" ? evidence.stderr : typeof evidence?.error === "string" ? evidence.error : "";
    if (!/FullyQualifiedErrorId\s*:\s*CommandNotFoundException\b/i.test(diagnostic)) continue;
    const missingHead = /^\s*([a-z][a-z0-9_.-]*)\s*:/i.exec(diagnostic);
    if (missingHead?.[1].toLowerCase() !== invocation[1].toLowerCase()) continue;
    return `${result.check.description}: ${diagnostic.trim().split(/\r?\n/)[0].slice(0, 350)}`;
  }
  return null;
}
