import { wait } from "../platform/limits";
import { log } from "../platform/log";
import { modelNotOffered, refusedOnTheWay, rejectionWords, type ModelOutage } from "./modelEndpointError";

export type ProviderRetry = { status: number; retry: number; delayMs: number; source: "retry-after" | "rate-window" | "backoff" };
export type ProviderRetryObserver = (retry: ProviderRetry | null) => void;

/** Retry-After is a minimum wait, never a value to truncate to a shorter cap.
 * Infinity marks a syntactically valid delay too large to represent safely. */
export function retryAfterMilliseconds(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return;
  const text = value.trim();
  const numeric = /^\d+(?:\.\d+)?$/.test(text);
  const ms = numeric ? Number(text) * 1000
    : /[a-z]/i.test(text) ? Date.parse(text) - now : NaN;
  if (numeric && (!Number.isFinite(ms) || !Number.isSafeInteger(Math.ceil(ms)))) return Infinity;
  if (Number.isFinite(ms) && Number.isSafeInteger(Math.ceil(ms))) return Math.max(0, Math.ceil(ms));
}

/** The answers of a server that may serve the same request later: over its rate, broken inside, or a gateway without its server.
 * An adapter does not send a request again at once after a 500: a local server says so of a template it cannot follow. */
const OUTAGE_STATUSES: readonly number[] = [429, 500, 502, 503, 504, 529];
/** The outage behind a rejection that is still there after the adapter's own retries; undefined for one that waiting does not change. */
export function statusOutage(status: number, body: string): ModelOutage | undefined {
  if (refusedOnTheWay(status, body)) return { kind: "status", status };
  if (!OUTAGE_STATUSES.includes(status) || (status === 429 && exhaustedQuota(body)) || modelNotOffered(status, body)) return;
  return { kind: "status", status, ...(status === 503 && /\bloading model\b/i.test(rejectionWords(body)) ? { loading: true } : {}) };
}

function exhaustedQuota(body: string): boolean {
  try {
    const error = JSON.parse(body)?.error;
    return [error?.type, error?.code].some(value => value === "insufficient_quota" || value === "billing_hard_limit_reached");
  } catch { return false; }
}

/** Stateless policy shared by adapters which already retry rejected requests.
 * Only HTTP errors before an accepted response stream reach this function. */
export function providerRetry(status: number, retry: number, retryAfter: string | null, body: string, now = Date.now()): ProviderRetry | undefined {
  // A model the connection does not offer (a router's 502 with no node for it) stays so: a setting, not an outage.
  if (retry < 1 || retry > 2 || status === 429 && exhaustedQuota(body) || modelNotOffered(status, body)) return;
  const advertised = retryAfterMilliseconds(retryAfter, now);
  if (advertised !== undefined && !Number.isSafeInteger(now + advertised)) return;
  return { status, retry, delayMs: advertised ?? (status === 429 ? 60000 * retry : 300 * retry),
    source: advertised !== undefined ? "retry-after" : status === 429 ? "rate-window" : "backoff" };
}

/** The one retry of a request the server did not receive whole (requestNotReceived, lib/models/modelEndpointError.ts). */
export const resend = (status: number): ProviderRetry => ({ status, retry: 1, delayMs: 300, source: "backoff" });

export async function waitForProviderRetry(retry: ProviderRetry, endpoint: string, model: string, signal?: AbortSignal, observer?: ProviderRetryObserver) {
  signal?.throwIfAborted();
  log("warn", "provider.retry_wait", { endpoint, model, ...retry });
  const until = Date.now() + retry.delayMs;
  try {
    observer?.(retry);
    // Node clamps overflowing timers to 1 ms. Chunk a long server delay instead;
    // Stop and the existing task/auxiliary deadline remain active throughout.
    do { await wait(Math.min(2147483647, Math.max(0, until - Date.now())), signal); } while (Date.now() < until);
  } finally { observer?.(null); }
}
