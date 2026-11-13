import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { el, installFakeBrowser } from "./fakeBrowser.mjs";
import { canvasStats } from "../electron/browser-page.js";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, setSetting } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { availableTools, executeTool, tools } from "../lib/tools/tools.ts";
import { DESKTOP_ONLY, browserTimings, closeBrowserSession } from "../lib/integrations/browserTool.ts";
import { asCodingWorker, asWorker } from "../lib/team/workerPolicy.ts";
import { PACK_THRESHOLD_BYTES } from "../lib/prompt/observations.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { dispatchToolCall } from "../lib/agent/runLoopDispatch.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { INTERRUPTED_BY_USER, beginStep, endStep, interruptStep, queueMessage, takeQueuedMessages } from "../lib/agent/steering.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns; delete globalThis.__sparkChatHttpSession;
  browserTimings.graceMs = 15_000;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const names = list => list.map(tool => tool.function.name);
const json = value => JSON.stringify(value);
const until = async (condition, label) => { for (let tries = 0; tries < 400; tries++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error(`waited for ${label}`); };

/** The run loop's dispatcher for one run, as lib/agent/llm.ts calls it: tool rows are stored, so receipts and logs see them. */
function runLoop({ conversation, entry, root }, events = []) {
  const ctx = { conversationId: conversation.id, runId: entry.run.id, root, emit: event => events.push(event), settings: readConfig(), roster: bots(), maxRounds: 30, summaryReserveMs: 1000,
    summaryTimeReached: () => false, progress: new RunProgress() };
  const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() };
  const deps = { ctx, speaker, verdict, ledger, requestIndex: 1, looping: false, handoff: async () => { throw new Error("No handoff."); } };
  let id = 0;
  return { ctx, verdict, deps, dispatch: args => dispatchToolCall({ id: `call_${++id}`, type: "function", function: { name: "browser", arguments: json(args) } }, deps) };
}

function setup({ providerUrl = "http://127.0.0.1:1/v1", run = true, ...fake } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider(providerUrl, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const browser = installFakeBrowser(fake); cleanups.push(() => browser.uninstall());
  const conversation = createConversation("Browser");
  const events = [];
  let entry;
  if (run) { entry = beginRun(conversation.id, temp.path, "test", "test-model"); cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); }); }
  const context = { conversationId: conversation.id, workspace: temp.path, emit: event => events.push(event), endpoint: "test", model: "test-model", ...(entry ? { runId: entry.run.id, signal: entry.controller.signal } : {}) };
  const browse = (args, extra = {}) => executeTool("browser", args, { ...context, ...extra });
  return { root: temp.path, browser, conversation, entry, context, events, browse };
}

// A form page: an error on load, a save button that changes the page, a link to a second page.
const formPages = () => ({
  "form.html": { title: "Form fixture", text: "Spark form\nName\nNothing saved\nSecond page",
    elements: [el("e1", "textbox", "Name", { tag: "input", type: "text", value: "" }), el("e2", "button", "Save", { type: "submit" }), el("e3", "link", "Second page", { href: "file:///second.html" })],
    console: [{ level: "error", text: "Uncaught ReferenceError: missing is not defined", source: "form.html", line: 5 }, { level: "warning", text: "A warning" }],
    effects: {
      e2: session => { session.page.text = session.page.text.replace("Nothing saved", "Saved: Ada"); session.page.elements.push(el("e9", "button", "Undo")); },
      e3: () => ({ navigate: "second.html" }),
    } },
  "second.html": { title: "Second", text: "Second page\nBack to form", elements: [el("e4", "link", "Back to form", { href: "file:///form.html" })] },
});

test("without the desktop bridge the tool is not offered, and a direct call fails before it reaches anything", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("No bridge"), context = { conversationId: conversation.id, workspace: temp.path };
  assert.ok(names(tools).includes("browser"), "the catalog defines the tool");
  assert.ok(!names(availableTools()).includes("browser"), "node tests, npm run dev and app:dev never offer it");
  await assert.rejects(executeTool("browser", { action: "open", url: "index.html" }, context), { message: DESKTOP_ONLY });
  assert.ok(!asCodingWorker(() => names(availableTools())).includes("browser"), "coding workers also require the desktop bridge");
  await assert.rejects(asCodingWorker(() => executeTool("browser", { action: "open", url: "index.html" }, context)), { message: DESKTOP_ONLY });
  let called = 0;
  globalThis.__sparkChatBrowser = { version: 2, act: async () => { called++; return {}; } };
  assert.ok(!names(availableTools()).includes("browser"), "an unknown bridge version counts as none");
  await assert.rejects(executeTool("browser", { action: "open", url: "index.html" }, context), { message: DESKTOP_ONLY });
  assert.equal(called, 0);
  const browser = installFakeBrowser(); cleanups.push(() => browser.uninstall());
  assert.ok(names(availableTools()).includes("browser"), "the desktop app offers it");
  assert.ok(!names(availableTools({ tools: ["read_file"], handoffs: false, teammates: [] })).includes("browser"), "a bot's allow-list still applies");
  // Owner decision 2026-11-10: a consultant (Einstein reviewing a page) tries the page itself instead of guessing from source.
  assert.ok(asWorker(() => names(availableTools())).includes("browser"), "a delegated consultant may use it");
  await assert.rejects(asWorker(() => executeTool("write_file", { path: "index.html", content: "x" }, context)), /Delegated workers may only read and search, pages in the browser included/);
  assert.equal(browser.calls.length, 0);
});

test("coding workers can open and interact through the browser bridge, while bot permissions still apply", async () => {
  const { root, browser, browse, entry } = setup({ pages: formPages() });
  writeFileSync(join(root, "form.html"), "<p>form</p>");
  const permitted = { ...getBot(), tools: ["read_file", "run_command", "browser"] };
  const denied = { ...permitted, tools: ["read_file", "run_command"] };
  await asCodingWorker(async () => {
    assert.ok(names(availableTools(permitted)).includes("browser"));
    assert.ok(names(availableTools(getBot())).includes("browser"), "unrestricted Mia-style profiles retain browser access");
    assert.ok(!names(availableTools(denied)).includes("browser"));
    await assert.rejects(browse({ action: "open", url: "form.html" }, { bot: denied }), /toolset does not include browser/);
    assert.equal(browser.calls.length, 0, "a direct call cannot bypass the bot's permissions");
    const opened = await browse({ action: "open", url: "form.html" }, { bot: permitted });
    assert.match(opened.result.page, /Nothing saved/);
    await browse({ action: "fill", ref: "e1", value: "Ada" }, { bot: permitted });
    const saved = await browse({ action: "click", ref: "e2" }, { bot: permitted });
    assert.equal(saved.result.changed, "Saved: Ada");
    assert.ok(browser.acted.some(call => call.action === "fill"));
    assert.ok(browser.acted.some(call => call.action === "click"));
    assert.ok(browser.calls.every(call => call.session === entry.run.id), "actions stay in the child's own run session");
  });
  assert.ok(asWorker(() => names(availableTools(permitted))).includes("browser"), "a delegated consultant with the same bot profile tries pages too (owner decision 2026-11-10)");
  const before = browser.calls.length;
  await asWorker(() => browse({ action: "snapshot" }, { bot: permitted }));
  assert.equal(browser.calls.length, before + 1, "the consultant's action reaches the browser");
});

test("viewport requires bounded dimensions and forwards a same-session resize with a full fresh snapshot", async () => {
  const page = { viewport: { width: 360, height: 800 }, scroll: { x: 0, y: 0, width: 360, height: 1400 },
    elements: [el("e91", "button", "Add")], total: 1, text: "Mobile layout", textTruncated: false, moduleScripts: 0 };
  const { root, browser, browse } = setup({ pages: formPages(), intercept: (request, _session, answer) =>
    request.action === "viewport" ? answer({ page }) : undefined });
  writeFileSync(join(root, "form.html"), "<p>form</p>");
  for (const args of [{}, { width: 360 }, { width: 239, height: 800 }, { width: 2561, height: 800 },
    { width: 360, height: 1601 }, { width: 360, height: 239 }, { width: 360.5, height: 800 }]) {
    await assert.rejects(browse({ action: "viewport", ...args }), /width|height|integer/);
  }
  assert.equal(browser.calls.length, 0, "invalid dimensions never reach the bridge");
  await browse({ action: "open", url: "form.html" });
  const resized = (await browse({ action: "viewport", width: 360, height: 800 })).result;
  assert.deepEqual(resized.viewport, { width: 360, height: 800 });
  assert.match(resized.page, /^viewport 360x800/);
  assert.match(resized.page, /\[e91\] button: Add/);
  assert.match(resized.responsiveCheck, /does not emulate a mobile device/);
  assert.equal(resized.errorCount, 1, "same-page resize keeps earlier runtime errors visible");
  assert.equal(browser.calls.at(-1).session, browser.calls[0].session);
  assert.equal(browser.calls.at(-1).allowRequests, undefined, "resize never grants permission to page-initiated writes");
});

test("targets outside the workspace, other schemes, credentials, the app and model servers never reach the bridge", async () => {
  const { root, browser, browse } = setup();
  const outside = tempWorkspace(); cleanups.push(() => outside.cleanup());
  writeFileSync(join(outside.path, "secret.html"), "<p>outside</p>");
  symlinkSync(outside.path, join(root, "link"), "junction");
  writeFileSync(join(root, "a.html"), "<p>inside</p>");
  globalThis.__sparkChatHttpSession = { origin: "http://127.0.0.1:3210", token: "a".repeat(64) };
  const refused = {
    "../secret.html": /outside the workspace/, "link/secret.html": /outside the workspace/, [pathToFileURL(join(outside.path, "secret.html")).href]: /outside the workspace/,
    "file://server/share/a.html": /UNC/, "a.html:stream": /Only workspace files|Alternate data streams/, "javascript:alert(1)": /Only workspace files/, "data:text/html,hi": /Only workspace files/,
    "about:blank": /Only workspace files/, "chrome://settings": /Only workspace files/, "view-source:http://example.com/": /Only workspace files/,
    "http://user:pass@example.com/": /user name or password/, "http://127.0.0.1:3210/api/conversations?token=never-shown": /app's own server or a model server/,
    "http://localhost:1/v1/models": /app's own server or a model server/, "missing.html": /does not exist in the workspace/,
  };
  for (const [url, message] of Object.entries(refused)) {
    const error = await browse({ action: "open", url }).then(() => null, caught => caught);
    assert.ok(error, `${url} was refused`); assert.match(error.message, message, url);
    assert.ok(!error.message.includes("never-shown"), "no query string in a thrown message");
  }
  assert.equal(browser.calls.length, 0, "nothing reached the bridge");
});

test("every model server the app knows is refused before the bridge and blocked in the session: the local llama-server while it runs, Ollama here and on the LAN", async () => {
  const { root, browser, browse } = setup({ pages: { "page.html": { title: "Page", text: "Hi", elements: [] } } });
  // No connection names them: the app runs its llama-server on LLAMA_PORT, and discovery found Ollama servers.
  process.env.LLAMA_PORT = "18123";
  runningLlama(1);
  setSetting("ollama.discovered", JSON.stringify(["192.168.7.20", "not-an-ip"]));
  globalThis.sparkOllamaDiscovery = { time: Date.now(), results: [{ baseUrl: "http://10.0.0.9:11434/v1" }] };
  cleanups.push(() => { delete globalThis.sparkOllamaDiscovery; });
  for (const url of ["http://127.0.0.1:18123/props", "http://localhost:18123/v1/models", "http://127.0.0.1:11434/api/tags", "http://localhost:11434/", "http://[::1]:11434/api/chat",
    "http://192.168.7.20:11434/api/generate", "http://10.0.0.9:11434/api/chat"]) {
    await assert.rejects(browse({ action: "open", url }), /this app's own server or a model server/, url);
  }
  assert.equal(browser.calls.length, 0, "nothing reached the bridge");
  writeFileSync(join(root, "page.html"), "<p>hi</p>");
  await browse({ action: "open", url: "page.html" });
  for (const origin of ["http://127.0.0.1:1", "http://127.0.0.1:18123", "http://127.0.0.1:11434", "http://192.168.7.20:11434", "http://10.0.0.9:11434"]) {
    assert.ok(browser.calls[0].blockedOrigins.includes(origin), `${origin} in ${JSON.stringify(browser.calls[0].blockedOrigins)}`);
  }
});

/** lib/models/localModels.ts keeps its llama-server's state on globalThis: a live pid is the app's own server running (this process stands in). */
function runningLlama(generation) {
  const previous = globalThis.sparkChatLlama;
  globalThis.sparkChatLlama = generation ? { pid: process.pid, file: "model.gguf", loading: null, error: null, generation } : { pid: null, file: null, loading: null, error: null };
  cleanups.push(() => { if (previous === undefined) delete globalThis.sparkChatLlama; else globalThis.sparkChatLlama = previous; });
}

test("the llama-server's port is another app's while no local model runs and no connection names it: localhost:8080 opens", async () => {
  const dev = { title: "Dev server", text: "Dev server", elements: [] };
  const { browser, browse } = setup({ pages: { "http://localhost:8080/": dev, "http://127.0.0.1:18124/": dev } });
  runningLlama(0);
  // The default port, 8080, and another LLAMA_PORT alike: a dev server there opens; Ollama's own port stays blocked.
  delete process.env.LLAMA_PORT;
  assert.match((await browse({ action: "open", url: "http://localhost:8080/" })).result.summary, /^Loaded http:\/\/localhost:8080\//);
  assert.ok(!browser.calls[0].blockedOrigins.some(origin => origin.endsWith(":8080")), JSON.stringify(browser.calls[0].blockedOrigins));
  process.env.LLAMA_PORT = "18124";
  assert.match((await browse({ action: "open", url: "http://127.0.0.1:18124/" })).result.summary, /^Loaded http:\/\/127\.0\.0\.1:18124\//);
  await assert.rejects(browse({ action: "open", url: "http://localhost:11434/" }), /this app's own server or a model server/);
  // Once the app's own server runs there, the port is a model server's again.
  globalThis.sparkChatLlama = { pid: process.pid, file: "model.gguf", loading: null, error: null, generation: 2 };
  await assert.rejects(browse({ action: "open", url: "http://127.0.0.1:18124/" }), /this app's own server or a model server/);
});

test("each action names what it is missing, and the schema's bounds use the shared validation messages", async () => {
  const { browser, browse } = setup();
  const cases = [
    [{ action: "open" }, /browser open needs url/], [{ action: "click" }, /browser click needs ref from the latest snapshot, such as e3/],
    [{ action: "click", ref: "Save" }, /browser ref must be an element ref such as e3.*received 'Save'/], [{ action: "fill", ref: "e1" }, /browser fill needs value/],
    [{ action: "select", ref: "e1" }, /browser select needs value: the option's value or its label/], [{ action: "focus" }, /browser focus needs ref from the latest snapshot/],
    [{ action: "wait_for" }, /browser wait_for needs selector/], [{ action: "wait_for", ref: "e1" }, /browser wait_for needs selector/], [{ action: "wait", selector: "#x" }, /browser wait does not take selector/],
    [{ action: "reload" }, /browser reload needs an open page; open one first/],
    [{ action: "press" }, /browser press needs key/], [{ action: "press", key: "Hyper+Q" }, /browser key: Unknown modifier Hyper/], [{ action: "fill", ref: "e1", value: "x", key: "Bogus" }, /browser key: Unknown key Bogus/],
    [{ action: "wait" }, /browser wait needs text or ms/], [{ action: "wait", text: "" }, /browser wait needs text or ms/], [{ action: "snapshot", text: "x".repeat(201) }, /at most 200 characters/],
    // A wait is as short as a check's wait step may be (1 ms) since 2026-11-12.
    [{ action: "wait", ms: 0 }, /browser\.ms must be an integer from 1 to 10000; received 0\./], [{ action: "scroll", amount: 30000 }, /browser\.amount must be an integer from -20000 to 20000; received 30000\./],
    // The call's action list ends with steps since 2026-11-12: the action that names a sequence.
    [{ action: "fly" }, /browser\.action must be one of open, snapshot, viewport, click, fill, select, focus, press, reload, scroll, wait, wait_for, screenshot, back, close, steps; received "fly"\./],
    [{ action: "open", url: "a.html", xpath: "//x" }, /browser\.xpath is unknown/],
    // A selector names the element of click, fill, select, focus and scroll, in the plain CSS a check's step takes.
    [{ action: "open", url: "a.html", selector: "#x" }, /browser open does not take selector; it names the element for click, fill, select, focus and scroll, and what wait_for waits for/],
    [{ action: "click", ref: "e1", selector: "#x" }, /browser click takes ref or selector, not both/],
    [{ action: "click", selector: "text=Save" }, /browser click selector: "text=Save" is Playwright syntax; use plain CSS/],
    // A call is one action or steps, and every step is checked before any runs.
    [{}, /browser needs action, or steps/], [{ steps: [] }, /browser steps needs at least one action/],
    [{ action: "open", url: "a.html", steps: [{ action: "snapshot" }] }, /browser takes one action or steps, not both; put action, url into a step/],
    [{ steps: [{ action: "open", url: "a.html" }, { action: "click" }] }, /Step 2: browser click needs ref from the latest snapshot/],
    [{ steps: [{ action: "screenshot" }, { action: "snapshot" }] }, /Step 1: browser screenshot ends a sequence; make it the last step/],
    [{ steps: [{ action: "wait", ms: 0 }] }, /browser\.steps\[\]\.ms must be an integer from 1 to 10000; received 0\./],
    [{ steps: [{ url: "a.html" }] }, /browser\.steps\[\]\.action is required/],
    [{ steps: new Array(13).fill({ action: "snapshot" }) }, /browser\.steps must be an array with at most 12 items; received 13 items\./],
    // The action steps names the sequence: it needs one, takes nothing else beside it, and is no step itself.
    [{ action: "steps" }, /browser action steps needs steps: the actions to run, each with its own action/],
    [{ action: "steps", url: "a.html", steps: [{ action: "snapshot" }] }, /browser takes one action or steps, not both; put url into a step/],
    [{ steps: [{ action: "steps" }] }, /browser\.steps\[\]\.action must be one of open, snapshot, viewport, click, fill, select, focus, press, reload, scroll, wait, wait_for, screenshot, back, close; received "steps"\./],
  ];
  for (const [args, message] of cases) await assert.rejects(browse(args), message, json(args));
  assert.equal(browser.calls.length, 0);
});

// A counter: Descend adds one to the depth, and from depth 2 on a Surface button exists. Two buttons share a class.
const counterPages = () => ({
  "counter.html": { title: "Counter", text: "Depth 0\nReady",
    elements: [el("e1", "button", "Descend", { css: "#descend" }), el("e2", "button", "Twin", { css: ".twin" }), el("e3", "button", "Twin", { css: ".twin" }), el("e4", "link", "About", { css: "a.about", href: "file:///about.html" })],
    effects: {
      e1: session => {
        const depth = Number(/Depth (\d+)/.exec(session.page.text)[1]) + 1;
        session.page.text = session.page.text.replace(/Depth \d+/, `Depth ${depth}`);
        if (depth === 2) session.page.elements.push(el("e7", "button", "Surface", { css: "#surface" }));
      },
      e7: session => { session.page.text = session.page.text.replace(/Depth \d+/, "Depth 0"); },
      e4: () => ({ navigate: "about.html" }),
    } },
  "about.html": { title: "About", text: "About this counter", elements: [el("e5", "link", "Back", { href: "file:///counter.html" })] },
});

test("steps run in order in one call and are reported as one: a line each, then the page against what the model saw before", async () => {
  const { root, browser, browse } = setup({ pages: counterPages() });
  writeFileSync(join(root, "counter.html"), "<p>counter</p>"); writeFileSync(join(root, "about.html"), "<p>about</p>");
  // A call that loads the page reports the whole page, as it is after the last step.
  const first = (await browse({ steps: [{ action: "open", url: "counter.html" }, { action: "click", ref: "e1" }, { action: "click", selector: "#descend" }] })).result;
  assert.equal(Object.keys(first)[0], "summary");
  assert.match(first.summary, /^3 steps, last: Clicked e1 \(button: Descend\) · 0 console errors/);
  assert.deepEqual(first.steps, ["1. Loaded counter.html", "2. Clicked e1 (button: Descend)", "3. Clicked e1 (button: Descend)"]);
  assert.match(first.page, /\[e7\] button: Surface/); assert.match(first.page, /text:\nDepth 2\nReady/);
  assert.equal(first.notRun, undefined);
  assert.deepEqual(browser.actions().map(call => [call.action, call.ref ?? call.selector ?? call.url.replace(/^.*\//, "")]), [["open", "counter.html"], ["click", "e1"], ["click", "#descend"]]);
  // On the same page: the net change of the whole call, not only of its last step. An element the page made in an
  // earlier step is named by selector, since no snapshot has given the model its ref.
  const second = (await browse({ steps: [{ action: "click", selector: "#surface" }, { action: "click", ref: "e1" }, { action: "wait", ms: 100 }] })).result;
  assert.match(second.summary, /^3 steps, last: Waited 0\.1 s · 1 new line, 1 removed/);
  assert.equal(second.navigated, false); assert.equal(second.changed, "Depth 1"); assert.equal(second.removedLines, 1);
  assert.deepEqual(second.steps, ["1. Clicked e7 (button: Surface)", "2. Clicked e1 (button: Descend)", "3. Waited 0.1 s"]);
  // The next single action starts from what that call showed.
  const third = (await browse({ action: "click", ref: "e1" })).result;
  assert.equal(third.changed, "Depth 2"); assert.equal(third.steps, undefined, "one action is reported as it always was");
  // A step that follows a link: the whole new page, and the steps before it in their lines.
  const moved = (await browse({ steps: [{ action: "click", ref: "e1" }, { action: "click", selector: "a.about" }] })).result;
  assert.match(moved.summary, /^2 steps, last: Clicked e4 \(link: About\) · opened about\.html/);
  assert.equal(moved.navigated, true); assert.match(moved.page, /About this counter/);
});

// Live run 2026-11-12: nine runs of ten wrote the sequence as action "steps", were refused by the action list, and
// went on with one action a call.
test("a sequence may be named by the action steps: the same call as steps alone", async () => {
  const steps = [{ action: "open", url: "counter.html" }, { action: "click", ref: "e1" }, { action: "click", selector: "#descend" }];
  const run = async args => {
    const { root, browser, browse } = setup({ pages: counterPages() });
    writeFileSync(join(root, "counter.html"), "<p>counter</p>");
    const { summary, steps: lines, page } = (await browse(args)).result;
    return { summary, lines, page, actions: browser.actions().map(call => call.action) };
  };
  const named = await run({ action: "steps", steps });
  assert.deepEqual(named, await run({ steps }));
  assert.deepEqual(named.actions, ["open", "click", "click"]);
  assert.match(named.summary, /^3 steps, last: Clicked e1 \(button: Descend\)/);
});

test("a step that fails ends the sequence: the result names it, what ran before it, and what did not run", async () => {
  const { root, browser, browse } = setup({ pages: counterPages() });
  writeFileSync(join(root, "counter.html"), "<p>counter</p>");
  await browse({ action: "open", url: "counter.html" });
  const before = browser.actions().length;
  const result = (await browse({ steps: [{ action: "click", ref: "e1" }, { action: "click", selector: ".twin" }, { action: "click", ref: "e1" }, { action: "snapshot" }] })).result;
  assert.equal(result.summary, "Stopped at step 2 of 4: selector .twin matches 2 elements; it must match exactly one");
  assert.equal(result.error, "Step 2 of 4 (click) failed: selector .twin matches 2 elements; it must match exactly one. The steps before it ran; the steps after it did not.");
  assert.deepEqual(result.steps, ["1. Clicked e1 (button: Descend)", "2. selector .twin matches 2 elements; it must match exactly one"]);
  assert.equal(result.notRun, "2 steps after step 2 did not run");
  assert.equal(browser.actions().length - before, 2, "nothing after the failed step reached the page");
  // What the first step changed was not shown yet: the next result reports it.
  const next = (await browse({ action: "wait", ms: 100 })).result;
  assert.equal(next.changed, "Depth 1");
  // Text that never comes ends the sequence with the page as it is.
  const waited = (await browse({ steps: [{ action: "click", ref: "e1" }, { action: "wait", text: "Depth 9", ms: 100 }, { action: "click", ref: "e1" }] })).result;
  assert.match(waited.summary, /^Stopped after step 2 of 3: 'Depth 9' did not appear within 0\.1 s/);
  assert.equal(waited.changed, "Depth 2"); assert.equal(waited.found, false); assert.equal(waited.notRun, "1 step after step 2 did not run");
  // A selector that names nothing, as the only step and as a single action: the same words.
  const none = (await browse({ action: "click", selector: "#missing" })).result;
  assert.equal(none.error, "selector #missing matches no element on the current page; take a snapshot, or wait if it appears later");
});

test("a sequence ends with a screenshot or a close: the picture's result with the steps before it", async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 80, b: 160 } } }).png().toBuffer();
  const { root, browse } = setup({ pages: counterPages(), screenshot: { png, width: 8, height: 8 } });
  writeFileSync(join(root, "counter.html"), "<p>counter</p>");
  const shot = (await browse({ steps: [{ action: "open", url: "counter.html" }, { action: "click", selector: "#descend" }, { action: "screenshot" }] })).result;
  assert.match(shot.path, /^screenshots\/browser-[0-9a-f]+\.png$/); assert.equal(shot.verified, true);
  assert.deepEqual(shot.steps.slice(0, 2), ["1. Loaded counter.html", "2. Clicked e1 (button: Descend)"]);
  assert.match(shot.steps[2], /^3\. Saved screenshots\/browser-/);
  const closed = (await browse({ steps: [{ action: "click", ref: "e1" }, { action: "close" }] })).result;
  assert.equal(closed.summary, "Closed the browser session");
  assert.deepEqual(closed.steps, ["1. Clicked e1 (button: Descend)", "2. Closed the browser session"]);
});

test("open, actions and snapshot: verdict first, deltas after actions, the whole page after a navigation, errors once and per page", async () => {
  const { root, browser, browse, entry } = setup({ pages: formPages() });
  writeFileSync(join(root, "form.html"), "<p>form</p>"); writeFileSync(join(root, "second.html"), "<p>second</p>");
  const opened = (await browse({ action: "open", url: "form.html" })).result;
  assert.equal(Object.keys(opened)[0], "summary");
  assert.match(opened.summary, /^Loaded form\.html · 1 console error · 0 failed requests$/);
  assert.equal(opened.url, "form.html"); assert.equal(opened.title, "Form fixture");
  assert.deepEqual(opened.errors, ["form.html:5 Uncaught ReferenceError: missing is not defined"]); assert.equal(opened.errorCount, 1);
  assert.match(opened.page, /^viewport 1280x800 · scroll 0\/2400\n\[e1\] textbox: Name = ''\n\[e2\] button: Save\n\[e3\] link: Second page -> /);
  assert.match(opened.page, /\ntext:\nSpark form\nName\nNothing saved\nSecond page$/);
  assert.equal(browser.calls[0].session, entry.run.id); assert.equal(browser.calls[0].root, root);
  assert.ok(browser.calls[0].url.startsWith("file:///") && browser.calls[0].url.endsWith("/form.html"));
  assert.ok(browser.calls[0].blockedOrigins.includes("http://127.0.0.1:1"), "the model connection is blocked for the session");
  const saved = await browse({ action: "click", ref: "e2" });
  assert.equal(saved.detail.startsWith("Clicked e2 (button: Save) in "), true, saved.detail);
  assert.deepEqual({ ...saved.result, ms: 0 }, { summary: "Clicked e2 (button: Save) · 1 new line, 1 removed, 1 new or changed element", navigated: false, ms: 0, changed: "Saved: Ada", removedLines: 1,
    newElements: ["[e9] button: Undo"], errors: [], errorCount: 0, failedRequests: [], blocked: [] });
  const again = (await browse({ action: "click", ref: "e9" })).result;
  assert.equal(again.summary, "Clicked e9 (button: Undo) · no text or control changes; pixels not compared");
  assert.equal(browser.calls.filter(call => call.action === "screenshot").length, 0, "text/control deltas must not silently request expensive pixel captures");
  const snapshot = (await browse({ action: "snapshot" })).result;
  assert.deepEqual(snapshot.errors, ["form.html:5 Uncaught ReferenceError: missing is not defined"], "a snapshot shows the current page's errors again");
  assert.match(snapshot.summary, /^form\.html · 1 console error/);
  const navigated = await browse({ action: "click", ref: "e3" });
  assert.equal(navigated.result.navigated, true); assert.equal(navigated.result.url, "second.html"); assert.match(navigated.result.page, /\[e4\] link: Back to form/);
  assert.match(navigated.result.summary, /^Clicked e3 \(link: Second page\) · opened second\.html · 0 console errors/);
  assert.deepEqual((await browse({ action: "snapshot" })).result.errors, [], "the first page's error is not the second page's");
  const filtered = (await browse({ action: "snapshot", text: "back" })).result;
  assert.equal(browser.calls.at(-1).filter, "back"); assert.match(filtered.summary, /1 element and 1 line match 'back'/);
  const missing = (await browse({ action: "wait", text: "Never", ms: 600 }));
  assert.equal(missing.result.found, false); assert.equal(missing.result.error, "'Never' did not appear within 0.6 s");
  assert.equal((await browse({ action: "wait", text: "second page" })).result.found, true);
  const back = (await browse({ action: "back" })).result;
  assert.equal(back.url, "form.html"); assert.match(back.summary, /^Back to form\.html/);
  const stale = (await browse({ action: "click", ref: "e4" })).result;
  assert.equal(stale.error, "ref e4 is not on the current page; take a snapshot");
  assert.equal((await browse({ action: "close" })).result.summary, "Closed the browser session");
  assert.equal((await browse({ action: "snapshot" })).result.error, "No page is open in this browser session; use open first.");
  // A new session starts its sequence numbers again: its first error is still new.
  const reopened = (await browse({ action: "open", url: "form.html" })).result;
  assert.deepEqual(reopened.errors, ["form.html:5 Uncaught ReferenceError: missing is not defined"]);
  assert.notEqual(reopened.browserSession.id, opened.browserSession.id, "closing and reopening starts a different temporary storage session");
  assert.equal(snapshot.browserSession.id, opened.browserSession.id, "snapshots identify the same session rather than implying a storage reset");
});

test("replies stay within 6 KB with the viewport first, a more-line, no double quotes and no password", async () => {
  const elements = Array.from({ length: 500 }, (_, index) => el(`e${index + 1}`, "button", `Button "${index}" ${"x".repeat(index % 7 === 0 ? 150 : 8)}`, { inViewport: index % 25 === 0 }));
  elements[4] = el("e5", "textbox", "Password", { tag: "input", type: "password", value: "hunter2", inViewport: true });
  const text = Array.from({ length: 2500 }, (_, index) => `Line ${index} with "quotes" and some words`).join("\n");
  const { root, browse } = setup({ pages: { "big.html": { title: "Big", text, elements, total: 812, textTruncated: true } } });
  writeFileSync(join(root, "big.html"), "<p>big</p>");
  for (const result of [(await browse({ action: "open", url: "big.html" })).result, (await browse({ action: "snapshot" })).result]) {
    const size = Buffer.byteLength(json(result));
    assert.ok(size <= 6 * 1024 && size < PACK_THRESHOLD_BYTES, `${size} bytes`);
    assert.ok(!result.page.includes('"'), "the page string has no double quotes");
    assert.ok(!json(result).includes("hunter2")); assert.match(result.page, /\[e5\] textbox: Password = '\(7 characters hidden\)'/);
    const lines = result.page.split("\n"), boundary = lines.indexOf("(outside the viewport:)");
    assert.ok(boundary > 1, "elements in view come first");
    const refs = lines.slice(1, boundary).map(line => Number(/^\[e(\d+)\]/.exec(line)?.[1]));
    assert.ok(refs.length === 21 && refs.every(ref => ref === 5 || (ref - 1) % 25 === 0), `viewport refs ${refs}`);
    assert.ok(lines.every(line => line.length <= 120 || line.startsWith("text:") || !line.startsWith("[")), "element lines are at most 120 characters");
    assert.match(result.page, /\n\(\+\d+ more; scroll or use text to filter\)\n/);
    assert.match(result.page, /\(more text; use text to filter\)$/);
  }
});

test("control characters and lone surrogates from the page are cleaned before the 6 KB cap", async () => {
  // As captured from real Electron: names with 80 U+0001 (Chromium keeps them in names and console text), a dozen distinct errors.
  const noise = "\u0001".repeat(80);
  const elements = Array.from({ length: 30 }, (_, index) => el(`e${index + 1}`, "button", `${noise}Button ${index}${noise}`));
  const console = Array.from({ length: 12 }, (_, index) => ({ level: "error", text: `${noise}Error number ${index}\u0002 with a lone \uD800 surrogate`, source: "noisy.html", line: index + 1 }));
  const { root, browse } = setup({ pages: { "noisy.html": { title: `${noise}Noisy\u0007 page`, text: `Visible\u0001text\n\u001bSecond \uDC00line`, elements, console } } });
  writeFileSync(join(root, "noisy.html"), "<p>noisy</p>");
  const opened = (await browse({ action: "open", url: "noisy.html" })).result, snapshot = (await browse({ action: "snapshot" })).result;
  const replacement = String.fromCharCode(0xfffd);
  for (const result of [opened, snapshot]) {
    const text = json(result);
    assert.ok(Buffer.byteLength(text) <= 6 * 1024, `${Buffer.byteLength(text)} bytes`);
    assert.ok(!/\\u00[01][0-9a-f]|\\u007f|\\ud[89a-f][0-9a-f]{2}/i.test(text), `no escaped control character or lone surrogate: ${text.slice(0, 200)}`);
    assert.match(result.page, /^viewport 1280x800 · scroll 0\/2400\n\[e1\] button: Button 0\n\[e2\] button: Button 1\n/);
    assert.equal(result.page.split("\n").filter(line => /^\[e\d+\]/.test(line)).length, 30, "every element fits once the noise is gone");
    assert.ok(result.page.endsWith(`\ntext:\nVisible text\nSecond ${replacement}line`), result.page.slice(-60));
  }
  assert.equal(opened.title, "Noisy page");
  assert.equal(opened.errors[0], `noisy.html:1 Error number 0 with a lone ${replacement} surrogate`);
  assert.equal(snapshot.errors.length, 10, "a snapshot shows the page's last 10 errors");
});

test("no reply passes 6 KB, even when the smallest caps do not fit: the summary stays, the page and lists give way", async () => {
  // Three bytes a character everywhere: a long title, names, errors and request paths, then an error main never sends this long.
  const wide = (count, seed) => Array.from({ length: count }, (_, index) => "页面内容测试"[(index + seed) % 6]).join("");
  const elements = Array.from({ length: 60 }, (_, index) => el(`e${index + 1}`, "button", wide(80, index)));
  const console = Array.from({ length: 12 }, (_, index) => ({ level: "error", text: wide(400, index), source: `${wide(30, 1)}.js`, line: index + 1 }));
  const requests = Array.from({ length: 8 }, (_, index) => ({ url: `${wide(200, index)}.png`, reason: "net::ERR_FILE_NOT_FOUND" }));
  const blocked = [...requests.map(item => ({ ...item, reason: "outside workspace" })), { url: `${wide(200, 6)}.html`, reason: "popup" }];
  const name = `${wide(60, 2)}.html`;
  const { root, browse } = setup({ pages: { [name]: { title: wide(300, 3), text: wide(3000, 4), elements, console, failedRequests: requests, blockedRequests: blocked } },
    intercept: (request, _session, answer) => request.action === "open" && request.url.includes("broken") ? answer({ error: `${wide(20000, 5)} failed` }) : undefined });
  writeFileSync(join(root, name), "<p>wide</p>"); writeFileSync(join(root, "broken.html"), "<p>broken</p>");
  const opened = (await browse({ action: "open", url: name })).result;
  assert.ok(Buffer.byteLength(json(opened)) <= 6 * 1024, `${Buffer.byteLength(json(opened))} bytes`);
  assert.equal(Object.keys(opened)[0], "summary"); assert.match(opened.summary, /^Loaded /);
  assert.equal(opened.errorCount, 12, "the counts stay");
  assert.match(opened.page, /^viewport 1280x800 · scroll 0\/2400\n\(the rest of the page did not fit in this reply; use snapshot with text to filter\)$/);
  const broken = (await browse({ action: "open", url: "broken.html" })).result;
  assert.ok(Buffer.byteLength(json(broken)) <= 6 * 1024, `${Buffer.byteLength(json(broken))} bytes`);
  assert.ok(broken.error.endsWith("…") && broken.error.startsWith(wide(10, 5)), "a giant error is cut, not dropped");
});

test("a session per run, shared across a run's calls, closed when the run completes, fails or is stopped", async () => {
  const pages = { "page.html": { title: "Page", text: "Hello", elements: [] } };
  const { root, browser, browse, entry, conversation } = setup({ pages });
  writeFileSync(join(root, "page.html"), "<p>hi</p>");
  const opened = (await browse({ action: "open", url: "page.html" })).result;
  const snapshot = (await browse({ action: "snapshot" })).result;
  assert.ok(opened.browserSession.id);
  assert.deepEqual(opened.browserSession, { id: opened.browserSession.id, localStorage: "temporary; cleared when this session closes", sharedWithOtherRuns: false, sharedWithUserBrowser: false,
    persistenceCheck: "Change non-default data and reopen the same URL in this session. For preservation across an update, establish the data before editing and check it afterwards. Default samples and an unchanged storage key do not prove persistence." });
  assert.deepEqual(snapshot.browserSession, opened.browserSession);
  const other = createConversation("Other"), second = beginRun(other.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(second.run.id, "stopped"); second.dispose(); });
  const nextRun = (await executeTool("browser", { action: "open", url: "page.html" }, { conversationId: other.id, workspace: root, runId: second.run.id })).result;
  assert.notEqual(nextRun.browserSession.id, opened.browserSession.id, "the next run cannot attest to the previous run's localStorage");
  await executeTool("browser", { action: "open", url: "page.html" }, { conversationId: conversation.id, workspace: root });
  assert.deepEqual(browser.calls.map(call => call.session), [entry.run.id, entry.run.id, second.run.id, `conv:${conversation.id}`]);
  await closeBrowserSession(entry.run.id);
  assert.deepEqual(browser.closed, [entry.run.id]);
  await closeBrowserSession("never-used-run");
  assert.deepEqual(browser.closed, [entry.run.id], "a run that never opened the browser makes no bridge call");

  // executeRun closes the session however the run ends.
  const scripted = async (behaviour, hang = false) => {
    const provider = await fakeProvider((_body, response, count) => {
      if (count === 1) return reply(response, { calls: [{ name: "browser", args: { action: "open", url: "page.html" } }] });
      if (behaviour === "fail") { response.writeHead(200, { "content-type": "text/event-stream" }); return response.end('data: {"choices":[{"delta":{"reasoning_content":"cut"}}]}\n\n'); }
      reply(response, { content: "Opened it." });
    });
    cleanups.push(() => provider.close());
    process.env.LLM_TEST_URL = provider.url;
    const fake = installFakeBrowser({ pages, hang: request => hang && request.action === "open" });
    const chat = createConversation(behaviour); addMessage(chat.id, "user", "Open page.html");
    const run = beginRun(chat.id, root, "test", "test-model");
    const work = executeRun(run);
    if (hang) { for (let tries = 0; tries < 400 && !fake.calls.length; tries++) await new Promise(resolve => setTimeout(resolve, 10)); stopRun(run.run.id); }
    await work;
    return { status: getRun(run.run.id).status, closed: fake.closed.includes(run.run.id), state: globalThis.sparkBrowserRuns?.has(run.run.id) };
  };
  assert.deepEqual(await scripted("complete"), { status: "completed", closed: true, state: false });
  assert.deepEqual(await scripted("fail"), { status: "failed", closed: true, state: false });
  assert.deepEqual(await scripted("stop", true), { status: "stopped", closed: true, state: false });
});

async function pngs() {
  const width = 64, height = 40, gradient = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) gradient.set([x * 4, y * 6, 128], (y * width + x) * 3);
  const busy = await sharp(gradient, { raw: { width, height, channels: 3 } }).png().toBuffer();
  const solid = await sharp({ create: { width, height, channels: 3, background: "#203040" } }).png().toBuffer();
  // Main computes blank from the captured bitmap with canvasStats; do the same over the decoded pixels.
  const blank = async png => { const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return canvasStats(data, undefined, info, info, { x: 0, y: 0, width: info.width, height: info.height }).blank; };
  return { busy, solid, busyBlank: await blank(busy), solidBlank: await blank(solid) };
}

test("screenshots are workspace files named by content, shown in the side panel, with pixels only for models that take images", async () => {
  const { busy, solid, busyBlank, solidBlank } = await pngs();
  assert.equal(busyBlank, false); assert.equal(solidBlank, true);
  let vision = true, picture = { png: busy, width: 64, height: 40, blank: busyBlank, canvases: [{ ref: "e1", width: 64, height: 40, visible: true, stdev: 41.2, blank: false }] };
  const provider = await fakeProvider((_body, response, _count, request) => {
    if (request.url.endsWith("/props")) { if (vision === undefined) { response.writeHead(404); return response.end("no"); } return response.end(json({ modalities: { vision } })); }
    if (request.url.endsWith("/models")) return response.end(json({ data: [{ id: "test-model" }] }));
    reply(response, { content: "unused" });
  }, { metadata: true });
  cleanups.push(() => provider.close());
  const { root, events, browse, context, conversation } = setup({ providerUrl: provider.url, pages: { "page.html": { title: "Page", text: "Canvas", elements: [el("e1", "canvas", "", { canvasWidth: 64, canvasHeight: 40 })] } }, screenshot: () => picture });
  writeFileSync(join(root, "page.html"), "<canvas></canvas>");
  await browse({ action: "open", url: "page.html" });
  const shot = await browse({ action: "screenshot" });
  assert.match(shot.result.path, /^screenshots\/browser-[0-9a-f]{10}\.png$/);
  assert.ok(readFileSync(join(root, shot.result.path)).equals(busy));
  const sha256 = createHash("sha256").update(busy).digest("hex");
  assert.deepEqual({ ...shot.result, ms: 0 }, { summary: `Saved ${shot.result.path} (64x40) · canvas e1 64x40 drawn · pixels attached`, path: shot.result.path, sha256, verified: true, width: 64, height: 40, blank: false,
    canvases: ["e1 64x40 drawn (stdev 41.2)"], ms: 0, evidence: "Image pixels attached separately to this tool result.",
    artifacts: [{ runId: context.runId, path: shot.result.path, producer: "browser", sha256, bytes: busy.length }] });
  assert.ok(shot.result.path.startsWith(`screenshots/browser-${sha256.slice(0, 10)}`));
  assert.equal(shot.images.length, 1); assert.match(shot.images[0].data, /^data:image\/webp;base64,/);
  const preview = events.find(event => event.type === "code_preview")?.preview;
  assert.deepEqual({ path: preview.path, phase: preview.phase, operation: preview.operation, content: preview.content, runId: preview.runId }, { path: shot.result.path, phase: "saved", operation: "write", content: "", runId: context.runId });
  const repeat = await browse({ action: "screenshot" });
  assert.equal(repeat.result.path, shot.result.path, "the same picture is the same file");
  assert.equal(readdirSync(join(root, "screenshots")).length, 1);
  picture = { png: solid, width: 64, height: 40, blank: solidBlank, canvases: [] };
  const flat = await browse({ action: "screenshot" });
  assert.equal(flat.result.blank, true); assert.match(flat.result.summary, /the whole viewport is one flat colour/);
  assert.notEqual(flat.result.path, shot.result.path);
  // A file of the same name with other content is never overwritten.
  const hash = flat.result.path.slice("screenshots/browser-".length, -".png".length);
  writeFileSync(join(root, flat.result.path), "edited by hand");
  const renamed = await browse({ action: "screenshot" });
  assert.notEqual(renamed.result.path, flat.result.path); assert.ok(renamed.result.path.startsWith(`screenshots/browser-${hash}`));
  assert.equal(readFileSync(join(root, flat.result.path), "utf8"), "edited by hand");

  // The vision gate: asked once per run and model; unknown counts as yes, an explicit no keeps the pixels back.
  for (const [value, attached] of [[undefined, true], [false, false]]) {
    vision = value;
    const run = beginRun(createConversation(`Vision ${value}`).id, root, "test", "test-model"); cleanups.push(() => { finishRun(run.run.id, "stopped"); run.dispose(); });
    const runContext = { ...context, runId: run.run.id, signal: run.controller.signal, conversationId: run.run.conversation_id };
    await executeTool("browser", { action: "open", url: "page.html" }, runContext);
    const result = await executeTool("browser", { action: "screenshot" }, runContext);
    assert.equal(Boolean(result.images?.length), attached, `vision ${value}`);
    if (!attached) {
      assert.equal(result.result.pixels, "not attached: this model has no image input; use snapshot and the canvas figures");
      assert.equal(result.result.evidence, undefined); assert.match(result.result.summary, /pixels not attached \(no image input\)/);
    }
  }
  assert.equal(listMessages(conversation.id).length, 0, "executeTool alone stores nothing");
});

test("the progress guard: identical snapshots are no new evidence whatever their timing, a changed page is, and no-op actions use the same measured policy", async () => {
  const pages = formPages();
  const { root, conversation, entry } = setup({ pages });
  writeFileSync(join(root, "form.html"), "<p>form</p>");
  const events = [];
  const ctx = { conversationId: conversation.id, runId: entry.run.id, root, emit: event => events.push(event), settings: readConfig(), roster: bots(), maxRounds: 30, summaryReserveMs: 1000,
    summaryTimeReached: () => false, progress: new RunProgress() };
  const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() };
  const deps = { ctx, speaker, verdict, ledger, requestIndex: 1, looping: false, handoff: async () => { throw new Error("No handoff."); } };
  let id = 0;
  const dispatch = args => dispatchToolCall({ id: `call_${++id}`, type: "function", function: { name: "browser", arguments: json(args) } }, deps);
  await dispatch({ action: "open", url: "form.html" });
  const rows = () => listMessages(conversation.id).filter(row => row.role === "tool");
  assert.equal(rows()[0].state, "done"); assert.ok(!rows()[0].content.includes("obs_"), "never archived");
  for (let index = 0; index < 6; index++) { await dispatch({ action: "snapshot" }); verdict.stagnating = ctx.progress.shouldStop(); ctx.progress.correctionDelivered(); assert.equal(verdict.stagnating, false, `snapshot ${index + 1}`); }
  const timings = new Set(rows().slice(1).map(row => JSON.parse(row.content).ms));
  assert.ok(timings.size > 1, "the snapshots differed in timing");
  await dispatch({ action: "snapshot" });
  verdict.stagnating = ctx.progress.shouldStop();
  assert.equal(verdict.stagnating, true, "the seventh repeat of the same snapshot stops the inspection loop");
  assert.ok(events.some(event => event.label === "Changing approach after repeated inspection"));
  const fresh = new RunProgress();
  assert.equal(fresh.observe("browser", { action: "snapshot" }, JSON.parse(rows()[1].content), "done").fresh, true);
  assert.equal(fresh.observe("browser", { action: "snapshot" }, JSON.parse(rows()[2].content), "done").fresh, false);
  verdict.stagnating = false; ctx.progress = fresh;
  await dispatch({ action: "click", ref: "e2" });
  // One stall before the click; if the click had been no new evidence, a repeated snapshot now would be the third.
  assert.equal(ctx.progress.observe("browser", { action: "snapshot" }, JSON.parse(rows()[2].content), "done").stalled, 1, "a changed page counted as new evidence");
  const stage = events.findLast(event => event.type === "stage" && event.state === "done");
  assert.equal(stage.label, "Using the browser"); assert.equal(stage.icon, "globe");
});

test("Stop during a browser action ends it as stopped, and a bridge that stops answering gives a clear error and loses its session", async () => {
  const { root, browser, browse, conversation, entry, context } = setup({ pages: { "page.html": { title: "Page", text: "Hi", elements: [] } }, hang: request => request.action === "wait" && request.ms === 100,
    intercept: (request, _session, answer) => request.action === "open" && request.url.endsWith("busy.html") ? answer({ error: "open timed out after 20 s; the page stopped responding, so its window was closed. Open it again." }) : undefined });
  writeFileSync(join(root, "page.html"), "<p>hi</p>"); writeFileSync(join(root, "busy.html"), "<p>busy</p>");
  const busy = await browse({ action: "open", url: "busy.html" });
  assert.equal(busy.result.error, "open timed out after 20 s; the page stopped responding, so its window was closed. Open it again.");
  assert.equal(busy.detail, busy.result.error, "the stage shows the reason");
  await browse({ action: "open", url: "page.html" });
  browserTimings.graceMs = 30;
  const silent = await browse({ action: "wait", ms: 100 });
  assert.equal(silent.result.error, "The browser did not answer within 1 s; its session was closed. Open the page again.");
  assert.deepEqual(browser.closed, [entry.run.id]);
  // Stop: the call rejects with the stop reason, and the dispatcher records the row as stopped.
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException("Stopped by the user.", "AbortError")), 50);
  await assert.rejects(browse({ action: "wait", ms: 100 }, { signal: controller.signal }), { name: "AbortError" });
  const stopper = new AbortController();
  const ctx = { conversationId: conversation.id, runId: entry.run.id, root, signal: stopper.signal, emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() };
  const deps = { ctx, speaker: { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 }, verdict: { stagnating: false }, ledger: { toolCount: 0 }, requestIndex: 1, looping: false, handoff: async () => { throw new Error("none"); } };
  setTimeout(() => stopper.abort(new DOMException("Stopped by the user.", "AbortError")), 50);
  await dispatchToolCall({ id: "stopped_call", type: "function", function: { name: "browser", arguments: json({ action: "wait", ms: 100 }) } }, deps);
  const row = listMessages(conversation.id).find(item => item.tool_call_id === "stopped_call");
  assert.equal(row.state, "stopped"); assert.equal(JSON.parse(row.content).cancelled, true);
  assert.ok(context.runId);
});

test("Send now ends a browser action but keeps a page that answers; Stop closes the session at once", async () => {
  const pages = { "page.html": { title: "Page", text: "Name", elements: [el("e1", "textbox", "Name", { tag: "input", type: "text", value: "" })] } };
  const { root, browser, browse, conversation, entry, context } = setup({ pages, hang: request => request.action === "wait" && request.ms === 5000 });
  writeFileSync(join(root, "page.html"), "<p>hi</p>");
  await browse({ action: "open", url: "page.html" });
  // "Send now" (lib/agent/steering.ts) aborts the round's step with interrupted: true; main is told to keep the session.
  const step = beginStep(entry.run.id, entry.controller.signal, true);
  cleanups.push(() => { endStep(entry.run.id); takeQueuedMessages(entry.run.id); });
  queueMessage(conversation.id, entry.run.id, "Use what is on the page now.");
  const interrupted = browse({ action: "wait", ms: 5000 }, { signal: step.signal });
  await until(() => browser.calls.some(call => call.action === "wait"), "the wait to start");
  assert.equal(interruptStep(conversation.id, entry.run.id), true);
  await assert.rejects(interrupted, { message: INTERRUPTED_BY_USER });
  assert.deepEqual(browser.aborts, [{ action: "wait", keepSession: true }]);
  assert.equal(entry.controller.signal.aborted, false, "the run goes on");
  const kept = (await browse({ action: "snapshot" })).result;
  assert.equal(kept.error, undefined); assert.equal(kept.url, "page.html"); assert.match(kept.page, /\[e1\] textbox: Name/);
  // Stop aborts the run itself: main closes the session at once.
  const stopping = browse({ action: "wait", ms: 5000 });
  await until(() => browser.calls.filter(call => call.action === "wait").length === 2, "the second wait to start");
  stopRun(entry.run.id);
  await assert.rejects(stopping, { name: "AbortError" });
  assert.deepEqual(browser.aborts.at(-1), { action: "wait", keepSession: false });
  const callsAfterStop = browser.calls.length;
  await assert.rejects(executeTool("browser", { action: "snapshot" }, { ...context, signal: undefined }), { name: "AbortError" });
  assert.equal(browser.calls.length, callsAfterStop, "Omitting the signal cannot bypass persisted Stop or call the closed browser");
});

test("the run receipt lists a browser screenshot among the file changes, once per picture", async () => {
  const { busy } = await pngs();
  const setupResult = setup({ pages: { "page.html": { title: "Page", text: "Canvas", elements: [] } }, screenshot: () => ({ png: busy, width: 64, height: 40, canvases: [] }) });
  writeFileSync(join(setupResult.root, "page.html"), "<canvas></canvas>");
  const { dispatch } = runLoop(setupResult);
  await dispatch({ action: "open", url: "page.html" }); await dispatch({ action: "screenshot" }); await dispatch({ action: "screenshot" });
  const rows = listMessages(setupResult.conversation.id).filter(row => row.role === "tool"), shot = JSON.parse(rows[1].content);
  assert.equal(shot.verified, true); assert.equal(shot.sha256, createHash("sha256").update(busy).digest("hex"));
  assert.deepEqual(buildReceipt(setupResult.entry.run.id).changes, [{ path: shot.path, sha256: shot.sha256, operation: "browser" }]);
});

test("browser.action log lines carry counts and outcomes, never a URL or typed text", async () => {
  const pages = { "http://ext.spark-test.example/page.html": { title: "External", text: "Search\nResults", elements: [el("e1", "textbox", "Search", { tag: "input", type: "search", value: "" })],
    console: [{ level: "error", text: "boom at http://ext.spark-test.example/app.js?token=abc", source: "http://ext.spark-test.example/app.js", line: 3 }] } };
  const { browse } = setup({ pages });
  const directory = tempWorkspace(); cleanups.push(() => directory.cleanup());
  process.env.SPARK_LOG_DIR = join(directory.path, "logs");
  await browse({ action: "open", url: "http://ext.spark-test.example/page.html?token=abc" });
  await browse({ action: "fill", ref: "e1", value: "my-private-typed-words" });
  await browse({ action: "snapshot" });
  await assert.rejects(browse({ action: "open", url: "http://user:secret@ext.spark-test.example/?q=1" }));
  const lines = readFileSync(join(directory.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.event === "browser.action");
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.deepEqual(Object.keys(line).filter(key => !["ts", "level", "event", "pid"].includes(key)), ["runId", "action", "scope", "ms", "navigated", "errors", "failed", "blocked", "outcome"]);
    assert.ok(!/https?:|file:|spark-test|token|my-private-typed-words|secret/.test(JSON.stringify(line)), JSON.stringify(line));
  }
  assert.deepEqual(lines.map(line => [line.action, line.scope, line.outcome, line.errors]), [["open", "external", "ok", 1], ["fill", "external", "ok", 0], ["snapshot", "external", "ok", 0], ["open", "external", "failed", 0]]);
});

test("a refused target dispatched by the run loop reaches the model's result, never the log's tool.failed line", async () => {
  const setupResult = setup();
  const directory = tempWorkspace(), outside = tempWorkspace(); cleanups.push(() => directory.cleanup(), () => outside.cleanup());
  process.env.SPARK_LOG_DIR = join(directory.path, "logs");
  globalThis.__sparkChatHttpSession = { origin: "http://127.0.0.1:3210", token: "a".repeat(64) };
  const statement = join(outside.path, "bank-statement.html");
  writeFileSync(statement, "<p>private</p>");
  const { dispatch } = runLoop(setupResult);
  await dispatch({ action: "open", url: "http://127.0.0.1:3210/api/private-path?token=never-logged" });
  await dispatch({ action: "open", url: statement });
  await dispatch({ action: "open", url: pathToFileURL(statement).href });
  const rows = listMessages(setupResult.conversation.id).filter(row => row.role === "tool");
  assert.deepEqual(rows.map(row => row.state), ["error", "error", "error"]);
  assert.match(JSON.parse(rows[0].content).error, /^http:\/\/127\.0\.0\.1:3210\/api\/private-path is this app's own server or a model server/, "the model still reads why");
  assert.match(JSON.parse(rows[1].content).error, /bank-statement\.html is outside the workspace; copy it into the workspace/);
  const lines = readFileSync(join(directory.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const failed = lines.filter(line => line.event === "tool.failed");
  assert.equal(failed.length, 3);
  for (const line of failed) assert.deepEqual(Object.keys(line).filter(key => !["ts", "level", "event", "pid"].includes(key)), ["runId", "tool", "state", "class"]);
  for (const line of lines.filter(line => line.event === "tool.failed" || line.event === "browser.action")) {
    assert.ok(!/https?:|file:|127\.0\.0\.1|private-path|never-logged|bank-statement|outside/i.test(JSON.stringify(line).replace(/"(ts|runId)":"[^"]*"/g, "")), JSON.stringify(line));
  }
});

test("scroll reports what came into view, and the snapshot's canvas figures say drawn and animating", async () => {
  const elements = [el("e1", "canvas", "", { canvasWidth: 640, canvasHeight: 400 }), el("e2", "button", "Far", { inViewport: false })];
  const pages = { "scene.html": { title: "Scene", text: "Top", elements, scroll: { x: 0, y: 0, width: 1280, height: 4000 },
    canvases: [{ ref: "e1", width: 640, height: 400, visible: true, stdev: 40, blank: false, diff: 3.2, changed: true }],
    effects: { scroll: session => { session.page.elements[1].inViewport = true; session.page.elements[0].inViewport = false; session.page.scroll = { x: 0, y: 1200, width: 1280, height: 4000 }; } } } };
  const { root, browse } = setup({ pages });
  writeFileSync(join(root, "scene.html"), "<canvas></canvas>");
  const opened = (await browse({ action: "open", url: "scene.html" })).result;
  assert.match(opened.summary, /canvas e1 640x400 drawn, animating$/);
  assert.match(opened.page, /\[e1\] canvas 640x400 \(drawn, animating\)\n\(outside the viewport:\)\n\[e2\] button: Far/);
  const scrolled = (await browse({ action: "scroll", amount: 1200 })).result;
  assert.equal(scrolled.summary, "Scrolled · scroll 1200/4000 · 1 element came into view");
  assert.deepEqual(scrolled.scroll, { x: 0, y: 1200, width: 1280, height: 4000 }, "Progress uses observed scroll, not repeated request arguments");
  assert.deepEqual(scrolled.newElements, ["[e2] button: Far"]);
  // Live run of 2026-11-12: at the end of the page, where the wheel moves nothing, the tool still said "Scrolled".
  const again = (await browse({ action: "scroll", amount: 1200 })).result;
  assert.equal(again.summary, "Did not scroll: already at the end in that direction, or nothing there scrolls · scroll 1200/4000 · no text or control changes; pixels not compared");
});

test("the stage label, icon and the Browser tool group", async () => {
  const { STAGE_LABELS, STAGE_ICONS, TOOL_GROUPS, toolsInGroups } = await import("../lib/tools/toolMetadata.ts");
  const { ICONS } = await import("../lib/client/icons.ts");
  assert.equal(STAGE_LABELS.browser, "Using the browser"); assert.equal(STAGE_ICONS.browser, "globe"); assert.ok(ICONS.globe);
  assert.deepEqual(TOOL_GROUPS.find(group => group.id === "browser").tools, ["browser"]);
  assert.deepEqual(toolsInGroups(["browser"]), ["browser"]);
  assert.ok(!toolsInGroups(["research"]).includes("browser"));
  // One compact entry, including responsive viewport control, with no boolean the validator could not check. `steps`
  // repeats the action's fields by name and type only: what each means and its bounds are said once, on the call's own
  // fields, and the runner holds every step to them (the bounds cases above). Several actions then cost one request.
  const definition = tools.find(tool => tool.function.name === "browser");
  assert.ok(Buffer.byteLength(json(definition)) < 2250, `${Buffer.byteLength(json(definition))} bytes`);
  const { steps, ...fields } = definition.function.parameters.properties;
  assert.ok(Object.values(fields).every(schema => ["string", "integer"].includes(schema.type)));
  assert.deepEqual(Object.keys(steps.items.properties), Object.keys(fields), "a step takes exactly what a single action takes");
  // The call's action list has one value a step's has not: steps, which names the sequence (2026-11-12).
  assert.equal(fields.action.enum.at(-1), "steps");
  const ofStep = field => (field.enum ? { enum: field.enum.filter(value => value !== "steps") } : {});
  for (const [name, field] of Object.entries(fields)) assert.deepEqual(steps.items.properties[name], { type: field.type, ...ofStep(field) }, `${name}: its type, said once`);
  assert.equal(tools.findIndex(tool => tool.function.name === "browser"), tools.findIndex(tool => tool.function.name === "fetch_page") + 1, "right after fetch_page");
});
