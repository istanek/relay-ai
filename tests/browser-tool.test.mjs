import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { el, installFakeBrowser } from "./fakeBrowser.mjs";
import { canvasStats } from "../electron/browser-page.js";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";
import { availableTools, executeTool, tools } from "../lib/tools.ts";
import { DESKTOP_ONLY, browserTimings, closeBrowserSession } from "../lib/browserTool.ts";
import { asWorker } from "../lib/workerPolicy.ts";
import { PACK_THRESHOLD_BYTES } from "../lib/observations.ts";
import { RunProgress } from "../lib/runProgress.ts";
import { dispatchToolCall, isRepeatedActionLoop } from "../lib/runLoopDispatch.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { bots, getBot } from "../lib/bots.ts";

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
  let called = 0;
  globalThis.__sparkChatBrowser = { version: 2, act: async () => { called++; return {}; } };
  assert.ok(!names(availableTools()).includes("browser"), "an unknown bridge version counts as none");
  await assert.rejects(executeTool("browser", { action: "open", url: "index.html" }, context), { message: DESKTOP_ONLY });
  assert.equal(called, 0);
  const browser = installFakeBrowser(); cleanups.push(() => browser.uninstall());
  assert.ok(names(availableTools()).includes("browser"), "the desktop app offers it");
  assert.ok(!names(availableTools({ tools: ["read_file"], handoffs: false, teammates: [] })).includes("browser"), "a bot's allow-list still applies");
  assert.ok(!asWorker(() => names(availableTools())).includes("browser"), "delegated workers never get it");
  await assert.rejects(asWorker(() => executeTool("browser", { action: "open", url: "index.html" }, context)), /Delegated workers may only read and search/);
  assert.equal(browser.calls.length, 0);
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

test("each action names what it is missing, and the schema's bounds use the shared validation messages", async () => {
  const { browser, browse } = setup();
  const cases = [
    [{ action: "open" }, /browser open needs url/], [{ action: "click" }, /browser click needs ref from the latest snapshot, such as e3/],
    [{ action: "click", ref: "Save" }, /browser ref must be an element ref such as e3.*received 'Save'/], [{ action: "type", ref: "e1" }, /browser type needs text/],
    [{ action: "press" }, /browser press needs key/], [{ action: "press", key: "Hyper+Q" }, /browser key: Unknown modifier Hyper/], [{ action: "type", ref: "e1", text: "x", key: "Bogus" }, /browser key: Unknown key Bogus/],
    [{ action: "wait" }, /browser wait needs text or ms/], [{ action: "wait", text: "" }, /browser wait needs text or ms/], [{ action: "snapshot", text: "x".repeat(201) }, /at most 200 characters/],
    [{ action: "wait", ms: 50 }, /browser\.ms must be an integer from 100 to 10000; received 50\./], [{ action: "scroll", amount: 30000 }, /browser\.amount must be an integer from -20000 to 20000; received 30000\./],
    [{ action: "fly" }, /browser\.action must be one of open, snapshot, click, type, press, scroll, wait, screenshot, back, close; received "fly"\./],
    [{ action: "open", url: "a.html", selector: "#x" }, /browser\.selector is unknown/],
  ];
  for (const [args, message] of cases) await assert.rejects(browse(args), message, json(args));
  assert.equal(browser.calls.length, 0);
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
  assert.equal(again.summary, "Clicked e9 (button: Undo) · no visible change");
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

test("a session per run, shared across a run's calls, closed when the run completes, fails or is stopped", async () => {
  const pages = { "page.html": { title: "Page", text: "Hello", elements: [] } };
  const { root, browser, browse, entry, conversation } = setup({ pages });
  writeFileSync(join(root, "page.html"), "<p>hi</p>");
  await browse({ action: "open", url: "page.html" }); await browse({ action: "snapshot" });
  const other = createConversation("Other"), second = beginRun(other.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(second.run.id, "stopped"); second.dispose(); });
  await executeTool("browser", { action: "open", url: "page.html" }, { conversationId: other.id, workspace: root, runId: second.run.id });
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
  assert.deepEqual({ ...shot.result, ms: 0 }, { summary: `Saved ${shot.result.path} (64x40) · canvas e1 64x40 drawn · pixels attached`, path: shot.result.path, width: 64, height: 40, blank: false,
    canvases: ["e1 64x40 drawn (stdev 41.2)"], ms: 0, evidence: "Image pixels attached separately to this tool result." });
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

test("the progress guard: identical snapshots are no new evidence whatever their timing, a changed page is, and three identical batches loop", async () => {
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
  for (let index = 0; index < 7; index++) { await dispatch({ action: "snapshot" }); assert.equal(verdict.stagnating, false, `snapshot ${index + 1}`); }
  const timings = new Set(rows().slice(1).map(row => JSON.parse(row.content).ms));
  assert.ok(timings.size > 1, "the snapshots differed in timing");
  await dispatch({ action: "snapshot" });
  assert.equal(verdict.stagnating, true, "the seventh repeat of the same snapshot stops the inspection loop");
  assert.ok(events.some(event => event.label === "Changing approach after repeated inspection"));
  const fresh = new RunProgress();
  assert.equal(fresh.observe("browser", { action: "snapshot" }, JSON.parse(rows()[1].content), "done").fresh, true);
  assert.equal(fresh.observe("browser", { action: "snapshot" }, JSON.parse(rows()[2].content), "done").fresh, false);
  verdict.stagnating = false; ctx.progress = fresh;
  await dispatch({ action: "click", ref: "e2" });
  // One stall before the click; if the click had been no new evidence, a repeated snapshot now would be the third.
  assert.equal(ctx.progress.observe("browser", { action: "snapshot" }, JSON.parse(rows()[2].content), "done").stalled, 1, "a changed page counted as new evidence");
  const repeat = { repeated: 0, previousActions: "" }, batch = [{ id: "x", type: "function", function: { name: "browser", arguments: json({ action: "snapshot" }) } }];
  assert.deepEqual([isRepeatedActionLoop(repeat, batch), isRepeatedActionLoop(repeat, batch), isRepeatedActionLoop(repeat, batch)], [false, false, true]);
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

test("browser.action log lines carry counts and outcomes, never a URL or typed text", async () => {
  const pages = { "http://ext.spark-test.example/page.html": { title: "External", text: "Search\nResults", elements: [el("e1", "textbox", "Search", { tag: "input", type: "search", value: "" })],
    console: [{ level: "error", text: "boom at http://ext.spark-test.example/app.js?token=abc", source: "http://ext.spark-test.example/app.js", line: 3 }] } };
  const { browse } = setup({ pages });
  const directory = tempWorkspace(); cleanups.push(() => directory.cleanup());
  process.env.SPARK_LOG_DIR = join(directory.path, "logs");
  await browse({ action: "open", url: "http://ext.spark-test.example/page.html?token=abc" });
  await browse({ action: "type", ref: "e1", text: "my-private-typed-words" });
  await browse({ action: "snapshot" });
  await assert.rejects(browse({ action: "open", url: "http://user:secret@ext.spark-test.example/?q=1" }));
  const lines = readFileSync(join(directory.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.event === "browser.action");
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.deepEqual(Object.keys(line).filter(key => !["ts", "level", "event", "pid"].includes(key)), ["runId", "action", "scope", "ms", "navigated", "errors", "failed", "blocked", "outcome"]);
    assert.ok(!/https?:|file:|spark-test|token|my-private-typed-words|secret/.test(JSON.stringify(line)), JSON.stringify(line));
  }
  assert.deepEqual(lines.map(line => [line.action, line.scope, line.outcome, line.errors]), [["open", "external", "ok", 1], ["type", "external", "ok", 0], ["snapshot", "external", "ok", 0], ["open", "external", "failed", 0]]);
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
  assert.deepEqual(scrolled.newElements, ["[e2] button: Far"]);
});

test("the stage label, icon and the Browser tool group", async () => {
  const { STAGE_LABELS, STAGE_ICONS, TOOL_GROUPS, toolsInGroups } = await import("../lib/toolMetadata.ts");
  const { ICONS } = await import("../lib/icons.ts");
  assert.equal(STAGE_LABELS.browser, "Using the browser"); assert.equal(STAGE_ICONS.browser, "globe"); assert.ok(ICONS.globe);
  assert.deepEqual(TOOL_GROUPS.find(group => group.id === "browser").tools, ["browser"]);
  assert.deepEqual(toolsInGroups(["browser"]), ["browser"]);
  assert.ok(!toolsInGroups(["research"]).includes("browser"));
  // The catalog entry is the spec's single tool of about 1.4 KB, with no boolean the validator could not check.
  const definition = tools.find(tool => tool.function.name === "browser");
  assert.ok(Buffer.byteLength(json(definition)) < 1500, `${Buffer.byteLength(json(definition))} bytes`);
  assert.ok(Object.values(definition.function.parameters.properties).every(schema => ["string", "integer"].includes(schema.type)));
  assert.equal(tools.findIndex(tool => tool.function.name === "browser"), tools.findIndex(tool => tool.function.name === "fetch_page") + 1, "right after fetch_page");
});
