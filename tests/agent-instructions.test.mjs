import test from "node:test";
import assert from "node:assert/strict";
import { fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";
import { getBot, saveBot, botHistory } from "../lib/team/bots.ts";
import { createConversation, addMessage, closeDb, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { saveHarnessSettings, harnessSettings } from "../lib/storage/harnessSettings.ts";

test("the agent loop translates a teammate through the roster without searching the workspace", async () => {
  const temp = tempWorkspace();
  const translated = "Analyse game mechanics. Keep the names of all players unchanged.";
  let promised = false;
  const provider = await fakeProvider((body, response) => {
    const tools = body.messages.filter(m => m.role === "tool");
    if (!tools.length) return reply(response, { calls: [{ name: "read_bot_instructions", args: { id: "coder" } }] });
    if (!promised) {
      promised = true;
      return reply(response, { content: "I will now save the translation." });
    }
    if (tools.length === 1) return reply(response, { calls: [{ name: "update_bot", args: { id: "coder", instructions: translated } }] });
    return reply(response, { content: "I updated Hideo's instructions in English." });
  });
  try {
    useProvider(provider.url);
    saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
    saveBot({ ...getBot("coder"), name: "Hideo", instructions: "Review game mechanics and preserve all player names." });
    const chat = createConversation("Edit Hideo", "spark");
    const entry = beginRun(chat.id, temp.path, "test", "test-model", 20);
    addMessage(chat.id, "user", "Translate the instructions of bot Hideo into English.", { runId: entry.run.id });
    const { run } = await executeRun(entry);
    assert.equal(run.status, "completed");
    assert.equal(promised, true);
    const tools = listMessages(chat.id).filter(r => r.role === "tool");
    assert.deepEqual(tools.map(r => [r.name, r.state]), [["read_bot_instructions", "done"], ["update_bot", "done"]]);
    assert.equal(getBot("coder").instructions, translated);
    assert.equal(botHistory("coder")[0].author, "agent");
    assert.ok(provider.requests.some(body => body.tools?.some(t => t.function.name === "read_bot_instructions")));
  } finally { closeDb(); await provider.close(); temp.cleanup(); }
});

test("a missing first read gets a bounded recovery and a read after saving never reopens the edit", async () => {
  const temp = tempWorkspace();
  const provider = await fakeProvider((body, response) => {
    const tools = body.messages.filter(m => m.role === "tool");
    const calls = body.messages.filter(m => m.role === "assistant");
    if (!tools.length && !calls.length) return reply(response, { content: "I do not have the instructions." });
    if (!tools.length || tools.length === 2) return reply(response, { calls: [{ name: "read_bot_instructions", args: { id: "coder" } }] });
    if (tools.length === 1) return reply(response, { calls: [{ name: "update_bot", args: { id: "coder", instructions: "Review gameplay." } }] });
    return reply(response, { content: "Saved the revised instructions." });
  });
  try {
    useProvider(provider.url);
    saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
    saveBot({ ...getBot("coder"), name: "Hideo", instructions: "Analyse game mechanics." });
    const chat = createConversation("Editor", "spark");
    const entry = beginRun(chat.id, temp.path, "test", "test-model", 20);
    addMessage(chat.id, "user", "Rewrite the instructions of bot Hideo.", { runId: entry.run.id });
    const { run } = await executeRun(entry);
    assert.equal(run.status, "completed");
    assert.equal(getBot("coder").instructions, "Review gameplay.");
    assert.equal(provider.requests.length, 5);
    assert.equal(provider.requests[1].tool_choice?.function.name, "read_bot_instructions");
  } finally { closeDb(); await provider.close(); temp.cleanup(); }
});
