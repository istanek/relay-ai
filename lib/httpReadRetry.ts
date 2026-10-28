/** Retry evidence comes from the HTTP adapter, never page text or an MCP hint. */
export const TRANSIENT_READ_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
const TRANSPORT_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE"]);
export type ReadRetryNotice = { retry: number; delayMs: number; reason: string };
export function transientReadCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && TRANSPORT_CODES.has(code) ? code : null;
}
export function retryAfterMilliseconds(value: string | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const raw = value.trim();
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}
/** Two retries across the entire redirect chain; never shorten a server's wait. */
export function readRetryDelay(retriesUsed: number, retryAfterMs?: number, remainingMs = Infinity): number | null {
  if (retriesUsed >= 2) return null;
  const delay = Math.max(retriesUsed === 0 ? 250 : 750, retryAfterMs ?? 0);
  return Number.isFinite(delay) && delay <= 2000 && remainingMs > delay + 100 ? delay : null;
}
