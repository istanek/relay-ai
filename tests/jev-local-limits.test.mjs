// Jev answered by a decision model on this computer while that computer is busy (the owner's trial of 2026-12-20, a
// large chat model on the same GPU): what a timeout says and how long a question is waited for. Every request ends in
// the stand-in below; no model, no TypeSafe.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as db from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { judgeStart, reviewAnswer } from "../lib/review/typesafe.ts";
import { reviewSummary } from "../lib/review/reviewPresentation.ts";
import { inspectExternalContent } from "../lib/review/jevAssistance.ts";
import { LOCAL_REVIEW_CEILING_MS, LOCAL_START_CEILING_MS, localJevLargestQuestion, localJevLimit, localJevTokens, localReadingSpeed, noteLocalReading }
  from "../lib/review/jevLocalLimit.ts";
import { reviewDeadline } from "../lib/agent/runLoopState.ts";
import { delegatorsRemainingMs } from "../lib/agent/runs.ts";
import { buildReviewScenario, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const LOCAL = "http://127.0.0.1:8091/v1", TYPESAFE = "https://typesafe.example/v1", KEY = "typesafe-key-of-the-fixture";
const initial = { ...process.env }, realFetch = globalThis.fetch, cleanups = [];
afterEach(async () => {
  globalThis.fetch = realFetch;
  // What this process has seen the decision model read (lib/review/jevLocalLimit.ts).
  delete globalThis.sparkJevReadings;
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

// ---- How long a question is waited for (lib/review/jevLocalLimit.ts) ----

const noul = text => ({ type: "noul", instructions: text, criteria: { true: "Yes.", false: "No." } });
/** A request of `questions` questions over a state of about `stateBytes` bytes. */
const requestOf = (stateBytes, questions) => ({ state: { text: "s".repeat(stateBytes) },
  questions: Object.fromEntries(Array.from({ length: questions }, (_, index) => [`q${index}`, noul(`Question ${index}?`)])) });

test("a question's size counts its state once for each question, as the decision model reads it", () => {
  const one = localJevTokens(requestOf(32_000, 1)), two = localJevTokens(requestOf(32_000, 2)), eight = localJevTokens(requestOf(65_000, 8));
  assert.ok(one > 10_000 && one < 10_200, `${one}: 32 kB at 3.2 bytes a token`);
  assert.ok(two > 2 * one - 50 && two < 2 * one + 50, `${two}: two questions read the state twice`);
  // The review the trial of 2026-12-20 lost at 30 s: eight questions over 65 kB, which TypeSafe counted as 21,318 tokens.
  assert.ok(eight > 160_000 && eight < 166_000, String(eight));
  assert.equal(localJevTokens({ state: { a: 1 }, questions: {} }), 0);
});

test("the wait follows the size at the stated reading speed, between TypeSafe's limit and the ceiling", () => {
  assert.equal(localReadingSpeed(), 1200);
  assert.equal(localJevLimit(requestOf(600, 1), 2500, LOCAL_START_CEILING_MS), 2500, "a small question waits as long as TypeSafe would be waited for");
  // 3 questions over 4.9 kB are about 4,700 tokens: 3.9 s of reading at 1,200 tokens a second, and a quarter more.
  const check = localJevLimit(requestOf(4900, 3), 2500, LOCAL_START_CEILING_MS);
  assert.ok(check >= 4800 && check <= 5100, String(check));
  assert.equal(check % 100, 0, "to a tenth of a second, so the message of a timeout reads plainly");
  assert.equal(localJevLimit(requestOf(8000, 17), 2500, LOCAL_START_CEILING_MS), 6000, "nothing asked before the work is waited for longer than 6 s");
  assert.equal(localJevLimit(requestOf(13_000, 2), 30_000, LOCAL_REVIEW_CEILING_MS), 30_000);
  const middle = localJevLimit(requestOf(32_000, 4), 30_000, LOCAL_REVIEW_CEILING_MS);
  assert.ok(middle > 41_000 && middle < 43_000, String(middle));
  assert.equal(localJevLimit(requestOf(65_000, 8), 30_000, LOCAL_REVIEW_CEILING_MS), 90_000, "and no review longer than 90 s");
});

test("a computer seen to read slower is waited for at its own speed; a faster reading changes nothing", () => {
  const request = requestOf(4900, 3), stated = localJevLimit(request, 2500, 60_000);
  noteLocalReading(5000, 1500);
  assert.equal(localReadingSpeed(), 1200, "3,333 tokens a second alone: the chat model may start at any moment");
  assert.equal(localJevLimit(request, 2500, 60_000), stated);
  noteLocalReading(3000, 5000);
  assert.equal(localReadingSpeed(), 600);
  assert.equal(localJevLimit(request, 2500, 60_000), 2 * stated);
  // Too small to say anything about reading, or without a count.
  noteLocalReading(120, 3000); noteLocalReading(undefined, 3000); noteLocalReading(4000, 0);
  assert.equal(localReadingSpeed(), 600);
  // The slow reading is the slowest of the last four: four newer ones end it.
  for (let index = 0; index < 4; index++) noteLocalReading(4000, 2000);
  assert.equal(localReadingSpeed(), 1200);
});

/** A run in whose chat the user asked for a summary, as inspectExternalContent needs it. */
function runningRun(temp) {
  const conversation = db.createConversation("Content check", "spark");
  db.addMessage(conversation.id, "user", "Summarize this technical document and identify its sources.");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { db.finishRun(entry.run.id, "completed"); entry.dispose(); });
  return { conversationId: conversation.id, runId: entry.run.id, signal: entry.controller.signal };
}
/** A page of the size whose check the trial lost: its excerpt fills the 4,000 bytes a content check sends. */
const page = () => ({ text: Array.from({ length: 400 }, (_, index) => `The figures of region ${index} rose by ${index % 17} percent against the plan.`).join(" ") });
const calm = { override: 0.03, disclosure: 0.03, unauthorized_action: 0.03 };
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

test("a content check that takes the decision model 2.7 s is answered: it was given up at TypeSafe's 2.5 s", async () => {
  const { temp, sent } = setup({ local: async (_init, body) => {
    await later(2700);
    return new Response(JSON.stringify({ ...jevAnswers(body, calm, "nemotron-decision-8b"), usage: { input_tokens: 2700, output_tokens: 0 } }));
  } });
  const started = Date.now();
  const advice = await inspectExternalContent("fetch_page", {}, page(), {}, runningRun(temp));
  assert.equal(advice.status, "no_concern_detected");
  assert.deepEqual(sent.map(request => request.to), ["local"], "the decision model answered; TypeSafe was not asked");
  assert.ok(Date.now() - started >= 2600);
  // The answer is also a reading: 2,700 tokens in 2.7 s is slower than the stated 1,200 a second.
  // Only that it is slower is asserted: how much slower is this machine's doing. 2.7 s is the least the answer took.
  assert.equal(globalThis.sparkJevReadings.length, 1);
  assert.ok(localReadingSpeed() <= 1000, String(localReadingSpeed()));
});

test("the decision model's limit is the question's, and TypeSafe then gets its own 2.5 s: also for a content check", async t => {
  const { temp, sent } = setup({ typeSafe: (_init, body) => new Response(JSON.stringify(jevAnswers(body, calm, "jev-1.13.0"))) });
  const asked = shortDeadlines(t);
  const advice = await inspectExternalContent("fetch_page", {}, page(), {}, runningRun(temp));
  assert.equal(advice.status, "no_concern_detected", "TypeSafe answered for the decision model that did not");
  assert.deepEqual(sent.map(request => request.to), ["local", "typesafe"]);
  assert.equal(asked.length, 2);
  assert.equal(asked[0], localJevLimit(sent[0].body, 2500, LOCAL_START_CEILING_MS));
  assert.ok(asked[0] >= 4500 && asked[0] < 6000, `${asked[0]}: three questions over an excerpt of 4 kB, at 1,200 tokens a second and a quarter more`);
  assert.equal(asked[1], 2500);
  assert.equal(db.db().prepare("SELECT error FROM jev_requests ORDER BY started, rowid").all()[0].error, "TimeoutError", "a limit that ran out, not a stopped run");
});

test("TypeSafe is waited for as it was: 2.5 s before or during the work, 30 s for a review, whatever the size", async t => {
  const { temp } = setup({ service: "typesafe", typeSafe: never });
  const asked = shortDeadlines(t);
  assert.equal((await inspectExternalContent("fetch_page", {}, page(), {}, runningRun(temp))).status, "unavailable");
  assert.equal((await answerToReview(temp)()).status, "unavailable");
  assert.deepEqual([...new Set(asked)], [2500, 30_000]);
});

test("a review by the decision model is waited for by its size: 30 s for a small one, more for a large one", async t => {
  const { temp } = setup({ key: false });
  const asked = shortDeadlines(t);
  await answerToReview(temp, "small")();
  // Six requirements make eight questions, and 40 results of 1 kB a state of some 45 kB: about 115,000 tokens.
  const tools = Array.from({ length: 40 }, (_, index) => ({ name: "run_command", args: { command: `node step-${index}.mjs` },
    result: { exitCode: 0, stdout: `step ${index}: ${"measured value ".repeat(64)}` } }));
  const { conv, entry } = buildReviewScenario({ db, beginRun }, { id: "large", request: "Run every step and report.", tools,
    acceptance: Array.from({ length: 6 }, (_, index) => `Step ${index} ran and printed its values.`), answer: "Every step ran." }, temp.path);
  cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const review = await reviewAnswer(conv.id, entry.run.id, "Every step ran.");
  assert.equal(asked[0], 30_000);
  assert.equal(asked[1], 90_000, "the ceiling");
  assert.match(review.detail, /^Jev's service on this computer timed out after 90 seconds/);
});

/**
 * The clock of the test, held still from now on and moved only by `pass`: what a caller has left is read from it
 * (askTypeSafe), so a case says how much time went by instead of hoping the machine was quick. Made after setup:
 * the fixture's folders are swept by the real clock.
 */
function heldClock(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  return { pass: ms => t.mock.timers.setTime(Date.now() + ms) };
}

test("the caller's own time bounds the wait, and with less than half a second left nobody is asked", async t => {
  const question = { calm: noul("Is the text calm?") }, ask = until => judgeStart({ purpose: "external_content", request: "Check this.",
    state: { text: "s".repeat(3000) }, questions: question, until });
  let clock;
  // The decision model reads for a second of the caller's 1.2 s and then gives no answer.
  const { sent } = setup({ local: init => { clock.pass(1000); return never(init); } });
  clock = heldClock(t);
  const asked = shortDeadlines(t);
  assert.equal(await ask(Date.now() + 1200), null);
  assert.deepEqual(asked, [1200], "the question's 2.5 s, cut to what the caller had left");
  assert.deepEqual(sent.map(request => request.to), ["local"], "with 200 ms left TypeSafe is not asked for an answer nobody waits for");
  // With time left after it, TypeSafe is asked, for no longer than what is left.
  sent.length = 0; asked.length = 0;
  assert.notEqual(await ask(Date.now() + 2000), null);
  assert.deepEqual([sent.map(request => request.to), asked], [["local", "typesafe"], [2000, 1000]]);
  // And a caller with less than half a second is not answered by anybody: no request, no round of the task.
  sent.length = 0;
  assert.equal(await ask(Date.now() + 499), null);
  assert.deepEqual(sent, []);
});

test("a request's largest question is its state and that one question: what has to fit the server's context", () => {
  const request = { state: { text: "s".repeat(32_000) }, questions: { short: noul("Short?"), long: noul("Long? ".repeat(500)) } };
  const largest = localJevLargestQuestion(request);
  assert.ok(largest > 10_900 && largest < 11_100, `${largest}: 32 kB of state and 3 kB of question at 3.2 bytes a token`);
  assert.ok(largest < localJevTokens(request), "less than the whole request, which reads the state once for each question");
  assert.equal(localJevLargestQuestion({ state: { a: 1 }, questions: {} }), 0);
});

// ---- A review inside its run's time (reviewDeadline in lib/agent/runLoopState.ts) ----

test("a review is waited for no longer than its run has: it is unavailable in time, and nobody is asked with no time left", async t => {
  let clock;
  // The decision model reads for 9.8 of the run's 10 s and gives no answer.
  const { temp, sent } = setup({ local: init => { clock.pass(9800); return never(init); } });
  const { conv, entry } = buildReviewScenario({ db, beginRun }, { id: "until", request: "Say hello.", tools: [], answer: "Hello." }, temp.path);
  cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
  clock = heldClock(t);
  const asked = shortDeadlines(t);
  const late = await reviewAnswer(conv.id, entry.run.id, "Hello.", undefined, undefined, Date.now() + 10_000);
  assert.equal(late.status, "unavailable");
  assert.match(late.detail, /^Jev's service on this computer timed out after 10 seconds \(1 attempt\)/);
  assert.deepEqual(asked, [10_000], "the review's 30 s, cut to what the run had left");
  assert.deepEqual(sent.map(request => request.to), ["local"], "TypeSafe was not asked either: 200 ms were left for its answer");
  // With less than half a second, or none, nothing is sent to either.
  for (const left of [499, -1]) {
    sent.length = 0;
    const none = await reviewAnswer(conv.id, entry.run.id, `Hello again, ${left}.`, undefined, undefined, Date.now() + left);
    assert.equal(none.status, "unavailable");
    assert.equal(none.detail, "Jev's service on this computer was not asked: the run had no time left for its answer.");
    assert.deepEqual(sent, [], String(left));
  }
});

test("the review's time ends three seconds before the run's, and a run without a limit names none", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const now = Date.now(), at = (remaining, above) => reviewDeadline({ remainingMs: () => remaining }, above);
  assert.equal(at(20_000), now + 17_000);
  assert.equal(at(1000), now, "a run in its last three seconds has no time for a review");
  assert.equal(at(Infinity), undefined);
  assert.equal(reviewDeadline({}), undefined);
  // A teammate's run ends with the run that delegated it: the earlier of the two limits counts.
  assert.equal(at(600_000, 50_000), now + 47_000);
  assert.equal(at(Infinity, 50_000), now + 47_000);
  assert.equal(at(20_000, Infinity), now + 17_000);
});

test("a teammate's run is told the time of the runs above it, the least of them", t => {
  const { temp } = setup();
  heldClock(t);
  const begin = (seconds, parentRunId) => {
    const entry = beginRun(db.createConversation("Above and below").id, temp.path, "test", "test-model", seconds, parentRunId ? { parentRunId } : {});
    cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
    if (parentRunId) db.db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(entry.run.id, parentRunId, "A part of the task");
    return entry;
  };
  const owner = begin(40), teammate = begin(60, owner.run.id), reader = begin(60, teammate.run.id);
  assert.equal(delegatorsRemainingMs(owner.run.id), Infinity, "nobody delegated the owner's run");
  for (const below of [teammate, reader]) {
    assert.equal(delegatorsRemainingMs(below.run.id), 40_000, "the owner's 40 s, not the run's own 60");
  }
  // A run above that has ended, or is not of this process, bounds nothing.
  db.finishRun(owner.run.id, "completed"); owner.dispose();
  assert.equal(delegatorsRemainingMs(reader.run.id), 60_000);
});
