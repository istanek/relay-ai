const TRANSIENT = new Set([
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
]);
const CERTIFICATE = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID", "ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED",
]);
type Failure = { retryable: boolean; code?: string; certificate?: boolean };

/** Node fetch wraps connection errors in TypeError.cause. Never expose raw messages, URLs or arbitrary codes.
 * An AggregateError is retryable only when every reported failure is known to be transient. */
export function typeSafeTransportFailure(error: unknown, seen = new Set<unknown>()): Failure {
  if (!error || typeof error !== "object" || seen.has(error) || seen.size >= 12) return { retryable: false };
  seen.add(error);
  const item = error as { code?: unknown; cause?: unknown; errors?: unknown; name?: unknown };
  if (item.name === "AbortError" || item.name === "TimeoutError" || item.name === "TaskBudgetError") return { retryable: false };
  const code = typeof item.code === "string" ? item.code : "";
  if (CERTIFICATE.has(code)) return { retryable: false, code, certificate: true };
  if (Array.isArray(item.errors)) {
    if (!item.errors.length || item.errors.length > 8) return { retryable: false };
    const failures = item.errors.map(child => typeSafeTransportFailure(child, seen));
    const certificate = failures.find(failure => failure.certificate);
    if (certificate) return certificate;
    return failures.every(failure => failure.retryable) ? failures[0] : { retryable: false };
  }
  const cause = item.cause ? typeSafeTransportFailure(item.cause, seen) : undefined;
  if (cause?.certificate) return cause;
  if (TRANSIENT.has(code)) return { retryable: true, code };
  return cause ?? { retryable: false };
}

export function typeSafeTransportMessage(error: unknown, attempts: number): string {
  if (error instanceof SyntaxError) return "TypeSafe returned invalid JSON. The review was not completed.";
  const failure = typeSafeTransportFailure(error);
  return `TypeSafe connection failed${failure.code ? ` (${failure.code})` : ""} after ${attempts} attempt${attempts === 1 ? "" : "s"}. ${failure.certificate ? "The TLS certificate could not be verified. " : ""}No judgment was returned.`;
}
