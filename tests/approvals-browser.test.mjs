import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { el, installFakeBrowser } from "./fakeBrowser.mjs";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { GET } from "../app/api/tool-approvals/route.ts";
import { INTERRUPTED_BY_USER, beginStep, endStep, interruptStep, queueMessage, takeQueuedMessages } from "../lib/agent/steering.ts";

/**
 * The approval boundary is the network (docs/BROWSER.md): main screens every request the agent's action causes that
 * can change something on an external site. In Ask mode main holds each and the server asks the user; in Auto mode
 * (the owner's decision of 2026-10-01) the server allows them with the action and main sends them at once, unasked.
 * In both, a request that carries a password is refused, typing a secret on an external site is refused before
 * anything is typed, and beacons and what the page sends on its own are cancelled. The fake bridge
 * (tests/fakeBrowser.mjs) applies main's request rules through the same code; the element facts below are the ones
 * main reported for the pages that went around the old element classification, and the requests are what Chromium
 * sent for them (measured in Electron 44; scripts/ui-browser.mjs and scripts/ui-agent-browser.mjs send them through
 * the real bridge).
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

const SHOP = "http://shop.spark-test.example";
const ITEM = `${SHOP}/shop/item.html`;
const post = (url, extra = {}) => ({ method: "POST", url, ...extra });
/** An external shop: an order form, a control whose script posts, a link, a search, a beacon and a password field. */
function shop(origin) {
  const placed = text => session => { session.page.text = `Item\n${text}`; };
  return { title: "Item", text: "Item\nNothing happened",
    elements: [el("e1", "button", "Place order", { type: "submit" }), el("e2", "button", "Next photo", { type: "button" }), el("e3", "searchbox", "Search", { tag: "input", type: "search", value: "" }),
      el("e4", "textbox", "Password", { tag: "input", type: "password", value: "" }), el("e5", "link", "Details", { href: `${origin}/shop/details.html` }), el("e6", "button", "Like", { type: "button" }),
      el("e7", "button", "Track", { type: "button" }), el("e8", "button", "Express order", { type: "button" })],
    facts: { e1: { type: "submit", submits: true, form: { method: "post", action: `${origin}/order?session=never-shown`, hasPassword: false } }, e3: { editable: true, submits: true, form: { method: "get", action: `${origin}/search`, hasPassword: false } },
      e4: { editable: true, autocomplete: "current-password" } },
    effects: {
      e1: () => ({ sends: [post(`${origin}/order?session=never-shown`, { body: "item=lamp", then: placed("Order placed") })] }),
      e2: session => { session.page.text = "Item\nPhoto 2"; },
      "e3+Enter": () => ({ navigate: `${origin}/shop/details.html` }),
      e5: () => ({ navigate: `${origin}/shop/details.html` }),
      // A plain control whose script posts: the element says nothing, the request does.
      e6: () => ({ sends: [post(`${origin}/api/like`, { via: "script", body: "{\"item\":7}", then: placed("Liked") })] }),
      e7: () => ({ sends: [post("https://stats.spark-test.example/collect", { via: "beacon", body: "click" })] }),
      // Another control posting to the same endpoint as e1.
      e8: () => ({ sends: [post(`${origin}/order`, { via: "script", body: "item=lamp&express=1", then: placed("Express order placed") })] }),
    } };
}
const pages = { [ITEM]: shop(SHOP), [`${SHOP}/shop/details.html`]: { title: "Details", text: "Details", elements: [] },
  [`${SHOP}/order`]: { title: "Order received", text: "Order received", elements: [] },
  "http://127.0.0.1:5173/shop/item.html": shop("http://127.0.0.1:5173"), "http://127.0.0.1:5173/shop/details.html": { title: "Local details", text: "Details", elements: [] } };

function setup(mode, fake = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: mode, maxRunSeconds: 60 });
  for (const name of ["bypass.html", "contact.html", "login.html"]) writeFileSync(join(temp.path, name), `<p>${name}</p>`);
  const browser = installFakeBrowser({ ...fake, pages: { ...pages, ...fake.pages } }); cleanups.push(() => browser.uninstall());
  const conv = createConversation(`Browser ${mode}`), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { try { stopRun(entry.run.id); } catch { /* Already ended. */ } finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark"), endpoint: "test", model: "test-model" };
  const browse = args => executeTool("browser", args, context);
  const sentTo = () => browser.sent.map(item => `${item.method} ${item.url}`);
  return { root: temp.path, entry, conv, context, browser, browse, sentTo, run: entry.run.id };
}
async function pending(id) { for (let i = 0; i < 400; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }
const settle = () => new Promise(resolve => setTimeout(resolve, 30));
/** The action asks once; the answer is given; the result comes back. */
async function answered(browse, conv, run, args, approve) {
  const action = browse(args), approval = await pending(conv.id);
  decideApproval(approval.id, run, approve);
  return { approval, outcome: await action };
}

test("Auto mode: a request the click causes goes without a prompt, once, and the reply says it was sent; nothing is held", async () => {
  const { entry, conv, browse, browser, sentTo, run } = setup("auto");
  await browse({ action: "open", url: ITEM });
  const ordered = await browse({ action: "click", ref: "e1" });
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nobody is asked in Auto mode");
  assert.equal(ordered.result.changed, "Order placed"); assert.deepEqual(ordered.result.sent, [`POST ${SHOP}/order`]);
  assert.equal(ordered.result.error, undefined); assert.equal(ordered.result.declined, undefined);
  assert.match(ordered.result.summary, /^Clicked e1 \(button: Place order\) · sent POST http:\/\/shop\.spark-test\.example\/order · 1 new line/);
  assert.ok(!/approval/.test(ordered.result.summary), ordered.result.summary);
  assert.deepEqual(sentTo(), [`POST ${SHOP}/order`], "sent once");
  // The server allowed the action's requests; main held nothing and was never asked to decide.
  assert.equal(browser.actions().find(call => call.action === "click").allowRequests, true);
  assert.equal(browser.calls.filter(call => call.action === "decide").length, 0); assert.equal(browser.pending(run).length, 0);
  assert.ok(!JSON.stringify(ordered).includes("never-shown"), "no query string in the reply");
  // A script's POST after a plain click goes too; a control, a link and a field that send nothing run as ever.
  assert.deepEqual((await browse({ action: "click", ref: "e6" })).result.sent, [`POST ${SHOP}/api/like`]);
  assert.equal((await browse({ action: "click", ref: "e2" })).result.changed, "Photo 2");
  assert.equal((await browse({ action: "fill", ref: "e3", value: "lamp" })).result.error, undefined);
  assert.equal(entry.controller.signal.aborted, false);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.deepEqual(sentTo(), [`POST ${SHOP}/order`, `POST ${SHOP}/api/like`]);
});

// Where nobody will answer (AGENT_NOBODY_ANSWERS=1, lib/tools/toolApprovalPolicy.ts) the held request is not sent and
// no card is raised. The tool says that nobody was there to approve it: "the user declined" would be untrue, and
// "ask the user" no advice in such a run.
test("Ask mode where nobody answers: a held request is not sent, and the tool says nobody was there to approve it", async () => {
  const { entry, conv, browse, sentTo } = setup("ask");
  process.env.AGENT_NOBODY_ANSWERS = "1";
  await browse({ action: "open", url: ITEM });
  const outcome = await browse({ action: "click", ref: "e1" }), result = outcome.result;
  assert.equal(pendingApprovals(conv.id).length, 0, "no card is raised");
  assert.equal(result.declined, true);
  assert.equal(result.error, `Nobody is there to approve POST ${SHOP}/order after clicking 'Place order' in this run; the page did not send it. Do not retry it; continue without it and say so in your answer.`);
  assert.equal(outcome.detail.startsWith(`Not approved, nobody is there: POST ${SHOP}/order after clicking 'Place order'`), true, outcome.detail);
  assert.deepEqual(result.notSent, [`POST ${SHOP}/order (nobody is there to approve it)`]);
  assert.deepEqual(sentTo(), []); assert.equal(entry.controller.signal.aborted, false);
  // The same request again is not asked about again, and is not said to have been declined by the user either.
  const again = (await browse({ action: "click", ref: "e1" })).result;
  assert.doesNotMatch(again.error ?? "", /user/i); assert.deepEqual(sentTo(), []);
});

test("Ask mode: a request the click causes is held and asked about with its preview; a decline cancels it, the run goes on, and it is not asked again", async () => {
  const { entry, conv, browse, browser, sentTo, run } = setup("ask");
  await browse({ action: "open", url: ITEM });
  const action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
  assert.equal(browser.actions().find(call => call.action === "click").allowRequests, undefined, "main holds in Ask mode");
  assert.equal(approval.tool, "browser");
  assert.deepEqual(approval.args, { action: "click", site: SHOP, element: "button: Place order", request: `POST ${SHOP}/order` });
  assert.deepEqual(approval.browser, { site: SHOP, page: ITEM, action: "click", element: { role: "button", name: "Place order" }, request: { method: "POST", target: `${SHOP}/order`, via: "form" },
    reason: "The page submits a form (POST) to shop.spark-test.example, an external site. 'Place order' suggests a purchase, message, deletion or another lasting effect.",
    bot: { id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa" } });
  const fetched = await (await GET(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json();
  assert.deepEqual(fetched.approvals[0].browser, approval.browser, "the approval card receives the preview");
  assert.ok(!JSON.stringify(fetched).includes("never-shown"), "no query string reaches the card");
  assert.deepEqual(sentTo(), [], "nothing is sent before the decision");
  assert.equal(browser.pending(run).length, 1, "main holds the request meanwhile");
  decideApproval(approval.id, run, false);
  const declinedOutcome = await action, declined = declinedOutcome.result;
  assert.equal(declined.declined, true);
  assert.equal(declined.error, `The user declined POST ${SHOP}/order after clicking 'Place order'; the page did not send it. Do not retry it; continue without it or ask the user.`);
  assert.equal(declinedOutcome.detail.startsWith(`Declined by the user: POST ${SHOP}/order after clicking 'Place order'`), true, declinedOutcome.detail);
  assert.deepEqual(declined.notSent, [`POST ${SHOP}/order (declined by the user)`]);
  assert.equal(entry.controller.signal.aborted, false, "declining a browser request does not stop the run");
  assert.deepEqual(sentTo(), []); assert.equal(browser.pending(run).length, 0);
  // The same request again: cancelled without asking.
  const again = (await browse({ action: "click", ref: "e1" })).result;
  assert.equal(again.declined, true); assert.match(again.error, /^The user already declined POST http:\/\/shop\.spark-test\.example\/order in this run; it was cancelled again without asking/);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "the same request is not asked about again");
  // Another control posting to the same endpoint is asked about: the decline belongs to the control that caused it.
  const express = await answered(browse, conv, run, { action: "click", ref: "e8" }, false);
  assert.deepEqual(express.approval.browser.request, { method: "POST", target: `${SHOP}/order`, via: "script" });
  assert.equal(express.outcome.result.declined, true);
  // A control, a link and a field that send nothing run without asking.
  assert.equal((await browse({ action: "click", ref: "e2" })).result.changed, "Photo 2");
  assert.equal((await browse({ action: "fill", ref: "e3", value: "lamp" })).result.error, undefined);
  assert.equal((await browse({ action: "click", ref: "e5" })).result.navigated, true);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.deepEqual(sentTo(), []);
});

test("Ask mode: approving sends exactly the held request once; a changed model before the decision sends nothing and stops the run", async () => {
  const { conv, browse, browser, sentTo, run, entry } = setup("ask");
  await browse({ action: "open", url: ITEM });
  const { outcome } = await answered(browse, conv, run, { action: "click", ref: "e1" }, true);
  assert.equal(outcome.result.changed, "Order placed"); assert.deepEqual(outcome.result.sent, [`POST ${SHOP}/order`]);
  assert.equal(outcome.result.error, undefined); assert.match(outcome.result.summary, /^Clicked e1 \(button: Place order\) · sent POST http:\/\/shop\.spark-test\.example\/order after the user's approval/);
  assert.deepEqual(sentTo(), [`POST ${SHOP}/order`], "sent once");
  assert.equal(browser.calls.filter(call => call.action === "decide").length, 1);
  assert.deepEqual(browser.calls.find(call => call.action === "decide").decisions, [{ id: 1, allow: true }]);
  // A changed bot profile (its model) invalidates the approval: the run stops, and the held request never goes.
  const action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
  saveBot({ ...getBot("spark"), endpoint: "test", model: "another-model" });
  assert.throws(() => decideApproval(approval.id, run, true), /changed\. No action was executed/);
  await assert.rejects(action, { name: "AbortError" });
  assert.equal(entry.controller.signal.aborted, true);
  await settle();
  assert.deepEqual(sentTo(), [`POST ${SHOP}/order`], "nothing more was sent"); assert.equal(browser.pending(run).length, 0, "main was told to cancel it");
});

for (const mode of ["auto", "ask"]) {
  const Mode = mode === "auto" ? "Auto" : "Ask";
  test(`${Mode} mode: a page script's POST after a plain click ${mode === "auto" ? "goes unasked" : "asks"}; reading, typing and controls that send nothing never ask; a beacon is cancelled`, async () => {
    const { conv, browse, sentTo, run } = setup(mode);
    await browse({ action: "open", url: ITEM });
    await browse({ action: "snapshot" }); await browse({ action: "scroll", amount: 400 }); await browse({ action: "wait", ms: 100 });
    assert.match((await browse({ action: "fill", ref: "e3", value: "lamp" })).result.summary, /^Typed 4 characters into e3 \(searchbox: Search\)/);
    assert.equal((await browse({ action: "press", key: "Tab" })).result.error, undefined);
    assert.equal((await browse({ action: "click", ref: "e2" })).result.changed, "Photo 2");
    await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nothing so far asked");
    if (mode === "ask") {
      const { approval, outcome } = await answered(browse, conv, run, { action: "click", ref: "e6" }, true);
      assert.deepEqual(approval.browser.request, { method: "POST", target: `${SHOP}/api/like`, via: "script" });
      assert.equal(approval.browser.reason, "The page sends a POST request from its script to shop.spark-test.example, an external site.");
      assert.equal(outcome.result.changed, "Liked");
    } else {
      const liked = (await browse({ action: "click", ref: "e6" })).result;
      assert.equal(liked.changed, "Liked"); assert.deepEqual(liked.sent, [`POST ${SHOP}/api/like`]);
      await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nobody is asked in Auto mode");
    }
    // A beacon after a click is never asked about: it is cancelled and counted.
    const tracked = (await browse({ action: "click", ref: "e7" })).result;
    assert.equal(tracked.cancelledCount, 1); assert.deepEqual(tracked.cancelledRequests, ["POST https://stats.spark-test.example/collect (a beacon or report)"]);
    await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
    assert.deepEqual(sentTo(), [`POST ${SHOP}/api/like`]);
  });
}

/**
 * Each way verify4 found to send an external POST without the approval, with the facts main reported for the element
 * (they classified as a control, a text field, reading or nothing at all) and what Chromium sent. Now the request is
 * held whatever the element said, so each asks.
 */
const ORDER = `${SHOP}/order`;
const BYPASSES = [
  ["a contenteditable submit button", { action: "click", ref: "e1" }, el("e1", "button", "Continue", { type: "submit" }), { editable: true, editingHost: true }],
  ["a contenteditable role=button whose script posts", { action: "click", ref: "e1" }, el("e1", "button", "Go", { tag: "div" }), { editable: true, editingHost: true }, "script"],
  ["an editable span inside a submit button", { action: "click", ref: "e1" }, el("e1", "textbox", "Gift card", { tag: "span" }), { editable: true, editingHost: true, inControl: true }],
  ["a carriage return in a text field", { action: "press", key: "\r" }, el("e1", "textbox", "Quantity", { tag: "input", type: "text", value: "1" }), {}, "form", true],
  ["Shift with a carriage return", { action: "press", key: "Shift+\r" }, el("e1", "textbox", "Quantity", { tag: "input", type: "text", value: "1" }), {}, "form", true],
  ["a carriage return after typing", { action: "fill", ref: "e1", value: "3", key: "\r" }, el("e1", "textbox", "Quantity", { tag: "input", type: "text", value: "1" }), {}],
  ["Enter on a checkbox", { action: "press", key: "Enter" }, el("e1", "checkbox", "Gift wrap", { tag: "input", type: "checkbox", checked: false }), {}, "form", true],
  ["Enter on a radio button", { action: "press", key: "Enter" }, el("e1", "radio", "Fast delivery", { tag: "input", type: "radio" }), {}, "form", true],
  ["a date typed with Enter", { action: "fill", ref: "e1", value: "2026-10-03", key: "Enter" }, el("e1", "date input", "Delivery day", { tag: "input", type: "date", value: "2026-10-02" }), {}],
  ["a range typed with Enter", { action: "fill", ref: "e1", value: "4", key: "Enter" }, el("e1", "slider", "Stars", { tag: "input", type: "range", value: "3" }), {}],
  ["Enter in a GET search whose default button posts elsewhere", { action: "fill", ref: "e1", value: "desk", key: "Enter" }, el("e1", "searchbox", "Search", { tag: "input", type: "search", value: "lamp" }), { submits: true, form: { method: "get", action: `${SHOP}/search`, hasPassword: false } }],
  ["Enter while focus is in a same-origin iframe", { action: "press", key: "Enter" }, null, {}, "frame", true],
  ["Enter while focus is in a closed shadow root", { action: "press", key: "Enter" }, el("e1", "clickable", "", { tag: "order-widget" }), {}, "form", true],
  ["a label for a POST submit button", { action: "click", ref: "e1" }, el("e1", "clickable", "Confirm the order", { tag: "label" }), {}],
];
function bypassPage([, request, element, facts, via = "form", focused = false]) {
  const key = request.action === "press" ? `key:${request.key}` : request.action === "fill" ? `e1+${request.key}` : "e1";
  return { title: "Bypass", text: "Bypass\nNothing sent", elements: element ? [element] : [], facts: element ? { e1: facts } : {}, ...(focused && element ? { focused: "e1" } : {}),
    effects: { [key]: () => ({ sends: [post(`${ORDER}?via=never-shown`, { via, body: "item=lamp", then: session => { session.page.text = "Bypass\nOrder sent"; } })] }) } };
}
test("Ask mode: every bypass verify4 found asks before the POST leaves, and only an approved one is sent", async () => {
  for (const [index, bypass] of BYPASSES.entries()) {
    const label = bypass[0], approve = index % 2 === 0;
    const { conv, browse, sentTo, run } = setup("ask", { pages: { [`${SHOP}/bypass.html`]: bypassPage(bypass) } });
    await browse({ action: "open", url: `${SHOP}/bypass.html` });
    const action = browse(bypass[1]), approval = await pending(conv.id);
    assert.deepEqual(approval.browser.request, { method: "POST", target: ORDER, via: bypass[4] ?? "form" }, label);
    assert.deepEqual(sentTo(), [], `${label}: nothing sent before the decision`);
    decideApproval(approval.id, run, approve);
    const result = (await action).result;
    if (approve) { assert.equal(result.changed, "Order sent", label); assert.deepEqual(sentTo(), [`POST ${ORDER}`], label); }
    else { assert.equal(result.declined, true, label); assert.deepEqual(sentTo(), [], label); }
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.sparkBrowserRuns;
  }
});

test("Auto mode: whatever the element looked like, the POST it leads to goes once without a prompt and the reply names it", async () => {
  for (const bypass of BYPASSES) {
    const label = bypass[0];
    const { conv, browse, browser, sentTo } = setup("auto", { pages: { [`${SHOP}/bypass.html`]: bypassPage(bypass) } });
    await browse({ action: "open", url: `${SHOP}/bypass.html` });
    const result = (await browse(bypass[1])).result;
    assert.equal(result.changed, "Order sent", `${label}: ${JSON.stringify(result).slice(0, 300)}`);
    assert.deepEqual(result.sent, [`POST ${ORDER}`], label); assert.deepEqual(sentTo(), [`POST ${ORDER}`], label);
    await settle(); assert.equal(pendingApprovals(conv.id).length, 0, `${label}: nobody asked`);
    assert.equal(browser.calls.filter(call => call.action === "decide").length, 0, label);
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.sparkBrowserRuns;
  }
});

test("Ask mode: the user's own page asks before its form leaves for an external site; one sent to its own server runs", async () => {
  const contact = { title: "Contact", text: "Contact\nNothing sent", elements: [el("e1", "button", "Send message", { type: "submit" }), el("e2", "button", "Save draft", { type: "submit" })],
    effects: { e1: () => ({ sends: [post("https://forms.spark-test.example/submit?form=never-shown", { body: "message=hello", then: session => { session.page.text = "Contact\nMessage sent"; } })] }),
      e2: () => ({ sends: [post("http://127.0.0.1:5173/save", { body: "message=hello", then: session => { session.page.text = "Contact\nDraft saved"; } })] }) } };
  const { conv, browse, sentTo, run } = setup("ask", { pages: { "contact.html": contact } });
  await browse({ action: "open", url: "contact.html" });
  const { approval, outcome } = await answered(browse, conv, run, { action: "click", ref: "e1" }, false);
  assert.deepEqual({ ...approval.browser, bot: undefined }, { site: "https://forms.spark-test.example", page: "contact.html", action: "click", element: { role: "button", name: "Send message" },
    request: { method: "POST", target: "https://forms.spark-test.example/submit", via: "form" }, bot: undefined,
    reason: "Your own page submits a form (POST) to forms.spark-test.example, an external site. 'Send message' suggests a purchase, message, deletion or another lasting effect." });
  assert.equal(outcome.result.declined, true);
  assert.equal((await browse({ action: "click", ref: "e2" })).result.changed, "Draft saved", "the user's own server is not external");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.deepEqual(sentTo(), ["POST http://127.0.0.1:5173/save"]);
  // Switched to Auto mode in the same run: the declined request from that button stays declined, unasked; the user's
  // decline is never overridden. Anything else the run's actions send goes unasked.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const again = (await browse({ action: "click", ref: "e1" })).result;
  assert.equal(again.declined, true); assert.match(again.error, /^The user already declined POST https:\/\/forms\.spark-test\.example\/submit in this run/);
  contact.elements.push(el("e3", "button", "Send copy", { type: "button" }));
  contact.effects.e3 = () => ({ sends: [post("https://forms.spark-test.example/copy", { via: "script", body: "message=hello" })] });
  await browse({ action: "open", url: "contact.html" });
  assert.deepEqual((await browse({ action: "click", ref: "e3" })).result.sent, ["POST https://forms.spark-test.example/copy"]);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nobody asked in Auto mode");
  assert.deepEqual(sentTo(), ["POST http://127.0.0.1:5173/save", "POST https://forms.spark-test.example/copy"]);
});

test("Auto mode: the user's own page sends its form to an external site without a prompt", async () => {
  const contact = { title: "Contact", text: "Contact\nNothing sent", elements: [el("e1", "button", "Send message", { type: "submit" })],
    effects: { e1: () => ({ sends: [post("https://forms.spark-test.example/submit?form=never-shown", { body: "message=hello", then: session => { session.page.text = "Contact\nMessage sent"; } })] }) } };
  const { conv, browse, sentTo } = setup("auto", { pages: { "contact.html": contact } });
  await browse({ action: "open", url: "contact.html" });
  const sent = (await browse({ action: "click", ref: "e1" })).result;
  assert.equal(sent.changed, "Message sent"); assert.deepEqual(sent.sent, ["POST https://forms.spark-test.example/submit"]);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.deepEqual(sentTo(), ["POST https://forms.spark-test.example/submit"]);
});

for (const mode of ["auto", "ask"]) test(`${mode === "auto" ? "Auto" : "Ask"} mode: a request that carries a password to an external site is refused outright, without asking; typing a password on an external site is refused before anything is typed`, async () => {
  const login = { title: "Login", text: "Login", elements: [el("e1", "textbox", "Password", { tag: "input", type: "password", value: "" }), el("e2", "button", "Log in", { type: "submit" }), el("e3", "button", "Remember me", { type: "button" })],
    facts: { e1: { editable: true } },
    effects: { e2: () => ({ sends: [post("https://accounts.spark-test.example/login", { body: "user=ada&password=dummy-secret-42", then: session => { session.page.text = "Logged in"; } })] }),
      e3: () => ({ sends: [post("https://accounts.spark-test.example/remember", { via: "script", body: btoa("dummy-secret-42"), then: () => ({}) })] }) } };
  const prefilled = { ...login, title: "Prefilled", passwords: ["page-held-secret"], effects: { e2: () => ({ sends: [post("https://accounts.spark-test.example/login", { via: "script", body: "{\"password\":\"page-held-secret\"}" })] }) } };
  const { conv, browse, browser, sentTo } = setup(mode, { pages: { "login.html": login, "http://127.0.0.1:5173/prefilled.html": prefilled } });
  await browse({ action: "open", url: "login.html" });
  // A dummy login on the user's own page may type the password; the server marks it secret, so main keeps it home.
  assert.equal((await browse({ action: "fill", ref: "e1", value: "dummy-secret-42" })).result.error, undefined);
  assert.equal(browser.actions().find(call => call.action === "fill").secret, true);
  const refused = await browse({ action: "click", ref: "e2" });
  assert.equal(refused.result.error, "Refused POST https://accounts.spark-test.example/login after clicking 'Log in': it carries a password to an external site, so it was cancelled. Login and payment on external sites are out of scope; this browser has no accounts.");
  assert.equal(refused.detail.startsWith("Refused: POST https://accounts.spark-test.example/login carried a password to an external site"), true, refused.detail);
  assert.ok(!JSON.stringify(refused).includes("dummy-secret-42"));
  // In base64 from a script too.
  assert.match((await browse({ action: "click", ref: "e3" })).result.error, /^Refused POST https:\/\/accounts\.spark-test\.example\/remember after clicking 'Remember me': it carries a password/);
  // A password the page itself holds.
  await browse({ action: "open", url: "http://127.0.0.1:5173/prefilled.html" });
  assert.match((await browse({ action: "click", ref: "e2" })).result.error, /^Refused POST https:\/\/accounts\.spark-test\.example\/login after clicking 'Log in': it carries a password/);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nobody was asked"); assert.deepEqual(sentTo(), []);
  // On an external site the password is never typed at all.
  await browse({ action: "open", url: ITEM });
  const typed = (await browse({ action: "fill", ref: "e4", value: "hunter2" })).result;
  assert.equal(typed.error, "Refused typing into 'Password': login and payment on external sites are out of scope; this browser has no accounts (it types into a password, card, PIN or other secret field). Nothing was typed.");
  assert.ok(!browser.actions().some(call => call.action === "fill" && call.value === "hunter2"), "only inspected");
});

for (const mode of ["ask", "auto"]) test(`${mode === "auto" ? "Auto" : "Ask"} mode: requests the page sends by itself are cancelled and counted, never asked; one left undecided is cancelled at the next action`, async () => {
  const busy = { title: "Busy", text: "Busy", elements: [el("e1", "button", "Go", { type: "button" })], background: [post("https://stats.spark-test.example/collect", { via: "script" }), post("https://graph.spark-test.example/query", { via: "script" })] };
  const { conv, browse, browser, sentTo, run } = setup(mode, { pages: { [`${SHOP}/busy.html`]: busy } });
  const opened = (await browse({ action: "open", url: `${SHOP}/busy.html` })).result;
  assert.match(opened.summary, /· 2 outgoing requests cancelled$/);
  assert.equal(opened.cancelledCount, 2);
  assert.deepEqual(opened.cancelledRequests, ["POST https://stats.spark-test.example/collect (sent while no agent action was running)", "POST https://graph.spark-test.example/query (sent while no agent action was running)"]);
  browser.background(run, [post(`${SHOP}/api/autosave`, { via: "script" })]);
  const snapshot = (await browse({ action: "snapshot" })).result;
  assert.equal(snapshot.cancelledCount, 3, "a snapshot shows the current page's");
  // Held by an action the server never decided (a bridge call outside the tool): the next action cancels it first.
  busy.effects = { e1: () => ({ sends: [post(`${SHOP}/api/go`, { via: "script" })] }) };
  await browse({ action: "open", url: `${SHOP}/busy.html` });
  assert.deepEqual((await browser.bridge.act({ session: run, action: "click", ref: "e1" })).held.map(item => item.url), [`${SHOP}/api/go`]);
  const next = (await browse({ action: "snapshot" })).result;
  assert.ok(next.cancelledRequests.includes(`POST ${SHOP}/api/go (no decision came before the next action)`), JSON.stringify(next.cancelledRequests));
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.deepEqual(sentTo(), []);
});

test("Ask mode: an approval given after more than 10 minutes is still honoured, and one the page or the session gave up meanwhile is refused cleanly", async () => {
  const { conv, browse, browser, sentTo, run } = setup("ask");
  await browse({ action: "open", url: ITEM });
  let action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
  // The user takes longer than main's 10 idle minutes: the session is held, so it and the request stay.
  assert.equal(browser.held(run), 1, "held while the user decides");
  assert.equal(browser.expireIdle(run), false, "the idle close passes it by");
  decideApproval(approval.id, run, true);
  assert.equal((await action).result.changed, "Order placed", "the request went once the user approved");
  assert.deepEqual(sentTo(), [`POST ${SHOP}/order`]);
  assert.equal(browser.held(run), 0, "let go once main had the answer");
  assert.equal(browser.expireIdle(run), true, "after the decision the idle close applies again");
  // The page gives the request up while the user decides (its fetch aborted): approved, nothing goes, and the reply says so.
  await browse({ action: "open", url: ITEM });
  action = browse({ action: "click", ref: "e6" }); approval = await pending(conv.id);
  browser.giveUp(run);
  decideApproval(approval.id, run, true);
  let result = (await action).result;
  assert.equal(result.error, `Nothing was sent: POST ${SHOP}/api/like after clicking 'Like' was approved, but the page gave it up while it waited.`);
  // The session closes while the user decides (the app quits it, a fourth one needs the room): nothing goes either.
  action = browse({ action: "click", ref: "e1" }); approval = await pending(conv.id);
  await browser.bridge.close(run);
  decideApproval(approval.id, run, true);
  result = (await action).result;
  assert.equal(result.error, `Nothing was sent: POST ${SHOP}/order after clicking 'Place order' was approved, but the browser session was closed (closed); open the page again.`);
  assert.deepEqual(sentTo(), [`POST ${SHOP}/order`], "still only the first order");
});

test("Ask mode: Stop or Send now while the user decides: the held request is cancelled, never sent later", async () => {
  const { conv, browse, browser, sentTo, run, entry, root } = setup("ask");
  await browse({ action: "open", url: ITEM });
  // Send now: the step ends, the run goes on, and main is told to cancel what waits.
  const step = beginStep(run, entry.controller.signal, true);
  cleanups.push(() => { endStep(run); takeQueuedMessages(run); });
  queueMessage(conv.id, run, "Never mind the order.");
  const interrupted = executeTool("browser", { action: "click", ref: "e1" }, { conversationId: conv.id, runId: run, workspace: root, signal: step.signal, bot: getBot("spark"), endpoint: "test", model: "test-model" });
  await pending(conv.id);
  assert.equal(interruptStep(conv.id, run), true);
  await assert.rejects(interrupted, { message: INTERRUPTED_BY_USER });
  await settle();
  assert.equal(browser.pending(run).length, 0, "nothing waits"); assert.equal(browser.held(run), 0);
  assert.equal(pendingApprovals(conv.id).length, 0);
  endStep(run);
  // Stop: the run ends; nothing goes.
  const stopped = browse({ action: "click", ref: "e6" });
  await pending(conv.id);
  stopRun(run);
  await assert.rejects(stopped, { name: "AbortError" });
  await settle();
  assert.deepEqual(sentTo(), []); assert.equal(browser.pending(run).length, 0);
});

test("Ask mode without a run nobody can be asked: a held request is cancelled and the reply says why; Auto mode needs nobody to ask", async () => {
  const { root, browser, sentTo } = setup("ask");
  const conv = createConversation("No run"), context = { conversationId: conv.id, workspace: root };
  await executeTool("browser", { action: "open", url: ITEM }, context);
  const refused = (await executeTool("browser", { action: "click", ref: "e1" }, context)).result;
  assert.equal(refused.error, `Refused POST ${SHOP}/order after clicking 'Place order': it needs the user's approval, which is only possible during an agent run. The page did not send it.`);
  assert.deepEqual(sentTo(), []);
  assert.equal(browser.calls[0].session, `conv:${conv.id}`);
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  assert.deepEqual((await executeTool("browser", { action: "click", ref: "e1" }, context)).result.sent, [`POST ${SHOP}/order`]);
  assert.deepEqual(sentTo(), [`POST ${SHOP}/order`]);
});

test("Ask mode: requests to one address in a batch are asked once, and the card says how many and whether they differ; a page that keeps posting is cut off after five rounds", async () => {
  let rounds = 0;
  const chain = () => ({ sends: [post(`${SHOP}/api/step?n=${++rounds}`, { via: "script", then: chain })] });
  const twice = { title: "Twice", text: "Twice", elements: [el("e1", "button", "Send twice", { type: "button" }), el("e2", "button", "Chain", { type: "button" }), el("e3", "button", "Double submit", { type: "button" })],
    effects: { e1: () => ({ sends: [post(`${SHOP}/api/twice?a=1`, { via: "script" }), post(`${SHOP}/api/twice?a=2`, { via: "script" })] }), e2: chain,
      e3: () => ({ sends: [post(`${SHOP}/api/same`, { via: "script", body: "x=1" }), post(`${SHOP}/api/same`, { via: "script", body: "x=1" })] }) } };
  const { conv, browse, browser, sentTo, run } = setup("ask", { pages: { [`${SHOP}/twice.html`]: twice } });
  await browse({ action: "open", url: `${SHOP}/twice.html` });
  // Two different operations on one RPC-style address: one card, which counts them and says they differ.
  const { approval, outcome } = await answered(browse, conv, run, { action: "click", ref: "e1" }, true);
  assert.deepEqual(approval.browser.request, { method: "POST", target: `${SHOP}/api/twice`, via: "script", count: 2, differ: true });
  assert.equal(approval.args.request, `POST ${SHOP}/api/twice (2 requests with different contents)`);
  assert.deepEqual(outcome.result.sent, [`POST ${SHOP}/api/twice (2 requests)`]); assert.deepEqual(sentTo(), [`POST ${SHOP}/api/twice`, `POST ${SHOP}/api/twice`]);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "one answer for both");
  // Two identical requests (a double submit): one card that says they are the same.
  const same = await answered(browse, conv, run, { action: "click", ref: "e3" }, false);
  assert.deepEqual(same.approval.browser.request, { method: "POST", target: `${SHOP}/api/same`, via: "script", count: 2, differ: false });
  assert.deepEqual(same.outcome.result.notSent, [`POST ${SHOP}/api/same (2 requests) (declined by the user)`]);
  // Each approval leads to one more request: five are asked, the sixth is cancelled unasked.
  const action = browse({ action: "click", ref: "e2" });
  for (let index = 0; index < 5; index++) { const approval = await pending(conv.id); assert.equal(approval.browser.request.count, undefined, "one request, no count"); decideApproval(approval.id, run, true); await settle(); }
  const result = (await action).result;
  assert.deepEqual(result.sent, [`POST ${SHOP}/api/step (5 requests)`], "one line for the five sent, counted"); assert.equal(sentTo().filter(item => item.endsWith("/api/step")).length, 5);
  assert.deepEqual(result.notSent, [`POST ${SHOP}/api/step (cancelled: the page kept sending one request after another)`]);
  assert.equal(browser.calls.filter(call => call.action === "decide").at(-1).final, true, "the last round's decision is final");
});

test("the log records declined and refused requests as outcomes, never their URL or body", async () => {
  const directory = tempWorkspace(); cleanups.push(() => directory.cleanup());
  const { conv, browse, run } = setup("ask");
  process.env.SPARK_LOG_DIR = join(directory.path, "logs");
  await browse({ action: "open", url: ITEM });
  await answered(browse, conv, run, { action: "click", ref: "e1" }, false);
  await browse({ action: "click", ref: "e1" });
  await answered(browse, conv, run, { action: "click", ref: "e6" }, true);
  const { readFileSync } = await import("node:fs");
  const lines = readFileSync(join(directory.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const actions = lines.filter(line => line.event === "browser.action");
  assert.deepEqual(actions.map(line => [line.action, line.outcome]), [["open", "ok"], ["click", "declined"], ["click", "declined"], ["click", "ok"]]);
  for (const line of lines.filter(line => /^(browser\.action|approval\.)/.test(line.event))) assert.ok(!/spark-test|https?:|item=lamp|never-shown/.test(JSON.stringify(line)), JSON.stringify(line));
});

test("Auto mode: every request of one click goes, counted on one line per address", async () => {
  const twice = { title: "Twice", text: "Twice", elements: [el("e1", "button", "Send twice", { type: "button" }), el("e2", "button", "Edit", { type: "button" })],
    effects: { e1: () => ({ sends: [post(`${SHOP}/api/twice?a=1`, { via: "script" }), post(`${SHOP}/api/twice?a=2`, { via: "script" })] }),
      e2: () => ({ sends: [post(`${SHOP}/api/item`, { method: "PUT", via: "script", body: "name=lamp" }), post(`${SHOP}/api/item/7`, { method: "DELETE", via: "script" })] }) } };
  const { conv, browse, sentTo } = setup("auto", { pages: { [`${SHOP}/twice.html`]: twice } });
  await browse({ action: "open", url: `${SHOP}/twice.html` });
  const both = (await browse({ action: "click", ref: "e1" })).result;
  assert.deepEqual(both.sent, [`POST ${SHOP}/api/twice (2 requests)`]); assert.match(both.summary, /· sent POST http:\/\/shop\.spark-test\.example\/api\/twice \(2 requests\)/);
  const edit = (await browse({ action: "click", ref: "e2" })).result;
  assert.deepEqual(edit.sent, [`PUT ${SHOP}/api/item`, `DELETE ${SHOP}/api/item/7`]); assert.match(edit.summary, /· sent 2 requests/);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.deepEqual(sentTo(), [`POST ${SHOP}/api/twice`, `POST ${SHOP}/api/twice`, `PUT ${SHOP}/api/item`, `DELETE ${SHOP}/api/item/7`]);
});

/**
 * BA verification: in Auto mode a form POST whose answer took 12 s ran past the click's 10 s, and main's reply lost
 * what it had sent: the model, told only that the page stopped responding, would order a second time, unasked. Main
 * now lists what it let go in every reply that ends the action (and keeps a page that is still loading the answer),
 * and the result says first that the request went. In Ask mode the decision that sent it times out the same way.
 */
for (const mode of ["auto", "ask"]) test(`${mode === "auto" ? "Auto" : "Ask"} mode: an action that runs past its time limit after its request went says it was sent and not to repeat it`, async () => {
  const checkout = { title: "Checkout", text: "Checkout\nNothing ordered", elements: [el("e1", "button", "Pay now", { type: "submit" })],
    effects: { e1: () => ({ sends: [post(`${SHOP}/checkout?cart=never-shown`, { body: "item=lamp", then: () => ({ timeout: true }) })] }) } };
  const { conv, browse, browser, sentTo, run } = setup(mode, { pages: { [`${SHOP}/checkout.html`]: checkout } });
  await browse({ action: "open", url: `${SHOP}/checkout.html` });
  const { outcome } = mode === "auto" ? { outcome: await browse({ action: "click", ref: "e1" }) } : await answered(browse, conv, run, { action: "click", ref: "e1" }, true);
  // The call that timed out: the click itself in Auto mode, the decision that continued it in Ask mode.
  assert.equal(browser.calls.at(-1).action, mode === "auto" ? "click" : "decide");
  assert.deepEqual(outcome.result.sent, [`POST ${SHOP}/checkout`]); assert.equal(outcome.result.notSent, undefined, "not reported as lost");
  assert.equal(outcome.result.error, `Already sent after clicking 'Pay now': POST ${SHOP}/checkout. Do not repeat the action. Click timed out after 10 s while the page waited for the answer to a request it sent; it is still loading, so take a snapshot to see the answer`);
  assert.equal(outcome.detail.startsWith("Already sent after clicking 'Pay now'"), true, outcome.detail);
  assert.ok(!JSON.stringify(outcome).includes("never-shown"), "no query string in the reply");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.deepEqual(sentTo(), [`POST ${SHOP}/checkout`], "sent once");
});

/**
 * BA verification (minor): "Send now" while the action still waited for the answer to a request main had let go (an
 * Auto-mode click's order, an approved one in Ask mode) gave the model only "Interrupted ... check its effects". Main
 * now answers the abort with what went, and the interrupted result begins with it; the session stays. An interrupt
 * while the user still decides sends nothing and says nothing more (the test above).
 */
for (const mode of ["auto", "ask"]) test(`${mode === "auto" ? "Auto" : "Ask"} mode: "Send now" after the request went says it was sent and not to repeat it`, async () => {
  const checkout = { title: "Checkout", text: "Checkout\nNothing ordered", elements: [el("e1", "button", "Pay now", { type: "submit" })],
    effects: { e1: () => ({ sends: [post(`${SHOP}/checkout?cart=never-shown`, { body: "item=lamp", then: () => ({ hang: true }) })] }) } };
  const { conv, browser, sentTo, run, entry, root } = setup(mode, { pages: { [`${SHOP}/checkout.html`]: checkout } });
  const step = beginStep(run, entry.controller.signal, true);
  cleanups.push(() => { endStep(run); takeQueuedMessages(run); });
  const context = { conversationId: conv.id, runId: run, workspace: root, signal: step.signal, bot: getBot("spark"), endpoint: "test", model: "test-model" };
  await executeTool("browser", { action: "open", url: `${SHOP}/checkout.html` }, context);
  const clicked = executeTool("browser", { action: "click", ref: "e1" }, context);
  if (mode === "ask") decideApproval((await pending(conv.id)).id, run, true);
  for (let i = 0; i < 400 && !sentTo().length; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(sentTo(), [`POST ${SHOP}/checkout`], "the order went; the action waits for its answer");
  queueMessage(conv.id, run, "Add a gift note too.");
  assert.equal(interruptStep(conv.id, run), true);
  await assert.rejects(clicked, { name: "AbortError", message: `Already sent after clicking 'Pay now': POST ${SHOP}/checkout. Do not repeat the action. ${INTERRUPTED_BY_USER}` });
  assert.deepEqual(browser.aborts.at(-1), { action: mode === "auto" ? "click" : "decide", keepSession: true });
  assert.ok(browser.sessions.has(run), "the session stays");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.equal(browser.pending(run).length, 0); assert.deepEqual(sentTo(), [`POST ${SHOP}/checkout`], "sent once");
});

/**
 * B2n verification: a redirect hop of a page script's request went out while main still held it (Chromium follows a
 * script's redirect before the hop's onBeforeRequest answers). Main now decides every hop at once: an approved request
 * goes on only to its approved site; any other hop with an external effect is cancelled and the reply says so.
 */
for (const mode of ["ask", "auto"]) test(`${mode === "auto" ? "Auto" : "Ask"} mode: a redirect never carries a request on to an external site: refused at once, and the reply says it was not sent`, async () => {
  const PAY = "http://pay.spark-other.example";
  const relay = { title: "Relay", text: "Relay\nNothing sent", elements: [el("e1", "button", "Save", { type: "button" }), el("e2", "button", "Pay", { type: "button" }), el("e3", "button", "Order", { type: "button" })],
    effects: {
      // The user's own server answers 307 to an external site: the hop is refused, nobody is asked.
      e1: () => ({ sends: [post("http://127.0.0.1:5173/l/save", { via: "script", body: "draft=1", redirect: `${SHOP}/hit/save` })] }),
      // An approved external POST that its server sends on to another site: the first goes, the hop does not.
      e2: () => ({ sends: [post(`${SHOP}/ext/pay`, { via: "script", body: "pay=1", redirect: `${PAY}/hit/pay` })] }),
      // One that stays on the approved site goes on.
      e3: () => ({ sends: [post(`${SHOP}/ext/order`, { via: "script", body: "item=lamp", redirect: `${SHOP}/order/done`, then: session => { session.page.text = "Relay\nOrdered"; } })] }),
    } };
  const { conv, browse, sentTo, run } = setup(mode, { pages: { "http://127.0.0.1:5173/relay.html": relay } });
  // Ask mode: the user approves each external POST; Auto mode: it goes unasked, as if approved.
  const allowed = async args => (mode === "auto" ? { outcome: await browse(args) } : answered(browse, conv, run, args, true));
  await browse({ action: "open", url: "http://127.0.0.1:5173/relay.html" });
  const saved = await browse({ action: "click", ref: "e1" });
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "a redirect is never asked about");
  assert.equal(saved.result.error, `After clicking 'Save', http://127.0.0.1:5173/l/save redirected the page's POST on to ${SHOP}/hit/save; a redirect that carries such a request on to an external site is not followed, so nothing was sent there.`);
  assert.equal(saved.detail.startsWith(`Not followed: a redirect of POST to ${SHOP}/hit/save`), true, saved.detail);
  assert.deepEqual(saved.result.notSent, [`POST ${SHOP}/hit/save (refused: the server redirected it to ${SHOP}; a redirect that carries it on to an external site is not followed)`]);
  assert.deepEqual(sentTo(), ["POST http://127.0.0.1:5173/l/save"], "only the user's own server got it");
  const paid = await allowed({ action: "click", ref: "e2" });
  if (mode === "ask") assert.deepEqual(paid.approval.browser.request, { method: "POST", target: `${SHOP}/ext/pay`, via: "script" });
  assert.deepEqual(paid.outcome.result.sent, [`POST ${SHOP}/ext/pay`]);
  assert.deepEqual(paid.outcome.result.notSent, [`POST ${PAY}/hit/pay (refused: the server redirected it to ${PAY}; a redirect that carries it on to an external site is not followed)`]);
  assert.match(paid.outcome.result.summary, mode === "ask" ? /sent POST http:\/\/shop\.spark-test\.example\/ext\/pay after the user's approval · 1 request not sent/ : /sent POST http:\/\/shop\.spark-test\.example\/ext\/pay · 1 request not sent/);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "the hop was not asked about");
  const ordered = await allowed({ action: "click", ref: "e3" });
  assert.equal(ordered.outcome.result.changed, "Ordered"); assert.equal(ordered.outcome.result.notSent, undefined);
  assert.deepEqual(sentTo(), ["POST http://127.0.0.1:5173/l/save", `POST ${SHOP}/ext/pay`, `POST ${SHOP}/ext/order`, `POST ${SHOP}/order/done`], "nothing reached the other site");
});

/**
 * B2n verification: a second request from the same click (a PUT and then a DELETE, a POST a moment after the first)
 * was cancelled as "the page sent it without an agent action". Main now collects a burst into one batch and holds what
 * the page sends while the user decides with it, so each is asked about, in the same round or the next.
 */
test("Ask mode: every request one click sends is asked about: a burst in one round, one sent while the user decides in the next", async () => {
  const edit = { title: "Edit", text: "Edit\nNothing sent", elements: [el("e1", "button", "Edit", { type: "button" }), el("e2", "button", "Double", { type: "button" })],
    effects: {
      e1: () => ({ sends: [post(`${SHOP}/api/item`, { method: "PUT", via: "script", body: "name=lamp" }), post(`${SHOP}/api/item/7`, { method: "DELETE", via: "script" })] }),
      // The second POST arrives while the user decides on the first.
      e2: () => ({ sends: [post(`${SHOP}/hit/a`, { via: "script", body: "a" })], later: [post(`${SHOP}/hit/b`, { via: "script", body: "b" })] }),
    } };
  const { conv, browse, browser, sentTo, run } = setup("ask", { pages: { [`${SHOP}/edit.html`]: edit } });
  await browse({ action: "open", url: `${SHOP}/edit.html` });
  // A PUT and a DELETE from one click: two cards in one round, the PUT allowed, the DELETE declined.
  let action = browse({ action: "click", ref: "e1" });
  let approval = await pending(conv.id);
  assert.deepEqual(approval.browser.request, { method: "PUT", target: `${SHOP}/api/item`, via: "script" });
  decideApproval(approval.id, run, true); await settle();
  approval = await pending(conv.id);
  assert.deepEqual(approval.browser.request, { method: "DELETE", target: `${SHOP}/api/item/7`, via: "script" });
  decideApproval(approval.id, run, false);
  let result = (await action).result;
  assert.deepEqual(result.sent, [`PUT ${SHOP}/api/item`]); assert.deepEqual(result.notSent, [`DELETE ${SHOP}/api/item/7 (declined by the user)`]);
  assert.equal(browser.calls.filter(call => call.action === "decide").length, 1, "both answered in one decision");
  // A POST the page sends while the user decides on the first: held, and asked about next, never cancelled as the page's own.
  action = browse({ action: "click", ref: "e2" });
  approval = await pending(conv.id);
  assert.equal(approval.browser.request.target, `${SHOP}/hit/a`);
  decideApproval(approval.id, run, true); await settle();
  approval = await pending(conv.id);
  assert.equal(approval.browser.request.target, `${SHOP}/hit/b`, "the follow-up is asked about in the next round");
  decideApproval(approval.id, run, true);
  result = (await action).result;
  assert.deepEqual(result.sent, [`POST ${SHOP}/hit/a`, `POST ${SHOP}/hit/b`]); assert.equal(result.cancelledRequests, undefined, "nothing was cancelled as the page's own");
  assert.deepEqual(sentTo(), [`PUT ${SHOP}/api/item`, `POST ${SHOP}/hit/a`, `POST ${SHOP}/hit/b`]);
  // A page that sends later still, when nothing waits for a decision any more: cancelled, and the reason does not deny the action.
  browser.background(run, [post(`${SHOP}/hit/c`, { via: "script" })]);
  assert.deepEqual((await browse({ action: "snapshot" })).result.cancelledRequests, [`POST ${SHOP}/hit/c (sent while no agent action was running)`]);
});

/**
 * B2n verification: a password typed key by key into a password field in a closed shadow root was not refused (main's
 * facts were the host's). Main now follows the focus with DevTools into closed shadow roots and frames and reports the
 * field itself (`inside`); where it cannot look (`opaque`), a typed character counts as typing a secret.
 */
for (const mode of ["auto", "ask"]) test(`${mode === "auto" ? "Auto" : "Ask"} mode: keys typed into a password field in a closed shadow root or a frame are refused on an external site; where main cannot look, characters are too`, async () => {
  const widget = (focusedFacts, extra = {}) => ({ title: "Widget", text: "Widget", elements: [], focusedFacts, ...extra });
  const hiddenPassword = { ref: "", tag: "input", role: "textbox", name: "Widget password", type: "password", editable: true, inside: "shadow", submits: true, form: { method: "post", action: `${SHOP}/hit/login`, hasPassword: true } };
  const framedCard = { ref: "", tag: "input", role: "textbox", name: "Card number", type: "text", editable: true, autocomplete: "cc-number", inside: "frame" };
  const pages = { [`${SHOP}/shadow.html`]: widget(hiddenPassword, { effects: { "key:Enter": () => ({ sends: [post(`${SHOP}/hit/login`, { body: "pw=x" })] }) } }), [`${SHOP}/card.html`]: widget(framedCard),
    [`${SHOP}/opaque.html`]: widget({ ref: "e3", tag: "iframe", role: "clickable", name: "", opaque: "frame" }), [`${SHOP}/closed.html`]: widget({ ref: "e4", tag: "pw-widget", role: "clickable", name: "", opaque: "shadow" }),
    "http://127.0.0.1:5173/shadow.html": widget(hiddenPassword) };
  const { conv, browse, browser, sentTo, run } = setup(mode, { pages });
  for (const [url, name, why] of [[`${SHOP}/shadow.html`, "'Widget password'", "it types into a password, card, PIN or other secret field"], [`${SHOP}/card.html`, "'Card number'", "it types into a password, card, PIN or other secret field"],
    [`${SHOP}/opaque.html`, "'clickable'", "it types into a frame the browser cannot look into, which may hold a password or card field"], [`${SHOP}/closed.html`, "'clickable'", "it types into a closed component the browser cannot look into, which may hold a password or card field"]]) {
    await browse({ action: "open", url });
    for (const key of ["h", "Shift+H", "9"]) {
      const refused = (await browse({ action: "press", key })).result;
      assert.equal(refused.error, `Refused pressing ${key} on ${name}: login and payment on external sites are out of scope; this browser has no accounts (${why}). No key was pressed.`, `${url} ${key}`);
    }
  }
  assert.ok(!browser.actions().some(call => call.action === "press"), "every key was only inspected, never pressed");
  // Keys that type nothing still run there; what Enter sends is asked about in Ask mode and goes in Auto mode, as everywhere.
  await browse({ action: "open", url: `${SHOP}/shadow.html` });
  assert.equal((await browse({ action: "press", key: "Tab" })).result.error, undefined);
  if (mode === "ask") {
    const enter = await answered(browse, conv, run, { action: "press", key: "Enter" }, false);
    assert.match(enter.approval.browser.reason, /^The page submits a form \(POST\) to shop\.spark-test\.example/);
    assert.deepEqual(enter.approval.browser.element, { role: "textbox", name: "Widget password" }, "the card names the field main found inside");
    assert.equal(enter.outcome.result.declined, true);
  } else assert.deepEqual((await browse({ action: "press", key: "Enter" })).result.sent, [`POST ${SHOP}/hit/login`]);
  // On the user's own page a dummy password may be typed there, key by key.
  await browse({ action: "open", url: "http://127.0.0.1:5173/shadow.html" });
  assert.equal((await browse({ action: "press", key: "h" })).result.error, undefined);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0); assert.deepEqual(sentTo(), mode === "ask" ? [] : [`POST ${SHOP}/hit/login`]);
});
