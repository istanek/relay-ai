import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { closeDb } from "../lib/storage/db.ts";
import { classifyFailure } from "../lib/tools/failures.ts";
import { searchX } from "../lib/tools/xSearch.ts";
import { useProvider } from "./helpers.mjs";

const initial = { ...process.env };
afterEach(() => {
  mock.restoreAll(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const post = "https://x.com/example/status/123";
const completed = (extras = {}, annotations) => ({ status: "completed", output: [
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "A provider research report.", ...(annotations ? { annotations } : {}) }] },
], ...extras });
function setup(response) {
  useProvider("https://research.example/v1");
  process.env.X_SEARCH_ENDPOINT = "test"; process.env.X_SEARCH_MODEL = "gateway/model-id";
  const calls = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://research.example/v1/responses");
    calls.push({ body: JSON.parse(options.body), signal: options.signal });
    return typeof response === "function" ? response(options) : Response.json(response);
  });
  return calls;
}

test("X Search accepts structured provider citations when inline annotations are absent", async () => {
  const calls = setup(completed({ citations: [post, post, "javascript:bad", "https://secret@x.com/private", null] }));
  const result = await searchX({ query: "Latest model releases" });
  assert.deepEqual(result.sources, [{ url: post, title: post }]);
  assert.equal(result.searchCalls, 0, "Missing tool-call metadata is not an invented search count.");
  assert.match(result.evidenceType, /not independently fetched/);
  assert.equal(calls[0].body.model, "gateway/model-id"); assert.equal(calls[0].body.tool_choice, "required");
  assert.equal(calls[0].body.max_turns, 2);
  assert.equal("max_tool_calls" in calls[0].body, false);
  assert.equal("reasoning" in calls[0].body, false, "Do not impose a model-specific option on an unknown gateway model.");
  assert.equal(calls.length, 1);
});

test("Grok 4.6 research uses the documented turn budget and low reasoning without changing the selected model", async () => {
  const calls = setup(completed({ citations: [post], usage: { server_side_tool_usage_details: { x_search_calls: 13 } } }));
  process.env.X_SEARCH_MODEL = "xai/xai/grok-4.6";
  const result = await searchX({ query: "Model announcement" });
  assert.equal(calls[0].body.model, "xai/xai/grok-4.6");
  assert.deepEqual(calls[0].body.reasoning, { effort: "low" });
  assert.equal(calls[0].body.max_turns, 2);
  assert.equal(result.searchCalls, 13, "A turn budget does not cap individual search calls; report actual provider usage.");
  assert.equal(result.sources.length, 1);
  assert.ok(result.elapsedMs >= 0);
});

test("usage-only search activity improves diagnostics without admitting an uncited report", async () => {
  setup(completed({ usage: { server_side_tool_usage_details: { x_search_calls: 7 } } }));
  await assert.rejects(searchX({ query: "News" }), /provider reported 7 X Search calls.*no cited source URLs/s);
});

test("completed response call items can omit status, while malformed usage cannot invent activity", async () => {
  const response = completed({ citations: [post], usage: { server_side_tool_usage_details: { x_search_calls: "13" } } });
  response.output.unshift({ type: "x_search_call" });
  setup(response);
  assert.equal((await searchX({ query: "News" })).searchCalls, 1);
});

test("X Search combines citation formats while ignoring malformed metadata and failed call counts", async () => {
  const body = completed({ citations: [post, "https://x.com/another/status/456"] }, [null, "bad", { type: "url_citation", url_citation: { url: post, title: "Example announcement" } }]);
  body.output.push(null, { type: "x_search_call", status: "completed" }, { type: "x_search_call", status: "failed" },
    { type: "message", content: { invalid: true } }, { type: "message", content: [null, { type: "output_text", text: 12, annotations: {} }] });
  setup(body);
  const result = await searchX({ query: "Latest model releases" });
  assert.equal(result.sources.length, 2); assert.equal(result.sources[0].title, "Example announcement");
  assert.equal(result.searchCalls, 1);
  assert.equal(result.report, "A provider research report.");
});

test("completed or failed search-call markers cannot turn uncited prose into retrieval evidence", async () => {
  let status = "completed";
  const calls = setup(() => Response.json(completed({ output: [
    { type: "x_search_call", status },
    { type: "message", content: [{ type: "output_text", text: `I found this link in my answer: ${post}` }] },
  ] })));
  await assert.rejects(searchX({ query: "Latest model releases" }), /without search evidence.*no cited source URLs.*Do not repeat/s);
  status = "failed";
  await assert.rejects(searchX({ query: "Latest model releases" }), /without search evidence.*unverified/s);
  assert.equal(calls.length, 2, "Each requested call is attempted once; prose-only responses are never silently retried.");
});

test("incomplete X responses cannot become successful research even if they contain citations", async () => {
  setup(completed({ status: "incomplete", citations: [post] }));
  await assert.rejects(searchX({ query: "Latest model releases" }), /did not complete/);
});

test("a request deadline is reported as a timeout, not user cancellation, without replaying the search", async () => {
  const deadline = new AbortController();
  mock.method(AbortSignal, "timeout", () => deadline.signal);
  const calls = setup(options => {
    deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    throw options.signal.reason;
  });
  await assert.rejects(searchX({ query: "Latest model releases" }), error => {
    assert.equal(error.name, "TimeoutError"); assert.match(error.message, /90 seconds/);
    assert.match(error.message, /already have processed/);
    assert.equal(classifyFailure(error.message).class, "budget"); return true;
  });
  assert.equal(calls.length, 1);
});

test("the request deadline also covers a stalled response body", async () => {
  const deadline = new AbortController();
  mock.method(AbortSignal, "timeout", () => deadline.signal);
  const calls = setup(() => ({ ok: true, json: async () => {
    deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    return completed({ citations: [post] });
  } }));
  await assert.rejects(searchX({ query: "Latest model releases" }), { name: "TimeoutError" });
  assert.equal(calls.length, 1);
});

test("an explicit user Stop preserves its cancellation reason instead of becoming a timeout", async () => {
  const caller = new AbortController(), reason = new DOMException("Stopped by the user.", "AbortError");
  const calls = setup(options => { caller.abort(reason); throw options.signal.reason; });
  await assert.rejects(searchX({ query: "Latest model releases" }, caller.signal), error => {
    assert.equal(error, reason); assert.equal(classifyFailure(error.message).class, "cancelled"); return true;
  });
  assert.equal(calls.length, 1);
});

test("uncertain network failures and unsupported endpoints are not automatically retried", async () => {
  let unavailable = true;
  const calls = setup(() => {
    if (unavailable) throw new TypeError("fetch failed");
    return new Response("unsupported", { status: 404 });
  });
  await assert.rejects(searchX({ query: "Latest model releases" }), /fetch failed/);
  assert.equal(calls.length, 1); unavailable = false;
  await assert.rejects(searchX({ query: "Latest model releases" }), /may not support.*Do not repeat/s);
  assert.equal(calls.length, 2);
});

test("exported timeout wording is classified as a limit while real user cancellation stays distinct", () => {
  assert.equal(classifyFailure("The operation was aborted due to timeout").class, "budget");
  assert.equal(classifyFailure("TimeoutError: The operation was aborted due to timeout").class, "budget");
  assert.equal(classifyFailure("Stopped by the user.").class, "cancelled");
  assert.equal(classifyFailure("AbortError: This operation was aborted").class, "cancelled");
});
