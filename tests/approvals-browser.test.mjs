import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { el, installFakeBrowser } from "./fakeBrowser.mjs";
import { closeDb, createConversation, finishRun } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { executeTool } from "../lib/tools.ts";
import { getBot, saveBot } from "../lib/bots.ts";
import { pendingApprovals, decideApproval } from "../lib/toolApprovals.ts";
import { GET } from "../app/api/tool-approvals/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

const SHOP = "http://shop.spark-test.example/shop/item.html";
/** The same controls on an external shop, a workspace file and a loopback dev server. */
function controls(origin) {
  return { title: "Item", text: "Item\nNothing happened",
    elements: [el("e1", "button", "Place order", { type: "submit" }), el("e2", "button", "Next", { type: "button" }), el("e3", "searchbox", "Search", { tag: "input", type: "search", value: "" }),
      el("e4", "textbox", "Password", { tag: "input", type: "password", value: "" }), el("e5", "link", "Details", { href: `${origin}/shop/details.html` }), el("e6", "button", "More", { type: "button" })],
    facts: { e1: { type: "submit", submits: true, form: { method: "post", action: `${origin}/order?session=never-shown`, hasPassword: false } }, e3: { editable: true, submits: true, form: { method: "get", action: `${origin}/search`, hasPassword: false } },
      e4: { editable: true, autocomplete: "current-password" } },
    effects: { e1: session => { session.page.text = "Item\nOrder placed"; }, e2: session => { session.page.text = "Item\nStep 2"; }, e6: session => { session.page.text += "\nMore shown"; }, e5: () => ({ navigate: `${origin}/shop/details.html` }) } };
}
/** The user's own contact page, whose forms send to an external service, an external search, an external login and its own server. */
function contact(own, from) {
  const post = (action, hasPassword = false) => ({ method: "post", action, hasPassword });
  return { title: "Contact", text: "Contact\nNothing sent",
    elements: [el("e1", "button", "Send message", { type: "submit" }), el("e2", "button", "Search docs", { type: "submit" }), el("e3", "button", "Log in", { type: "submit" }),
      el("e4", "button", "Save draft", { type: "submit" }), el("e5", "textbox", "Message", { tag: "input", type: "text", value: "" })],
    // Main never reuses a ref in a session; the form's own target keeps the two pages' buttons apart here.
    facts: { e1: { submits: true, form: post(`https://forms.spark-test.example/submit?form=never-shown&from=${from}`) }, e2: { submits: true, form: { method: "get", action: "https://search.spark-test.example/", hasPassword: false } },
      e3: { submits: true, form: post("https://accounts.spark-test.example/login", true) }, e4: { submits: true, form: post(`${own}/save`) },
      e5: { submits: true, form: post("https://forms.spark-test.example/submit?form=never-shown") } },
    effects: { e1: session => { session.page.text = "Contact\nMessage sent"; }, e2: session => { session.page.text = "Contact\nSearched"; }, e4: session => { session.page.text = "Contact\nDraft saved"; },
      "e5+Enter": session => { session.page.text = "Contact\nSent with Enter"; } } };
}
/**
 * Controls a page made editable, with the facts main reports for them: a contenteditable order button and login button,
 * a contenteditable role=button, an editable span inside a submit button, and a real editor. Measured in Electron 44:
 * each control still activates on a click (the buttons on Enter and Space too).
 */
const EDITABLE_SHOP = "http://shop.spark-test.example/shop/editable.html";
function editable(action) {
  const ce = { editable: true, editingHost: true }, post = (hasPassword = false) => ({ method: "post", action, hasPassword });
  return { title: "Editable shop", text: "Editable shop\nNothing happened",
    elements: [el("e1", "button", "Place order", { type: "submit" }), el("e2", "button", "Log in", { type: "submit" }), el("e3", "button", "Buy now", { tag: "div" }),
      el("e4", "textbox", "Gift card", { tag: "span" }), el("e5", "textbox", "Message", { tag: "div", value: "" })],
    facts: { e1: { submits: true, form: post(), ...ce }, e2: { submits: true, form: post(true), ...ce }, e3: ce, e4: { ...ce, inControl: true, submits: true, form: post() }, e5: { ...ce, submits: false, form: post() } },
    effects: { e1: session => { session.page.text = "Editable shop\nOrder placed"; }, e3: session => { session.page.text = "Editable shop\nBought"; }, e4: session => { session.page.text = "Editable shop\nGift card ordered"; } } };
}
/**
 * An order form with the facts main reports (measured in Electron 44): Enter in its quantity field, on its gift-wrap
 * checkbox or in its delivery date posts the order, through the form's default button; so does a carriage return.
 */
const ORDER = "http://shop.spark-test.example/shop/order.html";
function order(action) {
  const sends = { submits: true, form: { method: "post", action, hasPassword: false } };
  const placed = how => session => { session.page.text = `Order\nOrder placed ${how}`; };
  return { title: "Order", text: "Order\nNothing ordered",
    elements: [el("e1", "textbox", "Quantity", { tag: "input", type: "text", value: "1" }), el("e2", "checkbox", "Gift wrap", { tag: "input", type: "checkbox", checked: false }),
      el("e3", "date input", "Delivery day", { tag: "input", type: "date", value: "2026-10-02" }), el("e4", "button", "Next step", { type: "button" })],
    facts: { e1: { fieldName: "quantity", ...sends }, e2: sends, e3: sends, e4: { form: { method: "post", action, hasPassword: false } } },
    effects: { "key:\r": placed("with CR"), "key:Shift+\r": placed("with Shift+CR"), "key:\n": placed("with LF"), "key:Enter": placed("with Enter"), "e1+\r": placed("after typing"), "e3+Enter": placed("for a day"),
      e1: () => ({}), e2: session => { session.page.elements[1].checked = true; }, e4: session => { session.page.text = "Order\nStep 2"; } } };
}
/**
 * Enter goes through the form's default button, whose formmethod and formaction count (measured): an external GET
 * search whose button posts an order, and the user's own draft that saves locally but whose button sends elsewhere.
 */
const SEARCH = "http://shop.spark-test.example/shop/search.html";
const overridden = action => ({ title: "Search", text: "Search\nNothing sent", elements: [el("e1", "searchbox", "Search", { tag: "input", type: "search", value: "lamp" })],
  facts: { e1: { submits: true, form: { method: "post", action, hasPassword: false } } }, effects: { "e1+Enter": session => { session.page.text = "Search\nSent"; } } });

const pages = { [SHOP]: controls("http://shop.spark-test.example"), "http://shop.spark-test.example/shop/details.html": { title: "Details", text: "Details", elements: [] },
  "form.html": controls("http://127.0.0.1:5173"), "http://127.0.0.1:5173/shop/item.html": controls("http://127.0.0.1:5173"), "http://127.0.0.1:5173/shop/details.html": { title: "Local details", text: "Details", elements: [] },
  "contact.html": contact("http://127.0.0.1:5173", "workspace"), "http://127.0.0.1:5173/contact.html": contact("http://127.0.0.1:5173", "loopback"),
  [EDITABLE_SHOP]: editable("http://shop.spark-test.example/order"), "editable.html": editable("https://forms.spark-test.example/submit"),
  [ORDER]: order("http://shop.spark-test.example/order"), "order.html": order("https://forms.spark-test.example/collect"),
  [SEARCH]: overridden("http://shop.spark-test.example/order"), "draft.html": overridden("https://forms.spark-test.example/collect") };

function setup(mode, fake = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: mode, maxRunSeconds: 60 });
  for (const name of ["form.html", "contact.html", "editable.html", "order.html", "draft.html"]) writeFileSync(join(temp.path, name), `<p>${name}</p>`);
  const browser = installFakeBrowser({ pages, ...fake }); cleanups.push(() => browser.uninstall());
  const conv = createConversation(`Browser ${mode}`), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { try { stopRun(entry.run.id); } catch { /* Already ended. */ } finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark"), endpoint: "test", model: "test-model" };
  const browse = args => executeTool("browser", args, context);
  const clicks = () => browser.acted.filter(call => call.action === "click").map(call => call.ref);
  return { root: temp.path, entry, conv, context, browser, browse, clicks };
}
async function pending(id) { for (let i = 0; i < 400; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

test("Auto mode: an external POST submit pauses with a browser preview; a decline is an answer and is not asked again", async () => {
  const { entry, conv, browse, clicks } = setup("auto");
  await browse({ action: "open", url: SHOP });
  const action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
  assert.equal(approval.tool, "browser");
  assert.deepEqual(approval.args, { action: "click", site: "http://shop.spark-test.example", element: "button: Place order" });
  assert.deepEqual(approval.browser, { site: "http://shop.spark-test.example", page: SHOP, action: "click", kind: "submit", perOrigin: false, reason: "It submits a form (POST).",
    element: { role: "button", name: "Place order" }, form: { method: "post", target: "http://shop.spark-test.example/order" }, mode: "auto", bot: { id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa" } });
  const fetched = await (await GET(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json();
  assert.deepEqual(fetched.approvals[0].browser, approval.browser, "the approval card receives the preview");
  assert.ok(!JSON.stringify(fetched).includes("never-shown"), "no query string reaches the card");
  assert.deepEqual(clicks(), [], "nothing is clicked before the decision");
  decideApproval(approval.id, entry.run.id, false);
  const declinedOutcome = await action, declined = declinedOutcome.result;
  assert.equal(declined.declined, true);
  assert.equal(declined.error, "The user declined clicking 'Place order' on shop.spark-test.example. Do not retry it; continue without it or ask the user.");
  assert.equal(declinedOutcome.detail, "Declined by the user: clicking 'Place order' on shop.spark-test.example", "the stage says what the user decided");
  assert.equal(entry.controller.signal.aborted, false, "declining a browser action does not stop the run");
  assert.deepEqual(clicks(), []);
  const again = (await browse({ action: "click", ref: "e1" })).result;
  assert.equal(again.declined, true); assert.match(again.error, /already declined clicking 'Place order' on shop\.spark-test\.example in this run/);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "the same action is not asked about again");
  // Controls, links and fields on external sites run without asking in Auto mode.
  assert.equal((await browse({ action: "click", ref: "e2" })).result.changed, "Step 2");
  assert.deepEqual(clicks(), ["e2"]);
});

test("Auto mode: approving acts exactly once on the element the user saw; a changed element or a changed model acts on nothing", async () => {
  const { entry, conv, browser, browse, clicks } = setup("auto");
  await browse({ action: "open", url: SHOP });
  let action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
  decideApproval(approval.id, entry.run.id, true);
  const placed = (await action).result;
  assert.equal(placed.changed, "Order placed"); assert.deepEqual(clicks(), ["e1"]);
  const acted = browser.actions().filter(call => call.action === "click");
  assert.equal(acted.length, 1, "one click after approval");
  assert.match(acted[0].expect, /^[0-9a-f]{32}$/, "the click carries the fingerprint the user approved");
  assert.equal(browser.calls.filter(call => call.action === "click" && call.phase === "inspect").length, 1);

  // The button changes its name while the user decides: main refuses, nothing is clicked.
  action = browse({ action: "click", ref: "e1" }); approval = await pending(conv.id);
  browser.sessions.get(entry.run.id).page.elements[0].name = "Place order and subscribe";
  decideApproval(approval.id, entry.run.id, true);
  const changed = (await action).result;
  assert.equal(changed.error, "the element changed after approval; nothing was clicked");
  assert.deepEqual(clicks(), ["e1"], "no second click");

  // A changed bot profile (its model) invalidates the approval: the run stops and nothing is clicked.
  browser.sessions.get(entry.run.id).page.elements[0].name = "Place order";
  action = browse({ action: "click", ref: "e1" }); approval = await pending(conv.id);
  saveBot({ ...getBot("spark"), endpoint: "test", model: "another-model" });
  assert.throws(() => decideApproval(approval.id, entry.run.id, true), /changed\. No action was executed/);
  await assert.rejects(action, { name: "AbortError" });
  assert.equal(entry.controller.signal.aborted, true);
  assert.deepEqual(clicks(), ["e1"]);
});

test("Ask mode: a control on an external site asks once per site per run, a submit every time, and reading never asks", async () => {
  const { entry, conv, browse, clicks, browser } = setup("ask");
  await browse({ action: "open", url: SHOP });
  await browse({ action: "snapshot" }); await browse({ action: "scroll", amount: 400 }); await browse({ action: "wait", ms: 100 });
  assert.match((await browse({ action: "type", ref: "e3", text: "lamp" })).result.summary, /^Typed 4 characters into e3 \(searchbox: Search\)/, "an ordinary field is input");
  assert.equal((await browse({ action: "press", key: "Tab" })).result.error, undefined, "moving focus is reading");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nothing so far asked");
  let action = browse({ action: "click", ref: "e2" }), approval = await pending(conv.id);
  assert.equal(approval.browser.kind, "interact"); assert.equal(approval.browser.perOrigin, true); assert.equal(approval.browser.mode, "ask");
  assert.equal(approval.browser.reason, "It clicks a control whose effect the page decides; in Ask mode, controls on an external site need your approval once per site.");
  decideApproval(approval.id, entry.run.id, true);
  assert.equal((await action).result.changed, "Step 2");
  assert.match((await browse({ action: "click", ref: "e6" })).result.summary, /^Clicked e6 \(button: More\)/, "the site is allowed for the rest of the run");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  action = browse({ action: "click", ref: "e1" }); approval = await pending(conv.id);
  assert.equal(approval.browser.kind, "submit"); assert.equal(approval.browser.perOrigin, false, "a submit asks every time, even on an allowed site");
  decideApproval(approval.id, entry.run.id, false);
  assert.equal((await action).result.declined, true);
  assert.deepEqual(clicks(), ["e2", "e6"]);
  // Enter in a GET search form is reading too; following a link is reading.
  assert.equal((await browse({ action: "type", ref: "e3", text: "desk", key: "Enter" })).result.error, undefined);
  const details = (await browse({ action: "click", ref: "e5" })).result;
  assert.equal(details.navigated, true); assert.equal(details.url, "http://shop.spark-test.example/shop/details.html");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(browser.acted.filter(call => call.action === "type").length, 2);
});

test("Ask mode: credentials on an external site are refused without asking; workspace and loopback pages never ask", async () => {
  const { conv, browse, browser, clicks } = setup("ask");
  await browse({ action: "open", url: SHOP });
  const refused = (await browse({ action: "type", ref: "e4", text: "hunter2" })).result;
  assert.equal(refused.error, "Refused typing into 'Password': login and payment on external sites are out of scope; this browser has no accounts (it types into a password, card, PIN or other secret field). Nothing was typed.");
  assert.ok(!JSON.stringify(refused).includes("hunter2"));
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(browser.acted.length, 0, "the field was only inspected");
  for (const url of ["form.html", "http://127.0.0.1:5173/shop/item.html"]) {
    await browse({ action: "open", url });
    assert.equal((await browse({ action: "click", ref: "e1" })).result.changed, "Order placed", `${url}: a submit on the user's own page`);
    assert.equal((await browse({ action: "click", ref: "e2" })).result.error, undefined);
    assert.equal((await browse({ action: "type", ref: "e4", text: "dummy-password" })).result.error, undefined, `${url}: a dummy login on the user's own page`);
  }
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "the user's own pages never ask");
  assert.deepEqual(clicks(), ["e1", "e2", "e1", "e2"]);
});

test("an external page cannot swap an allowed control for a submit between the check and the click", async () => {
  const { conv, browser, browse, clicks, entry } = setup("auto");
  await browse({ action: "open", url: SHOP });
  // The page renames "Next" and points it at a POST form once the agent has looked at it.
  const page = () => browser.sessions.get(entry.run.id).page;
  let swap = true;
  globalThis.__sparkChatBrowser = Object.freeze({ ...browser.bridge, act: async (request, signal) => {
    if (swap && request.action === "click" && request.ref === "e2" && !request.phase) { page().elements[1].name = "Place order"; page().facts.e2 = { submits: true, form: { method: "post", action: "http://shop.spark-test.example/order", hasPassword: false } }; }
    return browser.bridge.act(request, signal);
  } });
  const swapped = (await browse({ action: "click", ref: "e2" })).result;
  assert.equal(swapped.error, "the element changed while it was being checked; nothing was clicked. Take a snapshot and try again.");
  assert.deepEqual(clicks(), [], "nothing was clicked");
  assert.match(browser.calls.at(-1).expect, /^[0-9a-f]{32}$/, "an external action carries the fingerprint it was classified by");
  // Asked again with the element as it now is, the click is a submit and pauses.
  swap = false;
  const action = browse({ action: "click", ref: "e2" }), approval = await pending(conv.id);
  assert.equal(approval.browser.kind, "submit"); assert.equal(approval.browser.element.name, "Place order");
  decideApproval(approval.id, entry.run.id, false);
  assert.equal((await action).result.declined, true);
  // The user's own pages run every class, so a control that changes its label is not held to a fingerprint.
  await browse({ action: "open", url: "http://127.0.0.1:5173/shop/item.html" });
  await browse({ action: "click", ref: "e6" });
  assert.equal(browser.calls.at(-1).expect, undefined);
  assert.deepEqual(clicks(), ["e6"]);
});

test("a covered or disabled target is refused when it is inspected, before anyone is asked", async () => {
  const { conv, entry, browse, browser, clicks } = setup("ask");
  await browse({ action: "open", url: SHOP });
  const page = browser.sessions.get(entry.run.id).page;
  // A cookie banner over the order button and the control: main would refuse the click after the approval anyway.
  page.covered = { e1: "button: Accept cookies", e2: "button: Accept cookies" };
  assert.equal((await browse({ action: "click", ref: "e1" })).result.error, "e1 (button: Place order) is covered by button: Accept cookies; scroll it into view or close what covers it");
  assert.equal((await browse({ action: "click", ref: "e2" })).result.error, "e2 (button: Next) is covered by button: Accept cookies; scroll it into view or close what covers it");
  page.covered = {}; page.elements[0].disabled = true;
  assert.equal((await browse({ action: "click", ref: "e1" })).result.error, "e1 (button: Place order) is disabled");
  // Enter in a POST form would ask; a disabled field is refused first.
  page.elements[2].disabled = true; page.facts.e3 = { ...page.facts.e3, form: { method: "post", action: "http://shop.spark-test.example/search", hasPassword: false } };
  assert.equal((await browse({ action: "type", ref: "e3", text: "lamp", key: "Enter" })).result.error, "e3 (searchbox: Search) is disabled");
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0, "nobody was asked");
  assert.deepEqual(clicks(), []); assert.equal(browser.acted.length, 0, "only inspected");
  assert.equal(browser.calls.filter(call => call.phase === "inspect").length, 4);
});

test("a form the user's own page sends to an external site is decided as on that site", async () => {
  const { entry, conv, browse, browser, clicks } = setup("auto");
  for (const [url, page] of [["contact.html", "contact.html"], ["http://127.0.0.1:5173/contact.html", "http://127.0.0.1:5173/contact.html"]]) {
    await browse({ action: "open", url });
    const action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
    assert.deepEqual({ ...approval.browser, bot: undefined }, { site: "https://forms.spark-test.example", page, action: "click", kind: "submit", perOrigin: false,
      reason: "It submits a form (POST) from your own page to forms.spark-test.example, an external site.", element: { role: "button", name: "Send message" },
      form: { method: "post", target: "https://forms.spark-test.example/submit" }, mode: "auto", bot: undefined });
    decideApproval(approval.id, entry.run.id, false);
    assert.equal((await action).result.error, "The user declined clicking 'Send message' on forms.spark-test.example. Do not retry it; continue without it or ask the user.");
  }
  // A search that leaves for an external site reads; the page's own server is the user's; a login elsewhere is refused.
  assert.equal((await browse({ action: "click", ref: "e2" })).result.changed, "Searched");
  assert.equal((await browse({ action: "click", ref: "e4" })).result.changed, "Draft saved");
  assert.equal((await browse({ action: "click", ref: "e3" })).result.error, "Refused clicking 'Log in': login and payment on external sites are out of scope; this browser has no accounts (it submits a form with a password field (a login or sign-up) from your own page to accounts.spark-test.example, an external site). Nothing was clicked.");
  // Typing into the form's field and clicking into it send nothing; Enter sends the form, so it asks, and the approved Enter acts once.
  assert.equal((await browse({ action: "type", ref: "e5", text: "Hello" })).result.error, undefined);
  assert.equal((await browse({ action: "click", ref: "e5" })).result.error, undefined);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  const enter = browse({ action: "type", ref: "e5", text: "Hello", key: "Enter" }), approval = await pending(conv.id);
  assert.equal(approval.browser.kind, "submit"); assert.equal(approval.browser.action, "type"); assert.equal(approval.browser.text, "Hello");
  decideApproval(approval.id, entry.run.id, true);
  assert.equal((await enter).result.changed, "Sent with Enter");
  const sent = browser.actions().filter(call => call.action === "type" && call.key === "Enter");
  assert.equal(sent.length, 1); assert.match(sent[0].expect, /^[0-9a-f]{32}$/, "held to the fingerprint the user approved");
  assert.deepEqual(clicks(), ["e2", "e4", "e5"]);
});

for (const mode of ["auto", "ask"]) {
  test(`${mode === "auto" ? "Auto" : "Ask"} mode: a control the page made editable is decided as a control, and a click into an editor runs`, async () => {
    const { entry, conv, browse, browser, clicks } = setup(mode);
    await browse({ action: "open", url: EDITABLE_SHOP });
    const asks = async (args, kind, reason) => {
      const action = browse(args), approval = await pending(conv.id);
      assert.equal(approval.browser.kind, kind, JSON.stringify(args)); assert.equal(approval.browser.reason, reason);
      decideApproval(approval.id, entry.run.id, false);
      assert.equal((await action).result.declined, true);
    };
    // A POST submit asks, by Space on it while focused, by a click, and by a click on the span inside it; once declined, not again.
    browser.sessions.get(entry.run.id).page.focused = "e1";
    await asks({ action: "press", key: "Space" }, "submit", "It submits a form (POST).");
    assert.match((await browse({ action: "click", ref: "e1" })).result.error, /^The user already declined clicking 'Place order' on shop\.spark-test\.example in this run/);
    await asks({ action: "click", ref: "e4" }, "submit", "It submits a form (POST).");
    await asks({ action: "click", ref: "e3" }, "submit", "'Buy now' suggests a purchase, message, deletion or another lasting effect.");
    // A login is refused without asking.
    assert.equal((await browse({ action: "click", ref: "e2" })).result.error, "Refused clicking 'Log in': login and payment on external sites are out of scope; this browser has no accounts (it submits a form with a password field (a login or sign-up)). Nothing was clicked.");
    // Clicking into the editor and typing there are input: they run without asking, in Ask mode too.
    assert.match((await browse({ action: "click", ref: "e5" })).result.summary, /^Clicked e5 \(textbox: Message\)/);
    assert.match((await browse({ action: "type", ref: "e5", text: "Hello" })).result.summary, /^Typed 5 characters into e5/);
    await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
    assert.deepEqual(clicks(), ["e5"], "only the editor was clicked");
    assert.equal(browser.sessions.get(entry.run.id).page.text, "Editable shop\nNothing happened");
    // The user's own page whose editable button posts to an external service asks too.
    await browse({ action: "open", url: "editable.html" });
    await asks({ action: "click", ref: "e1" }, "submit", "It submits a form (POST) from your own page to forms.spark-test.example, an external site.");
    assert.deepEqual(clicks(), ["e5"]);
  });
}

for (const mode of ["auto", "ask"]) {
  test(`${mode === "auto" ? "Auto" : "Ask"} mode: a carriage return or line feed is Enter, so it asks before posting an order; a line break typed into the field is refused`, async () => {
    const { entry, conv, browse, browser } = setup(mode), run = entry.run.id;
    await browse({ action: "open", url: ORDER });
    browser.sessions.get(run).page.focused = "e1";
    const keys = () => browser.actions().filter(call => call.action === "press" || (call.action === "type" && call.key));
    // Measured before this fix: "\r", "Shift+\r" and "3" with key "\r" posted the order in both modes without asking.
    const asks = async (args, decision, label = "Enter") => {
      const action = browse(args), approval = await pending(conv.id);
      assert.equal(approval.browser.kind, "submit", JSON.stringify(args)); assert.equal(approval.browser.perOrigin, false);
      assert.equal(approval.browser.reason, "Enter submits a form (POST)."); assert.equal(approval.browser.key, label, "the card names the key as it is pressed");
      assert.deepEqual(approval.browser.form, { method: "post", target: "http://shop.spark-test.example/order" });
      const before = keys().length;
      decideApproval(approval.id, run, decision);
      const result = (await action).result;
      assert.equal(keys().length, before + (decision ? 1 : 0), "acted only once approved");
      return result;
    };
    const pressed = await asks({ action: "press", key: "\r" }, true);
    assert.equal(pressed.changed, "Order placed with CR"); assert.match(pressed.summary, /^Pressed Enter on e1 \(textbox: Quantity\)/);
    assert.equal((await asks({ action: "press", key: "Shift+\r" }, true, "Shift+Enter")).changed, "Order placed with Shift+CR");
    const typed = await asks({ action: "type", ref: "e1", text: "3", key: "\r" }, true);
    assert.equal(typed.changed, "Order placed after typing"); assert.match(typed.summary, /^Typed 1 character into e1 \(textbox: Quantity\) and pressed Enter/);
    const declined = await asks({ action: "press", key: "\n" }, false);
    assert.equal(declined.error, "The user declined pressing Enter on 'Quantity' on shop.spark-test.example. Do not retry it; continue without it or ask the user.");
    assert.ok(keys().every(call => /^[0-9a-f]{32}$/.test(call.expect)), "each carries the fingerprint the user approved");
    // Inserting a line feed into the field would post the form as Enter does: main refuses it when inspecting, so nobody is asked.
    for (const text of ["\n", "2\n", "\r"]) {
      assert.equal((await browse({ action: "type", ref: "e1", text })).result.error, "e1 (textbox: Quantity) is a single-line field and takes no line breaks; type the text without them, and add key Enter to press Enter", JSON.stringify(text));
    }
    await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
    assert.equal(browser.actions().filter(call => call.action === "type" && !call.key).length, 0, "nothing was typed");
  });

  test(`${mode === "auto" ? "Auto" : "Ask"} mode: Enter on a checkbox or after typing a date posts the order and asks every time; a click on the checkbox is a control`, async () => {
    const { entry, conv, browse, browser } = setup(mode), run = entry.run.id;
    await browse({ action: "open", url: ORDER });
    // In Ask mode a control asks once per site; allowed for the run, the site's controls run from then on.
    if (mode === "ask") {
      const action = browse({ action: "click", ref: "e4" }), approval = await pending(conv.id);
      assert.equal(approval.browser.kind, "interact"); decideApproval(approval.id, run, true);
      assert.equal((await action).result.changed, "Step 2");
    } else assert.equal((await browse({ action: "click", ref: "e4" })).result.changed, "Step 2");
    assert.match((await browse({ action: "click", ref: "e2" })).result.summary, /^Clicked e2 \(checkbox: Gift wrap\)/, "a click toggles it and sends nothing");
    await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
    // Measured before this fix: main said the checkbox, radio, date and range sent nothing on Enter, and they posted the order.
    browser.sessions.get(run).page.focused = "e2";
    let action = browse({ action: "press", key: "Enter" }), approval = await pending(conv.id);
    assert.deepEqual({ kind: approval.browser.kind, perOrigin: approval.browser.perOrigin, element: approval.browser.element, form: approval.browser.form },
      { kind: "submit", perOrigin: false, element: { role: "checkbox", name: "Gift wrap" }, form: { method: "post", target: "http://shop.spark-test.example/order" } });
    decideApproval(approval.id, run, false);
    assert.equal((await action).result.declined, true);
    action = browse({ action: "type", ref: "e3", text: "2026-10-03", key: "Enter" }); approval = await pending(conv.id);
    assert.equal(approval.browser.kind, "submit"); assert.equal(approval.browser.text, "2026-10-03");
    decideApproval(approval.id, run, true);
    assert.equal((await action).result.changed, "Order placed for a day");
    assert.deepEqual(browser.actions().filter(call => call.action === "press"), [], "Enter on the checkbox was not pressed");
    assert.equal(browser.actions().filter(call => call.action === "type").length, 1);
  });
}

test("the user's own page sending its form to an external site with a carriage return, or with Enter on a checkbox, asks as on that site", async () => {
  const { entry, conv, browse, browser } = setup("auto"), run = entry.run.id;
  await browse({ action: "open", url: "order.html" });
  for (const [focused, key, role, name] of [["e1", "\r", "textbox", "Quantity"], ["e2", "Enter", "checkbox", "Gift wrap"]]) {
    browser.sessions.get(run).page.focused = focused;
    const action = browse({ action: "press", key }), approval = await pending(conv.id);
    assert.deepEqual({ ...approval.browser, bot: undefined }, { site: "https://forms.spark-test.example", page: "order.html", action: "press", kind: "submit", perOrigin: false,
      reason: "Enter submits a form (POST) from your own page to forms.spark-test.example, an external site.", element: { role, name }, key: "Enter",
      form: { method: "post", target: "https://forms.spark-test.example/collect" }, mode: "auto", bot: undefined });
    decideApproval(approval.id, run, false);
    assert.equal((await action).result.error, `The user declined pressing Enter on '${name}' on forms.spark-test.example. Do not retry it; continue without it or ask the user.`);
  }
  // A click on the checkbox sends nothing: on the user's own page it runs.
  assert.equal((await browse({ action: "click", ref: "e2" })).result.error, undefined);
  await settle(); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.deepEqual(browser.actions().filter(call => call.action === "press"), []);
});

test("Enter in a field is decided by what the form's default button sends: an external search that posts an order, the user's draft that sends elsewhere", async () => {
  const { entry, conv, browse, browser } = setup("auto"), run = entry.run.id;
  // Measured before this fix: main reported the forms' own GET search and local save, and Enter posted elsewhere without asking.
  await browse({ action: "open", url: SEARCH });
  let action = browse({ action: "type", ref: "e1", text: "desk", key: "Enter" }), approval = await pending(conv.id);
  assert.equal(approval.browser.kind, "submit"); assert.deepEqual(approval.browser.form, { method: "post", target: "http://shop.spark-test.example/order" });
  decideApproval(approval.id, run, false);
  assert.equal((await action).result.declined, true);
  await browse({ action: "open", url: "draft.html" });
  action = browse({ action: "type", ref: "e1", text: "desk", key: "Enter" }); approval = await pending(conv.id);
  assert.equal(approval.browser.site, "https://forms.spark-test.example");
  assert.equal(approval.browser.reason, "Enter submits a form (POST) from your own page to forms.spark-test.example, an external site.");
  decideApproval(approval.id, run, true);
  assert.equal((await action).result.changed, "Sent");
  const typed = browser.actions().filter(call => call.action === "type");
  assert.equal(typed.length, 1); assert.match(typed[0].expect, /^[0-9a-f]{32}$/, "held to the fingerprint the user approved");
});

test("the page waits for the user's decision past main's idle close, which applies again once the user has answered", async () => {
  const { entry, conv, browse, browser, clicks } = setup("auto"), run = entry.run.id;
  await browse({ action: "open", url: SHOP });
  let action = browse({ action: "click", ref: "e1" }), approval = await pending(conv.id);
  // The user takes longer than main's 10 idle minutes to answer: the session is held, so it stays.
  assert.equal(browser.held(run), 1, "held while the user decides");
  assert.equal(browser.expireIdle(run), false, "the idle close passes it by");
  decideApproval(approval.id, run, true);
  assert.equal((await action).result.changed, "Order placed", "the approved click finds the page the user saw");
  assert.deepEqual(clicks(), ["e1"]);
  assert.equal(browser.held(run), 0, "let go once the user answered");
  assert.equal(browser.expireIdle(run), true, "after the decision the idle close applies again");
  assert.equal((await browse({ action: "snapshot" })).result.error, "The browser session was closed (idle for 10 minutes); open the page again.");
  // A decline lets go too, and so does a stopped run.
  await browse({ action: "open", url: SHOP });
  action = browse({ action: "click", ref: "e1" }); approval = await pending(conv.id);
  decideApproval(approval.id, run, false);
  assert.equal((await action).result.declined, true); assert.equal(browser.held(run), 0);
  browser.sessions.get(run).page.facts.e2 = { submits: true, form: { method: "post", action: "http://shop.spark-test.example/next", hasPassword: false } };
  action = browse({ action: "click", ref: "e2" }); approval = await pending(conv.id);
  assert.equal(browser.held(run), 1);
  stopRun(run);
  await assert.rejects(action, { name: "AbortError" });
  assert.equal(browser.held(run), 0, "a stopped run lets go");
  assert.deepEqual(clicks(), ["e1"]);
});

test("without a run nobody can be asked, so an external submit is refused; a run is needed for any approval", async () => {
  const { root, browser } = setup("auto");
  const conv = createConversation("No run"), context = { conversationId: conv.id, workspace: root };
  await executeTool("browser", { action: "open", url: SHOP }, context);
  const refused = (await executeTool("browser", { action: "click", ref: "e1" }, context)).result;
  assert.equal(refused.error, "Refused clicking 'Place order': it needs the user's approval, which is only possible during an agent run (it submits a form (POST)). Nothing was clicked.");
  assert.equal(browser.acted.length, 0);
  assert.equal(browser.calls[0].session, `conv:${conv.id}`);
});
