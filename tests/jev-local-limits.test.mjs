// Jev answered by a decision model on this computer while that computer is busy (the owner's trial of 2026-12-20, a
// large chat model on the same GPU): what a timeout says and how long a question is waited for. Every request ends in
// the stand-in below; no model, no TypeSafe.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as db from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";
import { reviewSummary } from "../lib/review/reviewPresentation.ts";
import { buildReviewScenario, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const LOCAL = "http://127.0.0.1:8091/v1", TYPESAFE = "https://typesafe.example/v1", KEY = "typesafe-key-of-the-fixture";
const initial = { ...process.env }, realFetch = globalThis.fetch, cleanups = [];
afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  db.closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/** A request that is answered only by its own signal: a service that reads and reads. */
const never = init => new Promise((_resolve, reject) => {
  if (init.signal.aborted) reject(init.signal.reason);
  else init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
});
const answered = (body, model) => new Response(JSON.stringify(jevAnswers(body, {}, model)), { headers: { "content-type": "application/json" } });

/**
 * Jev set to `service`, with a TypeSafe key when `key`. `local` and `typeSafe` answer the requests that reach each
 * address; `sent` lists them in order. The log goes to a file of the fixture.
 */
function setup({ service = "local", key = true, local = never, typeSafe = (_init, body) => answered(body, "jev-1.13.0") } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { db.closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:9/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_LOG_DIR: join(temp.path, "logs"), SPARK_MCP_SERVERS: "" });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_BASE_URL: TYPESAFE, ...(key ? { TYPESAFE_API_KEY: KEY } : {}) });
  db.setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, jevService: service, jevLocalUrl: LOCAL }));
  const sent = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input), body = JSON.parse(init.body), to = url.startsWith(LOCAL) ? "local" : url.startsWith(TYPESAFE) ? "typesafe" : url;
    sent.push({ to, body, signal: init.signal });
    return to === "local" ? local(init, body) : typeSafe(init, body);
  };
  const logged = event => {
    const file = join(temp.path, "logs", "spark-chat.log");
    return (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : []).filter(line => line.event === event);
  };
  return { temp, sent, logged };
}

/** A finished answer of a run with one command result, ready for its review. */
function answerToReview(temp, id = "busy-computer") {
  const { conv, entry } = buildReviewScenario({ db, beginRun }, { id, request: "Report the build result.",
    tools: [{ name: "run_command", args: { command: "npm run build" }, result: { exitCode: 0, stdout: "Build finished." } }],
    answer: "The build finished without errors." }, temp.path);
  cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return () => reviewAnswer(conv.id, entry.run.id, "The build finished without errors.");
}

/** Every deadline of the test ends after 25 ms, whatever its length; `asked` keeps the lengths that were asked for. */
function shortDeadlines(t) {
  const asked = [];
  t.mock.method(AbortSignal, "timeout", milliseconds => {
    asked.push(milliseconds);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Fixture deadline", "TimeoutError")), 25);
    return controller.signal;
  });
  return asked;
}

test("a timeout names the service that timed out: the decision model on this computer, not TypeSafe", async t => {
  const { temp, sent } = setup({ key: false });
  shortDeadlines(t);
  const review = await answerToReview(temp)();
  assert.equal(review.status, "unavailable");
  assert.match(review.detail, /^Jev's service on this computer timed out after [\d.]+ seconds \(1 attempt\)\. No judgment was returned\.$/);
  assert.doesNotMatch(review.detail, /TypeSafe/);
  assert.deepEqual(sent.map(request => request.to), ["local"]);
  assert.match(reviewSummary(review).detail, /exceeded its time limit/, "the badge still says it was the time limit");
});

test("the log line of a fallback gives the local service's timeout as its reason", async t => {
  const { temp, sent, logged } = setup();
  shortDeadlines(t);
  const review = await answerToReview(temp)();
  assert.equal(review.model, "jev-1.13.0", review.detail);
  assert.deepEqual(sent.map(request => request.to), ["local", "typesafe"]);
  const [fallback] = logged("jev.local_fallback");
  assert.match(fallback.reason, /^Jev's service on this computer timed out after [\d.]+ seconds/);
  assert.doesNotMatch(fallback.reason, /TypeSafe/);
});

test("TypeSafe's own timeout reads as it did", async t => {
  const { temp } = setup({ service: "typesafe", typeSafe: never });
  shortDeadlines(t);
  const review = await answerToReview(temp)();
  assert.equal(review.detail, "TypeSafe review timed out after 30 seconds (1 attempt). No judgment was returned.");
});
