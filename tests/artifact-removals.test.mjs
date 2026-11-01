import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, saveContract, setSetting } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { executeTool } from "../lib/tools.ts";
import { artifactPaths, verificationIsCurrent } from "../lib/artifactVerification.ts";
import { artifactRemovals, declareRunArtifacts, registeredArtifacts } from "../lib/artifactRegistry.ts";
import { getBot } from "../lib/bots.ts";
import { codingArtifactPaths, codingChildren, codingStore, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/codingOrchestrationState.ts";
import { codingReviewState } from "../lib/codingOrchestration.ts";
import { pinWorkerProjectChecks } from "../lib/codingVerification.ts";
import { taskContext } from "../lib/taskCoordinator.ts";
import { releaseWorkspaceWriter } from "../lib/toolOperations.ts";
import { readWorkspaceFile } from "../lib/workspace.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function track(entry) {
  cleanups.push(() => {
    if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped");
    releaseWorkspaceWriter(entry.run.id); entry.dispose();
  });
  return entry;
}
function setup() {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  setSetting("development.node", process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath);
  const conversation = createConversation("Artifact cleanup"), entry = track(beginRun(conversation.id, temp.path, "test", "test-model"));
  return { root: temp.path, entry, conversation, ctx: { runId: entry.run.id, conversationId: conversation.id, workspace: temp.path, signal: entry.controller.signal } };
}
const contract = (kind = "file_exists", target = "result.json") => ({ objective: "Create the result and remove temporary helpers", scope: ["result.json"], constraints: [], acceptance: ["Result is usable"], decisions: [], risks: [],
  checks: [{ kind, target, description: "The expected result remains available", ...(kind === "file_contains" ? { expected: "ok" } : {}), ...(kind === "browser" ? { assertion: "visible", selector: "body" } : {}) }] });
async function write(ctx, path, content) {
  const outcome = await executeTool("write_file", { path, content }, ctx);
  addMessage(ctx.conversationId, "tool", JSON.stringify(outcome.result), { runId: ctx.runId, name: "write_file", state: "done" });
  return outcome.result;
}
const removal = file => ({ path: file.path, previous_hash: file.sha256, reason: "Temporary helper was intentionally removed after verification." });
async function fixture() {
  const s = setup(); await executeTool("set_task_contract", contract(), s.ctx);
  await write(s.ctx, "result.json", '{"ok":true}');
  const helper = await write(s.ctx, "npm.cmd", "@echo temporary helper\n");
  return { ...s, helper };
}

for (const [script, filename] of [["node --test check-*.mjs", "check-metrics.mjs"], ["node --test", "metrics.test.mjs"]]) test(`cleanup cannot hide a discovered project test: ${script}`, async () => {
  const s = setup();
  writeFileSync(join(s.root, "package.json"), JSON.stringify({ scripts: { test: script } }));
  await write(s.ctx, "result.json", '{"ok":true}');
  const check = await write(s.ctx, filename, 'throw new Error("A failing test must not become a zero-test success");');
  unlinkSync(join(s.root, filename));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(check)] }, s.ctx), /pinned project checks/);
  assert.equal(artifactRemovals(s.ctx.runId).length, 0);
});

for (const command of ["npm test", "node --test"]) test(`cleanup preserves discovered tests when the fixed contract already runs ${command}`, async () => {
  const s = setup();
  await executeTool("set_task_contract", contract("command", command), s.ctx);
  writeFileSync(join(s.root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  await write(s.ctx, "result.json", '{"ok":true}');
  const check = await write(s.ctx, "metrics.test.mjs", 'throw new Error("A failing test must not become a zero-test success");');
  unlinkSync(join(s.root, "metrics.test.mjs"));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(check)] }, s.ctx), /pinned project checks/);
  assert.equal(artifactRemovals(s.ctx.runId).length, 0, "a check covered by the contract retains its test-input protections");
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("metrics.test.mjs"));
});

test("explicitly redeclaring a removed output requires it again even when it remains missing", async () => {
  const s = await fixture(); unlinkSync(join(s.root, "npm.cmd"));
  assert.equal((await executeTool("verify_task", { removed_outputs: [removal(s.helper)] }, s.ctx)).result.passed, true);
  const redeclared = await executeTool("verify_task", { outputs: ["npm.cmd"] }, s.ctx);
  assert.equal(redeclared.result.passed, false);
  assert.equal(artifactRemovals(s.ctx.runId).length, 0);
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("npm.cmd"));
});

test("explicit removal retires a temporary historical write while verification retains its absence and prior hash", async () => {
  const s = await fixture(); unlinkSync(join(s.root, "npm.cmd"));
  const missing = await executeTool("verify_task", {}, s.ctx);
  assert.equal(missing.result.passed, false, "an undeclared disappearance must still fail");
  assert.match(JSON.stringify(missing.result), /removed_outputs/, "the failure tells the worker how to record real cleanup");
  assert.ok(JSON.stringify(missing.result).includes(s.helper.sha256), "the worker receives the recorded hash instead of guessing it");
  const checked = await executeTool("verify_task", { removed_outputs: [removal(s.helper)] }, s.ctx);
  assert.equal(checked.result.passed, true);
  assert.deepEqual(artifactPaths(s.ctx.conversationId, s.ctx.runId), ["result.json"], "old write messages must not revive a tombstone");
  assert.ok(!registeredArtifacts(s.ctx.runId, true).some(item => item.path === "npm.cmd"));
  const saved = getAgentState(s.ctx.conversationId).verification;
  assert.equal(saved.removedArtifacts.length, 1);
  assert.equal(saved.removedArtifacts[0].path, "npm.cmd");
  assert.equal(saved.removedArtifacts[0].previousHash, s.helper.sha256);
  assert.match(saved.removedArtifacts[0].reason, /Temporary helper/);
  assert.equal(verificationIsCurrent(s.ctx.conversationId, s.root), true);
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, true);
  assert.equal(existsSync(join(s.root, "npm.cmd")), false);
});

test("removed_outputs never deletes an existing file and rejects unknown paths, wrong hashes and outside paths", async () => {
  const s = await fixture(), request = removal(s.helper);
  await assert.rejects(executeTool("verify_task", { removed_outputs: [request] }, s.ctx), /exist|absent|removed/i);
  assert.equal(readFileSync(join(s.root, "npm.cmd"), "utf8"), "@echo temporary helper\n");
  unlinkSync(join(s.root, "npm.cmd"));
  for (const bad of [
    { ...request, previous_hash: "0".repeat(64) },
    { ...request, path: "never-recorded.cmd" },
    { ...request, path: "../outside.cmd" },
  ]) await assert.rejects(executeTool("verify_task", { removed_outputs: [bad] }, s.ctx));
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("npm.cmd"));
});

test("a batch with an invalid removal cannot retire its earlier valid entries", async () => {
  const s = await fixture(); unlinkSync(join(s.root, "npm.cmd"));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(s.helper), { ...removal(s.helper), path: "unknown.cmd" }] }, s.ctx));
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("npm.cmd"));
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, false);
});

test("one task cannot retire or hide another task's recorded artifact in the same workspace", async () => {
  const s = await fixture(); unlinkSync(join(s.root, "npm.cmd"));
  releaseWorkspaceWriter(s.entry.run.id);
  const conversation = createConversation("Unrelated cleanup"), other = track(beginRun(conversation.id, s.root, "test", "test-model"));
  const ctx = { ...s.ctx, runId: other.run.id, conversationId: conversation.id, signal: other.controller.signal };
  await executeTool("set_task_contract", contract(), ctx);
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(s.helper)] }, ctx), /recorded|unknown|task/i);
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("npm.cmd"));
});

for (const kind of ["file_exists", "file_contains", "browser"]) test(`removal cannot waive a frozen ${kind} output`, async () => {
  const s = setup(), path = kind === "browser" ? "result.html" : "result.json";
  await executeTool("set_task_contract", contract(kind, path), s.ctx);
  const file = await write(s.ctx, path, kind === "browser" ? "<body>ok</body>" : '{"ok":true}');
  unlinkSync(join(s.root, path));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(file)] }, s.ctx), /required|contract|check|acceptance/i);
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes(path));
});

test("a deleted project test runner or package configuration cannot be retired to suppress the check", async () => {
  const s = setup(); await executeTool("set_task_contract", contract(), s.ctx);
  await write(s.ctx, "result.json", '{"ok":true}');
  const runner = await write(s.ctx, "verify.mjs", 'console.log("genuine test");');
  const pkg = await write(s.ctx, "package.json", JSON.stringify({ scripts: { test: "node verify.mjs" } }));
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, true);
  unlinkSync(join(s.root, "verify.mjs"));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(runner)] }, s.ctx), /project|runner|check|configuration/i);
  writeFileSync(join(s.root, "verify.mjs"), 'console.log("genuine test");'); unlinkSync(join(s.root, "package.json"));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(pkg)] }, s.ctx), /project|runner|check|configuration/i);
});

test("reappearance invalidates absence evidence and a later real write restores normal artifact review", async () => {
  const s = await fixture(); unlinkSync(join(s.root, "npm.cmd"));
  assert.equal((await executeTool("verify_task", { removed_outputs: [removal(s.helper)] }, s.ctx)).result.passed, true);
  writeFileSync(join(s.root, "npm.cmd"), "outside recreation");
  assert.equal(verificationIsCurrent(s.ctx.conversationId, s.root), false);
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, false, "reappearance cannot be silently ignored");
  await write(s.ctx, "npm.cmd", "real new content");
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("npm.cmd"));
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, true);
  assert.deepEqual(getAgentState(s.ctx.conversationId).verification.removedArtifacts ?? [], []);
});

test("a newly admitted output revokes old cleanup even when its producer fails without creating the file", async () => {
  const s = await fixture(); unlinkSync(join(s.root, "npm.cmd"));
  assert.equal((await executeTool("verify_task", { removed_outputs: [removal(s.helper)] }, s.ctx)).result.passed, true);
  // run_command registers its promised outputs before dispatch. A failed producer need not leave any bytes.
  declareRunArtifacts(s.entry.run.id, s.root, ["npm.cmd"], "run_command");
  assert.deepEqual(artifactRemovals(s.entry.run.id), []);
  assert.ok(artifactPaths(s.ctx.conversationId, s.ctx.runId).includes("npm.cmd"));
  assert.equal(verificationIsCurrent(s.ctx.conversationId, s.root), false);
  assert.equal(existsSync(join(s.root, "npm.cmd")), false);
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, false, "the new producer's missing promised output must not inherit an old tombstone");
});

test("parent cleanup drops a temporary JavaScript syntax pin after handoff while preserving the real pinned project test", async () => {
  const s = setup();
  const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  pinCodingConfig(s.entry.run.id, prepareCodingConfig());
  await executeTool("set_task_contract", contract(), s.ctx);
  const conversation = createConversation("Worker with temporary JavaScript", worker.id);
  const child = track(beginRun(conversation.id, s.root, "test", "worker-model", undefined, { parentRunId: s.entry.run.id, botId: worker.id }));
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(child.run.id, taskContext(s.entry.run.id).taskId, s.entry.run.id, 1);
  saveContract(conversation.id, getAgentState(s.ctx.conversationId).contract);
  const ctx = { ...s.ctx, conversationId: conversation.id, runId: child.run.id, signal: child.controller.signal };
  await write(ctx, "result.json", '{"ok":true}');
  const temporary = await write(ctx, "scratch.mjs", "export const temporary = true;\n");
  const runner = await write(ctx, "verify.mjs", 'import assert from "node:assert/strict"; import {readFileSync} from "node:fs"; assert.equal(JSON.parse(readFileSync("result.json", "utf8")).ok, true); console.log("real project test passed");\n');
  await write(ctx, "package.json", JSON.stringify({ type: "module", scripts: { test: "node verify.mjs" } }));
  finishRun(child.run.id, "completed"); releaseWorkspaceWriter(child.run.id); child.dispose();
  pinWorkerProjectChecks(child.run.id, artifactPaths(ctx.conversationId, ctx.runId));
  unlinkSync(join(s.root, "scratch.mjs"));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(temporary)] }, s.ctx), /read_file/);
  for (const path of ["result.json", "verify.mjs", "package.json"]) {
    addMessage(s.ctx.conversationId, "tool", JSON.stringify(readWorkspaceFile(path, s.root)), { name: "read_file", runId: s.entry.run.id, state: "done" });
  }
  const verified = (await executeTool("verify_task", {}, s.ctx)).result;
  assert.equal(verified.passed, true);
  assert.ok(!verified.results.some(result => result.check.description === "Syntax only: scratch.mjs"));
  const realTest = verified.results.find(result => result.evidence?.kind === "project");
  assert.equal(realTest.passed, true); assert.match(realTest.evidence.stdout, /real project test passed/);
  assert.equal(verificationIsCurrent(s.ctx.conversationId, s.root), true);
  unlinkSync(join(s.root, "verify.mjs"));
  await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(runner)] }, s.ctx), /required|pinned project|check/);
  assert.equal(verificationIsCurrent(s.ctx.conversationId, s.root), false);
});

for (const removalOwner of ["worker", "parent"]) test(`${removalOwner} cleanup declaration survives parent source review and Continue without recreating an earlier worker's helper`, async () => {
  const s = setup();
  const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  pinCodingConfig(s.entry.run.id, prepareCodingConfig());
  await executeTool("set_task_contract", contract(), s.ctx);
  const child = ordinal => {
    const conversation = createConversation(`Worker ${ordinal}`, worker.id), entry = track(beginRun(conversation.id, s.root, "test", "worker-model", undefined, { parentRunId: s.entry.run.id, botId: worker.id }));
    codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(entry.run.id, taskContext(s.entry.run.id).taskId, s.entry.run.id, ordinal);
    saveContract(conversation.id, getAgentState(s.ctx.conversationId).contract);
    return { entry, ctx: { ...s.ctx, conversationId: conversation.id, runId: entry.run.id, signal: entry.controller.signal } };
  };
  const first = child(1);
  await write(first.ctx, "result.json", '{"ok":true}');
  const helper = await write(first.ctx, "npm.cmd", "@echo temporary\n");
  finishRun(first.entry.run.id, "completed"); releaseWorkspaceWriter(first.entry.run.id); first.entry.dispose();
  pinWorkerProjectChecks(first.entry.run.id, artifactPaths(first.ctx.conversationId, first.ctx.runId));
  const second = child(2); unlinkSync(join(s.root, "npm.cmd"));
  if (removalOwner === "worker") assert.equal((await executeTool("verify_task", { removed_outputs: [removal(helper)] }, second.ctx)).result.passed, true);
  finishRun(second.entry.run.id, "completed"); releaseWorkspaceWriter(second.entry.run.id); second.entry.dispose();
  pinWorkerProjectChecks(second.entry.run.id, artifactPaths(second.ctx.conversationId, second.ctx.runId));
  if (removalOwner === "parent") {
    assert.match(codingReviewState(s.entry.run.id).reason, /npm.cmd/);
    // Recording real cleanup precedes the source review gate; the parent still must read the surviving result.
    await assert.rejects(executeTool("verify_task", { removed_outputs: [removal(helper)] }, s.ctx), /read_file.*result.json/);
  }
  assert.ok(!codingArtifactPaths(s.entry.run.id).includes("npm.cmd"));
  const review = codingReviewState(s.entry.run.id);
  assert.equal(review.phase, "read"); assert.match(review.reason, /result.json/); assert.doesNotMatch(review.reason, /npm.cmd/);
  addMessage(s.ctx.conversationId, "tool", JSON.stringify(readWorkspaceFile("result.json", s.root)), { name: "read_file", runId: s.entry.run.id, state: "done" });
  assert.equal(codingReviewState(s.entry.run.id), null);
  assert.equal((await executeTool("verify_task", {}, s.ctx)).result.passed, true);
  finishRun(s.entry.run.id, "needs_review"); releaseWorkspaceWriter(s.entry.run.id); s.entry.dispose();
  const resumed = track(beginRun(s.ctx.conversationId, s.root, "test", "main-model", undefined, { resume: true }));
  const ctx = { ...s.ctx, runId: resumed.run.id, signal: resumed.controller.signal };
  assert.ok(!codingArtifactPaths(ctx.runId).includes("npm.cmd"));
  addMessage(ctx.conversationId, "tool", JSON.stringify(readWorkspaceFile("result.json", s.root)), { name: "read_file", runId: ctx.runId, state: "done" });
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, true);
  assert.equal(getAgentState(ctx.conversationId).verification.removedArtifacts.length, 1);
  assert.equal(codingChildren(ctx.runId).length, 2, "cleanup declaration never creates another worker");
  assert.equal(existsSync(join(s.root, "npm.cmd")), false);
});
