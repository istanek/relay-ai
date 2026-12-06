// The records a run makes for itself under a name that is no tool (lib/prompt/appRecords.ts): stored and shown as a call
// and its result, read by the model as a note of the app. Owner decision 2026-12-06, after continued chats on a server
// that drops a call to a tool nobody offered ended with responses that held no text and no call.
import test from "node:test";
import assert from "node:assert/strict";
import { APP_RECORDS, appRecordNote } from "../lib/prompt/appRecords.ts";
import { RUN_RECORDS } from "../lib/tools/toolRegistry.ts";

const call = (id, name) => ({ id, type: "function", function: { name, arguments: "{}" } });
const record = { content: "" };
const RESULT = '{"detail":"The answer was cut off at the 4,096-token response limit.","instruction":"Continue exactly where it stopped.","noActionExecuted":true}';

test("a record of the run is a note that holds its result as recorded", () => {
  const results = { recover_1: { name: "recover_output", content: RESULT }, stream_recovery_1: { name: "recover_stream", content: '{"empty":true,"incompleteCallsExecuted":false,"instruction":"Continue."}' } };
  assert.deepEqual(appRecordNote(record, [call("recover_1", "recover_output")], id => results[id]), { name: "recover_output", text: RESULT });
  assert.deepEqual(appRecordNote(record, [call("stream_recovery_1", "recover_stream")], id => results[id]),
    { name: "recover_stream", text: '{"empty":true,"incompleteCallsExecuted":false,"instruction":"Continue."}' });
  // A result of an earlier build is given without the thought it carried.
  assert.equal(appRecordNote(record, [call("recover_1", "recover_output")], () => ({ name: "recover_output", content: '{"instruction":"Go on.","thinkingSoFar":"Case A=6"}' })).text, '{"instruction":"Go on."}');
});

test("every other row stays what it was", () => {
  const result = () => ({ name: "recover_output", content: RESULT });
  // A model's own call under that name carries the provider's id, and its result is the tool error the model must read.
  assert.equal(appRecordNote(record, [call("call_0", "recover_output")], result), undefined);
  assert.equal(appRecordNote({ content: "Working on it." }, [call("recover_1", "recover_output")], result), undefined, "a row with text is the model's");
  assert.equal(appRecordNote(record, [call("recover_1", "recover_output"), call("recover_2", "recover_output")], result), undefined);
  assert.equal(appRecordNote(record, [call("recover_1", "recover_output")], () => undefined), undefined, "no result");
  assert.equal(appRecordNote(record, [call("recover_1", "recover_output")], () => ({ name: "read_file", content: "{}" })), undefined);
  assert.equal(appRecordNote(record, [call("verify_1", "verify_task")], () => ({ name: "verify_task", content: "{}" })), undefined, "a tool the model is offered");
  assert.equal(appRecordNote(record, [call("recover_1", "constructor")], () => ({ name: "constructor", content: "{}" })), undefined);
  assert.equal(appRecordNote(record, [], result), undefined);
});

test("the records are names the tool registry keeps for the run, never tools", () => {
  for (const name of Object.keys(APP_RECORDS)) assert.ok(RUN_RECORDS.includes(name), name);
});
