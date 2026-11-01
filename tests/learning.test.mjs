import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, finishRun } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { learnFromRun, setLearningEnabled } from "../lib/learning.ts";
import { listAgentMemories, putAgentMemory } from "../lib/agentMemory.ts";
import { resolveEndpoint } from "../lib/provider.ts";
import { shareProjectKnowledge, saveProjectKnowledge, listProjectKnowledge } from "../lib/projectKnowledge.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: join(temp.path, "workspace"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  mkdirSync(process.env.AGENT_WORKSPACE);
  return process.env.AGENT_WORKSPACE;
}
function completed(root, botId = "coder") {
  const conversation = createConversation("Learning fixture", botId), entry = beginRun(conversation.id, root, "test", "test");
  addMessage(conversation.id, "user", "Oprav build skript", { runId: entry.run.id });
  addMessage(conversation.id, "assistant", "Hotovo.", { runId: entry.run.id, botSnapshot: JSON.stringify({ id: botId }) });
  finishRun(entry.run.id, "completed"); entry.dispose();
  return { conversation, run: entry.run };
}
async function model(answer) {
  const requests = [];
  const mock = await fakeProvider(async (body, response) => { requests.push(body); response.end(JSON.stringify({ choices: [{ message: { content: typeof answer === "function" ? answer(body) : answer } }] })); });
  cleanups.push(() => mock.close()); process.env.LLM_TEST_URL = mock.url;
  return { requests };
}

test("a specialist learns from a single tool result, keeps the lesson kind, and quotes match across whitespace and case", async () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  const source = addMessage(conversation.id, "tool", '{"stdout":"Build OK:\\n  npm run build finished in 41s","exitCode":0}', { name: "run_command", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  const { requests } = await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "build check", note: "Po úpravě build skriptu stačí spustit npm run build; trvá asi 41 sekund a hlásí Build OK.", sourceId: source.id, quote: "NPM RUN BUILD   finished in 41s" },
    { kind: "workspace", topic: "invented", note: "This lesson has no supporting quote and must not be saved at all.", sourceId: source.id, quote: "something the tool never printed" },
  ], retire: [] }));
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder");
  assert.deepEqual([outcome.status, outcome.saved, outcome.retired], ["saved", 1, 0]);
  const notes = listAgentMemories(root, "", "coder");
  assert.equal(notes.length, 1); assert.match(notes[0].key, /^learned:build check:/); assert.match(notes[0].value, /^Agent-derived method lesson \(recheck before reuse\): Po úpravě/);
  assert.equal(listAgentMemories(root, "", "spark").length, 0, "Lessons belong to the bot that did the work.");
  const sent = JSON.parse(requests[0].messages.at(-1).content);
  assert.equal(sent.bot, "coder"); assert.equal(sent.evidence.length, 1); assert.equal(sent.evidence[0].id, source.id); assert.deepEqual(sent.existing, []);
  assert.match(requests[0].messages[0].content, /workspace lesson.*method lesson/s);
});

test("the run's evidence can retire the bot's own stale note, but never a user note or without a matching quote", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true, "spark");
  const stale = putAgentMemory({ scope: "workspace", key: "defuddle_cli_installed", value: "Defuddle CLI is installed globally and works." }, root, { conversationId: conversation.id }, "spark");
  const mine = putAgentMemory({ scope: "workspace", key: "team_rule", value: "The user wants build commands to run without prompts." }, root, undefined, "spark");
  const fresh = putAgentMemory({ scope: "workspace", key: "layout", value: "Sources live under src/ and tests under tests/." }, root, { conversationId: conversation.id }, "spark");
  assert.equal(stale.author, "agent"); assert.equal(mine.author, "user");
  const source = addMessage(conversation.id, "tool", '{"stdout":"","stderr":"defuddle: command not found","exitCode":127}', { name: "run_command", state: "done", runId: run.id });
  await model(JSON.stringify({ lessons: [], retire: [
    { id: stale.id, reason: "The command is no longer installed on this machine.", sourceId: source.id, quote: "defuddle: command not found" },
    { id: mine.id, reason: "Contradicted by the same output.", sourceId: source.id, quote: "defuddle: command not found" },
    { id: fresh.id, reason: "No quote supports this retirement.", sourceId: source.id, quote: "src/ was deleted" },
  ] }));
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "spark");
  assert.deepEqual([outcome.status, outcome.saved, outcome.retired], ["saved", 0, 1]);
  assert.deepEqual(listAgentMemories(root, "", "spark").map(note => note.key).sort(), ["layout", "team_rule"]);
});

test("automatic retirement preserves a source note explicitly shared and edited by the user", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true, "spark");
  const note = putAgentMemory({ scope: "workspace", key: "build command", value: "Use legacy-build for the renderer." }, root, { conversationId: conversation.id }, "spark");
  const shared = shareProjectKnowledge(root, { botId: "spark", noteId: note.id, expectedUpdated: note.updated });
  saveProjectKnowledge(root, { id: shared.id, expectedRevision: shared.revision, title: shared.title, content: "The user selected npm run build instead." });
  const source = addMessage(conversation.id, "tool", '{"stderr":"legacy-build: command not found","exitCode":127}', { name: "run_command", state: "done", runId: run.id });
  await model(JSON.stringify({ lessons: [], retire: [{ id: note.id, reason: "The old build command is unavailable.", sourceId: source.id, quote: "legacy-build: command not found" }] }));
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "spark");
  assert.equal(outcome.retired, 0);
  assert.ok(listAgentMemories(root).some(item => item.id === note.id));
  assert.equal(listProjectKnowledge(root)[0].content, "The user selected npm run build instead.");
});

test("bookkeeping rows are not evidence, and a fenced or padded JSON answer still parses", async () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  addMessage(conversation.id, "tool", '{"saved":1}', { name: "learn_run", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  addMessage(conversation.id, "tool", '{"notes":[]}', { name: "memory", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  const { requests } = await model("{}");
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder")).status, "nothing-to-learn");
  assert.equal(requests.length, 0, "Without task evidence no model request is made.");
  const source = addMessage(conversation.id, "tool", '{"path":"README.md","content":"Run tests with node scripts/test.mjs"}', { name: "read_file", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  await model("Here is the memory:\n```json\n" + JSON.stringify({ lessons: [{ kind: "workspace", topic: "tests", note: "Tests run with node scripts/test.mjs, as the README states.", sourceId: source.id, quote: "node scripts/test.mjs" }] }) + "\n```");
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder")).saved, 1);
  assert.match(listAgentMemories(root, "", "coder")[0].value, /Agent-derived workspace lesson/);
});
