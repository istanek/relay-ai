import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BATCH_REPEATED_FAILURE_LIMIT,
  DEAD_END_STOP_STREAK,
  DEAD_END_WARNING_STREAK,
  detectCodingDeadEnd,
  failedChecks,
  failureStreak,
} from "../lib/harness/codingDeadEnd.ts";
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, saveVerification, setSetting } from "../lib/storage/db.ts";
import { coordinatorVerification } from "../lib/review/codingVerification.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { codingDeadEndState, dispatchCodingWorker } from "../lib/team/codingOrchestration.ts";
import { recordTaskContract } from "../lib/team/taskCoordinator.ts";
import { defineContract } from "../lib/harness/contract.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const batch = (ordinal, keys, contractHash = "hash-1", passed = false) => ({
  ordinal,
  contractHash,
  passed,
  failedChecks: keys.map(key => ({ key, label: `${key} check` })),
});

test("detectCodingDeadEnd warns at 2 identical failed batches, stops at 3, and clears on progress or contract revision", () => {
  assert.equal(DEAD_END_WARNING_STREAK, 2);
  assert.equal(DEAD_END_STOP_STREAK, 3);
  assert.equal(detectCodingDeadEnd([batch(1, ["c1"])], "hash-1"), null);

  const warned = detectCodingDeadEnd([batch(1, ["c2", "c1"]), batch(2, ["c1", "c2"])], "hash-1");
  assert.equal(warned?.level, "warning");
  assert.equal(warned?.streak, 2);
  assert.deepEqual(warned?.checks, ["c1 check", "c2 check"]);

  const stopped = detectCodingDeadEnd([batch(1, ["c1"]), batch(2, ["c1"]), batch(3, ["c1"])], "hash-1");
  assert.equal(stopped?.level, "stopped");
  assert.equal(stopped?.streak, 3);

  // Revising the contract clears the dead end.
  assert.equal(detectCodingDeadEnd([batch(1, ["c1"]), batch(2, ["c1"]), batch(3, ["c1"])], "hash-2"), null);

  // Changing the failed-check set resets the streak.
  assert.equal(detectCodingDeadEnd([batch(1, ["c1", "c2"]), batch(2, ["c1"]), batch(3, ["c2"])], "hash-1"), null);

  // Passing or unverified latest batch returns null.
  assert.equal(detectCodingDeadEnd([batch(1, ["c1"]), batch(2, ["c1"]), batch(3, [], "hash-1", true)], "hash-1"), null);
  assert.equal(detectCodingDeadEnd([batch(1, ["c1"]), batch(2, ["c1"]), batch(3, [], "hash-1", false)], "hash-1"), null);
});

test("failureStreak counts the latest outcomes that are the same failure", () => {
  const outcome = (keys, contractHash = "hash-1", passed = false) => ({ contractHash, passed, failedChecks: keys.map(key => ({ key, label: key })) });
  assert.equal(BATCH_REPEATED_FAILURE_LIMIT, 2);
  assert.equal(failureStreak([]), 0);
  assert.equal(failureStreak([outcome(["c1"])]), 1);
  assert.equal(failureStreak([outcome(["c2", "c1"]), outcome(["c1", "c2"])]), 2);
  assert.equal(failureStreak([outcome(["c1", "c2"]), outcome(["c2"])]), 1, "A different set of failed checks starts again");
  assert.equal(failureStreak([outcome(["c1"]), outcome([], "hash-1", true), outcome(["c1"])]), 1, "A pass in between breaks the streak");
  assert.equal(failureStreak([outcome(["c1"]), outcome(["c1"], "hash-2")]), 1, "The same check under another contract is another failure");
  assert.equal(failureStreak([outcome(["c1"]), outcome(["c1"]), outcome([])]), 0, "The latest outcome failed no check");
  // A contract check is known by its id, any other by what it checks.
  assert.deepEqual(failedChecks([
    { passed: true, checkId: "c1", check: { kind: "file_exists", target: "a.txt", description: "A exists" } },
    { passed: false, checkId: "c2", check: { kind: "file_contains", target: "a.txt", description: "A says hello" } },
    { passed: false, check: { kind: "file_exists", target: ".", description: "Stable artifact evidence" } },
  ]), [{ key: "c2", label: "c2 A says hello" }, { key: "file_exists:.:Stable artifact evidence", label: "Stable artifact evidence" }]);
  assert.deepEqual(failedChecks(undefined), []);
});

async function setupBudgetCoding(workerHandler) {
  const tmp = tempWorkspace();
  cleanup.push(() => { closeDb(); tmp.cleanup(); });
  const provider = await fakeProvider(workerHandler);
  cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "65536", SPARK_TASK_MAX_ROUNDS: "80", LLM_MAX_ROUNDS: "16" });
  Object.assign(process.env, {
    SPARK_AGENT_HOME: join(tmp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
    AGENT_WORKSPACE: tmp.path,
    SPARK_MCP_SERVERS: "",
  });
  writeFileSync(join(tmp.path, "out.txt"), "initial\n");
  const main = { ...getBot(), endpoint: "test", model: "main-model" };
  const worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  const conv = createConversation("Budget coding dead-end");
  const entry = beginRun(conv.id, tmp.path, "test", "main-model");
  cleanup.push(() => {
    if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped");
    releaseWorkspaceWriter(entry.run.id);
    entry.dispose();
  });
  addMessage(conv.id, "user", "Update out.txt to contain TARGET.", { runId: entry.run.id });
  // Automatic routing uses repairPolicy: "budget" (no fixed repair cap).
  pinCodingConfig(entry.run.id, prepareCodingConfig(undefined, undefined, true));
  const contract = defineContract({
    objective: "Update out.txt to contain TARGET",
    requirements: [{
      requirement: "out.txt contains TARGET",
      kind: "artifact",
      checks: [{ kind: "file_contains", target: "out.txt", expected: "TARGET", description: "Output contains TARGET" }],
    }],
  }, null, { runId: entry.run.id, policy: { allowCommands: false }, frozen: false }).contract;
  recordTaskContract(entry.run.id, contract);
  const context = {
    conversationId: conv.id, runId: entry.run.id, workspace: tmp.path, bot: main,
    signal: entry.controller.signal, endpoint: "test", model: "main-model",
  };
  return { root: tmp.path, provider, conv, entry, context };
}

test("coding orchestration warns on batch 2, stops batch 4 on a dead end, and unblocks after revise_checks or user guidance", async () => {
  let attempt = 0;
  const s = await setupBudgetCoding((_body, response) => {
    attempt++;
    // Each worker edits out.txt to a wrong value, then answers in prose so verification records failure on c1.
    if (attempt % 2 === 1) {
      return reply(response, { calls: [{ name: "write_file", args: { path: "out.txt", content: `still wrong ${attempt}\n` } }] });
    }
    return reply(response, { content: "Attempted update; check still fails." });
  });
  const task = { title: "Update out.txt", prompt: "Make out.txt contain TARGET." };

  const first = await dispatchCodingWorker(task, s.context);
  assert.equal(first.result.deadEnd, undefined);
  assert.equal(codingDeadEndState(s.entry.run.id), null);

  const second = await dispatchCodingWorker(task, s.context);
  assert.equal(second.result.deadEnd?.level, "warning");
  assert.equal(second.result.deadEnd?.streak, 2);
  assert.deepEqual(second.result.deadEnd, { level: "warning", streak: 2 }, "The checks are named in requiredNext, once");
  assert.match(second.result.requiredNext, /Warning: the same checks failed in 2 consecutive batches \(c1 Output contains TARGET\)\. One more batch that ends with the same failures stops further dispatches/);
  // The worker changed out.txt in every batch: the text says which checks failed, not that nothing moved.
  assert.doesNotMatch(second.result.requiredNext, /without progress/);
  assert.match(second.result.requiredNext, /or a different approach to it\. Only if a check itself is wrong \(selector, expectation\), replace it with revise_checks and a reason\.$/);

  const third = await dispatchCodingWorker(task, s.context);
  assert.equal(third.result.deadEnd?.level, "stopped");
  assert.equal(third.result.deadEnd?.streak, 3);
  assert.match(third.result.requiredNext, /Dead end reached: the same checks failed in 3 consecutive batches \(c1 Output contains TARGET\)\. Unless your own verify_task shows a different result, no further worker starts/);
  // Reporting comes before replacing a check, which is named only for a check that is wrong.
  assert.match(third.result.requiredNext, /report the remaining failures and the blocker to the user\. Only if a check itself is wrong .*revise_checks and a reason; a corrected check allows another batch\.$/);
  assert.doesNotMatch(third.result.requiredNext, /without progress/);

  const requestsBeforeBlock = s.provider.requests.length;
  await assert.rejects(
    dispatchCodingWorker(task, s.context),
    /Dead end detected: the same checks failed in 3 consecutive coding batches \(c1 Output contains TARGET\)\. No worker was started\. Now report the remaining failures and the blocker to the user\. Only if a check itself is wrong .*revise_checks and a reason; a corrected check allows another batch\.$/,
  );
  assert.equal(s.provider.requests.length, requestsBeforeBlock, "Dead-end refusal starts no worker or model request");

  // Revising the contract clears the dead end so a new batch can run.
  const revised = await executeTool("revise_checks", {
    checks: [{
      check: "c1",
      reason: "The expected marker was renamed to TARGET_V2.",
      kind: "file_contains",
      target: "out.txt",
      expected: "TARGET_V2",
      description: "Output contains TARGET_V2",
    }],
  }, s.context);
  assert.equal(revised.result.saved, true);
  assert.equal(codingDeadEndState(s.entry.run.id), null);

  const fourth = await dispatchCodingWorker(task, s.context);
  assert.equal(fourth.result.deadEnd, undefined);

  // Two more identical failures under the revised contract hit warning (2) and stop (3).
  await dispatchCodingWorker(task, s.context);
  await dispatchCodingWorker(task, s.context);
  assert.equal(codingDeadEndState(s.entry.run.id)?.level, "stopped");

  // New user guidance resets the dead-end window.
  addMessage(s.conv.id, "user", "Use TARGET_V2 literally on the first line.", { runId: s.entry.run.id });
  assert.equal(codingDeadEndState(s.entry.run.id), null);
});

// In a real run the coordinator reads the worker's files and runs verify_task after every batch. Its result is
// saved as the batch's outcome (lib/review/codingVerification.ts); the test above never verifies as the coordinator
// and counts the workers' own results instead. Tool rows are recorded here as the run loop records them.
test("a coordinator that reviews every batch is warned and stopped by its own verify_task results", async () => {
  let attempt = 0, call = 0;
  const s = await setupBudgetCoding((_body, response) => {
    attempt++;
    if (attempt % 2 === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "out.txt", content: `still wrong ${attempt}
` } }] });
    return reply(response, { content: "Attempted update; check still fails." });
  });
  const asCoordinator = async (name, args) => {
    const { result } = await executeTool(name, args, s.context);
    addMessage(s.conv.id, "tool", JSON.stringify(result), { name, toolCallId: `call_${++call}`, runId: s.entry.run.id, state: result.error ? "error" : "done" });
    return result;
  };
  // The review gate wants the current source read before verify_task. The worker's own result is then removed, so
  // that only the coordinator's can be counted.
  const reviewed = async () => {
    await asCoordinator("read_file", { path: "out.txt" });
    const verified = await asCoordinator("verify_task", {});
    assert.equal(verified.passed, false); assert.deepEqual(verified.results.filter(item => !item.passed).map(item => item.checkId), ["c1"]);
    saveVerification(codingChildren(s.entry.run.id).at(-1).conversation_id, null);
    return codingDeadEndState(s.entry.run.id);
  };
  const task = { title: "Update out.txt", prompt: "Make out.txt contain TARGET." };

  await dispatchCodingWorker(task, s.context);
  assert.equal(await reviewed(), null);

  const second = await dispatchCodingWorker(task, s.context);
  assert.equal(second.result.deadEnd?.level, "warning", "Batch 1 by the coordinator's result, batch 2 by the worker's own");
  const warned = await reviewed();
  assert.equal(warned?.level, "warning"); assert.equal(warned?.streak, 2);
  assert.deepEqual(warned?.checks, ["c1 Output contains TARGET"]);

  await dispatchCodingWorker(task, s.context);
  const stopped = await reviewed();
  assert.equal(stopped?.level, "stopped"); assert.equal(stopped?.streak, 3);
  await assert.rejects(dispatchCodingWorker(task, s.context), /Dead end detected: the same checks failed in 3 consecutive coding batches/);
});

// A batch's outcome carries the contract its verification ran under. That contract used to be inferred from the
// order of the coordinator's tool rows, and a check revised both before and after the coordinator's verify_task
// put batch 1 under the contract of batch 2: the same failure was then counted across a revised contract.
test("checks revised before and after the coordinator's verification start the count again", async () => {
  let attempt = 0, call = 0;
  const s = await setupBudgetCoding((_body, response) => {
    attempt++;
    if (attempt % 2 === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "out.txt", content: `still wrong ${attempt}\n` } }] });
    return reply(response, { content: "Attempted update; check still fails." });
  });
  const asCoordinator = async (name, args) => {
    const { result } = await executeTool(name, args, s.context);
    addMessage(s.conv.id, "tool", JSON.stringify(result), { name, toolCallId: `call_${++call}`, runId: s.entry.run.id, state: result.error ? "error" : "done" });
    return result;
  };
  const failing = async () => {
    await asCoordinator("read_file", { path: "out.txt" });
    return (await asCoordinator("verify_task", {})).results.filter(item => !item.passed).map(item => item.checkId);
  };
  const task = { title: "Update out.txt", prompt: "Make out.txt contain TARGET." };
  // A second check of the same requirement: the one that is revised, while c1 keeps failing.
  assert.equal((await asCoordinator("revise_checks", { checks: [{ requirement: "r1", kind: "file_exists", target: "out.txt", description: "Output exists" }] })).saved, true);

  await dispatchCodingWorker(task, s.context);
  await asCoordinator("read_file", { path: "out.txt" });
  assert.equal((await asCoordinator("revise_checks", { checks: [{ check: "c2", reason: "Existence says too little about the output.",
    kind: "file_contains", target: "out.txt", expected: "still", description: "Output has text" }] })).saved, true);
  assert.deepEqual(await failing(), ["c1"]);
  assert.equal((await asCoordinator("revise_checks", { checks: [{ check: "c3", reason: "The wording of the output is not part of the task.",
    kind: "file_exists", target: "out.txt", description: "Output is present" }] })).saved, true);

  const second = await dispatchCodingWorker(task, s.context);
  assert.equal(second.result.deadEnd, undefined, "Batch 1 was verified under the contract before the second revision");
  assert.deepEqual(await failing(), ["c1"]);
  assert.equal(codingDeadEndState(s.entry.run.id), null);

  const third = await dispatchCodingWorker(task, s.context);
  assert.equal(third.result.deadEnd?.level, "warning", "Two batches under the same contract");
  assert.equal(third.result.deadEnd?.streak, 2);
});

test("the coordinator's verification is saved for the latest batch that did work, with the contract it ran under", async () => {
  let attempt = 0, call = 0;
  const s = await setupBudgetCoding((_body, response) => {
    attempt++;
    if (attempt % 2 === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "out.txt", content: `still wrong ${attempt}\n` } }] });
    return reply(response, { content: "Attempted update; check still fails." });
  });
  const verifyAsCoordinator = async () => {
    const read = (await executeTool("read_file", { path: "out.txt" }, s.context)).result;
    addMessage(s.conv.id, "tool", JSON.stringify(read), { name: "read_file", toolCallId: `call_${++call}`, runId: s.entry.run.id, state: "done" });
    assert.equal((await executeTool("verify_task", {}, s.context)).result.passed, false);
    return getAgentState(s.conv.id).verification;
  };
  const saved = () => db().prepare("SELECT COUNT(*) AS rows FROM coding_batch_verifications").get().rows;
  const task = { title: "Update out.txt", prompt: "Make out.txt contain TARGET." };

  // Before any batch has ended, a verification is nobody's outcome: the first batch does not inherit it.
  assert.equal((await executeTool("verify_task", {}, s.context)).result.passed, false);

  await dispatchCodingWorker(task, s.context);
  const first = codingChildren(s.entry.run.id).at(-1);
  assert.equal(coordinatorVerification(first.id), null, "Neither the earlier check nor the worker's own result is the coordinator's verification of this batch");
  const verification = await verifyAsCoordinator();
  assert.deepEqual(coordinatorVerification(first.id),
    { contractHash: verification.contractHash, passed: false, failedChecks: [{ key: "c1", label: "c1 Output contains TARGET" }] });

  // A batch whose model never answered did no work: what the coordinator verifies after it is still the first batch's work.
  await dispatchCodingWorker(task, s.context);
  const second = codingChildren(s.entry.run.id).at(-1);
  db().prepare("UPDATE runs SET status='failed', error=? WHERE id=?").run("The model connection returned 503.", second.id);
  await verifyAsCoordinator();
  assert.equal(coordinatorVerification(second.id), null);
  assert.equal(saved(), 1, "The later verification replaced the first batch's outcome");
  assert.equal(codingDeadEndState(s.entry.run.id), null, "One batch that did work is no streak");
});
