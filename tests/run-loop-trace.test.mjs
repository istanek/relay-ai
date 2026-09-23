import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/db.ts";
import { runChat } from "../lib/llm.ts";
import { beginRun } from "../lib/runs.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Characterization of the agent loop, recorded from a real run before
 * runChatWithAccounts was decomposed: the ordered StreamEvent trace and the
 * ordered SQLite row shape for six scenarios (S5 was recorded from that same
 * pre-decomposition commit, 0f353c0, after the fact). A change that reorders an emit
 * or a write, renames a stage id scheme, alters a state or a reason string
 * fails here even when every behavior-level test still passes. Message ids are
 * masked to "<msg>"; deltas and thinking chunks are reduced to their type.
 */
const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function normalize(events, rows) {
  const ids = rows.map(row => row.id).sort((a, b) => b.length - a.length);
  const mask = value => { let text = String(value); for (const id of ids) text = text.split(id).join("<msg>"); return text; };
  return events.filter(event => event.type !== "code_preview").map(event => {
    if (event.type === "delta") return event.text === "\n\n" ? "delta:sep" : "delta";
    if (event.type === "thinking") return "thinking";
    const parts = [event.type];
    if ("id" in event && event.id !== undefined) parts.push(mask(event.id));
    if ("messageId" in event) parts.push(mask(event.messageId));
    if ("rejectedMessageId" in event && event.rejectedMessageId) parts.push(mask(event.rejectedMessageId));
    if ("state" in event) parts.push(event.state);
    if (event.type === "run") parts.push(event.run.status);
    return parts.join(":");
  });
}
const shape = rows => rows.map(row => [row.role, row.name, row.state, Boolean(row.tool_call_id), Boolean(row.tool_calls)]);
const USER = ["user", "", "done", false, false], CALLS = ["assistant", "", "done", false, true], PROSE = ["assistant", "", "done", false, false];
const TOOL = (name, state = "done") => ["tool", name, state, true, false];

async function scenario(handler, { file, ledgerCap } = {}) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_TOKENS: "4096", LLM_ENABLE_THINKING: "true", LLM_CHAT_TEMPLATE_KWARGS: "1",
    ...(ledgerCap ? { SPARK_TASK_MAX_ROUNDS: String(ledgerCap), LLM_MAX_ROUNDS: "0" } : {}) });
  if (file) writeFileSync(join(temp.path, file.name), file.content);
  const conversation = createConversation("Loop trace", "spark");
  const entry = ledgerCap ? beginRun(conversation.id, temp.path, "test", "test-model") : undefined;
  if (entry) cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "Do the task.", entry ? { runId: entry.run.id } : {});
  const events = [];
  const outcome = await runChat(conversation.id, event => events.push(event), { endpoint: "test", model: "test-model", workspace: temp.path, ...(entry ? { runId: entry.run.id } : {}) });
  const rows = listMessages(conversation.id);
  return { outcome, events: normalize(events, rows), rows, shape: shape(rows), requests: provider.requests, toolRows: rows.filter(row => row.role === "tool"), assistantRows: rows.filter(row => row.role === "assistant") };
}

test("S1: one tool round then prose emits plan, context, speaker, stage pair and a single delta in this order", async () => {
  const trace = await scenario((body, response, count) => {
    if (count === 1) reply(response, { calls: [{ name: "update_plan", args: { steps: [{ step: "Plan the work", status: "in_progress" }] } }], thinking: "First plan." });
    else reply(response, { content: "Done. The plan was recorded." });
  });
  assert.deepEqual(trace.events, ["plan", "context", "speaker:<msg>", "thinking", "stage:<msg>_0:active", "plan", "stage:<msg>_0:done", "context", "speaker:<msg>", "delta", "stats"]);
  assert.deepEqual(trace.shape, [USER, CALLS, TOOL("update_plan"), PROSE]);
  assert.equal(trace.outcome.status, "completed"); assert.equal(trace.outcome.reason, "");
  assert.equal(trace.outcome.stats.rounds, 2); assert.equal(trace.outcome.stats.toolCalls, 1);
  assert.ok(Array.isArray(trace.requests[1].tools), "Tools stay offered on every non-closing round.");
  assert.equal(trace.toolRows[0].detail, "0/1 completed");
  assert.match(trace.assistantRows[0].tool_calls, /"id":"[a-z0-9]+_0"/, "Tool call ids derive from the stored assistant message.");
  for (const row of trace.assistantRows) assert.match(row.bot_snapshot, /"id":"spark"/);
});

test("S2: a reasoning-only output cutoff recovers once through a recover_output pair whose assistant row carries no bot snapshot", async () => {
  const trace = await scenario((body, response, count) => {
    if (count === 1) reply(response, { thinking: "Long deliberation without an answer", finish: "length" });
    else reply(response, { content: "Concise answer after recovery." });
  });
  assert.deepEqual(trace.events, ["plan", "context", "speaker:<msg>", "thinking", "stage:recover_<msg>:done", "context", "speaker:<msg>", "delta", "stats"]);
  assert.deepEqual(trace.shape, [USER, PROSE, CALLS, TOOL("recover_output"), PROSE]);
  assert.equal(trace.outcome.status, "completed"); assert.equal(trace.outcome.stats.rounds, 2); assert.equal(trace.outcome.stats.toolCalls, 0);
  assert.equal(trace.assistantRows[0].reasoning, "Long deliberation without an answer"); assert.equal(trace.assistantRows[0].content, "");
  assert.equal(trace.assistantRows[1].bot_snapshot, "", "recover_output rows are written without a speaker snapshot.");
  assert.match(trace.assistantRows[0].bot_snapshot, /"id":"spark"/);
  assert.match(trace.toolRows[0].content, /4,096-token response budget on reasoning/);
  assert.equal(JSON.parse(trace.toolRows[0].content).noActionExecuted, true);
});

test("S3: the third identical action call is refused, the loop closes without tools and the run needs review", async () => {
  const trace = await scenario((body, response, count) => {
    if (count <= 3) reply(response, { calls: [{ name: "update_plan", args: { steps: [{ step: "Same plan", status: "in_progress" }] } }] });
    else reply(response, { content: "Closing summary: the task remains unfinished." });
  });
  assert.deepEqual(trace.events, ["plan", "context", "speaker:<msg>", "stage:<msg>_0:active", "plan", "stage:<msg>_0:done", "context", "speaker:<msg>", "stage:<msg>_0:active", "plan", "stage:<msg>_0:done",
    "context", "speaker:<msg>", "stage:<msg>_0:active", "stage:<msg>_0:error", "context", "speaker:<msg>", "delta", "stats"]);
  assert.deepEqual(trace.shape, [USER, CALLS, TOOL("update_plan"), CALLS, TOOL("update_plan"), CALLS, TOOL("update_plan", "error"), PROSE]);
  assert.equal(trace.outcome.status, "needs_review");
  assert.equal(trace.outcome.reason, "Stopped a repeated tool-call loop with no progress. The task remains unfinished.");
  assert.equal(trace.outcome.stats.rounds, 4); assert.equal(trace.outcome.stats.toolCalls, 2, "A refused call is not counted as a tool call.");
  assert.match(trace.toolRows[2].content, /This action was not repeated/); assert.equal(JSON.parse(trace.toolRows[2].content).cancelled, false);
  assert.equal(trace.requests.length, 4);
  assert.equal(trace.requests[3].tools, undefined, "The closing request carries no tools."); assert.equal(trace.requests[3].max_tokens, 2048);
  assert.match(trace.requests[3].messages.at(-1).content, /Stopped a repeated tool-call loop/);
});

test("S3b: identical inspection calls are exempt from the repetition guard and the run completes with tools still offered", async () => {
  const trace = await scenario((body, response, count) => {
    if (count <= 3) reply(response, { calls: [{ name: "read_file", args: { path: "notes.md" } }] });
    else reply(response, { content: "Read the notes three times; nothing changed." });
  }, { file: { name: "notes.md", content: "alpha\nbeta\n" } });
  assert.deepEqual(trace.events, ["plan", "context", "speaker:<msg>", "stage:<msg>_0:active", "stage:<msg>_0:done", "context", "speaker:<msg>", "stage:<msg>_0:active", "stage:<msg>_0:done",
    "context", "speaker:<msg>", "stage:<msg>_0:active", "stage:<msg>_0:done", "context", "speaker:<msg>", "delta", "stats"]);
  assert.deepEqual(trace.shape, [USER, CALLS, TOOL("read_file"), CALLS, TOOL("read_file"), CALLS, TOOL("read_file"), PROSE]);
  assert.equal(trace.outcome.status, "completed"); assert.equal(trace.outcome.stats.toolCalls, 3); assert.equal(trace.outcome.stats.rounds, 4);
  assert.ok(Array.isArray(trace.requests[3].tools), "No closing round: the answer came in an ordinary tool-bearing round.");
  assert.equal(trace.requests[3].max_tokens, 4096);
});

test("S4: when the shared ledger reserves its last request, a failed transport retry leaves one rejected empty assistant row and one tool-less closing answer", async () => {
  const trace = await scenario((body, response) => {
    if (body.tools) { response.writeHead(503, { "retry-after": "0.1" }); response.end("Temporary provider failure"); return; }
    reply(response, { content: "The shared allowance is spent; the task remains unfinished." });
  }, { ledgerCap: 2 });
  assert.deepEqual(trace.events, ["plan", "context", "speaker:<msg>", "context", "speaker:<msg>", "delta", "stats"]);
  assert.deepEqual(trace.shape, [USER, ["assistant", "", "rejected", false, false], PROSE]);
  assert.equal(trace.outcome.status, "budget_exhausted");
  assert.match(trace.outcome.reason, /reserving its last shared model request/);
  assert.equal(trace.outcome.stats.rounds, 1); assert.equal(trace.outcome.stats.toolCalls, 0);
  assert.equal(trace.requests.length, 2, "The reserved slot is never spent on another failing action request.");
  assert.ok(Array.isArray(trace.requests[0].tools)); assert.equal(trace.requests[1].tools, undefined); assert.equal(trace.requests[1].max_tokens, 2048);
  assert.equal(trace.assistantRows[0].content, ""); assert.match(trace.assistantRows[1].content, /allowance is spent/);
});

test("S5: an interrupted stream recovers once through a recover_stream pair whose rows keep the speaker snapshot", async () => {
  const trace = await scenario((body, response, count) => {
    if (count === 1) { response.writeHead(200, { "content-type": "text/event-stream" }); response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Unfinished candidate" } }] })}\n\n`); return; }
    reply(response, { content: "Recovered answer." });
  });
  assert.deepEqual(trace.events, ["plan", "context", "speaker:<msg>", "delta", "replace_reply:<msg>", "stage:stream_recovery_<msg>:active", "stage:stream_recovery_<msg>:done", "context", "speaker:<msg>", "delta", "stats"]);
  assert.deepEqual(trace.shape, [USER, ["assistant", "", "rejected", false, false], CALLS, TOOL("recover_stream"), PROSE]);
  assert.equal(trace.outcome.status, "completed"); assert.equal(trace.outcome.reason, ""); assert.equal(trace.outcome.stats.rounds, 2); assert.equal(trace.outcome.stats.toolCalls, 0);
  assert.equal(trace.requests.length, 2);
  assert.equal(trace.assistantRows[0].content, "Unfinished candidate", "The interrupted text stays on the rejected row; the view drops it through replace_reply.");
  for (const row of trace.assistantRows) assert.match(row.bot_snapshot, /"id":"spark"/, "recover_stream rows keep the speaker snapshot, unlike recover_output in S2.");
  const recovery = JSON.parse(trace.toolRows[0].content);
  assert.equal(recovery.interrupted, true); assert.equal(recovery.incompleteCallsExecuted, false); assert.match(recovery.instruction, /^Continue the original task/);
  assert.match(trace.toolRows[0].detail, /^The provider interrupted the response\. Its incomplete text and tool calls were discarded\./);
});
