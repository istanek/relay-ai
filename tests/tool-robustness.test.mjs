import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getAgentState, getRun, listMessages } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeTool, tools } from "../lib/tools.ts";
import { executeRun } from "../lib/execution.ts";
import { runChat } from "../lib/llm.ts";
import { classifyFailure } from "../lib/failures.ts";
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter, runToolOperation, waitForWorkspaceWriter } from "../lib/toolOperations.ts";
import { BACKGROUND_PER_RUN, startBackgroundCommand, stopBackgroundCommands } from "../lib/backgroundCommands.ts";
import { RunProgress } from "../lib/runProgress.ts";
import { buildReceipt } from "../lib/receipts.ts";
import { runWorkspaceCommand } from "../lib/workspace.ts";
import { plainStderr } from "../lib/windowsJob.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { decideApproval, pendingApprovals } from "../lib/toolApprovals.ts";
import { INTERRUPTED_BY_USER, interruptStep, queueMessage } from "../lib/steering.ts";
import { recordedCommandOutcomes } from "../lib/codingWorkerEvidence.ts";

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

/** A background launch may return before PowerShell imports its first cmdlet.
 * Collect incremental output from the same process, with a bounded wait. */
async function backgroundUntil(reply, args, context, ready) {
  const pid = reply.result.pid, deadline = Date.now() + 60000;
  let stdout = reply.result.stdout, stderr = reply.result.stderr;
  while (!ready({ ...reply.result, stdout, stderr }) && reply.result.running && Date.now() < deadline) {
    reply = await executeTool("run_command", args, context);
    assert.equal(reply.result.poll, true, "waiting must poll the existing process");
    if (pid !== null) assert.equal(reply.result.pid, pid);
    stdout += reply.result.stdout; stderr += reply.result.stderr;
  }
  assert.ok(ready({ ...reply.result, stdout, stderr }), "background fixture did not reach its expected state");
  return { ...reply, result: { ...reply.result, stdout, stderr } };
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

test("an empty check target rejects the whole contract without silently shifting requirement indexes", async () => {
  const root = setup();
  const { conv, context } = running(root);
  const contract = { objective: "Ship the page", scope: ["index.html"], constraints: [], acceptance: ["The page exists"], decisions: [], risks: [],
    checks: [{ kind: "command", target: "", description: "Builds" }, { kind: "file_exists", target: "index.html", description: "Page exists" }, { kind: "source_url", target: "   ", description: "Cited" }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [1] }] };
  await assert.rejects(executeTool("set_task_contract", contract, context), /checks(?:\.0|\[0?\])\.target/);
  assert.equal(getAgentState(conv.id).contract, null);
  assert.equal(contract.checks.length, 3, "Rejected input retains the original check indexes");
  const clean = await executeTool("set_task_contract", { ...contract, checks: [contract.checks[1]], coverage: [{ ...contract.coverage[0], checkIndexes: [0] }] }, context);
  assert.equal(clean.result.saved, true);
  assert.equal(clean.result.requirements, 1);
  assert.equal(clean.result.checks, 1);
  assert.deepEqual(getAgentState(conv.id).contract.checks.map(check => check.target), ["index.html"]);
  assert.deepEqual(getAgentState(conv.id).contract.coverage[0].checkIndexes, [0]);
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
  acquireWorkspaceWriter(holder.entry.run.id, root); // Explicit active-effect reservation; the completed write itself releases its lease.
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

test("while the other chat is in its first run, still \"New chat\", the waiting line names it by the start of its first message", async () => {
  const root = setup();
  process.env.AGENT_WRITER_WAIT_MS = "300";
  const request = "Build the landing page for the spring campaign, with a hero image and three feature cards.";
  const holder = running(root, "New chat"), waiter = running(root, "Waiting chat");
  addMessage(holder.conv.id, "user", request, { runId: holder.entry.run.id });
  await executeTool("write_file", { path: "first.txt", content: "first" }, holder.context);
  acquireWorkspaceWriter(holder.entry.run.id, root); // Explicit active-effect reservation; the completed write itself releases its lease.
  const details = [], line = "Waiting for “Build the landing page for the spring campaign, with a hero…” to finish changing files in this workspace · 0 s";
  await assert.rejects(executeTool("write_file", { path: "second.txt", content: "second" }, { ...waiter.context, progress: detail => details.push(detail) }), /Workspace busy: another chat/);
  assert.equal(details[0], line);
  // A chat without a message to name it by is "another chat", never "New chat".
  const nameless = running(root, "New chat");
  await assert.rejects(executeTool("write_file", { path: "third.txt", content: "third" }, { ...nameless.context, progress: detail => details.push(detail) }), /Workspace busy/);
  assert.equal(details.at(-1), line, "the holder is still the first chat");
  finishRun(holder.entry.run.id, "completed"); releaseWorkspaceWriter(holder.entry.run.id);
  await executeTool("write_file", { path: "third.txt", content: "third" }, nameless.context);
  acquireWorkspaceWriter(nameless.entry.run.id, root); // The next active effect owns the writer while its run remains live.
  const late = [];
  await assert.rejects(executeTool("write_file", { path: "fourth.txt", content: "fourth" }, { ...waiter.context, progress: detail => late.push(detail) }), /Workspace busy/);
  assert.equal(late[0], "Waiting for another chat to finish changing files in this workspace · 0 s");
});

test("after the bounded wait the action fails as workspace_busy: no chat title for the model, and an instruction not to repeat it", async () => {
  const root = setup();
  process.env.AGENT_WRITER_WAIT_MS = "1200";
  const { holder, waiter } = twoChats(root);
  await executeTool("write_file", { path: "first.txt", content: "first" }, holder.context);
  acquireWorkspaceWriter(holder.entry.run.id, root); // Explicit active-effect reservation; the completed write itself releases its lease.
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
  acquireWorkspaceWriter(holder.entry.run.id, root); // Explicit active-effect reservation; the completed write itself releases its lease.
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
  acquireWorkspaceWriter(holder.entry.run.id, root); // Explicit active-effect reservation; the completed write itself releases its lease.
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

test("owned background stop releases a real HTTP server, allows restart and preserves another run's server", { timeout: 90000 }, async () => {
  const root = setup(), otherDir = tempWorkspace(); cleanups.push(() => removeLater(otherDir));
  const first = running(root), other = running(otherDir.path);
  const script = dir => {
    const path = join(dir, "http-server.cjs");
    writeFileSync(path, `const http = require('node:http'), fs = require('node:fs');
const server = http.createServer((_q,r)=>r.end('owned-server'));
server.listen(0,'127.0.0.1',()=>{ fs.writeFileSync('ready.json',JSON.stringify({port:server.address().port,pid:process.pid})); console.log('ready on port '+server.address().port); });`);
    return node(path);
  };
  const command = script(root), otherCommand = script(otherDir.path);
  const start = async (command, owner, dir) => {
    const args = { command, background: true };
    const value = await executeTool("run_command", args, owner.context);
    await backgroundUntil(value, args, owner.context, result => /ready on port/.test(result.stdout));
    const info = JSON.parse(readFileSync(join(dir, "ready.json"), "utf8"));
    assert.equal(await (await fetch(`http://127.0.0.1:${info.port}`, { signal: AbortSignal.timeout(3000) })).text(), "owned-server");
    return info;
  };
  const firstServer = await start(command, first, root), otherServer = await start(otherCommand, other, otherDir.path);
  await assert.rejects(executeTool("run_command", { command, background: true, stop: true }, other.context), /belongs to this run/);
  const stopped = await executeTool("run_command", { command, background: true, stop: true }, first.context);
  assert.equal(stopped.result.stopped, true); assert.equal(stopped.result.running, false);
  assert.equal(stopped.result.cancelled, false); assert.equal(stopped.result.action, "stop");
  assert.equal(stopped.result.terminationProof.empty, true);
  await until(() => gone(firstServer.pid), "the owned server actually exited");
  await assert.rejects(fetch(`http://127.0.0.1:${firstServer.port}`, { signal: AbortSignal.timeout(3000) }));
  assert.equal(await (await fetch(`http://127.0.0.1:${otherServer.port}`)).text(), "owned-server", "another run is untouched");
  assert.equal(getRun(first.entry.run.id).status, "running", "server stop does not stop the task");
  assert.equal(first.entry.controller.signal.aborted, false);
  const ops = operationsForRun(first.entry.run.id);
  assert.equal(ops.length, 1); assert.equal(ops[0].state, "completed");
  assert.match(ops[0].detail, /stopped explicitly by its owning run/);
  const stoppedAgain = await executeTool("run_command", { command, background: true, stop: true }, first.context);
  assert.equal(stoppedAgain.result.stopped, true); assert.equal(operationsForRun(first.entry.run.id).length, 1);
  const restarted = await start(command, first, root);
  assert.notEqual(restarted.pid, firstServer.pid);
  assert.equal(operationsForRun(first.entry.run.id).length, 2, "only the explicit restart executes a new command");
  const row = addMessage(first.conv.id, "tool", JSON.stringify(stopped.result), { runId: first.entry.run.id, name: "run_command", state: "done" });
  assert.equal(recordedCommandOutcomes([row], first.entry.run.id).total, 0, "stop success is not a successful shell/check execution");
  assert.equal(buildReceipt(first.entry.run.id).commands.length, 0, "the receipt does not invent a repeated shell command");
});

test("owned background stop rejects foreground, outputs, unknown command, revoked tools and cancelled runs before affecting a server", { timeout: 90000 }, async () => {
  const root = setup(), owner = running(root);
  const command = serverFixture(root), args = { command, background: true };
  const started = await executeTool("run_command", args, owner.context);
  await backgroundUntil(started, args, owner.context, result => /listening/.test(result.stdout));
  await assert.rejects(executeTool("run_command", { command, stop: true }, owner.context), /requires background:true/);
  await assert.rejects(executeTool("run_command", { ...args, stop: true, outputs: ["not-an-output.txt"] }, owner.context), /cannot declare file outputs/);
  await assert.rejects(executeTool("run_command", { command: "an unregistered command", background: true, stop: true }, owner.context), /Nothing was started or stopped/);
  await assert.rejects(executeTool("run_command", { ...args, stop: true }, { ...owner.context, bot: { id: "revoked", name: "Revoked", tools: [] } }), /toolset does not include/);
  assert.equal(await stillBeating(root, true), true);
  const stopped = await executeTool("run_command", { ...args, stop: true }, owner.context);
  assert.equal(stopped.result.stopped, true);
  for (const pid of pids(root)) await until(() => gone(pid), "owned stop ends the child tree too");
  assert.equal(await stillBeating(root, false), true);
  owner.entry.controller.abort(new DOMException("User stopped", "AbortError"));
  await assert.rejects(executeTool("run_command", { ...args, stop: true }, owner.context), /User stopped/);
});

const quote = text => windows ? `'${text.replaceAll("'", "''")}'` : `'${text.replaceAll("'", "'\\''")}'`;
const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
const node = script => { assert.ok(nodeRuntime, "The native test runner must supply SPARK_TEST_NODE"); return `${windows ? "& " : ""}${quote(nodeRuntime)} ${quote(script)}`; };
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
    if (count === 1) return reply(response, { calls: [{ name: "run_command", args: { command: serverFixture(root), background: true, outputs: [] } }] });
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

test("background commands get the && rewrite, report an early exit like any command, and answer a repeat with the running copy", { timeout: 180000 }, async () => {
  const root = setup();
  const { entry, context } = running(root);
  const ready = windows ? "Write-Output first && Write-Output 'listening on port 4321'; Start-Sleep -Seconds 60" : "echo first && echo 'listening on port 4321'; sleep 60";
  const args = { command: ready, background: true };
  const launched = await executeTool("run_command", args, context);
  assert.equal(typeof launched.holdOperation, "function");
  const started = await backgroundUntil(launched, args, context, result => /listening on port 4321/.test(result.stdout));
  assert.equal(started.result.running, true); assert.match(started.result.stdout, /first[\s\S]*listening on port 4321/);
  const again = await executeTool("run_command", { command: ready, background: true }, context);
  assert.equal(again.result.poll, true); assert.equal(again.result.running, true); assert.equal(again.result.pid, started.result.pid);
  assert.equal(again.result.stdout, "", "the repeat shows only output since the first report");
  assert.match(again.detail, /still running in the background \(pid \d+\)$/);
  assert.equal(operationsForRun(entry.run.id).length, 1, "the repeat started nothing");
  const failing = windows ? "cmd /c exit 3 && Write-Output never" : "sh -c 'exit 3' && echo never";
  const failingArgs = { command: failing, background: true };
  const firstExit = await executeTool("run_command", failingArgs, context);
  const exited = await backgroundUntil(firstExit, failingArgs, context, result => !result.running);
  assert.equal(exited.result.running, false); assert.ok(Number.isInteger(exited.result.exitCode)); assert.notEqual(exited.result.exitCode, 0); assert.doesNotMatch(exited.result.stdout, /never/);
  assert.equal(exited.holdOperation, undefined);
  assert.match(exited.detail, firstExit.result.running ? /ended in the background \(exit \d+\)/ : /exited \(\d+\) before it was left running/);
  await assert.rejects(executeTool("run_command", { command: ready, background: "yes" }, context), /run_command\.background must be true or false; received a string/);
  await stopBackgroundCommands(entry.run.id);
  assert.deepEqual(operationsForRun(entry.run.id).map(operation => operation.state), ["completed", "completed"]);
  assert.equal(releaseWorkspaceWriter(entry.run.id), true);
});

test("background commands pass the same approvals as foreground ones: Ask mode asks first, Auto mode pauses one that ends other processes", { timeout: 120000 }, async () => {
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
  const launched = await action;
  assert.equal(launched.result.running, true);
  await backgroundUntil(launched, { command, background: true }, asked.context, result => /listening on port 4321/.test(result.stdout));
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

test("after an app killed during a background command, the restarted app settles its operation: other chats write, the chat can be deleted", { timeout: 120000 }, async () => {
  const dir = tempWorkspace(); cleanups.push(() => removeLater(dir));
  const dbFile = join(dir.path, "crash.db"), fixture = join(dir.path, "owner.mjs"), repo = pathToFileURL(resolve(".")).href + "/";
  const env = { AGENT_WORKSPACE: dir.path, SPARK_AGENT_HOME: join(dir.path, "agent"), SPARK_CHAT_DB: dbFile };
  writeFileSync(fixture, `const { useProvider } = await import(${JSON.stringify(repo + "tests/helpers.mjs")});
useProvider("http://127.0.0.1:1/v1", ${JSON.stringify(env)});
const { createConversation } = await import(${JSON.stringify(repo + "lib/db.ts")});
const { beginRun } = await import(${JSON.stringify(repo + "lib/runs.ts")});
const { executeTool } = await import(${JSON.stringify(repo + "lib/tools.ts")});
const conv = createConversation("Owner"), entry = beginRun(conv.id, ${JSON.stringify(dir.path)}, "test", "test-model");
const started = await executeTool("run_command", { command: ${JSON.stringify(serverFixture(dir.path))}, background: true }, { conversationId: conv.id, runId: entry.run.id, workspace: ${JSON.stringify(dir.path)}, signal: entry.controller.signal });
console.log(JSON.stringify({ running: started.result.running, pid: started.result.pid, conversationId: conv.id, runId: entry.run.id }));
process.stdin.resume();`);
  const owner = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", "./tests/register.mjs", fixture], { cwd: resolve("."), windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, SPARK_CHAT_DB: dbFile } });
  const closed = new Promise(done => owner.once("close", done));
  cleanups.push(async () => { owner.kill("SIGKILL"); await closed; });
  let stdout = "", stderr = "";
  owner.stdout.on("data", data => { stdout += data; }); owner.stderr.on("data", data => { stderr += data; });
  const line = () => stdout.split("\n").find(text => text.includes("\"running\""));
  await until(() => Boolean(line()), "the owner started its background command", 60000).catch(error => { throw new Error(`${error.message}\n${stderr}`); });
  const started = JSON.parse(line());
  await until(() => existsSync(join(dir.path, "grand.pid")), "the grandchild started");
  const tree = pids(dir.path);
  // Killed without any chance to clean up: no exit hook, no run end.
  owner.kill("SIGKILL"); await closed;
  // The restarted app opens the same database; opening it recovers the dead owner's run.
  useProvider("http://127.0.0.1:1/v1", env);
  const operation = () => db().prepare("SELECT state, detail FROM tool_operations WHERE run_id=?").get(started.runId);
  if (!windows) {
    // A hard kill leaves the process group running outside Windows: its operation is not settled while it runs.
    assert.equal(operation().state, "executing");
    try { process.kill(-started.pid, "SIGKILL"); } catch { /* Already gone. */ }
    for (const pid of tree) await until(() => gone(pid), "the process group was ended by hand");
    closeDb();
  }
  for (const pid of tree) await until(() => gone(pid), "the Windows job ended the tree with its app");
  assert.equal(getRun(started.runId).status, "interrupted");
  assert.equal(operation().state, "completed");
  assert.match(operation().detail, /Background process running.*Background process ended with the app that ran it\./);
  const later = createConversation("Later chat"), next = beginRun(later.id, dir.path, "test", "test-model");
  try {
    await executeTool("write_file", { path: "later.txt", content: "later" }, { conversationId: later.id, runId: next.run.id, workspace: dir.path, signal: next.controller.signal });
    assert.equal(readFileSync(join(dir.path, "later.txt"), "utf8"), "later", "another chat writes at once");
    deleteConversation(started.conversationId);
    assert.equal(getRun(started.runId), null, "the interrupted chat can be deleted");
  } finally {
    // The database file is closed before its folder is removed.
    finishRun(next.run.id, "completed"); releaseWorkspaceWriter(next.run.id); next.dispose(); closeDb();
  }
});

test("a fifth background command is refused before anything is recorded; one refused or stopped after its operation was recorded fails it definitively", { timeout: 90000 }, async () => {
  const root = setup();
  const { entry, context } = running(root);
  const server = port => windows ? `Write-Output 'listening on port ${port}'; Start-Sleep -Seconds 60` : `echo 'listening on port ${port}'; sleep 60`;
  for (let index = 0; index < BACKGROUND_PER_RUN; index++) assert.equal((await executeTool("run_command", { command: server(4100 + index), background: true }, context)).result.running, true);
  let refusal = "";
  await assert.rejects(executeTool("run_command", { command: server(4999), background: true }, context), error => { refusal = error.message; return true; });
  assert.match(refusal, /^At most 4 background commands can run at once in one run; this one was not started\. Repeat a running one's exact call to read its output/);
  assert.deepEqual(operationsForRun(entry.run.id).map(operation => operation.state), Array(BACKGROUND_PER_RUN).fill("executing"), "the refused command recorded nothing");
  // lib/backgroundCommands.ts checks again once the call runs; there, too, nothing has started.
  await assert.rejects(runToolOperation("run_command", { command: server(4998), background: true }, entry.run.id, root, () => startBackgroundCommand(server(4998), root, entry.run.id)), /At most 4/);
  const stopped = AbortSignal.abort(new Error("Stopped by the user."));
  await assert.rejects(runToolOperation("run_command", { command: server(4997), background: true }, entry.run.id, root, () => startBackgroundCommand(server(4997), root, entry.run.id, stopped)), /^Error: Stopped by the user\.$/);
  await assert.rejects(runToolOperation("run_command", { command: "Write-Output never" }, entry.run.id, root, async () => ({ result: await runWorkspaceCommand("Write-Output never", 5000, root, stopped) })), /Stopped by the user/);
  assert.deepEqual(operationsForRun(entry.run.id).slice(BACKGROUND_PER_RUN).map(operation => [operation.state, operation.detail]), Array(3).fill(["failed", "Action failed before it started; nothing ran."]));
  await stopBackgroundCommands(entry.run.id);
  finishRun(entry.run.id, "completed");
  assert.equal(releaseWorkspaceWriter(entry.run.id), true, "the run's end released the workspace");
  const other = running(root, "Other chat");
  await executeTool("write_file", { path: "other.txt", content: "other" }, other.context);
});

test("PowerShell's CLIXML stderr becomes the text a console shows: no header or progress records, readable errors and warnings", () => {
  const records = '<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV><AI>0</AI><Nil /><PI>-1</PI><PC>-1</PC><T>Completed</T><SR>-1</SR><SD> </SD></PR></MS></Obj>'
    + '<S S="warning">careful &lt;&amp;&gt; "now"</S><Obj S="information" RefId="1"><TN RefId="1"><T>System.Management.Automation.InformationRecord</T></TN><ToString>host</ToString><Props><S N="MessageData">host</S></Props></Obj>'
    + "<S S=\"Error\">Get-Item : Cannot find path 'C:\\x\\nope' because it does not exist._x000D__x000A_</S><S S=\"Error\">    + FullyQualifiedErrorId : PathNotFound_x000D__x000A_</S><S S=\"Error\">snake_x005F_x0041_case_x000D__x000A_</S></Objs>";
  assert.equal(plainStderr(`#< CLIXML\r\n#< CLIXML\r\nnative error\n${records}`),
    "native error\nWARNING: careful <&> \"now\"\nGet-Item : Cannot find path 'C:\\x\\nope' because it does not exist.\r\n    + FullyQualifiedErrorId : PathNotFound\r\nsnake_x0041_case\r\n");
  assert.equal(plainStderr("plain text without records\n"), "plain text without records\n");
});

test("a command's stderr carries no CLIXML: a PowerShell error reads as text", { skip: !windows, timeout: 60000 }, async () => {
  const root = setup();
  const result = await runWorkspaceCommand("Write-Error 'boom'; Write-Output after; Get-Item missing-file", 30000, root);
  assert.equal(result.stdout.trim(), "after");
  assert.doesNotMatch(result.stderr, /CLIXML|<Objs|_x000D_|Preparing modules/);
  // PowerShell hard-wraps a long error line at the console width, and where the break falls depends on how long the
  // workspace path is: between the words, inside the path, or inside the file name itself. Widening the pattern one
  // gap at a time has already failed twice, so the whitespace comes out before matching instead. What is under test
  // is that the words arrived as text rather than CLIXML, not where the console happened to end its lines.
  const unwrapped = result.stderr.replace(/\s+/g, "");
  assert.match(unwrapped, /:boom/);
  assert.match(unwrapped, /Get-Item:Cannotfindpath'[^']*missing-file'becauseitdoesnotexist\./);
});

test("a slow server: the call comes back with its ready line, not at PowerShell's header; output after the first report is read by repeating the call", { timeout: 90000 }, async () => {
  const root = setup();
  const { context } = running(root);
  const script = (name, banner) => {
    const file = join(root, name);
    writeFileSync(file, `${banner ? "console.log('> app@1.0.0 dev');" : ""} setTimeout(() => console.log("Server listening on http://localhost:4321"), ${banner ? 3500 : 4000}); setInterval(() => {}, 1000);`);
    return node(file);
  };
  const slow = await executeTool("run_command", { command: script("slow.cjs"), background: true }, context);
  assert.equal(slow.result.running, true); assert.equal(slow.result.stderr, "", "no CLIXML header or progress record");
  assert.match(slow.result.stdout, /^Server listening on http:\/\/localhost:4321\s*$/);
  assert.ok(slow.result.ms >= 4000 && slow.result.ms < 9000, `back half a second after the ready line, not two seconds after the start (${slow.result.ms} ms)`);
  // A banner, two quiet seconds, then the ready line: the call is back before it, and repeating the call reads it.
  const bannered = script("banner.cjs", true);
  const first = await executeTool("run_command", { command: bannered, background: true }, context);
  assert.match(first.result.stdout, /^> app@1\.0\.0 dev\s*$/); assert.match(first.result.note, /Repeat this exact call to read its newer output\.$/);
  let later;
  for (let poll = 0; poll < 5 && !/listening/.test(later?.result.stdout ?? ""); poll++) {
    later = await executeTool("run_command", { command: bannered, background: true }, context);
    assert.equal(later.result.poll, true); assert.equal(later.result.pid, first.result.pid); assert.doesNotMatch(later.result.stdout, /app@1\.0\.0/, "only output newer than the last report");
  }
  assert.match(later.result.stdout, /^Server listening on http:\/\/localhost:4321\s*$/);
  assert.match(later.result.note, /^Still running in the background, not started again/);
});

test("a repeated call reports a process that ended since its last report once; the same call after that starts it again, through its approval", { timeout: 90000 }, async () => {
  const root = setup();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const { conv, entry, context } = running(root);
  const file = join(root, "short.cjs");
  writeFileSync(file, `console.log("working"); setTimeout(() => { console.error("bye"); process.exit(3); }, 3000);`);
  const command = node(file), call = () => executeTool("run_command", { command, background: true }, context);
  const approve = async () => { const approval = await pending(conv.id); decideApproval(approval.id, entry.run.id, true); };
  const firstCall = call(); await approve();
  const first = await firstCall;
  assert.equal(first.result.running, true, "back two quiet seconds after its first line");
  await until(() => operationsForRun(entry.run.id)[0]?.state === "completed", "the process ended by itself");
  const ended = await call();
  assert.equal(pendingApprovals(conv.id).length, 0, "reading its end is no new action");
  // Windows PowerShell ends with 1 after a failed native command, as it does for a foreground one.
  assert.equal(ended.result.poll, true); assert.equal(ended.result.running, false); assert.equal(ended.result.exitCode, windows ? 1 : 3);
  assert.match(ended.result.stderr, /bye/); assert.equal(ended.result.stdout, "");
  assert.match(ended.result.note, /^It has ended/); assert.match(ended.detail, new RegExp(`ended in the background \\(exit ${ended.result.exitCode}\\) \\(pid \\d+\\)$`));
  // Its end was reported: the same call starts it anew, which is a new action with its own approval.
  const againCall = call(); await approve();
  const again = await againCall;
  assert.equal(again.result.poll, undefined); assert.notEqual(again.result.pid, first.result.pid);
  assert.equal(operationsForRun(entry.run.id).length, 2);
});

test("background polls execute once and use actual output progress, bounded unchanged polls stop", { timeout: 120000 }, async () => {
  const root=setup(),{entry,context}=running(root),progress=new RunProgress();
  const command=windows?"Write-Output 'listening on port 4321'; Start-Sleep -Seconds 60":"echo 'listening on port 4321'; sleep 60";
  const args={command,background:true};
  const launched=await executeTool('run_command',args,context);
  const started=await backgroundUntil(launched,args,context,result=>/listening on port 4321/.test(result.stdout));
  // Begin the unchanged-output sequence only once startup has emitted its evidence.
  assert.equal(progress.observe('run_command',args,started.result,'done').fresh,true);
  let measured;
  for(let n=0;n<10;n++) {
    const poll=await executeTool('run_command',args,context);
    assert.equal(poll.result.poll,true);assert.equal(poll.result.pid,started.result.pid);
    measured=progress.observe('run_command',args,poll.result,'done');
    progress.correctionDelivered();
    if(measured.stop)break;
  }
  assert.equal(measured.stop,true,'Repeated unchanged output is bounded, independent of identical arguments');
  assert.equal(operationsForRun(entry.run.id).length,1,'Polling never restarted the command');
  await stopBackgroundCommands(entry.run.id);
});

test("a run_command call that failed before it ran, or was stopped, is a failure in the receipt and never a command without one", () => {
  const root = setup();
  const { conv, entry } = running(root);
  const tool = (content, state, extra = {}) => addMessage(conv.id, "tool", JSON.stringify(content), { name: "run_command", runId: entry.run.id, state, detail: content.error ?? "ok", ...extra });
  tool({ error: "run_command.background must be true or false; received a string.", cancelled: false, class: "invalid_arguments", recovery: "Correct the arguments." }, "error");
  tool({ error: "Stopped by the user.", cancelled: true, class: "cancelled", recovery: "Inspect the last action." }, "stopped");
  tool({ command: "npm run dev", background: true, running: true, pid: 7, exitCode: null, timedOut: false, cancelled: false, stdout: "ready", stderr: "" }, "done");
  tool({ command: "npm run dev", background: true, poll: true, running: true, pid: 7, exitCode: null, timedOut: false, cancelled: false, stdout: "", stderr: "" }, "done");
  tool({ command: "npm test", exitCode: 1, timedOut: false, cancelled: false, stdout: "", stderr: "1 failing" }, "error", { detail: "npm test - exit 1" });
  const receipt = buildReceipt(entry.run.id);
  assert.deepEqual(receipt.commands, [{ command: "npm run dev", exitCode: null, timedOut: false, cancelled: false, background: true }, { command: "npm test", exitCode: 1, timedOut: false, cancelled: false }]);
  assert.deepEqual(receipt.failures.map(failure => failure.class), ["invalid_arguments", "cancelled", "verification"]);
});

test("run_command describes bounded background lifetime and declared foreground outputs with portable schema types", () => {
  const command = tools.find(tool => tool.function.name === "run_command");
  assert.deepEqual(command.function.parameters.properties.background, { type: "boolean" });
  assert.match(command.function.description, /Servers: background:true/);
  assert.match(command.function.description, /repeat polls pid\/output/);
  assert.match(command.function.description, /Stop\/handoff\/run end kill it/);
  assert.match(command.function.description, /Declare file outputs; foreground only/);
  assert.equal(command.function.parameters.properties.outputs.type, "array");
  assert.equal(command.function.parameters.properties.outputs.items.type, "string");
});

test("a Chrome read that did not complete is classified by what happened, and its recovery forbids a substitute browser", async () => {
  const { classifyFailure } = await import("../lib/failures.ts");
  const { chromeReadFailure } = await import("../lib/chromeReadEnd.ts");
  const ended = classifyFailure(chromeReadFailure("sharing_ended", "operation_failed"));
  assert.equal(ended.class, "environment_changed", "the extension ending the session is not the user cancelling");
  assert.match(ended.recovery, /Do not substitute the private browser/);
  assert.doesNotMatch(ended.recovery, /Inspect the last action/, "nothing was done, so there is no last action to inspect");
  assert.equal(classifyFailure(chromeReadFailure("chat_changed")).class, "cancelled", "the user's own switch is a cancellation");
  assert.equal(classifyFailure(chromeReadFailure("sharing_ended", "action_timeout")).class, "environment_changed",
    "the wording mentions a timeout, but the Chrome rule is checked before the generic timeout rule");
});
