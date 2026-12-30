// A command or MCP call that gave no outputs is told so with its result, where its run has to verify its files
// (UNDECLARED_OUTPUTS_HINT in lib/review/artifactRegistry.ts, undeclaredOutputsDue in lib/agent/runLoopDispatch.ts).
// Finding 3 of the report the owner's bot made of its own runs (2026-12-17): the model learned of the open output
// scope only when its answer was refused, so it wrote the answer twice. The check that refuses it is unchanged.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { installFakeBrowser } from "./fakeBrowser.mjs";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { asCommandWorker } from "../lib/team/workerPolicy.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { dispatchToolCall } from "../lib/agent/runLoopDispatch.ts";
import { BROWSER_COMMAND_HINT } from "../lib/integrations/browserGuidance.ts";
import { FOLDER_OUTPUTS_HINT, UNDECLARED_OUTPUTS_HINT, UNDECLARED_OUTPUTS_REMINDER, unresolvedArtifactScope } from "../lib/review/artifactRegistry.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup(url = "http://127.0.0.1:1/v1") {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider(url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_CONTEXT_TOKENS: "65536" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); // after useProvider, which clears it
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  return temp.path;
}
const say = text => process.platform === "win32" ? `Write-Output '${text}'` : `echo '${text}'`;

/** One tool call after another through the run loop's dispatch, as a run of `bot` makes them. Returns the stored result. */
function dispatcher({ bot } = {}) {
  const root = setup();
  const conversation = createConversation("Output scope", "spark");
  const entry = beginRun(conversation.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const progress = new RunProgress(); let id = 0;
  const context = () => ({ conversationId: conversation.id, runId: entry.run.id, root, emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000,
    summaryTimeReached: () => false, progress });
  const speaker = { bot: bot ?? getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() };
  const call = async (name, args) => {
    await dispatchToolCall({ id: `call_${++id}`, type: "function", function: { name, arguments: JSON.stringify(args) } },
      { ctx: context(), speaker, verdict, ledger, requestIndex: 1, looping: false, handoff: async () => { throw new Error("No handoff."); } });
    const row = listMessages(conversation.id).filter(message => message.role === "tool").at(-1);
    return { result: JSON.parse(row.content), state: row.state };
  };
  return { root, runId: entry.run.id, call, run: (command, more = {}) => call("run_command", { command, ...more }) };
}

test("a command without outputs is told what it left open; one with outputs, [] included, is not", async () => {
  const { root, runId, run, call } = dispatcher();
  process.env.SPARK_LOG_DIR = join(root, "logs");
  const first = await run(say("secret-token-123"));
  assert.equal(first.state, "done"); assert.equal(first.result.exitCode, 0); assert.match(first.result.stdout, /secret-token-123/, "the command ran");
  assert.equal(first.result.undeclaredOutputs, UNDECLARED_OUTPUTS_HINT);
  assert.deepEqual(Object.keys(first.result).slice(-1), ["undeclaredOutputs"], "after the command's own fields");
  assert.equal(unresolvedArtifactScope(runId), true, "the scope the verification reads is open");
  // Every call that leaves the outputs out opens the scope again, so every one is told.
  assert.equal((await run(say("again"))).result.undeclaredOutputs, UNDECLARED_OUTPUTS_HINT);
  // Declaring nothing is a declaration.
  const none = await run(say("nothing written"), { outputs: [] });
  assert.equal(none.result.exitCode, 0); assert.equal("undeclaredOutputs" in none.result, false);

  // What the hint asks for closes the scope, with no command run again.
  const declared = await call("verify_task", { outputs: [] });
  assert.equal(declared.result.passed, true, JSON.stringify(declared.result));
  assert.equal(unresolvedArtifactScope(runId), false);
  assert.equal("undeclaredOutputs" in (await run(say("declared"), { outputs: [] })).result, false);
  assert.equal((await run(say("left out once more"))).result.undeclaredOutputs, UNDECLARED_OUTPUTS_HINT);

  // The log counts how often a model leaves the outputs out: the run and the tool, never the command.
  const log = readFileSync(join(root, "logs", "spark-chat.log"), "utf8");
  const hints = log.trim().split("\n").map(line => JSON.parse(line)).filter(line => line.event === "output_scope.hint");
  assert.equal(hints.length, 3);
  for (const line of hints) assert.deepEqual(Object.keys(line).sort(), ["event", "level", "pid", "runId", "tool", "ts"]);
  assert.ok(hints.every(line => line.tool === "run_command" && line.runId === runId));
  assert.ok(!hints.some(line => JSON.stringify(line).includes("secret-token-123")));
});

// The owner requested that action confirmations stay in chat. The three exact text checks below now pin the
// distinction between Relay's local file declaration and anything a service should receive.
// Terminal-Bench, 2026-12-20 (build-pov-ray): a command named a folder it was about to make as its output. The name
// was kept, and no later declaration was taken. Owner's decision of that day: the name is not kept, the command's
// result says so, and the scope is open as after a command that named nothing.
test("a command that made a folder under a name it gave as an output is told so with its result", async () => {
  assert.equal(FOLDER_OUTPUTS_HINT, "Relay skipped a folder in outputs (folderOutputs). Only files count."
    + " Before replying in chat, call verify_task with outputs: up to 32 delivered file paths or [] for none. Do not repeat the call.");
  const { root, runId, run, call } = dispatcher();
  process.env.SPARK_LOG_DIR = join(root, "logs");
  const made = await run("mkdir tree", { outputs: ["tree"] });
  assert.equal(made.state, "done"); assert.equal(made.result.exitCode, 0);
  assert.deepEqual(made.result.folderOutputs, ["tree"]);
  assert.equal(made.result.undeclaredOutputs, FOLDER_OUTPUTS_HINT);
  assert.equal(unresolvedArtifactScope(runId), true);
  // While the scope is open another tool's result reminds of it, as after a command that named nothing.
  assert.equal((await call("list_files", { path: "." })).result.undeclaredOutputs, UNDECLARED_OUTPUTS_REMINDER);
  const declared = await call("verify_task", { outputs: [] });
  assert.equal(declared.result.passed, true, JSON.stringify(declared.result));
  assert.equal(unresolvedArtifactScope(runId), false);
  // A command whose outputs are files, or that names none, reads as before.
  assert.equal("folderOutputs" in (await run(say("declared"), { outputs: [] })).result, false);
  const lines = readFileSync(join(root, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const folders = lines.filter(line => line.event === "output_scope.folder");
  assert.equal(folders.length, 1); assert.deepEqual(Object.keys(folders[0]).sort(), ["event", "level", "pid", "runId", "tool", "ts"]);
  assert.equal(lines.some(line => line.event === "output_scope.hint"), false);
});

test("the text a model reads is pinned, and it stands before the browser hint when both are due", async () => {
  assert.equal(UNDECLARED_OUTPUTS_HINT, "Relay needs a local file list."
    + " Before replying in chat, call verify_task with outputs: delivered file paths or [] for none."
    + " Do not repeat this call. Include outputs on later commands and MCP calls."
    + " Keep completion summaries in chat. For an action alone, omit optional replies to the service, even in code.");
  const fake = installFakeBrowser(); cleanups.push(() => fake.uninstall());
  const { run } = dispatcher();
  const both = await run(say("agent-browser open index.html"));
  assert.equal(both.result.undeclaredOutputs, UNDECLARED_OUTPUTS_HINT); assert.equal(both.result.hint, BROWSER_COMMAND_HINT);
  assert.deepEqual(Object.keys(both.result).slice(-2), ["undeclaredOutputs", "hint"]);
});

test("while the scope stays open, the result of another tool reminds of it; a command that gave its outputs and verify_task do not", async () => {
  assert.equal(UNDECLARED_OUTPUTS_REMINDER, "An earlier command or MCP call left the local file list open."
    + " Before replying in chat, call verify_task with outputs: delivered file paths or [] for none.");
  const { runId, run, call } = dispatcher();
  // Nothing is open before a command left its outputs out.
  const before = await call("list_files", { path: "." });
  assert.equal(before.state, "done"); assert.equal("undeclaredOutputs" in before.result, false);
  assert.equal((await run(say("no outputs named"))).result.undeclaredOutputs, UNDECLARED_OUTPUTS_HINT);
  // The trial's case: the model lists the folder next, and would answer from that result.
  const later = await call("list_files", { path: "." });
  assert.equal(later.state, "done"); assert.equal(later.result.undeclaredOutputs, UNDECLARED_OUTPUTS_REMINDER);
  assert.deepEqual(Object.keys(later.result).slice(-1), ["undeclaredOutputs"], "after the tool's own fields");
  assert.equal("undeclaredOutputs" in (await run(say("outputs named"), { outputs: [] })).result, false, "a command that gave its outputs is not told");
  assert.equal(unresolvedArtifactScope(runId), true);
  const declared = await call("verify_task", { outputs: [] });
  assert.equal(declared.result.passed, true, JSON.stringify(declared.result)); assert.equal("undeclaredOutputs" in declared.result, false);
  assert.equal("undeclaredOutputs" in (await call("list_files", { path: "." })).result, false, "nothing is open any more");
});

test("nothing is said where no answer would be held: a role that verifies no files, and a bot that cannot call verify_task", async () => {
  const teammate = dispatcher();
  const worked = await asCommandWorker(() => teammate.run(say("checked by a teammate")));
  assert.equal(worked.result.exitCode, 0); assert.equal("undeclaredOutputs" in worked.result, false, "a consultation's answer is not held for an output scope");

  const without = dispatcher({ bot: { ...getBot(), tools: ["run_command", "read_file", "list_files"] } });
  const ran = await without.run(say("no verify_task here"));
  assert.equal(ran.result.exitCode, 0); assert.equal("undeclaredOutputs" in ran.result, false, "the hint names a tool; it is not given to a bot that lacks it");
});

/** A whole run on a scripted model. `model(results, body)` answers one request from the tool results it has read. */
async function wholeRun(model) {
  const requests = [];
  const provider = await fakeProvider((body, response) => {
    requests.push(body);
    return reply(response, model(body.messages.filter(message => message.role === "tool").map(message => String(message.content)), body));
  });
  cleanups.push(() => provider.close());
  const root = setup(provider.url);
  const conversation = createConversation("Where am I", "spark"), entry = beginRun(conversation.id, root, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "Print the marker and tell me what it printed.", { runId: entry.run.id });
  const result = await executeRun(entry, () => {});
  const rows = listMessages(conversation.id);
  return { result, requests, rows, answers: rows.filter(row => row.role === "assistant" && row.content.trim() && !row.tool_calls),
    notes: rows.map(row => row.runtime_note ?? "").filter(Boolean) };
}
const command = { calls: [{ name: "run_command", args: { command: say("marker-41") } }] };
const declare = { calls: [{ name: "verify_task", args: { outputs: [] } }] };
const ANSWER = "It printed marker-41.";

test("a model that reads the result declares the scope first and writes its answer once", { timeout: 60000 }, async () => {
  // It does what the latest tool result tells it: before the fix that was the refusal of its answer, now it is the command's own result.
  const { result, requests, answers, notes } = await wholeRun(results => !results.length ? command
    : results.at(-1).includes("verify_task with outputs") ? declare : { content: ANSWER });
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(requests.length, 3, "the command, the declaration, the answer");
  assert.deepEqual(answers.map(row => row.content), [ANSWER], "the answer was written once");
  assert.ok(!notes.some(note => note.includes("TASK NOT FINISHED")), "no answer was refused");
});

test("the model sees a local file check beside the result without sending its summary through the command", { timeout: 60000 }, async () => {
  const { requests, rows, answers } = await wholeRun(results =>
    !results.length ? command : results.length === 1 ? declare : { content: ANSWER });
  const result = requests[1].messages.find(message => message.role === "tool" && message.name === "run_command");
  const receipt = JSON.parse(result.content);
  assert.match(receipt.undeclaredOutputs, /Before replying in chat, call verify_task with outputs/);
  assert.match(receipt.undeclaredOutputs, /action alone, omit optional replies to the service, even in code/);
  assert.match(receipt.stdout, /marker-41/);
  const calls = rows.flatMap(row => JSON.parse(row.tool_calls || "[]")).filter(call => call.function.name === "run_command");
  assert.deepEqual(calls.map(call => JSON.parse(call.function.arguments)), [command.calls[0].args]);
  assert.deepEqual(answers.map(row => row.content), [ANSWER]);
});

test("a model that ignores the hint is stopped by the same check as before, and finishes once it has declared the scope", { timeout: 60000 }, async () => {
  let declared = false;
  const { result, requests, answers, notes } = await wholeRun(results => {
    if (!results.length) return command;
    if (!declared && results.some(text => text.includes("Declared output scope"))) { declared = true; return declare; }
    return { content: ANSWER };
  });
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(requests.length, 4, "the command, the refused answer, the declaration, the answer again");
  assert.equal(answers.length, 2);
  assert.ok(notes.some(note => note.includes("TASK NOT FINISHED") && note.includes("Declared output scope")), "the check that holds an answer is unchanged");
});
