import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { createConversation, closeDb, finishRun } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { executeTool } from "../lib/tools.ts";
import { pendingApprovals, decideApproval } from "../lib/toolApprovals.ts";
import { GET } from "../app/api/tool-approvals/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  // Approval semantics, not a deadline test: cold ARM cmdlets may take >30s.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 180 });
  const conv = createConversation("Auto mode"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { root: temp.path, entry, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}
async function pending(id) { for (let i = 0; i < 200; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }

test("Auto mode runs ordinary commands unattended but pauses a command that ends other processes", async () => {
  const { entry, conv, context } = setup();
  const plain = await executeTool("run_command", { command: process.platform === "win32" ? "Write-Output ok" : "echo ok" }, context);
  assert.equal(plain.result.exitCode, 0); assert.match(plain.result.stdout, /ok/); assert.equal(pendingApprovals(conv.id).length, 0);
  const action = executeTool("run_command", { command: "Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force" }, context);
  const rejection = assert.rejects(action, /Stopped|rejected/), approval = await pending(conv.id);
  assert.equal(approval.tool, "run_command"); assert.equal(approval.risk.kind, "process-termination"); assert.match(approval.risk.match, /^Stop-Process/);
  const fetched = await (await GET(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json();
  assert.equal(fetched.approvals[0].risk.kind, "process-termination", "The UI receives the reason for pausing.");
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(entry.controller.signal.aborted, true, "Rejecting a coding action stops the run, as in Ask mode.");
});

test("Auto mode also pauses a fused verification command that would delete outside the workspace, before the file is written", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("write_file", { path: "note.txt", content: "hello", verify_command: "Remove-Item -Recurse -Force $env:USERPROFILE\\Desktop\\old" }, context);
  const rejection = assert.rejects(action, /Stopped|rejected/), approval = await pending(conv.id);
  assert.equal(approval.risk.kind, "deletion-outside-workspace");
  assert.equal(existsSync(join(root, "note.txt")), false, "Nothing is written before the decision.");
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(existsSync(join(root, "note.txt")), false);
});

test("Auto mode does not pause in-workspace cleanup or a fused test command", async () => {
  const { root, conv, context } = setup();
  const written = await executeTool("write_file", { path: "note.txt", content: "hello", verify_command: process.platform === "win32" ? "Write-Output verified" : "echo verified" }, context);
  assert.equal(written.result.verification.exitCode, 0); assert.equal(pendingApprovals(conv.id).length, 0);
  // Give cold native Windows ARM cmdlet imports time; approval behavior is what this test asserts.
  const cleanup = await executeTool("run_command", { command: process.platform === "win32" ? "Remove-Item -Recurse -Force .\\nothing -ErrorAction SilentlyContinue; Write-Output done" : "rm -rf ./nothing; echo done", timeout_seconds: 60 }, context);
  assert.match(cleanup.result.stdout, /done/); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(existsSync(join(root, "note.txt")), true);
});
