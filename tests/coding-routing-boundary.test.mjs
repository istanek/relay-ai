import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace, fakeProvider, reply, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listConversations, listMessages, listRuns, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { codingStore, codingTask, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { publishCodeProgress } from "../lib/agent/codeProgress.ts";
import { POST as createChat } from "../app/api/conversations/route.ts";
import { GET as getChat } from "../app/api/conversations/[id]/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { GET as workers } from "../app/api/runs/[id]/workers/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  closeDb(); delete globalThis.sparkCodeProgress;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const pair = { orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1, autoRouting: true };
const req = (path, body) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });
async function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => reply(response, { content: "This fixture does not implement the task." }));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: "4" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  const ids = ["spark", "coder", "artist"];
  setSetting("bot_profiles", JSON.stringify(ids.map(id => ({ ...getBot(id === "artist" ? "spark" : id), id, name: id, endpoint: "test", model: `${id}-model`, teammates: ids.filter(other => other !== id) }))));
  saveCodingOrchestrationConfig(pair);
  return { temp, provider };
}
async function createRouted(mode = "auto") {
  const response = await createChat(req("conversations", { bot_id: "artist", codingTask: true, codingMode: mode, codingSourceBotId: "artist" }));
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).conversation;
}

test("coding cannot silently switch the responsible bot inside an unrouted chat and expose its earlier history", async () => {
  const { provider } = await setup();
  for (const bot of ["artist", "coder"]) {
    const source = createConversation("Unrouted private discussion", bot);
    addMessage(source.id, "user", "PREVIOUS_PRIVATE_DISCUSSION_SENTINEL");
    const response = await chat(req("chat", { conversationId: source.id, codingTask: true, codingMode: "manual", message: { content: "Create a calculator app." } }));
    assert.equal(response.status, 400); assert.equal(listRuns(source.id).length, 0);
    assert.deepEqual(listMessages(source.id).map(row => row.content), ["PREVIOUS_PRIVATE_DISCUSSION_SENTINEL"]);
  }
  assert.equal(provider.requests.length, 0);
});

test("disabling automatic routing before creation refuses the stale automatic choice while explicit manual mode still works", async () => {
  const { provider } = await setup();
  saveCodingOrchestrationConfig({ ...pair, autoRouting: false });
  const before = listConversations().length;
  const rejected = await createChat(req("conversations", { bot_id: "artist", codingTask: true, codingMode: "auto", codingSourceBotId: "artist" }));
  assert.equal(rejected.status, 400); assert.match((await rejected.json()).error, /automatic.*disabled/i);
  assert.equal(listConversations().length, before);
  const manual = await createRouted("manual"); assert.equal(manual.bot_id, "artist");
  assert.equal(provider.requests.length, 0);
});

test("disabling automatic routing after creation refuses the first automatic send before a model request", async () => {
  const { provider } = await setup(), conversation = await createRouted();
  saveCodingOrchestrationConfig({ ...pair, autoRouting: false });
  for (const mode of [{ codingMode: "auto" }, {}]) {
    const response = await chat(req("chat", { conversationId: conversation.id, codingTask: true, ...mode, message: { content: "Create a calculator app." } }));
    assert.equal(response.status, 400); assert.match((await response.json()).error, /automatic.*disabled/i);
  }
  assert.equal(provider.requests.length, 0); assert.equal(listRuns(conversation.id).length, 0); assert.deepEqual(listMessages(conversation.id), []);
});

function keepRun(entry) {
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return entry;
}
async function workerFixture() {
  const { temp } = await setup();
  const conversation = createConversation("Coding root", "coder");
  const parent = keepRun(beginRun(conversation.id, temp.path, "test", "spark-model", undefined, { botId: "spark" }));
  pinCodingConfig(parent.run.id, prepareCodingConfig());
  const addChild = (title, coding) => {
    const childConversation = createConversation(title, "coder");
    const entry = keepRun(beginRun(childConversation.id, temp.path, "test", "coder-model", undefined, { parentRunId: parent.run.id, botId: "coder" }));
    db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(entry.run.id, parent.run.id, title);
    if (coding) codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(entry.run.id, codingTask(parent.run.id).taskId, parent.run.id, 1);
    addMessage(childConversation.id, "assistant", title, { runId: entry.run.id, state: "active", reasoning: "PRIVATE_REASONING" });
    return entry;
  };
  return { temp, conversation, parent, codingChild: addChild("Writing the source", true), consultation: addChild("Read-only source consultation", false) };
}

test("worker DTO marks actual coding membership instead of every same-bot read-only consultation", async () => {
  const { parent, codingChild, consultation } = await workerFixture();
  const response = await workers(new Request("http://localhost"), { params: Promise.resolve({ id: parent.run.id }) });
  const data = await response.json();
  const implementation = data.workers.find(row => row.id === codingChild.run.id), advice = data.workers.find(row => row.id === consultation.run.id);
  assert.equal(implementation.coding, true); assert.equal(implementation.liveAnswer, "Writing the source");
  assert.notEqual(advice.coding, true); assert.equal(advice.liveAnswer, undefined);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_REASONING/);
});

test("reopening a coding root restores the active child's live code preview", async () => {
  const { temp, conversation, parent, codingChild } = await workerFixture();
  const preview = { id: "draft-1", runId: codingChild.run.id, root: temp.path, path: "calculator.html", content: "<!doctype html><title>Calculator", phase: "generating", operation: "write" };
  publishCodeProgress(preview, () => {});
  const response = await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) });
  const data = await response.json();
  assert.deepEqual(data.codePreview, { ...preview, parentRunId: parent.run.id });
  assert.equal(data.conversation.bot_id, "coder");
});

test("an ordinary follow-up preserves per-run coding team metadata for earlier worker activity", async () => {
  const { temp, conversation, parent, codingChild, consultation } = await workerFixture();
  for (const entry of [codingChild, consultation, parent]) { finishRun(entry.run.id, "done"); entry.dispose(); }
  const ordinary = keepRun(beginRun(conversation.id, temp.path, "test", "coder-model", undefined, { botId: "coder" }));
  const response = await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) });
  const data = await response.json();
  assert.equal(data.conversation.coding, undefined);
  assert.deepEqual(data.runs.find(run => run.id === parent.run.id).coding, { orchestratorBotId: "spark", workerBotId: "coder" });
  assert.equal(data.runs.find(run => run.id === ordinary.run.id).coding, undefined);
});
