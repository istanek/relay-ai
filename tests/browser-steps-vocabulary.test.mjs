import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { el, installFakeBrowser } from "./fakeBrowser.mjs";
import { BROWSER_STEP_ACTIONS, FILL_INPUT_TYPES, PRESS_KEYS, MAX_STEP_WAIT_MS, normalizeBrowserSteps } from "../electron/browser-acceptance-contract.js";
import { actionRefusal, pageScript } from "../electron/browser-page.js";
import { browserProbeSource } from "../electron/html-verifier-probe.js";
import { BROWSER_ACTIONS, BROWSER_TOOL_ACTIONS } from "../lib/integrations/browserTypes.ts";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";

/**
 * One vocabulary for a browser check's steps and the browser tool (owner decision 2026-11-12). In the live run of that
 * day a coordinator wrote its checks with `fill` and `reload`, used the same steps in the tool, and was refused twice:
 * the tool called them `type` and had no reload. A step that a check accepts is an action of the tool now, under the
 * same name and with the same fields.
 */

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns; delete globalThis.__sparkChatHttpSession;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

// A page with a field, a list, a button that saves and something that is not there yet.
const pages = () => ({ "form.html": { title: "Form", text: "Form\nNothing saved",
  elements: [el("e1", "textbox", "Name", { tag: "input", type: "text", value: "", editable: true, css: "#name" }),
    el("e2", "combobox", "Size", { tag: "select", css: "#size", options: ["small", "large"] }), el("e3", "button", "Save", { css: "#save" })],
  effects: { e3: session => { session.page.text = "Form\nSaved"; } } },
// Fields whose value fill sets at once, beside one that takes typing.
"planner.html": { title: "Planner", text: "Planner",
  elements: [el("e1", "slider", "Design", { tag: "input", type: "range", value: "50", css: "#design" }),
    el("e2", "date input", "Due", { tag: "input", type: "date", value: "", css: "#due" }),
    el("e3", "textbox", "Owner", { tag: "input", type: "text", value: "", editable: true, css: "#owner" })] } });

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const narrow = { viewport: { width: 390, height: 844 }, scroll: { x: 0, y: 0, width: 390, height: 1400 }, elements: [], total: 0, text: "Form", textTruncated: false, moduleScripts: 0 };
  const browser = installFakeBrowser({ pages: pages(), intercept: (request, _session, answer) => request.action === "viewport" ? answer({ page: narrow }) : undefined });
  cleanups.push(() => browser.uninstall());
  for (const name of Object.keys(pages())) writeFileSync(join(temp.path, name), "<p>page</p>");
  const conversation = createConversation("Steps"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conversation.id, workspace: temp.path, emit: () => {}, endpoint: "test", model: "test-model", runId: entry.run.id, signal: entry.controller.signal };
  return { browser, browse: args => executeTool("browser", args, context) };
}

/** One step of every kind a browser check takes, written the way a check takes it. */
const CHECK_STEPS = {
  click: { action: "click", selector: "#save" },
  fill: { action: "fill", selector: "#name", value: "Ada" },
  select: { action: "select", selector: "#size", value: "large" },
  focus: { action: "focus", selector: "#name" },
  press: { action: "press", key: "Tab" },
  reload: { action: "reload" },
  viewport: { action: "viewport", width: 390, height: 844 },
  wait: { action: "wait", ms: 1 },
  wait_for: { action: "wait_for", selector: "#save", ms: 200 },
};

test("every step of a browser check is an action of the browser tool, under the same name", () => {
  assert.deepEqual(Object.keys(CHECK_STEPS).sort(), [...BROWSER_STEP_ACTIONS].sort(), "this file has a step of every kind a check takes");
  for (const action of BROWSER_STEP_ACTIONS) assert.ok(BROWSER_TOOL_ACTIONS.includes(action), `${action} is an action of the tool`);
  // The tool adds what a check has no use for, and nothing that renames a step.
  assert.deepEqual(BROWSER_TOOL_ACTIONS.filter(action => !BROWSER_STEP_ACTIONS.includes(action)), ["open", "snapshot", "scroll", "screenshot", "back", "close"]);
  assert.ok(!BROWSER_TOOL_ACTIONS.includes("type"), "one word for replacing a field's value");
});

test("a check's step runs in the tool as it is written in the check", async () => {
  for (const [action, step] of Object.entries(CHECK_STEPS)) {
    assert.deepEqual(normalizeBrowserSteps([step]), [step], `${action} is a valid step of a check as written`);
    const { browse } = setup();
    await browse({ action: "open", url: "form.html" });
    const { result } = await browse(step);
    assert.equal(result.error, undefined, `${action}: ${result.error}`);
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    closeDb();
  }
});

test("the steps of a check run as one sequence of the tool, in the order of the check", async () => {
  const { browser, browse } = setup();
  const steps = [CHECK_STEPS.fill, CHECK_STEPS.select, CHECK_STEPS.focus, CHECK_STEPS.press, CHECK_STEPS.click, CHECK_STEPS.wait_for, CHECK_STEPS.wait, CHECK_STEPS.reload, CHECK_STEPS.viewport];
  assert.deepEqual(normalizeBrowserSteps(steps), steps, "these are the steps of a browser check");
  const { result } = await browse({ steps: [{ action: "open", url: "form.html" }, ...steps] });
  assert.equal(result.error, undefined, result.error);
  assert.match(result.summary, /^10 steps, last: Viewport 390 × 844 CSS pixels/);
  assert.deepEqual(result.steps.map(line => line.replace(/ in [\d.]+ s.*$| · .*$/, "")), ["1. Loaded form.html", "2. Typed 3 characters into e1 (textbox: Name)", "3. Chose 'large' in e2 (combobox: Size)",
    "4. Focused e1 (textbox: Name)", "5. Pressed Tab on e1 (textbox: Name)", "6. Clicked e3 (button: Save)", "7. '#save' is visible", "8. Waited 0.0 s", "9. Reloaded form.html", "10. Viewport 390 × 844 CSS pixels"]);
  // What main carried out: the same words, with reload as the page's own address opened again and wait_for as a wait.
  const done = browser.actions().map(call => call.action);
  assert.deepEqual(done, ["open", "fill", "select", "focus", "press", "click", "wait", "wait", "open", "viewport"]);
  assert.ok(done.every(action => BROWSER_ACTIONS.includes(action)), "the bridge has no reload and no wait_for of its own");
  const opened = browser.actions().filter(call => call.action === "open");
  assert.equal(opened[1].url, opened[0].url, "reload opens the address the page has");
  assert.deepEqual(browser.actions().filter(call => call.action === "wait").map(call => [call.selector, call.ms]), [["#save", 200], [undefined, 1]]);
});

test("each word has one meaning in the tool, as in a check: a list is chosen from with select and a field is filled", async () => {
  const { browser, browse } = setup();
  await browse({ action: "open", url: "form.html" });
  assert.match((await browse({ action: "fill", ref: "e2", value: "large" })).result.error, /e2 \(combobox: Size\) is a select; use select with the option's label or value/);
  assert.match((await browse({ action: "select", ref: "e1", value: "Ada" })).result.error, /e1 \(textbox: Name\) is not a list of options \(a select element\); use fill for a field or click for another control/);
  assert.match((await browse({ action: "select", ref: "e2", value: "huge" })).result.error, /no option 'huge' in e2; options: small, large/);
  assert.match((await browse({ action: "click", ref: "e2" })).result.error, /is a select; use select with the option's label or value/);
  assert.equal(browser.acted.length, 0, "nothing was typed, chosen or clicked");
  const chosen = (await browse({ action: "select", ref: "e2", value: "large" })).result;
  assert.match(chosen.summary, /^Chose 'large' in e2 \(combobox: Size\)/);
  assert.deepEqual(browser.acted.map(call => [call.action, call.ref, call.value]), [["select", "e2", "large"]]);
});

test("focus and wait_for do in the tool what the steps of a check do", async () => {
  const { browser, browse } = setup();
  await browse({ action: "open", url: "form.html" });
  const focused = (await browse({ action: "focus", ref: "e1" })).result;
  assert.match(focused.summary, /^Focused e1 \(textbox: Name\)/);
  // The key that follows goes to the focused element, as a check's focus and press steps go together.
  assert.match((await browse({ action: "press", key: "Enter" })).result.summary, /^Pressed Enter on e1 \(textbox: Name\)/);
  const seen = (await browse({ action: "wait_for", selector: "#save" })).result;
  assert.equal(seen.found, true); assert.match(seen.summary, /^'#save' is visible/);
  const missing = await browse({ action: "wait_for", selector: "#later", ms: 100 });
  assert.equal(missing.result.found, false);
  assert.match(missing.result.error, /^no element matching '#later' became visible within 0\.1 s/);
  // A selector that names several elements is fine to wait for: any of them counts, where an action needs exactly one.
  assert.equal(browser.actions().at(-1).action, "wait");
});

test("what a check accepts is inside the tool's bounds", async () => {
  const { browse } = setup();
  await browse({ action: "open", url: "form.html" });
  for (const key of PRESS_KEYS) assert.equal((await browse({ action: "press", key })).result.error, undefined, key);
  assert.equal((await browse({ action: "wait", ms: 1 })).result.error, undefined, "the shortest wait of a check");
  assert.deepEqual(normalizeBrowserSteps([{ action: "wait", ms: MAX_STEP_WAIT_MS }]), [{ action: "wait", ms: MAX_STEP_WAIT_MS }]);
  await assert.rejects(browse({ action: "wait", ms: MAX_STEP_WAIT_MS + 1 }), /browser\.ms must be an integer from 1 to 10000/);
  const long = "x".repeat(2000);
  assert.deepEqual(normalizeBrowserSteps([{ action: "fill", selector: "#name", value: long }]), [{ action: "fill", selector: "#name", value: long }]);
  assert.equal((await browse({ action: "fill", selector: "#name", value: long })).result.error, undefined, "the longest value of a check");
});

// The same word means the same thing on the same element. A check's fill refused a slider that the tool's fill set;
// the check was rewritten into three presses of an arrow with the values of one move of 3, and a worker changed a
// correct page to pass it (live run of 2026-11-24). Both run in the page as source text and are handed one list.
test("fill takes the same fields in a check and in the browser tool", () => {
  const lists = JSON.stringify(FILL_INPUT_TYPES);
  assert.ok(pageScript("snapshot").includes(lists), "The tool's page agent is handed the lists");
  assert.ok(browserProbeSource("probe").includes(lists), "The verifier's probe is handed the lists");
  for (const type of FILL_INPUT_TYPES.set) {
    assert.equal(actionRefusal("fill", { ref: "e1", role: "slider", tag: "input", type, editable: false }, { value: "5" }), undefined, type);
  }
  assert.match(actionRefusal("fill", { ref: "e1", role: "checkbox", tag: "input", type: "checkbox", editable: false }, { value: "5" }), /use click/);
  for (const source of ["electron/browser-page.js", "electron/html-verifier-probe.js"]) {
    assert.doesNotMatch(readFileSync(source, "utf8"), /"search", "email"|"datetime-local", "month"/, `${source} keeps no copy of the lists`);
  }
});

// A slider, a date or a colour is set at once, and the reply says so. "Typed 2 characters into e1 (slider: Design 50)"
// read as a tool that had typed and not moved the slider: a worker took the page's own defect (its handler ignored
// the move) for a test artifact and went on with the keyboard (live run of 2026-11-25).
test("the reply to fill says what was done: typed where the field takes typing, set where the value is set at once", async () => {
  const { browser, browse } = setup();
  await browse({ action: "open", url: "planner.html" });
  assert.match((await browse({ action: "fill", ref: "e1", value: "60" })).result.summary, /^Set e1 \(slider: Design\) to '60'/);
  assert.match((await browse({ action: "fill", ref: "e2", value: "2026-09-30", key: "Tab" })).result.summary, /^Set e2 \(date input: Due\) to '2026-09-30' and pressed Tab/);
  assert.match((await browse({ action: "fill", ref: "e3", value: "Ada" })).result.summary, /^Typed 3 characters into e3 \(textbox: Owner\)/);
  assert.deepEqual(browser.acted.map(call => [call.action, call.ref, call.value]), [["fill", "e1", "60"], ["fill", "e2", "2026-09-30"], ["fill", "e3", "Ada"]]);
  const { result } = await browse({ steps: [{ action: "fill", selector: "#design", value: "70" }, { action: "fill", selector: "#owner", value: "Bo" }] });
  assert.deepEqual(result.steps.map(line => line.replace(/ in [\d.]+ s.*$| · .*$/, "")), ["1. Set e1 (slider: Design) to '70'", "2. Typed 2 characters into e3 (textbox: Owner)"]);
});
