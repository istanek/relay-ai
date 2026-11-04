import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, setSetting } from "../lib/db.ts";
import { getBot } from "../lib/bots.ts";
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/codingOrchestrationState.ts";
import { runChat } from "../lib/llm.ts";
import { beginRun } from "../lib/runs.ts";
import { recordTaskContract, taskContext } from "../lib/taskCoordinator.ts";
import { executeTool } from "../lib/tools.ts";
import { releaseWorkspaceWriter } from "../lib/toolOperations.ts";
import { verificationForModel } from "../lib/verification.ts";
import { asCodingWorker, asWorker } from "../lib/workerPolicy.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const cleanup = [], initial = { ...process.env };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

function fixture({ missingCoverage = false } = {}) {
  const tmp = tempWorkspace(); cleanup.push(() => { closeDb(); tmp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
    SPARK_MCP_SERVERS: "", LLM_CONTEXT_TOKENS: "65536", LLM_MAX_TOKENS: "4096", LLM_MAX_ROUNDS: "16", SPARK_TASK_MAX_ROUNDS: "80" });
  writeFileSync(join(tmp.path, "label.txt"), "Old label");
  writeFileSync(join(tmp.path, "future.txt"), "Untouched future batch");
  const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  const begin = (conversation, options = {}) => {
    const entry = beginRun(conversation.id, tmp.path, "test", "main-model", undefined, options);
    cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
    return entry;
  };
  const conversation = createConversation("Parent task"), entry = begin(conversation);
  addMessage(conversation.id, "user", "Update the label and later implement the independent future batch.", { runId: entry.run.id });
  const checks = [{ kind: "file_contains", target: "label.txt", expected: "New label", description: "Assigned label updated" },
    ...(!missingCoverage ? [{ kind: "file_contains", target: "future.txt", expected: "Finished future batch", description: "Other batch remains unfinished" }] : [])];
  const contract = { runId: entry.run.id, objective: "Complete both independent batches", scope: ["label.txt", "future.txt"], constraints: [], decisions: [], risks: [],
    acceptance: ["Update the assigned label", "Finish the separate future batch"], checks, coverageVersion: 1,
    coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [0] }, { acceptanceIndex: 1, kind: "artifact", checkIndexes: missingCoverage ? [] : [1] }] };
  recordTaskContract(entry.run.id, contract);
  return { root: tmp.path, main, worker, begin, conversation, entry, contract,
    context: { conversationId: conversation.id, runId: entry.run.id, workspace: tmp.path, bot: main } };
}

async function providerFor(handler) {
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url; return provider;
}
const latestVerification = body => {
  const row = body.messages.filter(message => message.role === "tool" && message.name === "verify_task").at(-1);
  assert.ok(row, "Actual prepared model request contains the verifier result");
  return JSON.parse(row.content);
};
function assertCanonical(result, conversationId) {
  const { error: _error, ...evidence } = result;
  assert.deepEqual(evidence, verificationForModel(getAgentState(conversationId).verification), "Only guidance changes; all model-visible verifier evidence remains canonical");
}

for (const missingCoverage of [false, true]) test(`implementation ${missingCoverage ? "coverage gap" : "assigned defect plus future-batch failure"} preserves evidence and returns unfinished whole-task work`, async () => {
  const f = fixture({ missingCoverage }), childChat = createConversation("Label-only batch"), child = f.begin(childChat, { parentRunId: f.entry.run.id });
  saveContract(childChat.id, f.contract);
  addMessage(childChat.id, "user", "Change label.txt to New label. Do not modify future.txt; its implementation belongs to a later batch.", { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    const tools = body.tools.map(tool => tool.function.name);
    assert.ok(tools.includes("verify_task")); assert.ok(tools.includes("write_file")); assert.ok(!tools.includes("set_task_contract")); assert.ok(!tools.includes("dispatch_coding_worker"));
    if (count === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "label.txt", content: missingCoverage ? "New label" : "Still incorrect label" } }] });
    if (count === 2 || count === 4) return reply(response, { calls: [{ name: "verify_task", args: {} }] });
    const result = latestVerification(body); assertCanonical(result, childChat.id);
    assert.equal(result.passed, false); assert.doesNotMatch(result.error, /set_task_contract|dispatch_coding_worker/);
    assert.match(result.error, /parent/); assert.match(result.error, /assigned batch|assignment/);
    if (missingCoverage) {
      assert.equal(result.checksPassed, true); assert.equal(result.acceptanceCoverage.complete, false);
      assert.equal(result.results.length, 1); assert.equal(result.acceptanceCoverage.requirements.length, 2);
      assert.match(result.error, /Only the owner may add checks\/coverage/);
    } else {
      assert.equal(result.checksPassed, false); assert.equal(result.results.length, 2);
      assert.match(result.error, /repair and recheck only defects within your assigned batch/);
      if (count === 3) {
        assert.equal(result.results.every(check => !check.passed), true);
        return reply(response, { calls: [{ name: "write_file", args: { path: "label.txt", content: "New label" } }] });
      }
      assert.equal(result.results[0].passed, true); assert.equal(result.results[1].passed, false);
    }
    reply(response, { content: "Assigned label updated. The other requirement is unfinished and belongs to a later batch; parent must review these results." });
  });
  const outcome = await asCodingWorker(() => runChat(childChat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: "test", model: "main-model" }));
  assert.equal(outcome.status, "needs_review"); assert.match(outcome.reason, /Worker handback/);
  assert.doesNotMatch(outcome.reason, /use set_task_contract/);
  assert.equal(provider.requests.length, missingCoverage ? 3 : 5, "No extra parent-level repair loop inside the assigned batch");
  assert.equal(readFileSync(join(f.root, "label.txt"), "utf8"), "New label");
  assert.equal(readFileSync(join(f.root, "future.txt"), "utf8"), "Untouched future batch");
  assert.deepEqual(getAgentState(childChat.id).contract, f.contract); assert.deepEqual(getAgentState(f.conversation.id).contract, f.contract);
  assert.equal(taskContext(child.run.id).contractVersion, 1); assert.equal(getAgentState(f.conversation.id).verification, null);
  const rows = listMessages(childChat.id).filter(row => row.role === "tool");
  assert.ok(!rows.some(row => row.name === "set_task_contract" || row.name === "dispatch_coding_worker"));
  assert.equal(rows.filter(row => row.name === "verify_task").length, missingCoverage ? 1 : 2);
});

test("coding coordinator receives failed native evidence, delegates repair and independently verifies without writing", async () => {
  const f = fixture(); let workerRequests = 0, coordinatorRequests = 0;
  await providerFor((body, response) => {
    if (body.model === "worker-model") return reply(response, ++workerRequests === 1 ? { calls: [
      { name: "write_file", args: { path: "label.txt", content: "New label" } },
      { name: "write_file", args: { path: "future.txt", content: "Finished future batch" } },
    ] } : { content: "Both assigned batches repaired; parent should independently review and verify." });
    coordinatorRequests++;
    const tools = body.tools.map(tool => tool.function.name);
    assert.ok(tools.includes("dispatch_coding_worker")); assert.ok(!tools.includes("write_file"));
    if (coordinatorRequests === 1 || coordinatorRequests === 4) return reply(response, { calls: [{ name: "verify_task", args: {} }] });
    if (coordinatorRequests === 2) {
      const result = latestVerification(body); assertCanonical(result, f.conversation.id);
      assert.equal(result.passed, false); assert.equal(result.results.length, 2); assert.equal(result.results.every(check => !check.passed), true);
      assert.match(result.error, /use dispatch_coding_worker for implementation repairs/);
      return reply(response, { calls: [{ name: "dispatch_coding_worker", args: { title: "Repair both batches", prompt: "Set label.txt to New label and future.txt to Finished future batch. Keep the original criteria." } }] });
    }
    if (coordinatorRequests === 3) return reply(response, { calls: [
      { name: "read_file", args: { path: "label.txt" } }, { name: "read_file", args: { path: "future.txt" } },
    ] });
    const result = latestVerification(body); assertCanonical(result, f.conversation.id);
    assert.equal(result.passed, true); assert.equal(result.error, undefined); assert.equal(result.acceptanceCoverage.complete, true);
    reply(response, { content: "Both original requirements independently verified on the current source." });
  });
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  pinCodingConfig(f.entry.run.id, prepareCodingConfig());
  const outcome = await runChat(f.conversation.id, () => {}, { runId: f.entry.run.id, workspace: f.root, endpoint: "test", model: "main-model", bot: f.main });
  assert.equal(outcome.status, "completed", outcome.reason); assert.equal(coordinatorRequests, 5); assert.equal(workerRequests, 2);
  assert.equal(codingChildren(f.entry.run.id).length, 1); assert.deepEqual(getAgentState(f.conversation.id).contract, f.contract);
  assert.equal(getAgentState(f.conversation.id).verification.passed, true);
  assert.ok(!listMessages(f.conversation.id).some(row => row.role === "tool" && ["write_file", "edit_file", "run_command"].includes(row.name)));
});

test("ordinary owner keeps repair and append-only coverage feedback; consultation still cannot run checks", async () => {
  const f = fixture();
  const failed = (await executeTool("verify_task", {}, f.context)).result;
  assertCanonical(failed, f.conversation.id); assert.equal(failed.passed, false);
  assert.equal(failed.error, "Acceptance checks failed. Inspect the evidence, fix the cause and verify again.");
  writeFileSync(join(f.root, "label.txt"), "New label"); writeFileSync(join(f.root, "future.txt"), "Finished future batch");
  const legacy = { ...f.contract, coverage: [] }; saveContract(f.conversation.id, legacy);
  const uncovered = (await executeTool("verify_task", {}, f.context)).result;
  assertCanonical(uncovered, f.conversation.id); assert.equal(uncovered.passed, false); assert.equal(uncovered.checksPassed, true);
  assert.match(uncovered.error, /set_task_contract.*extend_verification/);
  assert.match(uncovered.error, /preserves.*goal.*checks/i);
  const saved = getAgentState(f.conversation.id).verification;
  await assert.rejects(asWorker(() => executeTool("verify_task", {}, f.context)), /read and search/);
  assert.deepEqual(getAgentState(f.conversation.id).verification, saved, "Denied consultation cannot alter verification evidence");
});
