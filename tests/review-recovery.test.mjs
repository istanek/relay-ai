import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getJudgment, listMessages, saveContract } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { evaluateFinalAnswer } from "../lib/agent/runLoopCompletion.ts";
import { dispatchToolCall } from "../lib/agent/runLoopDispatch.ts";
import { currentReviewRecovery, reviewRecoveryIssues, assertReviewRecoveryTool } from "../lib/review/reviewRecovery.ts";
import { REVIEW_THRESHOLDS } from "../lib/review/reviewPresentation.ts";
import { CONTINUE_PROMPT } from "../lib/agent/continuePrompt.ts";

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const criterion = "The complete answer reports the release code ORION-42 from reference.txt.";
/** The saved contract with its checks replaced (current contract shape: ids, requirement link, state). */
const withChecks = (contract, checks) => ({ ...contract, checks: checks.map((check, index) => ({ id: `c${index + 1}`, requirement: "r1", state: "active", ...check })) });
async function setup(values = { criterion_1: "unmet" }, onReview = () => {}) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Review recovery", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanup.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "Read reference.txt and report its release code.", { runId: entry.run.id });
  // The requirement has a check that proves it, so completion reaches the answer review.
  saveContract(conversation.id, { objective: "Report the recorded release code", scope: [], constraints: [], acceptance: [criterion], decisions: [], risks: [], proposedBy: "agent", runId: entry.run.id,
    checks: [{ kind: "file_contains", target: "reference.txt", expected: "ORION-42", description: "Reference records the code" }] });
  writeFileSync(join(temp.path, "reference.txt"), "Release code: ORION-42.\n");
  const events = [], calls = { retracted: 0, corrected: [], correctionMetadata: [], revisions: [] }, ctx = { conversationId: conversation.id, runId: entry.run.id, root: temp.path,
    signal: entry.controller.signal, emit: event => events.push(event), settings: readConfig(), roster: bots(), maxRounds: 20,
    summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() };
  const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const guard = { pendingReply: false, repair: false, repairs: 0 }, counters = { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() };
  const deps = { ctx, speaker, guard, counters, verdict, ledger, identity: () => assert.fail("Recovery cannot switch identity") };
  const call = async (name, args, id = `call-${Date.now()}-${Math.random()}`) => {
    const toolCall = { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
    addMessage(conversation.id, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([toolCall]) });
    await dispatchToolCall(toolCall, { ctx: { ...ctx }, speaker, verdict, ledger, requestIndex: 1, looping: false,
      handoff: async () => assert.fail("Semantic recovery cannot request handoff") });
  };
  await call("read_file", { path: "reference.txt" }, "read-reference");
  const fake = await fakeProvider(async (body, response) => {
    await onReview(body);
    response.end(JSON.stringify(jevAnswers(body, values)));
  });
  cleanup.push(() => fake.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "review-fixture-secret", TYPESAFE_BASE_URL: fake.url });
  let roundIndex = 0;
  const answer = async content => {
    const stored = addMessage(conversation.id, "assistant", content, { runId: ctx.runId });
    return evaluateFinalAnswer(deps, { round: roundIndex++, storedId: stored.id, content,
      retractCandidate: () => calls.retracted++, markCorrected: (reason, metadata) => { calls.corrected.push(reason); calls.correctionMetadata.push(metadata); },
      markRevision: metadata => calls.revisions.push(metadata) });
  };
  return { temp, conversation, entry, ctx, deps, verdict, counters, calls, events, fake, values, answer, call,
    rows: () => listMessages(conversation.id), reviews: () => listMessages(conversation.id).filter(row => row.name === "review_answer") };
}

test("a concrete criterion triggers recovery, preserves the candidate, and reviews a complete replacement with lineage", async () => {
  const s = await setup(), original = JSON.stringify(getAgentState(s.conversation.id).contract);
  assert.equal(await s.answer("The release code is ORION-99."), "continue");
  const projected = JSON.parse(s.reviews()[0].content);
  assert.equal(projected.recovery.action, "repair");
  assert.equal(projected.recovery.issues[0].criterion, criterion);
  assert.equal(projected.recovery.issues[0].evidenceIds.length, 1);
  assert.equal(s.calls.retracted, 0); assert.equal(s.calls.corrected.length, 1);
  assert.deepEqual(s.calls.correctionMetadata, [{ source: "jev", action: "repair" }]);
  assert.deepEqual(s.calls.revisions, [], "The original is not already a revised answer");
  assert.equal(s.counters.semanticRepairs, 1); assert.ok(currentReviewRecovery(s.ctx));
  s.values.criterion_1 = "met";
  assert.equal(await s.answer("The release code in reference.txt is ORION-42."), "break");
  assert.equal(s.verdict.status, "completed");
  assert.deepEqual(s.calls.revisions, [{ source: "jev", action: "repair", previousMessageId: s.rows().find(row => row.content === "The release code is ORION-99.").id }]);
  assert.equal(s.fake.requests[1].state.recovery_context.previous_candidate, "The release code is ORION-99.");
  assert.match(s.fake.requests[1].state.recovery_context.scope, /COMPLETE revised deliverable/);
  assert.ok(s.rows().some(row => row.content === "The release code is ORION-99."));
  assert.equal(JSON.stringify(getAgentState(s.conversation.id).contract), original);
  assert.equal(JSON.parse(getJudgment(s.ctx.runId).response).status, "supported");
});

test("the same finding and identical read results stop even after Continue and a fresh progress tracker", async () => {
  const s = await setup();
  assert.equal(await s.answer("ORION-99"), "continue");
  addMessage(s.conversation.id, "user", CONTINUE_PROMPT, { runId: s.ctx.runId });
  s.ctx.progress = new RunProgress(); // Persisted review row, not only an in-memory retry counter.
  process.env.TYPESAFE_ENABLED = "false";
  await s.call("read_file", { path: "reference.txt" }, "same-read-new-id");
  process.env.TYPESAFE_ENABLED = "true";
  const repeated = await s.answer("It is ORION-99, as stated above.");
  assert.equal(repeated, "break", JSON.stringify(s.rows().filter(row => ["read_file", "review_answer"].includes(row.name)).map(row => ({ name: row.name, content: row.content }))));
  assert.equal(s.verdict.status, "needs_review");
  assert.match(s.verdict.finalReason, /same review finding.*without new/i);
  assert.equal(JSON.parse(s.reviews().at(-1).content).recovery.action, "needs_review");
  assert.equal(s.counters.semanticRepairs, 1);
});

test("new independent evidence permits another recovery without a new fixed attempt count", async () => {
  const s = await setup();
  assert.equal(await s.answer("ORION-99"), "continue");
  writeFileSync(join(s.temp.path, "reference.txt"), "Release code: ORION-42. Verified by a second recorded check.\n");
  process.env.TYPESAFE_ENABLED = "false";
  await s.call("read_file", { path: "reference.txt" }, "changed-read");
  process.env.TYPESAFE_ENABLED = "true";
  assert.equal(await s.answer("Still ORION-99."), "continue");
  assert.equal(s.counters.semanticRepairs, 2);
});

test("unrelated new reads and verification metadata cannot renew an unchanged criterion", async () => {
  const s = await setup();
  assert.equal(await s.answer("ORION-99"), "continue");
  writeFileSync(join(s.temp.path, "unrelated.txt"), "A wholly different task and observation.\n");
  process.env.TYPESAFE_ENABLED = "false";
  await s.call("read_file", { path: "unrelated.txt" }, "unrelated-read");
  process.env.TYPESAFE_ENABLED = "true";
  addMessage(s.conversation.id, "tool", JSON.stringify({ passed: true, checkedAt: Date.now(), results: [] }),
    { name: "verify_task", runId: s.ctx.runId, state: "done" });
  assert.equal(await s.answer("It remains ORION-99."), "break");
  assert.equal(s.verdict.status, "needs_review");
  assert.equal(s.counters.semanticRepairs, 1);
});

test("semantic recovery refuses external replay, arbitrary shell, approvals and handoff before execution", async () => {
  const s = await setup(); await s.answer("ORION-99");
  for (const name of ["generate_image", "run_command", "handoff_to_bot", "delegate_tasks", "set_task_contract", "control_shared_window", "mcp__test__send"]) {
    await s.call(name, {}, `denied-${name}`);
    const row = s.rows().at(-1);
    assert.equal(row.state, "error", name); assert.match(row.content, /Semantic recovery.*No action was started/s, name);
  }
  for (const name of ["read_file", "fetch_page", "edit_file", "verify_task"]) assert.doesNotThrow(() => assertReviewRecoveryTool({ ...s.ctx }, name));
  for (const name of ["write_file", "edit_file"]) {
    await s.call(name, { path: "unexpected.txt", content: "should not write", verify_command: "echo external side effect" }, `denied-hook-${name}`);
    assert.match(s.rows().at(-1).content, /Semantic recovery/);
    assert.equal(existsSync(join(s.temp.path, "unexpected.txt")), false);
  }
  addMessage(s.conversation.id, "user", "New request: inspect another file first.", { runId: s.ctx.runId });
  assert.equal(currentReviewRecovery(s.ctx), undefined, "Deliberate steering invalidates the old recovery policy");
  assert.doesNotThrow(() => assertReviewRecoveryTool(s.ctx, "run_command"), "Normal permissions still own the new request");
});

test("verify_task cannot smuggle saved command or discovered project execution into semantic recovery", async () => {
  const s = await setup(); await s.answer("ORION-99");
  const contract = getAgentState(s.conversation.id).contract;
  saveContract(s.conversation.id, withChecks(contract, [{ kind: "command", target: process.platform === "win32" ? "Set-Content replayed.txt unsafe" : "echo unsafe > replayed.txt", description: "Must not replay" }]));
  await s.call("verify_task", {}, "refuse-command");
  assert.match(s.rows().at(-1).content, /Semantic recovery cannot replay command acceptance checks/);
  assert.equal(existsSync(join(s.temp.path, "replayed.txt")), false);
  // The automatic completion verifier is subject to exactly the same restriction.
  await s.answer("The code is ORION-42; verification remains to be checked.");
  assert.equal(existsSync(join(s.temp.path, "replayed.txt")), false);
  assert.match(s.rows().filter(row => row.name === "verify_task").at(-1).content, /Semantic recovery cannot replay/);
  writeFileSync(join(s.temp.path, "package.json"), JSON.stringify({ scripts: { test: "echo project replay > replayed.txt" } }));
  writeFileSync(join(s.temp.path, "index.js"), "export const code = 42;\n");
  saveContract(s.conversation.id, withChecks(contract, [{ kind: "file_exists", target: "index.js", description: "Recorded local artifact" }]));
  await s.call("verify_task", {}, "refuse-project");
  assert.match(s.rows().at(-1).content, /Semantic recovery cannot replay command acceptance checks or project runners/);
  assert.equal(existsSync(join(s.temp.path, "replayed.txt")), false);
});

test("harness-owned syntax checks still verify local repairs without executing their program", async () => {
  const s = await setup(); await s.answer("ORION-99");
  writeFileSync(join(s.temp.path, "index.cjs"), "require('node:fs').writeFileSync('executed.txt', 'unexpected');\n");
  saveContract(s.conversation.id, withChecks(getAgentState(s.conversation.id).contract, [{ kind: "file_exists", target: "index.cjs", description: "Result file" }]));
  await s.call("verify_task", {}, "syntax-only");
  const result = s.rows().at(-1);
  assert.equal(result.state, "done", result.content);
  assert.ok(JSON.parse(result.content).results.some(check => check.detail.includes("syntax only")));
  assert.equal(existsSync(join(s.temp.path, "executed.txt")), false);
});

test("Stop while a review is pending cannot append a late completed judgment or request repair", async () => {
  let s;
  s = await setup({ criterion_1: "unmet" }, () => s.entry.controller.abort(new DOMException("Stopped", "AbortError")));
  await assert.rejects(s.answer("ORION-99"), /Stopped|abort/i);
  assert.equal(s.counters.semanticRepairs, 0); assert.equal(currentReviewRecovery(s.ctx), undefined);
  assert.equal(s.reviews().at(-1).state, "stopped");
  assert.equal(getJudgment(s.ctx.runId), null);
});

test("a new user message received during review supersedes the old finding before recovery", async () => {
  let s;
  s = await setup({ criterion_1: "unmet" }, () => addMessage(s.conversation.id, "user", "Actually stop reporting codes; explain the format.", { runId: s.ctx.runId }));
  assert.equal(await s.answer("ORION-99"), "continue");
  assert.equal(s.counters.semanticRepairs, 0); assert.equal(currentReviewRecovery(s.ctx), undefined);
  assert.equal(JSON.parse(s.reviews().at(-1).content).superseded_by_user_message, true);
});

test("pure uncertainty, generic unsupported claims and image gaps never authorize a rewrite", () => {
  const review = { status: "concern", model: "fixture", inputHash: "x", probabilities: {}, coverage: "complete", detail: "", ms: 0, usage: null,
    thresholds: REVIEW_THRESHOLDS, criteria: { criterion_1: criterion }, answers: { criterion_1: { kind: "choice", value: "unmet", decision: "unmet", confidence: .94, probabilities: { met: .01, unmet: .98, not_shown: .01 } } },
    evidenceIndex: [{ message_id: "r", tool: "read_file", state: "done", original_sha256: "hash" }] };
  assert.equal(reviewRecoveryIssues(review, [criterion]).length, 1);
  for (const changed of [ { status: "unavailable" }, { gaps: ["images_omitted"] }, { gaps: ["evidence_truncated"] },
    { answers: { unsupported_completion: { kind: "noul", value: .99, confidence: null, decision: "yes" } } },
    { answers: { criterion_1: { ...review.answers.criterion_1, confidence: .5, decision: "unclear" } } },
    { answers: { ...review.answers, addresses_request: { kind: "choice", decision: "explains_blocker" } } } ]) {
    assert.deepEqual(reviewRecoveryIssues({ ...review, ...changed }, [criterion]), []);
  }
});

test("source contradiction requires a paired passage, while missing source evidence asks to gather and never invents a contradiction", () => {
  const review = { status: "concern", model: "fixture", inputHash: "x", probabilities: {}, coverage: "complete", detail: "", ms: 0, usage: null,
    thresholds: REVIEW_THRESHOLDS, answers: { source_claim_1: { kind: "choice", value: "contradicted", decision: "contradicted", confidence: .94, probabilities: { supported: .01, contradicted: .98, not_shown: .01 } } },
    researchChecks: { checks: [{ id: "source_claim_1", claim: "The code is 99.", sources: [{ url: "https://example.org/reference", kind: "page", evidenceId: "source-row", text: "The code is 42.", excerpted: false }] }], omittedClaims: 0, unlinkedClaims: 0 } };
  assert.equal(reviewRecoveryIssues(review, [])[0].kind, "contradicted_source");
  const original = reviewRecoveryIssues(review, [])[0].fingerprint;
  review.researchChecks.checks[0].claim = "A paraphrase still falsely reports 99.";
  review.researchChecks.checks[0].id = "source_claim_4";
  review.answers.source_claim_4 = review.answers.source_claim_1;
  assert.equal(reviewRecoveryIssues(review, [])[0].fingerprint, original, "A positional claim ID and paraphrase are not new evidence");
  review.researchChecks.checks[0].sources.push({ url: "https://example.org/second", kind: "page", evidenceId: "second-row", text: "Also 42.", excerpted: false });
  const twoSources = reviewRecoveryIssues(review, [])[0].fingerprint;
  review.researchChecks.checks[0].sources.reverse();
  assert.equal(reviewRecoveryIssues(review, [])[0].fingerprint, twoSources, "Citation order cannot renew a finding");
  review.researchChecks.checks[0].sources = [];
  assert.deepEqual(reviewRecoveryIssues(review, []), []);
  review.status = "uncertain"; review.answers = {};
  review.researchChecks.checks[0].reason = "1 cited source(s) have no usable matching tool evidence.";
  assert.equal(reviewRecoveryIssues(review, [])[0].kind, "missing_source");
  const missing = reviewRecoveryIssues(review, [])[0].fingerprint;
  review.researchChecks.checks[0].id = "source_claim_2";
  review.researchChecks.checks[0].reason = "2 cited source(s) have no usable matching tool evidence.";
  assert.equal(reviewRecoveryIssues(review, [])[0].fingerprint, missing, "Position/count metadata alone is not newly acquired evidence");
  review.status = "unavailable";
  assert.deepEqual(reviewRecoveryIssues(review, []), []);
});
