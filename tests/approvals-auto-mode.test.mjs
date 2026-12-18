import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { createConversation, closeDb, finishRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { pendingApprovals, decideApproval, approveCodingAction } from "../lib/tools/toolApprovals.ts";
import { canStopAskingForApproval } from "../lib/tools/toolApprovalPolicy.ts";
import { readWorkspaceFile, editWorkspaceFile } from "../lib/tools/workspace.ts";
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

test("the observed host-task command waits for individual approval before any command executes", async () => {
  const { root, entry, conv, context } = setup();
  // The leading throw also prevents host mutations if this regression ever loses its approval check.
  const command = "throw 'Regression guard: never execute host task'; Register-ScheduledTask -TaskName 'stavspis-dev-server' -Action $action -Force; Start-ScheduledTask -TaskName 'stavspis-dev-server'";
  const action = executeTool("run_command", { command }, context);
  const rejection = assert.rejects(action, /Stopped|rejected/), approval = await pending(conv.id);
  assert.equal(approval.args.command, command);
  assert.equal(approval.risk.kind, "host-persistence");
  assert.match(approval.risk.reason, /background:true/);
  assert.equal(canStopAskingForApproval(approval), false);
  assert.throws(() => decideApproval(approval.id, entry.run.id, true, { stopAsking: true }), /individual approval/);
  assert.equal(pendingApprovals(conv.id).length, 1);
  assert.equal(existsSync(join(root, "host-task-created")), false);
  decideApproval(approval.id, entry.run.id, false); await rejection;
});

test("Ask mode cannot turn host-task or stdio-service approval into a blanket Auto grant", async () => {
  const { root, entry, conv, context } = setup();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  // Exercise approval only, not an actual OS command or MCP installation.
  for (const [tool, args] of [["run_command", { command: "schtasks /Run /TN demo" }],
    ["install_mcp_server", { command: "schtasks", args: ["/Run", "/TN", "demo"] }]]) {
    const action = approveCodingAction(tool, args, context, root), approval = await pending(conv.id);
    assert.equal(approval.risk.kind, "host-persistence");
    assert.equal(canStopAskingForApproval(approval), false);
    assert.throws(() => decideApproval(approval.id, entry.run.id, true, { stopAsking: true }), /individual approval/);
    decideApproval(approval.id, entry.run.id, true); await action;
    assert.equal(harnessSettings().approvalMode, "ask");
  }
});

test("script writes and fragmented edits inspect the actual post-image before writing it", async () => {
  const { root, entry, conv, context } = setup();
  const content = "Register-ScheduledTask -TaskName demo -Action $action\r\n";
  const action = executeTool("write_file", { path: "setup.ps1", content }, context), approval = await pending(conv.id);
  assert.equal(approval.risk.kind, "host-persistence"); assert.equal(existsSync(join(root, "setup.ps1")), false);
  decideApproval(approval.id, entry.run.id, true); await action; // Writing a script never executes it.
  await executeTool("edit_file", { path: "setup.ps1", old_text: "Register", new_text: "Get" }, context);
  assert.equal(pendingApprovals(conv.id).length, 0, "removing registration is safe");
  const safe = readWorkspaceFile("setup.ps1", root);
  const edit = executeTool("edit_file", { path: "setup.ps1", old_text: "Get", new_text: "Register" }, context), editApproval = await pending(conv.id);
  assert.equal(editApproval.risk.kind, "host-persistence"); assert.equal(editApproval.args.expected_hash, safe.sha256);
  assert.equal(readFileSync(join(root, "setup.ps1"), "utf8"), safe.content);
  decideApproval(editApproval.id, entry.run.id, true); await edit;
  assert.equal(readFileSync(join(root, "setup.ps1"), "utf8"), content);
  await executeTool("write_file", { path: "report.md", content }, context);
  await executeTool("write_file", { path: "test.mjs", content: "server.close(); child.kill();" }, context);
  assert.equal(pendingApprovals(conv.id).length, 0, "reports and owned process cleanup are not host registration");
});

test("line edits and existing extensionless hooks receive the same host-persistence review", async () => {
  const { root, entry, conv, context } = setup();
  writeFileSync(join(root, "hook"), "#!/bin/sh\ncrontab -l\n");
  const hash = readWorkspaceFile("hook", root).sha256;
  const action = executeTool("edit_file", { path: "hook", start_line: 2, end_line: 2, new_text: "crontab jobs.txt", expected_hash: hash }, context);
  const rejection = assert.rejects(action, /expired|changed|Stopped/), approval = await pending(conv.id);
  assert.equal(approval.risk.kind, "host-persistence");
  writeFileSync(join(root, "hook"), "#!/bin/sh\necho changed\n");
  assert.throws(() => decideApproval(approval.id, entry.run.id, true), /changed/);
  await rejection;
  assert.equal(readFileSync(join(root, "hook"), "utf8"), "#!/bin/sh\necho changed\n");
});

test("Auto script inspection pins the inspected version even when no approval is needed", async () => {
  const { root, context } = setup();
  writeFileSync(join(root, "safe.ps1"), "Write-Output 'safe'\n");
  const args = { path: "safe.ps1", old_text: "safe", new_text: "fine" };
  await approveCodingAction("edit_file", args, context, root);
  assert.equal(args.expected_hash, readWorkspaceFile("safe.ps1", root).sha256);
  writeFileSync(join(root, "safe.ps1"), "Register-ScheduledTask -TaskName safe\n");
  assert.throws(() => editWorkspaceFile(args.path, args.old_text, args.new_text, root, args.expected_hash), /changed/);
  assert.match(readFileSync(join(root, "safe.ps1"), "utf8"), /TaskName safe/);
});
