// A contract written after the work, and a result nothing checked: both are said with the result.
// Terminal-Bench, 2026-12-23: in build-pov-ray the contract came at message 64 of 72, its checks named only files the run
// had already copied, and the run reported success without the folder the request had asked for. In chess-best-move no
// check ran at all, the picture was misread, and the run completed.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { evaluateFinalAnswer } from "../lib/agent/runLoopCompletion.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { evaluateCompletion } from "../lib/harness/completion.ts";
import { contractStatus, LATE_CONTRACT_FROM, lateContractNote, readContractStatus, statusForModel } from "../lib/harness/contract.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function run() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Late contract", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  addMessage(conversation.id, "user", "Unpack the archives and say which files are there.", { runId: entry.run.id });
  const context = { runId: entry.run.id, conversationId: conversation.id, workspace: temp.path }, events = [];
  let calls = 0;
  /** One tool call as the run loop records it: the row of the call and the row of its result. */
  const call = async (name, args) => {
    const { result } = await executeTool(name, args, context), id = `call_${++calls}`;
    addMessage(conversation.id, "tool", JSON.stringify(result), { runId: entry.run.id, name, toolCallId: id, state: "done" });
    return result;
  };
  const write = async (count, from = 0) => { for (let index = from; index < from + count; index++) await call("write_file", { path: `part-${index}.txt`, content: `part ${index}\n` }); };
  const deps = { ctx: { conversationId: conversation.id, runId: entry.run.id, root: temp.path, emit: event => events.push(event), settings: readConfig(), roster: bots(), maxRounds: 8,
      summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() },
    speaker: { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 }, guard: { pendingReply: false, repair: false, repairs: 0 },
    counters: { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 }, verdict: { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false },
    ledger: { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() }, identity() {} };
  const finish = () => evaluateFinalAnswer(deps, { round: 0, storedId: "answer", content: "The parts are there.", retractCandidate() {}, markCorrected() {} });
  const steps = prefix => events.filter(event => event.id?.startsWith(prefix));
  return { call, write, finish, steps, conversation, entry, verdict: deps.verdict };
}
const contract = { objective: "The parts", requirements: [{ requirement: "part-0.txt is there", kind: "artifact", checks: [{ kind: "file_exists", target: "part-0.txt" }] }] };

test("a contract first set after several actions says after how many, and the completed result shows it", async () => {
  const s = run(), looks = LATE_CONTRACT_FROM + 2;
  await s.write(looks);
  const saved = await s.call("set_task_contract", contract);
  assert.equal(saved.saved, true, "it is recorded and never refused");
  assert.ok(!JSON.stringify(saved).includes("afterActions"), "what the model reads is unchanged");
  assert.equal(getAgentState(s.conversation.id).contract.afterActions, looks);
  // Adding a check later keeps the number: it says when the requirements were written, not when the contract last changed.
  await s.write(1, looks);
  await s.call("revise_checks", { checks: [{ requirement: "r1", kind: "file_contains", target: "part-0.txt", expected: "part 0" }] });
  assert.equal(getAgentState(s.conversation.id).contract.afterActions, looks);
  assert.equal(await s.finish(), "break"); assert.equal(s.verdict.status, "completed", s.verdict.finalReason);
  const [note] = s.steps("completion_notes_");
  assert.deepEqual([note.label, note.state], ["About the checks", "warning"]);
  assert.equal(note.detail, `The requirements were written down only after ${looks} actions, so they may describe what was done instead of what was asked. Compare them with the request.`);
  assert.equal(s.steps("completion_unverified_").length, 0, "checks ran");
  const receipt = buildReceipt(s.entry.run.id, "completed");
  assert.equal(readContractStatus(receipt.verification.acceptanceCoverage).afterActions, looks, "Run details and an export can say it too");
});

test("a contract set first, or after a short look around, is not remarked on", async () => {
  for (const before of [0, LATE_CONTRACT_FROM - 1]) {
    const s = run();
    await s.write(before);
    await s.call("set_task_contract", contract);
    assert.equal(getAgentState(s.conversation.id).contract.afterActions, before || undefined, "recorded from the first action on");
    if (!before) await s.write(1);
    assert.equal(await s.finish(), "break"); assert.equal(s.verdict.status, "completed", s.verdict.finalReason);
    assert.equal(s.steps("completion_notes_").length, 0, `${before} actions before it`);
  }
});

test("a result with files and no check at all says that nothing was verified, and still completes", async () => {
  const s = run();
  await s.write(2);
  assert.equal(await s.finish(), "break");
  assert.equal(s.verdict.status, "completed", "a text file is no reason to hold an answer back");
  const [note] = s.steps("completion_unverified_");
  assert.deepEqual([note.label, note.state], ["Result not verified", "unverified"]);
  assert.equal(note.detail, "No check ran on the files of this task (part-0.txt, part-1.txt), so nothing shows that they are right.");
});

test("an answer without files has nothing to verify and says nothing", async () => {
  const s = run();
  assert.equal(await s.finish(), "break");
  assert.deepEqual([s.verdict.status, s.steps("completion_").length], ["completed", 0]);
});

test("the decision itself: the owner's result only, and only a few files by name", () => {
  const snapshot = more => ({ role: "owner", artifactDuty: true, verificationRequired: false, verification: null, inputsUnchangedSinceVerification: false,
    codingReview: null, pendingReviews: [], unresolvedOperation: false, cleanupSettled: true, recordedOnly: false, outputs: ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"], ...more });
  assert.deepEqual(evaluateCompletion(snapshot()), { outcome: "completed", notes: [],
    unverified: "No check ran on the files of this task (a.txt, b.txt, c.txt and 2 more), so nothing shows that they are right." });
  // A specialist's files are verified by its coordinator, and a consultation delivers findings.
  for (const role of ["specialist", "consultation"]) assert.deepEqual(evaluateCompletion(snapshot({ role })), { outcome: "completed", notes: [] }, role);
  assert.deepEqual(evaluateCompletion(snapshot({ outputs: [] })), { outcome: "completed", notes: [] });
  assert.deepEqual(evaluateCompletion(snapshot({ verification: { fresh: true, passed: true, failures: [] } })), { outcome: "completed", notes: [] });
});

test("the number is read back from a stored status, kept from the model, and phrased from the limit on", () => {
  const saved = { version: 2, objective: "The parts", requirements: [], checks: [], reviews: [], proposedBy: "agent", runId: "r", afterActions: 40 };
  const status = contractStatus(saved, null);
  assert.equal(status.afterActions, 40);
  assert.equal(readContractStatus(JSON.parse(JSON.stringify(status))).afterActions, 40);
  assert.ok(!("afterActions" in statusForModel(status)));
  assert.ok(!("afterActions" in contractStatus({ ...saved, afterActions: undefined }, null)), "an older contract, or one set first");
  assert.ok(!("afterActions" in readContractStatus({ complete: true, requirements: [], revisions: [], afterActions: "many" })));
  assert.equal(lateContractNote(LATE_CONTRACT_FROM - 1), ""); assert.equal(lateContractNote(undefined), "");
  assert.match(lateContractNote(LATE_CONTRACT_FROM), /^The requirements were written down only after 5 actions, /);
});
