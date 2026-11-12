import { createHash } from "node:crypto";

/** A successful call only resolves the same recorded action, never its tool-name peers. */
export function actionFingerprint(name: string, argumentsText: string): string | undefined {
  try {
    const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
    const value = JSON.parse(argumentsText);
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    return createHash("sha256").update(JSON.stringify({ name, arguments: canonical(value) })).digest("hex");
  } catch { return; }
}

export function successfulToolResult(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const result = value as Record<string, unknown>;
  if (result.error || result.isError || result.cancelled || result.timedOut || result.terminationError || result.passed === false) return false;
  if ("exitCode" in result && result.exitCode !== 0) return false;
  if (["failed", "stopped", "error", "outcome_unknown", "remote_outcome_unknown"].includes(String(result.status ?? ""))) return false;
  if (result.verification && !successfulToolResult(result.verification)) return false;
  return true;
}
