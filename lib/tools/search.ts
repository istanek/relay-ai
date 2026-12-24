/**
 * Web search, behind one function so the provider is a config line.
 *
 * DuckDuckGo's lite endpoint is the default because it needs no key and no
 * account - the app should do something useful the first time it is opened.
 * Other providers can be selected independently of the chat model.
 */

import { createHash } from "node:crypto";
import { combinedSignal } from "../platform/limits";
import { fetchPublicPage, MAX_PAGE_BYTES, PageAddressError, PageAdmissionError, assertPageReadAllowed, type PageResponse, type PageFetchOptions } from "./pageFetch";
import { sourcePageIssue, type SourcePageIssue } from "../review/sourcePageQuality";

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

const TIMEOUT_MS = 15000;

function decodeEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/**
 * The lite page is a table: a row carrying the link, then a row carrying the
 * snippet. Adverts mark themselves with their own row class and point at
 * DuckDuckGo's redirector, so both checks are worth keeping - the class has
 * changed before, and the redirect is what actually makes a result useless.
 */
function parseDuckDuckGo(html: string, count: number): SearchResult[] {
  const rows = html.split(/<tr\b/i).slice(1);
  const results: SearchResult[] = [];
  let pending: SearchResult | null = null;

  for (const row of rows) {
    const sponsored = /class=["']result-sponsored/i.test(row);

    const href =
      row.match(/<a[^>]*class=["']result-link["'][^>]*href=["']([^"']+)["']/i)?.[1] ??
      row.match(/<a[^>]*href=["']([^"']+)["'][^>]*class=["']result-link["']/i)?.[1];

    if (href && !sponsored) {
      const url = decodeEntities(href);
      const title = decodeEntities(
        (row.match(/class=["']result-link["'][^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? "").replace(/<[^>]+>/g, ""),
      ).trim();

      if (title && !/duckduckgo\.com\/(y\.js|duckduckgo-help-pages)/.test(url)) {
        pending = { title, url, snippet: "" };
        results.push(pending);
      }
      continue;
    }

    const snippet = row.match(/class=["']result-snippet["'][^>]*>([\s\S]*?)<\/td>/i);
    if (snippet && pending && !sponsored) {
      pending.snippet = decodeEntities(snippet[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      pending = null;
    }
  }

  return results.slice(0, count);
}

async function searchDuckDuckGo(query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
  const response = await fetch("https://lite.duckduckgo.com/lite/", {
    method: "POST",
    headers: {
      "user-agent": UA,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ q: query }),
    signal: combinedSignal(signal, TIMEOUT_MS),
  });

  if (!response.ok) throw new Error(`DuckDuckGo returned ${response.status}.`);
  const html = await response.text(), results = parseDuckDuckGo(html, count);
  // An empty list is an answer only from a result page, which carries the search box again. DuckDuckGo refuses an automatic
  // search with 202, which is "ok", and a puzzle for people without that box: until 2026-12-23 it read as "0 results", in
  // all 17 searches of the Terminal-Bench runs. Said as it is, never worked around (classified in lib/tools/failures.ts).
  const refused = response.status === 202 || /<form\b[^>]*\bid=["']challenge-form["']/i.test(html);
  if (results.length || (!refused && /<input\b[^>]*\bname=["']q["']/i.test(html))) return results;
  throw new Error(`${refused ? "DuckDuckGo refused this search: it sent a check for people instead of results" : "DuckDuckGo sent a page without a result list"}`
    + ` (HTTP ${response.status}). This does not mean that nothing was found. Another search provider can be chosen in Settings > Search.`);
}

async function searchBrave(query: string, count: number, key: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));

  const response = await fetch(url, {
    headers: { accept: "application/json", "x-subscription-token": key },
    signal: combinedSignal(signal, TIMEOUT_MS),
  });

  if (response.status === 401 || response.status === 403) throw new SearchKeyRejectedError("Brave Search rejected the API key. Check it in Settings.");
  if (!response.ok) throw new Error(`Brave returned ${response.status}.`);
  const data = await response.json().catch(() => null);

  return (data?.web?.results ?? [])
    .slice(0, count)
    .map((entry: { title?: string; url?: string; description?: string }) => ({
      title: String(entry.title ?? ""),
      url: String(entry.url ?? ""),
      snippet: String(entry.description ?? "").replace(/<[^>]+>/g, ""),
    }));
}

async function searchSearxng(query: string, count: number, base: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const url = new URL(base.replace(/\/$/, "") + "/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");

  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: combinedSignal(signal, TIMEOUT_MS),
  });

  // SearXNG refuses JSON unless `json` is added to its settings.yml formats -
  // a 403 here almost always means that, not a bad URL.
  if (!response.ok) {
    throw new Error(
      response.status === 403
        ? "SearXNG returned 403. Add `json` to the formats list in its settings.yml."
        : `SearXNG returned ${response.status}.`,
    );
  }

  const data = await response.json().catch(() => null);
  return (data?.results ?? [])
    .slice(0, count)
    .map((entry: { title?: string; url?: string; content?: string }) => ({
      title: String(entry.title ?? ""),
      url: String(entry.url ?? ""),
      snippet: String(entry.content ?? ""),
    }));
}

export function searchProvider() {
  return (process.env.SEARCH_PROVIDER ?? "duckduckgo").toLowerCase();
}

export function searchReady() {
  const provider = searchProvider();
  return provider === "ollama" ? Boolean(process.env.SEARCH_OLLAMA_KEY?.trim() && process.env.SEARCH_OLLAMA_KEY.trim() !== "not-needed")
    : provider === "google-cse" ? Boolean(process.env.SEARCH_GOOGLE_KEY && process.env.SEARCH_GOOGLE_CX)
    : provider === "google" ? Boolean(process.env.SEARCH_SERPER_KEY) : provider === "brave" ? Boolean(process.env.SEARCH_BRAVE_KEY)
    : provider === "searxng" ? Boolean(process.env.SEARCH_SEARXNG_URL) : true;
}

/** A 401/403 from a keyed provider, or Google's 400 for an invalid key: the credentials, not the query or the network. Only Settings can change that. */
export class SearchKeyRejectedError extends Error {}
/**
 * A search key its provider refused. From 2026-10-19 the owner's Ollama key was refused on every research run, yet
 * web_search stayed on offer, each call cost a round, and Settings and the capabilities strip still said search was ready.
 * Remembered per provider and for that exact key (a hash of it, never the key), so a replaced key or another provider no
 * longer matches, and saving search settings clears it (app/api/agent-settings). In memory: after a restart the first
 * search finds out again, and falls back in that same call. On globalThis so every route bundle sees the same record.
 */
type KeyRejection = { fingerprint: string; since: number; message: string };
const shared = globalThis as typeof globalThis & { sparkSearchKeyRejections?: Map<string, KeyRejection> };
const keyRejections = () => shared.sparkSearchKeyRejections ??= new Map();
const PROVIDER_KEYS: Record<string, string[]> = { ollama: ["SEARCH_OLLAMA_KEY"], google: ["SEARCH_SERPER_KEY"], "google-cse": ["SEARCH_GOOGLE_KEY", "SEARCH_GOOGLE_CX"], brave: ["SEARCH_BRAVE_KEY"] };
const keyFingerprint = (provider: string) => createHash("sha256").update((PROVIDER_KEYS[provider] ?? []).map(name => process.env[name]?.trim() ?? "").join("\0")).digest("hex");
export function searchKeyRejection(provider = searchProvider()): { provider: string; since: number; message: string } | null {
  const known = keyRejections().get(provider);
  return known && known.fingerprint === keyFingerprint(provider) ? { provider, since: known.since, message: known.message } : null;
}
export function clearSearchKeyRejections(): void { keyRejections().clear(); }

async function searchGoogle(query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
  const key = process.env.SEARCH_SERPER_KEY;
  if (!key) throw new Error("Add a Serper API key in Settings to search Google.");
  const response = await fetch("https://google.serper.dev/search", { method: "POST", redirect: "error",
    headers: { "content-type": "application/json", "X-API-KEY": key }, body: JSON.stringify({ q: query, num: Math.max(1, Math.min(10, count)) }),
    signal: combinedSignal(signal, TIMEOUT_MS) });
  if (response.status === 401 || response.status === 403) throw new SearchKeyRejectedError("Google search via Serper rejected the API key. Check it in Settings.");
  if (!response.ok) throw new Error(response.status === 429 ? "Google search via Serper reached its quota or rate limit." : `Google search via Serper returned ${response.status}.`);
  const data = await response.json();
  if (!Array.isArray(data.organic)) {
    if (data.organic === undefined && !data.message && !data.error && data.searchParameters) return [];
    throw new Error("Google search via Serper returned an invalid result list.");
  }
  return data.organic.filter((entry: { link?: unknown; title?: unknown }) => typeof entry?.link === "string" && /^https?:\/\//i.test(entry.link) && typeof entry.title === "string")
    .slice(0, count).map((entry: { title: string; link: string; snippet?: string }) => ({ title: entry.title, url: entry.link, snippet: String(entry.snippet || "") }));
}

async function searchGoogleCse(query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
  const key = process.env.SEARCH_GOOGLE_KEY, cx = process.env.SEARCH_GOOGLE_CX;
  if (!key || !cx) throw new Error("Add a Google Custom Search API key and Search engine ID (cx) in Settings.");
  const url = new URL("https://customsearch.googleapis.com/customsearch/v1");
  url.search = new URLSearchParams({ key, cx, q: query, num: String(Math.max(1, Math.min(10, count))) }).toString();
  let response: Response;
  try { response = await fetch(url, { redirect: "error", signal: combinedSignal(signal, TIMEOUT_MS) }); }
  catch { signal?.throwIfAborted(); throw new Error("Could not reach Google Custom Search (connection failed or timed out)."); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const reasons = data?.error?.errors?.map((item: { reason?: string }) => item?.reason) || [];
    if (response.status === 429 || reasons.some((reason: string) => /quota|limit/i.test(reason))) throw new Error("Google Custom Search quota or rate limit reached. Check the project's daily quota in Google Cloud.");
    // Google answers a key it does not know with 400, not 401/403 (review 2026-10-21): API_KEY_INVALID in error.details,
    // keyInvalid in older APIs. Any other 400 is the request itself, such as an engine ID, and is not remembered.
    const details = Array.isArray(data?.error?.details) ? data.error.details.map((item: { reason?: string }) => item?.reason) : [];
    if (response.status === 400 && [...reasons, ...details].some(reason => reason === "API_KEY_INVALID" || reason === "keyInvalid")) {
      throw new SearchKeyRejectedError("Google Custom Search rejected the API key. Check it in Settings.");
    }
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      const message = "Google Custom Search rejected this request. Check the API key, engine ID and existing API access in Google Cloud.";
      throw response.status === 400 ? new Error(message) : new SearchKeyRejectedError(message);
    }
    throw new Error(`Google Custom Search returned ${response.status}.`);
  }
  if (!Array.isArray(data?.items)) {
    if (data?.searchInformation && data.items === undefined) return [];
    throw new Error("Google Custom Search returned an invalid result list.");
  }
  return data.items.filter((entry: { link?: unknown; title?: unknown }) => typeof entry?.link === "string" && /^https?:\/\//i.test(entry.link) && typeof entry.title === "string")
    .slice(0, count).map((entry: { title: string; link: string; snippet?: string }) => ({ title: entry.title, url: entry.link, snippet: String(entry.snippet || "") }));
}

/** Ollama's hosted search API; model-server URLs and chat credentials are separate. */
export async function searchOllama(query: string, count = 6, signal?: AbortSignal, key = process.env.SEARCH_OLLAMA_KEY?.trim() || ""): Promise<SearchResult[]> {
  if (!key || key === "not-needed") throw new Error("Add an Ollama API key in Settings to use Ollama web search.");
  const text = query.trim();
  if (!text) throw new Error("Enter a search query.");
  const limit = Number.isFinite(count) ? Math.max(1, Math.min(10, Math.trunc(count))) : 6;
  const requestSignal = combinedSignal(signal, TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch("https://ollama.com/api/web_search", { method: "POST", redirect: "error",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ query: text, max_results: limit }), signal: requestSignal });
  } catch {
    requestSignal.throwIfAborted();
    throw new Error("Could not reach Ollama web search (connection failed).");
  }
  if (response.status === 401 || response.status === 403) throw new SearchKeyRejectedError("Ollama web search rejected the API key. Check your Ollama account key in Settings.");
  if (!response.ok) throw new Error(response.status === 429 ? "Ollama web search reached its quota or rate limit." : `Ollama web search returned ${response.status}.`);
  let data;
  try { data = await response.json(); }
  catch { requestSignal.throwIfAborted(); throw new Error("Ollama web search returned an invalid response."); }
  if (!Array.isArray(data?.results) || data?.error) throw new Error("Ollama web search returned an invalid result list.");
  return data.results.filter((entry: { url?: unknown; title?: unknown } | null) => {
    if (typeof entry?.url !== "string" || typeof entry.title !== "string") return false;
    try { const url = new URL(entry.url); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  }).slice(0, limit).map((entry: { title: string; url: string; content?: unknown }) => ({
    title: entry.title, url: entry.url, snippet: typeof entry.content === "string" ? entry.content : "",
  }));
}

/**
 * The most of one result's text that a search hands on. A snippet says whether a result is worth opening; the page
 * itself comes from fetch_page, which has its own bound. Ollama's search returns each page's whole text as the
 * result's content: in the owner's runs up to 2026-12-15 a web_search result averaged 250,000 characters and the
 * largest was 1.1 million, and a run sends every earlier result again with each later request.
 */
export const SNIPPET_CHARS = 2000;
const boundSnippets = (results: SearchResult[]): SearchResult[] => results.map(result => result.snippet.length <= SNIPPET_CHARS ? result
  : { ...result, snippet: `${result.snippet.slice(0, SNIPPET_CHARS).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…` });

export async function search(query: string, count = 6, signal?: AbortSignal): Promise<SearchResult[]> {
  const provider = searchProvider();
  try { return boundSnippets(await searchWith(provider, query, count, signal)); } catch (error) {
    // The first refusal is kept, with its time, until the key changes or search settings are saved.
    if (error instanceof SearchKeyRejectedError && !searchKeyRejection(provider)) keyRejections().set(provider, { fingerprint: keyFingerprint(provider), since: Date.now(), message: error.message });
    throw error;
  }
}

/**
 * web_search as the agent gets it: the selected provider, or DuckDuckGo while that provider's key stands rejected, with
 * a note that says so. The note asks the model to tell the user once, because only Settings can fix it; the provider is
 * never changed silently, and the result names the one that answered.
 */
export async function agentSearch(query: string, count = 6, signal?: AbortSignal): Promise<{ results: SearchResult[]; provider: string; note?: string }> {
  const provider = searchProvider();
  let rejected = searchKeyRejection(provider)?.message;
  if (!rejected) {
    try { return { results: await search(query, count, signal), provider }; } catch (error) {
      if (!(error instanceof SearchKeyRejectedError)) throw error;
      rejected = error.message;
    }
  }
  try {
    return { results: boundSnippets(await searchDuckDuckGo(query, count, signal)), provider: "duckduckgo",
      note: `${rejected} These results come from DuckDuckGo instead. Tell the user once that the key needs replacing in Settings > Search; do not retry ${provider}.` };
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`${rejected} The DuckDuckGo fallback failed as well: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function searchWith(provider: string, query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
  if (provider === "ollama") return searchOllama(query, count, signal);
  if (provider === "google") return searchGoogle(query, count, signal);
  if (provider === "google-cse") return searchGoogleCse(query, count, signal);

  if (provider === "brave") {
    const key = process.env.SEARCH_BRAVE_KEY ?? "";
    if (!key) throw new Error("SEARCH_PROVIDER is brave but SEARCH_BRAVE_KEY is not set.");
    return searchBrave(query, count, key, signal);
  }

  if (provider === "searxng") {
    const base = process.env.SEARCH_SEARXNG_URL ?? "";
    if (!base) throw new Error("SEARCH_PROVIDER is searxng but SEARCH_SEARXNG_URL is not set.");
    return searchSearxng(query, count, base, signal);
  }

  return searchDuckDuckGo(query, count, signal);
}

function htmlToText(body: string): string {
  return decodeEntities(
    body
      .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      // Block-level tags become newlines so paragraphs survive as paragraphs.
      .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

const titleOf = (body: string, fallback: string) =>
  decodeEntities(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? fallback).trim();

/**
 * The window can lend its own Chromium for a page that plain HTTP cannot read.
 *
 * The shell installs this when it starts, and nothing else knows it exists: in
 * `npm run dev` there is no Electron and every page goes over plain HTTP, which
 * is the fallback anyway. That keeps the rule this project started with - the
 * logic is on the server and the shell stays replaceable - while still using
 * the browser that is already sitting in the application.
 */
type RenderHook = (url: string, timeoutMs: number, signal?: AbortSignal) => Promise<{ html: string; url: string; truncated?: boolean }>;

const renderHook = () =>
  (globalThis as { __sparkChatRenderPage?: RenderHook }).__sparkChatRenderPage;

export const canRenderPages = () => Boolean(renderHook());

/** Below this, a page that returned plenty of HTML has almost certainly not run yet. */
const THIN_TEXT_CHARS = 600;

/**
 * A page, as text. Plain HTTP first, because it is faster and costs nothing;
 * the browser only comes out when the answer looks like a bot wall or like
 * markup that has not been run.
 */
export async function fetchPage(target: string, signal?: AbortSignal, options: Omit<PageFetchOptions, "signal" | "headers"> = {}): Promise<{
  title: string;
  text: string;
  url: string;
  rendered: boolean;
  truncated?: boolean;
}> {
  const url = new URL(target);
  if (!/^https?:$/.test(url.protocol)) throw new Error("Only http and https URLs can be fetched.");
  const checkAdmission = () => assertPageReadAllowed({ ...options, signal });
  checkAdmission();

  let response: PageResponse | null = null;
  let body = "";
  let failure = "";
  // A page on a host the user named on this machine or the local network is read over plain HTTP only: the window's
  // browser refuses such addresses (electron/page-renderer.js).
  let privateHost = false;

  try {
    // Public addresses only, each hop checked and pinned, the body capped (lib/tools/pageFetch.ts).
    response = await fetchPublicPage(url, {
      ...options,
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain" },
      allowPrivate: host => (privateHost = Boolean(options.allowPrivate?.(host))),
      signal: combinedSignal(signal, TIMEOUT_MS),
    });
    body = response.body;
  } catch (error) {
    checkAdmission();
    // A refused address is the answer: the browser fallback must not go there instead.
    if (error instanceof PageAddressError || error instanceof PageAdmissionError || (error instanceof Error && error.name === "AbortError")) throw error;
    failure = error instanceof Error ? error.message : String(error);
  }
  checkAdmission();

  const type = response?.contentType ?? "";
  // A busy server's explicit wait must not be bypassed through the browser.
  if (response && !response.ok && (response.status === 429 || response.status === 503) && (response.retryAfterMs ?? 0) > 0) {
    throw new Error(`${url.hostname} returned ${response.status} and requested a later retry. No browser fallback was started.`);
  }
  const truncated = response?.truncated ? { truncated: true } : {};

  if (response?.ok && !/html/i.test(type)) {
    return { title: url.hostname, text: body, url: response.url, rendered: false, ...truncated };
  }

  const text = response?.ok ? htmlToText(body) : "";
  const page = { title: titleOf(body, url.hostname), text, url: response?.url || url.toString(), rendered: false, ...truncated };
  const plainIssue = response?.ok ? sourcePageIssue(page) : null;
  let renderedIssue: SourcePageIssue | null = null;

  // Worth a browser: nothing came back, the server said no, or there is barely
  // any text but plenty of script - which is what a page that has not run yet
  // looks like from here.
  const thin = text.length < THIN_TEXT_CHARS && /<script/i.test(body);
  const blocked = !response?.ok || !!plainIssue;

  if ((blocked || thin) && renderHook() && !privateHost) {
    checkAdmission();
    try {
      const timeoutMs = Math.min(20000, options.until === undefined ? Infinity : Math.max(1, Math.ceil(options.until - Date.now())));
      const rendered = await renderHook()!(url.toString(), timeoutMs, combinedSignal(signal, timeoutMs));
      checkAdmission();
      // The window cuts its markup at the same size (electron/page-renderer.js); this holds for any other hook too.
      const cut = rendered.truncated || rendered.html.length > MAX_PAGE_BYTES, html = rendered.html.slice(0, MAX_PAGE_BYTES);
      const renderedPage = { title: titleOf(html, url.hostname), text: htmlToText(html), url: rendered.url, rendered: true, ...(cut ? { truncated: true } : {}) };
      renderedIssue = sourcePageIssue(renderedPage);
      // A larger outage/login/challenge page is still not source content. A successful
      // recovery may be shorter than the original interstitial and remains usable.
      if (!renderedIssue && renderedPage.text && (renderedPage.text.length > text.length || plainIssue)) return renderedPage;
    } catch (error) {
      checkAdmission();
      if (error instanceof PageAdmissionError || (error instanceof Error && error.name === "AbortError")) throw error;
      // Fall through to whatever plain HTTP managed.
      failure ||= error instanceof Error ? error.message : String(error);
    }
  }

  if (plainIssue || (blocked && renderedIssue)) throw new Error((renderedIssue || plainIssue)!.message);
  if (!response) throw new Error(`${url.hostname} could not be reached. ${failure}`.trim());
  if (!response.ok) {
    throw new Error(
      `${url.hostname} returned ${response.status}${
        renderHook() ? ", and rendering it in the window did not help either" : ""
      }.`,
    );
  }

  return page;
}
