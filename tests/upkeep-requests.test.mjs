// A model request the app makes by itself outside any run (withUpkeepUsage in lib/team/taskUsageContext.ts): it is
// recorded without a run, counted in the hour of work without the user, and waits behind a request someone is waiting
// for. The memory upkeep's merge of notes (lib/memory/memoryMerge.ts) is the first such request.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, db, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { completeText, resolveEndpoint } from "../lib/models/provider.ts";
import { withTaskUsageContext, withUpkeepUsage } from "../lib/team/taskUsageContext.ts";
import { unattendedRequestsSince, upkeepRequestsSince } from "../lib/team/taskCoordinator.ts";
import { autonomyState } from "../lib/team/autonomy.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
/** A model server on this machine that answers each short completion as `handler` says; it serves one request at a time. */
async function setup(handler = () => ({})) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(async (body, response) => {
    const answer = await handler(body);
    if (answer.status) { response.writeHead(answer.status); return void response.end("The server refused."); }
    response.end(JSON.stringify({ choices: [{ message: { content: answer.content ?? "Done." }, finish_reason: "stop" }],
      ...(answer.usage === null ? {} : { usage: answer.usage ?? { prompt_tokens: 41, completion_tokens: 7 } }) }));
  });
  cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  return { temp, provider };
}
const ask = text => completeText(resolveEndpoint("test"), "test-model", "Answer briefly.", text);
const upkeep = (text, purpose = "memory_maintenance", botId = "spark") => withUpkeepUsage({ purpose, botId }, () => ask(text));
const rows = () => upkeepRequestsSince(0).map(({ created, ...row }) => ({ ...row, recent: created > Date.now() - 60_000 }));

test("the app's own request outside a run is recorded with what it was for, and counted in the hour of work without the user", async () => {
  await setup(body => /fail/.test(JSON.stringify(body.messages)) ? { status: 503 } : {});
  assert.equal(unattendedRequestsSince(0), 0);
  assert.equal(await upkeep("Tidy these notes."), "Done.");
  assert.deepEqual(rows(), [{ purpose: "memory_maintenance", botId: "spark", endpoint: "test", model: "test-model", promptTokens: 41, completionTokens: 7, error: "", recent: true }]);
  assert.equal(unattendedRequestsSince(0), 1);
  assert.equal(autonomyState().requestsLastHour, 1);
  // With a limit of one request an hour, the hour is full: whoever starts work without the user is told so.
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 1 });
  assert.equal(autonomyState().limitReached, true);
  assert.equal(unattendedRequestsSince(Date.now() + 1000), 0, "only the requests of the hour that is asked for");

  // A request that fails is a request that was made: recorded with how it failed, once for each attempt that was sent.
  await assert.rejects(upkeep("This one will fail.", "memory_maintenance", "elon"));
  const failed = rows().filter(row => row.botId === "elon");
  assert.ok(failed.length >= 1 && failed.every(row => row.error === "HTTP 503" && row.promptTokens === null), JSON.stringify(failed));
  assert.deepEqual(rows().filter(row => row.botId === "spark").map(row => [row.error, row.promptTokens]), [["", 41]]);
  assert.equal(unattendedRequestsSince(0), 1 + failed.length);
  assert.ok(!JSON.stringify(db().prepare("SELECT * FROM upkeep_requests").all()).includes("Tidy"), "no word of the request is kept");
});

test("a request outside that scope is not recorded, and inside a run the run's own accounting stands", async () => {
  const { temp } = await setup();
  await ask("A title for a chat.");
  assert.deepEqual(rows(), [], "a short completion of the app that nobody marked is not counted, as before");
  const chat = createConversation("A chat", "spark"), entry = beginRun(chat.id, temp.path, "test", "test-model");
  cleanups.push(() => entry.dispose());
  await withTaskUsageContext(entry.run.id, () => upkeep("Inside a run."));
  finishRun(entry.run.id, "completed");
  assert.deepEqual(rows(), []);
  assert.equal(db().prepare("SELECT count(*) AS n FROM task_usage WHERE run_id=?").get(entry.run.id).n, 1, "the run was charged, as for any of its requests");
  assert.equal(unattendedRequestsSince(0), 0, "and a chat a person started is not work without the user");
});

test("the app's own request waits behind a request someone is waiting for", async () => {
  const arrived = [], gates = new Map();
  const held = text => new Promise(resolve => gates.set(text, resolve));
  await setup(async body => {
    const text = body.messages.at(-1).content;
    arrived.push(text);
    if (text === "first") await held("first");
    return { content: text };
  });
  const until = async done => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(done()); };
  // The one place is taken; then the app's own request arrives, and after it a request of a chat.
  const first = ask("first");
  await until(() => arrived.length === 1);
  const own = upkeep("the app's own");
  await new Promise(resolve => setTimeout(resolve, 50));
  const person = ask("a person's");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(arrived, ["first"], "both wait for the place");
  gates.get("first")();
  assert.deepEqual(await Promise.all([first, own, person]), ["first", "the app's own", "a person's"]);
  assert.deepEqual(arrived, ["first", "a person's", "the app's own"], "the person's request went first, though it came later");
});
