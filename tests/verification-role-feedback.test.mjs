import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { runChat } from "../lib/agent/llm.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { recordTaskContract, taskContext } from "../lib/team/taskCoordinator.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { queueMessage, queuedMessages } from "../lib/agent/steering.ts";
import { verificationForModel } from "../lib/review/verification.ts";
import { asCodingWorker, asWorker } from "../lib/team/workerPolicy.ts";
import { defineContract } from "../lib/harness/contract.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const cleanup = [], initial = { ...process.env };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

function fixture({ missingCoverage = false, missingFile = false } = {}) {
  const tmp = tempWorkspace(); cleanup.push(() => { closeDb(); tmp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
    SPARK_MCP_SERVERS: "", LLM_CONTEXT_TOKENS: "65536", LLM_MAX_TOKENS: "4096", LLM_MAX_ROUNDS: "16", SPARK_TASK_MAX_ROUNDS: "80" });
  writeFileSync(join(tmp.path, "label.txt"), "Old label");
  if (!missingFile) writeFileSync(join(tmp.path, "future.txt"), "Untouched future batch");
  const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  const begin = (conversation, options = {}) => {
    const entry = beginRun(conversation.id, tmp.path, "test", "main-model", undefined, options);
    cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
    return entry;
  };
  const conversation = createConversation("Parent task"), entry = begin(conversation);
  addMessage(conversation.id, "user", "Update the label and later implement the independent future batch.", { runId: entry.run.id });
  const contract = defineContract({ objective: "Complete both independent batches", requirements: [
    { requirement: "Update the assigned label", kind: "artifact", checks: [{ kind: "file_contains", target: "label.txt", expected: "New label", description: "Assigned label updated" }] },
    { requirement: "Finish the separate future batch", kind: "artifact",
      checks: missingCoverage ? [] : [{ kind: "file_contains", target: "future.txt", expected: "Finished future batch", description: "Other batch remains unfinished" }] },
  ] }, null, { runId: entry.run.id, policy: { allowCommands: true }, frozen: false }).contract;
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

// Audit D2 (owner decision): a failed verify_task keeps tools open so the worker can self-repair in-batch failures
// or answer in prose to hand out-of-batch failures back; a coverage-only gap (only the owner can add checks) still
// closes the batch immediately.
for (const missingCoverage of [false, true]) test(`explicit implementation verification ${missingCoverage ? "hands back coverage gap without another action round" : "keeps tools open on failure so the worker can hand back future-batch failures"}`, async () => {
  const f = fixture({ missingCoverage }), childChat = createConversation("Label-only batch"), child = f.begin(childChat, { parentRunId: f.entry.run.id });
  saveContract(childChat.id, f.contract);
  addMessage(childChat.id, "user", "Change label.txt to New label. Do not modify future.txt; its implementation belongs to a later batch.", { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    const tools = (body.tools ?? []).map(tool => tool.function.name);
    if (count < 3) {
      assert.ok(tools.includes("verify_task")); assert.ok(tools.includes("write_file")); assert.ok(!tools.includes("set_task_contract")); assert.ok(!tools.includes("dispatch_coding_worker"));
    }
    if (count === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "label.txt", content: "New label" } }] });
    if (count === 2) return reply(response, { calls: [{ name: "verify_task", args: {} }] });
    assert.equal(count, 3);
    if (missingCoverage) {
      assert.equal(body.tools, undefined, "Coverage-only gap closes immediately because only the owner can add checks");
      assert.match(body.messages.at(-1).content, /Worker handback/);
    } else {
      assert.ok(tools.includes("write_file") && tools.includes("verify_task"), "Failed check leaves tools open for in-batch self-repair or prose handback");
    }
    const result = latestVerification(body); assertCanonical(result, childChat.id);
    assert.equal(result.passed, false); assert.doesNotMatch(result.error, /set_task_contract|dispatch_coding_worker/);
    assert.match(result.error, /parent/); assert.match(result.error, /assigned batch|assignment/);
    if (missingCoverage) {
      assert.equal(result.checksPassed, true); assert.equal(result.acceptanceCoverage.complete, false);
      assert.equal(result.results.length, 1); assert.equal(result.acceptanceCoverage.requirements.length, 2);
      assert.match(result.error, /Only the owner may add checks\/coverage/);
    } else {
      assert.equal(result.checksPassed, false); assert.equal(result.results.length, 2);
      assert.match(result.error, /Fix failures that belong to your assigned batch/);
      assert.equal(result.results[0].passed, true); assert.equal(result.results[1].passed, false);
    }
    reply(response, { content: "Assigned label updated. The other requirement is unfinished and belongs to a later batch; parent must review these results." });
  });
  const outcome = await asCodingWorker(() => runChat(childChat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: "test", model: "main-model" }));
  assert.equal(outcome.status, "needs_review"); assert.match(outcome.reason, /Worker handback/);
  assert.doesNotMatch(outcome.reason, /use set_task_contract/);
  assert.equal(provider.requests.length, 3, "Prose handback ends cleanly without a forced parent-level repair loop");
  assert.equal(readFileSync(join(f.root, "label.txt"), "utf8"), "New label");
  assert.equal(readFileSync(join(f.root, "future.txt"), "utf8"), "Untouched future batch");
  assert.deepEqual(getAgentState(childChat.id).contract, f.contract); assert.deepEqual(getAgentState(f.conversation.id).contract, f.contract);
  assert.equal(taskContext(child.run.id).contractVersion, 1); assert.equal(getAgentState(f.conversation.id).verification, null);
  const rows = listMessages(childChat.id).filter(row => row.role === "tool");
  assert.ok(!rows.some(row => row.name === "set_task_contract" || row.name === "dispatch_coding_worker"));
  assert.equal(rows.filter(row => row.name === "verify_task").length, 1);
});

// Audit D2 (owner decision): passing explicit verification closes immediately; failed explicit verification allows
// the worker to hand back in prose (or self-repair inside the same batch, tested below).
for (const failure of [false, true]) test(`explicit verification ${failure ? 'lets a defective batch hand back in prose' : 'closes a passing batch'} without changing parent acceptance`, async () => {
  const f = fixture(), chat = createConversation('Bounded implementation'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Implement both outputs and hand back actual results.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'write_file', args: { path: 'label.txt', content: failure ? 'Still incorrect label' : 'New label' } },
      { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
      { name: 'verify_task', args: {} },
    ] });
    assert.equal(count, 2);
    if (!failure) assert.equal(body.tools, undefined);
    else assert.ok(body.tools?.some(tool => tool.function.name === 'write_file'));
    assert.equal(latestVerification(body).passed, !failure);
    reply(response, { content: failure ? 'Label check failed. Parent should assign its repair; future.txt passed.' : 'Both recorded checks passed. Parent must review the two outputs and verify independently.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, failure ? 'needs_review' : 'completed');
  assert.equal(provider.requests.length, 2);
  assert.equal(getAgentState(chat.id).verification.passed, !failure);
  assert.equal(getAgentState(f.conversation.id).verification, null);
  assert.deepEqual(getAgentState(chat.id).contract, f.contract);
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 1);
});

test('coding worker self-repairs after a failed verify_task in the same batch and closes once checks pass (D2)', async () => {
  const f = fixture(), chat = createConversation('In-batch self-repair'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Implement both outputs and verify them.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'write_file', args: { path: 'label.txt', content: 'Typo label' } },
      { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
      { name: 'verify_task', args: {} },
    ] });
    if (count === 2) {
      assert.ok(body.tools?.some(tool => tool.function.name === 'write_file'), 'Failed verify_task keeps tools available for self-repair');
      assert.equal(latestVerification(body).passed, false);
      return reply(response, { calls: [
        { name: 'write_file', args: { path: 'label.txt', content: 'New label' } },
        { name: 'verify_task', args: {} },
      ] });
    }
    assert.equal(count, 3);
    assert.equal(body.tools, undefined, 'Passing verify_task closes the batch with one handback summary');
    assert.equal(latestVerification(body).passed, true);
    reply(response, { content: 'Fixed the typo in label.txt and re-verified; all checks now pass for parent review.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'completed');
  assert.equal(provider.requests.length, 3);
  assert.equal(readFileSync(join(f.root, 'label.txt'), 'utf8'), 'New label');
  assert.equal(getAgentState(chat.id).verification.passed, true);
  assert.equal(getAgentState(f.conversation.id).verification, null, 'Worker verification never substitutes for parent verification');
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 2);
});

// The repair is bounded by what it achieves: the same checks failing twice in a row end the batch, a different
// failure does not. Without the bound one batch ran verify_task 64 times (review 2026-11-24).
test('the same failed checks twice in a row return the batch to the parent', async () => {
  const f = fixture(), chat = createConversation('Repair that changes nothing'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Implement both outputs and verify them.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'write_file', args: { path: 'label.txt', content: 'Typo label' } },
      { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
      { name: 'verify_task', args: {} },
    ] });
    if (count === 2) {
      assert.ok(body.tools?.some(tool => tool.function.name === 'write_file'), 'The first failure leaves the tools for a repair');
      assert.match(latestVerification(body).error, /if the same checks fail again, the batch returns to the parent/);
      return reply(response, { calls: [
        { name: 'write_file', args: { path: 'label.txt', content: 'Another typo' } },
        { name: 'verify_task', args: {} },
      ] });
    }
    assert.equal(count, 3);
    assert.equal(body.tools, undefined, 'The same failure a second time closes the batch');
    assert.match(body.messages.at(-1).content, /verify_task failed the same checks again/);
    assert.equal(latestVerification(body).passed, false);
    reply(response, { content: 'label.txt still fails its check after two attempts; future.txt passes. The parent must decide.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'needs_review'); assert.match(result.reason, /Worker handback: verify_task failed the same checks again/);
  assert.equal(provider.requests.length, 3);
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 2);
  assert.equal(getAgentState(f.conversation.id).verification, null, 'Worker verification never substitutes for parent verification');
});

test('a repair that changes which checks fail keeps the batch open until they pass', async () => {
  const f = fixture(), chat = createConversation('Repair that moves the failure'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Implement both outputs and verify them.', { runId: child.run.id });
  const failed = body => latestVerification(body).results.filter(item => !item.passed).map(item => item.checkId);
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'write_file', args: { path: 'label.txt', content: 'Typo label' } },
      { name: 'verify_task', args: {} },
    ] });
    if (count === 2) {
      assert.deepEqual(failed(body), ['c1', 'c2']);
      return reply(response, { calls: [
        { name: 'write_file', args: { path: 'label.txt', content: 'New label' } },
        { name: 'verify_task', args: {} },
      ] });
    }
    if (count === 3) {
      assert.deepEqual(failed(body), ['c2'], 'The second failure is a different one');
      assert.ok(body.tools?.some(tool => tool.function.name === 'write_file'), 'A different failure leaves the tools for the next repair');
      return reply(response, { calls: [
        { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
        { name: 'verify_task', args: {} },
      ] });
    }
    assert.equal(count, 4);
    assert.equal(body.tools, undefined, 'Passing verify_task closes the batch');
    reply(response, { content: 'Both outputs are written and all checks pass for parent review.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'completed'); assert.equal(provider.requests.length, 4);
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 3);
});

test('missing future output hands failed verification back without rerunning unchanged checks', async () => {
  const f = fixture({ missingFile: true }), chat = createConversation('Future output absent'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Update label.txt only; future.txt belongs to a later batch.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [{ name: 'write_file', args: { path: 'label.txt', content: 'New label' } }] });
    if (count === 2) return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    assert.equal(count, 3);
    assert.ok(body.tools?.some(tool => tool.function.name === 'write_file'), 'A failed check leaves the worker its tools; its answer is the handback');
    const result = latestVerification(body); assertCanonical(result, chat.id);
    assert.equal(result.passed, false);
    assert.ok(result.results.some(item => item.check.target === 'future.txt' && !item.passed));
    assert.deepEqual(getAgentState(chat.id).verification.artifacts, [], 'The actual failed manifest must remain intact');
    reply(response, { content: 'Label updated. Future output is absent; complete manifest and whole-task acceptance are unavailable. Parent must continue.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'needs_review'); assert.match(result.reason, /Worker handback/);
  assert.equal(provider.requests.length, 3); assert.equal(existsSync(join(f.root, 'future.txt')), false);
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 1);
  assert.equal(getAgentState(f.conversation.id).verification, null);
});

test('a command after a failed verification keeps tools active and prose handback ends on the fresh receipt', async () => {
  const f = fixture({ missingFile: true }), chat = createConversation('Command after failed check'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Verify the current batch and report the failures.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'verify_task', args: {} },
      { name: 'run_command', args: { command: 'echo diagnostic', outputs: [] } },
    ] });
    if (count === 2) {
      assert.ok(body.tools?.some(tool => tool.function.name === 'verify_task'));
      return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    }
    assert.equal(count, 3);
    reply(response, { content: 'The required outputs are still unfinished; the latest check failed and the parent must continue.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'needs_review'); assert.equal(provider.requests.length, 3);
  assert.equal(getAgentState(chat.id).verification.passed, false);
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 2);
});

test('failed source-exposure evidence is handed back without pretending that inspection passed', async () => {
  const f = fixture(), chat = createConversation('Source obligation'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  const contract = structuredClone(f.contract);
  contract.checks.push({ id: 'c3', requirement: 'r1', state: 'active', kind: 'source_read', target: 'label.txt', expected: '1', description: 'Inspect the complete current label' });
  saveContract(chat.id, contract);
  addMessage(chat.id, 'user', 'Implement and verify both outputs.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'write_file', args: { path: 'label.txt', content: 'New label' } },
      { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
      { name: 'verify_task', args: {} },
    ] });
    assert.equal(count, 2);
    assert.ok(body.tools?.some(tool => tool.function.name === 'write_file'), 'A failed check leaves the worker its tools; its answer is the handback');
    assert.equal(latestVerification(body).results.at(-1).passed, false);
    reply(response, { content: 'The outputs passed their text checks but the separate source inspection did not. Parent must handle that remaining obligation.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'needs_review'); assert.equal(provider.requests.length, 2);
  assert.equal(getAgentState(chat.id).verification.results.at(-1).passed, false);
});

test('a mutation after verification in the same tool group keeps the worker active until a current receipt', async () => {
  const f = fixture(), chat = createConversation('Mutated verification'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Implement and verify both outputs.', { runId: child.run.id });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'verify_task', args: {} },
      { name: 'write_file', args: { path: 'label.txt', content: 'New label' } },
      { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
    ] });
    if (count === 2) {
      assert.ok(body.tools?.some(tool => tool.function.name === 'verify_task'), 'Stale failed receipt cannot force handback');
      return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    }
    assert.equal(count, 3); assert.equal(body.tools, undefined);
    reply(response, { content: 'Both current outputs passed verification; parent review remains required.' });
  });
  const result = await asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' }));
  assert.equal(result.status, 'completed'); assert.equal(provider.requests.length, 3);
  assert.equal(getAgentState(chat.id).verification.passed, true);
});

// A limit closing is judged on recorded evidence: a batch whose deadline is reached right after a current, passing
// verification completes on that receipt. Every other interruption hands back without completion. None reruns checks.
for (const mode of ['source-changed', 'new-message', 'deadline', 'cutoff', 'stop']) test(mode === 'deadline'
  ? 'a worker batch whose deadline is reached completes on its current passing verification without rerunning checks'
  : `worker handback preserves ${mode} instead of granting completion`, async () => {
  const f = fixture(), chat = createConversation('Interrupted handback'), child = f.begin(chat, { parentRunId: f.entry.run.id });
  saveContract(chat.id, f.contract);
  addMessage(chat.id, 'user', 'Implement and verify both outputs.', { runId: child.run.id });
  let remaining = 600000;
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [
      { name: 'write_file', args: { path: 'label.txt', content: 'New label' } },
      { name: 'write_file', args: { path: 'future.txt', content: 'Finished future batch' } },
      { name: 'verify_task', args: {} },
    ] });
    assert.equal(count, 2); assert.equal(body.tools, undefined);
    if (mode === 'source-changed') writeFileSync(join(f.root, 'label.txt'), 'Changed externally after verification');
    if (mode === 'new-message') queueMessage(chat.id, child.run.id, 'Also implement a third output.');
    if (mode === 'deadline') remaining = 0;
    if (mode === 'stop') child.controller.abort(new Error('Explicit user Stop'));
    reply(response, { content: mode === 'cutoff' ? 'Batch results: ' : 'Both checks passed when recorded; parent review is required.',
      ...(mode === 'cutoff' ? { finish: 'length', calls: [{ name: 'write_file', args: { path: 'label.txt', content: 'Unsolicited action must not run' } }] } : {}) });
  });
  const run = () => asCodingWorker(() => runChat(chat.id, () => {}, { runId: child.run.id, workspace: f.root, endpoint: 'test', model: 'main-model', signal: child.controller.signal, remainingMs: () => remaining }));
  if (mode === 'stop') await assert.rejects(run(), /Explicit user Stop/);
  else {
    const result = await run();
    assert.equal(result.status, mode === 'deadline' ? 'completed' : 'needs_review');
    if (mode === 'cutoff') assert.match(result.reason, /cut off/);
    if (mode === 'new-message') assert.ok(queuedMessages(chat.id).some(item => item.content.includes('third output')));
  }
  assert.equal(provider.requests.length, 2);
  assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 1, 'Closing never reruns checks');
  assert.equal(readFileSync(join(f.root, 'label.txt'), 'utf8'), mode === 'source-changed' ? 'Changed externally after verification' : 'New label');
  assert.equal(getAgentState(f.conversation.id).verification, null);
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
      // A wrong check is corrected before the batch: the worker repairs toward the checks it inherits.
      assert.ok(result.error.includes("First replace any check that is itself wrong (selector, expectation) with revise_checks: "
        + "the worker repairs toward the checks it inherits. Then use dispatch_coding_worker"), result.error);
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

test("ordinary owner keeps repair and revise_checks coverage feedback; consultation still cannot run checks", async () => {
  const f = fixture();
  const failed = (await executeTool("verify_task", {}, f.context)).result;
  assertCanonical(failed, f.conversation.id); assert.equal(failed.passed, false);
  assert.equal(failed.error, "Acceptance checks failed. Inspect the evidence, fix the cause and verify again.");
  writeFileSync(join(f.root, "label.txt"), "New label"); writeFileSync(join(f.root, "future.txt"), "Finished future batch");
  // r2 without a check: every executed check passes, but the requirement is not proven.
  saveContract(f.conversation.id, { ...f.contract, checks: f.contract.checks.filter(check => check.requirement === "r1") });
  const uncovered = (await executeTool("verify_task", {}, f.context)).result;
  assertCanonical(uncovered, f.conversation.id); assert.equal(uncovered.passed, false); assert.equal(uncovered.checksPassed, true);
  assert.match(uncovered.error, /not fully covered.*revise_checks/);
  const saved = getAgentState(f.conversation.id).verification;
  await assert.rejects(asWorker(() => executeTool("verify_task", {}, f.context)), /read and search/);
  assert.deepEqual(getAgentState(f.conversation.id).verification, saved, "Denied consultation cannot alter verification evidence");
});

// A saved result carries the digest of what it ran on, so "would running it again repeat it?" has one answer for
// every role. A deliverable that did not exist used to keep that answer at "no": each answer of an owner that could
// not finish ran the same failing checks again.
test("an answer after a failed verification runs nothing again while a missing deliverable stays missing", async () => {
  const f = fixture({ missingFile: true });
  const provider = await providerFor((body, response, count) => {
    if (count === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "label.txt", content: "New label" } }] });
    if (count === 2) return reply(response, { calls: [{ name: "verify_task", args: {} }] });
    reply(response, { content: "label.txt is updated. future.txt cannot be produced here, so that requirement stays unfinished." });
  });
  const outcome = await runChat(f.conversation.id, () => {}, { runId: f.entry.run.id, workspace: f.root, endpoint: "test", model: "main-model", bot: f.main });
  assert.equal(outcome.status, "needs_review"); assert.match(outcome.reason, /Failed checks/);
  assert.ok(provider.requests.length > 3, "The owner is told what is missing before the run ends");
  assert.equal(listMessages(f.conversation.id).filter(row => row.name === "verify_task").length, 1, "Unchanged inputs are not verified again");
  assert.equal(typeof getAgentState(f.conversation.id).verification.inputs, "string", "The saved result says what it ran on");
});

// Live run of 2026-11-25: told "a command or a project test", a coding coordinator wrote a command check, which its
// contract does not take, and lost a round to the refusal. The worker reads the same contract and hands the sentence back.
test("what a requirement still needs is said in the checks its contract takes: a coding task is not offered a command", async () => {
  const f = fixture(), seen = { worker: [], coordinator: [] }; let workerRequests = 0, coordinatorRequests = 0;
  const behavior = defineContract({ objective: "Complete both independent batches", requirements: [
    { requirement: "The label can be changed", kind: "behavior", checks: [{ kind: "file_contains", target: "label.txt", expected: "New label", description: "Label text" }] },
  ] }, null, { runId: f.entry.run.id, policy: { allowCommands: true }, frozen: false }).contract;
  recordTaskContract(f.entry.run.id, behavior);
  const needs = body => latestVerification(body).acceptanceCoverage.requirements[0].detail;
  await providerFor((body, response) => {
    if (body.model === "worker-model") {
      if (++workerRequests === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "label.txt", content: "New label" } }, { name: "verify_task", args: {} }] });
      seen.worker.push(needs(body));
      return reply(response, { content: "label.txt holds the new label. The requirement still needs a check from the owner." });
    }
    coordinatorRequests++;
    if (coordinatorRequests === 1) return reply(response, { calls: [{ name: "dispatch_coding_worker", args: { title: "Update the label", prompt: "Set label.txt to New label." } }] });
    if (coordinatorRequests === 2) return reply(response, { calls: [{ name: "read_file", args: { path: "label.txt" } }] });
    if (coordinatorRequests === 3) return reply(response, { calls: [{ name: "verify_task", args: {} }] });
    seen.coordinator.push(needs(body));
    reply(response, { content: "The label is updated. No check uses the page, so the requirement is not proven." });
  });
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  pinCodingConfig(f.entry.run.id, prepareCodingConfig());
  const outcome = await runChat(f.conversation.id, () => {}, { runId: f.entry.run.id, workspace: f.root, endpoint: "test", model: "main-model", bot: f.main });
  assert.equal(outcome.status, "needs_review", outcome.reason);
  const sentence = "needs a check that uses it (a browser check with a click, fill, select, focus or press step, or a project test); add one with revise_checks";
  assert.equal(seen.worker[0], sentence, "the worker hands back what the coordinator can act on");
  assert.equal(seen.coordinator[0], sentence);
  assert.ok(outcome.reason.includes(`Not yet proven: r1 (${sentence})`), outcome.reason);
});
