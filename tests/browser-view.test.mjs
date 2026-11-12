import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { el, installFakeBrowser } from "./fakeBrowser.mjs";
import { addMessage, closeDb, createConversation, finishRun, listMessages } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { getBot } from "../lib/team/bots.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { closeBrowserSession } from "../lib/integrations/browserTool.ts";
import { GET as status, POST as end } from "../app/api/browser/route.ts";
import { GET as frame } from "../app/api/browser/frame/route.ts";

/**
 * The live view (spec B10, docs/BROWSER.md "Live view"): each open of a run tells the chat to show it; GET
 * /api/browser reports the page as origin and path, its scope, the agent's line and the page's console errors, never
 * typed text or a query; POST ends the session, and the agent's next action is told the user ended it; GET
 * /api/browser/frame hands out the newest frame main keeps while a viewer polls (no-store), or 204. The fake bridge
 * (tests/fakeBrowser.mjs) answers view and frame as main does; main's lease is unit-tested in
 * tests/browser-electron-policy.test.mjs and the whole view runs in scripts/ui-agent-browser.mjs.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

const SHOP = "http://shop.spark-test.example";
const pages = {
  "form.html": { title: "Form fixture", text: "Spark form\nName\nNothing saved",
    elements: [el("e1", "textbox", "Name", { tag: "input", type: "text", value: "" }), el("e2", "button", "Save", { type: "submit" }), el("e3", "textbox", "Password", { tag: "input", type: "password", value: "" })],
    console: [{ level: "error", text: "Uncaught ReferenceError: missing is not defined at https://cdn.spark-test.example/lib.js?key=never-shown", source: "form.html", line: 5 }, { level: "warning", text: "A warning" }],
    failedRequests: [{ url: "missing.png", reason: "net::ERR_FILE_NOT_FOUND" }],
    effects: { e2: session => { session.page.text = session.page.text.replace("Nothing saved", "Saved"); } } },
  [`${SHOP}/item.html`]: { title: "Desk lamp", text: "Desk lamp", elements: [el("e1", "button", "Place order", { type: "submit" })],
    facts: { e1: { type: "submit", submits: true, form: { method: "post", action: `${SHOP}/order?session=never-shown`, hasPassword: false } } },
    effects: { e1: () => ({ sends: [{ method: "POST", url: `${SHOP}/order?session=never-shown`, body: "item=lamp" }] }) } },
};

function setup(fake = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  writeFileSync(join(temp.path, "form.html"), "<p>form</p>");
  const browser = installFakeBrowser({ pages, ...fake }); cleanups.push(() => browser.uninstall());
  const conversation = createConversation("Live view"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { try { stopRun(entry.run.id); } catch { /* Already ended. */ } finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const events = [], context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, emit: event => events.push(event), bot: getBot("spark"), endpoint: "test", model: "test-model" };
  const browse = args => executeTool("browser", args, context);
  const view = async (id = conversation.id, runId) => { const response = await status(new Request(`http://127.0.0.1/api/browser?conversationId=${id}${runId === undefined ? "" : `&runId=${runId}`}`)); return { response, body: await response.json() }; };
  const picture = (after = 0, id = conversation.id, runId) => frame(new Request(`http://127.0.0.1/api/browser/frame?conversationId=${id}&after=${after}${runId === undefined ? "" : `&runId=${runId}`}`));
  const close = (body, headers = { "content-type": "application/json" }) => end(new Request("http://127.0.0.1/api/browser", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { root: temp.path, browser, conversation, entry, run: entry.run.id, events, context, browse, view, picture, close };
}
const until = async (condition, label) => { for (let tries = 0; tries < 400; tries++) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error(`waited for ${label}`); };

test("each open shows the run's live view, which reports the page, its scope, the agent's line and the page's errors, never a query", async () => {
  const { browse, events, view, conversation, run, root } = setup();
  const before = await view();
  assert.equal(before.response.headers.get("cache-control"), "no-store");
  assert.deepEqual(before.body, { active: false, page: "", title: "", scope: null, status: "closed", activity: "", errorCount: 0, errors: [], failedCount: 0, seq: 0 }, "no session yet");
  await browse({ action: "open", url: "form.html" });
  assert.deepEqual(events.filter(event => event.type === "browser_view"), [{ type: "browser_view", conversationId: conversation.id, runId: run }]);
  const opened = (await view()).body;
  assert.deepEqual({ ...opened, activity: opened.activity.replace(/ in \d+\.\d s/, " in 0.0 s") }, { active: true, runId: run, page: "form.html", title: "Form fixture", scope: "workspace", status: "idle",
    activity: "Loaded form.html in 0.0 s · 1 console error · 1 failed request", errorCount: 1, errors: ["form.html:5 Uncaught ReferenceError: missing is not defined at https://cdn.spark-test.example/lib.js"], failedCount: 1, seq: 0 });
  assert.deepEqual((await view(conversation.id, run)).body, opened, "the run's own session");
  assert.deepEqual((await view(conversation.id, "another-run")).body, before.body, "another run's view shows nothing of this one");
  assert.equal((await status(new Request(`http://127.0.0.1/api/browser?conversationId=${conversation.id}&runId=../x`))).status, 400);
  // An external page: origin and path only; another open shows the same view again.
  await browse({ action: "open", url: `${SHOP}/item.html?token=never-shown#part` });
  assert.equal(events.filter(event => event.type === "browser_view").length, 2, "every open of the run");
  const shop = (await view()).body;
  assert.equal(shop.page, `${SHOP}/item.html`); assert.equal(shop.scope, "external"); assert.equal(shop.title, "Desk lamp"); assert.equal(shop.errorCount, 0, "errors are the current page's");
  assert.ok(!JSON.stringify(shop).includes("never-shown"), JSON.stringify(shop));
  // Without a run (no one to show it to) there is no event; a bad or unknown conversation has no view.
  const loose = createConversation("No run"), loneEvents = [];
  await executeTool("browser", { action: "open", url: "form.html" }, { conversationId: loose.id, workspace: root, emit: event => loneEvents.push(event) });
  assert.deepEqual(loneEvents.filter(event => event.type === "browser_view"), []);
  assert.equal((await view(loose.id)).body.page, "form.html", "the conversation's own session still has a view");
  assert.equal((await view("unknown-conversation")).body.active, false);
  assert.equal((await status(new Request("http://127.0.0.1/api/browser"))).status, 400);
  assert.equal((await status(new Request("http://127.0.0.1/api/browser?conversationId=../etc"))).status, 400);
});

test("the line says what the agent does now, never what it types, and that a request waits for the user's approval", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { browse, view, conversation, run, browser } = setup();
  await browse({ action: "open", url: "form.html" });
  // Hold main's answer to the typing until the line was read.
  const act = browser.bridge.act;
  globalThis.__sparkChatBrowser = Object.freeze({ ...browser.bridge, act: async (request, signal) => { if (request.action === "fill" && !request.phase) await gate; return act(request, signal); } });
  const typing = browse({ action: "fill", ref: "e3", value: "hunter2-very-secret", key: "Enter" });
  await until(async () => (await view()).body.status === "acting", "the typing line");
  const during = (await view()).body;
  assert.equal(during.activity, "Typing into textbox 'Password' and pressing Enter");
  release();
  const typed = await typing;
  const after = (await view()).body;
  assert.equal(after.status, "idle"); assert.equal(after.activity, typed.detail);
  for (const line of [during, after]) assert.ok(!JSON.stringify(line).includes("hunter2"), JSON.stringify(line));
  globalThis.__sparkChatBrowser = browser.bridge;
  // An external order in Ask mode (Auto mode sends it unasked): the line waits for the user, names the request without
  // its query, then says what became of it.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  await browse({ action: "open", url: `${SHOP}/item.html` });
  const ordering = browse({ action: "click", ref: "e1" });
  await until(() => pendingApprovals(conversation.id).length > 0, "the approval");
  const waiting = (await view()).body;
  assert.equal(waiting.status, "waiting"); assert.equal(waiting.activity, `Waiting for your approval: POST ${SHOP}/order`);
  decideApproval(pendingApprovals(conversation.id)[0].id, run, false);
  const declined = await ordering;
  assert.equal(declined.result.declined, true);
  const answered = (await view()).body;
  assert.equal(answered.status, "idle"); assert.match(answered.activity, /^Declined by the user: POST http:\/\/shop\.spark-test\.example\/order after clicking 'Place order'/);
});

test("End browser session closes it now; the view says the user ended it, the agent's next action is told so, and a waiting card goes with it", async () => {
  const { browse, view, close, browser, run, conversation } = setup();
  await browse({ action: "open", url: "form.html" });
  assert.equal((await close({ conversationId: conversation.id, action: "close" }, { "content-type": "text/plain" })).status, 403, "JSON only");
  assert.equal((await close("{not json")).status, 400);
  assert.equal((await close({ conversationId: conversation.id, action: "open" })).status, 400, "close is the only action");
  assert.equal((await close({ conversationId: 7, action: "close" })).status, 400);
  assert.equal((await close({ conversationId: conversation.id, runId: 7, action: "close" })).status, 400);
  assert.deepEqual(await (await close({ conversationId: conversation.id, runId: "another-run", action: "close" })).json(), { closed: false }, "another run's view ends nothing of this one");
  assert.deepEqual(browser.closed, [], "nothing closed by a bad request");
  const ended = await close({ conversationId: conversation.id, runId: run, action: "close" });
  assert.equal(ended.headers.get("cache-control"), "no-store");
  assert.deepEqual(await ended.json(), { closed: true });
  assert.deepEqual(browser.closed, [run]);
  assert.deepEqual((await view()).body, { active: false, runId: run, page: "", title: "", scope: null, status: "closed", activity: "You ended the browser session.", errorCount: 0, errors: [], failedCount: 0, seq: 0 });
  const next = await browse({ action: "snapshot" });
  assert.equal(next.result.error, "The user ended this browser session in the live view. Open a page again only if the task still needs the browser.");
  assert.deepEqual(await (await close({ conversationId: conversation.id, action: "close" })).json(), { closed: false }, "nothing left to end");
  assert.deepEqual(await (await close({ conversationId: "no-such-chat", action: "close" })).json(), { closed: false });
  // The agent may open again: a new session, and the view follows it.
  await browse({ action: "open", url: "form.html" });
  assert.equal((await view()).body.active, true);
  // Ended while a request waits for the user (Ask mode): the card goes with the session, and nothing is sent.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  await browse({ action: "open", url: `${SHOP}/item.html` });
  const ordering = browse({ action: "click", ref: "e1" });
  await until(() => pendingApprovals(conversation.id).length > 0, "the approval");
  assert.deepEqual(await (await close({ conversationId: conversation.id, action: "close" })).json(), { closed: true });
  assert.deepEqual(pendingApprovals(conversation.id), [], "no card left for a page that is gone");
  const ordered = await ordering;
  assert.equal(ordered.result.declined, true, JSON.stringify(ordered.result));
  assert.deepEqual(browser.sent, [], "nothing reached the shop");
  assert.equal((await view()).body.activity, "You ended the browser session.");
  await browse({ action: "open", url: "form.html" });
  await closeBrowserSession(run);
  assert.equal((await view()).body.active, false, "the run's end closes it, and the view says so");
});

test("a run's view ends with its run: a later run's page in the same chat never shows under it", async () => {
  const { browse, view, picture, browser, conversation, entry, run, root, context } = setup();
  await browse({ action: "open", url: "form.html" });
  await closeBrowserSession(run); stopRun(run); finishRun(run, "completed"); entry.dispose();
  const ended = (await view(conversation.id, run)).body;
  assert.equal(ended.active, false); assert.equal(ended.runId, undefined, "no runId: the view knows its run is over and stops asking");
  const next = beginRun(conversation.id, root, "test", "test-model");
  cleanups.push(() => { try { stopRun(next.run.id); } catch { /* Already ended. */ } finishRun(next.run.id, "stopped"); next.dispose(); });
  await executeTool("browser", { action: "open", url: `${SHOP}/item.html` }, { ...context, runId: next.run.id, signal: next.controller.signal });
  browser.paint(next.run.id, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.equal((await view(conversation.id, run)).body.active, false, "the first run's view stays ended");
  assert.equal((await picture(0, conversation.id, run)).status, 204);
  const later = (await view(conversation.id, next.run.id)).body;
  assert.equal(later.runId, next.run.id); assert.equal(later.page, `${SHOP}/item.html`);
  assert.equal((await view()).body.runId, next.run.id, "without a run id: the session the chat used last");
});

test("frames: 204 until main keeps one, then the JPEG with its number and no-store; only newer ones after that; never stored or sent to the model", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const { picture, browse, browser, run } = setup();
  const none = await picture();
  assert.equal(none.status, 204); assert.equal(none.headers.get("cache-control"), "no-store");
  assert.deepEqual(browser.watches, [], "no session, no call to main");
  await browse({ action: "open", url: "form.html" });
  assert.equal((await picture()).status, 204, "a live session without a frame yet");
  assert.deepEqual(browser.watches, [{ key: run, after: 0 }], "every poll renews the viewer's lease in main");
  browser.paint(run, jpeg);
  const first = await picture(0);
  assert.equal(first.status, 200);
  assert.deepEqual(Object.fromEntries(["content-type", "cache-control", "x-spark-frame-seq", "x-spark-frame-size"].map(name => [name, first.headers.get(name)])),
    { "content-type": "image/jpeg", "cache-control": "no-store", "x-spark-frame-seq": "1", "x-spark-frame-size": "960x600" });
  assert.ok(Buffer.from(await first.arrayBuffer()).equals(jpeg));
  assert.equal((await picture(1)).status, 204, "nothing newer than the viewer's frame");
  const watched = browser.watches.length;
  assert.equal((await picture(0, undefined, run)).status, 200, "the run's own frame");
  assert.equal((await picture(0, undefined, "another-run")).status, 204, "another run's view gets none of this one's");
  assert.equal(browser.watches.length, watched + 1, "and renews no lease on it");
  assert.equal((await picture("junk")).status, 200, "a bad `after` counts as 0, and the kept frame is newer");
  assert.deepEqual(browser.watches.at(-1), { key: run, after: 0 });
  assert.equal((await frame(new Request("http://127.0.0.1/api/browser/frame?after=0"))).status, 400);
});

test("a run that browses while the view polls frames: no frame reaches the model or the stored conversation", async () => {
  const jpeg = Buffer.from("ffd8ffe0-live-view-frame-bytes-ffd9");
  const requests = [];
  let viewed;
  const framed = new Promise(resolve => { viewed = resolve; });
  const provider = await fakeProvider(async (body, response, count) => {
    requests.push(JSON.stringify(body));
    if (count === 1) return reply(response, { calls: [{ name: "browser", args: { action: "open", url: "form.html" } }] });
    // The page is open: the view polls a frame before the agent goes on.
    if (count === 2) { await framed; return reply(response, { calls: [{ name: "browser", args: { action: "click", ref: "e2" } }] }); }
    reply(response, { content: "Saved the form." });
  });
  cleanups.push(() => provider.close());
  const { browser, root } = setup();
  process.env.LLM_TEST_URL = provider.url;
  const chat = createConversation("Viewed run"); addMessage(chat.id, "user", "Open form.html and save it.");
  const run = beginRun(chat.id, root, "test", "test-model"), events = [];
  const work = executeRun(run, event => events.push(event));
  await until(() => browser.sessions.has(run.run.id), "the session");
  browser.paint(run.run.id, jpeg);
  const shown = await frame(new Request(`http://127.0.0.1/api/browser/frame?conversationId=${chat.id}&after=0`));
  assert.equal(shown.status, 200);
  viewed();
  await work;
  assert.ok(events.some(event => event.type === "browser_view" && event.runId === run.run.id));
  const stored = JSON.stringify(listMessages(chat.id)), sent = requests.join("\n");
  for (const needle of ["live-view-frame", jpeg.toString("base64"), "image/jpeg"]) {
    assert.ok(!sent.includes(needle), `the model never gets ${needle}`);
    assert.ok(!stored.includes(needle), `the conversation never stores ${needle}`);
  }
});
