// A delegated teammate that may run commands (owner's sign-off, 2026-12-10). Until then only the owner of a task and
// a coding worker could: a teammate asked to check something could read it and reason about it, and the owner ran the
// tests itself. The owner now decides per task, with `commands: true` on a task of delegate_tasks.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { asCodingWorker, asCommandWorker, asSpecialist, asWorker, COMMAND_WORKER_NOTE, executionPolicy, executionRole, isCodingWorker, isWorker,
  runsCommands, WORKER_INSTRUCTION, workerInstruction, workerToolAllowed, workerToolRefusal } from "../lib/team/workerPolicy.ts";
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, listMessages, saveVerification } from "../lib/storage/db.ts";
import { teamActivitySnapshot } from "../lib/team/teamActivitySnapshot.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { delegatedRuns } from "../lib/team/delegation.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

test("a consultation that may run commands gains run_command and nothing else", () => {
  assert.equal(runsCommands(), false, "an owner is not a worker");
  asWorker(() => {
    assert.deepEqual([workerToolAllowed("run_command"), workerToolAllowed("read_file"), runsCommands()], [false, true, false]);
    assert.match(workerToolRefusal(), /^Delegated workers may only read and search/);
    assert.equal(workerInstruction(), WORKER_INSTRUCTION);
  });
  asCommandWorker(() => {
    assert.deepEqual([executionRole(), isWorker(), isCodingWorker(), runsCommands()], ["consultation", true, false, true],
      "it is a consultation in every other respect");
    assert.deepEqual([executionPolicy().mayDelegate, executionPolicy().verifiesArtifacts], [false, false]);
    assert.equal(workerToolAllowed("run_command"), true);
    for (const kept of ["read_file", "list_files", "search_files", "browser", "update_plan"]) assert.equal(workerToolAllowed(kept), true, kept);
    for (const refused of ["write_file", "edit_file", "ensure_runtime", "verify_task", "delegate_tasks", "memory", "mcp_call", "schedule_task"]) {
      assert.equal(workerToolAllowed(refused), false, refused);
    }
    assert.match(workerToolRefusal(), /^This delegated worker may read, search, use the browser and run commands to test or check\./);
    assert.equal(workerInstruction(), WORKER_INSTRUCTION + COMMAND_WORKER_NOTE);
    assert.match(COMMAND_WORKER_NOTE, /That replaces what is said above about not running commands\./);
  });
  asSpecialist(["notes.txt"], () => assert.deepEqual([runsCommands(), workerToolAllowed("run_command")], [false, false]));
  asCodingWorker(() => assert.deepEqual([runsCommands(), workerToolAllowed("run_command")], [false, true], "a coding worker runs commands as before"));
});

// From here on the whole path: delegate_tasks with commands: true on a task, a model that calls run_command, and the
// command really run in the workspace.
const COMMAND = process.platform === "win32" ? "Write-Output relay-check" : "echo relay-check";
const named = (body, name) => (body.tools ?? []).some(tool => tool.function.name === name);
/** A model that runs the check when it is offered run_command and reports what a command returned; `seen` records each request. */
function checker(seen = []) {
  return (body, response) => {
    // The app may add a note after a tool result, so "a command has returned" is any tool row, not the last message.
    const offered = named(body, "run_command"), returned = body.messages.some(message => message.role === "tool"), text = JSON.stringify(body.messages);
    seen.push({ offered, told: text.includes("you may also run commands in the workspace"), task: /Task (one|two)/.exec(text)?.[0] ?? "" });
    if (returned) return reply(response, { content: "The check printed relay-check and exited with 0." });
    return offered ? reply(response, { calls: [{ name: "run_command", args: { command: COMMAND, outputs: [] } }] }) : reply(response, { content: "I can only read." });
  };
}
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Have a teammate run the check.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { temp, provider, entry, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark") } };
}
const ran = conversationId => listMessages(conversationId).filter(row => row.role === "tool" && row.name === "run_command").map(row => JSON.parse(row.content));
const check = (bot, title, prompt, more = {}) => ({ bot_id: bot, title, prompt, commands: true, ...more });
async function until(predicate) {
  for (let n = 0; n < 800; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error("The condition was not reached.");
}

test("the delegation tool offers commands on a task, beside outputs", async () => {
  await setup(checker());
  const definition = availableTools().find(tool => tool.function.name === "delegate_tasks").function;
  assert.deepEqual(definition.parameters.properties.tasks.items.properties.commands,
    { type: "boolean", description: "Run commands to check; not with outputs." });
  // Kept short: a definition travels with every request, and the smallest window's answer room is counted in
  // tests/head-memory-budget.test.mjs, which a longer sentence here took below its floor.
  assert.ok(definition.description.includes("With commands:true it also runs commands to test or check, editing no file."), definition.description);
});

test("a teammate whose task says commands is offered run_command, runs it and reports; without it the teammate only reads", async () => {
  const seen = [], s = await setup(checker(seen));
  const checked = await executeTool("delegate_tasks", { tasks: [check("coder", "Run the check", "Task one: run the check and report.")] }, s.context);
  const [worker] = checked.result.workers;
  assert.equal(worker.status, "completed", worker.error);
  assert.match(worker.answer, /relay-check/);
  const [command] = ran(worker.conversationId);
  assert.equal(command.exitCode, 0); assert.match(command.stdout, /relay-check/);
  assert.deepEqual(seen.map(request => [request.offered, request.told]), [[true, true], [true, true]], "the tool and what it is for reach the worker's requests");

  seen.length = 0;
  const plain = await executeTool("delegate_tasks", { tasks: [{ bot_id: "coder", title: "Read only", prompt: "Task two: say what you can do." }] }, s.context);
  assert.equal(plain.result.workers[0].status, "completed");
  assert.deepEqual(seen.map(request => [request.offered, request.told]), [[false, false]], "a consultation is as it was");
  assert.deepEqual(ran(plain.result.workers[0].conversationId), []);
});

test("the teammate's own tool list and computer access still decide", async () => {
  const seen = [], s = await setup(checker(seen));
  const coder = getBot("coder"), offers = bot => asCommandWorker(() => availableTools(bot)).some(tool => tool.function.name === "run_command");
  assert.equal(offers(coder), true);
  assert.equal(offers({ ...coder, tools: ["read_file", "list_files"] }), false, "a bot whose list has no run_command gets none as a worker");
  assert.equal(offers({ ...coder, computerAccess: { commands: "disabled", readFolders: [] } }), false, "nor does a protected profile with commands disabled");
  saveBot({ ...coder, tools: ["read_file", "list_files", "search_files"] });
  const result = await executeTool("delegate_tasks", { tasks: [check("coder", "Run the check", "Task one: run the check.")] }, s.context);
  assert.equal(result.result.workers[0].status, "completed");
  assert.deepEqual(seen.map(request => request.offered), [false]);
  assert.deepEqual(ran(result.result.workers[0].conversationId), []);
});

test("teammates that run commands take turns, the owner's verification is cleared, and a task cannot both write files and run commands", async () => {
  const seen = [], answer = checker(seen);
  // The first teammate's model takes its time, so a second one working alongside it would be seen in between.
  const s = await setup((body, response) => {
    const first = JSON.stringify(body.messages).includes("Task one") && !body.messages.some(message => message.role === "tool");
    if (first) return void setTimeout(() => answer(body, response), 250);
    return answer(body, response);
  });
  saveVerification(s.context.conversationId, { passed: true, checkedAt: Date.now(), contractHash: "fixture", results: [] });
  const batch = await executeTool("delegate_tasks", { tasks: [check("coder", "First check", "Task one: run the check."),
    check("reviewer", "Second check", "Task two: run the check.")] }, s.context);
  assert.deepEqual(batch.result.workers.map(worker => worker.status), ["completed", "completed"]);
  assert.deepEqual(seen.map(request => request.task), ["Task one", "Task one", "Task two", "Task two"], "the second starts when the first has finished");
  assert.equal(getAgentState(s.context.conversationId).verification, null, "a command may have changed the files the earlier verification covered");

  const before = delegatedRuns(s.entry.run.id).length;
  await assert.rejects(executeTool("delegate_tasks", { tasks: [check("coder", "Both", "Task one: write and run.", { outputs: ["notes.txt"] })] }, s.context),
    /either creates files \(outputs\) or runs commands \(commands\), not both\. Nothing was started\./);
  assert.equal(delegatedRuns(s.entry.run.id).length, before);
});

test("in Ask mode the teammate's command waits for the user's card in its own chat, like any run's", async () => {
  const s = await setup(checker());
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const work = executeTool("delegate_tasks", { tasks: [check("coder", "Run the check", "Task one: run the check.")] }, s.context);
  let chat = "";
  await until(() => { chat = delegatedRuns(s.entry.run.id)[0]?.conversation_id ?? ""; return Boolean(chat && pendingApprovals(chat).length); });
  const [card] = pendingApprovals(chat);
  assert.deepEqual([card.tool, card.args.command], ["run_command", COMMAND]);
  assert.deepEqual(ran(chat), [], "nothing runs before the answer");
  decideApproval(card.id, card.runId, true);
  const [worker] = (await work).result.workers;
  assert.equal(worker.status, "completed", worker.error);
  assert.equal(ran(chat)[0].exitCode, 0);
});

test("what each teammate may do is recorded with its run and shown by the Team view", async () => {
  const s = await setup(checker());
  await executeTool("delegate_tasks", { tasks: [check("coder", "Run the check", "Task one: run the check."),
    { bot_id: "reviewer", title: "Read it", prompt: "Task two: say what you can do." }] }, s.context);
  const recorded = db().prepare("SELECT d.title, w.work FROM delegated_runs d JOIN delegated_work w ON w.run_id=d.run_id ORDER BY d.rowid").all();
  assert.deepEqual(recorded.map(row => [row.title, row.work]), [["Run the check", "commands"], ["Read it", "read"]]);
  const nodes = teamActivitySnapshot(s.entry.run.id).nodes;
  assert.deepEqual(nodes.filter(node => node.work).map(node => [node.task, node.work]).sort(), [["Read it", "read"], ["Run the check", "commands"]]);
});
