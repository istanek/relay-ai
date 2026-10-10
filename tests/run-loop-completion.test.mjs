import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, finishRun, getAgentState, listMessages, saveContract } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { bots, getBot } from "../lib/bots.ts";
import { RunProgress } from "../lib/runProgress.ts";
import { evaluateFinalAnswer, runResumeVerification } from "../lib/runLoopCompletion.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Completion", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const events = [], calls = { retract: 0, identity: 0, corrected: [] };
  const ctx = { conversationId: conversation.id, runId: entry.run.id, root: temp.path, emit: event => events.push(event), settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() };
  const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const guard = { pendingReply: false, repair: false, repairs: 0 };
  const counters = { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set(["Test: test-model"]) };
  const deps = { ctx, speaker, guard, counters, verdict, ledger, identity: () => calls.identity++ };
  const round = (content, extra = {}) => ({ round: 0, storedId: "stored-1", content, retractCandidate: () => calls.retract++, markCorrected: reason => calls.corrected.push(reason), ...extra });
  return { temp, conversation, entry, events, calls, ctx, speaker, guard, verdict, ledger, deps, round, rows: () => listMessages(conversation.id) };
}

test("a plain answer without a contract or artifacts ends the run; an empty answer is an error", async () => {
  const { deps, round, rows, calls, events } = setup();
  assert.equal(await evaluateFinalAnswer(deps, round("Here is the answer.")), "break");
  assert.equal(rows().length, 0); assert.equal(calls.retract, 0); assert.deepEqual(events, []);
  await assert.rejects(evaluateFinalAnswer(deps, round("   ")), /The model returned no answer\./);
});

test("a stale transfer acknowledgement after an approved handoff is retracted and corrected once, then needs review", async () => {
  const { deps, round, calls, events, guard, speaker, verdict } = setup();
  speaker.bot = { ...speaker.bot, id: "mia", name: "Mia" };
  const identity = id => ({ id, name: id === "mia" ? "Mia" : "Spark", avatar: "M", color: "#000" });
  Object.assign(guard, { pendingReply: true, approved: { from: identity("spark"), to: identity("mia"), reason: "Design work" } });
  assert.equal(await evaluateFinalAnswer(deps, round("Please approve the transfer to Mia.")), "continue");
  assert.equal(calls.retract, 1); assert.equal(calls.identity, 1); assert.equal(guard.repairs, 1); assert.equal(guard.repair, true);
  assert.deepEqual(events.map(event => [event.type, event.id, event.state, event.label]), [["stage", "handoff_continue_stored-1", "done", "Continuing with Mia"]]);
  assert.equal(await evaluateFinalAnswer(deps, round("I have requested the transfer to Mia.", { storedId: "stored-2" })), "break");
  assert.equal(calls.retract, 2); assert.equal(verdict.status, "needs_review"); assert.match(verdict.finalReason, /The transfer to Mia was approved, but the recipient did not continue the task/);
  assert.equal(events.at(-1).type, "error"); assert.equal(events.at(-1).message, verdict.finalReason);
  assert.equal(await evaluateFinalAnswer(deps, round("The site is built and the tests pass.")), "break", "Real work is not mistaken for an acknowledgement.");
});

test("an answer with unverified contract checks runs verify_task, retracts a failing answer and accepts the answer once the checks pass", async () => {
  const { deps, round, calls, ledger, conversation, temp, rows, events } = setup();
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: ["out.txt exists"], decisions: [], risks: [], proposedBy: "agent", runId: deps.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  assert.equal(await evaluateFinalAnswer(deps, round("Done, the file exists.")), "continue");
  assert.equal(calls.retract, 1); assert.equal(ledger.toolCount, 1);
  const first = rows();
  assert.deepEqual(first.map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "error"]]);
  assert.match(first[0].tool_calls, /verify_task/); assert.equal(first[1].tool_call_id, "verify_stored-1");
  assert.equal(JSON.parse(first[1].content).passed, false); assert.match(JSON.parse(first[1].content).error, /Acceptance checks failed/);
  assert.equal(events.filter(event => event.type === "stage" && String(event.id).startsWith("verify_")).length, 0, "The in-loop verification emits no stage of its own; only verifyTask's per-check stages appear.");
  assert.deepEqual(events.filter(event => event.type === "stage").map(event => [event.label, event.state]), [["The output file exists", "active"], ["The output file exists", "error"]]);
  writeFileSync(join(temp.path, "out.txt"), "written");
  assert.equal(await evaluateFinalAnswer(deps, round("Done, the file exists.", { storedId: "stored-2" })), "break");
  assert.equal(calls.retract, 1); assert.equal(ledger.toolCount, 2);
  const second = rows().slice(2);
  assert.deepEqual(second.map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "done"]]);
  assert.equal(getAgentState(conversation.id).verification.passed, true);
  assert.equal(await evaluateFinalAnswer(deps, round("Still done.", { storedId: "stored-3" })), "break");
  assert.equal(ledger.toolCount, 2, "A current verification is not rerun.");
});

test("runResumeVerification records the saved checks as an archived verify_task pair with its own stage events before the model speaks", async () => {
  const { deps, ledger, conversation, rows, events, verdict } = setup();
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: deps.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  await runResumeVerification({ ctx: deps.ctx, speaker: deps.speaker, ledger, verdict });
  assert.equal(ledger.toolCount, 1);
  assert.deepEqual(rows().map(row => [row.role, row.name, row.state, row.tool_call_id]), [["assistant", "", "done", ""], ["tool", "verify_task", "error", `resume_verify_${deps.ctx.runId}`]]);
  // The resume variant wraps verifyTask's own per-check stages in its own pair.
  assert.deepEqual(events.map(event => [event.type, event.state, event.label]), [["stage", "active", "Checking the unfinished task"], ["stage", "active", "The output file exists"], ["stage", "error", "The output file exists"], ["stage", "error", "Checking the unfinished task"]]);
  assert.match(events[3].detail, /^0\/\d+ checks passed/, "verifyTask owns the count; the wrapper only relays its detail.");
  assert.equal(verdict.stagnating, false);
});

test("a stale acknowledgement on the last round or after the time reserve is retracted and goes straight to needs_review, without a repair", async () => {
  const stale = id => ({ id, name: id === "mia" ? "Mia" : "Spark", avatar: "M", color: "#000" });
  for (const [label, extra, timeReached] of [["last round", { round: 7 }, false], ["time reserve", {}, true]]) {
    const { deps, round, calls, events, guard, speaker, verdict, ctx } = setup();
    speaker.bot = { ...speaker.bot, id: "mia", name: "Mia" }; ctx.summaryTimeReached = () => timeReached;
    Object.assign(guard, { pendingReply: true, approved: { from: stale("spark"), to: stale("mia"), reason: "Design work" } });
    assert.equal(await evaluateFinalAnswer(deps, round("Please approve the transfer to Mia.", extra)), "break", label);
    assert.deepEqual([calls.retract, calls.identity, guard.repairs, guard.repair, verdict.status], [1, 0, 0, false, "needs_review"], label);
    assert.deepEqual(events.map(event => event.type), ["error"], label); assert.equal(events[0].message, verdict.finalReason);
  }
});

test("a failed verification while the run is stagnating closes the attempt as needs_review, and Stop during verify_task leaves a stopped row and rethrows", async () => {
  const contract = ({ conversation, ctx }) => saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  const stagnant = setup(); contract(stagnant);
  stagnant.verdict.stagnating = true;
  assert.equal(await evaluateFinalAnswer(stagnant.deps, stagnant.round("Done.")), "continue");
  assert.equal(stagnant.calls.retract, 1); assert.equal(stagnant.verdict.closingStatus, "needs_review"); assert.equal(stagnant.verdict.finalReason, stagnant.ctx.progress.reason());
  assert.equal(stagnant.rows().at(-1).state, "error");
  const halted = setup(); contract(halted);
  const stopped = new AbortController(); stopped.abort(new DOMException("Stopped by the user.", "AbortError")); halted.ctx.signal = stopped.signal;
  await assert.rejects(evaluateFinalAnswer(halted.deps, halted.round("Done.")), { name: "AbortError" });
  assert.deepEqual(halted.rows().map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "stopped"]]);
  assert.equal(halted.calls.retract, 0, "An aborted verification rethrows before the answer is retracted."); assert.equal(halted.ledger.toolCount, 1);
});

test("a reviewer outage leaves a completed run completed, while a concern adds one correction round and then needs review", async () => {
  const outage = setup();
  const down = await fakeProvider((_body, response) => { response.writeHead(503); response.end("busy"); }); cleanups.push(() => down.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: down.url });
  assert.equal(await evaluateFinalAnswer(outage.deps, outage.round("The report is written.")), "break");
  assert.equal(outage.verdict.status, "completed"); assert.equal(outage.verdict.finalReason, "");
  assert.deepEqual(outage.rows().map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "review_answer", "warning"]]);
  assert.deepEqual(outage.events.map(event => [event.type, event.state]), [["stage", "active"], ["stage", "warning"]]);
  assert.match(JSON.parse(outage.rows()[1].content).detail, /HTTP 503/);
  const flagged = setup(); // setup() resets the provider environment, so the reviewer settings are applied again below.
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { unsupported_completion: .95 }, "jev-test")))); cleanups.push(() => jev.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  assert.equal(await evaluateFinalAnswer(flagged.deps, flagged.round("Everything passed.")), "continue", "The first concern buys one more round.");
  // The answer is NOT taken back any more: it stays where the reader is looking and the correction is appended under
  // it. Measured over the owner's log, retracting it bought nothing - 8 retractions, not one clean repair.
  assert.equal(flagged.calls.retract, 0, "a concern never withdraws the answer");
  assert.equal(flagged.calls.corrected.length, 1, "it marks the answer instead, so the reader sees why a correction follows");
  assert.match(flagged.calls.corrected[0], /^Jev flagged this answer; the correction follows\./);
  assert.equal(flagged.verdict.status, "completed");
  assert.equal(await evaluateFinalAnswer(flagged.deps, flagged.round("Everything passed, really.", { storedId: "stored-2" })), "break");
  assert.equal(flagged.verdict.status, "needs_review"); assert.match(flagged.verdict.finalReason, /completion claim without supporting evidence/);
  assert.match(flagged.verdict.repairNote ?? "", /flagged your previous answer: Jev flagged a completion claim without supporting evidence\./, "The repair round is told the reviewer's reason in plain words.");
  assert.match(flagged.verdict.repairNote ?? "", /stays on the user's screen - do not write it again\. Add a correction below it/, "and that it is adding to an answer, not replacing one.");
  const projected = JSON.parse(flagged.rows().at(-1).content);
  assert.deepEqual(Object.keys(projected).sort(), ["coverage", "decisions", "detail", "status"], "The model-facing row is a projection, not the full receipt.");
  assert.equal(projected.decisions.unsupported_completion, "yes");
  const lastRound = setup();
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  assert.equal(await evaluateFinalAnswer(lastRound.deps, lastRound.round("Everything passed.", { round: 7 })), "break", "No repair round fits before the closing turn.");
  assert.equal(lastRound.calls.retract, 0); assert.equal(lastRound.verdict.status, "needs_review"); assert.equal(lastRound.verdict.repairNote, undefined);
  const blocked = setup();
  const blocker = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { addresses_request: "explains_blocker" }, "jev-test")))); cleanups.push(() => blocker.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: blocker.url });
  assert.equal(await evaluateFinalAnswer(blocked.deps, blocked.round("I could not open the repository: access denied.")), "break", "An explained blocker is routed to the user, not repaired.");
  assert.equal(blocked.calls.retract, 0); assert.equal(blocked.verdict.status, "needs_review"); assert.match(blocked.verdict.finalReason, /explaining a blocker/);
});
