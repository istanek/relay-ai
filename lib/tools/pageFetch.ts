import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { db, getConversationDelegation } from "../storage/db";
import { publicAddress } from "./publicDownload";
import { isContinuePrompt } from "../agent/continuePrompt";
import { setTimeout as delay } from "node:timers/promises";
import { readRetryDelay, retryAfterMilliseconds, transientReadCode, TRANSIENT_READ_STATUSES, type ReadRetryNotice } from "./httpReadRetry";

/**
 * fetch_page's network boundary (2026-10-21). Until then the plain fetch checked only the scheme, followed redirects
 * wherever they went and buffered any body whole: text injected into a page or an email could have the model read a
 * local model server, ComfyUI, a router's admin page or an intranet page - directly or through a public redirect - and
 * send the result out with a second fetch, and a multi-GB answer was held in the main process.
 *
 * Now every hop, the first and each redirect, is resolved here and connects only to the addresses checked: all of them
 * public (lib/tools/publicDownload.ts publicAddress), or the host is one the user's own message names. The connection is
 * pinned to those addresses, so a name that answers differently a moment later (DNS rebinding) changes nothing.
 * Redirects are followed by hand, at most five, and the body is read up to MAX_PAGE_BYTES, decompressed.
 * The refusal does not send the model to the browser tool, as it first did: outside a chat with Google content that
 * tool opens loopback and LAN pages without asking whether the user named them, so the hint was a way around this.
 */

export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type PageResponse = { ok: boolean; status: number; url: string; contentType: string; body: string; truncated: boolean; retryAfterMs?: number };
export type PageFetchOptions = {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** A host the user named may be loopback or private: fetch_page asks lib/tools/pageFetch.ts userNamedHost. */
  allowPrivate?: (host: string) => boolean;
  retry?: boolean;
  until?: number;
  beforeAttempt?: () => void;
  onRetry?: (notice: ReadRetryNotice) => void;
};
type Address = { address: string; family: number };

/** A refusal of the address itself: an answer for the model, never a reason to try the page some other way. */
export class PageAddressError extends Error {}

/** A run/deadline refusal cannot be converted into a browser fallback. */
export class PageAdmissionError extends Error {}
export function assertPageReadAllowed(options: Pick<PageFetchOptions, "signal" | "until" | "beforeAttempt">): void {
  options.signal?.throwIfAborted();
  if (options.until !== undefined && Date.now() >= options.until) throw new PageAdmissionError("The page read reached the task's time limit.");
  try { options.beforeAttempt?.(); }
  catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new PageAdmissionError(error instanceof Error ? error.message : "The task no longer permits reading this page.", { cause: error });
  }
}

/** The host as a URL spells it, without IPv6 brackets or a trailing dot. */
const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();

/**
 * Where a URL's host points, every address of it, or why fetch_page may not go there. A host the user named may point
 * at this machine or the local network; nothing else may.
 */
export async function pageAddresses(url: URL, allowPrivate?: (host: string) => boolean): Promise<Address[]> {
  if (!/^https?:$/.test(url.protocol)) throw new PageAddressError("Only http and https URLs can be fetched.");
  if (url.username || url.password) throw new PageAddressError("A URL with a user name or password in it cannot be fetched.");
  const host = bareHost(url);
  const addresses: Address[] = isIP(host) ? [{ address: host, family: isIP(host) }]
    : host === "localhost" || host.endsWith(".localhost") ? [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }]
    : await dns.lookup(host, { all: true });
  if (!addresses.length) throw new Error(`${url.hostname} has no address.`);
  if (addresses.every(item => publicAddress(item.address)) || allowPrivate?.(url.hostname)) return addresses;
  throw new PageAddressError(`${url.hostname} is on this computer or a private network, and fetch_page reads only public web addresses unless the user's own message names that host. Do not reach it another way, by another address, the browser or a command; if the user wants this page, ask them to name its address in a message.`);
}

/** One GET to addresses already checked: the connection cannot go anywhere else, whatever DNS says by then. */
function request(url: URL, addresses: Address[], headers: Record<string, string>, signal?: AbortSignal): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const lookup: LookupFunction = (_host, options, callback) => {
      if (options?.all) callback(null, addresses); else callback(null, addresses[0].address, addresses[0].family);
    };
    // No shared agent: a pooled socket is a connection made for some other check.
    const client = url.protocol === "https:" ? https : http;
    const sent = client.request(url, { method: "GET", headers, signal, lookup, agent: false }, resolve);
    sent.on("error", reject);
    sent.end();
  });
}

function decoded(response: http.IncomingMessage): Readable {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (!encoding || encoding === "identity") return response;
  const decoder = encoding === "gzip" || encoding === "x-gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : null;
  if (!decoder) { response.destroy(); throw new Error(`The server sent the page in an unsupported encoding (${encoding.slice(0, 40)}).`); }
  response.on("error", error => decoder.destroy(error));
  return response.pipe(decoder);
}

/** At most `limit` bytes of the decompressed body; the rest is never read. */
async function readBody(stream: Readable, limit: number, signal?: AbortSignal): Promise<{ body: Buffer; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let bytes = 0, truncated = false;
  const abort = () => stream.destroy(signal?.reason instanceof Error ? signal.reason : new Error("The page request was cancelled."));
  signal?.addEventListener("abort", abort, { once: true });
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (bytes + buffer.length > limit) { chunks.push(buffer.subarray(0, limit - bytes)); bytes = limit; truncated = true; break; }
      chunks.push(buffer); bytes += buffer.length;
    }
  } finally { signal?.removeEventListener("abort", abort); stream.destroy(); }
  signal?.throwIfAborted();
  return { body: Buffer.concat(chunks, bytes), truncated };
}

/**
 * A page over plain HTTP, inside the boundary: each hop is checked and pinned, redirects are followed by hand, the
 * body is capped. `ok`, `status`, `url` and `contentType` are those of the last hop.
 */
export async function fetchPublicPage(target: URL, options: PageFetchOptions = {}): Promise<PageResponse> {
  assertPageReadAllowed(options);
  if (options.until !== undefined) {
    const deadline = AbortSignal.timeout(Math.max(0, Math.ceil(options.until - Date.now())));
    options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline };
  }
  let url = new URL(target);
  const headers = { "accept-encoding": "gzip, deflate, br", ...options.headers };
  let retries = 0;
  const retry = async (reason: string, retryAfterMs?: number) => {
    options.signal?.throwIfAborted();
    const waitMs = options.retry === false ? null : readRetryDelay(retries, retryAfterMs, options.until === undefined ? Infinity : options.until - Date.now());
    if (waitMs === null) return false;
    retries++;
    try { options.onRetry?.({ retry: retries, delayMs: waitMs, reason }); } catch { /* Observers cannot change execution policy. */ }
    options.signal?.throwIfAborted();
    await delay(waitMs, undefined, { signal: options.signal });
    options.signal?.throwIfAborted();
    return options.until === undefined || Date.now() < options.until;
  };
  for (let hop = 0; ;) {
    // Recheck durable cancellation and address permissions before every attempt.
    assertPageReadAllowed(options);
    let page: PageResponse;
    try {
      const addresses = await pageAddresses(url, options.allowPrivate);
      assertPageReadAllowed(options);
      const response = await request(url, addresses, headers, options.signal);
      const status = response.statusCode ?? 0, location = response.headers.location;
      if (REDIRECTS.has(status) && location) {
        response.destroy();
        if (hop++ >= MAX_REDIRECTS) throw new Error(`${url.hostname} redirected more than ${MAX_REDIRECTS} times.`);
        url = new URL(location, url);
        continue;
      }
      const retryAfterMs = retryAfterMilliseconds(response.headers["retry-after"]);
      // The wait instruction is already complete in the headers. Do not let an
      // endless/broken error body turn it into a transport error and browser retry.
      let content: { body: Buffer; truncated: boolean };
      if ((status === 429 || status === 503) && (retryAfterMs ?? 0) > 0) {
        response.destroy(); content = { body: Buffer.alloc(0), truncated: false };
      } else content = await readBody(decoded(response), MAX_PAGE_BYTES, options.signal);
      const { body, truncated } = content;
      page = { ok: status >= 200 && status < 300, status, url: url.toString(), contentType: String(response.headers["content-type"] ?? ""),
        body: new TextDecoder().decode(body), truncated, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
    } catch (error) {
      options.signal?.throwIfAborted();
      const code = transientReadCode(error);
      if (code && await retry(code)) continue;
      throw error;
    }
    if (TRANSIENT_READ_STATUSES.has(page.status) && await retry("HTTP_" + page.status, page.retryAfterMs)) continue;
    return page;
  }
}

/**
 * Whether the user's own words in this conversation name `host`, as an address or a host name. A delegated worker's
 * or coding worker's "user" message is the parent model's, so there the conversation that started it counts.
 */
export function userNamedHost(conversationId: string, host: string): boolean {
  const name = host.replace(/\.$/, "").toLowerCase();
  if (!name) return false;
  let root = conversationId;
  for (let depth = 0; depth < 8; depth++) {
    const parent = getConversationDelegation(root);
    if (!parent) break;
    root = parent.parentConversationId;
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A sentence may end after the host, but `example.com.au` or `localhost.log` does not name `example.com` or
  // `localhost` (review of 2026-10-21: a dot followed by more of a name was accepted).
  const named = new RegExp(`(?<![a-z0-9.-])${escaped}(?![a-z0-9-]|\\.[a-z0-9])`, "i");
  const rows = db().prepare("SELECT content FROM messages WHERE conversation_id=? AND role='user'").all(root) as { content: string }[];
  // Continue and the reviewer's brief are the app's words (lib/agent/continuePrompt.ts): a brief can quote an address that
  // came from a page, and quoting it must not open the private network (review, 2026-10-21).
  return rows.some(row => !isContinuePrompt(row.content) && named.test(row.content));
}
