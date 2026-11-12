import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation } from "../lib/storage/db.ts";
import { executeTool } from "../lib/tools/tools.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const context = { conversationId: "unused" };

test("argument validation states the bound and what was received, so the model corrects it in one round", async () => {
  await assert.rejects(executeTool("web_search", { query: "" }, context), /web_search\.query must be a string of the allowed length \(at least 1 character\); received 0 characters\./);
  await assert.rejects(executeTool("handoff_to_bot", { bot_id: "forge", reason: 7 }, context), /handoff_to_bot\.reason must be a string of the allowed length \(at least 1 character and at most 500 characters\); received a number\./);
  await assert.rejects(executeTool("read_file", { path: "x", max_lines: 5000 }, context), /read_file\.max_lines must be an integer from 1 to 2000; received 5000\./);
  await assert.rejects(executeTool("update_plan", { steps: new Array(13).fill({ step: "s", status: "pending" }) }, context), /update_plan\.steps must be an array with at most 12 items; received 13 items\./);
  await assert.rejects(executeTool("update_plan", { steps: [{ step: "s", status: "later" }] }, context), /status must be one of pending, in_progress, completed; received "later"\./);
  await assert.rejects(executeTool("read_file", { path: "x", lines: 3 }, context), /read_file\.lines is unknown\. Allowed: path, start_line, max_lines, start_column\./);
});

test("an over-long handoff reason is shortened to the display limit instead of costing the round", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  const conversation = createConversation("Handoff reason");
  const identity = id => ({ id, name: id, avatar: "S", color: "#000" });
  let received;
  const outcome = await executeTool("handoff_to_bot", { bot_id: "forge", reason: "r".repeat(900) }, { conversationId: conversation.id, workspace: temp.path,
    handoff: async (id, reason) => { received = reason; return { from: identity("spark"), to: identity(id), reason }; } });
  assert.equal(received.length, 500); assert.ok(received.endsWith("…"));
  assert.equal(outcome.result.approved, true); assert.equal(outcome.result.active_bot_id, "forge");
  assert.equal(outcome.result.handoff.reason, received, "The recorded reason is the shortened text actually shown to the user.");
});

test("a list sent as its JSON text is taken as the list; text that is not one is still refused", async () => {
  const thirteen = JSON.stringify(new Array(13).fill({ step: "s", status: "pending" }));
  await assert.rejects(executeTool("update_plan", { steps: thirteen }, context), /update_plan\.steps must be an array with at most 12 items; received 13 items\./);
  await assert.rejects(executeTool("update_plan", { steps: "[first, second" }, context), /update_plan\.steps must be an array with at most 12 items; received a string\./);
  await assert.rejects(executeTool("update_plan", { steps: '{"step":"s"}' }, context), /received a string\./, "an object is not a list");
  await assert.rejects(executeTool("read_file", { path: '["a.txt"]' }, { conversationId: "unused", workspace: tempDir() }), /ENOENT|not found|does not exist|No such/i, "a text field keeps its text");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  const conversation = createConversation("Plan as text");
  const outcome = await executeTool("update_plan", { steps: JSON.stringify([{ step: "Write the page", status: "in_progress" }]) }, { conversationId: conversation.id, workspace: temp.path });
  assert.deepEqual(outcome.result.steps, [{ step: "Write the page", status: "in_progress" }]);
});
function tempDir() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); return temp.path; }
