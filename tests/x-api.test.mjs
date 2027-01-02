import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { connectionSettings, connectionConfigValues } from "../lib/models/connections.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { searchX } from "../lib/tools/xSearch.ts";
import { withResearchBudget } from "../lib/tools/researchBudget.ts";

const initial = { ...process.env }, token = "test%2Bapp%3Dtoken", id = "researcher";
let temp;
afterEach(() => {
  mock.restoreAll();
  closeDb();
  temp?.cleanup();
  temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const post = { id: "9876543210123456789", author_id: "42", text: "Short", created_at: "2026-02-01T10:00:00Z", note_tweet: { text: "Longer text" } };
const sample = { data: [post], includes: { users: [{ id: "42", username: "example" }] }, meta: { result_count: 1 } };
function setup(response = () => Response.json(sample)) {
  temp = tempWorkspace();
  useProvider("https://model.example/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    X_SEARCH_BOT_ID: id, X_SEARCH_BEARER_TOKEN: token, LLM_TEST_KEY: "model-only-key" });
  const calls = [];
  mock.method(globalThis, "fetch", async (input, options) => {
    calls.push({ url: new URL(input), options });
    return response();
  });
  return calls;
}
const direct = (query, extra = {}) => searchX({ query, ...extra }, undefined, id);

test("X API is offered and executed only for the chosen agent, inside the existing pass budget", async () => {
  const calls = setup(), bot = getBot(id);
  const definition = agent => availableTools(agent).find(tool => tool.function.name === "x_search")?.function;
  assert.match(definition(bot).description, /X API/);
  assert.match(definition(bot).parameters.properties.query.description, /from:username/);
  assert.equal(definition({ ...bot, tools: [] }), undefined);
  assert.equal(definition({ ...bot, id: "spark" }), undefined);
  assert.equal(definition(undefined), undefined);
  await assert.rejects(searchX({ query: "AI", botId: id }, undefined, "spark"), /not configured/);
  const context = { bot, conversationId: createConversation("Public posts").id, workspace: temp.path };
  const { result } = await withResearchBudget(() => executeTool("x_search", { query: "@example" }, context));
  assert.equal(result.passesRemaining, 3);
  assert.equal(result.provider, "X API");
  assert.equal(result.sources[0].url, "https://x.com/example/status/" + post.id);
  assert.match(result.report, /Longer text/);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url.origin + url.pathname, "https://api.x.com/2/tweets/search/recent");
  assert.equal(url.searchParams.get("query"), "from:example");
  assert.equal(url.searchParams.get("max_results"), "10");
  assert.equal(url.searchParams.get("tweet.fields"), "author_id,created_at,note_tweet");
  assert.equal(options.headers.Authorization, "Bearer " + token);
  assert.equal(options.method, "GET");
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
  assert.equal(options.body, undefined);
});

test("direct searches apply date and handle filters, reject malformed input before billing and keep query parameters separate", async () => {
  const calls = setup();
  const date = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  await direct("AI OR science", { allowed_x_handles: ["@one", "two"], from_date: date(3), to_date: date(2) });
  const params = calls[0].url.searchParams;
  assert.equal(params.get("query"), "(AI OR science) (from:one OR from:two)");
  assert.equal(params.get("start_time"), date(3) + "T00:00:00Z");
  assert.equal(params.get("end_time"), date(1) + "T00:00:00Z");
  await direct("AI&max_results=100", { excluded_x_handles: ["bad"] });
  assert.equal(calls[1].url.searchParams.get("query"), "(AI&max_results=100) -from:bad");
  assert.deepEqual(calls[1].url.searchParams.getAll("max_results"), ["10"]);
  await assert.rejects(direct("AI", { from_date: date(9) }), /seven days/);
  await assert.rejects(direct("AI", { allowed_x_handles: ["bad name"] }), /handle/);
  await assert.rejects(direct("https://x.com.attacker.invalid/a/status/123"), /public X/);
  await assert.rejects(direct("https://x.com/one/status/123", { excluded_x_handles: ["one"] }), /without search filters/);
  assert.equal(calls.length, 2);
});

test("post links use ID lookup without tracking parameters and never trust the link's author", async () => {
  const calls = setup(() => Response.json({ data: post, includes: sample.includes }));
  const result = await direct("https://x.com/wrong/status/" + post.id + "?s=20");
  assert.equal(calls[0].url.pathname, "/2/tweets/" + post.id);
  assert.equal(calls[0].url.searchParams.has("s"), false);
  assert.equal(calls[0].url.searchParams.has("query"), false);
  assert.equal(result.sources[0].url, "https://x.com/example/status/" + post.id);
});

test("a configured Grok connection remains separate and never receives the X API token or failed direct queries", async () => {
  let status = 401;
  const calls = setup(() => new Response("sensitive " + token, { status }));
  process.env.X_SEARCH_ENDPOINT = "test";
  for (const [code, hint] of [[401, /Bearer Token/], [402, /credits/], [403, /permissions/], [429, /rate limit/]]) {
    status = code;
    await assert.rejects(direct("test"), error => hint.test(error.message) && !error.message.includes(token));
  }
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.url.hostname === "api.x.com"));
  delete process.env.X_SEARCH_BEARER_TOKEN;
  await assert.rejects(direct("test"), /not configured/);
  assert.equal(calls.length, 4);
  status = 401;
  await assert.rejects(searchX({ query: "test" }, undefined, "spark"), /401/);
  assert.equal(calls[4].url.hostname, "model.example");
  assert.ok(!JSON.stringify(calls[4]).includes(token));
});

test("empty, malformed, oversized and aborted results cannot become fabricated post evidence", async () => {
  let response = () => Response.json({ meta: { result_count: 0 } });
  const calls = setup(() => response());
  const empty = await direct("nothing");
  assert.deepEqual(empty.sources, []);
  assert.match(empty.report, /No matching/);
  response = () => Response.json({ errors: [{ detail: "private" }] });
  await assert.rejects(direct("x"), /no readable/);
  response = () => new Response("x".repeat(2_000_001));
  await assert.rejects(direct("x"), /oversized/);
  response = () => { throw new Error(token); };
  await assert.rejects(direct("x"), error => !error.message.includes(token) && /api.x.com/.test(error.message));
  await assert.rejects(searchX({ query: "x" }, AbortSignal.abort(), id), { name: "AbortError" });
  assert.equal(calls.length, 4);
});

test("X API settings reject bad inputs, unrelated credentials and duplicate use in model settings", () => {
  setup();
  const draft = connectionSettings();
  assert.ok(!JSON.stringify(draft).includes(token));
  const save = xApiBearerToken => connectionConfigValues({ ...draft, xApiBearerToken });
  for (const invalid of ["xai-abc", "Bearer", "bad%2", "invalid\nanother", "key value"]) assert.throws(() => save(invalid), /Bearer Token/);
  assert.throws(() => save("model-only-key"), /model connections/);
  assert.throws(() => connectionConfigValues({ ...draft, xApiBearerToken: token, removeXApiToken: true }), /removing/);
  assert.equal(save(" Bearer " + token + " ").X_SEARCH_BEARER_TOKEN, token);
  assert.equal(save("").LLM_TEST_KEY, "model-only-key");
});
