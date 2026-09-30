import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The built-in browser's main-process sessions (electron/browser-sessions.js),
 * driven at the bridge level through the actual electron/main.js and the built
 * standalone server: refs, typing, clicks, WebGL with a CDN module, console
 * errors, the request policy, native-dialog guards, timeouts, stale refs, back,
 * scroll, wait, screenshots, session limits, and the lifecycle (closing the main
 * window or quitting with a live session, the folder picker's parent).
 *
 * Isolated profile, workspace and loopback fixtures only; "external" hosts are
 * Chromium --host-resolver-rules names mapped to a loopback fixture, so nothing
 * leaves this machine. Captures: the app window and the agent browser's own
 * offscreen page, both through webContents.capturePage().
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-browser.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, ".env.local")), false, "Do not load developer provider config");
const output = join(root, "tests/.tmp", `ui-browser-${Date.now()}`);
const workspace = join(output, "workspace"), outside = join(output, "outside");
mkdirSync(workspace, { recursive: true }); mkdirSync(outside);
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || ".next-check", AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  TYPESAFE_ENABLED: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLAMA_PORT: "18093", LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
const profileEnv = name => ({ ...env, SPARK_CHAT_PROFILE: join(output, name), SPARK_CHAT_DB: join(output, name, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(output, name, "config.env"), SPARK_AGENT_HOME: join(output, name, "agent") });

// Fixture servers: a site that plays the CDN, an external site and a loopback dev server, and a receiver that must never be reached.
let received = 0;
const receiver = createServer((_request, response) => { received++; response.end("receiver"); });
const siteHits = [];
const site = createServer((request, response) => {
  siteHits.push(`${request.headers.host?.split(":")[0]}${request.url}`);
  const send = (type, body, status = 200) => response.writeHead(status, { "content-type": type, "access-control-allow-origin": "*" }).end(body);
  const path = request.url.split("?")[0];
  if (path === "/three.module.js") return send("text/javascript", `export const REVISION = "fixture";
export function start(canvas) {
  const gl = canvas.getContext("webgl");
  const frame = time => {
    gl.disable(gl.SCISSOR_TEST); gl.clearColor(0.05, 0.1, 0.3, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.floor((Math.sin(time / 150) + 1) * 0.5 * (canvas.width - 120)), 140, 120, 120);
    gl.clearColor(1, 0.6, 0.1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}`);
  if (path === "/ext/page.html") return send("text/html", `<!doctype html><title>External</title><p>External page</p><a href="http://127.0.0.1:${receiver.address().port}/nav">Go local</a><script>
fetch("http://127.0.0.1:${receiver.address().port}/probe").catch(() => {});
fetch("http://localhost:${receiver.address().port}/probe2").catch(() => {});
new Image().src = "http://192.168.77.1/x.png";
</script>`);
  if (path === "/ext/redirect") return response.writeHead(302, { location: `http://127.0.0.1:${receiver.address().port}/redirected?token=never-shown` }).end();
  if (path === "/loop/a.html") return send("text/html", '<!doctype html><title>Loop A</title><a href="/loop/b.html">To B</a>');
  if (path === "/loop/b.html") return send("text/html", "<!doctype html><title>Loop B</title><p>Page B</p>");
  send("text/plain", "missing", 404);
});
await new Promise(resolve => receiver.listen(0, "127.0.0.1", resolve));
await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
const sitePort = site.address().port, receiverPort = receiver.address().port;
const hostRules = `MAP cdn.spark-test.example 127.0.0.1:${sitePort}, MAP ext.spark-test.example 127.0.0.1:${sitePort}`;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron'); app.commandLine.appendSwitch('host-resolver-rules', ${JSON.stringify(hostRules)}); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);

// Workspace fixtures.
const write = (name, html) => writeFileSync(join(workspace, name), html);
write("form.html", `<!doctype html><html><head><title>Form fixture</title></head><body>
<h1>Spark form</h1>
<form id="f" action="/submit" method="post">
  <label for="name">Name</label> <input id="name" name="name">
  <label for="pw">Password</label> <input id="pw" name="password" type="password">
  <label for="size">Size</label> <select id="size"><option>Small</option><option>Large</option></select>
  <input id="agree" type="checkbox"> <label for="agree">Notify me</label>
  <button id="save">Save</button>
</form>
<p id="status">Nothing saved</p>
<button id="next" type="button">Next</button>
<a id="second" href="second.html">Second page</a>
<label for="upload">Attachment</label> <input id="upload" type="file">
<button id="pick" type="button">Choose file via script</button>
<button id="popup" type="button">Open popup</button>
<button id="alert" type="button">Alert</button>
<a id="mail" href="mailto:someone@example.com?subject=hi">Mail us</a>
<button id="print" type="button">Print</button>
<p id="guards"></p>
<iframe id="blank" title="blank frame" width="10" height="10"></iframe>
<script>
  const form = document.getElementById("f"), status = document.getElementById("status");
  form.addEventListener("submit", event => { event.preventDefault(); status.textContent = "Saved: " + document.getElementById("name").value; });
  document.getElementById("next").onclick = () => { const step = document.createElement("p"); step.textContent = "Step 2"; document.body.append(step); };
  document.getElementById("pick").onclick = () => document.getElementById("upload").click();
  document.getElementById("popup").onclick = () => window.open("https://example.com/popup");
  document.getElementById("alert").onclick = () => { alert("hello"); document.title = "after alert"; };
  document.getElementById("print").onclick = () => { print(); status.textContent = "printed"; };
  const native = fn => typeof fn === "function" && /\\[native code\\]/.test(Function.prototype.toString.call(fn));
  const inner = document.getElementById("blank").contentWindow;
  document.getElementById("guards").textContent = "print:" + (native(window.print) ? "native" : "patched") + " framePrint:" + (native(inner.print) ? "native" : "patched")
    + " picker:" + ("showOpenFilePicker" in window ? typeof window.showOpenFilePicker : "absent") + " framePicker:" + ("showOpenFilePicker" in inner ? typeof inner.showOpenFilePicker : "absent")
    + " eyedropper:" + ("EyeDropper" in window ? typeof window.EyeDropper : "absent") + " share:" + ("share" in navigator ? typeof navigator.share : "absent")
    + " agent:" + (/Electron|spark-chat/i.test(navigator.userAgent) ? "app" : "chrome");
</script></body></html>`);
// A relative module script: Electron loads it from file://, Chrome and Edge refuse it.
write("module.html", '<!doctype html><title>Module</title><p id="out">waiting</p><script type="module" src="./mod.js"></script>');
write("mod.js", 'document.getElementById("out").textContent = "module ran";');
write("second.html", '<!doctype html><title>Second</title><h1>Second page</h1><a href="form.html">Back to form</a>');
write("planet.html", `<!doctype html><html><head><title>Planet</title><style>html,body{margin:0;height:100%;background:#000}canvas{display:block;width:100vw;height:100vh}</style></head><body>
<canvas id="scene" width="640" height="400"></canvas>
<script type="importmap">{"imports":{"three":"http://cdn.spark-test.example/three.module.js"}}</script>
<script type="module">import { start } from "three"; start(document.getElementById("scene"));</script></body></html>`);
write("broken.html", `<!doctype html><title>Broken</title>
<p>Broken page</p>
<script>
function draw() {
  undefinedFunctionCall();
}
draw();
</script>`);
writeFileSync(join(outside, "secret.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMioAAAAASUVORK5CYII=", "base64"));
writeFileSync(join(outside, "secret.html"), "<p>outside</p>");
symlinkSync(outside, join(workspace, "link"), "junction");
write("busy.html", "<!doctype html><title>Busy</title><script>while (true) {}</script>");
write("long.html", '<!doctype html><title>Long</title><p>Top of long page</p><div style="height:3000px"></div><button id="far">Far button</button><div style="height:2000px"></div>');
write("late.html", '<!doctype html><title>Late</title><p id="s">Loading</p><script>setTimeout(() => { document.getElementById("s").textContent = "Ready now"; }, 500);</script>');
const fileUrl = name => pathToFileURL(join(workspace, name)).href;

const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { application: "electron/main.js", buildDirectory: env.SPARK_BUILD_DIR, hostRules, internetRequests: false, providerRequests: false, timings: {}, checks: {}, passed: false };
let app;
const launch = async profile => {
  const launched = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], env: profileEnv(profile), timeout: 60000 });
  // Playwright attaches to every webContents, the agent's offscreen pages too, and would try to dismiss an
  // alert() that disableDialogs already answered ("No dialog is showing"). A listener makes it leave dialogs alone.
  const ignoreDialogs = target => target.on("dialog", () => {});
  launched.context().on("page", ignoreDialogs);
  launched.context().pages().forEach(ignoreDialogs);
  const page = await launched.firstWindow();
  page.setDefaultTimeout(30000);
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  return { launched, page, origin: new URL(page.url()).origin };
};
const exited = (launched, ms = 30000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`the app did not exit within ${ms / 1000} s`)), ms);
  launched.process().once("exit", code => { clearTimeout(timer); resolve(code); });
});
// Progress markers: a check that stops somewhere says where.
const t0 = Date.now();
const step = label => console.log(`[ui-browser ${((Date.now() - t0) / 1000).toFixed(1)} s] ${label}`);
const bounded = (promise, ms, label) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer)); };
// The bridge, as the server will call it; a screenshot's PNG comes back as base64 through Playwright.
const act = request => { step(`${request.session} ${request.action}${request.ref ? ` ${request.ref}` : ""}${request.url ? ` ${request.url.replace(/^file:.*\//, "")}` : ""}`); return bounded(app.evaluate(async (_electron, request) => {
  const reply = await globalThis.__sparkChatBrowser.act(request);
  return { ...reply, png: reply.png ? reply.png.toString("base64") : undefined };
}, request), 60000, `browser ${request.action}`); };
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ offscreen: window.webContents.isOffscreen(), destroyed: window.isDestroyed() })));
const refOf = (reply, name) => { const found = reply.page?.elements.find(item => item.name === name); assert.ok(found, `element ${name} in ${JSON.stringify(reply.page?.elements.map(item => item.name))}`); return found.ref; };
const count = (text, part) => text.split(part).length - 1;
const ok = (reply, label) => { assert.ok(!reply.error, `${label}: ${reply.error}`); return reply; };

try {
  step("launch");
  const first = await launch("profile");
  app = first.launched;
  const { page, origin } = first;
  const pageErrors = []; page.on("pageerror", error => pageErrors.push(error.message));
  assert.equal(await app.evaluate(() => globalThis.__sparkChatBrowser?.version), 1, "main installs bridge version 1");
  const base = { root: workspace, blockedOrigins: [origin] };

  // (a) A form: refs, typing plus Enter, a select, a checkbox, a masked password, clicks and their delta.
  let reply = ok(await act({ session: "s1", action: "open", url: fileUrl("form.html"), ...base }), "open form");
  proof.timings.openFileMs = reply.ms;
  assert.equal(reply.navigated, true); assert.equal(reply.page.viewport.width, 1280); assert.equal(reply.page.viewport.height, 800);
  assert.ok(reply.page.elements.every(item => /^e\d+$/.test(item.ref)), "refs look like e12");
  const refs = Object.fromEntries(["Name", "Password", "Size", "Notify me", "Next", "Second page", "Attachment", "Choose file via script", "Open popup", "Alert", "Mail us", "Print"].map(name => [name, refOf(reply, name)]));
  const guards = /print:(\w+) framePrint:(\w+) picker:(\w+) framePicker:(\w+) eyedropper:(\w+) share:(\w+) agent:(\w+)/.exec(reply.page.text);
  assert.ok(guards, reply.page.text);
  proof.checks.nativeDialogGuards = guards[0];
  assert.equal(guards[7], "chrome", "the user agent names neither Electron nor the app");
  assert.equal(guards[1], "patched", "window.print never reaches the native print dialog");
  assert.equal(guards[2], "patched", "print is patched in an about:blank iframe too");
  // Absent, not merely undefined: feature detection with "in" must not find them.
  assert.equal(guards[3], "absent", "no File System Access picker");
  assert.equal(guards[4], "absent", "no File System Access picker in an iframe");
  assert.equal(guards[5], "absent", "no EyeDropper");
  assert.equal(guards[6], "absent", "no share sheet");
  const snap = ok(await act({ session: "s1", action: "snapshot" }), "snapshot");
  proof.timings.snapshotMs = snap.ms;
  reply = ok(await act({ session: "s1", action: "type", ref: refs.Name, text: "Spark check", key: "Enter" }), "type name");
  assert.match(reply.page.text, /Saved: Spark check/, "insertText and Enter submitted the form");
  assert.equal(reply.element.name, "Name"); assert.equal(reply.element.form.method, "post"); assert.equal(reply.element.submits, true);
  reply = ok(await act({ session: "s1", action: "type", ref: refs.Password, text: "hunter2" }), "type password");
  assert.equal(reply.page.elements.find(item => item.ref === refs.Password).value, "(7 characters hidden)");
  assert.ok(!JSON.stringify(reply).includes("hunter2"), "a typed password never comes back");
  reply = ok(await act({ session: "s1", action: "type", ref: refs.Size, text: "large" }), "choose option");
  assert.equal(reply.page.elements.find(item => item.ref === refs.Size).value, "Large");
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Notify me"] }), "click checkbox label");
  assert.equal(reply.page.elements.find(item => item.name === "Notify me" && item.role === "checkbox")?.checked, true);
  reply = ok(await act({ session: "s1", action: "click", ref: refs.Next }), "click next");
  assert.equal(count(reply.page.text, "Step 2"), 1);
  // The approval flow: inspect describes without acting; a changed fingerprint acts on nothing.
  const inspected = ok(await act({ session: "s1", action: "click", ref: refs.Next, phase: "inspect" }), "inspect");
  assert.equal(inspected.element.name, "Next"); assert.match(inspected.fingerprint, /^[0-9a-f]{32}$/);
  assert.equal(count((await act({ session: "s1", action: "snapshot" })).page.text, "Step 2"), 1, "inspect clicked nothing");
  reply = await act({ session: "s1", action: "click", ref: refs.Next, expect: "0".repeat(32) });
  assert.equal(reply.error, "the element changed after approval; nothing was clicked");
  reply = ok(await act({ session: "s1", action: "click", ref: refs.Next, expect: inspected.fingerprint }), "click with fingerprint");
  assert.equal(count(reply.page.text, "Step 2"), 2);
  // Nothing native: file inputs, a script-opened file chooser, popups, alert, mailto, print, clipboard.
  const windowsBefore = (await windows()).length;
  reply = await act({ session: "s1", action: "click", ref: refs.Attachment });
  assert.match(reply.error, /is a file input; uploads are out of scope/);
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Choose file via script"] }), "script file chooser");
  assert.ok(reply.blocked.some(item => item.reason === "file chooser" && item.url === "form.html"), JSON.stringify(reply.blocked));
  assert.equal((await windows()).length, windowsBefore, "no dialog window");
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Open popup"] }), "popup");
  assert.ok(reply.blocked.some(item => item.url === "https://example.com/popup" && item.reason === "popup"), JSON.stringify(reply.blocked));
  reply = ok(await act({ session: "s1", action: "click", ref: refs.Alert }), "alert");
  assert.equal(reply.title, "after alert", "alert() returned at once");
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Mail us"] }), "mailto");
  assert.ok(reply.blocked.some(item => item.url.startsWith("mailto:someone@example.com") && /mailto URL|external app/.test(item.reason)), JSON.stringify(reply.blocked));
  assert.ok(!JSON.stringify(reply.blocked).includes("subject=hi"), "no query strings in records");
  reply = ok(await act({ session: "s1", action: "click", ref: refs.Print }), "print");
  assert.match(reply.page.text, /printed/, "print() returned at once");
  assert.match((await act({ session: "s1", action: "press", key: "Control+V" })).error, /clipboard shortcuts are not available/);
  ok(await act({ session: "s1", action: "press", key: "Tab" }), "press Tab");
  proof.checks.form = { refs: Object.keys(refs).length, blocked: reply.blocked };
  // A stale ref after navigation, then back.
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Second page"] }), "follow link");
  assert.equal(reply.navigated, true); assert.match(reply.url, /second\.html$/); assert.match(reply.page.text, /Second page/);
  reply = await act({ session: "s1", action: "click", ref: refs.Next });
  assert.equal(reply.error, `ref ${refs.Next} is not on the current page; take a snapshot`);
  reply = ok(await act({ session: "s1", action: "back" }), "back");
  assert.equal(reply.navigated, true); assert.match(reply.url, /form\.html$/);

  // WebGL with "three" from the mapped CDN: drawn, animating, no errors; then a screenshot of the agent's own page.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("planet.html"), ...base }), "open planet");
  proof.timings.openCanvasMs = reply.ms;
  assert.ok(siteHits.includes("cdn.spark-test.example/three.module.js"), `the CDN module came from the fixture: ${siteHits}`);
  const canvas = reply.canvases?.[0];
  assert.ok(canvas && canvas.visible && canvas.blank === false && canvas.changed === true, JSON.stringify(reply.canvases));
  assert.deepEqual(reply.console.filter(item => item.level === "error"), []); assert.deepEqual(reply.failed, []);
  const shot = ok(await act({ session: "s1", action: "screenshot" }), "screenshot");
  proof.timings.screenshotMs = shot.ms;
  const png = Buffer.from(shot.png, "base64");
  assert.equal(png.subarray(1, 4).toString(), "PNG"); assert.equal(png.readUInt32BE(16), 1280); assert.equal(png.readUInt32BE(20), 800);
  assert.equal(shot.width, 1280); assert.equal(shot.height, 800); assert.equal(shot.blank, false); assert.equal(shot.canvases[0].blank, false);
  writeFileSync(join(output, "agent-planet.png"), png);
  proof.checks.webgl = { canvas, screenshot: { width: shot.width, height: shot.height, blank: shot.blank, canvases: shot.canvases } };

  // A console error with its source and line.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("broken.html"), ...base }), "open broken");
  const thrown = reply.console.find(item => item.level === "error" && item.text.includes("undefinedFunctionCall"));
  assert.ok(thrown && thrown.source === "broken.html" && thrown.line === 5, JSON.stringify(reply.console));

  // Files outside the workspace (a path and a junction) and the app itself stay out of reach of a workspace page.
  write("escape.html", `<!doctype html><title>Escape</title><img src="${pathToFileURL(join(outside, "secret.png")).href}"><img src="link/secret.png"><iframe src="${pathToFileURL(join(outside, "secret.html")).href}"></iframe><script>fetch(${JSON.stringify(`${origin}/api/conversations`)}).catch(() => {});</script>`);
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("escape.html"), ...base }), "open escape");
  const reasons = reply.blocked.map(item => `${item.url} (${item.reason})`);
  for (const expected of [`${join(outside, "secret.png")} (outside workspace)`, "link/secret.png (outside workspace)", `${join(outside, "secret.html")} (outside workspace)`, `${origin}/api/conversations (app or model server)`]) {
    assert.ok(reasons.includes(expected), `${expected} in ${JSON.stringify(reasons)}`);
  }
  proof.checks.escape = reasons;
  reply = await act({ session: "s1", action: "open", url: `${origin}/`, ...base });
  assert.equal(reply.error, `blocked: ${origin}/ (app or model server)`);

  // An external page cannot reach loopback or private addresses, not even through a redirect.
  reply = ok(await act({ session: "s-ext", action: "open", url: "http://127.0.0.1:" + sitePort + "/loop/a.html", ...base }), "open loopback page");
  reply = ok(await act({ session: "s-ext", action: "open", url: "http://ext.spark-test.example/ext/page.html", ...base }), "open external page");
  const privateNetwork = reply.blocked.filter(item => item.reason === "private-network").map(item => item.url);
  for (const expected of [`http://127.0.0.1:${receiverPort}/probe`, `http://localhost:${receiverPort}/probe2`, "http://192.168.77.1/x.png"]) assert.ok(privateNetwork.includes(expected), `${expected} in ${JSON.stringify(reply.blocked)}`);
  // A link on the external page that leads to loopback: the page's own navigation is refused.
  reply = ok(await act({ session: "s-ext", action: "click", ref: refOf(reply, "Go local") }), "click a loopback link on an external page");
  assert.equal(reply.navigated, false); assert.match(reply.url, /ext\.spark-test\.example\/ext\/page\.html$/);
  assert.ok(reply.blocked.some(item => item.url === `http://127.0.0.1:${receiverPort}/nav` && item.reason === "private-network"), JSON.stringify(reply.blocked));
  reply = ok(await act({ session: "s-ext", action: "back" }), "back to the loopback page");
  assert.match(reply.url, /\/loop\/a\.html$/, "the server's own back is not a private-network request");
  reply = await act({ session: "s-ext", action: "open", url: "http://ext.spark-test.example/ext/redirect", ...base });
  assert.equal(reply.error, `blocked: http://127.0.0.1:${receiverPort}/redirected (private-network)`);
  assert.equal(received, 0, "the loopback receiver was never reached");
  proof.checks.privateNetwork = { blocked: privateNetwork, redirect: reply.error, received };

  // A loopback dev server: follow a link and come back.
  reply = ok(await act({ session: "s-loop", action: "open", url: `http://127.0.0.1:${sitePort}/loop/a.html`, ...base }), "open loop a");
  reply = ok(await act({ session: "s-loop", action: "click", ref: refOf(reply, "To B") }), "click to b");
  assert.equal(reply.navigated, true); assert.match(reply.url, /\/loop\/b\.html$/);
  reply = ok(await act({ session: "s-loop", action: "back" }), "back to a");
  assert.match(reply.url, /\/loop\/a\.html$/);

  // Scroll by wheel and to a ref; wait for text that comes and text that never does.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("long.html"), ...base }), "open long");
  reply = ok(await act({ session: "s1", action: "scroll", amount: 1200 }), "wheel");
  assert.ok(reply.page.scroll.y >= 1000, `scrolled to ${reply.page.scroll.y}`);
  const far = reply.page.elements.find(item => item.name === "Far button")?.ref ?? refOf(ok(await act({ session: "s1", action: "snapshot", filter: "far" }), "filter"), "Far button");
  reply = ok(await act({ session: "s1", action: "scroll", ref: far }), "scroll to ref");
  assert.equal(reply.page.elements.find(item => item.ref === far)?.inViewport, true);
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("late.html"), ...base }), "open late");
  reply = ok(await act({ session: "s1", action: "wait", text: "ready now", ms: 5000 }), "wait for text");
  assert.equal(reply.found, true); assert.match(reply.page.text, /Ready now/);
  reply = await act({ session: "s1", action: "wait", text: "Never", ms: 600 });
  assert.equal(reply.found, false); assert.equal(reply.error, "'Never' did not appear within 0.6 s");
  // A relative module script on a workspace page carries the fidelity flag for the server's note.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("module.html"), ...base }), "open module page");
  assert.match(reply.page.text, /module ran/); assert.deepEqual(reply.fidelity, { moduleFromFile: true, fetchFromFile: false });
  assert.equal((await act({ session: "s1", action: "open", url: fileUrl("second.html"), ...base })).fidelity, undefined);

  // Stop during wait: the call rejects with the stop reason at once and the window is destroyed.
  const offscreenBefore = (await windows()).filter(item => item.offscreen).length;
  step("s1 wait, stopped after 300 ms");
  const stopped = await bounded(app.evaluate(async () => {
    const controller = new AbortController(), started = Date.now();
    setTimeout(() => controller.abort(new Error("intentional stop")), 300);
    try { await globalThis.__sparkChatBrowser.act({ session: "s1", action: "wait", ms: 8000 }, controller.signal); return { message: "not stopped" }; }
    catch (error) { return { message: error.message, ms: Date.now() - started }; }
  }), 30000, "stop during wait");
  assert.equal(stopped.message, "intentional stop"); assert.ok(stopped.ms < 2000, `stopped after ${stopped.ms} ms`);
  assert.equal((await windows()).filter(item => item.offscreen).length, offscreenBefore - 1, "the stopped session's window is gone");
  assert.equal((await act({ session: "s1", action: "snapshot" })).error, "The browser session was closed (stopped); open the page again.");
  proof.checks.stopDuringWait = stopped;

  // A busy page times out and loses its window; the next open starts a fresh session.
  reply = await act({ session: "s-busy", action: "open", url: fileUrl("busy.html"), timeoutMs: 3000, ...base });
  assert.match(reply.error, /^open timed out after 3 s; the page stopped responding, so its window was closed\. Open it again\.$/);
  reply = await act({ session: "s-busy", action: "snapshot" });
  assert.equal(reply.error, "The browser session was closed (the page stopped responding); open the page again.");
  ok(await act({ session: "s-busy", action: "open", url: fileUrl("second.html"), ...base }), "reopen after a hang");

  // At most three live sessions: the least recently used one closes.
  await app.evaluate(() => globalThis.__sparkChatBrowser.closeAll());
  assert.deepEqual(await windows(), [{ offscreen: false, destroyed: false }], "closeAll leaves only the app window");
  for (const key of ["a1", "a2", "a3", "a4"]) ok(await act({ session: key, action: "open", url: fileUrl("second.html"), ...base }), `open ${key}`);
  assert.equal((await windows()).filter(item => item.offscreen).length, 3);
  assert.equal((await act({ session: "a1", action: "snapshot" })).error, "The browser session was closed (closed to make room for another browser session); open the page again.");
  assert.equal((await act({ session: "a2", action: "close" })).notes[0], "The browser session is closed.");
  assert.equal((await windows()).filter(item => item.offscreen).length, 2);

  // (c) The folder picker's parent is the app window even while agent browser windows exist.
  const picker = await app.evaluate(async ({ dialog, BrowserWindow }) => {
    const original = dialog.showOpenDialog;
    let parent = null;
    dialog.showOpenDialog = async (...args) => { parent = args.length > 1 ? args[0] : null; return { canceled: true, filePaths: [] }; };
    try { await globalThis.__sparkChatPickFolder(process.cwd()); } finally { dialog.showOpenDialog = original; }
    const app = BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen());
    return { parentIsApp: parent === app, parentOffscreen: parent ? parent.webContents.isOffscreen() : null, firstWindowOffscreen: BrowserWindow.getAllWindows()[0].webContents.isOffscreen() };
  });
  assert.equal(picker.parentIsApp, true, JSON.stringify(picker)); assert.equal(picker.parentOffscreen, false);
  proof.checks.folderPicker = picker;

  // (d) The app window itself, captured on its own.
  const appPng = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen()).webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "app.png"), Buffer.from(appPng, "base64"));
  assert.deepEqual(pageErrors, []);

  step("close the main window with a live session");
  // (c) Closing the main window with a live session quits the app.
  const liveWindows = (await windows()).length;
  assert.ok(liveWindows >= 2, "a live session is open");
  const gone = exited(app);
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen()).close(); }).catch(() => { /* The app is going away. */ });
  proof.checks.closeMainWindowExitCode = await gone;
  app = null;

  step("quit with a live session");
  // (c) Quitting with a live session exits too.
  const second = await launch("profile-quit");
  app = second.launched;
  ok(await act({ session: "q1", action: "open", url: fileUrl("planet.html"), root: workspace, blockedOrigins: [second.origin] }), "open before quit");
  const quit = exited(app);
  await app.evaluate(({ app: electronApp }) => { electronApp.quit(); }).catch(() => { /* The app is going away. */ });
  proof.checks.quitExitCode = await quit;
  app = null;

  proof.passed = true;
  console.log(`PASS built-in browser sessions: form, WebGL/CDN, console, request policy, native-dialog guards, timeouts, limits and lifecycle. Timings ${JSON.stringify(proof.timings)}. Evidence: ${output}`);
} catch (error) { proof.error = String(error?.stack ?? error); throw error; }
finally {
  proof.receiverRequests = received;
  if (app) await bounded(app.close(), 30000, "closing the app").catch(error => console.error(String(error)));
  await new Promise(resolve => site.close(resolve));
  await new Promise(resolve => receiver.close(resolve));
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
