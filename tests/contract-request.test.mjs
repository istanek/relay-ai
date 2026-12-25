// A run that works without having recorded what the user asked for is asked for it once, with the result of its third
// action (askForContract in lib/agent/runLoopDispatch.ts, contractRequestDue in lib/review/taskContractTools.ts):
// finding 4 of docs/reports/TERMINAL-BENCH-2026-12-23.md.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { dispatchToolCall } from "../lib/agent/runLoopDispatch.ts";
import { ASK_FOR_CONTRACT_AT, CONTRACT_REQUEST } from "../lib/review/taskContractTools.ts";
import { LATE_CONTRACT_FROM } from "../lib/harness/contract.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
/** One tool call after another through the run loop's dispatch, as a run of `bot` makes them. Returns the stored result. */
function dispatcher(bot) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_CONTEXT_TOKENS: "65536" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Contract", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Write notes.txt, list.txt and total.txt into the folder out.", { runId: entry.run.id });
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  let progress = new RunProgress(), id = 0;
  const speaker = { bot: bot ?? getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() };
  const call = async (name, args) => {
    const ctx = { conversationId: conversation.id, runId: entry.run.id, root: temp.path, emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress };
    await dispatchToolCall({ id: `call_${++id}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, { ctx, speaker, verdict, ledger, requestIndex: 1, handoff: async () => { throw new Error("No handoff."); } });
    const row = listMessages(conversation.id).filter(message => message.role === "tool").at(-1);
    return { state: row.state, asked: JSON.parse(row.content).recordRequirements };
  };
  return { root: temp.path, call, write: name => call("write_file", { path: `out/${name}`, content: `${name}\n` }), nextRun: () => { progress = new RunProgress(); } };
}

test("the third action without a contract is asked for one, once in a run", async () => {
  assert.ok(ASK_FOR_CONTRACT_AT < LATE_CONTRACT_FROM, "asked before the user would be told that it came late");
  const { write, nextRun } = dispatcher();
  const said = []; for (const name of ["notes.txt", "list.txt", "total.txt", "more.txt", "last.txt"]) { const { state, asked } = await write(name); assert.equal(state, "done"); said.push(asked); }
  assert.deepEqual(said, [undefined, undefined, CONTRACT_REQUEST, undefined, undefined]);
  // A continued task that still has none is asked again, by the run that continues it.
  nextRun(); assert.equal((await write("again.txt")).asked, CONTRACT_REQUEST);
});

test("looking around does not count, and a task with a contract is never asked", async () => {
  const { root, call, write } = dispatcher();
  writeFileSync(join(root, "request.txt"), "Three files.\n");
  for (let i = 0; i < 4; i++) assert.equal((await call("list_files", {})).asked, undefined);
  assert.equal((await call("read_file", { path: "request.txt" })).asked, undefined);
  await write("notes.txt");
  const contract = await call("set_task_contract", { objective: "Write three files", requirements: [{ kind: "artifact", requirement: "notes.txt, list.txt and total.txt are in the folder out", checks: [
    { kind: "file_exists", target: "out/notes.txt" }, { kind: "file_exists", target: "out/list.txt" }, { kind: "file_exists", target: "out/total.txt" }] }] });
  assert.equal(contract.state, "done");
  for (const name of ["list.txt", "total.txt", "more.txt", "last.txt"]) assert.equal((await write(name)).asked, undefined);
});

test("a bot that cannot record a contract is not asked", async () => {
  dispatcher(); const bot = { ...getBot(), tools: ["list_files", "read_file", "write_file"] };
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  const { write } = dispatcher(bot);
  for (const name of ["notes.txt", "list.txt", "total.txt", "more.txt"]) { const { state, asked } = await write(name); assert.equal(state, "done"); assert.equal(asked, undefined); }
});
