import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clearSearchKeyRejections, search, searchKeyRejection, searchReady, SNIPPET_CHARS } from "../lib/tools/search.ts";
import { connectionSettings } from "../lib/models/connections.ts";
import { closeDb, createConversation } from "../lib/storage/db.ts";
import { classifyFailure } from "../lib/tools/failures.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { GET as getSettings, POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const saveSettings = async request => settingsRoutePost(await withSettingsRevision(request));
import { POST as testSearch } from "../app/api/agent-settings/test-search/route.ts";
import { GET as capabilities } from "../app/api/capabilities/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const originalEnv = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(() => {
  closeDb(); globalThis.fetch = originalFetch; clearSearchKeyRejections();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SEARCH_PROVIDER: "ollama" });
  delete process.env.SEARCH_OLLAMA_KEY;
  return temp.path;
}
const request = (body, options = {}) => new Request("http://localhost/api/agent-settings/test-search", {
  method: "POST", headers: { "content-type": "application/json", ...options.headers }, body: JSON.stringify(body), signal: options.signal,
});
const validResult = { title: "Source", url: "https://example.com/source", content: "Search evidence." };

test("Ollama search uses its hosted API with only the query, result limit and server-side bearer key", async () => {
  setup(); let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++; assert.equal(url, "https://ollama.com/api/web_search"); assert.equal(init.method, "POST"); assert.equal(init.redirect, "error");
    assert.equal(init.headers.authorization, "Bearer test-ollama-search-key");
    assert.deepEqual(JSON.parse(init.body), { query: "Current research", max_results: 2 });
    assert.ok(init.signal instanceof AbortSignal);
    return Response.json({ results: [null, { ...validResult, url: "javascript:alert(1)" }, { ...validResult, url: "https://user:secret@example.com" },
      { ...validResult, url: "not a URL" }, validResult, { title: "Second", url: "http://example.com/second" }, { ...validResult, title: "Extra" }] });
  };
  assert.equal(searchReady(), false); await assert.rejects(search("Current research"), /Ollama API key/); assert.equal(calls, 0);
  process.env.SEARCH_OLLAMA_KEY = "not-needed"; assert.equal(searchReady(), false);
  process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key"; assert.equal(searchReady(), true);
  assert.deepEqual(await search(" Current research ", 2), [
    { title: "Source", url: validResult.url, snippet: "Search evidence." }, { title: "Second", url: "http://example.com/second", snippet: "" },
  ]);
  assert.equal(calls, 1);
});

test("Ollama search bounds result counts and distinguishes empty from malformed results", async () => {
  setup(); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  let expected;
  globalThis.fetch = async (_url, init) => { assert.equal(JSON.parse(init.body).max_results, expected); return Response.json({ results: [] }); };
  for (const [count, limit] of [[100, 10], [0, 1], [-2, 1], [2.9, 2], [NaN, 6]]) {
    expected = limit; assert.deepEqual(await search("sample", count), []);
  }
  for (const payload of [null, {}, { results: "invalid" }, { error: "test-ollama-search-key", results: [] }]) {
    globalThis.fetch = async () => Response.json(payload);
    await assert.rejects(search("sample"), error => /invalid result list/.test(error.message) && !error.message.includes("test-ollama-search-key"));
  }
  globalThis.fetch = async () => new Response("test-ollama-search-key: invalid JSON");
  await assert.rejects(search("sample"), error => /invalid response/.test(error.message) && !error.message.includes("test-ollama-search-key"));
});

test("Ollama search reports auth/quota/network failures without echoing secrets or silently changing provider", async () => {
  setup(); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  for (const [status, message] of [[401, /API key/], [403, /API key/], [429, /quota|rate limit/], [500, /500/]]) {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response("test-ollama-search-key", { status }); };
    await assert.rejects(search("sample"), error => message.test(error.message) && !error.message.includes("test-ollama-search-key"));
    assert.equal(calls, 1);
  }
  globalThis.fetch = async () => { throw new Error("test-ollama-search-key should never escape a transport exception"); };
  await assert.rejects(search("sample"), error => /connection failed/.test(error.message) && !error.message.includes("test-ollama-search-key"));
});

test("Stop cancels in-flight Ollama search including response body reads", async () => {
  setup(); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  const controller = new AbortController();
  globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
  const pending = search("sample", 2, controller.signal); controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const bodyController = new AbortController();
  globalThis.fetch = async () => ({ ok: true, json: async () => { bodyController.abort(); throw bodyController.signal.reason; } });
  await assert.rejects(search("sample", 2, bodyController.signal), { name: "AbortError" });
});

test("Ollama settings persist, preserve, replace and remove the search key without exposing it", async () => {
  const root = setup(), initial = await (await getSettings()).json();
  const save = connections => saveSettings(request({ ...initial.settings, connections }));
  assert.equal((await save(initial.connections)).status, 400);
  assert.equal(existsSync(join(root, "config.env")), false);
  assert.equal((await save({ ...initial.connections, ollamaSearchApiKey: "test-ollama-search-key" })).status, 200);
  assert.match(readFileSync(join(root, "config.env"), "utf8"), /SEARCH_OLLAMA_KEY=test-ollama-search-key/);
  const saved = await (await getSettings()).json();
  assert.equal(saved.connections.searchProvider, "ollama"); assert.equal(saved.connections.ollamaSearchKeyConfigured, true);
  assert.ok(!JSON.stringify(saved).includes("test-ollama-search-key"));
  assert.equal((await save(saved.connections)).status, 200); assert.equal(process.env.SEARCH_OLLAMA_KEY, "test-ollama-search-key");
  assert.equal((await save({ ...saved.connections, ollamaSearchApiKey: "test-new-key", removeOllamaSearchKey: true })).status, 400);
  assert.equal(process.env.SEARCH_OLLAMA_KEY, "test-ollama-search-key");
  assert.equal((await save({ ...saved.connections, ollamaSearchApiKey: "test-new-key" })).status, 200);
  assert.equal(process.env.SEARCH_OLLAMA_KEY, "test-new-key");
  assert.equal((await save({ ...saved.connections, removeOllamaSearchKey: true })).status, 400);
  assert.equal((await save({ ...saved.connections, searchProvider: "duckduckgo", removeOllamaSearchKey: true })).status, 200);
  assert.equal(connectionSettings().ollamaSearchKeyConfigured, false); assert.equal(process.env.SEARCH_OLLAMA_KEY, "");
});

test("Ollama search test uses an unsaved or saved key without changing the selected provider or persisting the draft", async () => {
  const root = setup(); process.env.SEARCH_PROVIDER = "duckduckgo";
  let expectedKey = "test-unsaved-key", calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++; assert.equal(init.headers.authorization, `Bearer ${expectedKey}`);
    assert.deepEqual(JSON.parse(init.body), { query: "Ollama", max_results: 1 });
    return Response.json({ results: [validResult] });
  };
  const response = await testSearch(request({ searchProvider: "ollama", ollamaSearchApiKey: expectedKey }));
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { provider: "ollama", resultCount: 1 });
  assert.equal(process.env.SEARCH_PROVIDER, "duckduckgo"); assert.equal(process.env.SEARCH_OLLAMA_KEY, undefined);
  assert.equal(existsSync(join(root, "config.env")), false);
  process.env.SEARCH_OLLAMA_KEY = expectedKey = "test-saved-key";
  assert.equal((await testSearch(request({ searchProvider: "ollama" }))).status, 200);
  assert.equal((await testSearch(request({ searchProvider: "ollama", removeOllamaSearchKey: true }))).status, 400);
  assert.equal(calls, 2); assert.equal(process.env.SEARCH_OLLAMA_KEY, "test-saved-key");
});

test("Ollama search test rejects cross-origin, invalid drafts and provider errors without leaking keys", async () => {
  setup(); globalThis.fetch = async () => { throw new Error("No request expected"); };
  assert.equal((await testSearch(request({ searchProvider: "ollama" }, { headers: { origin: "https://other.example" } }))).status, 403);
  for (const draft of [null, { searchProvider: "google" }, { searchProvider: "ollama", ollamaSearchApiKey: 42 },
    { searchProvider: "ollama", ollamaSearchApiKey: "test-key", removeOllamaSearchKey: true }]) assert.equal((await testSearch(request(draft))).status, 400);
  globalThis.fetch = async () => new Response("test-ollama-search-key", { status: 401 });
  const response = await testSearch(request({ searchProvider: "ollama", ollamaSearchApiKey: "test-ollama-search-key" }));
  assert.equal(response.status, 400); assert.ok(!(await response.text()).includes("test-ollama-search-key"));
});

// From 2026-10-19 the owner's Ollama key was refused on every research run: each web_search cost a round, the run ended
// as an explained blocker, and Settings still called search ready.
const duckDuckGoPage = '<table><tr><td><a rel="nofollow" href="https://example.com/fallback" class="result-link">Fallback source</a></td></tr><tr><td class="result-snippet">Fallback evidence.</td></tr></table>';
const searchLine = async () => (await (await capabilities(new Request("http://localhost/api/capabilities"))).json()).capabilities.find(item => item.id === "search");
test("a refused search key answers from DuckDuckGo with a note, is shown in capabilities and Settings, and clears on save", async () => {
  setup(); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  const calls = [], conversationId = createConversation("Search fixture").id;
  globalThis.fetch = async url => {
    calls.push(String(url));
    return String(url) === "https://ollama.com/api/web_search" ? new Response("test-ollama-search-key", { status: 401 }) : new Response(duckDuckGoPage, { headers: { "content-type": "text/html" } });
  };
  assert.deepEqual(await searchLine(), { id: "search", icon: "search", label: "Web search", note: "Ollama", ready: true });
  const first = await executeTool("web_search", { query: "Current research" }, { conversationId });
  assert.deepEqual(calls, ["https://ollama.com/api/web_search", "https://lite.duckduckgo.com/lite/"], "the refusal costs no round: the same call falls back");
  assert.equal(first.result.provider, "duckduckgo");
  assert.deepEqual(first.result.results.map(result => result.url), ["https://example.com/fallback"]);
  assert.match(first.result.note, /rejected the API key[\s\S]*DuckDuckGo instead[\s\S]*Settings > Jev, X & search; do not retry ollama/);
  assert.match(first.detail, /DuckDuckGo fallback: search key rejected/);
  await executeTool("web_search", { query: "More research" }, { conversationId });
  assert.equal(calls.filter(url => url.includes("ollama.com")).length, 1, "remembered: Ollama is not asked again with the same key");

  const line = await searchLine();
  assert.equal(line.ready, false); assert.match(line.note, /Ollama key rejected/);
  const shown = await (await getSettings()).json();
  assert.equal(shown.connections.searchKeyRejected.provider, "ollama"); assert.match(shown.connections.searchKeyRejected.message, /rejected the API key/);
  assert.ok(!JSON.stringify(shown).includes("test-ollama-search-key"));
  assert.equal(classifyFailure(shown.connections.searchKeyRejected.message).class, "configuration");

  process.env.SEARCH_OLLAMA_KEY = "test-replaced-key"; assert.equal(searchKeyRejection(), null, "a replaced key is not the refused one");
  process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key"; assert.ok(searchKeyRejection());
  assert.equal((await saveSettings(request({ ...shown.settings, connections: shown.connections }))).status, 200);
  assert.equal(searchKeyRejection(), null, "saving search settings gives the key another chance");
  globalThis.fetch = async url => { calls.push(String(url)); return Response.json({ results: [validResult] }); };
  const healed = await executeTool("web_search", { query: "Current research" }, { conversationId });
  assert.equal(healed.result.provider, "ollama"); assert.equal(healed.result.note, undefined);
});

test("a refused key whose DuckDuckGo fallback fails too is a configuration failure, and other failures do not fall back", async () => {
  setup(); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  const conversationId = createConversation("Search fixture").id;
  globalThis.fetch = async url => String(url) === "https://ollama.com/api/web_search" ? new Response("", { status: 403 }) : new Response("", { status: 503 });
  await assert.rejects(executeTool("web_search", { query: "Current research" }, { conversationId }), error => {
    assert.match(error.message, /rejected the API key[\s\S]*DuckDuckGo fallback failed as well: DuckDuckGo returned 503/);
    assert.equal(classifyFailure(error.message).class, "configuration");
    assert.match(classifyFailure(error.message).recovery, /do not retry/);
    return true;
  });
  clearSearchKeyRejections();
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("", { status: 429 }); };
  await assert.rejects(executeTool("web_search", { query: "Current research" }, { conversationId }), /quota or rate limit/);
  assert.equal(calls, 1, "a quota is not a refused key: no fallback, nothing remembered"); assert.equal(searchKeyRejection(), null);
  assert.equal(classifyFailure("Google search via Serper rejected the API key. Check it in Settings.").class, "configuration");
});

// Review 2026-10-21: Google answers an unknown key with 400, which was a plain error: nothing remembered, no fallback.
test("Google Custom Search's 400 for an invalid key is a refused key; another 400 is not", async () => {
  setup(); Object.assign(process.env, { SEARCH_PROVIDER: "google-cse", SEARCH_GOOGLE_KEY: "test-google-key", SEARCH_GOOGLE_CX: "test-engine" });
  const conversationId = createConversation("Search fixture").id, invalid = { error: { code: 400, message: "API key not valid. Please pass a valid API key.",
    errors: [{ message: "API key not valid. Please pass a valid API key.", domain: "global", reason: "badRequest" }], status: "INVALID_ARGUMENT",
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }] } };
  let body = invalid;
  globalThis.fetch = async url => String(url).startsWith("https://customsearch.googleapis.com/") ? Response.json(body, { status: 400 }) : new Response(duckDuckGoPage, { headers: { "content-type": "text/html" } });
  const first = await executeTool("web_search", { query: "Current research" }, { conversationId });
  assert.equal(first.result.provider, "duckduckgo"); assert.match(first.result.note, /Google Custom Search rejected the API key/);
  assert.equal(searchKeyRejection("google-cse").provider, "google-cse");
  assert.equal(classifyFailure(searchKeyRejection("google-cse").message).class, "configuration");
  clearSearchKeyRejections();
  body = { error: { code: 400, message: "Request contains an invalid argument.", errors: [{ reason: "invalid" }], status: "INVALID_ARGUMENT" } };
  await assert.rejects(executeTool("web_search", { query: "Current research" }, { conversationId }), /rejected this request\. Check the API key, engine ID/);
  assert.equal(searchKeyRejection("google-cse"), null, "a wrong engine ID is not a refused key");
});

test("a search result hands on a bounded snippet, however much text the provider returned for it", async () => {
  // Ollama's search returns a page's whole text as a result's content. In the owner's runs up to 2026-12-15 one
  // web_search result averaged 250,000 characters, and every later request of the run carried it again.
  setup(); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  const page = "Whole page. ".repeat(60000), exact = "x".repeat(SNIPPET_CHARS), split = `${"y".repeat(SNIPPET_CHARS - 1)}\u{1F600} and more`;
  globalThis.fetch = async () => Response.json({ results: [{ ...validResult, content: page }, validResult,
    { ...validResult, title: "Exact", content: exact }, { ...validResult, title: "Split", content: split }] });
  const results = await search("Current research", 4);
  assert.equal(page.length, 720000);
  assert.equal(results[0].snippet, `${page.slice(0, SNIPPET_CHARS).trimEnd()}…`, "the start of the text, marked as cut");
  assert.ok(results[0].snippet.length <= SNIPPET_CHARS + 1);
  assert.equal(results[1].snippet, "Search evidence.", "a short snippet is handed on as it came");
  assert.equal(results[2].snippet, exact, "text of exactly the bound is not marked as cut");
  assert.equal(results[3].snippet, `${"y".repeat(SNIPPET_CHARS - 1)}…`, "a character is not cut in half");
  const conversationId = createConversation("Bounded search").id;
  const { result } = await executeTool("web_search", { query: "Current research", count: 4 }, { conversationId });
  assert.ok(JSON.stringify(result).length < 4 * (SNIPPET_CHARS + 1000), "what the model reads of one search is bounded");
  assert.equal(result.results.length, 4, "every result is still there, with its address to fetch");
});
