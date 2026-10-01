// A bare Electron probe of the webRequest mechanics the agent browser's approval boundary rests on (docs/BROWSER.md,
// "Requests that leave for external sites"). Loopback only; an "external" host name reaches the loopback fixture through
// the probe session's proxy. Results go to tests/.tmp/browser-hold-probe-<time>/result.json.
//
//   node_modules/electron/dist/electron.exe scripts/browser-hold-probe.mjs            (holds 11 minutes)
//   HOLD_MS=5000 node_modules/electron/dist/electron.exe scripts/browser-hold-probe.mjs
//
// 1. A first hop held in onBeforeRequest for HOLD_MS (by default 11 minutes, longer than a session's 10-minute idle close)
//    is sent exactly once when released: a main-frame form POST and a fetch POST from a second window.
// 2. A redirect hop of a script's POST (307 and 308 to the external name) is not held by an unanswered onBeforeRequest:
//    answered synchronously it is stopped; answered a setTimeout(0) or 500 ms later it reaches its server; stopped in
//    onBeforeSendHeaders, where Chromium waits before sending, it never does.
import { app, BrowserWindow, session } from "electron";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "tests/.tmp", `browser-hold-probe-${Date.now()}`);
mkdirSync(join(output, "profile"), { recursive: true });
app.setPath("userData", join(output, "profile"));
app.setPath("crashDumps", join(output, "profile", "crashes"));
const HOLD_MS = Number(process.env.HOLD_MS || 11 * 60 * 1000);
const EXTERNAL = "ext.spark-test.example";
const received = [];
const PAGE = `<!doctype html><title>Hold</title><form id="f" method="post" action="/order"><input name="item" value="lamp"></form><p id="r">waiting</p>
<script>
window.go = () => { fetch("/api/like", { method: "POST", body: "like" }).then(r => r.text()).then(t => { document.getElementById("r").textContent = "fetch " + t; }, e => { document.getElementById("r").textContent = "fetch error " + e.name; }); };
window.viaFetch = n => fetch("/r307/fetch-" + n, { method: "POST", body: "x=" + n }).then(r => "ok " + r.status, e => "err " + e.name);
window.viaXhr = n => new Promise(resolve => { const r = new XMLHttpRequest(); r.open("POST", "/r308/xhr-" + n); r.onload = () => resolve("ok " + r.status); r.onerror = () => resolve("err"); r.send("y=" + n); });
</script>`;
const server = createServer((request, response) => {
  let body = "";
  request.on("data", chunk => { body += chunk; });
  request.on("end", () => {
    const host = (request.headers.host ?? "").split(":")[0], path = new URL(request.url, "http://x").pathname;
    received.push({ at: new Date().toISOString(), method: request.method, host, path, body });
    const send = (status, text, extra = {}) => response.writeHead(status, { "content-type": "text/html", "access-control-allow-origin": "*", ...extra }).end(text);
    if (path.startsWith("/r307/") || path.startsWith("/r308/")) return send(path.startsWith("/r307/") ? 307 : 308, "", { location: `http://${EXTERNAL}/hit/${path.slice(6)}` });
    if (path === "/page.html" || path === "/page2.html") return send(200, PAGE);
    send(200, `<!doctype html><title>Done</title><p>done ${path}</p>`);
  });
});
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const results = { holdMs: HOLD_MS, started: new Date().toISOString() };
  const save = () => writeFileSync(join(output, "result.json"), JSON.stringify({ ...results, received }, null, 2));
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const ses = session.fromPartition(`hold-${Date.now()}`, { cache: false });
    // The external name goes to the fixture through this proxy; loopback bypasses it.
    await ses.setProxy({ proxyRules: `http=127.0.0.1:${server.address().port}` });
    const held = [], hops = new Map(), denied = new Set();
    let mode = { hold: true, hopDelay: -1, gate: false };
    ses.webRequest.onBeforeRequest((details, callback) => {
      const previous = hops.get(details.id);
      hops.set(details.id, details.url);
      if (previous !== undefined && details.url.includes(EXTERNAL) && details.method !== "GET") {
        denied.add(details.id);
        if (mode.hopDelay < 0) return callback({ cancel: true });
        return void setTimeout(() => callback({ cancel: true }), mode.hopDelay);
      }
      if (mode.hold && details.method !== "GET") { held.push({ url: details.url, type: details.resourceType, callback, at: Date.now() }); return; }
      callback({});
    });
    ses.webRequest.onBeforeSendHeaders((details, callback) => callback(mode.gate && denied.has(details.id) ? { cancel: true } : {}));
    const errors = [];
    ses.webRequest.onErrorOccurred(details => { hops.delete(details.id); errors.push({ url: details.url.replace(/^.*\/\/[^/]+/, ""), error: details.error }); });
    ses.webRequest.onCompleted(details => { hops.delete(details.id); });
    const make = () => new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { session: ses, offscreen: true, sandbox: true, contextIsolation: true } });
    const formWindow = make(), fetchWindow = make();
    await formWindow.webContents.loadURL(`${origin}/page.html`);
    await fetchWindow.webContents.loadURL(`${origin}/page2.html`);

    // 1. Held first hops, released after HOLD_MS.
    await formWindow.webContents.executeJavaScript("document.getElementById('f').submit()");
    await fetchWindow.webContents.executeJavaScript("go()");
    await new Promise(resolve => setTimeout(resolve, 1000));
    results.heldTypes = held.map(item => item.type);
    save();
    await new Promise(resolve => setTimeout(resolve, HOLD_MS));
    results.releasedAfterMs = held.map(item => Date.now() - item.at);
    results.errorsWhileHeld = errors.slice();
    for (const item of held.splice(0)) item.callback({});
    await new Promise(resolve => setTimeout(resolve, 3000));
    results.formUrl = formWindow.webContents.getURL().replace(origin, "");
    results.fetchText = await fetchWindow.webContents.executeJavaScript("document.getElementById('r').textContent");
    results.posts = received.filter(item => item.method === "POST").map(item => `${item.path} ${item.body}`);
    save();

    // 2. Redirect hops of a script's POST to the external name: how the answer's timing decides whether they arrive.
    await fetchWindow.webContents.loadURL(`${origin}/page2.html`);
    results.redirectHops = {};
    for (const [label, next, count] of [["synchronous", { hold: false, hopDelay: -1, gate: false }, 25], ["setTimeout 0", { hold: false, hopDelay: 0, gate: false }, 10],
      ["500 ms", { hold: false, hopDelay: 500, gate: false }, 3], ["500 ms, stopped in onBeforeSendHeaders", { hold: false, hopDelay: 500, gate: true }, 5]]) {
      mode = next;
      const before = received.length;
      for (let n = 0; n < count; n++) {
        await fetchWindow.webContents.executeJavaScript(`viaFetch(${JSON.stringify(`${label}-${n}`)})`);
        await fetchWindow.webContents.executeJavaScript(`viaXhr(${JSON.stringify(`${label}-${n}`)})`);
      }
      await new Promise(resolve => setTimeout(resolve, Math.max(300, next.hopDelay + 300)));
      results.redirectHops[label] = { sent: count * 2, arrivedExternal: received.slice(before).filter(item => item.host === EXTERNAL).length };
      save();
    }
    results.finished = new Date().toISOString();
  } catch (error) { results.error = String(error?.stack ?? error); }
  save();
  console.log(JSON.stringify({ ...results, output }, null, 2));
  server.close();
  app.exit(0);
});
