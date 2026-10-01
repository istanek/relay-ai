import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeTool, tools } from "../lib/tools.ts";
import { executeRun } from "../lib/execution.ts";
import { runChat } from "../lib/llm.ts";
import { classifyFailure } from "../lib/failures.ts";
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter, runToolOperation, waitForWorkspaceWriter } from "../lib/toolOperations.ts";
import { stopBackgroundCommands } from "../lib/backgroundCommands.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { decideApproval, pendingApprovals } from "../lib/toolApprovals.ts";
import { INTERRUPTED_BY_USER, interruptStep, queueMessage } from "../lib/steering.ts";

/*
 * Tool robustness from the owner's real runs (2026-09-25): small models send "" for a default, two chats met at
 * the workspace writer and one retried until the loop guard ended it, and a dev server could only run in the
 * foreground until its timeout. Each part runs through executeTool, and the run-level parts through the loop.
 */
const windows = process.platform === "win32";
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.sparkSteering;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const sleep = ms => new Promise(done => setTimeout(done, ms));
const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };
async function until(check, description, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await sleep(25);
  assert.ok(check(), description);
}
/** The temp folder can stay busy for a moment while a stopped launcher closes its handles. */
async function removeLater(dir) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try { dir.cleanup(); return; }
    catch (error) { if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code) || Date.now() >= deadline) throw error; await sleep(50); }
  }
}
function setup(url = "http://127.0.0.1:1/v1") {
  const temp = tempWorkspace(); cleanups.push(() => removeLater(temp));
  useProvider(url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  return temp.path;
}
function running(root, title = "Robustness") {
  const conv = createConversation(title), entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(async () => {
    await stopBackgroundCommands(entry.run.id);
    if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped");
    releaseWorkspaceWriter(entry.run.id); entry.dispose();
  });
  return { conv, entry, context: { conversationId: conv.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal } };
}
async function pending(conversationId) {
  for (let i = 0; i < 400; i++) { const found = pendingApprovals(conversationId)[0]; if (found) return found; await sleep(5); }
  throw new Error("No approval was requested.");
}

// --- (a) empty strings from small models -------------------------------------------------------------------

test("an empty path lists or searches the workspace root, but a path that names what to read is never guessed", async () => {
  const root = setup();
  writeFileSync(join(root, "notes.txt"), "alpha\nbeta");
  const { context } = running(root);
  const listed = await executeTool("list_files", { path: "" }, context);
  assert.deepEqual(listed.result.entries.map(entry => entry.path), (await executeTool("list_files", {}, context)).result.entries.map(entry => entry.path));
  assert.ok(listed.result.entries.some(entry => entry.path === "notes.txt"));
  assert.deepEqual((await executeTool("list_files", { path: "  ", depth: 1 }, context)).result.entries, (await executeTool("list_files", { depth: 1 }, context)).result.entries);
  assert.equal((await executeTool("search_files", { query: "beta", path: "" }, context)).result.matches[0].path, "notes.txt");
  await assert.rejects(executeTool("read_file", { path: "" }, context), /read_file\.path must be a string of the allowed length/);
  await assert.rejects(executeTool("write_file", { path: "", content: "x" }, context), /write_file\.path must be a string/);
});

test("a contract check with an empty target is dropped with a note instead of rejecting the whole contract", async () => {
  const root = setup();
  const { conv, context } = running(root);
  const contract = { objective: "Ship the page", scope: ["index.html"], constraints: [], acceptance: ["The page exists"], decisions: [], risks: [],
    checks: [{ kind: "command", target: "", description: "Builds" }, { kind: "file_exists", target: "index.html", description: "Page exists" }, { kind: "source_url", target: "   ", description: "Cited" }] };
  const result = await executeTool("set_task_contract", contract, context);
  assert.deepEqual(result.result.contract.checks.map(check => check.target), ["index.html"]);
  assert.match(result.result.note, /^2 checks without a target dropped; give a check a target to keep it\.$/);
  assert.equal(result.detail, "1 acceptance checks proposed; 2 checks without a target dropped");
  assert.deepEqual(getAgentState(conv.id).contract.checks.map(check => check.target), ["index.html"]);
  const clean = await executeTool("set_task_contract", { ...contract, checks: [contract.checks[1]] }, context);
  assert.equal(clean.result.note, undefined, "a contract with no empty target says nothing extra");
  await assert.rejects(executeTool("set_task_contract", { ...contract, checks: [{ kind: "command", description: "No target at all" }] }, context), /target is required/);
});

// --- (b) one writer per workspace, and the second chat waits ---------------------------------------------------

function twoChats(root) {
  const holder = running(root, "Holder chat"), waiter = running(root, "Waiting chat");
  return { holder, waiter };
}

test("a second chat waits for the workspace writer, shows the wait with the holding chat's name, and writes once it is free", async () => {
  const root = setup();
  const { holder, waiter } = twoChats(root);
  await executeTool("write_file", { path: "first.txt", content: "first" }, holder.context);
  const details = [], started = Date.now();
  const write = executeTool("write_file", { path: "second.txt", content: "second" }, { ...waiter.context, progress: detail => details.push(detail) });
  await sleep(1300);
  assert.equal(existsSync(join(root, "second.txt")), false, "nothing is written while the other chat holds the workspace");
  finishRun(holder.entry.run.id, "completed"); releaseWorkspaceWriter(holder.entry.run.id);
  const written = await write;
  assert.equal(written.result.path, "second.txt"); assert.equal(readFileSync(join(root, "second.txt"), "utf8"), "second");
  assert.ok(Date.now() - started >= 1300);
  assert.match(details[0], /^Waiting for “Holder chat” to finish changing files in this workspace · 0 s$/);
  assert.ok(details.length >= 2, "the wait line is renewed about every second");
});

test("after the bounded wait the action fails as workspace_busy: no chat title for the model, and an instruction not to repeat it", async () => {
  const root = setup();
  process.env.AGENT_WRITER_WAIT_MS = "1200";
  const { holder, waiter } = twoChats(root);
  await executeTool("write_file", { path: "first.txt", content: "first" }, holder.context);
  const started = Date.now();
  let message = "";
  await assert.rejects(executeTool("write_file", { path: "second.txt", content: "second" }, waiter.context), error => { message = error.message; return true; });
  assert.ok(Date.now() - started >= 1200, "it waited first");
  assert.match(message, /^Workspace busy: another chat was still changing files in this workspace after a 1 s wait, so this action was not run\. Do not repeat it right away/);
  assert.doesNotMatch(message, /Holder chat/, "another chat's title never reaches this chat's model");
  const failure = classifyFailure(message);
  assert.equal(failure.class, "workspace_busy"); assert.match(failure.recovery, /^Do not repeat this action right away/);
  assert.equal(existsSync(join(root, "second.txt")), false);
  assert.deepEqual(operationsForRun(waiter.entry.run.id), [], "no operation was recorded for the action that never ran");
  // Near the end of a run the wait is shorter, so the closing answer keeps its time.
  delete process.env.AGENT_WRITER_WAIT_MS;
  const short = Date.now();
  await assert.rejects(executeTool("write_file", { path: "second.txt", content: "second" }, { ...waiter.context, waitUntil: Date.now() + 300 }), /^WorkspaceBusyError: Workspace busy: another chat was still changing files/);
  assert.ok(Date.now() - short < 2000, "the run's own deadline bounds the wait");
});

test("a finished run that keeps the writer for an unknown outcome fails the other chat at once; waiting would not resolve it", async () => {
  const root = setup();
  const { holder, waiter } = twoChats(root);
  await assert.rejects(runToolOperation("run_command", { command: "uncertain" }, holder.entry.run.id, root, async () => { throw new Error("connection lost after dispatch"); }), /connection lost/);
  finishRun(holder.entry.run.id, "failed");
  const started = Date.now();
  await assert.rejects(waitForWorkspaceWriter(waiter.entry.run.id, root, waiter.entry.controller.signal), error => {
    assert.match(error.message, /^Workspace busy: another chat reserved this workspace because one of its actions has an unknown outcome/);
    assert.equal(classifyFailure(String(error)).class, "workspace_busy", "also classified from the error's full text");
    return true;
  });
  assert.ok(Date.now() - started < 1000);
  assert.throws(() => acquireWorkspaceWriter(waiter.entry.run.id, root), /reserved/);
});

test("Stop ends the wait for the writer at once", async () => {
  const root = setup();
  const { holder, waiter } = twoChats(root);
  await executeTool("write_file", { path: "first.txt", content: "first" }, holder.context);
  const write = executeTool("write_file", { path: "second.txt", content: "second" }, waiter.context);
  await sleep(300);
  const stopped = Date.now();
  stopRun(waiter.entry.run.id);
  await assert.rejects(write, /Stopped by the user/);
  assert.ok(Date.now() - stopped < 500);
  assert.equal(classifyFailure("Stopped by the user.").class, "cancelled");
});

test("Send now ends the wait for the writer: the call is interrupted, the wait showed in its row, and the next request carries the message", async () => {
  let waiter;
  const root = setup();
  const provider = await fakeProvider((_body, response, count) => {
    if (count === 1) {
      setTimeout(() => { queueMessage(waiter.conv.id, waiter.entry.run.id, "Nech to být, jen shrň stav."); interruptStep(waiter.conv.id, waiter.entry.run.id); }, 1500);
      return reply(response, { calls: [{ name: "write_file", args: { path: "second.txt", content: "second" } }] });
    }
    reply(response, { content: "Shrnutí: nic se nezapsalo." });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: root, SPARK_AGENT_HOME: join(root, "agent"), AGENT_WRITER_WAIT_MS: "30000" });
  const holder = running(root, "Holder chat");
  waiter = running(root, "Waiting chat");
  await executeTool("write_file", { path: "first.txt", content: "first" }, holder.context);
  addMessage(waiter.conv.id, "user", "Zapiš druhý soubor.", { runId: waiter.entry.run.id });
  const events = [], started = Date.now();
  const outcome = await runChat(waiter.conv.id, event => events.push(event), { endpoint: "test", model: "test-model", workspace: root, runId: waiter.entry.run.id, signal: waiter.entry.controller.signal });
  assert.equal(outcome.status, "completed"); assert.ok(Date.now() - started < 15000, "the 30-second wait was cut short");
  const row = listMessages(waiter.conv.id).find(message => message.role === "tool");
  assert.equal(row.state, "stopped"); assert.ok(row.content.includes(INTERRUPTED_BY_USER));
  assert.ok(events.some(event => event.type === "stage" && event.state === "active" && /^Waiting for “Holder chat” to finish/.test(event.detail ?? "")), "the tool row showed the wait");
  assert.equal(provider.requests[1].messages.filter(message => message.role !== "system").at(-1).content, "Nech to být, jen shrň stav.");
  assert.equal(existsSync(join(root, "second.txt")), false);
});

// --- (c) background commands -----------------------------------------------------------------------------------

const quote = text => windows ? `'${text.replaceAll("'", "''")}'` : `'${text.replaceAll("'", "'\\''")}'`;
const node = script => `${windows ? "& " : ""}${quote(process.execPath)} ${quote(script)}`;
/** A server stand-in: it starts a grandchild that beats into beat.txt, then says it listens. Detached on Windows,
 * where the job holds it anyway; elsewhere it stays in the command's process group (docs/COMMAND-LIFETIME.md). */
function serverFixture(root) {
  const script = join(root, "server.cjs");
  writeFileSync(script, `const fs = require("node:fs");
fs.writeFileSync("server.pid", String(process.pid));
const grand = require("node:child_process").spawn(process.execPath, ["-e", "require('node:fs').writeFileSync('grand.pid', String(process.pid)); setInterval(() => require('node:fs').appendFileSync('beat.txt', 'x'), 50)"], { detached: ${windows}, stdio: "ignore", windowsHide: true });
grand.unref();
const ready = setInterval(() => { if (fs.existsSync("grand.pid")) { clearInterval(ready); console.log("listening on port 4321"); } }, 20);
setInterval(() => {}, 1000);`);
  return node(script);
}
const pids = root => ["server.pid", "grand.pid"].map(name => Number(readFileSync(join(root, name), "utf8")));
const beats = root => existsSync(join(root, "beat.txt")) ? statSync(join(root, "beat.txt")).size : 0;
async function stillBeating(root, expected) {
  const before = beats(root);
  await sleep(600);
  return expected ? beats(root) > before : beats(root) === before;
}

test("a background command returns its pid and first output, keeps running through the run and dies with its whole tree when the run ends", { timeout: 90000 }, async () => {
  let root, aliveDuringRun = false;
  const provider = await fakeProvider(async (_body, response, count) => {
    if (count === 1) return reply(response, { calls: [{ name: "run_command", args: { command: serverFixture(root), background: true } }] });
    aliveDuringRun = pids(root).every(pid => !gone(pid)) && await stillBeating(root, true);
    reply(response, { content: "The server is running and answered." });
  });
  cleanups.push(() => provider.close());
  root = setup(provider.url);
  const conv = createConversation("Dev server"), entry = beginRun(conv.id, root, "test", "test-model");
  addMessage(conv.id, "user", "Start the dev server and check it.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const row = listMessages(conv.id).find(message => message.role === "tool" && message.name === "run_command");
  const result = JSON.parse(row.content);
  assert.equal(row.state, "done", "a process left running is a started command, not a failed one");
  assert.equal(result.running, true); assert.equal(result.background, true); assert.equal(result.exitCode, null);
  assert.equal(typeof result.pid, "number"); assert.match(result.stdout, /listening on port 4321/);
  assert.ok(result.ms < 9000, `the call came back at the ready line, not at the ten-second bound (${result.ms} ms)`);
  assert.match(row.detail, /running in the background \(pid \d+\)$/);
  assert.equal(aliveDuringRun, true, "the server and its grandchild ran while the agent still worked");
  for (const pid of pids(root)) await until(() => gone(pid), "the run's end stopped the server and its detached grandchild");
  assert.equal(await stillBeating(root, false), true);
  const operations = operationsForRun(entry.run.id);
  assert.equal(operations.length, 1); assert.equal(operations[0].state, "completed"); assert.match(operations[0].detail, /stopped when its run ended/);
  const receipt = JSON.parse(getRun(entry.run.id).receipt);
  assert.deepEqual(receipt.operations.map(operation => operation.state), ["completed"], "the receipt was written after the process was stopped");
  assert.equal(receipt.commands[0].background, true);
  const next = beginRun(createConversation("Next").id, root, "test", "test-model");
  cleanups.push(() => { finishRun(next.run.id, "stopped"); releaseWorkspaceWriter(next.run.id); next.dispose(); });
  assert.doesNotThrow(() => acquireWorkspaceWriter(next.run.id, root), "the finished run released the workspace");
});

test("background commands get the && rewrite, report an early exit like any command, and answer a repeat with the running copy", { timeout: 60000 }, async () => {
  const root = setup();
  const { entry, context } = running(root);
  const ready = windows ? "Write-Output first && Write-Output 'listening on port 4321'; Start-Sleep -Seconds 60" : "echo first && echo 'listening on port 4321'; sleep 60";
  const started = await executeTool("run_command", { command: ready, background: true }, context);
  assert.equal(started.result.running, true); assert.match(started.result.stdout, /first[\s\S]*listening on port 4321/);
  assert.equal(typeof started.holdOperation, "function");
  const again = await executeTool("run_command", { command: ready, background: true }, context);
  assert.equal(again.result.alreadyRunning, true); assert.equal(again.result.pid, started.result.pid);
  assert.match(again.detail, /already running in the background/);
  assert.equal(operationsForRun(entry.run.id).length, 1, "the repeat started nothing");
  const failing = windows ? "cmd /c exit 3 && Write-Output never" : "sh -c 'exit 3' && echo never";
  const exited = await executeTool("run_command", { command: failing, background: true }, context);
  assert.equal(exited.result.running, false); assert.notEqual(exited.result.exitCode, 0); assert.doesNotMatch(exited.result.stdout, /never/);
  assert.equal(exited.holdOperation, undefined); assert.match(exited.detail, /exited \(\d+\) before it was left running/);
  await assert.rejects(executeTool("run_command", { command: ready, background: "yes" }, context), /run_command\.background must be true or false; received a string/);
  await stopBackgroundCommands(entry.run.id);
  assert.deepEqual(operationsForRun(entry.run.id).map(operation => operation.state), ["completed", "completed"]);
  assert.equal(releaseWorkspaceWriter(entry.run.id), true);
});

test("background commands pass the same approvals as foreground ones: Ask mode asks first, Auto mode pauses one that ends other processes", { timeout: 60000 }, async () => {
  const root = setup();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const asked = running(root, "Ask mode");
  const command = windows ? "Set-Content -Path ran.txt -Value yes; Write-Output 'listening on port 4321'; Start-Sleep -Seconds 60" : "echo yes > ran.txt; echo 'listening on port 4321'; sleep 60";
  const action = executeTool("run_command", { command, background: true }, asked.context);
  const approval = await pending(asked.conv.id);
  assert.equal(approval.tool, "run_command"); assert.equal(approval.args.background, true); assert.equal(approval.args.command, command);
  await sleep(300);
  assert.equal(existsSync(join(root, "ran.txt")), false, "nothing runs before the decision");
  decideApproval(approval.id, asked.entry.run.id, true);
  assert.equal((await action).result.running, true);
  assert.equal(existsSync(join(root, "ran.txt")), true);
  await stopBackgroundCommands(asked.entry.run.id);
  finishRun(asked.entry.run.id, "completed"); assert.equal(releaseWorkspaceWriter(asked.entry.run.id), true);

  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const auto = running(root, "Auto mode");
  const risky = "Get-Process spark-none -ErrorAction SilentlyContinue | Stop-Process -Force; Set-Content -Path risky.txt -Value yes; Start-Sleep -Seconds 60";
  const rejection = assert.rejects(executeTool("run_command", { command: risky, background: true }, auto.context), /Stopped|rejected/);
  const paused = await pending(auto.conv.id);
  assert.equal(paused.risk.kind, "process-termination"); assert.equal(paused.args.background, true);
  decideApproval(paused.id, auto.entry.run.id, false); await rejection;
  assert.equal(existsSync(join(root, "risky.txt")), false);
  assert.deepEqual(operationsForRun(auto.entry.run.id), [], "a rejected background command never started");
});

test("a background process never outlives the app, even one killed without a chance to clean up", { timeout: 90000 }, async () => {
  const dir = tempWorkspace(); cleanups.push(() => removeLater(dir));
  const fixture = join(dir.path, "owner.mjs"), repo = pathToFileURL(resolve(".")).href + "/";
  writeFileSync(fixture, `import { join } from "node:path";
const root = ${JSON.stringify(dir.path)};
const { useProvider } = await import(${JSON.stringify(repo + "tests/helpers.mjs")});
useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: root, SPARK_AGENT_HOME: join(root, "agent") });
const { createConversation } = await import(${JSON.stringify(repo + "lib/db.ts")});
const { beginRun } = await import(${JSON.stringify(repo + "lib/runs.ts")});
const { executeTool } = await import(${JSON.stringify(repo + "lib/tools.ts")});
const conv = createConversation("Owner"), entry = beginRun(conv.id, root, "test", "test-model");
const started = await executeTool("run_command", { command: ${JSON.stringify(serverFixture(dir.path))}, background: true }, { conversationId: conv.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal });
console.log(JSON.stringify({ running: started.result.running, pid: started.result.pid }));
process.stdin.on("end", () => process.exit(0)); process.stdin.resume();`);
  const owner = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", "./tests/register.mjs", fixture], { cwd: resolve("."), windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, SPARK_CHAT_DB: ":memory:" } });
  const closed = new Promise(done => owner.once("close", done));
  cleanups.push(async () => { owner.kill(); await closed; });
  let stdout = "", stderr = "";
  owner.stdout.on("data", data => { stdout += data; }); owner.stderr.on("data", data => { stderr += data; });
  const line = () => stdout.split("\n").find(text => text.includes("\"running\""));
  await until(() => Boolean(line()), "the owner started its background command", 60000).catch(error => { throw new Error(`${error.message}\n${stderr}`); });
  assert.equal(JSON.parse(line()).running, true);
  await until(() => existsSync(join(dir.path, "grand.pid")), "the grandchild started");
  const tree = pids(dir.path);
  assert.equal(await stillBeating(dir.path, true), true);
  // Windows: killed outright, no exit handler runs; the job dies with the launcher's closed pipe. Elsewhere the
  // app's exit hook is what ends the process group, so the owner exits normally there.
  if (windows) owner.kill(); else owner.stdin.end();
  await closed;
  for (const pid of tree) await until(() => gone(pid), "the background tree ended with its app");
  assert.equal(await stillBeating(dir.path, false), true);
});

test("run_command describes background in one sentence, with a plain boolean the llama.cpp projection keeps", () => {
  const command = tools.find(tool => tool.function.name === "run_command").function;
  assert.deepEqual(command.parameters.properties.background, { type: "boolean" });
  assert.match(command.description, /\. background keeps a server or watcher running until this run ends and returns its pid and first output\.$/);
});
