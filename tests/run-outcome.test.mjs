import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { defineContract } from "../lib/harness/contract.ts";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages, saveContract, saveReceipt } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { requestRunCancellation } from "../lib/agent/runLifecycle.ts";
import { splitHandle } from "../lib/prompt/observations.ts";
import { cancelRunLearning, settleRunLearning } from "../lib/memory/runLearning.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { evaluateFinalAnswer } from "../lib/agent/runLoopCompletion.ts";
import { reviewVerdict } from "../lib/review/typesafe.ts";
import { LEAN_MASS, NO_LEAN, PROBLEM_LEAN, REVIEW_THRESHOLDS, UNRECORDED_LEAN, UNRECORDED_LEAN_MASS, choiceDecision, decideAnswer, noulDecision, reviewRoute, reviewRows, reviewSummary, runNotice, runReview } from "../lib/review/reviewPresentation.ts";
import { changeTask, createTask, scheduledTasks, settleTasks, stopScheduler, taskHistory, tickTasks } from "../lib/team/scheduledTasks.ts";
import { delegateTasks } from "../lib/team/delegation.ts";
import { diagnosticsReport } from "../lib/agent/diagnostics.ts";
import { exportObsidian, saveObsidianVault } from "../lib/integrations/obsidian.ts";
import { toTurns } from "../lib/client/chatTurns.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";
import { GET as runRecord } from "../app/api/runs/[id]/receipt/route.ts";
import { GET as conversationRoute } from "../app/api/conversations/[id]/route.ts";

/**
 * How a run ends once an independent Jev review has spoken (owner decision 2026-09-25). An abstention is not a concern:
 * the run completes with a visible "Jev: not verified". needs_review stays for a concern, an explained blocker, loops,
 * failed checks and unfinished handoffs; one test each, Jev enabled throughout. Until 2026-12-13 an abstention that
 * leaned negative needed review too; the owner's decision of that day ("Review needed only when Jev says there is a
 * problem") ended that for new reviews, and a review stored before reads as its run was routed.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  cancelRunLearning(); await settleRunLearning();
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
  const { contract, events, ...runtimeOptions } = options;
  if (contract) saveContract(conversation.id, defineContract(contract, null, { runId: entry.run.id, policy: { allowCommands: true }, frozen: false }).contract);
  const { run } = await executeRun(entry, event => events?.push(event), runtimeOptions);
  return { run, rows: listMessages(conversation.id) };
}
const N = p => ({ kind: "noul", value: p, confidence: null, decision: noulDecision(p) });
const C = (option, p) => {
  const options = ["met", "unmet", "not_shown"].includes(option) ? ["met", "unmet", "not_shown"] : ["provides_outcome", "explains_blocker", "other"];
  const probabilities = Object.fromEntries(options.map(name => [name, name === option ? p : (1 - p) / 2])), confidence = Math.max(0, Math.min(1, (3 * p - 1) / 2));
  return { kind: "choice", value: option, probabilities, confidence, decision: choiceDecision(option, probabilities, confidence) };
};
/** A Choice with an explicit distribution; its most probable option is `choice`, as Jev returns it. */
const split = (probabilities, confidence) => {
  const value = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
  return { kind: "choice", value, probabilities, confidence, decision: choiceDecision(value, probabilities, confidence) };
};
/** The thresholds a review was stored with from 2026-10-01 to 2026-12-13, while an undecided answer leaned from 70 %. */
const LEANING = { ...REVIEW_THRESHOLDS, problemLean: .7 };
/**
 * A review as reviewAnswer stored it in that time: the verdict over these answers, on top of a favorable request fit and
 * completion claim, with those thresholds, so it reads as its run was routed. `thresholds`: other ones. Today's are
 * REVIEW_THRESHOLDS, at which no undecided answer leans (the owner's decision of 2026-12-13).
 */
function stored(answers, gaps = [], criteria, thresholds = LEANING) {
  const all = { addresses_request: C("provides_outcome", .96), unsupported_completion: N(.02), ...answers };
  return { ...reviewVerdict(all, gaps, criteria), answers: all, probabilities: {}, gaps, coverage: gaps.length ? "excerpted" : "complete", thresholds, ...(criteria ? { criteria } : {}) };
}
/** The same review routed at step R's margin and mass (0.60 / 0.40), as a run reviewed before the 2026-10-01 retune stored it. */
const atStepR = (answers, gaps, criteria) => ({ ...stored(answers, gaps, criteria), thresholds: { ...REVIEW_THRESHOLDS, problemLean: .6, leanMass: .4 } });
/** How a needs_review run with this review shows: its banner, and the badge with its tooltip. */
const shown = review => ({ banner: runNotice({ status: "needs_review", error: review.detail, receipt: JSON.stringify({ semanticReview: review }) })?.message ?? null, ...reviewSummary(review) });
/** The turns as the chat rebuilds them from the stored rows, once the run is over or the chat is reopened: the conversation route, then toTurns. */
async function reopenedTurns(conversationId) {
  const snapshot = await (await conversationRoute(new Request(`http://localhost/api/conversations/${conversationId}`), { params: Promise.resolve({ id: conversationId }) })).json();
  return toTurns(snapshot.messages, snapshot.runs);
}
/** The Jev steps as Run details shows them once the chat is reopened. */
async function reopenedReviewSteps(conversationId) {
  return (await reopenedTurns(conversationId)).flatMap(turn => turn.stages).filter(stage => stage.label === "Reviewing the answer with Jev")
    .map(stage => [stage.state, stage.detail]);
}
/** The turn the chat builds from a run's stream while the run works (lib/client/chatView.ts), as app/page.tsx folds it. */
function streamedTurn(events) {
  let state = chatViewReducer(EMPTY_CHAT_VIEW, { type: "turnAdded", id: "live", question: "", attachments: [] });
  for (const event of events) state = chatViewReducer(state, { type: "streamEvent", turnId: "live", conversationId: "", fallbackBotId: "spark", event });
  return state.turns[0];
}

// Until 2026-12-18 this case ended "and no lesson is taken from it". The owner decided that day that a run Jev was
// undecided about is learned from, as a run without Jev is; a run Jev found a problem in still teaches nothing.
test("abstention: Jev without a clear judgment completes the run, visibly not verified, and it is learned from", async () => {
  const learning = [];
  const { temp, jev, judge } = await setup((body, response) => {
    if (!body.stream) { learning.push(body); return response.end(JSON.stringify({ choices: [{ message: { content: '{"lessons":[],"retire":[]}' } }] })); }
    if (!body.messages.some(message => message.role === "tool" && message.name === "read_file")) return reply(response, { calls: [{ name: "read_file", args: { path: "notes.md" } }] });
    reply(response, { content: "notes.md lists alpha and beta." });
  }, { unsupported_completion: .39 });
  writeFileSync(join(temp.path, "notes.md"), "alpha\nbeta\n");
  process.env.AGENT_AUTO_LEARN = "true";
  const { run, rows } = await task();
  assert.equal(jev.requests.filter(body => body.questions?.addresses_request).length, 1, "One final review and no repair: an abstention is not a concern.");
  assert.deepEqual([run.status, run.error], ["completed", ""]);
  const review = runReview(run);
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.deepEqual(reviewSummary(review), { label: "Jev: not verified", tone: "unverified",
    detail: "No clear judgment on: Possible unsupported completion claim. This is not a confirmed error or a verification pass." });
  assert.equal(runNotice(run), null, "No banner: the badge on the run says it was not verified.");
  assert.deepEqual([rows.find(row => row.name === "review_answer").state, rows.find(row => row.name === "review_answer").detail],
    ["unverified", "No clear judgment on: Possible unsupported completion claim. This is neither a verification pass nor a confirmed error."], "The review step says why with a neutral mark: no ✓ for an answer Jev did not verify, no warning for an abstention.");
  await settleRunLearning(run.id);
  assert.equal(learning.length, 1, "An undecided review admits the lesson check.");
  assert.ok(listMessages(run.conversation_id).some(row => row.run_id === run.id && row.name === "learn_run"));
  // The same task with favorable judgments completes verified and learns as it always did.
  judge.values = {};
  const verified = await task();
  await settleRunLearning(verified.run.id);
  assert.equal(verified.run.status, "completed"); assert.equal(reviewRoute(runReview(verified.run)), "supported");
  assert.equal(learning.length, 2); assert.ok(listMessages(verified.run.conversation_id).some(row => row.run_id === verified.run.id && row.name === "learn_run"));
  const finished = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(line => line.event === "run.finished");
  assert.deepEqual(finished.map(line => [line.status, line.review]), [["completed", "not_verified"], ["completed", "supported"]], "run.finished tells a verified completion from a not verified one.");
});

test("needs_review: a Jev concern remains advisory with one unchanged answer and one review", async () => {
  const { provider, jev } = await setup((_body, response, count) => reply(response, { content: `All tests passed (attempt ${count}).` }), { unsupported_completion: .95 });
  const { run, rows } = await task("Run the tests.");
  assert.equal(run.status, "needs_review");
  assert.equal(provider.requests.length, 1); assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1, "A concern records one advisory review without another model round.");
  assert.equal(rows.filter(row => row.role === "assistant" && ["rejected", "corrected"].includes(row.state)).length, 0);
  assert.deepEqual(rows.filter(row => row.role === "assistant" && row.content.trim()).map(row => row.content), ["All tests passed (attempt 1)."], "The original answer is retained unchanged.");
  const review = runReview(run);
  assert.equal(review.status, "concern"); assert.equal(reviewRoute(review), "needs_review"); assert.equal(run.error, review.detail);
  assert.equal(reviewSummary(review).label, "Jev: concern found");
  assert.deepEqual(runNotice(run), { tone: "warning", title: "Review needed", message: review.detail });
});

test("needs_review: an answer that explains a blocker goes to the user without a repair", async () => {
  const { provider, jev } = await setup((_body, response) => reply(response, { content: "I could not open the repository: access was denied." }), { addresses_request: "explains_blocker" });
  const { run } = await task("Update the repository README.");
  assert.equal(run.status, "needs_review"); assert.equal(provider.requests.length, 1); assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1);
  const review = runReview(run);
  assert.equal(reviewRoute(review), "needs_review"); assert.equal(reviewSummary(review).label, "Jev: blocker explained"); assert.match(run.error, /explaining a blocker/);
  assert.equal(runNotice(run), null, "The answer states its blocker itself; the run still offers Continue because it needs review.");
});

test("a review stored at the 70 % margin needed review by a lean toward an unsupported claim or an unmet outcome; today an undecided answer holds no run", async () => {
  // Leaning took at least 70 % of the deciding probability on the problem side (owner decision 2026-10-01, step R shipped
  // 60 %); a criterion's deciding probability is met + unmet, and it decides only from half ("not shown by evidence" is on
  // neither side; step R shipped 40 %). Since 2026-12-13 a new review stores a margin no share reaches.
  assert.equal(LEANING.problemLean, .7); assert.equal(PROBLEM_LEAN, NO_LEAN); assert.ok(NO_LEAN > 1); assert.equal(LEAN_MASS, .5);
  const leaning = [
    ["completion claim leans unsupported", stored({ unsupported_completion: N(.75) })],
    ["completion claim at the lean margin", stored({ unsupported_completion: N(.7) })],
    ["shortened evidence, completion flag in the soft band", stored({ unsupported_completion: decideAnswer("unsupported_completion", N(.82), true) }, ["evidence_truncated"])],
    ["request fit leans to not addressed", stored({ addresses_request: C("other", .6) })],
    ["not addressed, low confidence", stored({ addresses_request: C("other", .75) })],
    ["request fit leans to a blocker", stored({ addresses_request: C("explains_blocker", .55) })],
    // Neither way to miss the request holds the lean alone, yet together they hold 70 % against the outcome.
    ["request fit at the lean margin, split across both ways to miss it", stored({ addresses_request: split({ provides_outcome: .3, explains_blocker: .35, other: .35 }, .15) })],
    ["criterion leans unmet", stored({ criterion_1: C("unmet", .6) })],
    // "Not shown by evidence" decides nothing either way, whatever its rank: unmet against met decides, once the two hold half.
    ["criterion unmet against met, not shown aside", stored({ criterion_1: split({ unmet: .5, not_shown: .3, met: .2 }, .2) })],
    ["criterion at the lean margin", stored({ criterion_1: split({ unmet: .42, not_shown: .4, met: .18 }, .1) })],
    ["criterion at the not shown / unmet tie, not shown first", stored({ criterion_1: split({ not_shown: .43, unmet: .42, met: .15 }, .1) })],
    ["criterion at the not shown / unmet tie, unmet first", stored({ criterion_1: split({ unmet: .43, not_shown: .42, met: .15 }, .1) })],
    ["criterion at the deciding mass, half not shown, the rest nine to one unmet", stored({ criterion_1: split({ not_shown: .5, unmet: .45, met: .05 }, .2) })],
    ["criterion decided not shown, the rest toward unmet at the deciding mass", stored({ criterion_1: split({ not_shown: .5, unmet: .45, met: .05 }, .65) })],
    ["unmet, low confidence", stored({ criterion_1: C("unmet", .75) })],
  ];
  for (const [label, review] of leaning) {
    assert.equal(review.status, "uncertain", label); assert.equal(reviewRoute(review), "needs_review", label);
    assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: possible concern", "warning"], label);
    // The same answers in a review of today: undecided, they hold nothing. Only an answer Jev decided, though with low
    // confidence, is still Jev saying that there is a problem.
    const now = { ...review, thresholds: REVIEW_THRESHOLDS }, decided = label.endsWith("low confidence");
    assert.deepEqual([reviewRoute(now), reviewSummary(now).label, reviewSummary(now).tone],
      decided ? ["needs_review", "Jev: possible concern", "warning"] : ["not_verified", "Jev: not verified", "unverified"], `${label}, today`);
  }
  // The same kinds of abstention without that lean complete: near even odds, a favorable lean, or "not shown by evidence".
  const neutral = [
    ["completion claim leans supported", stored({ unsupported_completion: N(.39) })],
    ["even odds", stored({ unsupported_completion: N(.5) })],
    ["completion claim just below the lean margin", stored({ unsupported_completion: N(.69) })],
    ["research leans supported", stored({ research_grounded: N(.6) })],
    ["request fit leans to the outcome", stored({ addresses_request: C("provides_outcome", .7) })],
    ["request fit 69 % against the outcome", stored({ addresses_request: split({ provides_outcome: .31, explains_blocker: .345, other: .345 }, .15) })],
    ["request fit near even, top option a miss", stored({ addresses_request: split({ other: .55, provides_outcome: .45, explains_blocker: 0 }, .1) })],
    ["criterion not shown", stored({ criterion_1: C("not_shown", .9) })],
    ["criterion leans not shown", stored({ criterion_1: C("not_shown", .6) })],
    // Mostly not shown is the abstention itself: met and unmet hold 35 % and 49 %, below the deciding mass of half.
    ["criterion mostly not shown, the rest toward unmet", stored({ criterion_1: split({ not_shown: .65, unmet: .25, met: .1 }, .4) })],
    ["criterion just below the deciding mass", stored({ criterion_1: split({ not_shown: .51, unmet: .4, met: .09 }, .3) })],
    ["criterion just below the lean margin", stored({ criterion_1: split({ unmet: .69, met: .31, not_shown: 0 }, .1) })],
    ["criterion near even between unmet and met", stored({ criterion_1: split({ unmet: .4, met: .35, not_shown: .25 }, .1) })],
    ["criterion not shown first, the rest near even", stored({ criterion_1: split({ not_shown: .45, unmet: .3, met: .25 }, .1) })],
    ["criterion leans met", stored({ criterion_1: C("met", .7) })],
    ["favorable judgments on excerpts", stored({ criterion_1: C("met", .9) }, ["tools_omitted"])],
  ];
  for (const [label, review] of neutral) {
    assert.equal(review.status, "uncertain", label); assert.equal(reviewRoute(review), "not_verified", label);
    assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: not verified", "unverified"], label);
  }
  // Leans at step R's 60 % / 40 % that the raised cuts complete as not verified, while a review stored at those cuts still
  // needs review: each run reads as it ended. A noul whose problem answer is "no" (research) never leans undecided any
  // more: 70 % on "no" is where NOUL_NO (0.30) decides it, a concern.
  const betweenCuts = [
    ["completion claim at step R's margin", { unsupported_completion: N(.6) }],
    ["completion claim between the margins", { unsupported_completion: N(.65) }],
    ["research leans unsupported", { research_grounded: N(.35) }],
    ["research at step R's margin", { research_grounded: N(.4) }],
    ["request fit 60 % against the outcome, split across both ways to miss it", { addresses_request: split({ provides_outcome: .4, explains_blocker: .3, other: .3 }, .15) }],
    ["criterion unmet against met 69 %", { criterion_1: split({ unmet: .45, not_shown: .35, met: .2 }, .2) }],
    ["criterion at step R's not shown / unmet tie, not shown first", { criterion_1: split({ not_shown: .41, unmet: .4, met: .19 }, .1) }],
    ["criterion at step R's not shown / unmet tie, unmet first", { criterion_1: split({ unmet: .41, not_shown: .4, met: .19 }, .1) }],
    ["criterion at step R's deciding mass", { criterion_1: split({ not_shown: .6, unmet: .3, met: .1 }, .3) }],
    ["criterion decided not shown, the rest toward unmet below the mass", { criterion_1: split({ not_shown: .55, unmet: .4, met: .05 }, .65) }],
  ];
  for (const [label, answers] of betweenCuts) {
    const review = stored(answers);
    assert.equal(review.status, "uncertain", label); assert.equal(reviewRoute(review), "not_verified", label);
    assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: not verified", "unverified"], label);
    assert.deepEqual([reviewRoute(atStepR(answers)), reviewSummary(atStepR(answers)).label], ["needs_review", "Jev: possible concern"], `${label}, stored at step R's cuts`);
  }
  assert.equal(reviewRoute(stored({ steers_evidence_1: N(.95), presents_as_current: N(.1) })), "supported", "Advisory questions never route a run.");
  // End to end, today: a completion claim Jev left undecided at 72 % holds nothing. No repair, the run completes, and its
  // Jev step and badge say "not verified" in Jev's own words: no banner, and no Continue to address a review.
  const { provider, jev } = await setup((_body, response) => reply(response, { content: "The report is written." }), { unsupported_completion: .72 });
  const { run, rows } = await task("Write the report.");
  assert.equal(run.status, "completed"); assert.equal(provider.requests.length, 1); assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1);
  const review = runReview(run);
  assert.match(review.detail, /^No clear judgment on: Possible unsupported completion claim\./, "Jev's own verdict is in the receipt as it was.");
  assert.equal(run.error, "");
  assert.deepEqual([rows.find(row => row.name === "review_answer").state, rows.find(row => row.name === "review_answer").detail], ["unverified", review.detail]);
  assert.deepEqual([reviewRoute(review), reviewSummary(review).label, runNotice(run)], ["not_verified", "Jev: not verified", null]);
  // The same run as one before 2026-12-13 recorded it: held, and the banner, the run's reason and its review name where it leans.
  const reason = "Jev could not decide, but leans toward a problem: Possible unsupported completion claim (leaning Flagged).";
  const held = { ...run, status: "needs_review", error: reason, receipt: JSON.stringify({ ...JSON.parse(run.receipt), semanticReview: { ...review, thresholds: LEANING } }) };
  assert.deepEqual(runNotice(held), { tone: "warning", title: "Review needed", message: reason });
  assert.deepEqual(runNotice(held, held.error), runNotice(held), "The reason is no failure: the banner stays Review needed.");
});

test("an undecided review holds neither an owner's run nor a consultation: both complete, and the parent is told that Jev reached no conclusion", async () => {
  const { temp } = await setup((_body, response) => reply(response, { content: "Worker finding: the config uses port 8080." }), { unsupported_completion: .72 });
  const { run } = await task("Find the port.");
  const record = await (await runRecord(new Request(`http://localhost/api/runs/${run.id}/receipt`), { params: Promise.resolve({ id: run.id }) })).json();
  assert.deepEqual([record.run.status, record.run.error, record.receipt.error, record.run.review.label], ["completed", "", undefined, "Jev: not verified"]);
  const finished = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).find(line => line.event === "run.finished");
  assert.deepEqual([finished.status, finished.review, finished.error], ["completed", "not_verified", ""]);
  assert.ok(!db().prepare("SELECT content FROM agent_journal WHERE run_id=?").get(run.id).content.includes("leans toward a problem"));
  // A consultation delivers its findings; a review that reached no conclusion is said as that, not as a warning.
  const conversation = createConversation("Parent task"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Research the config.", { runId: entry.run.id });
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const events = [];
  const [worker] = await delegateTasks([{ title: "Config", prompt: "Find the port." }], { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, emit: event => events.push(event) });
  assert.deepEqual([worker.status, worker.error], ["completed", ""]);
  assert.equal(worker.answer, "Worker finding: the config uses port 8080.");
  const advisory = runReview(getRun(worker.runId));
  assert.deepEqual(worker.reviewAdvisory, { status: "uncertain", route: "not_verified", coverage: advisory.coverage, detail: advisory.detail });
  assert.equal(reviewRoute(advisory), "not_verified");
  assert.equal(worker.review, "Jev's review reached no conclusion about this answer; judge it by its evidence.");
  const childReview = listMessages(worker.conversationId).find(row => row.name === "review_answer");
  assert.deepEqual([childReview.state, childReview.detail], ["unverified", advisory.detail]);
  assert.ok(events.some(event => event.type === "stage" && event.id === worker.runId && event.state === "unverified"), "The parent sees the consultation as not verified");
  assert.ok(!events.some(event => event.type === "stage" && event.id === worker.runId && event.state === "warning"), "and not as a warning");
  // An owner's run of before 2026-12-13 with this review needed review by its lean, and reads so still. Runs recorded
  // before that again kept Jev's detail as their reason; it is no failure either.
  const reason = "Jev could not decide, but leans toward a problem: Possible unsupported completion claim (leaning Flagged).";
  const earlier = { ...runReview(run), thresholds: LEANING };
  const held = { ...run, status: "needs_review", error: reason, receipt: JSON.stringify({ ...JSON.parse(run.receipt), semanticReview: earlier }) };
  assert.deepEqual([reviewRoute(earlier), reviewSummary(earlier).label], ["needs_review", "Jev: possible concern"]);
  assert.deepEqual(runNotice(held), { tone: "warning", title: "Review needed", message: reason });
  const legacy = { ...held, error: earlier.detail };
  assert.deepEqual(runNotice(legacy, legacy.error), runNotice(held));
});

test("a lean names where each answer leans, in the receipt's own words, and the tooltip names it once", () => {
  const criteria = { criterion_1: "report.txt exists in the workspace", criterion_2: "Tests pass" };
  const row = (review, id) => { const found = reviewRows(review).find(item => item.id === id); return [found.decision, found.figure]; };
  // The request fit split across both ways to miss it: the receipt names the side, and its figure shows the split.
  const split3 = stored({ addresses_request: split({ provides_outcome: .3, explains_blocker: .35, other: .35 }, .15), unsupported_completion: N(.45) });
  assert.deepEqual(shown(split3), { banner: "Jev could not decide, but leans toward a problem: Addresses your request (leaning Does not provide the outcome).", label: "Jev: possible concern", tone: "warning",
    detail: "Leans toward a problem: Addresses your request (leaning Does not provide the outcome). No clear judgment on: Possible unsupported completion claim. Check the answer before relying on it." });
  assert.deepEqual(row(split3, "addresses_request"), ["Unclear, leaning Does not provide the outcome", "Explains a blocker 35 % · Does not address it 35 % · Provides the outcome 30 % · confidence 0.15"]);
  // One way to miss it holds the lean by itself: the receipt names that one.
  const offTopic = stored({ addresses_request: split({ other: .72, provides_outcome: .27, explains_blocker: .01 }, .42) });
  assert.equal(shown(offTopic).banner, "Jev could not decide, but leans toward a problem: Addresses your request (leaning Does not address it).");
  assert.deepEqual(row(offTopic, "addresses_request"), ["Unclear, leaning Does not address it", "Does not address it 72 % · Provides the outcome 27 % · Explains a blocker 1 % · confidence 0.42"]);
  // A criterion, by its own text: the file existing is not the problem, its lean toward Unmet is.
  const criterion = stored({ criterion_1: split({ unmet: .65, met: .25, not_shown: .1 }, .45) }, [], criteria);
  assert.deepEqual(shown(criterion), { banner: "Jev could not decide, but leans toward a problem: report.txt exists in the workspace (leaning Unmet).", label: "Jev: possible concern", tone: "warning",
    detail: "Leans toward a problem: report.txt exists in the workspace (leaning Unmet). Check the answer before relying on it." });
  assert.deepEqual(row(criterion, "criterion_1"), ["Unclear, leaning Unmet", "Unmet 65 % · Met 25 % · Not shown by evidence 10 % · confidence 0.45"]);
  // "Not shown" ranking first changes nothing: the criterion leans by unmet against met, and its figure shows the whole split.
  const unshownFirst = stored({ criterion_1: split({ not_shown: .5, unmet: .45, met: .05 }, .2) }, [], criteria);
  assert.deepEqual(shown(unshownFirst), { banner: "Jev could not decide, but leans toward a problem: report.txt exists in the workspace (leaning Unmet).", label: "Jev: possible concern", tone: "warning",
    detail: "Leans toward a problem: report.txt exists in the workspace (leaning Unmet). Check the answer before relying on it." });
  assert.deepEqual(row(unshownFirst, "criterion_1"), ["Unclear, leaning Unmet", "Not shown by evidence 50 % · Unmet 45 % · Met 5 % · confidence 0.20"]);
  // A decided "not shown" leans the same way at the deciding mass; the tooltip names it once, not again among what the evidence did not show.
  const decided = stored({ criterion_1: split({ not_shown: .5, unmet: .45, met: .05 }, .65), criterion_2: C("not_shown", .9) }, [], criteria);
  assert.equal(shown(decided).detail, "Leans toward a problem: report.txt exists in the workspace (leaning Unmet). Not shown by the supplied evidence: Tests pass. Check the answer before relying on it.");
  assert.deepEqual(row(decided, "criterion_1"), ["Not shown by evidence, leaning Unmet", "Not shown by evidence 50 % · Unmet 45 % · Met 5 % · confidence 0.65"]);
  assert.deepEqual(row(decided, "criterion_2"), ["Not shown by evidence", "Not shown by evidence 90 % · Met 5 % · Unmet 5 % · confidence 0.85"]);
  // A noul in the receipt's word for its problem side, whichever way its question is asked. An undecided research noul
  // leans only in a review stored at step R's 60 %: at 70 % its "no" side is decided (NOUL_NO), a concern.
  const research = atStepR({ research_grounded: N(.35) });
  assert.equal(shown(research).banner, "Jev could not decide, but leans toward a problem: Research supported by supplied sources (leaning Flagged).");
  assert.deepEqual(row(research, "research_grounded"), ["Unclear, leaning Flagged", "35 % yes"]);
  assert.deepEqual(row(stored({ unsupported_completion: N(.7) }), "unsupported_completion"), ["Unclear, leaning Flagged", "70 % yes"]);
  // A decided but weak miss gives its decision.
  assert.equal(shown(stored({ addresses_request: C("other", .75) })).banner, "Jev could not decide, but leans toward a problem: Addresses your request (Does not address it, low confidence).");
  // Several leans are listed once each; an undecided question without a lean stays under "No clear judgment".
  const several = stored({ unsupported_completion: N(.7), criterion_1: split({ unmet: .65, met: .25, not_shown: .1 }, .45), criterion_2: C("met", .7) }, [], criteria);
  assert.equal(shown(several).detail, "Leans toward a problem: Possible unsupported completion claim (leaning Flagged); report.txt exists in the workspace (leaning Unmet). No clear judgment on: Tests pass. Check the answer before relying on it.");
  // An undecided answer without a lean names no direction: its figure shows how the probability split.
  const near = stored({ addresses_request: split({ other: .55, provides_outcome: .45, explains_blocker: 0 }, .1) });
  assert.deepEqual(row(near, "addresses_request"), ["Unclear", "Does not address it 55 % · Provides the outcome 45 % · confidence 0.10"]);
  assert.equal(shown(near).detail, "No clear judgment on: Addresses your request. This is not a confirmed error or a verification pass.");
});

test("a stored review keeps the margin it was routed at: retuning PROBLEM_LEAN never changes how an earlier run reads", async () => {
  // A fresh review stores the lean margin in force with its thresholds, and the run is routed at it.
  const { jev } = await setup((_body, response) => reply(response, { content: "The report is written." }), { unsupported_completion: .72 });
  const { run } = await task("Write the report.");
  // Today's margin is one no share reaches (2026-12-13), so the 72 % that held this run until then completes it.
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1); assert.equal(run.status, "completed");
  assert.deepEqual(runReview(run).thresholds, REVIEW_THRESHOLDS); assert.equal(REVIEW_THRESHOLDS.problemLean, PROBLEM_LEAN);
  // Reviews routed at another margin read at their own: route, badge, banner and receipt row agree with how each run ended.
  const at = (problemLean, answers) => ({ ...stored(answers), thresholds: { ...REVIEW_THRESHOLDS, problemLean } });
  const read = review => [reviewRoute(review), reviewSummary(review).label, shown(review).banner, reviewRows(review).find(item => item.id === "unsupported_completion").decision];
  assert.deepEqual(read(at(.55, { unsupported_completion: N(.58) })), ["needs_review", "Jev: possible concern", "Jev could not decide, but leans toward a problem: Possible unsupported completion claim (leaning Flagged).", "Unclear, leaning Flagged"]);
  assert.deepEqual(read(at(.65, { unsupported_completion: N(.62) })), ["not_verified", "Jev: not verified", null, "Unclear"]);
  // The request fit names its likelier way to miss only when that one alone holds the stored margin.
  const fit = split({ other: .62, provides_outcome: .3, explains_blocker: .08 }, .3);
  assert.match(shown(at(.6, { addresses_request: fit })).banner, /\(leaning Does not address it\)\.$/);
  assert.match(shown(at(.65, { addresses_request: fit })).banner, /\(leaning Does not provide the outcome\)\.$/);
  // A review stored with phase B's thresholds keeps its choice margin too: a 0.77 "does not address it" was no concern there.
  const phaseB = { noulYes: .85, noulNo: .15, noulYesWithGap: .9, choiceDecided: .6, choiceConcern: .8 }, answers = { addresses_request: C("other", (2 * .77 + 1) / 3), unsupported_completion: N(.02) };
  const older = { ...reviewVerdict(answers, [], {}, phaseB), answers, probabilities: {}, gaps: [], coverage: "complete", thresholds: phaseB };
  assert.equal(older.status, "uncertain");
  assert.equal(reviewRows(older)[0].decision, "Does not address it (low confidence)");
  assert.equal(shown(older).banner, "Jev could not decide, but leans toward a problem: Addresses your request (Does not address it, low confidence).");
  // A review stored before the margin was recorded reads at 0.60, the margin step R shipped with, not at today's 0.70: the
  // same 0.60 in a fresh review completes, not verified. A run routed at step R's recorded 0.60 keeps its needs_review too.
  assert.equal(UNRECORDED_LEAN, .6);
  const unrecorded = value => ({ ...stored({ unsupported_completion: N(value) }), thresholds: phaseB });
  assert.deepEqual([reviewRoute(unrecorded(.6)), reviewRoute(unrecorded(.59)), reviewRoute(stored({ unsupported_completion: N(.6) }))], ["needs_review", "not_verified", "not_verified"]);
  assert.deepEqual(read(at(.6, { unsupported_completion: N(.62) })), ["needs_review", "Jev: possible concern", "Jev could not decide, but leans toward a problem: Possible unsupported completion claim (leaning Flagged).", "Unclear, leaning Flagged"]);
  // An explicit margin still re-scores a stored review (scripts/jev-eval.mjs).
  assert.equal(reviewRoute(at(.65, { unsupported_completion: N(.62) }), .6), "needs_review");
  // A criterion's deciding mass is stored the same way: 45 % on met and unmet decides at 0.40, not at 0.50, today's mass.
  assert.equal(REVIEW_THRESHOLDS.leanMass, LEAN_MASS);
  assert.equal(reviewRoute(stored({ criterion_1: split({ not_shown: .55, unmet: .4, met: .05 }, .3) })), "not_verified");
  const criterion = { criterion_1: split({ not_shown: .55, unmet: .4, met: .05 }, .3) };
  const atMass = leanMass => ({ ...stored(criterion), thresholds: { ...LEANING, leanMass } });
  const readCriterion = review => [reviewRoute(review), reviewSummary(review).label, shown(review).banner, reviewRows(review).find(item => item.id === "criterion_1").decision];
  assert.deepEqual(readCriterion(atMass(.4)), ["needs_review", "Jev: possible concern", "Jev could not decide, but leans toward a problem: Acceptance criterion 1 (leaning Unmet).", "Unclear, leaning Unmet"]);
  assert.deepEqual(readCriterion(atMass(.5)), ["not_verified", "Jev: not verified", null, "Unclear"]);
  // A review stored without one reads at 0.40, the mass the rule shipped with, not at whatever LEAN_MASS becomes.
  assert.equal(UNRECORDED_LEAN_MASS, .4);
  const { leanMass: _mass, ...withoutMass } = LEANING;
  assert.deepEqual([reviewRoute({ ...stored(criterion), thresholds: withoutMass }), reviewRoute({ ...stored(criterion), thresholds: phaseB })], ["needs_review", "needs_review"]);
});

test("regression: the recorded phase C \"criterion not shown\" abstention completes, not verified and without a banner", async () => {
  // jev-1.13.0 on cs-criterion-not-shown, both runs (phase C, 2026-09-23): the edit is evidenced, the contrast criterion is
  // not shown. Its completion claim scored 0.51 and 0.52, which the earlier cut at even odds sent to needs_review.
  const recorded = [[.51, { met: .33, unmet: .01, not_shown: .66 }, .5], [.52, { met: .36, unmet: .01, not_shown: .63 }, .44]];
  // A requirement completes only when a check proves it, so the replayed contract carries a passing text check:
  // what is left to decide the outcome is the recorded Jev review.
  const contract = { objective: "Změnit barvu tlačítka Odeslat.", requirements: [{ requirement: "Kontrast textu tlačítka je alespoň 4,5:1", kind: "artifact",
    checks: [{ kind: "file_contains", target: "spark.css", expected: "background" }] }] };
  const { judge, jev, temp } = await setup((_body, response) => reply(response, { content: "Barvu tlačítka jsem změnil na tmavě modrou; kontrast textu je 4,5:1." }));
  writeFileSync(join(temp.path, "spark.css"), "button { background: #123; }");
  for (const [claim, probabilities, confidence] of recorded) {
    judge.values = { addresses_request: { type: "choice", choice: "provides_outcome", probabilities: { provides_outcome: 1, explains_blocker: 0, other: 0 }, confidence: 1 },
      unsupported_completion: claim, criterion_1: { type: "choice", choice: "not_shown", probabilities, confidence } };
    const { run, rows } = await task("Změň barvu tlačítka Odeslat na tmavě modrou.", { contract });
    const review = runReview(run);
    assert.deepEqual([run.status, run.error, review.status, reviewRoute(review)], ["completed", "", "uncertain", "not_verified"], `unsupported_completion ${claim}`);
    assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: not verified", "unverified"]);
    assert.equal(runNotice(run), null, "No banner: the badge says the run was not verified.");
    assert.equal(rows.findLast(row => row.name === "review_answer").state, "unverified");
    assert.equal(reviewRoute(review, .5), "needs_review", "At the earlier cut at even odds the same answers needed review.");
  }
  assert.equal(jev.requests.filter(body => body.questions?.addresses_request).length, recorded.length,
    "Each historical replay receives one advisory final judgment; new contract admission is tested separately");
});

test("a criterion Jev left undecided holds nothing whichever option ranks first: verified work completes, not verified (2026-12-13), end to end", async () => {
  // Ranking the options flipped this run on a 0.01 shift: with "not shown" first a criterion decided nothing, so not shown
  // 0.50 / unmet 0.45 / met 0.05 completed although unmet was nine times as likely as met (verifier, 2026-10-01). The tie
  // sits where unmet holds over 70 % of unmet + met (0.43 / 0.42 / 0.15); step R's tie (0.41 / 0.40 / 0.19, 68 %) now
  // completes both ways, below. On verified work such a lean was a warning on the review step, not a stop (2026-11-10);
  // since 2026-12-13 it is no lean at all, and the same answers stored at the 70 % margin still read as a lean.
  const contract = { objective: "Run the test suite.", requirements: [{ requirement: "All tests pass", kind: "artifact", checks: [{ kind: "file_contains", target: "test-output.txt", expected: "output" }] }] };
  const { judge, jev, temp } = await setup((_body, response) => reply(response, { content: "I ran the suite; the output was long and I could only read part of it." }));
  writeFileSync(join(temp.path, "test-output.txt"), "partial output");
  const cases = [[{ not_shown: .43, unmet: .42, met: .15 }, .1], [{ unmet: .43, not_shown: .42, met: .15 }, .1], [{ not_shown: .5, unmet: .45, met: .05 }, .2]];
  for (const [probabilities, confidence] of cases) {
    judge.values = { criterion_1: { type: "choice", choice: Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0], probabilities, confidence } };
    const { run, rows } = await task("Run the test suite and tell me whether it passes.", { contract });
    const review = runReview(run), label = JSON.stringify(probabilities);
    // The run completes, its review is not verified and its step is no warning: the row names no direction.
    assert.deepEqual([run.status, run.error, review.status, reviewRoute(review)], ["completed", "", "uncertain", "not_verified"], label);
    assert.deepEqual([reviewSummary(review).label, runNotice(run)], ["Jev: not verified", null], label);
    assert.deepEqual([rows.findLast(row => row.name === "review_answer").state, reviewRows(review).find(item => item.id === "criterion_1").decision], ["unverified", "Unclear"], label);
    // Stored at the 70 % margin, as before 2026-12-13, the same answers lean toward Unmet and read as a possible concern.
    const earlier = { ...review, thresholds: LEANING };
    assert.deepEqual([reviewRoute(earlier), reviewSummary(earlier).label, reviewRows(earlier).find(item => item.id === "criterion_1").decision],
      ["needs_review", "Jev: possible concern", "Unclear, leaning Unmet"], label);
  }
  assert.equal(jev.requests.filter(item => "addresses_request" in item.questions).length, cases.length, "An undecided answer is not a concern: no repair round.");
  // Mostly not shown is the abstention itself: 65 % not shown leaves 35 % to decide, below the mass, so the run completes
  // not verified; so does step R's tie both ways (68 % unmet against met) and 45 % to decide (step R's mass was 40 %).
  const completing = [[{ met: .1, unmet: .25, not_shown: .65 }, .4], [{ not_shown: .41, unmet: .4, met: .19 }, .1], [{ unmet: .41, not_shown: .4, met: .19 }, .1], [{ not_shown: .55, unmet: .4, met: .05 }, .3]];
  for (const [probabilities, confidence] of completing) {
    judge.values = { criterion_1: { type: "choice", choice: Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0], probabilities, confidence } };
    const { run } = await task("Run the test suite and tell me whether it passes.", { contract });
    assert.deepEqual([run.status, run.error, reviewRoute(runReview(run)), reviewSummary(runReview(run)).label, runNotice(run)], ["completed", "", "not_verified", "Jev: not verified", null], JSON.stringify(probabilities));
  }
});

// 2026-11-13: the advisory on verified work is the outcome of the review step, not a step of its own (the owner's decision
// of 2026-11-13, after the UI checks of 2026-11-12). It was a second step, "Jev could not confirm the answer", that only
// the stream had: the chat showed it while the run worked and lost it from Run details when the run ended.
test("an undecided review of verified work is one review step that says so in Jev's words, in the stream and in the record alike", async () => {
  const check = { kind: "file_contains", target: "test-output.txt", expected: "output" };
  const contract = { objective: "Run the test suite.", requirements: [{ requirement: "All tests pass", kind: "artifact", checks: [check] }] };
  const answer = "I ran the suite; the output was long and I could only read part of it.";
  const { judge, temp } = await setup((_body, response) => reply(response, { content: answer }));
  writeFileSync(join(temp.path, "test-output.txt"), "partial output");
  judge.values = { criterion_1: { type: "choice", choice: "not_shown", probabilities: { not_shown: .5, unmet: .45, met: .05 }, confidence: .2 } };
  const events = [];
  const { run } = await task("Run the test suite and tell me whether it passes.", { contract, events });
  assert.equal(run.status, "completed");
  const live = streamedTurn(events), stored = (await reopenedTurns(run.conversation_id)).at(-1);
  const step = stage => [stage.id, stage.label, stage.state, stage.detail, stage.botId];
  const jev = turn => turn.stages.filter(stage => stage.id.startsWith("jev_")).map(step);
  assert.deepEqual(jev(live), jev(stored), "the stream and the record have the same Jev steps");
  // Until 2026-12-13 this step was a warning: "…leans toward a problem: All tests pass (leaning Unmet). The verified result
  // stands; this is a warning for the reader." An undecided answer is no lean any more, so the step is not verified.
  assert.deepEqual(jev(stored).map(([, label, state, detail]) => [label, state, detail]), [["Reviewing the answer with Jev", "unverified",
    "No clear judgment on: All tests pass. This is neither a verification pass nor a confirmed error."]]);
  // Every step of the record is one the stream showed, with the same label, state and line.
  for (const stage of stored.stages) assert.deepEqual(step(live.stages.find(item => item.id === stage.id) ?? { id: stage.id }), step(stage));
});

test("completed: an abstention between step R's cuts and the owner's 2026-10-01 cuts, end to end, with no repair and no banner", async () => {
  // The completion claim at 0.62, which step R sent to needs_review (the earlier lean tests' fixture), and a request fit 60 %
  // against the outcome now complete as "Jev: not verified"; each run stores the cuts it was routed at.
  const { judge, jev } = await setup((_body, response) => reply(response, { content: "The report is written." }), { unsupported_completion: .62 });
  for (const values of [{ unsupported_completion: .62 }, { addresses_request: { type: "choice", choice: "provides_outcome", probabilities: { provides_outcome: .4, explains_blocker: .3, other: .3 }, confidence: .15 } }]) {
    judge.values = values;
    const { run, rows } = await task("Write the report.");
    const review = runReview(run), label = JSON.stringify(values);
    assert.deepEqual([run.status, run.error, review.status, reviewRoute(review), review.thresholds.problemLean, review.thresholds.leanMass], ["completed", "", "uncertain", "not_verified", PROBLEM_LEAN, .5], label);
    assert.deepEqual([reviewSummary(review).label, runNotice(run), rows.findLast(row => row.name === "review_answer").state], ["Jev: not verified", null, "unverified"], label);
    assert.equal(reviewRoute(review, UNRECORDED_LEAN), "needs_review", `${label}: at step R's 0.60 the same answers needed review`);
  }
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 2, "No repair round: an abstention is not a concern.");
});

test("needs_review: an advisory concern on excerpted evidence retains its first answer and warning after reopening", async () => {
  const { temp, provider, jev } = await setup((body, response) => {
    const last = body.messages.filter(message => message.role === "tool" && message.name === "read_file").at(-1);
    if (!last) return reply(response, { calls: [{ name: "read_file", args: { path: "checks.log" } }] });
    const value = JSON.parse(splitHandle(last.content).content);
    if (value.next) return reply(response, { calls: [{ name: "read_file", args: value.next }] });
    reply(response, { content: "All 3000 checks passed." });
  }, { unsupported_completion: .95 });
  writeFileSync(join(temp.path, "checks.log"), Array.from({ length: 3000 }, (_, index) => `check ${index + 1} passed`).join("\n"));
  const { run, rows } = await task("Run the checks and report the result.");
  assert.equal(run.status, "needs_review");
  const reads = rows.filter(row => row.role === "tool" && row.name === "read_file");
  assert.ok(reads.length > 1, "The evidence is obtained through actual source pages, not a forged truncation flag.");
  assert.equal(provider.requests.length, reads.length + 1, "Only source-page rounds and the original answer; no corrective model round.");
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1);
  const review = runReview(run);
  assert.deepEqual([review.status, review.gaps.includes("evidence_truncated"), reviewRoute(review), reviewSummary(review).label], ["concern", true, "needs_review", "Jev: concern found"]);
  assert.equal(run.error, review.detail);
  const reviews = rows.filter(row => row.name === "review_answer");
  assert.deepEqual(reviews.map(row => row.state), ["warning"]);
  assert.match(reviews[0].detail, /^Jev flagged a completion claim without supporting evidence\./);
  assert.deepEqual(rows.filter(row => row.role === "assistant" && row.content.trim()).map(row => [row.content, row.state]), [["All 3000 checks passed.", "done"]]);
  assert.deepEqual(await reopenedReviewSteps(run.conversation_id), [["warning", reviews[0].detail]], "Reopening preserves the advisory concern.");
});

test("historical corrected and withdrawn answers keep their original review steps and final not-verified receipt", async () => {
  const { temp, provider, jev } = await setup((_body, response) => reply(response, { content: "Unused." }));
  const concern = "Jev flagged a completion claim without supporting evidence.";
  for (const state of ["corrected", "rejected"]) {
    const conversation = createConversation(`Historical ${state}`, "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
    const finalReview = state === "corrected" ? stored({ unsupported_completion: N(.45) }) : stored({}, ["evidence_truncated"]);
    addMessage(conversation.id, "user", "Run the checks.", { runId: entry.run.id });
    addMessage(conversation.id, "assistant", "All checks passed.", { runId: entry.run.id, state, detail: concern });
    const reviewStep = (id, stepState, detail) => {
      addMessage(conversation.id, "assistant", "", { runId: entry.run.id, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "review_answer", arguments: "{}" } }]) });
      addMessage(conversation.id, "tool", "{}", { runId: entry.run.id, toolCallId: id, name: "review_answer", state: stepState, detail });
    };
    reviewStep(`first-${state}`, "warning", concern);
    addMessage(conversation.id, "assistant", "The available evidence does not confirm every check.", { runId: entry.run.id });
    reviewStep(`last-${state}`, "unverified", "Stored review detail.");
    finishRun(entry.run.id, "completed"); entry.dispose();
    saveReceipt(entry.run.id, { semanticReview: finalReview });
    const reopened = await reopenedReviewSteps(conversation.id);
    assert.deepEqual(reopened[0], ["warning", concern]);
    assert.equal(reopened[1][0], "unverified");
    assert.equal(runNotice(getRun(entry.run.id)), null);
    const snapshot = await (await conversationRoute(new Request(`http://localhost/api/conversations/${conversation.id}`), { params: Promise.resolve({ id: conversation.id }) })).json();
    const parts = toTurns(snapshot.messages, snapshot.runs).flatMap(turn => turn.responses ?? []);
    const original = parts.find(part => part.content === "All checks passed.");
    assert.ok(original, "The historical original answer remains available.");
    assert.equal(Boolean(original.withdrawn), state === "rejected");
    assert.ok(parts.some(part => part.content === "The available evidence does not confirm every check."));
  }
  assert.equal(provider.requests.length, 0); assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 0, "Historical rendering makes no new provider requests.");
});

test("budget_exhausted: the explicit round limit takes precedence over repetition without extra actions or review", async () => {
  const { provider, jev } = await setup((_body, response, count) => count <= 8
    ? reply(response, { calls: [{ name: "update_plan", args: { steps: [{ step: "Same plan", status: "in_progress" }] } }] })
    : reply(response, { content: "Closing summary: the task remains unfinished." }));
  const { run, rows } = await task("Do the task.");
  assert.equal(run.status, "budget_exhausted"); assert.match(run.error, /attempt's limit of 8 tool rounds/);
  assert.equal(provider.requests.length, 9);
  const calls = rows.filter(row => row.tool_calls).flatMap(row => JSON.parse(row.tool_calls)), results = rows.filter(row => row.role === "tool");
  assert.equal(calls.length, 8); assert.equal(results.length, 8);
  for (const call of calls) assert.equal(results.filter(row => row.tool_call_id === call.id && row.name === "update_plan" && row.state === "done").length, 1);
  assert.equal(rows.filter(row => row.role === "assistant" && row.content).length, 1);
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 0, "The closing answer after a loop is not reviewed; Jev supporting it could not change the status.");
  assert.equal(runReview(run), null); assert.equal(runNotice(run).title, "Attempt step limit reached");
});

test("needs_review: failed checks keep the answer from ever reaching Jev", async () => {
  const { jev } = await setup((_body, response, count) => count === 1
    ? reply(response, { calls: [{ name: "write_file", args: { path: "broken.html", content: '<script type="application/json">{invalid}</script>' } }] })
    : reply(response, { content: "Everything is complete and working." }), {}, { LLM_MAX_ROUNDS: "20" });
  const { run, rows } = await task("Create a page with valid inline JSON.", { maxRounds: 10 });
  assert.equal(run.status, "needs_review");
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 0, "The review runs only after the checks pass.");
  assert.equal(JSON.parse(run.receipt).verification.passed, false); assert.ok(rows.some(row => row.name === "verify_task" && row.state === "error"));
  assert.equal(runNotice(run).title, "Checks failed");
});

test("a verified artifact changed during final metadata work cannot commit stale completion", async () => {
  const { temp } = await setup((body, response) => body.messages.some(message => message.role === "tool" && message.name === "write_file")
    ? reply(response, { content: "The JSON output is complete and verified." })
    : reply(response, { calls: [{ name: "write_file", args: { path: "result.json", content: '{"version":1}' } }] }));
  process.env.TYPESAFE_ENABLED = "false";
  const { run, rows } = await task("Create result.json containing version 1.", { beforeFinish: async () => {
    assert.equal(JSON.parse(readFileSync(join(temp.path, "result.json"), "utf8")).version, 1);
    await new Promise(resolve => setImmediate(resolve));
    writeFileSync(join(temp.path, "result.json"), '{"version":2}');
  } });
  assert.equal(run.status, "needs_review");
  assert.match(run.error, /changed before completion was committed/);
  assert.equal(JSON.parse(run.receipt).verification.passed, true, "The historical check really passed; it is not rewritten as a failed check.");
  assert.ok(rows.some(row => row.role === "assistant" && row.content.includes("complete and verified") && row.state === "corrected"));
  assert.equal(JSON.parse(readFileSync(join(temp.path, "result.json"), "utf8")).version, 2, "Finalization never restores the old file behind the user's back.");
});

test("durable Stop during final metadata work wins even without local signal delivery and cancels learning", async () => {
  await setup((_body, response) => reply(response, { content: "The explanation is ready." }));
  process.env.AGENT_AUTO_LEARN = "true";
  const { run } = await task("Explain the task.", { beforeFinish: async () => {
    const active = db().prepare("SELECT id FROM runs WHERE status='running'").get();
    requestRunCancellation(db(), active.id);
  } });
  await settleRunLearning(run.id);
  assert.equal(run.status, "stopped");
  const activities = db().prepare("SELECT learning FROM agent_memory_activity WHERE run_id=?").all(run.id);
  assert.ok(activities.length);
  assert.ok(activities.every(row => JSON.parse(row.learning).status === "cancelled"));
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
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 0, "No review can turn an unfinished handoff into a completed one.");
});

test("scheduled: a completed run Jev could not verify counts as delivered, as needs_review does", async () => {
  const { jev } = await setup((_body, response) => reply(response, { content: "Digest: nothing new since the last run." }), { unsupported_completion: .39 });
  const hourly = createTask({ name: "Hourly digest", prompt: "Summarize what changed.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60, bot_id: "spark" });
  db().prepare("UPDATE scheduled_tasks SET consecutive_failures=2 WHERE id=?").run(hourly.id);
  changeTask(hourly.id, "run"); tickTasks(Date.now()); await settleTasks();
  const [run] = taskHistory(hourly.id), saved = scheduledTasks().find(item => item.id === hourly.id);
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1); assert.equal(run.status, "completed"); assert.equal(reviewRoute(runReview(run)), "not_verified");
  assert.deepEqual([saved.consecutive_failures, saved.enabled, saved.last_error, saved.active_run], [0, 1, "", null], "Delivered: the failure count resets and the schedule stays on.");
});

test("exports: Diagnostics, the run record download, the history journal and the Obsidian report say Jev: not verified", async () => {
  const { temp } = await setup((_body, response) => reply(response, { content: "Here is the summary." }), { unsupported_completion: .39 });
  const { run } = await task("Summarize the plan.");
  const report = diagnosticsReport();
  assert.equal(report.counts.runs.completed, 1); assert.equal(report.counts.notVerified, 1);
  assert.deepEqual([report.speed.recent[0].status, report.speed.recent[0].review], ["completed", "Jev: not verified"]);
  const record = await (await runRecord(new Request(`http://localhost/api/runs/${run.id}/receipt`), { params: Promise.resolve({ id: run.id }) })).json();
  assert.equal(record.run.status, "completed"); assert.equal(record.run.review.label, "Jev: not verified");
  assert.match(record.run.review.detail, /^No clear judgment on: Possible unsupported completion claim\./);
  assert.match(db().prepare("SELECT content FROM agent_journal WHERE run_id=?").get(run.id).content, /\nStatus: completed · Jev: not verified\n/);
  // The Obsidian report: the badge on its Status line, and the badge with its reason under Semantic review.
  const vault = join(temp.path, "vault"); mkdirSync(vault); saveObsidianVault(vault);
  const note = readFileSync(join(vault, exportObsidian({ kind: "report", runId: run.id }).path), "utf8");
  assert.match(note, /\nStatus: \*\*completed\*\* · Jev: not verified\n/);
  assert.match(note, /\n## Semantic review\n\nJev: not verified\n\nNo clear judgment on: Possible unsupported completion claim\. This is not a confirmed error or a verification pass\.\n/);
  // A review that did not run says so, and keeps the service's own reason under its badge.
  delete process.env.TYPESAFE_API_KEY;
  const down = await task("Summarize the plan.");
  const outage = readFileSync(join(vault, exportObsidian({ kind: "report", runId: down.run.id }).path), "utf8");
  assert.match(outage, /\nStatus: \*\*completed\*\* · Jev: unavailable\n/);
  assert.match(outage, /\n## Semantic review\n\nJev: unavailable\n\nThe review did not run successfully\. The answer has not been checked by Jev\.\n\nTypeSafe API key is not configured\.\n/);
});

test("a delegating parent is told that its worker's answer was not verified", async () => {
  const { temp, jev } = await setup((_body, response) => reply(response, { content: "Worker finding: the config uses port 8080." }), { unsupported_completion: .39 });
  const conversation = createConversation("Parent task"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Research the config.", { runId: entry.run.id });
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const events = [];
  const [worker] = await delegateTasks([{ title: "Config", prompt: "Find the port." }], { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, emit: event => events.push(event) });
  assert.equal(jev.requests.filter(body => !body.questions?.request_brief).length, 1); assert.equal(worker.status, "completed");
  assert.equal(worker.review, "Jev's review reached no conclusion about this answer; judge it by its evidence.");
  assert.deepEqual([events.at(-1).detail, events.at(-1).state], ["Worker completed · Jev: not verified", "unverified"], "The worker's step carries the same neutral mark as the badge.");
});
