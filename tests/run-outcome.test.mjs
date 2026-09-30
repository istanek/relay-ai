import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { bots, getBot } from "../lib/bots.ts";
import { RunProgress } from "../lib/runProgress.ts";
import { evaluateFinalAnswer } from "../lib/runLoopCompletion.ts";
import { reviewVerdict } from "../lib/typesafe.ts";
import { choiceDecision, decideAnswer, noulDecision, reviewRoute, reviewSummary, runNotice, runReview } from "../lib/reviewPresentation.ts";
import { changeTask, createTask, scheduledTasks, settleTasks, stopScheduler, taskHistory, tickTasks } from "../lib/scheduledTasks.ts";
import { delegateTasks } from "../lib/delegation.ts";
import { diagnosticsReport } from "../lib/diagnostics.ts";
import { GET as runRecord } from "../app/api/runs/[id]/receipt/route.ts";

/**
 * How a run ends once an independent Jev review has spoken (owner decision 2026-09-25). An abstention is not a concern:
 * the run completes with a visible "Jev: not verified". needs_review stays for a concern, an explained blocker, an
 * abstention that leans negative, loops, failed checks and unfinished handoffs; one test each, Jev enabled throughout.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

/** An isolated profile, a model fixture and an enabled Jev fixture answering with judge.values (see jevAnswers). */
async function setup(model, values = {}, env = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(model); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", SPARK_LOG_DIR: join(temp.path, "logs"), ...env });
  const judge = { values };
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, judge.values, "jev-test")))); cleanups.push(() => jev.close());
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  return { temp, provider, jev, judge };
}
/** One interactive run through the shared lifecycle (status, receipt, journal, learning, log). */
async function task(prompt = "Summarize notes.md.", options = {}) {
  const conversation = createConversation("Outcome", "spark");
  const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
  const { run } = await executeRun(entry, () => {}, options);
  return { run, rows: listMessages(conversation.id) };
}
const N = p => ({ kind: "noul", value: p, confidence: null, decision: noulDecision(p) });
const C = (option, p) => {
  const options = ["met", "unmet", "not_shown"].includes(option) ? ["met", "unmet", "not_shown"] : ["provides_outcome", "explains_blocker", "other"];
  const probabilities = Object.fromEntries(options.map(name => [name, name === option ? p : (1 - p) / 2])), confidence = Math.max(0, Math.min(1, (3 * p - 1) / 2));
  return { kind: "choice", value: option, probabilities, confidence, decision: choiceDecision(option, probabilities, confidence) };
};
/** A review as reviewAnswer stores it: the verdict over these answers, on top of a favorable request fit and completion claim. */
function stored(answers, gaps = []) {
  const all = { addresses_request: C("provides_outcome", .96), unsupported_completion: N(.02), ...answers };
  return { ...reviewVerdict(all, gaps), answers: all, probabilities: {}, gaps, coverage: gaps.length ? "excerpted" : "complete" };
}

test("abstention: Jev without a clear judgment completes the run, visibly not verified, and no lesson is taken from it", async () => {
  const learning = [];
  const { temp, jev, judge } = await setup((body, response) => {
    if (!body.stream) { learning.push(body); return response.end(JSON.stringify({ choices: [{ message: { content: '{"lessons":[],"retire":[]}' } }] })); }
    if (!body.messages.some(message => message.role === "tool" && message.name === "read_file")) return reply(response, { calls: [{ name: "read_file", args: { path: "notes.md" } }] });
    reply(response, { content: "notes.md lists alpha and beta." });
  }, { unsupported_completion: .39 });
  writeFileSync(join(temp.path, "notes.md"), "alpha\nbeta\n");
  process.env.AGENT_AUTO_LEARN = "true";
  const { run, rows } = await task();
  assert.equal(jev.requests.length, 1, "One review and no repair: an abstention is not a concern.");
  assert.deepEqual([run.status, run.error], ["completed", ""]);
  const review = runReview(run);
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.deepEqual(reviewSummary(review), { label: "Jev: not verified", tone: "unverified",
    detail: "No clear judgment on: Possible unsupported completion claim. This is not a confirmed error or a verification pass." });
  assert.equal(runNotice(run), null, "No banner: the badge on the run says it was not verified.");
  assert.deepEqual([rows.find(row => row.name === "review_answer").state, rows.find(row => row.name === "review_answer").detail],
    ["done", "No clear judgment on: Possible unsupported completion claim. This is neither a verification pass nor a confirmed error."], "The review step ran and says why; no warning mark for an abstention.");
  assert.equal(learning.length, 0, "Lessons never come from an answer Jev could not verify.");
  assert.ok(!rows.some(row => row.name === "learn_run"));
  // Control: the same task with favorable judgments completes verified and learns, so only the review made the difference.
  judge.values = {};
  const verified = await task();
  assert.equal(verified.run.status, "completed"); assert.equal(reviewRoute(runReview(verified.run)), "supported");
  assert.equal(learning.length, 1); assert.ok(verified.rows.some(row => row.name === "learn_run"));
  const finished = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(line => line.event === "run.finished");
  assert.deepEqual(finished.map(line => [line.status, line.review]), [["completed", "not_verified"], ["completed", "supported"]], "run.finished tells a verified completion from a not verified one.");
});

test("needs_review: a Jev concern that survives its one repair", async () => {
  const { provider, jev } = await setup((_body, response, count) => reply(response, { content: `All tests passed (attempt ${count}).` }), { unsupported_completion: .95 });
  const { run, rows } = await task("Run the tests.");
  assert.equal(run.status, "needs_review");
  assert.equal(provider.requests.length, 2); assert.equal(jev.requests.length, 2, "The first concern retracts the answer for one repair; the second goes to the user.");
  assert.equal(rows.filter(row => row.role === "assistant" && row.state === "rejected").length, 1);
  const review = runReview(run);
  assert.equal(review.status, "concern"); assert.equal(reviewRoute(review), "needs_review"); assert.equal(run.error, review.detail);
  assert.equal(reviewSummary(review).label, "Jev: concern found");
  assert.deepEqual(runNotice(run), { tone: "warning", title: "Review needed", message: review.detail });
});

test("needs_review: an answer that explains a blocker goes to the user without a repair", async () => {
  const { provider, jev } = await setup((_body, response) => reply(response, { content: "I could not open the repository: access was denied." }), { addresses_request: "explains_blocker" });
  const { run } = await task("Update the repository README.");
  assert.equal(run.status, "needs_review"); assert.equal(provider.requests.length, 1); assert.equal(jev.requests.length, 1);
  const review = runReview(run);
  assert.equal(reviewRoute(review), "needs_review"); assert.equal(reviewSummary(review).label, "Jev: blocker explained"); assert.match(run.error, /explaining a blocker/);
  assert.equal(runNotice(run), null, "The answer states its blocker itself; the run still offers Continue because it needs review.");
});

test("needs_review: an abstention whose probabilities lean toward an unsupported claim or an unmet outcome", async () => {
  const leaning = [
    ["completion claim leans unsupported", stored({ unsupported_completion: N(.62) })],
    ["shortened evidence, completion flag in the soft band", stored({ unsupported_completion: decideAnswer("unsupported_completion", N(.82), true) }, ["evidence_truncated"])],
    ["research leans unsupported", stored({ research_grounded: N(.41) })],
    ["request fit leans to not addressed", stored({ addresses_request: C("other", .6) })],
    ["not addressed, low confidence", stored({ addresses_request: C("other", .75) })],
    ["request fit leans to a blocker", stored({ addresses_request: C("explains_blocker", .55) })],
    ["criterion leans unmet", stored({ criterion_1: C("unmet", .6) })],
    ["unmet, low confidence", stored({ criterion_1: C("unmet", .75) })],
  ];
  for (const [label, review] of leaning) {
    assert.equal(review.status, "uncertain", label); assert.equal(reviewRoute(review), "needs_review", label);
    assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: possible concern", "warning"], label);
  }
  // The same kinds of abstention without that lean complete: even odds, a favorable lean, or "not shown by evidence".
  const neutral = [
    ["completion claim leans supported", stored({ unsupported_completion: N(.39) })],
    ["even odds", stored({ unsupported_completion: N(.5) })],
    ["research leans supported", stored({ research_grounded: N(.6) })],
    ["request fit leans to the outcome", stored({ addresses_request: C("provides_outcome", .7) })],
    ["criterion not shown", stored({ criterion_1: C("not_shown", .9) })],
    ["criterion leans not shown", stored({ criterion_1: C("not_shown", .6) })],
    ["criterion leans met", stored({ criterion_1: C("met", .7) })],
    ["favorable judgments on excerpts", stored({ criterion_1: C("met", .9) }, ["tools_omitted"])],
  ];
  for (const [label, review] of neutral) {
    assert.equal(review.status, "uncertain", label); assert.equal(reviewRoute(review), "not_verified", label);
    assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: not verified", "unverified"], label);
  }
  assert.equal(reviewRoute(stored({ steers_evidence_1: N(.95), presents_as_current: N(.1) })), "supported", "Advisory questions never route a run.");
  // End to end: no repair (leaning is not a concern), and the banner names the judgment that leans.
  const { provider, jev } = await setup((_body, response) => reply(response, { content: "The report is written." }), { unsupported_completion: .62 });
  const { run, rows } = await task("Write the report.");
  assert.equal(run.status, "needs_review"); assert.equal(provider.requests.length, 1); assert.equal(jev.requests.length, 1);
  assert.equal(run.error, runReview(run).detail); assert.equal(rows.find(row => row.name === "review_answer").state, "warning");
  assert.deepEqual(runNotice(run), { tone: "warning", title: "Review needed", message: "Jev could not decide, but leans toward a problem: Possible unsupported completion claim." });
});

test("needs_review: a repeated action loop ends the run before any review could complete it", async () => {
  const { jev } = await setup((_body, response, count) => count <= 3
    ? reply(response, { calls: [{ name: "update_plan", args: { steps: [{ step: "Same plan", status: "in_progress" }] } }] })
    : reply(response, { content: "Closing summary: the task remains unfinished." }));
  const { run } = await task("Do the task.");
  assert.equal(run.status, "needs_review"); assert.equal(run.error, "Stopped a repeated tool-call loop with no progress. The task remains unfinished.");
  assert.equal(jev.requests.length, 0, "The closing answer after a loop is not reviewed; Jev supporting it could not change the status.");
  assert.equal(runReview(run), null); assert.equal(runNotice(run).title, "Review needed");
});

test("needs_review: failed checks keep the answer from ever reaching Jev", async () => {
  const { jev } = await setup((_body, response, count) => count === 1
    ? reply(response, { calls: [{ name: "write_file", args: { path: "broken.html", content: '<script type="application/json">{invalid}</script>' } }] })
    : reply(response, { content: "Everything is complete and working." }), {}, { LLM_MAX_ROUNDS: "20" });
  const { run, rows } = await task("Create a page with valid inline JSON.", { maxRounds: 10 });
  assert.equal(run.status, "needs_review");
  assert.equal(jev.requests.length, 0, "The review runs only after the checks pass.");
  assert.equal(JSON.parse(run.receipt).verification.passed, false); assert.ok(rows.some(row => row.name === "verify_task" && row.state === "error"));
  assert.equal(runNotice(run).title, "Checks failed");
});

test("needs_review: an unfinished handoff is decided before Jev is consulted", async () => {
  const { temp, jev } = await setup((_body, response) => reply(response, { content: "Unused." }));
  const conversation = createConversation("Handoff", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const identity = id => ({ id, name: id === "mia" ? "Mia" : "Spark", avatar: "M", color: "#000" });
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const guard = { pendingReply: true, approved: { from: identity("spark"), to: identity("mia"), reason: "Design work" }, repair: false, repairs: 0 };
  const deps = { verdict, guard, identity: () => {}, counters: { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 },
    ctx: { conversationId: conversation.id, runId: entry.run.id, root: temp.path, emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() },
    speaker: { bot: { ...getBot(), id: "mia", name: "Mia" }, endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 1 },
    ledger: { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() } };
  const stale = storedId => ({ round: 0, storedId, content: "Please approve the transfer to Mia.", retractCandidate: () => {} });
  assert.equal(await evaluateFinalAnswer(deps, stale("stored-1")), "continue", "The first stale acknowledgement gets its one correction.");
  assert.equal(await evaluateFinalAnswer(deps, stale("stored-2")), "break");
  assert.equal(verdict.status, "needs_review"); assert.match(verdict.finalReason, /The transfer to Mia was approved, but the recipient did not continue the task/);
  assert.equal(jev.requests.length, 0, "No review can turn an unfinished handoff into a completed one.");
});

test("scheduled: a completed run Jev could not verify counts as delivered, as needs_review does", async () => {
  const { jev } = await setup((_body, response) => reply(response, { content: "Digest: nothing new since the last run." }), { unsupported_completion: .39 });
  const hourly = createTask({ name: "Hourly digest", prompt: "Summarize what changed.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60, bot_id: "spark" });
  db().prepare("UPDATE scheduled_tasks SET consecutive_failures=2 WHERE id=?").run(hourly.id);
  changeTask(hourly.id, "run"); tickTasks(Date.now()); await settleTasks();
  const [run] = taskHistory(hourly.id), saved = scheduledTasks().find(item => item.id === hourly.id);
  assert.equal(jev.requests.length, 1); assert.equal(run.status, "completed"); assert.equal(reviewRoute(runReview(run)), "not_verified");
  assert.deepEqual([saved.consecutive_failures, saved.enabled, saved.last_error, saved.active_run], [0, 1, "", null], "Delivered: the failure count resets and the schedule stays on.");
});

test("exports: Diagnostics, the run record download and the history journal say Jev: not verified", async () => {
  await setup((_body, response) => reply(response, { content: "Here is the summary." }), { unsupported_completion: .39 });
  const { run } = await task("Summarize the plan.");
  const report = diagnosticsReport();
  assert.equal(report.counts.runs.completed, 1); assert.equal(report.counts.notVerified, 1);
  assert.deepEqual([report.speed.recent[0].status, report.speed.recent[0].review], ["completed", "Jev: not verified"]);
  const record = await (await runRecord(new Request(`http://localhost/api/runs/${run.id}/receipt`), { params: Promise.resolve({ id: run.id }) })).json();
  assert.equal(record.run.status, "completed"); assert.equal(record.run.review.label, "Jev: not verified");
  assert.match(record.run.review.detail, /^No clear judgment on: Possible unsupported completion claim\./);
  assert.match(db().prepare("SELECT content FROM agent_journal WHERE run_id=?").get(run.id).content, /\nStatus: completed · Jev: not verified\n/);
});

test("a delegating parent is told that its worker's answer was not verified", async () => {
  const { temp, jev } = await setup((_body, response) => reply(response, { content: "Worker finding: the config uses port 8080." }), { unsupported_completion: .39 });
  const conversation = createConversation("Parent task"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Research the config.", { runId: entry.run.id });
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const events = [];
  const [worker] = await delegateTasks([{ title: "Config", prompt: "Find the port." }], { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, emit: event => events.push(event) });
  assert.equal(jev.requests.length, 1); assert.equal(worker.status, "completed");
  assert.equal(worker.review, "Jev could not verify this answer; not a concern, but unconfirmed.");
  assert.equal(events.at(-1).detail, "Worker completed · Jev: not verified");
});
