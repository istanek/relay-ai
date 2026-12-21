import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider, reply } from "./helpers.mjs";
import { closeDb, createConversation, finishRun, addMessage, listMessages, saveContract } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { approveCodingAction, decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { runChat } from "../lib/agent/llm.ts";
import { GET as getApprovals, POST as postApproval } from "../app/api/tool-approvals/route.ts";
import { canStopAskingForApproval } from "../lib/tools/toolApprovalPolicy.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup(commands = "disabled") {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  // Two approved real shells share this run. Cold ARM module imports can exceed
  // the generic fixture's minute; this suite checks consent, not task deadlines.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 180 });
  const bot = saveBot({ ...getBot("spark"), name: "Fixer test", computerAccess: { commands, readFolders: [] } });
  const conv = createConversation("Computer diagnosis", bot.id);
  return { temp, bot, conv, context: { conversationId: conv.id, workspace: temp.path, bot } };
}
function active(fixture) {
  const entry = beginRun(fixture.conv.id, fixture.temp.path, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { ...fixture, entry, context: { ...fixture.context, runId: entry.run.id, signal: entry.controller.signal } };
}
async function pending(id) {
  for (let i = 0; i < 200; i++) {
    const request = pendingApprovals(id)[0]; if (request) return request;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("No computer action approval appeared");
}

test("diagnostic mode offers and executes reads while rejecting direct bypass channels", async () => {
  const { temp, bot, conv, context } = setup();
  const names = availableTools(bot).map(tool => tool.function.name);
  assert.ok(names.includes("computer_info") && names.includes("read_file"));
  for (const name of ["run_command", "write_file", "verify_task", "dispatch_coding_worker", "mcp_call", "create_bot", "handoff_to_bot"]) assert.ok(!names.includes(name));
  const info = await executeTool("computer_info", {}, context);
  assert.equal(info.result.system.platform, process.platform);
  assert.equal(info.result.commands, "disabled");
  const attempts = [
    ["run_command", { command: "never execute" }],
    ["ensure_runtime", { runtime: "python" }],
    ["write_file", { path: "bypass.txt", content: "no", verify_command: "never execute" }],
    ["verify_task", {}],
    ["handoff_to_bot", { bot_id: "coder", reason: "bypass" }],
    ["dispatch_coding_worker", { title: "bypass", prompt: "bypass" }],
    ["mcp_call", { server: "external", tool: "execute", arguments: "{}" }],
    ["install_skill", { repository: "owner/repo", skill: "example" }],
  ];
  for (const [name, args] of attempts) await assert.rejects(executeTool(name, args, context), /computer access settings/);
  assert.equal(existsSync(join(temp.path, "bypass.txt")), false);
  assert.equal(pendingApprovals(conv.id).length, 0);
  // Automatic/internal calls cannot bypass by omitting a bot snapshot.
  await assert.rejects(executeTool("run_command", { command: "never execute" }, { ...context, bot: undefined }), /computer access settings/);
  await assert.rejects(approveCodingAction("verify_task", { checks: [{ target: "never execute" }] }, context, temp.path), /computer access settings/);
});

test("every repair command waits in Auto and a previous approval authorizes no later action", async () => {
  const { conv, entry, context } = active(setup("ask"));
  const command = process.platform === "win32" ? "Write-Output 'fixer-test-ok'" : "printf fixer-test-ok";
  for (let i = 0; i < 2; i++) {
    let finished = false;
    const action = executeTool("run_command", { command }, context).then(result => { finished = true; return result; });
    const request = await pending(conv.id);
    assert.equal(finished, false); assert.equal(request.args.command, command);
    decideApproval(request.id, entry.run.id, true);
    const result = await action;
    assert.equal(result.result.exitCode, 0, JSON.stringify(result.result));
    assert.match(result.result.stdout, /fixer-test-ok/);
    assert.throws(() => decideApproval(request.id, entry.run.id, true), /expired/);
  }
  await assert.rejects(executeTool("run_command", { command, background: true }, context), /foreground/);
});

test("Fixer explains its per-command consent and rejects stop-asking without changing the global mode", async () => {
  const { conv, entry, context } = active(setup("ask"));
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const action = executeTool("run_command", { command: process.platform === "win32" ? "Write-Output fixer-approved" : "printf fixer-approved" }, context);
  const request = await pending(conv.id);
  try {
    assert.match(request.requiredReason ?? "", /computer access settings.*every.*Auto/);
    assert.equal(canStopAskingForApproval(request), false);
    const data = await (await getApprovals(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json();
    assert.equal(data.approvals[0].requiredReason, request.requiredReason, "The card receives the actual reason even without a command risk.");
    const post = stopAsking => postApproval(new Request("http://localhost/api/tool-approvals", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: request.id, runId: entry.run.id, approved: true, stopAsking }) }));
    const refused = await post(true);
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /individual approval/);
    assert.equal(harnessSettings().approvalMode, "ask", "A misleading old card must not change approvals for other bots.");
    assert.equal(pendingApprovals(conv.id)[0].id, request.id, "The user can still approve this exact action once.");
    assert.equal((await post(false)).status, 200);
    assert.match((await action).result.stdout, /fixer-approved/);
  } finally { stopRun(entry.run.id); await action.catch(() => {}); }
});

test("runtime installation also waits in Auto and rejection installs nothing", async () => {
  const { temp, conv, entry, context } = active(setup("ask"));
  const action = executeTool("ensure_runtime", { runtime: "python" }, context);
  const rejected = assert.rejects(action, /Stopped|rejected/), request = await pending(conv.id);
  assert.equal(request.tool, "ensure_runtime"); assert.ok(request.args.plan);
  assert.match(request.requiredReason, /installation.*Auto/);
  assert.equal(canStopAskingForApproval(request), false);
  assert.equal(existsSync(join(temp.path, ".venv")), false);
  decideApproval(request.id, entry.run.id, false); await rejected;
  assert.equal(existsSync(join(temp.path, ".venv")), false);
});

test("revoking command access invalidates a pending approval and stale snapshots", async () => {
  const { bot, conv, entry, context } = active(setup("ask"));
  const action = executeTool("run_command", { command: "never execute" }, context);
  const rejected = assert.rejects(action, /Stopped|changed|approval|expired/), request = await pending(conv.id);
  saveBot({ ...bot, computerAccess: { commands: "disabled", readFolders: [] } });
  assert.throws(() => decideApproval(request.id, entry.run.id, true), /changed|expired/);
  await rejected;
  await assert.rejects(executeTool("computer_info", {}, { ...context, signal: undefined }), /Computer access changed/);
});

test("additional reads require current grants even with a saved earlier folder index", async () => {
  const fixture = setup(), folder = join(fixture.temp.path, "logs"); mkdirSync(folder); writeFileSync(join(folder, "error.log"), "Example error");
  const bot = saveBot({ ...fixture.bot, computerAccess: { commands: "disabled", readFolders: [folder] } });
  const context = { ...fixture.context, bot };
  assert.match((await executeTool("computer_files", { folder: 0, action: "read", path: "error.log" }, context)).result.content, /Example error/);
  saveBot({ ...bot, computerAccess: { commands: "disabled", readFolders: [] } });
  await assert.rejects(executeTool("computer_files", { folder: 0, action: "read", path: "error.log" }, context), /Computer access changed/);
});

test("snapshot-less internal reads cannot retain a grant revoked between dispatch and execution", async () => {
  const fixture = setup(), folder = join(fixture.temp.path, "logs"); mkdirSync(folder); writeFileSync(join(folder, "error.log"), "Do not read after revocation");
  const bot = saveBot({ ...fixture.bot, computerAccess: { commands: "disabled", readFolders: [folder] } });
  const action = executeTool("computer_files", { folder: 0, action: "read", path: "error.log" }, { ...fixture.context, bot: undefined });
  saveBot({ ...bot, computerAccess: { commands: "disabled", readFolders: [] } });
  await assert.rejects(action, /Computer access changed/);
});

test("a diagnostic chat finishes without discovering workspace test scripts or replaying saved commands", async () => {
  const { temp, bot, conv } = setup();
  writeFileSync(join(temp.path, "package.json"), JSON.stringify({ scripts: { test: "never execute" } }));
  // A prior conversation contract must not grant a new protected profile execution access.
  saveContract(conv.id, { objective: "Earlier task", scope: [], constraints: [], acceptance: [], checks: [{ kind: "command", target: "never execute", description: "Old command" }], decisions: [], risks: [], proposedBy: "agent" });
  let calls = 0;
  const provider = await fakeProvider((_body, response) => reply(response, ++calls === 1
    ? { calls: [{ name: "computer_info", args: {} }] } : { content: "System diagnostics collected. No repairs were performed." }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  addMessage(conv.id, "user", "Show this computer's architecture. Do not change anything.");
  const result = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, bot });
  assert.equal(result.status, "completed");
  assert.equal(calls, 2);
  const executed = listMessages(conv.id).filter(row => row.role === "tool").map(row => row.name);
  assert.deepEqual(executed, ["computer_info"]);
});

test("protection turned on during a run ends it once instead of asking again for a refused verification", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 180 });
  const bot = saveBot({ ...getBot("spark"), name: "Unprotected at start" });
  const conv = createConversation("Install a project", bot.id);
  saveContract(conv.id, { objective: "Install the project", scope: [], constraints: [], acceptance: [],
    checks: [{ kind: "command", target: "never execute", description: "Project lists its environments" }], decisions: [], risks: [], proposedBy: "agent" });
  let calls = 0;
  const provider = await fakeProvider((_body, response) => {
    // The user enables protected computer access in Bot settings while the run is working.
    if (++calls === 1) saveBot({ ...bot, computerAccess: { commands: "ask", readFolders: [] } });
    reply(response, { content: "The install was interrupted; the environment is incomplete." });
  });
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  addMessage(conv.id, "user", "Install it for me.");
  const result = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, bot });
  assert.equal(result.status, "needs_review");
  assert.match(result.reason, /computer access changed/);
  assert.equal(calls, 1);
  assert.deepEqual(listMessages(conv.id).filter(row => row.role === "tool").map(row => row.name), []);
});
