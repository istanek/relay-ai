import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, addMessage, db, finishRun, getJudgment } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { judgeStart, reviewAnswer } from "../lib/review/typesafe.ts";
import { jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
const SECRET = "jev-transport-fixture-secret", ANSWER = "Hello. How can I help?";
afterEach(async () => {
  globalThis.fetch = originalFetch;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function networkFailure(code, message = "Fixture connection failed") {
  return new TypeError(message, { cause: Object.assign(new Error(`private transport details ${SECRET}`), { code }) });
}
const success = body => new Response(JSON.stringify(jevAnswers(body)), { headers: { "content-type": "application/json" } });
const ledger = () => db().prepare("SELECT purpose, quality, error, prompt_tokens, completion_tokens FROM task_usage ORDER BY rowid").all().map(row => ({ ...row }));

function setup(handler, cap = 12) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", SPARK_TASK_MAX_ROUNDS: String(cap) });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: SECRET, TYPESAFE_BASE_URL: "http://127.0.0.1:1/v1" });
  const conversation = createConversation("Jev transport fixture"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conversation.id, "user", "Hello", { runId: entry.run.id });
  const calls = [];
  // Every request terminates inside this mock. Neither real credentials nor an external service are used.
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "http://127.0.0.1:1/v1/systemone");
    assert.equal(init.method, "POST");
    const call = { body: JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    return handler(call.body, calls.length, init);
  };
  const review = signal => withTaskUsageContext(entry.run.id, () => reviewAnswer(conversation.id, entry.run.id, ANSWER, signal));
  return { conversation, entry, calls, review };
}

test("a transient connection failure recovers with the same deadline and accounts for both HTTP attempts", async () => {
  const { calls, entry, review } = setup((body, attempt) => {
    if (attempt === 1) throw networkFailure("ECONNRESET");
    return success(body);
  });
  const result = await review();
  assert.equal(result.status, "supported", result.detail);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal, calls[1].signal, "A retry must not receive a fresh 30-second deadline.");
  assert.deepEqual(calls[0].body, calls[1].body, "Retry does not rewrite the evidence or questions.");
  assert.equal(taskContext(entry.run.id).roundsUsed, 2);
  assert.deepEqual(ledger(), [
    { purpose: "semantic_review", quality: "unknown", error: "TypeError", prompt_tokens: null, completion_tokens: null },
    { purpose: "semantic_review", quality: "reported", error: "", prompt_tokens: 100, completion_tokens: 5 },
  ]);
});

test("temporary service statuses retry once and retain the failed request in shared accounting", async () => {
  for (const status of [429, 500, 502, 503, 504, 529]) {
    const { calls, review } = setup((body, attempt) => attempt === 1
      ? new Response("Busy", { status, headers: { "retry-after": "0.1" } }) : success(body));
    const result = await review();
    assert.equal(result.status, "supported", `${status}: ${result.detail}`);
    assert.equal(calls.length, 2, `HTTP ${status} should recover on the second request.`);
    assert.deepEqual(ledger().slice(-2).map(row => [row.error, row.quality]), [[`HTTP ${status}`, "unknown"], ["", "reported"]]);
  }
});

test("a transient failure while reading the successful HTTP body is retried as a new metered request", async () => {
  const { calls, review } = setup((body, attempt) => attempt === 1
    ? new Response(new ReadableStream({ start(controller) { controller.error(networkFailure("UND_ERR_SOCKET")); } }))
    : success(body));
  const result = await review();
  assert.equal(result.status, "supported", result.detail);
  assert.equal(calls.length, 2);
  assert.deepEqual(ledger().map(row => row.quality), ["unknown", "reported"], "A lost response never fabricates token usage.");
});

test("exhausted transient retries give a bounded unavailable result with safe cause and attempt count", async () => {
  const { calls, review, entry } = setup(() => {
    throw new TypeError(`fetch failed ${SECRET}`, { cause: new AggregateError([
      Object.assign(new Error(`private-address-a ${SECRET}`), { code: "UND_ERR_CONNECT_TIMEOUT" }),
      Object.assign(new Error(`private-address-b ${SECRET}`), { code: "ECONNRESET" }),
    ]) });
  });
  const result = await review();
  assert.equal(result.status, "unavailable");
  assert.equal(calls.length, 3, "Transport recovery has a hard maximum of three requests.");
  assert.match(result.detail, /UND_ERR_CONNECT_TIMEOUT|ECONNRESET/);
  assert.match(result.detail, /3.*attempt|attempt.*3/i);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${SECRET}|private-address`));
  assert.equal(ledger().length, 3);
  assert.deepEqual(JSON.parse(getJudgment(entry.run.id, result.inputHash).response), result);
});

test("a shared request budget stops retry dispatch without mistaking exhaustion for a network outage", async () => {
  const { calls, entry, review } = setup(() => new Response("Busy", { status: 503, headers: { "retry-after": "0.1" } }), 1);
  const result = await review();
  assert.equal(result.status, "unavailable");
  assert.match(result.detail, /shared limit of 1/);
  assert.equal(calls.length, 1);
  assert.equal(taskContext(entry.run.id).roundsUsed, 1);
  assert.deepEqual(ledger().map(row => row.error), ["HTTP 503"]);
});

test("an already aborted review and a cancellation after failure never dispatch another attempt", async () => {
  const controller = new AbortController();
  const reason = new DOMException("Fixture cancelled", "AbortError");
  const { calls, review } = setup(() => {
    setTimeout(() => controller.abort(reason), 25);
    throw networkFailure("ECONNRESET");
  });
  await assert.rejects(review(controller.signal), error => error === reason);
  assert.equal(calls.length, 1);
  await assert.rejects(review(controller.signal), error => error === reason);
  assert.equal(calls.length, 1, "The already aborted second invocation never reaches fetch.");
});

test("the one total review deadline stops recovery and returns explicit unavailability", async t => {
  const { calls, review } = setup((_body, _attempt, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  let deadlines = 0;
  t.mock.method(AbortSignal, "timeout", milliseconds => {
    assert.equal(milliseconds, 30000, "Final review retains its single total thirty-second budget.");
    deadlines += 1;
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Fixture deadline", "TimeoutError")), 25);
    return controller.signal;
  });
  const result = await review();
  assert.equal(result.status, "unavailable");
  assert.match(result.detail, /timed out after 30 seconds/);
  assert.equal(deadlines, 1);
  assert.equal(calls.length, 1, "The expired total deadline cannot start another request.");
});

test("authentication and request errors are not retried and never expose the configured key", async () => {
  for (const status of [400, 401, 403]) {
    const { calls, review } = setup(() => new Response(`Rejected ${SECRET}`, { status }));
    const result = await review();
    assert.equal(result.status, "unavailable");
    assert.match(result.detail, new RegExp(`HTTP ${status}`));
    assert.equal(calls.length, 1);
    assert.ok(!JSON.stringify(result).includes(SECRET));
  }
});

test("TLS failures and unclassified errors are not retried even when another aggregate cause is transient", async () => {
  for (const error of [
    networkFailure("CERT_HAS_EXPIRED"),
    new TypeError("Unknown transport failure"),
    new TypeError("Mixed failure", { cause: new AggregateError([
      Object.assign(new Error("Temporary"), { code: "ECONNRESET" }),
      Object.assign(new Error("TLS verification failed"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }),
    ]) }),
  ]) {
    const { calls, review } = setup(() => { throw error; });
    const result = await review();
    assert.equal(result.status, "unavailable");
    assert.equal(calls.length, 1, "The retry allowlist must not retry unknown or certificate failures.");
    assert.ok(!JSON.stringify(result).includes(SECRET));
  }
});

test("invalid JSON and invalid judgment schemas fail once rather than replaying a request defect", async () => {
  for (const body of ["{ invalid json", JSON.stringify({ model: "jev-fixture", answers: {} })]) {
    const { calls, review } = setup(() => new Response(body, { headers: { "content-type": "application/json" } }));
    const result = await review();
    assert.equal(result.status, "unavailable");
    assert.equal(calls.length, 1);
    assert.equal(result.usage, null);
  }
});

test("start judgments remain single-attempt and metered when requested by an in-run caller", async () => {
  const { calls, entry, conversation } = setup(() => { throw networkFailure("ECONNRESET"); });
  const result = await withTaskUsageContext(entry.run.id, () => judgeStart({ purpose: "research_relevance", request: "Hello",
    conversationId: conversation.id, runId: entry.run.id, metered: true,
    questions: { relevant: { type: "noul", instructions: "Is this relevant?", criteria: { true: "Relevant", false: "Unrelated" } } } }));
  assert.equal(result, null);
  assert.equal(calls.length, 1);
  assert.equal(taskContext(entry.run.id).roundsUsed, 1);
  assert.equal(ledger()[0].purpose, "research_relevance");
});

test("explicit review after an outage retries identical input while a successful result remains cached", async () => {
  const { calls, review } = setup((body, attempt) => {
    if (attempt <= 3) throw networkFailure("UND_ERR_CONNECT_TIMEOUT");
    return success(body);
  });
  const unavailable = await review();
  assert.equal(unavailable.status, "unavailable");
  assert.equal(calls.length, 3);
  const recovered = await review();
  assert.equal(recovered.status, "supported", recovered.detail);
  assert.equal(recovered.inputHash, unavailable.inputHash);
  assert.equal(calls.length, 4, "An old outage is not a permanent verdict for unchanged evidence.");
  assert.deepEqual(await review(), recovered);
  assert.equal(calls.length, 4, "A successful unchanged judgment still uses its exact cache.");
});
