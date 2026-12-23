import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { clearSearchKeyRejections, search } from "../lib/tools/search.ts";
import { closeDb, createConversation } from "../lib/storage/db.ts";
import { classifyFailure } from "../lib/tools/failures.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * DuckDuckGo, the search that needs no key, refuses automated searches with a puzzle page and status 202. Both the status
 * and the page went through as an empty list, so the model read "0 results" and told the user that the web has nothing:
 * all 17 searches of the Terminal-Bench runs of 3.3.0 and 3.4.0 ended that way (found 2026-12-23).
 */
const originalEnv = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(() => {
  closeDb(); globalThis.fetch = originalFetch; clearSearchKeyRejections();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup(provider = "duckduckgo") {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SEARCH_PROVIDER: provider });
}
const answer = (body, status = 200) => { globalThis.fetch = async () => new Response(body, { status, headers: { "content-type": "text/html; charset=UTF-8" } }); };

const page = inner => `<!DOCTYPE html><html lang="en"><head><title>DuckDuckGo</title></head><body><center id="lite_wrapper">${inner}</center></body></html>`;
/** The search box as lite.duckduckgo.com sent it on 2026-12-23. */
const box = `<form action="/lite/" method="post"><input class='query' type="text" size="40" name="q" autocomplete="off" value="anomaly challenge-form" /><input class='submit' type="submit" value="Search" /></form>`;
const row = `<table><tr><td><a rel="nofollow" href="https://example.com/a?b=1&amp;c=2" class='result-link'>First <b>source</b></a></td></tr><tr><td class='result-snippet'>Some &quot;evidence&quot;.</td></tr></table>`;
/** The refusal as it came on 2026-12-23 with status 202, without its one-time values and most of its pictures. */
const puzzle = page(`<a class="header-url" href="/lite/"><span class="header">DuckDuckGo</span></a>
  <form id="img-form" action="//duckduckgo.com/anomaly.js?sv=lite&cc=sre&q=current research" target="ifr" method="POST"></form>
  <form id="challenge-form" action="//duckduckgo.com/anomaly.js?sv=lite&cc=sre&q=current research" method="POST"><div class="anomaly-modal__mask">
    <div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div>
    <div class="anomaly-modal__description">Please complete the following challenge to confirm this search was made by a human.</div>
    <input type="hidden" name="ct" value="x"><input type="checkbox" class="anomaly-modal__check" name="image-check_1" id="image-check_1"></div></form>`);

test("a refused DuckDuckGo search is an error that says so, not an empty result", async () => {
  setup(); const conversationId = createConversation("Search fixture").id;
  for (const [status, body] of [[202, puzzle], [200, puzzle], [202, page("")]]) {
    answer(body, status);
    await assert.rejects(executeTool("web_search", { query: "current research" }, { conversationId }), error => {
      assert.match(error.message, new RegExp(`^DuckDuckGo refused this search: .*\\(HTTP ${status}\\)\\. This does not mean that nothing was found\\..*Settings > Search`));
      assert.doesNotMatch(error.message, /anomaly|puzzle|Unfortunately/, "no text of the page reaches the model");
      const { class: kind, recovery } = classifyFailure(error.message);
      assert.equal(kind, "configuration"); assert.match(recovery, /Do not search again in this run\./);
      return true;
    });
  }
});

test("a DuckDuckGo page that is no result page is an error too", async () => {
  setup(); answer(page("<h1>We will be back soon</h1>"));
  await assert.rejects(search("current research"), error => /^DuckDuckGo sent a page without a result list \(HTTP 200\)/.test(error.message) && classifyFailure(error.message).class === "configuration");
  answer("", 503); await assert.rejects(search("current research"), /^Error: DuckDuckGo returned 503\.$/);
});

test("a DuckDuckGo result page still gives its results, and an empty one an empty list", async () => {
  setup(); answer(page(box + row));
  assert.deepEqual(await search("current research"), [{ title: "First source", url: "https://example.com/a?b=1&c=2", snippet: 'Some "evidence".' }]);
  // The box repeats the query, so words of the refusal in it do not make a refusal.
  answer(page(`${box}<table><tr><td>No results.</td></tr></table>`));
  assert.deepEqual(await search("current research"), []);
  const { result } = await executeTool("web_search", { query: "current research" }, { conversationId: createConversation("Search fixture").id });
  assert.equal(result.provider, "duckduckgo"); assert.deepEqual(result.results, []);
});

test("where DuckDuckGo stands in for a provider with a refused key, its own refusal is named beside the key", async () => {
  setup("ollama"); process.env.SEARCH_OLLAMA_KEY = "test-ollama-search-key";
  globalThis.fetch = async url => String(url).includes("ollama.com") ? new Response("", { status: 401 }) : new Response(puzzle, { status: 202 });
  await assert.rejects(executeTool("web_search", { query: "current research" }, { conversationId: createConversation("Search fixture").id }), error => {
    assert.match(error.message, /rejected the API key[\s\S]*DuckDuckGo fallback failed as well: DuckDuckGo refused this search/);
    assert.match(classifyFailure(error.message).recovery, /Only the user can fix this, in Settings/);
    return true;
  });
});