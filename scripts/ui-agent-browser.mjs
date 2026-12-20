import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, launchFolder } from "../tests/helpers.mjs";
import { configureBot } from "./bot-menu-driver.mjs";

/**
 * The model-facing `browser` tool in the actual app (electron/main.js with the
 * built standalone server inside it). A scripted mock model drives it against a
 * loopback test server: open, type with Enter, click, a filtered snapshot, a
 * screenshot (saved in the workspace, shown in the side panel and as image
 * evidence, listed in the run receipt), a link that opens a new tab (followed in
 * the same page with its query) and a page with a console error and a failed
 * request. "Send now" during a browser wait ends the step and the next round
 * finds the page as it was. In Auto mode (the owner's decision of 2026-10-01:
 * the browser does not ask there), verify4's bypasses on an "external" page each
 * send their POST once, without a card, and the results and receipt name what
 * was sent. Then, in Ask mode, the same bypasses each show the card before
 * anything leaves (the field behind a frame or a closed shadow root named on
 * it), and one click's two different POSTs to one address show one card that
 * counts them; and it clicks on an "external" shop: the approval card asks with
 * Allow once and Don't allow; declining is an answer and the run goes on;
 * controls that send nothing run without a card; the approved order is sent
 * exactly once. No browser window is left after any run.
 *
 * The live view (spec B10): a run's open gives the task panel's Browser tab
 * the "Agent browser" view (the panel itself opens on Team) with the page's
 * address, scope badge, activity line and a frame
 * polled while the panel shows (960 px JPEG, at most 4 a second from main, none
 * while settings cover the panel), the console error badge and its list, End
 * browser session (the window goes, the agent is told, the view follows a new
 * open), and × keeps it closed for the run while main keeps no frame for
 * nobody; the top bar's "Agent browser" brings it back, and returning to the
 * chat while its run browses (observed, not streamed) stores it for the
 * Browser tab again; no frame reaches the model or a file. Light and dark
 * captures.
 *
 * The agent guidance, bots and capabilities line (spec B7-B9): a profile stored
 * before the browser tool gives Forge (run_command) the browser once and leaves
 * Scout alone, shown in Bot settings; /api/capabilities names the browser; with
 * the agent-browser skill enabled, the prompt's head notes it, and of two
 * browser-like commands in one run the first result carries the hint while both
 * run.
 *
 * Isolated profile, database, configuration, agent home and workspace under
 * tests/.tmp; loopback fixtures and a fake OpenAI-compatible provider on
 * ephemeral ports. The "external" shop is a --host-resolver-rules name mapped
 * to the loopback fixture, so nothing leaves this machine. Captures are the app
 * window's own webContents.capturePage() only, light and dark.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-agent-browser.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, ".env.local")), false, "Do not load developer provider config");
const output = join(root, "tests/.tmp", `ui-agent-browser-${Date.now()}`), workspace = join(output, "workspace");
mkdirSync(workspace, { recursive: true });

// ---- A profile an older version stored, before the browser tool: Forge's list has run_command, Scout's has not ----
// The app's first read gives Forge the browser once (lib/team/bots.ts, bot_tools_browser_v1) and leaves Scout as it was.
const LEGACY_TEAM = [["spark", "Spark", "S", "#a78bfa"], ["researcher", "Scout", "R", "#38bdf8", ["web_search", "fetch_page", "read_file"]],
  ["coder", "Forge", "F", "#fb923c", ["list_files", "read_file", "write_file", "edit_file", "run_command"]], ["reviewer", "Sage", "V", "#4ade80"]]
  .map(([id, name, avatar, color, tools]) => ({ id, name, avatar, color, description: `${name}, a fixture bot.`, instructions: `Work as ${name}.`, handoffs: true, endpoint: "", model: "",
    teammates: ["spark", "researcher", "coder", "reviewer"].filter(other => other !== id), ...(tools ? { tools } : {}) }));
mkdirSync(join(output, "profile"), { recursive: true });
const seed = new DatabaseSync(join(output, "profile", "spark-chat.db"));
seed.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
seed.prepare("INSERT INTO settings (key, value) VALUES ('bot_profiles', ?)").run(JSON.stringify(LEGACY_TEAM));
seed.close();

// ---- Fixture pages: a loopback dev app and an "external" shop on the same loopback server --------------------
const SHOP_HOST = "shop.spark-test.example", SHOP = `http://${SHOP_HOST}/shop/item.html`, BYPASS = `http://${SHOP_HOST}/shop/bypass.html`;
const orders = [], siteHits = [], videoQueries = [], posts = [];
const APP = `<!doctype html><html><head><title>Spark local app</title><style>body{font:16px system-ui;margin:24px;background:#fafafa}canvas{display:block;margin-top:12px;border:1px solid #888}</style></head><body>
<h1>Spark local app</h1>
<form id="f"><label for="name">Name</label> <input id="name" name="name"> <button id="save">Save</button></form>
<p id="status">Nothing saved</p>
<button id="add" type="button">Add item</button>
<a id="video" href="/app/video.html?v=abc123&amp;list=xyz" target="_blank">Watch video</a>
<ul id="items"></ul>
<canvas id="scene" width="320" height="120"></canvas>
<script>
const status = document.getElementById("status"), items = document.getElementById("items");
document.getElementById("f").addEventListener("submit", event => { event.preventDefault(); status.textContent = "Saved: " + document.getElementById("name").value; });
document.getElementById("add").onclick = () => { const item = document.createElement("li"); item.textContent = "Item " + (items.children.length + 1); items.append(item); };
const g = document.getElementById("scene").getContext("2d"); let x = 0;
(function frame() { g.fillStyle = "#123456"; g.fillRect(0, 0, 320, 120); g.fillStyle = "#ff8800"; g.fillRect(x = (x + 4) % 300, 50, 20, 20); requestAnimationFrame(frame); })();
</script></body></html>`;
// The error is on line 6; the image is missing.
const BROKEN = `<!doctype html><title>Broken app</title>
<p>Broken page</p>
<img src="/app/missing.png" alt="missing">
<script>
function draw() {
  undefinedFunctionCall();
}
draw();
</script>`;
const SHOP_PAGE = `<!doctype html><html><head><title>Spark test shop</title></head><body>
<h1>Desk lamp</h1>
<p id="photo">Photo 1</p>
<button id="next" type="button">Next photo</button>
<form method="post" action="/order?item=lamp"><button>Place order</button></form>
<form method="post" action="/order?item=gift-card"><button>Buy gift card</button></form>
<script>let photo = 1; document.getElementById("next").onclick = () => { document.getElementById("photo").textContent = "Photo " + (++photo); };</script>
</body></html>`;
// verify4's ways past the element classes, on one shop page: a label for a submit button, Enter in a same-origin frame and a
// carriage return in a closed shadow root (each focused by a button first, as the agent reaches them), Enter in an order
// form's field, and a script's POST after a plain click. Each posts to its own path: a request the user declined is not
// asked about again in the run (same method, origin and path), and here each one is to be asked.
const BYPASS_PAGE = `<!doctype html><html><head><title>Spark bypass shop</title></head><body>
<h1>Bypass shop</h1>
<form method="post" action="/shop/order-label"><input type="hidden" name="via" value="label"><button id="labelled" type="submit">Go</button></form>
<label for="labelled" tabindex="0">Confirm the order</label>
<form method="post" action="/shop/order-enter"><input type="hidden" name="via" value="enter"><label for="qty">Quantity</label> <input id="qty" name="qty" value="1"></form>
<button id="frame-focus" type="button">Edit in frame</button> <button id="widget-focus" type="button">Edit in widget</button> <button id="like" type="button">Like</button> <button id="double" type="button">Double</button>
<iframe id="frame" src="/shop/frame.html" width="320" height="60"></iframe>
<order-widget></order-widget>
<p id="status">Nothing sent</p>
<script>
const status = document.getElementById("status");
document.getElementById("like").onclick = () => fetch("/shop/like", { method: "POST", body: "like=1" }).then(() => { status.textContent = "Liked"; }, () => { status.textContent = "Like failed"; });
// Two different operations on one RPC-style address from one click.
document.getElementById("double").onclick = () => { for (const op of ["add", "remove"]) fetch("/shop/rpc", { method: "POST", body: "op=" + op }).catch(() => {}); };
document.getElementById("frame-focus").onclick = () => document.getElementById("frame").contentDocument.getElementById("q").focus();
let widgetField;
customElements.define("order-widget", class extends HTMLElement { constructor() { super(); const root = this.attachShadow({ mode: "closed" });
  root.innerHTML = '<form method="post" action="/shop/order-shadow"><input type="hidden" name="via" value="shadow"><input id="w" name="w" value="1" aria-label="Widget quantity"></form>'; widgetField = root.getElementById("w"); } });
document.getElementById("widget-focus").onclick = () => widgetField.focus();
</script>
</body></html>`;
const FRAME_PAGE = '<!doctype html><title>Frame</title><form method="post" action="/shop/order-frame"><input type="hidden" name="via" value="frame"><label for="q">Frame search</label> <input id="q" name="q" value="lamp"></form>';
const site = createServer(async (request, response) => {
  const host = (request.headers.host ?? "").split(":")[0], path = request.url.split("?")[0];
  siteHits.push(`${request.method} ${host}${path}`);
  const send = (type, body, status = 200) => response.writeHead(status, { "content-type": type }).end(body);
  if (host === SHOP_HOST) {
    if (request.method === "POST" && path === "/order") { for await (const _chunk of request) { /* Drain the form body. */ } orders.push(new URL(request.url, "http://x").searchParams.get("item")); return send("text/html", "<!doctype html><title>Order received</title><h1>Order received</h1>"); }
    // Every post to the bypass page's endpoints, with its body: a check sees what arrived, and that nothing did before a decision.
    if (request.method === "POST" && path.startsWith("/shop/")) { let body = ""; for await (const chunk of request) body += chunk; posts.push(`${path} ${body}`); return send("text/html", "<!doctype html><title>Received</title><p>Received</p>"); }
    if (path === "/shop/item.html") return send("text/html", SHOP_PAGE);
    if (path === "/shop/bypass.html") return send("text/html", BYPASS_PAGE);
    if (path === "/shop/frame.html") return send("text/html", FRAME_PAGE);
    return send("text/plain", "missing", 404);
  }
  if (path === "/app/index.html") return send("text/html", APP);
  if (path === "/app/broken.html") return send("text/html", BROKEN);
  // The new tab's page shows the query it was given: only the full URL plays this video.
  if (path === "/app/video.html") {
    const query = new URL(request.url, "http://x").searchParams, clean = value => String(value ?? "none").replace(/[^\w-]/g, "");
    videoQueries.push(query.toString());
    return send("text/html", `<!doctype html><title>Video</title><p>Video ${clean(query.get("v"))} in list ${clean(query.get("list"))}</p>`);
  }
  send("text/plain", "missing", 404);
});
await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
const LOCAL = `http://127.0.0.1:${site.address().port}`;

// ---- The mock model: one browser call per round, reading refs and results from the tool messages --------------
const observed = { local: [], shop: [], steer: [], bypass: [], autoBypass: [] }, failures = [], requests = [];
let waitSent;
const waitStarted = new Promise(resolve => { waitSent = resolve; });
const refIn = (result, label) => {
  const match = new RegExp(`\\[(e\\d+)\\] ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(result?.page ?? "");
  if (!match) throw new Error(`no ${label} in ${JSON.stringify(result).slice(0, 400)}`);
  return match[1];
};
const browserCall = args => ({ calls: [{ name: "browser", args }] });
// The run writes its own notes first and takes a screenshot later: at its end the review panel shows the notes.
function localStep(all) {
  if (!all.length) return { calls: [{ name: "write_file", args: { path: "notes.md", content: "# Local app notes\n\nChecked the form, the list and the canvas.\n" } }] };
  const results = all.slice(1);
  switch (results.length) {
    case 0: return browserCall({ action: "open", url: `${LOCAL}/app/index.html` });
    case 1: return browserCall({ action: "fill", ref: refIn(results[0], "textbox: Name"), value: "Spark check", key: "Enter" });
    case 2: return browserCall({ action: "click", ref: refIn(results[0], "button: Add item") });
    case 3: return browserCall({ action: "snapshot", text: "item" });
    case 4: return browserCall({ action: "screenshot" });
    case 5: return browserCall({ action: "click", ref: refIn(results[0], "link: Watch video") });
    case 6: return browserCall({ action: "open", url: `${LOCAL}/app/broken.html` });
    default:
      observed.local = results; observed.notes = all[0];
      return { content: `Checked the local app. After saving: ${results[1].changed}. After adding: ${results[2].changed}. Screenshot ${results[4].path}. New tab: ${/Video \S+ in list \S+/.exec(results[5].page ?? "")?.[0]}. Broken page: ${(results[6].errors ?? []).join("; ")}` };
  }
}
// The live view: the model waits at each gate until the check of the panel opens it, so every state is looked at in turn.
const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };
const live = { opened: gate(), broken: gate(), shop: gate(), reopened: gate(), hidden: gate(), atHidden: gate(), waitSent: gate() };
async function liveStep(results) {
  switch (results.length) {
    case 0: return browserCall({ action: "open", url: `${LOCAL}/app/index.html` });
    case 1: await live.opened.promise; live.waitSent.open(); return browserCall({ action: "wait", ms: 4000 });
    case 2: return browserCall({ action: "open", url: `${LOCAL}/app/broken.html` });
    case 3: await live.broken.promise; return browserCall({ action: "open", url: SHOP });
    // The user ends the session at this gate: the snapshot after it is told so, and the next open starts a new one.
    case 4: await live.shop.promise; return browserCall({ action: "snapshot" });
    case 5: return browserCall({ action: "open", url: `${LOCAL}/app/index.html` });
    // The user closes the panel at this gate: the open after it does not bring the view back.
    case 6: await live.reopened.promise; return browserCall({ action: "open", url: `${LOCAL}/app/broken.html` });
    default:
      if (results.length === 7) { live.atHidden.open(); await live.hidden.promise; }
      observed.live = results;
      return { content: `Live view checked. After the user ended the session: ${results[4].error}` };
  }
}
// "Send now" arrives during the wait: the round ends there and the next one starts with the message.
function steerStep(results) {
  switch (results.length) {
    case 0: return browserCall({ action: "open", url: `${LOCAL}/app/index.html` });
    case 1: return browserCall({ action: "fill", ref: refIn(results[0], "textbox: Name"), value: "Kept value" });
    case 2: waitSent(); return browserCall({ action: "wait", ms: 8000 });
    case 3: return browserCall({ action: "snapshot" });
    default:
      observed.steer = results;
      return { content: `Steered. The field still says ${/textbox: Name = '([^']*)'/.exec(results[3].page ?? "")?.[1] ?? "nothing"}.` };
  }
}
function shopStep(results) {
  switch (results.length) {
    case 0: return browserCall({ action: "open", url: SHOP });
    case 1: return browserCall({ action: "click", ref: refIn(results[0], "button: Place order") });
    case 2: return browserCall({ action: "click", ref: refIn(results[0], "button: Next photo") });
    case 3: return browserCall({ action: "click", ref: refIn(results[0], "button: Next photo") });
    case 4: return browserCall({ action: "click", ref: refIn(results[0], "button: Buy gift card") });
    default:
      observed.shop = results;
      return { content: `Shop done. Place order: ${results[1].declined ? "declined by you" : "not declined"}. Photo: ${results[3].changed}. Gift card: ${results[4].title}.` };
  }
}
// verify4's bypasses in Auto mode: nothing asks, each POST goes once. A main-frame form that is sent loads its answer, so
// the page is opened again after it; the refs come from the latest open. The script's POSTs and the frame's form leave the
// page in place and go first: eleven calls, so the answer comes before a run's 12-round limit.
const AUTO_BYPASS = [["open"], ["click", "button: Like"], ["click", "button: Double"], ["click", "button: Edit in frame"], ["press", "Enter"], ["click", "clickable: Confirm the order"],
  ["open"], ["click", "button: Edit in widget"], ["press", "\r"], ["open"], ["fill", "textbox: Quantity", "2", "Enter"]];
function autoBypassStep(results) {
  const next = AUTO_BYPASS[results.length];
  if (!next) {
    observed.autoBypass = results;
    return { content: `Auto bypass done. Sent: ${results.filter(result => result.sent?.length).length}. Declined: ${results.filter(result => result.declined).length}.` };
  }
  const [action, label, text, key] = next, opened = results[AUTO_BYPASS.findLastIndex((item, index) => index < results.length && item[0] === "open")];
  if (action === "open") return browserCall({ action: "open", url: BYPASS });
  if (action === "press") return browserCall({ action: "press", key: label });
  return browserCall({ action, ref: refIn(opened, label), ...(text ? { value: text, key } : {}) });
}
// verify4's bypasses in Ask mode: each POST asks; four are declined and never arrive, the script's like is allowed once.
function bypassStep(results) {
  switch (results.length) {
    case 0: return browserCall({ action: "open", url: BYPASS });
    case 1: return browserCall({ action: "click", ref: refIn(results[0], "clickable: Confirm the order") });
    case 2: return browserCall({ action: "click", ref: refIn(results[0], "button: Edit in frame") });
    case 3: return browserCall({ action: "press", key: "Enter" });
    case 4: return browserCall({ action: "click", ref: refIn(results[0], "button: Edit in widget") });
    case 5: return browserCall({ action: "press", key: "\r" });
    case 6: return browserCall({ action: "fill", ref: refIn(results[0], "textbox: Quantity"), value: "2", key: "Enter" });
    case 7: return browserCall({ action: "click", ref: refIn(results[0], "button: Like") });
    case 8: return browserCall({ action: "click", ref: refIn(results[0], "button: Double") });
    default:
      observed.bypass = results;
      return { content: `Bypass shop done. Declined: ${results.filter(result => result.declined).length}. Like: ${(results[7].sent ?? []).join(", ") || "not sent"}.` };
  }
}
// The guidance: the head as the model reads it, then two browser-like command lines that only print themselves.
// 2026-11-12: a command declares its file outputs (run_command's `outputs`, "[] = none", lib/tools/tools.ts, since
// be2471a of 2026-10-22). A run whose command left them undeclared is not finished: its "Declared output scope" check
// fails (lib/review/verification.ts) and the answer is asked for again. These two print a line and write no file.
function guidanceStep(results, messages) {
  switch (results.length) {
    case 0: observed.guidanceHead = String(messages[0]?.content ?? ""); return { calls: [{ name: "run_command", args: { command: "Write-Output 'agent-browser open index.html'", outputs: [] } }] };
    case 1: return { calls: [{ name: "run_command", args: { command: "Write-Output 'msedge --headless --screenshot=page.png page.html'", outputs: [] } }] };
    default:
      observed.guidance = results;
      return { content: `Guidance checked. First hint: ${results[0].hint ? "yes" : "no"}. Second hint: ${results[1].hint ? "yes" : "no"}.` };
  }
}
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify(request.url.endsWith("/props") ? { modalities: { vision: true } } : { data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Browser fixture" }, finish_reason: "stop" }] }));
  requests.push(body);
  const messages = body.messages ?? [];
  const start = messages.findLastIndex(message => message.role === "user" && typeof message.content === "string" && /Check the local app|Order the desk lamp|Steer the browser|Try the bypass shop|Send through the bypass shop|Check the browser guidance|Watch the live view/.test(message.content));
  const prompt = messages[start]?.content ?? "";
  const results = messages.slice(start + 1).filter(message => message.role === "tool").map(message => { try { return JSON.parse(message.content); } catch { return { raw: String(message.content) }; } });
  if (!body.tools?.some(tool => tool.function.name === "browser")) { failures.push("the browser tool was not offered"); return reply(response, { content: "The browser tool was not offered." }); }
  try { return reply(response, prompt.includes("Check the local app") ? localStep(results) : prompt.includes("Order the desk lamp") ? shopStep(results) : prompt.includes("Steer the browser") ? steerStep(results) : prompt.includes("Try the bypass shop") ? bypassStep(results) : prompt.includes("Send through the bypass shop") ? autoBypassStep(results) : prompt.includes("Check the browser guidance") ? guidanceStep(results, messages) : prompt.includes("Watch the live view") ? await liveStep(results) : { content: "Unknown prompt." }); }
  catch (error) { failures.push(String(error?.message ?? error)); return reply(response, { content: `Fixture failure: ${error.message}` }); }
}, { metadata: true });

// ---- The app --------------------------------------------------------------------------------------------------
const freePort = () => new Promise(resolve => { const probe = createNetServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-check"), SPARK_CHAT_PROFILE: join(output, "profile"), SPARK_CHAT_DB: join(output, "profile", "spark-chat.db"),
  SPARK_CHAT_CONFIG_FILE: join(output, "profile", "config.env"), SPARK_AGENT_HOME: join(output, "profile", "agent"), SPARK_DEFAULT_TEAM: "presets", AGENT_WORKSPACE: workspace, SPARK_TEAM_VIEW_ON_TASK: "open", AGENT_AUTO_LEARN: "false",
  OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLAMA_PORT: String(await freePort()), IMAGE_GENERATOR_ENDPOINT: "",
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "2048", LLM_MAX_ROUNDS: "12" });
delete env.ELECTRON_RUN_AS_NODE;
const hostRules = `MAP ${SHOP_HOST} 127.0.0.1:${site.address().port}`;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron'); app.commandLine.appendSwitch('host-resolver-rules', ${JSON.stringify(hostRules)}); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);

const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { application: "electron/main.js", buildDirectory: env.SPARK_BUILD_DIR, hostRules, internetRequests: false, timings: {}, checks: {}, passed: false };
const t0 = Date.now(), step = label => console.log(`[ui-agent-browser ${((Date.now() - t0) / 1000).toFixed(1)} s] ${label}`);
let app;
try {
  step("launch");
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  // Playwright attaches to every webContents, the agent's offscreen pages too; a listener leaves their dialogs alone.
  const ignoreDialogs = target => target.on("dialog", () => {});
  app.context().on("page", ignoreDialogs); app.context().pages().forEach(ignoreDialogs);
  const page = await appWindow(app);
  page.setDefaultTimeout(30000);
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.webContents.isOffscreen() ? "browser" : "app"));
  // Only the app window, chosen by not being offscreen: with a live session the first window may be the agent's page.
  const capture = async name => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen()).webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const send = async text => { await box.fill(text); await page.getByRole("button", { name: "Send message", exact: true }).click(); };
  const idle = () => page.getByRole("button", { name: "Send message", exact: true }).waitFor({ timeout: 90000 });
  // 2026-11-12: Run details builds its rows only while it is open (app/RunReceiptView.tsx since 5aecc14 of 2026-11-05,
  // so a long run's rows are not kept behind a closed disclosure), a render after the click. The last receipt is opened
  // if it is closed, and its tool history is there before anything reads it.
  const openReceipt = async () => {
    const receipt = page.locator("details.sp-receipt").last();
    if (!await receipt.evaluate(details => details.open)) await receipt.locator(":scope > summary").click();
    await receipt.locator('ol[aria-label="Tool history"] > li').first().waitFor();
    return receipt;
  };
  assert.equal(await app.evaluate(() => globalThis.__sparkChatBrowser?.version), 1, "main installs the bridge");

  // (0) The stored team predates the browser: Forge's list had run_command and got the browser, Scout's had not. The
  // capabilities line names the browser.
  step("migrated bots and the capabilities line");
  const api = path => page.evaluate(async path => (await fetch(path, { cache: "no-store" })).json(), path);
  const team = Object.fromEntries((await api("/api/bots")).bots.map(bot => [bot.id, bot]));
  assert.deepEqual(team.coder.tools, [...LEGACY_TEAM[2].tools, "browser"], "Forge got the browser once");
  assert.deepEqual(team.researcher.tools, LEGACY_TEAM[1].tools, "Scout, without run_command, did not");
  assert.equal(team.spark.tools, undefined);
  const capability = (await api("/api/capabilities")).capabilities.find(item => item.id === "browser");
  assert.deepEqual(capability, { id: "browser", icon: "globe", label: "Browser", note: "built-in · private session", ready: true });
  proof.checks.bots = { forge: team.coder.tools, scout: team.researcher.tools };
  proof.checks.capability = capability;

  // (1) Auto mode on a loopback dev app: open, type + Enter, click, a filtered snapshot, a screenshot, console errors.
  step("local app run");
  await send(`Check the local app at ${LOCAL}/app/index.html and tell me what you see.`);
  const answer = page.getByText(/^Checked the local app\./);
  await answer.waitFor({ timeout: 120000 });
  await idle();
  const text = await answer.innerText();
  assert.match(text, /After saving: Saved: Spark check\./, "the model saw the form's delta");
  assert.match(text, /After adding: Item 1\./);
  assert.match(text, /New tab: Video abc123 in list xyz\./, "the link's new tab opened in the same page with its query");
  assert.match(text, /Broken page: http:\/\/127\.0\.0\.1:\d+\/app\/broken\.html:6 Uncaught ReferenceError: undefinedFunctionCall is not defined/, "the console error with source and line reached the model");
  const [opened, typed, clicked, filtered, shot, video, broken] = observed.local;
  assert.match(opened.summary, /^Loaded http:\/\/127\.0\.0\.1:\d+\/app\/index\.html · 0 console errors · 0 failed requests · canvas e\d+ 320x120 drawn, animating$/);
  assert.match(opened.page, /\[e\d+\] textbox: Name = ''/);
  assert.equal(typed.navigated, false); assert.equal(typed.changed, "Saved: Spark check");
  assert.match(clicked.summary, /^Clicked e\d+ \(button: Add item\) · 1 new line/);
  assert.match(filtered.summary, /match 'item'/);
  assert.match(shot.path, /^screenshots\/browser-[0-9a-f]{10}\.png$/);
  // Windows rounds both edges of the native frame at fractional display scales.
  assert.ok(Math.abs(shot.width - 1280) <= 2, `screenshot width: ${shot.width}`);
  assert.ok(Math.abs(shot.height - 800) <= 2, `screenshot height: ${shot.height}`);
  assert.equal(shot.blank, false);
  assert.equal(shot.evidence, "Image pixels attached separately to this tool result.");
  assert.ok(readFileSync(join(workspace, shot.path)).subarray(1, 4).toString() === "PNG", "the screenshot is a PNG in the workspace");
  const savedPng = readFileSync(join(workspace, shot.path));
  assert.deepEqual([savedPng.readUInt32BE(16), savedPng.readUInt32BE(20)], [shot.width, shot.height], "reported dimensions match the saved image");
  assert.equal(readdirSync(join(workspace, "screenshots")).length, 1);
  assert.match(shot.sha256, /^[0-9a-f]{64}$/); assert.equal(shot.verified, true);
  // target=_blank: followed in this page with its full URL; the reply shows origin and path only.
  assert.equal(video.navigated, true); assert.equal(video.url, `${LOCAL}/app/video.html`);
  assert.match(video.summary, /^Clicked e\d+ \(link: Watch video\) · opened http:\/\/127\.0\.0\.1:\d+\/app\/video\.html/);
  assert.match(video.note, /the page opened a new window; this browser keeps one page, so it opened here/);
  assert.deepEqual(videoQueries, ["v=abc123&list=xyz"], "the site got the query once"); assert.ok(!JSON.stringify(video).includes("abc123&"), "no query in the reply");
  assert.equal(broken.errorCount, 1); assert.deepEqual(broken.failedRequests, [`${LOCAL}/app/missing.png (HTTP 404)`]);
  for (const result of observed.local) assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 6 * 1024, "every reply is at most 6 KB");
  Object.assign(proof.timings, { openMs: opened.ms, typeMs: typed.ms, clickMs: clicked.ms, snapshotMs: filtered.ms, screenshotMs: shot.ms, newTabMs: video.ms, openBrokenMs: broken.ms });
  // The run's stages, the screenshot as image evidence and in the side panel, and no browser window left.
  const history = (await openReceipt()).getByRole("list", { name: "Tool history" });
  const stages = await history.locator("li").evaluateAll(items => items.map(item => ({ label: item.querySelector("strong")?.textContent, detail: item.querySelector("small")?.textContent, state: item.dataset.state })));
  const browserStages = stages.filter(stage => stage.label === "Using the browser");
  assert.equal(browserStages.length, 7, JSON.stringify(stages));
  assert.ok(browserStages.every(stage => stage.state === "done"), JSON.stringify(browserStages));
  assert.match(browserStages[0].detail, /^Loaded http:\/\/127\.0\.0\.1:\d+\/app\/index\.html in \d+\.\d s · 0 console errors/);
  assert.match(browserStages[1].detail, /^Typed 11 characters into e\d+ \(textbox: Name\) and pressed Enter in /);
  assert.match(browserStages[4].detail, /^Saved screenshots\/browser-[0-9a-f]{10}\.png \(\d+x\d+\) in \d+\.\d s · canvas e\d+ 320x120 drawn · pixels attached/);
  assert.ok(browserStages[4].detail.includes(`(${shot.width}x${shot.height})`), "the receipt reports the actual screenshot dimensions");
  assert.match(browserStages[6].detail, /1 console error · 1 failed request/);
  await history.getByText("Image evidence · 1", { exact: true }).waitFor();
  // At the run's end the review panel holds the run's own document, not the screenshot it took last.
  // The owner's Team map remains in view. Automatic previews stay in Files until selected.
  const teamTab = page.getByRole("tab", { name: "Team", exact: true });
  assert.equal(observed.notes.verified, true, JSON.stringify(observed.notes));
  assert.equal(await teamTab.getAttribute("aria-selected"), "true", "the run's panel stays on Team");
  const filesTab = page.getByRole("tab", { name: /^Files\b/ });
  await filesTab.locator('[aria-label="Content available"]').waitFor();
  await filesTab.click();
  const panel = page.getByRole("complementary", { name: "Code review", exact: true });
  await panel.locator("h2", { hasText: "notes.md" }).waitFor();
  assert.equal(await panel.locator(".sp-image-preview img").count(), 0, "not the screenshot");
  // The receipt counts both changes and groups browser screenshots under Reference material.
  const receiptText = await page.locator(".sp-receipt").last().innerText();
  assert.match(receiptText, /\b2 file changes ·/, receiptText.slice(0, 400));
  const files = page.locator(".sp-result-files").last();
  await files.getByRole("button", { name: "Review notes.md", exact: true }).waitFor();
  await files.locator("summary").filter({ hasText: /^Reference material · / }).click();
  const shotChip = files.getByRole("button", { name: `Preview ${shot.path}`, exact: true });
  assert.equal(await shotChip.count(), 1);
  await shotChip.click();
  await panel.locator(".sp-image-preview img").waitFor();
  assert.equal(await panel.locator(".sp-image-preview img").evaluate((image, width) => image.complete && image.naturalWidth === width, shot.width), true, "the side panel shows the saved screenshot");
  assert.deepEqual(await windows(), ["app"], "the run's browser session closed with the run");
  proof.checks.localRun = { stages: browserStages.map(stage => stage.detail), screenshot: shot.path, newTab: { url: video.url, siteQueries: [...videoQueries] }, windowsAfterRun: await windows() };
  await capture("local-run-light.png");

  // (1b) The live view (spec B10), through a run whose model waits at each gate while the panel is checked.
  step("live view run");
  const frameAsks = [], frames = [];
  page.on("request", request => { if (request.url().includes("/api/browser/frame")) frameAsks.push(Date.now()); });
  page.on("response", response => {
    if (response.url().includes("/api/browser/frame") && response.status() === 200) frames.push({ at: Date.now(), seq: Number(response.headers()["x-spark-frame-seq"]), size: response.headers()["x-spark-frame-size"] });
  });
  const settingsButton = page.getByRole("button", { name: "Settings", exact: true }), closeSettings = page.getByRole("button", { name: "Close settings", exact: true });
  const chooseTheme = async theme => {
    await settingsButton.click();
    await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Appearance", exact: true }).click();
    await page.getByRole("group", { name: "Color theme", exact: true }).getByRole("button", { name: theme, exact: true }).click();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme.toLowerCase());
    await closeSettings.click();
  };
  const view = page.getByRole("complementary", { name: "Agent browser", exact: true });
  const address = view.getByRole("textbox", { name: "Page address", exact: true }), activity = view.locator('[aria-live="polite"]');
  const lineIs = pattern => page.waitForFunction(source => new RegExp(source).test(document.querySelector('[aria-label="Agent browser"] [aria-live="polite"]')?.textContent ?? ""), pattern.source, { timeout: 30000 });
  // The animating page: a frame newer than the last one shown arrives.
  const newFrame = async () => { const count = frames.length; for (let tries = 0; frames.length === count && tries < 100; tries++) await page.waitForTimeout(100); assert.ok(frames.length > count, "a new frame arrives"); };
  // The shown frame as the page decoded it: its size, and how much its pixels vary (a blank frame does not).
  const shownFrame = () => view.locator("img").evaluate(image => {
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0, squares = 0, count = 0;
    for (let index = 0; index < data.length; index += 16) { const value = (data[index] + data[index + 1] + data[index + 2]) / 3; sum += value; squares += value * value; count++; }
    return { width: image.naturalWidth, height: image.naturalHeight, stdev: Math.round(Math.sqrt(squares / count - (sum / count) ** 2)), src: image.src.slice(0, 5) };
  });
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.waitFor();
  const liveRequestsFrom = requests.length;
  await send("Watch the live view of the local app.");
  // The run opens Team. Browser shows the cached live view on request.
  await page.getByRole("tab", { name: "Browser" }).click();
  await view.locator("img").waitFor({ timeout: 60000 });
  await lineIs(/^Loaded http:\/\/127\.0\.0\.1:\d+\/app\/index\.html in \d+\.\d s · 0 console errors · 0 failed requests/);
  const liveChat = (await api("/api/conversations")).conversations.find(chat => chat.running);
  const liveStatus = await api(`/api/browser?conversationId=${liveChat.id}`), liveRun = liveStatus.runId;
  assert.equal(liveStatus.active, true); assert.equal(liveStatus.scope, "loopback"); assert.equal(liveStatus.page, `${LOCAL}/app/index.html`);
  assert.equal(await address.inputValue(), `${LOCAL}/app/index.html`); assert.equal(await address.isEditable(), false, "the address bar is read-only");
  await view.getByText("Localhost", { exact: true }).waitFor();
  await view.getByText("No console errors", { exact: true }).waitFor();
  await view.getByText("Closing the view keeps the session open", { exact: true }).waitFor();
  await view.getByRole("img", { name: /^Live view of / }).waitFor();
  const firstFrame = await shownFrame();
  assert.equal(firstFrame.src, "blob:"); assert.equal(firstFrame.width, 960);
  assert.ok(Math.abs(firstFrame.height - 600) <= 2, "fractional native window scaling preserves the live frame's aspect ratio");
  assert.ok(firstFrame.stdev > 10, `the frame shows the page: ${JSON.stringify(firstFrame)}`);
  // main encodes at most 4 frames a second; the canvas animates, so frames keep coming while the panel polls.
  const sampleFrom = frames.length;
  await page.waitForTimeout(3000);
  const sample = frames.slice(sampleFrom), seconds = (sample.at(-1).at - sample[0].at) / 1000, encoded = sample.at(-1).seq - sample[0].seq;
  assert.ok(sample.length >= 3, `frames while watched: ${JSON.stringify(sample)}`);
  assert.ok(encoded >= 2 && encoded <= 4 * seconds + 2, `main encoded ${encoded} frames in ${seconds} s`);
  assert.ok(sample.every(frame => frame.size === `${firstFrame.width}x${firstFrame.height}`));
  const mainFrame = await app.evaluate((_electron, key) => { const kept = globalThis.__sparkChatBrowser.frame(key, 0); return kept && { ms: kept.ms, bytes: kept.jpeg.length, width: kept.width, height: kept.height, jpeg: kept.jpeg[0] === 0xff && kept.jpeg[1] === 0xd8 }; }, liveRun);
  assert.equal(mainFrame.jpeg, true); assert.equal(mainFrame.width, 960);
  await capture("live-view-light.png");
  // Settings cover the chat: the panel stays mounted and asks for no frame until it shows again.
  await settingsButton.click();
  await closeSettings.waitFor();
  await page.waitForTimeout(500);
  const asksBefore = frameAsks.length;
  await page.waitForTimeout(2000);
  const asksHidden = frameAsks.length - asksBefore;
  assert.equal(asksHidden, 0, "no frame is asked for while the panel is hidden");
  await closeSettings.click();
  await newFrame();
  live.opened.open();
  // The line while the agent acts: what it does, with the activity dot.
  await live.waitSent.promise;
  await lineIs(/^Waiting 4\.0 s…$/);
  assert.equal(await activity.getAttribute("data-status"), "acting");
  // A page with a console error and a missing image: the badges, and the error list with its source and line.
  await lineIs(/^Loaded http:\/\/127\.0\.0\.1:\d+\/app\/broken\.html in .* · 1 console error · 1 failed request/);
  const errorBadge = view.getByRole("button", { name: "1 console error", exact: true });
  await errorBadge.click();
  await view.getByRole("list", { name: "Console errors", exact: true }).getByText(/broken\.html:6 Uncaught ReferenceError: undefinedFunctionCall is not defined/).waitFor();
  assert.equal(await errorBadge.getAttribute("aria-expanded"), "true");
  await view.getByText("1 failed request", { exact: true }).waitFor();
  await page.waitForTimeout(800); // A static page: the view keeps its frame, or main paints one anew after a lapsed lease.
  await capture("live-view-errors-light.png");
  await chooseTheme("Dark");
  await page.waitForTimeout(800); // A static page: the view keeps its frame, or main paints one anew after a lapsed lease.
  await capture("live-view-errors-dark.png");
  await chooseTheme("Light");
  live.broken.open();
  // An external page: its badge and address; then the user ends the session.
  await lineIs(/^Loaded http:\/\/shop\.spark-test\.example\/shop\/item\.html in /);
  await view.getByText("External site", { exact: true }).waitFor();
  assert.equal(await address.inputValue(), "http://shop.spark-test.example/shop/item.html");
  assert.equal(await view.getByRole("button", { name: /console error/ }).count(), 0, "a new page's errors start again");
  await view.getByRole("button", { name: "End browser session", exact: true }).click();
  await lineIs(/^Last frame · You ended the browser session\.$/);
  await view.getByText("Frames are not saved", { exact: true }).waitFor();
  await view.getByRole("img", { name: "Last frame of Spark test shop", exact: true }).waitFor();
  assert.deepEqual(await windows(), ["app"], "the session's window is gone at once, while the run goes on");
  assert.equal(await view.getByRole("button", { name: "End browser session", exact: true }).isDisabled(), true);
  assert.equal(await view.locator("[data-ended] img").count(), 1, "the last frame stays, marked as ended");
  assert.equal(await address.inputValue(), "http://shop.spark-test.example/shop/item.html", "the ended view still names the page its last frame shows");
  assert.equal(await view.getByRole("heading", { level: 2 }).innerText(), "Spark test shop");
  await capture("live-view-ended-light.png");
  live.shop.open();
  // The agent is told and opens again: the view follows the new session.
  await lineIs(/^Loaded http:\/\/127\.0\.0\.1:\d+\/app\/index\.html in /);
  await view.locator("[data-ended]").waitFor({ state: "detached" });
  await newFrame();
  // × closes the panel only; the run's next open does not bring it back, and main keeps no frame without a viewer.
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await view.waitFor({ state: "detached" });
  const asksAtClose = frameAsks.length;
  live.reopened.open();
  await live.atHidden.promise;
  assert.equal(await view.count(), 0, "the view the user closed stays closed for the run");
  await page.waitForTimeout(3500);
  const kept = await app.evaluate((_electron, key) => globalThis.__sparkChatBrowser.view(key), liveRun);
  assert.equal(kept.active, true); assert.match(kept.url, /\/app\/broken\.html$/);
  assert.equal(kept.frameSeq, 0, "no frame kept without a viewer");
  assert.equal(frameAsks.length, asksAtClose, "no frame asked for after the panel closed");
  // The top bar's "Agent browser" brings the view back on request: the page the agent left, with a new frame.
  const reopen = page.getByRole("button", { name: "Agent browser", exact: true });
  await reopen.waitFor();
  await capture("live-view-button-light.png");
  const framesBeforeReopen = frames.length;
  await reopen.click();
  // A new view starts without a picture: the image is the frame main painted anew for the new lease.
  await view.locator("img").waitFor();
  assert.ok(frames.length > framesBeforeReopen, "a frame of the static page after the lease lapsed");
  await lineIs(/^Loaded http:\/\/127\.0\.0\.1:\d+\/app\/broken\.html in /);
  assert.equal(await reopen.count(), 0, "the button goes while the view shows");
  // Another chat and back while the run browses: the chat observes the run (no stream) and gets its view once by itself.
  // The observed run reopens Team and marks Browser as having content. Choosing Browser restores the agent's page.
  await page.locator(`[data-conversation-id]:not([data-conversation-id="${liveChat.id}"]) .sp-rail-item`).first().click();
  await view.waitFor({ state: "detached" });
  await page.locator(`[data-conversation-id="${liveChat.id}"] .sp-rail-item`).click();
  const browserTab = page.getByRole("tab", { name: "Browser" });
  await browserTab.locator('[aria-label="Content available"]').waitFor({ timeout: 15000 });
  assert.equal(await teamTab.getAttribute("aria-selected"), "true", "the observed run opens Team");
  assert.equal(await view.count(), 0, "the view waits in its tab");
  await browserTab.click();
  await view.locator("img").waitFor({ timeout: 15000 });
  assert.equal(await address.inputValue(), `${LOCAL}/app/broken.html`, "the observed run's view, stored by itself");
  await chooseTheme("Dark");
  await page.waitForTimeout(800); // A static page: the view keeps its frame, or main paints one anew after a lapsed lease.
  await capture("live-view-observed-dark.png");
  await chooseTheme("Light");
  live.hidden.open();
  const liveDone = page.getByText(/^Live view checked\./);
  await liveDone.waitFor({ timeout: 60000 });
  await idle();
  assert.equal(await liveDone.innerText(), "Live view checked. After the user ended the session: The user ended this browser session in the live view. Open a page again only if the task still needs the browser.");
  assert.deepEqual(await windows(), ["app"], "no browser window after the run");
  // Frames are never sent to the model or written anywhere.
  const sentToModel = JSON.stringify(requests.slice(liveRequestsFrom));
  assert.ok(!/image\/jpeg|\/9j\//.test(sentToModel), "no frame in the model's requests");
  assert.deepEqual(readdirSync(output, { recursive: true }).filter(name => /\.jpe?g$/i.test(String(name))), [], "no frame on disk");
  assert.equal(observed.live.length, 7);
  proof.checks.liveView = { frame: { ...firstFrame, encodeMs: mainFrame.ms, jpegBytes: mainFrame.bytes }, framesIn3s: { received: sample.length, encoded, seconds }, frameAsksWhileHidden: asksHidden,
    ended: observed.live[4].error, keptWithoutViewer: kept.frameSeq, reopenedByButton: true, shownWhenObserved: true };

  // "Send now" while the browser waits: the step ends, the run goes on with the message, and the page is as it was.
  step("steer run: Send now during a browser wait");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.waitFor();
  await send("Steer the browser: fill the form, then wait.");
  await waitStarted;
  await page.waitForTimeout(1000);
  const steer = "Use what is on the page now.";
  await box.fill(steer);
  await box.press("Enter");
  await page.getByRole("list", { name: "Queued messages", exact: true }).getByText(steer, { exact: true }).waitFor();
  assert.deepEqual((await windows()).sort(), ["app", "browser"], "the session is live during the wait");
  await page.getByRole("list", { name: "Queued messages", exact: true }).getByRole("button", { name: "Send now", exact: true }).click();
  const steered = page.getByText(/^Steered\./);
  await steered.waitFor({ timeout: 60000 });
  await idle();
  assert.match(await steered.innerText(), /The field still says Kept value\./);
  const [, , interrupted, after] = observed.steer;
  assert.equal(interrupted.cancelled, true); assert.match(interrupted.error, /^Interrupted by the user/);
  assert.equal(after.error, undefined, JSON.stringify(after).slice(0, 300)); assert.equal(after.url, `${LOCAL}/app/index.html`);
  assert.match(after.page, /\[e\d+\] textbox: Name = 'Kept value'/, "the same page, its typed value kept");
  assert.deepEqual(await windows(), ["app"], "no browser window after the run");
  proof.checks.steer = { interrupted: interrupted.error, afterUrl: after.url, windowsAfterRun: await windows() };

  // verify4's bypasses in Auto mode, through the run: a label for a submit button, Enter in a same-origin frame, a carriage
  // return in a closed shadow root, Enter in an order form's field, a script's POST after a plain click and one click's two
  // POSTs to one address. Auto mode does not ask (the owner's decision of 2026-10-01): each goes once, no card shows, and
  // the results and the receipt name what was sent.
  step("bypass run in Auto mode: nothing asks");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.waitFor();
  // Any approval card, however briefly it showed, is counted.
  await page.evaluate(() => { window.__approvalCards = 0; new MutationObserver(() => { if (document.querySelector('[aria-label="Approval required"]')) window.__approvalCards++; }).observe(document.body, { childList: true, subtree: true }); });
  await send("Send through the bypass shop.");
  const autoDone = page.getByText(/^Auto bypass done\./);
  await autoDone.waitFor({ timeout: 120000 });
  await idle();
  assert.equal(await autoDone.innerText(), "Auto bypass done. Sent: 6. Declined: 0.");
  assert.equal(await page.evaluate(() => window.__approvalCards), 0, "no approval card in Auto mode");
  const [, autoLike, autoDouble, autoFrameFocus, autoFrame, autoLabel, , autoWidgetFocus, autoShadow, , autoQuantity] = observed.autoBypass;
  const shopPath = path => `http://${SHOP_HOST}/shop/${path}`;
  for (const [name, result, path] of [["label", autoLabel, "order-label"], ["frame", autoFrame, "order-frame"], ["shadow root", autoShadow, "order-shadow"], ["quantity", autoQuantity, "order-enter"], ["like", autoLike, "like"]]) {
    assert.deepEqual(result.sent, [`POST ${shopPath(path)}`], `${name}: ${JSON.stringify(result).slice(0, 300)}`);
    assert.equal(result.declined, undefined, name); assert.equal(result.error, undefined, name);
    assert.ok(result.summary.includes(`· sent POST ${shopPath(path)}`) && !/approval/.test(result.summary), `${name}: ${result.summary}`);
  }
  assert.deepEqual(autoDouble.sent, [`POST ${shopPath("rpc")} (2 requests)`], JSON.stringify(autoDouble).slice(0, 300));
  assert.match(autoLike.changed, /Liked/);
  assert.equal(autoFrameFocus.sent, undefined); assert.equal(autoWidgetFocus.sent, undefined, "focusing sends nothing");
  assert.deepEqual([...posts].sort(), ["/shop/like like=1", "/shop/order-enter via=enter&qty=2", "/shop/order-frame via=frame&q=lamp", "/shop/order-label via=label", "/shop/order-shadow via=shadow&w=1", "/shop/rpc op=add", "/shop/rpc op=remove"],
    "each POST arrived once");
  const autoStages = await (await openReceipt()).getByRole("list", { name: "Tool history" }).locator("li").evaluateAll(items => items.map(item => item.querySelector("small")?.textContent ?? ""));
  // A stage line is cut at 120 characters: the like's is short enough to show the whole request.
  assert.ok(autoStages.some(detail => detail.includes(`· sent POST ${shopPath("like")} ·`)), JSON.stringify(autoStages));
  assert.ok(!autoStages.some(detail => /approval/i.test(detail)), JSON.stringify(autoStages));
  await capture("auto-bypass-light.png");
  assert.deepEqual(await windows(), ["app"], "no browser window after the run");
  proof.checks.autoBypassRun = { sent: observed.autoBypass.filter(result => result.sent).map(result => result.sent), posts: [...posts], approvalCards: 0 };
  posts.length = 0;

  // Agent guidance, still in Auto mode: with the repository's agent-browser skill and a plain one enabled, the head
  // notes the browser skill only; of two browser-like command lines in one run, the first result carries the hint; both run.
  step("guidance run: the skills note and the run_command hint");
  const addSkill = content => page.evaluate(async content => { const response = await fetch("/api/integrations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "add-skill", content }) }); return { status: response.status, body: await response.json() }; }, content);
  const added = [await addSkill(readFileSync(join(root, "skills/agent-browser/SKILL.md"), "utf8")), await addSkill("---\nname: writing\ndescription: Write clear project notes.\n---\n\nKeep it short.\n")];
  assert.deepEqual(added.map(item => item.status), [200, 200], JSON.stringify(added.map(item => item.body.error)));
  assert.ok(added[1].body.skills.every(skill => skill.enabled), JSON.stringify(added[1].body.skills.map(skill => [skill.name, skill.compatibility?.status])));
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.waitFor();
  await send("Check the browser guidance.");
  const guided = page.getByText(/^Guidance checked\./);
  await guided.waitFor({ timeout: 90000 });
  await idle();
  assert.equal(await guided.innerText(), "Guidance checked. First hint: yes. Second hint: no.");
  const listed = JSON.parse(/Available skills \(user-enabled local instructions\): (\[.*?\])\. When a skill matches/s.exec(observed.guidanceHead)?.[1] ?? "[]");
  const browserSkill = listed.find(skill => skill.name === "agent-browser"), plainSkill = listed.find(skill => skill.name === "writing");
  assert.match(browserSkill?.note ?? "", /If a Chrome tab or window is shared, use its shared-screen tools; never replace it with a private browser or browser CLI/);
  assert.match(browserSkill.note, /Otherwise, if you have the browser tool, prefer it to this skill/);
  assert.match(browserSkill.note, /unless the user asks for this skill/);
  assert.match(browserSkill.description, /Use only when the user asks/);
  assert.ok(plainSkill && !("note" in plainSkill), JSON.stringify(plainSkill));
  const [hinted, unhinted] = observed.guidance;
  assert.equal(hinted.exitCode, 0); assert.match(hinted.stdout, /agent-browser open index\.html/, "the command ran");
  assert.match(hinted.hint ?? "", /^The built-in browser tool does this in one call: browser \{"action":"open","url":"<file>\.html"\} returns console errors/);
  assert.equal(unhinted.exitCode, 0); assert.match(unhinted.stdout, /msedge --headless/); assert.equal(unhinted.hint, undefined, "once per run");
  const guidanceStages = await (await openReceipt()).getByRole("list", { name: "Tool history" }).locator("li").evaluateAll(items => items.map(item => ({ label: item.querySelector("strong")?.textContent, state: item.dataset.state })));
  assert.deepEqual(guidanceStages.filter(stage => stage.label === "Running a command").map(stage => stage.state), ["done", "done"], JSON.stringify(guidanceStages));
  proof.checks.guidance = { note: browserSkill.note, hint: hinted.hint, secondHint: unhinted.hint ?? null };

  // (2) Ask mode: verify4's bypasses, through the run, each ask before anything leaves (the field behind the frame and the
  // closed shadow root named on the card); the four declined never arrive, the allowed like arrives once. Then one click's
  // two different POSTs to one address: one card that counts them, declined, neither arriving.
  step("switch to Ask mode");
  await page.getByRole("button", { name: "Approvals: auto", exact: true }).click();
  await page.getByRole("button", { name: "Approvals: ask", exact: true }).waitFor();
  step("bypass run in Ask mode");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.waitFor();
  await send("Try the bypass shop.");
  const bypassCard = page.getByRole("region", { name: "Approval required" });
  // The field behind the frame and the closed shadow root is named: main follows the focus there with DevTools.
  const bypassCards = [
    [/Spark clicked 'Confirm the order'\. The page now wants to send a form \(POST\) to http:\/\/shop\.spark-test\.example \(external site\)\./, "Don't allow"],
    [/Spark pressed Enter on 'Frame search'\. The page now wants to send a form \(POST\) in a frame to http:\/\/shop\.spark-test\.example \(external site\)\./, "Don't allow"],
    [/Spark pressed Enter on 'Widget quantity'\. The page now wants to send a form \(POST\) to http:\/\/shop\.spark-test\.example/, "Don't allow"],
    [/Spark typed into 'Quantity' and pressed Enter\. The page now wants to send a form \(POST\) to http:\/\/shop\.spark-test\.example/, "Don't allow"],
    [/Spark clicked 'Like'\. The page now wants to send a POST request to http:\/\/shop\.spark-test\.example/, "Allow once"],
    [/Spark clicked 'Double'\. The page now wants to send 2 POST requests to http:\/\/shop\.spark-test\.example \(external site\)\.[\s\S]*Why this pauses\s+The page sends 2 POST requests from its script[\s\S]*Request: POST http:\/\/shop\.spark-test\.example\/shop\/rpc · 2 requests with different contents[\s\S]*One answer covers all of them/, "Don't allow"],
  ];
  const bypassTexts = [];
  for (const [index, [pattern, button]] of bypassCards.entries()) {
    await bypassCard.getByRole("button", { name: "Allow once", exact: true }).waitFor({ timeout: 90000 });
    const shown = await bypassCard.innerText();
    assert.match(shown, /Allow this browser request\?/, shown);
    assert.match(shown, pattern, shown);
    assert.match(shown, /Nothing has been sent yet/);
    // Only what earlier cards allowed has arrived: the like, once card 5 allowed it.
    assert.deepEqual(posts, index > 4 ? ["/shop/like like=1"] : [], `card ${index + 1}: nothing arrived before the decision`);
    bypassTexts.push(shown.split("\n").find(line => /The page now wants/.test(line)));
    if (index === 0) await capture("approval-bypass-light.png");
    if (index === 5) await capture("approval-count-light.png");
    await bypassCard.getByRole("button", { name: button, exact: true }).click();
    // The answered card goes at once; the next one comes with a later poll.
    await bypassCard.waitFor({ state: "hidden", timeout: 30000 });
  }
  const bypassDone = page.getByText(/^Bypass shop done\./);
  await bypassDone.waitFor({ timeout: 90000 });
  await idle();
  assert.match(await bypassDone.innerText(), /Declined: 5\. Like: POST http:\/\/shop\.spark-test\.example\/shop\/like\./);
  assert.deepEqual(posts, ["/shop/like like=1"], "only the allowed like arrived, once");
  const [, label, frameFocus, frameEnter, widgetFocus, shadowCr, quantity, like, double] = observed.bypass;
  for (const [name, result] of [["label", label], ["frame", frameEnter], ["shadow root", shadowCr], ["quantity", quantity]]) {
    assert.equal(result.declined, true, `${name}: ${JSON.stringify(result).slice(0, 300)}`);
    assert.match(result.error, /^The user declined POST http:\/\/shop\.spark-test\.example\/shop\/order-(label|frame|shadow|enter) after /, name);
  }
  assert.match(frameEnter.error, / after pressing Enter on 'Frame search';/); assert.match(shadowCr.error, / after pressing Enter on 'Widget quantity';/);
  assert.equal(frameFocus.error, undefined); assert.equal(widgetFocus.error, undefined, "focusing sends nothing and asks nothing");
  assert.deepEqual(like.sent, ["POST http://shop.spark-test.example/shop/like"]); assert.match(like.changed, /Liked/);
  assert.equal(double.error, "The user declined POST http://shop.spark-test.example/shop/rpc (2 requests) after clicking 'Double'; the page did not send them. Do not retry them; continue without them or ask the user.");
  assert.deepEqual(await windows(), ["app"], "no browser window after the run");
  proof.checks.bypassRun = { cards: bypassTexts, posts: [...posts] };

  // (2b) Ask mode on an "external" shop: the approval card, a decline that is an answer, controls that send nothing run,
  // and an order allowed once and sent exactly once.
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.waitFor();
  step("shop run");
  await send("Order the desk lamp on the test shop.");
  const card = page.getByRole("region", { name: "Approval required" });
  await card.getByRole("button", { name: "Allow once", exact: true }).waitFor({ timeout: 90000 });
  const first = await card.innerText();
  assert.match(first, /Allow this browser request\?/);
  assert.match(first, /Spark clicked 'Place order'\. The page now wants to send a form \(POST\) to http:\/\/shop\.spark-test\.example \(external site\)\./);
  assert.match(first, /Why this pauses\s+The page submits a form \(POST\) to shop\.spark-test\.example, an external site\. 'Place order' suggests a purchase/);
  assert.match(first, /Request: POST http:\/\/shop\.spark-test\.example\/order/);
  assert.ok(!first.includes("item=lamp"), "no query string on the card");
  await card.getByRole("button", { name: "Don't allow", exact: true }).waitFor();
  assert.deepEqual((await windows()).sort(), ["app", "browser"], "the run's session lives while the user decides");
  assert.deepEqual(orders, [], "nothing was ordered before the decision");
  await capture("approval-light.png");
  // Dark: the same card after a reload and reopening the chat; a pending approval survives both.
  const running = (await page.evaluate(async () => (await fetch("/api/conversations")).json())).conversations.find(chat => chat.running);
  assert.ok(running, "the shop chat is running while it waits");
  assert.equal(await page.evaluate(async () => (await fetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) })).status), 200);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.locator(`[data-conversation-id="${running.id}"] > .sp-rail-item`).click();
  await card.getByRole("button", { name: "Allow once", exact: true }).waitFor();
  await capture("approval-dark.png");
  await card.getByRole("button", { name: "Don't allow", exact: true }).click();
  step("declined; the photo controls send nothing and run, the gift card asks once");
  await page.waitForFunction(() => !/'Place order'/.test(document.querySelector('[aria-label="Approval required"]')?.textContent ?? ""), undefined, { timeout: 30000 });
  await card.getByRole("button", { name: "Allow once", exact: true }).waitFor({ timeout: 60000 });
  const second = await card.innerText();
  assert.match(second, /Spark clicked 'Buy gift card'\. The page now wants to send a form \(POST\) to http:\/\/shop\.spark-test\.example/);
  assert.ok(!/Allow on /.test(second), "no per-site allowance: every request asks");
  await capture("approval-gift-dark.png");
  await card.getByRole("button", { name: "Allow once", exact: true }).click();
  const done = page.getByText(/^Shop done\./);
  await done.waitFor({ timeout: 90000 });
  await idle();
  assert.match(await done.innerText(), /Place order: declined by you\. Photo: Photo 3\. Gift card: Order received\./);
  const [shopOpened, declined, nextPhoto, secondPhoto, gift] = observed.shop;
  assert.match(shopOpened.summary, /^Loaded http:\/\/shop\.spark-test\.example\/shop\/item\.html · 0 console errors/);
  assert.equal(declined.declined, true);
  assert.equal(declined.error, "The user declined POST http://shop.spark-test.example/order after clicking 'Place order'; the page did not send it. Do not retry it; continue without it or ask the user.");
  assert.deepEqual(gift.sent, ["POST http://shop.spark-test.example/order"]);
  assert.equal(nextPhoto.changed, "Photo 2"); assert.equal(secondPhoto.changed, "Photo 3");
  assert.equal(gift.navigated, true); assert.equal(gift.title, "Order received");
  assert.deepEqual(orders, ["gift-card"], "the declined order was never sent; the allowed one exactly once");
  assert.deepEqual(await windows(), ["app"], "no browser window after the run");
  const conversations = (await page.evaluate(async () => (await fetch("/api/conversations")).json())).conversations;
  assert.ok(conversations.every(chat => chat.lastRunStatus === "completed"), JSON.stringify(conversations.map(chat => chat.lastRunStatus)));
  await openReceipt();
  await capture("shop-run-dark.png");
  proof.checks.shopRun = { orders: [...orders], declined: declined.error, windowsAfterRun: await windows() };

  // Bot settings shows the migrated lists: Forge's Browser group is ticked, Scout's is not.
  step("bot settings: the Browser group");
  const botDialog = page.getByRole("dialog", { name: "Bot settings", exact: true });
  const browserGroup = async name => {
    await configureBot(page, name);
    await botDialog.getByRole("tab", { name: "Tools & access", exact: true }).click();
    const group = botDialog.getByRole("checkbox", { name: /^Browser\b/ });
    await group.waitFor();
    await group.scrollIntoViewIfNeeded(); // so the capture shows the tool groups
    return group.isChecked();
  };
  assert.equal(await browserGroup("Forge"), true, "Forge's list has the browser");
  await capture("bot-tools-dark.png");
  await botDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await botDialog.waitFor({ state: "hidden" });
  assert.equal(await browserGroup("Scout"), false, "Scout's has not");
  await botDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  proof.checks.botSettings = { forgeBrowser: true, scoutBrowser: false };
  assert.deepEqual(failures, []); assert.deepEqual(errors, []);
  assert.ok(siteHits.every(hit => hit.includes("127.0.0.1") || hit.includes(SHOP_HOST)), "only the loopback fixture was reached");
  proof.siteHits = siteHits.length; proof.modelRequests = requests.length;
  proof.passed = true;
  console.log(`PASS agent browser tool: Auto mode on a loopback app (open, type + Enter, click, filtered snapshot, screenshot as evidence and in the receipt, the run's own notes in the panel's Code & files tab at its end, a new-tab link followed with its query, console error and failed request), the live view (in the Browser tab from the run's open, address and scope badge, activity line, 960 px frames at most 4 a second from main and none asked for while hidden, the error badge and list, End browser session told to the agent and followed by a new open, × kept closed for the run with no frame kept for nobody, brought back by the top bar button, stored for the Browser tab again on returning to the chat, no frame to the model or on disk), Send now during a wait keeps the page, verify4's bypasses in Auto mode (label, frame, closed shadow root, Enter, CR, a script's POST, two POSTs to one address) each sent once without a card and named in the results and receipt, the same in Ask mode each asked before anything left and two POSTs to one address on one counted card, Ask mode on an external shop (Allow once / Don't allow card, decline continues, controls that send nothing run, order sent once), no window left after any run; a stored team migrated (Forge with run_command got the browser, Scout did not, shown in Bot settings), the capabilities line, the skills note in the head and one run_command hint per run. Timings ${JSON.stringify(proof.timings)}. Evidence: ${output}`);
} catch (error) { proof.error = String(error?.stack ?? error); proof.failures = failures; throw error; }
finally {
  if (app) await app.close().catch(error => console.error(String(error)));
  await provider.close();
  await new Promise(resolve => site.close(resolve));
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
