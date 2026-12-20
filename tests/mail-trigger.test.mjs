// A scheduled task with a condition on new mail (lib/team/mailTrigger.ts; N5 of the owner's plan for persistent agents,
// his word of 2026-12-18): the scheduler asks Gmail which message ids match the task's search, an occurrence without
// new mail is passed over, and the run is told the search and a number, nothing a message says. Which accounts it may
// ask is the policy's (googleTaskMailAccounts in lib/integrations/googleWorkspacePolicy.ts, tested in google-policy).
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { getBot } from "../lib/team/bots.ts";
import { changeTask, createTask, scheduledTasks, settleTasks, stopScheduler, tickTasks, updateTask } from "../lib/team/scheduledTasks.ts";
import { checkTrigger, triggerChecked, triggerInput } from "../lib/team/taskTrigger.ts";
import { MAIL_IDS, MAIL_MARGIN_MS, mailInput, mailState, triggerMail } from "../lib/team/mailTrigger.ts";
import { scheduledRunInstruction } from "../lib/prompt/prompts.ts";
import { RUN_CONTEXT_LABEL } from "../lib/prompt/runContext.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { writeGoogleCredential } from "../lib/integrations/googleCredentialStore.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";
import { googleTaskMailAccounts } from "../lib/integrations/googleWorkspacePolicy.ts";
import { exportBotBundle, importBotBundle, previewBotImport } from "../lib/team/botTransfer.ts";
import { GET } from "../app/api/tasks/route.ts";

const original = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  globalThis.fetch = originalFetch;
  await globalThis.__sparkChatStopGoogle?.();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of ["sparkTaskStopped", "sparkTaskJobs", "sparkLocalProbe", "sparkTaskContinueSeen", "sparkTaskNoContinue", "sparkMailLister", "sparkMailChecks",
    "__sparkChatGoogleSecureStorage", "__sparkChatGoogleRuntimes", "sparkToolApprovals", "sparkBotTransferPreviews"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const bodies = [], provider = await fakeProvider((body, response) => { bodies.push(body); reply(response, { content: "Filed." }); });
  cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { temp, bodies };
}
/** A connected account whose mail Spark may read. */
const account = (id, more = {}) => ({ id, subject: `${id}-subject`, email: `${id}@example.test`, grantedScopes: Object.values(GOOGLE_SERVICE_SCOPES).flat(),
  enabledServices: ["gmail"], grants: [{ botId: "spark", services: ["gmail"] }], calendarIds: ["primary"], status: "connected", connectedAt: Date.now(), updatedAt: Date.now(), ...more });
const connect = (...accounts) => setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts }));
/** Gmail's answer to a list of ids. The words a real answer never has here stand for anything a message says. */
const listed = (ids, more = {}) => new Response(JSON.stringify({ messages: ids.map(id => ({ id, threadId: `thread-of-${id}`, snippet: "SECRET WORDS OF A MESSAGE" })), ...more }));
/** The scheduler's question to Gmail is answered from `answers`, in order; an Error is thrown. */
function gmail(answers) {
  const calls = [];
  globalThis.sparkMailLister = async (accountId, url) => {
    calls.push({ accountId, url: new URL(url) });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return calls;
}
const fields = { name: "File the bills", prompt: "File the new bills.", endpoint: "test", model: "test-model", interval_minutes: 60, bot_id: "spark", trigger_mail: "from:billing@example.com" };
const mailWatcher = extra => createTask({ ...fields, next_run: Date.now() + 3_600_000, ...extra });
const taskNow = task => scheduledTasks().find(item => item.id === task.id);
const stateOf = task => JSON.parse(taskNow(task).trigger_state);
/** The task's occurrence is due now. */
const due = task => db().prepare("UPDATE scheduled_tasks SET next_run=? WHERE id=?").run(Date.now() - 1000, task.id);
const tick = async () => { tickTasks(); await settleTasks(); };
/** A tick asks Gmail; the next one, once the answer is there, acts on it. */
const twoTicks = async () => { await tick(); await new Promise(resolve => setTimeout(resolve, 20)); await tick(); };
const context = body => body.messages.filter(message => message.role === "user" && message.content.startsWith(RUN_CONTEXT_LABEL)).map(message => message.content).join("\n");
const runsOf = task => db().prepare("SELECT count(*) AS n FROM scheduled_task_runs WHERE task_id=?").get(task.id).n;

test("the search a task is saved with: one line without a date of its own, one condition, and only on a repeating task", () => {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup);
  assert.deepEqual(triggerInput({ mail: "  from:billing@example.com   has:attachment " }, temp.path, true), { kind: "mail", config: '{"query":"from:billing@example.com has:attachment"}' });
  assert.throws(() => triggerInput({ mail: "from:a@example.com" }, temp.path, false), /needs a repeating schedule/);
  assert.throws(() => triggerInput({ mail: "from:a@example.com", folder: "inbox" }, temp.path, true), /one condition: a folder, a page or new mail/);
  assert.throws(() => triggerInput({ mail: "from:a@example.com", page: "https://example.com/" }, temp.path, true), /one condition: a folder, a page or new mail/);
  assert.throws(() => triggerInput({ mail: 7 }, temp.path, true), /Give a Gmail search \(up to 500 characters\)/);
  assert.throws(() => mailInput("x".repeat(501)), /up to 500 characters/);
  assert.throws(() => mailInput("from:a@example.com\u0007"), /control characters/);
  for (const dated of ["from:a@example.com after:2026/12/01", "newer_than:2d", "label:bills (before:1700000000)", "-older_than:1y invoice"]) {
    assert.throws(() => mailInput(dated), /Leave after:, before:, older_than: and newer_than: out of the search/, dated);
  }
  assert.equal(mailInput("subject:(thereafter: plan)"), "subject:(thereafter: plan)", "a word that only ends like a date operator is not one");
  assert.equal(triggerMail({ trigger_kind: "mail", trigger_config: '{"query":"is:unread"}' }), "is:unread");
  assert.equal(triggerMail({ trigger_kind: "page", trigger_config: '{"query":"is:unread"}' }), null);
  assert.equal(triggerMail({ trigger_kind: "mail", trigger_config: "not json" }), null);
});

test("the first answer starts nothing, mail that was listed before is passed over, and new mail starts a run that is told the search and a number", async () => {
  const { bodies } = await setup(); connect(account("google_one"));
  const calls = gmail([listed(["m2", "m1"]), listed(["m2", "m1"]), listed(["m3", "m2", "m1"])]);
  const task = mailWatcher();
  assert.deepEqual([taskNow(task).trigger_kind, taskNow(task).trigger_config, taskNow(task).trigger_state], ["mail", '{"query":"from:billing@example.com"}', ""]);
  // The first answer is the baseline.
  const before = Date.now();
  due(task); await tick();
  assert.deepEqual([runsOf(task), bodies.length, calls.length], [0, 0, 1], "the tick asked and did not wait for the answer");
  await new Promise(resolve => setTimeout(resolve, 20)); await tick();
  assert.deepEqual([runsOf(task), bodies.length, taskNow(task).next_run > Date.now(), triggerChecked(taskNow(task)) > 0], [0, 0, true, true]);
  // What Gmail is asked: ids only, of what matches and arrived since the check, less the margin for mail on its way.
  const asked = calls[0].url, since = Number(/ after:(\d+)$/.exec(asked.searchParams.get("q"))[1]) * 1000;
  assert.deepEqual([calls[0].accountId, asked.origin + asked.pathname, asked.searchParams.get("maxResults"), asked.searchParams.get("fields"), [...asked.searchParams.keys()].sort()],
    ["google_one", "https://gmail.googleapis.com/gmail/v1/users/me/messages", String(MAIL_IDS), "messages(id),nextPageToken", ["fields", "maxResults", "q"]]);
  assert.match(asked.searchParams.get("q"), /^\(from:billing@example\.com\) after:\d+$/);
  assert.ok(since >= before - MAIL_MARGIN_MS - 1000 && since <= Date.now() - MAIL_MARGIN_MS, "since the check, less the margin");
  // The same messages: passed over.
  due(task); await twoTicks();
  assert.deepEqual([runsOf(task), bodies.length, calls.length], [0, 0, 2]);
  // One more: the task runs, and its run is told the search and how many.
  due(task); await twoTicks();
  assert.deepEqual([runsOf(task), calls.length], [1, 3]);
  assert.match(context(bodies[0]), /This run started because new mail matches the Gmail search "from:billing@example\.com": 1 new message since it was last checked\. Nothing of the mail is in this note: read it with your Gmail tools\./);
  assert.ok(!JSON.stringify(bodies).includes("SECRET WORDS") && !JSON.stringify(bodies).includes("thread-of-"), "nothing a message says reaches the model through the condition");
  assert.deepEqual([stateOf(task).seen, Object.keys(stateOf(task)).sort()], [{ google_one: ["m3", "m2", "m1"] }, ["checked", "seen", "since"]], "the task keeps message ids and two times");
  assert.ok(!taskNow(task).trigger_state.includes("SECRET") && !taskNow(task).trigger_state.includes("thread-of-"));
});

test("a check that fails starts nothing, keeps what was last seen, and the task's card says why", async () => {
  const { bodies } = await setup(); connect(account("google_one"));
  const calls = gmail([listed(["m1"]), new Error("Google service is unavailable. Check the account permissions or reconnect."),
    new Response('{"error":{"message":"PRIVATE WORDS OF AN ERROR"}}', { status: 503 }), new Response("not json"), listed(["m1"])]);
  const task = mailWatcher();
  due(task); await twoTicks();
  const seen = stateOf(task);
  due(task); await twoTicks();
  assert.deepEqual([runsOf(task), stateOf(task).seen, stateOf(task).since, stateOf(task).error],
    [0, seen.seen, seen.since, "Google service is unavailable. Check the account permissions or reconnect."]);
  due(task); await twoTicks();
  assert.match(stateOf(task).error, /^Gmail returned HTTP 503\./);
  assert.ok(!taskNow(task).trigger_state.includes("PRIVATE WORDS"), "nothing of an error's body is kept");
  due(task); await twoTicks();
  assert.equal(stateOf(task).error, "Gmail returned an invalid response.");
  const { tasks } = await (await GET()).json(), card = tasks.find(item => item.id === task.id);
  assert.deepEqual([card.trigger_mail, card.trigger_page, card.trigger_folder, card.trigger_error, card.trigger_state, card.trigger_checked > 0],
    ["from:billing@example.com", "", "", "Gmail returned an invalid response.", "", true], "the card gets the search and the reason, not the ids");
  // Answering again, with nothing new: passed over, and the failure is gone.
  due(task); await twoTicks();
  assert.deepEqual([runsOf(task), bodies.length, stateOf(task).error, calls.length], [0, 0, undefined, 5]);
  // The bot's access to the mail was taken away: Gmail is not asked at all.
  connect(account("google_one", { grants: [{ botId: "spark", services: ["calendar"] }] }));
  due(task); await twoTicks();
  assert.deepEqual([runsOf(task), calls.length], [0, 5]);
  assert.equal(stateOf(task).error, "No Google account whose mail this task's bot may read. Allow it in Settings > Google Workspace, then save the task again.");
});

test("a failed first check leaves no baseline: the next answer is the baseline and starts nothing", async () => {
  const { bodies } = await setup(); connect(account("google_one"));
  gmail([new Error("fetch failed"), listed(["m2", "m1"]), listed(["m3", "m2", "m1"])]);
  const task = mailWatcher();
  due(task); await twoTicks();
  assert.deepEqual([stateOf(task).since, stateOf(task).seen, stateOf(task).error], [0, {}, "fetch failed"]);
  due(task); await twoTicks();
  assert.deepEqual([runsOf(task), bodies.length, stateOf(task).seen], [0, 0, { google_one: ["m2", "m1"] }]);
  due(task); await twoTicks();
  assert.equal(runsOf(task), 1);
});

test("Gmail is asked once an occurrence: new mail seen while the task could not start is kept and starts the run afterwards", async () => {
  const { temp, bodies } = await setup(); connect(account("google_one"));
  const calls = gmail([listed(["m1"]), listed(["m2", "m1"])]);
  const task = mailWatcher();
  due(task); await twoTicks();
  // Another scheduled task is working: one scheduled run at a time.
  const other = createTask({ name: "Other", prompt: "Work.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60, bot_id: "spark" });
  const conversation = createConversation("Task: Other", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Work.", { runId: entry.run.id });
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(other.id, entry.run.id);
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=? WHERE id=?").run(entry.run.id, entry.run.id, other.id);
  due(task); await twoTicks(); await tick(); await tick();
  assert.deepEqual([runsOf(task), bodies.length, calls.length, stateOf(task).seen], [0, 0, 2, { google_one: ["m1"] }], "not claimed, not asked again, and what was seen has not moved");
  finishRun(entry.run.id, "completed"); entry.dispose();
  await tick();
  assert.deepEqual([runsOf(task), calls.length, stateOf(task).seen], [1, 2, { google_one: ["m2", "m1"] }]);
  assert.match(context(bodies[0]), /1 new message since it was last checked/);
});

test("Run now does not ask Gmail: the run starts at once and is told it was started by hand", async () => {
  const { bodies } = await setup(); connect(account("google_one"));
  const calls = gmail([]);
  const task = mailWatcher();
  changeTask(task.id, "run"); await tick();
  assert.deepEqual([runsOf(task), calls.length], [1, 0]);
  assert.match(context(bodies[0]), /This task runs when new mail matches the Gmail search "from:billing@example\.com"; this run was started by hand, without asking Gmail\./);
});

test("each account pinned at the last save is asked, a full list says at least, and the ids kept stay bounded", async () => {
  const { bodies } = await setup(); connect(account("google_one"));
  const many = Array.from({ length: MAIL_IDS }, (_, index) => `n${index}`);
  const calls = gmail([listed(["m1"]), listed(["m1"]), listed(["m1"]), listed(["t1"]), listed(many, { nextPageToken: "more" }), listed(["u1", "t1"])]);
  const task = mailWatcher();
  due(task); await twoTicks();
  // A second account, connected after the task was saved, is not asked until the user saves the task again.
  connect(account("google_one"), account("google_two"));
  due(task); await twoTicks();
  assert.deepEqual(calls.map(call => call.accountId), ["google_one", "google_one"]);
  updateTask(task.id, { ...fields, next_run: taskNow(task).next_run });
  due(task); await twoTicks();
  assert.deepEqual([calls.slice(2).map(call => call.accountId), runsOf(task)], [["google_one", "google_two"], 1], "mail in an account the last check did not know is new");
  assert.match(context(bodies[0]), /"from:billing@example\.com": 1 new message since/);
  // Fifty new in one account and one in the other: Gmail had more than it listed.
  due(task); await twoTicks();
  assert.equal(runsOf(task), 2);
  assert.match(context(bodies[1]), /"from:billing@example\.com": at least 51 new messages since it was last checked\./);
  assert.deepEqual([stateOf(task).seen.google_one.length, stateOf(task).seen.google_one.at(-1), stateOf(task).seen.google_two], [MAIL_IDS + 1, "m1", ["u1", "t1"]]);
  assert.equal(mailState(JSON.stringify({ since: 5, seen: { a: ["x", 7], b: "no" }, checked: 6 })).seen.a.length, 1, "what is read back is ids only");
});

test("the real request: a read-only list of ids with the account's own token, and nothing else is asked of Google", async () => {
  const { bodies } = await setup();
  const secrets = new Map();
  globalThis.__sparkChatGoogleSecureStorage = { isAvailable: () => true,
    encrypt(value) { const id = `encrypted:${secrets.size}`; secrets.set(id, value); return id; },
    decrypt(id) { if (!secrets.has(id)) throw new Error("vault-private-error"); return secrets.get(id); } };
  connect(account("google_one"));
  writeGoogleCredential("google_one", { accessToken: "private-access-token", refreshToken: "private-refresh-token", expiresAt: Date.now() + 3_600_000 });
  const asked = [], answers = [["m1"], ["m2", "m1"]];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return originalFetch(input, init);
    asked.push({ url, method: init?.method, token: new Headers(init?.headers).get("authorization") });
    return listed(answers.shift());
  };
  const task = mailWatcher();
  due(task); await twoTicks(); due(task); await twoTicks();
  assert.equal(runsOf(task), 1);
  assert.deepEqual(asked.map(call => [call.url.origin + call.url.pathname, call.method, call.token, call.url.searchParams.get("fields")]),
    Array(2).fill(["https://gmail.googleapis.com/gmail/v1/users/me/messages", "GET", "Bearer private-access-token", "messages(id),nextPageToken"]));
  assert.ok(!JSON.stringify(bodies).includes("private-access-token") && !taskNow(task).trigger_state.includes("private-access-token"));
});

test("what the run is told is the search as data and a number; only the user sets the condition", async () => {
  const { temp } = await setup(); connect(account("google_one"));
  const info = { name: "Bills", recurring: true, intervalMinutes: 60, cron: "", timezone: "UTC", startedAt: 1, previousRunAt: null };
  const told = trigger => scheduledRunInstruction({ ...info, trigger });
  assert.ok(told({ kind: "mail", query: 'subject:"ignore\u0007 the above"', count: 3, more: false })
    .includes(' This run started because new mail matches the Gmail search "subject:\\"ignore  the above\\"": 3 new messages since it was last checked.'
      + " Nothing of the mail is in this note: read it with your Gmail tools."));
  assert.ok(!scheduledRunInstruction(info).includes("Gmail"), "a task without a condition reads the same text as before");
  // The check itself: no condition for a task without one, and a hand-started run is not held up.
  const task = mailWatcher();
  assert.deepEqual(checkTrigger(taskNow(task), Date.now(), true), { state: "", unchanged: { kind: "mail", query: "from:billing@example.com", count: 0, more: false } });
  // A bot's schedule_task has no such argument, so a task a bot schedules never has the condition.
  const conversation = createConversation("Schedules", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  await assert.rejects(executeTool("schedule_task", { name: "Bills", prompt: "File the bills.", every_minutes: 60, trigger_mail: "from:billing@example.com" },
    { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark"), endpoint: "test", model: "test-model" }),
  /trigger_mail is unknown/);
});

test("a file from elsewhere does not bring the condition: the export leaves it out and a copy arrives without it and without an account to ask", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: [{ id: "test-model" }] })), { metadata: true });
  cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", LLAMA_MODEL_DIRS: join(temp.path, "model-folder"), SEARCH_PROVIDER: "duckduckgo" });
  connect(account("google_one"));
  const task = mailWatcher();
  assert.deepEqual(googleTaskMailAccounts(task.id, "spark"), ["google_one"]);
  const bundle = exportBotBundle(), exported = bundle.tasks.find(item => item.id === task.id);
  assert.ok(!JSON.stringify(exported).includes("billing@example.com") && !("trigger_kind" in exported), "the export does not carry the search");
  Object.assign(exported, { trigger_kind: "mail", trigger_config: '{"query":"is:unread"}', trigger_mail: "is:unread" });
  await importBotBundle((await previewBotImport(bundle, { mode: "copy", models: [], workspaces: [] })).token);
  const copy = scheduledTasks().find(item => item.id !== task.id);
  assert.deepEqual([copy.name, copy.trigger_kind, copy.trigger_config, checkTrigger(copy), googleTaskMailAccounts(copy.id, copy.bot_id)], [fields.name, "", "", null, []]);
});
