// The records a run makes for itself under a name that is no tool (lib/prompt/appRecords.ts): stored and shown as a call
// and its result, read by the model as a note of the app. Owner decision 2026-12-06, after continued chats on a server
// that drops a call to a tool nobody offered ended with responses that held no text and no call.
import test from "node:test";
import assert from "node:assert/strict";
import { appRecordNote } from "../lib/prompt/appRecords.ts";
import { RUN_RECORDS } from "../lib/tools/toolRegistry.ts";

const call = (id, name) => ({ id, type: "function", function: { name, arguments: "{}" } });
const record = { content: "" };
const RESULT = '{"detail":"The answer was cut off at the 4,096-token response limit.","instruction":"Continue exactly where it stopped.","noActionExecuted":true}';
const note = (id, name, content, row = record) => appRecordNote(row, [call(id, name)], RUN_RECORDS, () => ({ name, content }));

test("a record of the run is a note that holds its result as recorded", () => {
  assert.deepEqual(note("recover_1", "recover_output", RESULT), { name: "recover_output", text: RESULT });
  const empty = '{"empty":true,"incompleteCallsExecuted":false,"instruction":"Continue."}';
  assert.deepEqual(note("stream_recovery_1", "recover_stream", empty), { name: "recover_stream", text: empty });
  // Jev's review and what the run learned are the run's records too: a model that read the review as its own call
  // called review_answer again, on a server that dropped the call.
  const review = '{"status":"concern","detail":"Jev flagged a completion claim without supporting evidence.","decisions":{"unsupported_completion":"yes"}}';
  assert.deepEqual(note("jev_1", "review_answer", review), { name: "review_answer", text: review });
  assert.deepEqual(note("learn_run1_1", "learn_run", '{"saved":1,"retired":0}'), { name: "learn_run", text: '{"saved":1,"retired":0}' });
  assert.deepEqual([...RUN_RECORDS].sort(), ["learn_run", "recover_output", "recover_stream", "review_answer"], "every record the registry keeps for the run is covered above");
  // A result of an earlier build is given without the thought it carried.
  assert.equal(note("recover_1", "recover_output", '{"instruction":"Go on.","thinkingSoFar":"Case A=6"}').text, '{"instruction":"Go on."}');
});

test("every other row stays what it was", () => {
  // A model's own call under that name carries the provider's id, and its result is the tool error the model must read.
  assert.equal(note("call_0", "recover_output", RESULT), undefined);
  assert.equal(note("call_0", "review_answer", "{}"), undefined);
  assert.equal(note("recover_1", "recover_output", RESULT, { content: "Working on it." }), undefined, "a row with text is the model's");
  const two = [call("recover_1", "recover_output"), call("recover_2", "recover_output")];
  assert.equal(appRecordNote(record, two, RUN_RECORDS, () => ({ name: "recover_output", content: RESULT })), undefined);
  assert.equal(appRecordNote(record, [call("recover_1", "recover_output")], RUN_RECORDS, () => undefined), undefined, "no result");
  assert.equal(appRecordNote(record, [call("recover_1", "recover_output")], RUN_RECORDS, () => ({ name: "read_file", content: "{}" })), undefined);
  // A call the run makes for itself to a tool the model is offered stays a call: the model may make it too.
  assert.equal(note("verify_1", "verify_task", "{}"), undefined);
  assert.equal(note("recover_1", "constructor", "{}"), undefined);
  assert.equal(appRecordNote(record, [], RUN_RECORDS, () => ({ name: "recover_output", content: RESULT })), undefined);
});

test("a request carries the run's records as notes in their place, and no call or result under their names", async t => {
  const { addMessage, closeDb, createConversation, listMessages } = await import("../lib/storage/db.ts");
  const { beginRun } = await import("../lib/agent/runs.ts");
  const { executeRun } = await import("../lib/agent/execution.ts");
  const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
  const { appNotes, fakeProvider, reply, tempWorkspace, useProvider } = await import("./helpers.mjs");
  const { join } = await import("node:path");
  const original = { ...process.env }, temp = tempWorkspace();
  const provider = await fakeProvider((body, response) => body.stream ? reply(response, { content: "It is 17." })
    : response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] })));
  t.after(async () => {
    await provider.close(); closeDb(); temp.cleanup();
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  });
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Records fixture", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model"), runId = entry.run.id;
  // What a run leaves when Jev's review holds its answer back and the run goes on: the answer, the review, the lesson.
  const REVIEW = '{"status":"concern","detail":"Jev flagged a completion claim without supporting evidence.","decisions":{"unsupported_completion":"yes"}}';
  const LEARNED = '{"saved":1,"retired":0,"status":"saved"}';
  addMessage(conversation.id, "user", "How many seatings fit?", { runId });
  addMessage(conversation.id, "assistant", "It is 8.", { runId });
  addMessage(conversation.id, "assistant", "", { runId, toolCalls: JSON.stringify([call("jev_fixture", "review_answer")]) });
  addMessage(conversation.id, "tool", REVIEW, { runId, name: "review_answer", toolCallId: "jev_fixture", detail: "Jev flagged a claim.", state: "warning" });
  addMessage(conversation.id, "assistant", "", { runId, toolCalls: JSON.stringify([call(`learn_${runId}_fixture`, "learn_run")]) });
  addMessage(conversation.id, "tool", LEARNED, { runId, name: "learn_run", toolCallId: `learn_${runId}_fixture`, detail: "Saved one lesson.", state: "done" });
  const outcome = await executeRun(entry);
  assert.equal(outcome.run.status, "completed", outcome.run.error);
  const request = provider.requests.filter(body => body.stream).at(-1);
  assert.deepEqual(appNotes(request.messages).filter(text => text.startsWith("{")), [REVIEW, LEARNED], "each record once, in order, as recorded");
  const answered = request.messages.findIndex(message => message.role === "assistant" && message.content === "It is 8.");
  assert.ok(request.messages[answered + 1].content.endsWith(REVIEW), "the review follows the answer it is about");
  assert.ok(request.messages.every(message => message.role !== "tool" && !message.tool_calls), "nothing reads as a call the model made");
  // The chat and the stored rows keep the call and its result.
  assert.deepEqual(listMessages(conversation.id).filter(row => row.role === "tool").map(row => row.name), ["review_answer", "learn_run"]);
});
