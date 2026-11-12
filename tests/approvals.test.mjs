import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, createConversation, closeDb, finishRun, saveContract } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { canStopAskingForApproval } from "../lib/tools/toolApprovalPolicy.ts";
import { GET, POST } from "../app/api/tool-approvals/route.ts";
import { POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const saveSettings = async request => settingsRoutePost(await withSettingsRevision(request));

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup(mode = "ask") {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: mode, maxRunSeconds: 10 });
  const conv = createConversation("Approval test"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { root: temp.path, entry, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}
async function pending(id) { for (let i = 0; i < 100; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }
const request = body => new Request("http://localhost/api/tool-approvals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

for (const restore of [true, false]) test(`last_read approval pins the recorded version before waiting (restore=${restore})`, async () => {
  const { root, entry, conv, context } = setup();
  const file = join(root, 'file.txt');
  const read = async () => {
    const outcome = await executeTool('read_file', { path: 'file.txt' }, context);
    addMessage(conv.id, 'tool', JSON.stringify(outcome.result), { name: 'read_file', runId: entry.run.id, state: 'done' });
    return outcome.result.sha256;
  };
  writeFileSync(file, 'original');
  const originalHash = await read();
  const action = executeTool('write_file', { path: 'file.txt', content: 'approved edit', expected_hash: 'last_read' }, context);
  const rejection = restore ? null : assert.rejects(action);
  const approval = await pending(conv.id);
  assert.equal(approval.args.expected_hash, originalHash);
  writeFileSync(file, 'external edit');
  await read();
  if (restore) writeFileSync(file, 'original');
  // A later read never changes the action the user was asked to approve.
  assert.equal(approval.args.expected_hash, originalHash);
  if (restore) {
    decideApproval(approval.id, entry.run.id, true); await action;
    assert.equal(readFileSync(file, 'utf8'), 'approved edit');
  } else {
    assert.throws(() => decideApproval(approval.id, entry.run.id, true), /changed|expired/i);
    await rejection;
    assert.equal(readFileSync(file, 'utf8'), 'external edit');
  }
  assert.equal(pendingApprovals(conv.id).length, 0);
});

test("Ask blocks writes until the exact action is approved once; args cannot be swapped", async () => {
  const { root, entry, conv, context } = setup();
  const args = { path: "approved.txt", content: "Original content" };
  const action = executeTool("write_file", args, context), approval = await pending(conv.id);
  args.content = "Changed after the request";
  assert.equal(existsSync(join(root, "approved.txt")), false);
  assert.equal(approval.args.content, "Original content");
  const fetched = await (await GET(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json(); assert.equal(fetched.approvals[0].id, approval.id);
  assert.equal((await GET(new Request("http://localhost/api/tool-approvals?conversationId=elsewhere"))).status, 200);
  const decision = { id: approval.id, runId: entry.run.id, approved: true };
  assert.equal((await POST(new Request(request(decision), { headers: { origin: "https://evil.example", "content-type": "application/json" } }))).status, 403);
  assert.equal((await POST(request({ ...decision, runId: "other-run" }))).status, 409); assert.equal(existsSync(join(root, "approved.txt")), false);
  assert.equal((await POST(request(decision))).status, 200); await action;
  assert.equal(readFileSync(join(root, "approved.txt"), "utf8"), "Original content"); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal((await POST(request(decision))).status, 409);
});

test("Reject and Stop both cancel pending actions without side effects", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("run_command", { command: "should never execute" }, context);
  const rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(entry.controller.signal.aborted, true); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(existsSync(join(root, "unexpected")), false);
});

test("stop asking approves an ordinary write and the following action runs in Auto", { timeout: 10000 }, async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("write_file", { path: "first.txt", content: "Approved" }, context);
  const approval = await pending(conv.id);
  assert.equal(canStopAskingForApproval(approval), true);
  const response = await POST(request({ id: approval.id, runId: entry.run.id, approved: true, stopAsking: true }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).approvalMode, "auto");
  await action;
  await executeTool("write_file", { path: "second.txt", content: "Auto" }, context);
  assert.equal(readFileSync(join(root, "first.txt"), "utf8"), "Approved");
  assert.equal(readFileSync(join(root, "second.txt"), "utf8"), "Auto");
  assert.equal(pendingApprovals(conv.id).length, 0);
});

test("an invalidated write cannot change the global approval mode", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("write_file", { path: "changed.txt", content: "Proposed" }, context);
  const rejection = assert.rejects(action, /Stopped|changed|expired/), approval = await pending(conv.id);
  writeFileSync(join(root, "changed.txt"), "Changed independently");
  const response = await POST(request({ id: approval.id, runId: entry.run.id, approved: true, stopAsking: true }));
  assert.equal(response.status, 409);
  await rejection;
  assert.equal(harnessSettings().approvalMode, "ask");
  assert.equal(readFileSync(join(root, "changed.txt"), "utf8"), "Changed independently");
});

test("Runtime setup approval shows the pinned download and blocks all installation side effects", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("ensure_runtime", { runtime: "python" }, context);
  const rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  assert.equal(approval.args.plan.runtime, "python");
  assert.equal(approval.args.plan.projectEnvironment, join(root, ".venv"));
  if (process.platform === "win32") assert.match(approval.args.plan.installIfMissing.url, /^https:\/\/www\.python\.org\//);
  assert.equal(existsSync(join(root, ".venv")), false);
  assert.equal(existsSync(join(root, "agent", "runtimes", "development")), false);
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(existsSync(join(root, ".venv")), false);
});

test("Skill installation waits before npx or runtime preparation and rejection leaves the registry unchanged", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("install_skill", { repository: "mattpocock/skills", skill: "grill-me" }, context);
  const rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  assert.match(approval.args.plan.command, /skills@1\.7\.0 add/); assert.equal(approval.args.runtimeSetup.runtime, "node");
  assert.equal(existsSync(join(root, "agent", "skills")), false);
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(existsSync(join(root, "agent", "runtimes", "development")), false);
});

test("Stopping a waiting run expires approval and cannot be revived by a stale decision", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("write_file", { path: "never.txt", content: "No" }, context);
  const rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  stopRun(entry.run.id); await rejection;
  assert.equal(existsSync(join(root, "never.txt")), false); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.throws(() => decideApproval(approval.id, entry.run.id, true), /expired/);
});

test("Read-only tools and Auto writes proceed directly, while verification commands require review", async () => {
  const { root, entry, conv, context } = setup("auto");
  await executeTool("write_file", { path: "auto.txt", content: "Auto" }, context); assert.equal(readFileSync(join(root, "auto.txt"), "utf8"), "Auto");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  assert.equal((await executeTool("read_file", { path: "auto.txt" }, context)).result.content, "Auto"); assert.equal(pendingApprovals(conv.id).length, 0);
  saveContract(conv.id, { objective: "Check", scope: [], constraints: [], acceptance: [], checks: [{ kind: "command", target: "never-run-this", description: "Test" }], decisions: [], risks: [], proposedBy: "agent", runId: entry.run.id });
  const action = executeTool("verify_task", {}, context), rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  assert.equal(approval.args.checks[0].target, "never-run-this"); decideApproval(approval.id, entry.run.id, false); await rejection;
});

test("A file mutation and its follow-up command are reviewed together; waiting pauses the run timeout", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("write_file", { path: "later.txt", content: "Approved later", verify_command: "never execute" }, context);
  const rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  assert.equal(approval.args.verify_command, "never execute");
  await new Promise(resolve => setTimeout(resolve, 10100)); assert.equal(entry.controller.signal.aborted, false);
  assert.equal(existsSync(join(root, "later.txt")), false); decideApproval(approval.id, entry.run.id, false); await rejection;
});

test("The settings route saves the approval mode and rejects unknown modes", async () => {
  const { entry } = setup(); finishRun(entry.run.id, "completed"); entry.dispose();
  const body = { ...harnessSettings(), maxOutputTokens: 512, approvalMode: "auto" };
  assert.equal((await saveSettings(request(body))).status, 200); assert.equal(harnessSettings().approvalMode, "auto");
  assert.equal((await saveSettings(request({ ...body, approvalMode: "ask" }))).status, 200); assert.equal(harnessSettings().approvalMode, "ask");
  assert.equal((await saveSettings(request({ ...body, approvalMode: "unknown" }))).status, 400);
});
