import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, db, listConversations } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { createTask, scheduledTasks } from "../lib/team/scheduledTasks.ts";
import { POST } from "../app/api/tasks/review/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const clear = { status: "clear", explanation: "The goal and inputs are specified.", suggestion: null, questions: [] };
const proposal = { status: "needs_clarification", explanation: "The summary format can be clearer.", suggestion: "Summarize the supplied notes as a brief with key decisions and open questions.", questions: ["Which notes should be used?"] };
const draft = (extra = {}) => ({ bot_id: "coder", name: "Daily brief", prompt: "Summarize my notes and include decisions and questions.", endpoint: "test", model: "task-specific-model", workspace: "C:/mock-workspace",
  schedule: { kind: "cron", start: "2026-10-01T09:00", interval: 60, cron: "0 9 * * 1-5", timezone: "Europe/Prague" }, ...extra });
function request(body, options = {}) { return new Request("http://localhost/api/tasks/review", { method: "POST", headers: { "content-type": "application/json", ...options.headers }, body: typeof body === "string" ? body : JSON.stringify(body), signal: options.signal }); }
function respond(response, value, finish = "stop") { response.end(JSON.stringify({ choices: [{ message: { content: typeof value === "string" ? value : JSON.stringify(value) }, finish_reason: finish }] })); }
async function setup(handler = (_body, response) => respond(response, proposal)) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path });
  return { temp, provider };
}
test("review uses the task model and bot context, without tools or task/conversation writes", async () => {
  const { temp, provider } = await setup();
  saveBot({ ...getBot("coder"), endpoint: "test", model: "different-profile-model" });
  const task = createTask({ name: "Existing", prompt: "Keep original.", model: "test-model", endpoint: "test", workspace: temp.path, next_run: Date.now() + 86400000, interval_minutes: 0, bot_id: "coder" });
  const before = scheduledTasks(); const changes = db().prepare("SELECT total_changes() AS n").get().n;
  const response = await POST(request(draft())); assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).review, proposal);
  const body = provider.requests[0]; assert.equal(body.model, "task-specific-model"); assert.equal(body.stream, false); assert.equal(body.tools, undefined);
  const input = JSON.parse(body.messages[1].content); assert.equal(input.bot.name, "Forge"); assert.equal(input.task.schedule.cron, "0 9 * * 1-5");
  assert.match(body.messages[0].content, /language of the task instructions/); assert.match(body.messages[0].content, /Never invent/);
  assert.deepEqual(scheduledTasks(), before); assert.equal(scheduledTasks()[0].id, task.id); assert.deepEqual(listConversations(), []);
  assert.equal(db().prepare("SELECT total_changes() AS n").get().n, changes);
});
test("clear tasks produce no rewrite, and unresolved questions can stand alone", async () => {
  await setup((_body, response, count) => respond(response, count === 1 ? clear : { ...proposal, suggestion: null }));
  assert.deepEqual((await (await POST(request(draft()))).json()).review, clear);
  const result = (await (await POST(request(draft()))).json()).review; assert.equal(result.suggestion, null); assert.equal(result.questions.length, 1);
});
test("review rejects cross-origin, malformed and oversized drafts before calling a provider", async () => {
  const { provider } = await setup();
  assert.equal((await POST(request(draft(), { headers: { origin: "https://evil.test" } }))).status, 403);
  assert.equal((await POST(request(draft(), { headers: { "content-type": "text/plain" } }))).status, 403);
  for (const body of ["{", null, [], draft({ prompt: " " }), draft({ prompt: "x".repeat(20001) }), draft({ model: "" }), draft({ bot_id: "missing" }), draft({ endpoint: "missing" }), draft({ schedule: { kind: "nope" } }), draft({ schedule: { ...draft().schedule, kind: ["cron"] } }), "x".repeat(40001)]) {
    assert.equal((await POST(request(body))).status, 400);
  }
  assert.equal(provider.requests.length, 0);
});
test("malformed, contradictory and overlong model output is never a suggestion", async () => {
  const values = ["not json", "null", { ...proposal, status: "approved" }, { ...proposal, status: ["needs_clarification"] }, { ...proposal, explanation: "" }, { ...proposal, suggestion: "x".repeat(20001) }, { ...clear, questions: ["Unknown input?"] }, { ...clear, suggestion: "Changed" }, { ...proposal, questions: Array(7).fill("Missing?") }, { ...proposal, questions: [42] }, { ...proposal, suggestion: draft().prompt, questions: [] }];
  await setup((_body, response, count) => respond(response, values[count - 1]));
  for (const value of values) { const response = await POST(request(draft())); assert.equal(response.status, 502, JSON.stringify(value)); const data = await response.json(); assert.equal(data.review, undefined); assert.match(data.error, /unchanged/); }
});
test("fenced JSON is accepted, but a provider-truncated response is rejected", async () => {
  await setup((_body, response, count) => respond(response, count === 1 ? "```json\n" + JSON.stringify(clear) + "\n```" : proposal, count === 1 ? "stop" : "length"));
  assert.deepEqual((await (await POST(request(draft()))).json()).review, clear);
  assert.equal((await POST(request(draft()))).status, 502);
});
test("provider failures do not reveal echoed credentials or drafts", async () => {
  await setup((_body, response) => { response.writeHead(401); response.end("private-api-key fixture and full private draft"); });
  const response = await POST(request(draft())); assert.equal(response.status, 502); assert.doesNotMatch(await response.text(), /private-api-key|full private draft/);
});
test("cancelling an in-flight review ends it without returning a late suggestion", async () => {
  let started; const ready = new Promise(resolve => { started = resolve; });
  const { provider } = await setup((_body, _response) => started());
  const controller = new AbortController(), pending = POST(request(draft(), { signal: controller.signal }));
  await ready; controller.abort(); const response = await pending;
  assert.equal(response.status, 499); assert.equal((await response.json()).review, undefined); assert.equal(provider.requests.length, 1); assert.deepEqual(scheduledTasks(), []);
});
