import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { search, searchReady } from "../lib/search.ts";
import { connectionSettings } from "../lib/connections.ts";
import { closeDb } from "../lib/db.ts";
import { GET as getSettings, POST as saveSettings } from "../app/api/agent-settings/route.ts";
import { POST as testSearch } from "../app/api/agent-settings/test-search/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const originalEnv = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(() => {
  closeDb(); globalThis.fetch = originalFetch;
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
