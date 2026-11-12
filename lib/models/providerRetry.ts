import { wait } from "../platform/limits";
import { log } from "../platform/log";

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

function exhaustedQuota(body: string): boolean {
  try {
    const error = JSON.parse(body)?.error;
    return [error?.type, error?.code].some(value => value === "insufficient_quota" || value === "billing_hard_limit_reached");
  } catch { return false; }
}

/** Stateless policy shared by adapters which already retry rejected requests.
 * Only HTTP errors before an accepted response stream reach this function. */
export function providerRetry(status: number, retry: number, retryAfter: string | null, body: string, now = Date.now()): ProviderRetry | undefined {
  if (retry < 1 || retry > 2 || status === 429 && exhaustedQuota(body)) return;
  const advertised = retryAfterMilliseconds(retryAfter, now);
  if (advertised !== undefined && !Number.isSafeInteger(now + advertised)) return;
  return { status, retry, delayMs: advertised ?? (status === 429 ? 60000 * retry : 300 * retry),
    source: advertised !== undefined ? "retry-after" : status === 429 ? "rate-window" : "backoff" };
}

/**
 * The server says the request did not arrive whole: HTTP 408, or a 400 whose error is that the request body was
 * incomplete. It has processed nothing, so the same request can be sent again; each adapter does that once (`resend`).
 * Without it a task's first run ended as failed after 29 minutes of work on one such answer from the model server,
 * and waited for the user's Continue (live run, 2026-11-12). A second such answer is the server's to explain.
 */
export function requestNotReceived(status: number, body: string): boolean {
  if (status === 408) return true;
  if (status !== 400) return false;
  let message = body;
  try { const error = JSON.parse(body)?.error; message = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : body; }
  catch { /* A plain-text error is read as it is. */ }
  return /\bincomplete request body\b/i.test(message);
}
/** The one retry of a request the server did not receive whole. */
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
