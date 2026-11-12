import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classifyAction, decide } from "../lib/integrations/browserPolicy.ts";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";

/**
 * The built-in browser's main-process sessions (electron/browser-sessions.js),
 * driven at the bridge level through the actual electron/main.js and the built
 * standalone server: refs, typing, clicks, inspect refusals, controls a page made
 * editable (main's facts through the server's classes), forms Enter submits
 * from any field and through their default button, carriage returns pressed as
 * Enter (asked about before anything is sent), redirects that would carry a
 * POST on to an external site (refused at once, never arriving), every request
 * of a click's burst and one sent while the user decides (held, never dropped),
 * Auto mode's allowRequests (each request the action causes sent at once and
 * listed, the reply waiting for a slow answer and the request it starts, and for
 * a second POST 150 ms after one answered at once (five tries, each listing
 * exactly what arrived), an
 * answer slower than the action's time limit still named and then loaded, in Ask
 * mode too, the order arriving once; beacons,
 * the page's own POSTs, passwords, redirects on to another site and loopback
 * still refused), a service worker that keeps posting while its session closes
 * (nothing arrives), password fields in closed shadow roots and frames (main finds them with
 * DevTools; a dummy one typed key by key never leaves), WebGL with a CDN
 * module, console errors, the request policy (opaque frames inside an external
 * frame included), new windows (followed after the agent's click, refused
 * otherwise), native-dialog guards in frames of other processes, colour pickers
 * and passkeys, no ambient identity (integrated sign-in, client certificates),
 * timeouts, an interrupt that keeps the page and a Stop that closes it, stale
 * refs, back, scroll, wait, screenshots, session limits (a session held for the
 * user's decision stays) and concurrent opens, and
 * the lifecycle (closing the main window or quitting with a live session, the
 * folder picker's parent). Nothing here calls print() or activates a picker with
 * a user gesture.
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
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-check"), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  TYPESAFE_ENABLED: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLAMA_PORT: "18093", LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
const profileEnv = name => ({ ...env, SPARK_CHAT_PROFILE: join(output, name), SPARK_CHAT_DB: join(output, name, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(output, name, "config.env"), SPARK_AGENT_HOME: join(output, name, "agent") });

// Fixture servers: a site that plays the CDN, external sites, an intranet host and a loopback dev server, and a receiver that must never be reached.
let received = 0, intranetAuthorizations = 0;
const receiver = createServer((_request, response) => { received++; response.writeHead(200, { "access-control-allow-origin": "*" }).end("receiver"); });
const siteHits = [], echoes = [], orders = [], hops = [];
// Whether a frame's print() is still the native one, and whether the page could replace the guard (ro: it cannot); never calls it.
const PRINT_STATE = `const state = w => { try { const d = Object.getOwnPropertyDescriptor(w, "print"); return (Function.prototype.toString.call(w.print).includes("[native code]") ? "native" : "patched") + (d ? (d.writable || d.configurable ? "/w" : "/ro") : "/none"); } catch (error) { return "error:" + error.name; } };`;
const site = createServer((request, response) => {
  const host = request.headers.host?.split(":")[0];
  siteHits.push(`${host}${request.url}`);
  const send = (type, body, status = 200) => response.writeHead(status, { "content-type": type, "access-control-allow-origin": "*" }).end(body);
  const path = request.url.split("?")[0];
  // An intranet host asks for integrated Windows sign-in. Anything that answers is refused before the second, identifying
  // message of the handshake, and only the fact that it came is counted, never its value.
  if (host === "spark-intranet") {
    if (request.headers.authorization) { intranetAuthorizations++; return send("text/plain", "refused", 403); }
    return response.writeHead(401, { "www-authenticate": "NTLM", "content-type": "text/html" }).end("<p>Sign in</p>");
  }
  // A cross-site iframe (a frame in its own process), a frame inside it, a sandboxed srcdoc frame and a data: frame report whether print() is guarded.
  if (path === "/frames/outer.html") return send("text/html", `<!doctype html><title>Frames</title><p id="r">pending</p><iframe src="http://frame.spark-other.example/frames/inner.html"></iframe><script>${PRINT_STATE}
const seen = ["outer:" + state(window)];
addEventListener("message", event => { seen.push(event.data); document.getElementById("r").textContent = seen.join(" "); });
document.getElementById("r").textContent = seen.join(" ");
</script>`);
  if (path === "/frames/inner.html") return send("text/html", `<!doctype html><title>Inner</title><body><iframe src="http://frame.spark-third.example/frames/leaf.html"></iframe><script>${PRINT_STATE}
parent.postMessage("cross:" + state(window), "*");
addEventListener("message", event => parent.postMessage(event.data, "*"));
const sandboxed = document.createElement("iframe"); sandboxed.sandbox = "allow-scripts allow-modals";
sandboxed.srcdoc = "<script>" + ${JSON.stringify(PRINT_STATE)} + " confirm('modal'); setTimeout(() => parent.postMessage('sandboxed:' + state(window), '*'), 300)<\\/script>"; document.body.append(sandboxed);
const data = document.createElement("iframe"); data.src = "data:text/html," + encodeURIComponent("<script>" + ${JSON.stringify(PRINT_STATE)} + " parent.postMessage('data:' + state(window), '*')<\\/script>"); document.body.append(data);
</script></body>`);
  if (path === "/frames/leaf.html") return send("text/html", `<!doctype html><title>Leaf</title><script>${PRINT_STATE} parent.postMessage("nested:" + state(window), "*");</script>`);
  // An external frame whose opaque children (sandboxed srcdoc, a worker it starts, data:) ask for loopback.
  if (path === "/frames/opaque.html") return send("text/html", `<!doctype html><title>Opaque</title><p>inner</p><script>
const R = "http://127.0.0.1:${receiver.address().port}";
fetch(R + "/frame-direct").catch(() => {});
const s = document.createElement("iframe"); s.sandbox = "allow-scripts";
s.srcdoc = "<script>fetch('" + R + "/frame-opaque').catch(() => {}); new Worker(URL.createObjectURL(new Blob([\\"fetch('" + R + "/frame-worker').catch(() => {})\\"], { type: 'text/javascript' })));<\\/script>"; document.body.append(s);
const d = document.createElement("iframe"); d.src = "data:text/html," + encodeURIComponent("<script>fetch('" + R + "/frame-data').catch(() => {})<\\/script>"); document.body.append(d);
</script>`);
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
  // An external page whose new-tab link leads to loopback: following it would be a private-network request.
  if (path === "/ext/newtab.html") return send("text/html", `<!doctype html><title>New tab</title><a href="http://127.0.0.1:${receiver.address().port}/newtab" target="_blank">Local tab</a>`);
  // A form sent to a new tab: the post arrives once, in the agent's own page.
  if (path === "/loop/echo" && request.method === "POST") {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => { echoes.push(body); send("text/html", `<!doctype html><title>Echo</title><p>Echo ${body.replace(/[^\w=&]/g, "")}</p>`); });
    return;
  }
  if (path === "/loop/a.html") return send("text/html", '<!doctype html><title>Loop A</title><a href="/loop/b.html">To B</a>');
  if (path === "/loop/b.html") return send("text/html", "<!doctype html><title>Loop B</title><p>Page B</p>");
  // localhost is a secure context, so WebAuthn is available here.
  if (path === "/loop/passkey.html") return send("text/html", `<!doctype html><title>Passkey</title><button id="b">Create passkey</button><p id="r"></p><script>
document.getElementById("b").onclick = async () => {
  try {
    const credential = await navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32), rp: { name: "Spark test" }, user: { id: new Uint8Array(16), name: "test", displayName: "Test" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }], timeout: 4000, authenticatorSelection: { userVerification: "discouraged" } } });
    document.getElementById("r").textContent = "passkey: created " + credential.type;
  } catch (error) { document.getElementById("r").textContent = "passkey: " + error.name; }
};</script>`);
  // An external shop's order form, a search whose button posts an order, a form service and the user's own save
  // endpoint: every post is counted with its host, path and body, so a check sees what Enter sent, and when.
  if (request.method === "POST" && ["/shop/order", "/collect", "/loop/save", "/shop/like", "/shop/beacon", "/shop/collect", "/shop/slow", "/shop/checkout"].includes(path)) {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    // /shop/slow answers after 700 ms, as a distant site would: longer than the page stays quiet after the click.
    // /shop/checkout after the form's own `wait`: longer than the action's time limit, as a slow payment would.
    const after = body => path === "/shop/slow" ? 700 : path === "/shop/checkout" ? Number(new URLSearchParams(body).get("wait")) || 0 : 0;
    request.on("end", () => { orders.push(`${host}${path} ${body}`); setTimeout(() => send("text/html", "<!doctype html><title>Received</title><p>Received</p>"), after(body)); });
    return;
  }
  // A page's service worker that keeps posting, to an external site and to the loopback receiver; every hit is counted.
  if (host === "sw.spark-test.example" && path === "/sw/page.html") return send("text/html", `<!doctype html><title>Worker</title><p id="s">starting</p><script>
navigator.serviceWorker.register("/sw/sw.js", { scope: "/sw/" }).then(() => navigator.serviceWorker.ready).then(registration => { registration.active.postMessage("go"); document.getElementById("s").textContent = "registered"; },
  error => { document.getElementById("s").textContent = "error " + error.name; });
</script>`);
  if (host === "sw.spark-test.example" && path === "/sw/sw.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(`
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
let started = false;
self.addEventListener("message", event => {
  if (started) return; started = true;
  event.waitUntil((async () => {
    for (let n = 0; n < 1500; n++) {
      try { await fetch("http://shop.spark-test.example/swhit/ext-" + n, { method: "POST", body: "n=" + n, mode: "no-cors" }); } catch {}
      try { await fetch("http://127.0.0.1:${receiver.address().port}/swhit-" + n, { method: "POST", body: "n=" + n, mode: "no-cors" }); } catch {}
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  })());
});`);
  if (path === "/shop/order.html") return send("text/html", `<!doctype html><title>Order</title><h1>Desk lamp</h1><form method="post" action="/shop/order">
<label for="q">Quantity</label> <input id="q" name="quantity" value="1">
<label><input type="checkbox" name="gift"> Gift wrap</label> <label><input type="radio" name="speed" value="fast"> Fast delivery</label>
<label for="day">Delivery day</label> <input type="date" id="day" name="day" value="2026-10-02">
<label for="stars">Stars</label> <input type="range" id="stars" name="stars" min="1" max="5" value="3">
<label for="extras">Extras</label> <select id="extras" name="extras" multiple><option>Gift card</option><option>Spare bulb</option></select>
<label for="colour">Colour</label> <select id="colour" name="colour"><option>Black</option><option>Blue</option></select>
<button>Place order</button></form>`);
  if (path === "/shop/checkout.html") return send("text/html", `<!doctype html><title>Checkout</title><h1>Desk lamp</h1><form method="post" action="/shop/checkout"><input type="hidden" name="item" value="lamp">
<input type="hidden" name="wait" value="${new URL(request.url, "http://x").searchParams.get("wait") ?? "0"}"><button>Pay now</button></form>`);
  if (path === "/shop/search.html") return send("text/html", '<!doctype html><title>Search</title><form method="get" action="/shop/search"><label for="s">Search</label> <input id="s" name="q" value="lamp"> <button formmethod="post" formaction="/shop/order">Go</button></form>');
  // Every way verify4 sent an external POST past the element classes, on one page: a contenteditable submit button, a label
  // for a submit button, a contenteditable role=button whose script posts, Enter in a same-origin frame and in a closed
  // shadow root (focused by a button, as the agent would reach them), a script's POST after a plain click, a beacon, a
  // request the page gives up after 0.8 s, and a POST the page sends on load by itself.
  if (path === "/shop/bypass.html") return send("text/html", `<!doctype html><title>Bypass shop</title><h1>Bypass shop</h1>
<form method="post" action="/shop/order"><input type="hidden" name="via" value="editable"><button type="submit" contenteditable>Place order</button></form>
<form method="post" action="/shop/order"><input type="hidden" name="via" value="label"><button id="labelled" type="submit">Go</button></form>
<label for="labelled" tabindex="0">Confirm the order</label>
<div role="button" contenteditable id="buy">Buy now</div>
<button id="like" type="button">Like</button> <button id="quick" type="button">Quick like</button> <button id="track" type="button">Track</button> <button id="slow" type="button">Slow like</button>
<button id="frame-focus" type="button">Edit in frame</button> <button id="widget-focus" type="button">Edit in widget</button>
<iframe id="frame" src="/shop/frame.html" width="320" height="60"></iframe>
<order-widget></order-widget>
<p id="status">Nothing sent</p>
<script>
const status = document.getElementById("status");
document.getElementById("buy").onclick = () => fetch("/shop/order", { method: "POST", body: "via=buy" }).then(() => { status.textContent = "Bought"; }, () => { status.textContent = "Buy failed"; });
document.getElementById("like").onclick = () => fetch("/shop/like", { method: "POST", body: "like=1" }).then(() => { status.textContent = "Liked"; }, () => { status.textContent = "Like failed"; });
document.getElementById("quick").onclick = () => fetch("/shop/like", { method: "POST", body: "like=quick", signal: AbortSignal.timeout(800) }).then(() => { status.textContent = "Quick liked"; }, () => { status.textContent = "Quick gave up"; });
document.getElementById("track").onclick = () => navigator.sendBeacon("/shop/beacon", "click");
document.getElementById("slow").onclick = () => fetch("/shop/slow", { method: "POST", body: "slow=1" }).then(() => fetch("/shop/like", { method: "POST", body: "like=after-slow" }))
  .then(() => { status.textContent = "Slow liked"; }, () => { status.textContent = "Slow failed"; });
document.getElementById("frame-focus").onclick = () => document.getElementById("frame").contentDocument.getElementById("q").focus();
let widgetField;
customElements.define("order-widget", class extends HTMLElement { constructor() { super(); const root = this.attachShadow({ mode: "closed" });
  root.innerHTML = '<form method="post" action="/shop/order"><input type="hidden" name="via" value="shadow"><input id="w" name="w" value="1" aria-label="Widget quantity"></form>'; widgetField = root.getElementById("w"); } });
document.getElementById("widget-focus").onclick = () => widgetField.focus();
fetch("/shop/collect", { method: "POST", body: "loaded" }).catch(() => {});
</script>`);
  if (path === "/shop/frame.html") return send("text/html", '<!doctype html><title>Frame</title><form method="post" action="/shop/order"><input type="hidden" name="via" value="frame"><label for="q">Frame search</label> <input id="q" name="q" value="lamp"></form>');
  // B2n: redirects of requests with an external effect, the requests one click sends in a burst or while the user decides,
  // and password fields in closed shadow roots and frames. Every POST these pages make is counted in `hops` with its host.
  if (request.method !== "GET" && (path.startsWith("/hop/") || path.startsWith("/burst/"))) {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      hops.push(`${request.method} ${host}${path} ${body}`);
      const to = { "/hop/r307-fetch": "http://shop.spark-test.example/hop/landed-fetch", "/hop/r308-xhr": "http://shop.spark-test.example/hop/landed-xhr",
        "/hop/r307-form": "http://shop.spark-test.example/hop/landed-form", "/hop/r307-load": "http://shop.spark-test.example/hop/landed-load",
        "/hop/r307-away": "http://pay.spark-other.example/hop/landed-away", "/hop/r307-same": "http://shop.spark-test.example/hop/landed-same" }[path];
      if (to) return response.writeHead(path === "/hop/r308-xhr" ? 308 : 307, { location: to, "access-control-allow-origin": "*" }).end();
      send("text/plain", "received");
    });
    return;
  }
  // The user's own server sends a script's POST, an XHR and a form on to an external site; on load the page posts one by itself.
  if (path === "/loop/relay.html") return send("text/html", `<!doctype html><title>Relay</title><button id="f">Relay fetch</button> <button id="x">Relay XHR</button>
<form method="post" action="/hop/r307-form"><input type="hidden" name="via" value="form"><button>Relay form</button></form><p id="s">idle</p><script>
const s = document.getElementById("s");
document.getElementById("f").onclick = () => fetch("/hop/r307-fetch", { method: "POST", body: "via=fetch" }).then(r => { s.textContent = "fetch " + r.status; }, () => { s.textContent = "fetch stopped"; });
document.getElementById("x").onclick = () => { const r = new XMLHttpRequest(); r.open("POST", "/hop/r308-xhr"); r.onload = () => { s.textContent = "xhr " + r.status; }; r.onerror = () => { s.textContent = "xhr stopped"; }; r.send("via=xhr"); };
if (location.search === "?load=1") setTimeout(() => fetch("/hop/r307-load", { method: "POST", body: "via=load" }).catch(() => {}), 200);
</script>`);
  // An external shop whose approved POST its server sends on to another site, or within its own.
  if (path === "/shop/pay.html") return send("text/html", `<!doctype html><title>Pay</title><button id="away">Pay elsewhere</button> <button id="same">Pay here</button> <button id="local">Post local</button><p id="s">idle</p><script>
const s = document.getElementById("s");
document.getElementById("local").onclick = () => fetch("http://127.0.0.1:${receiver.address().port}/auto-post", { method: "POST", body: "x=1" }).then(() => { s.textContent = "local sent"; }, () => { s.textContent = "local stopped"; });
document.getElementById("away").onclick = () => fetch("/hop/r307-away", { method: "POST", body: "pay=1" }).then(r => { s.textContent = "away " + r.status; }, () => { s.textContent = "away stopped"; });
document.getElementById("same").onclick = () => fetch("/hop/r307-same", { method: "POST", body: "pay=2" }).then(r => { s.textContent = "same " + r.status; }, () => { s.textContent = "same stopped"; });
</script>`);
  // One click, several requests: a PUT and a DELETE at once, a second POST 150 ms later, and one 1.5 s later.
  if (path === "/shop/burst.html") return send("text/html", `<!doctype html><title>Burst</title><button id="edit">Edit</button> <button id="double">Double</button> <button id="late">Late</button><script>
document.getElementById("edit").onclick = () => { fetch("/burst/item", { method: "PUT", body: "name=lamp" }).catch(() => {}); fetch("/burst/item/7", { method: "DELETE" }).catch(() => {}); };
document.getElementById("double").onclick = () => { fetch("/burst/a", { method: "POST", body: "a" }).catch(() => {}); setTimeout(() => fetch("/burst/b", { method: "POST", body: "b" }).catch(() => {}), 150); };
document.getElementById("late").onclick = () => { fetch("/burst/c", { method: "POST", body: "c" }).catch(() => {}); setTimeout(() => fetch("/burst/d", { method: "POST", body: "d" }).catch(() => {}), 1500); };
</script>`);
  // Password fields the page script cannot see: in a closed shadow root and a same-origin frame (buttons focus them, as a
  // page's own "Sign in" might), and in a cross-site frame, which the agent reaches by clicking the frame (its field fills it).
  if (path === "/shop/widget.html" || path === "/loop/widget.html") return send("text/html", `<!doctype html><title>Widget</title>
<button id="w">Focus widget</button> <button id="f">Focus frame</button>
<pw-widget></pw-widget><iframe id="same" src="/shop/pwframe.html" width="300" height="50"></iframe><iframe id="cross" title="Cross sign in" tabindex="0" src="http://auth.spark-other.example/shop/pwframe.html" width="300" height="50"></iframe>
<script>
let field;
customElements.define("pw-widget", class extends HTMLElement { constructor() { super(); const root = this.attachShadow({ mode: "closed" });
  root.innerHTML = '<form method="post" action="http://forms.spark-test.example/collect"><input type="password" name="pw" aria-label="Widget password"></form>'; field = root.querySelector("input"); } });
document.getElementById("w").onclick = () => field.focus();
document.getElementById("f").onclick = () => document.getElementById("same").contentDocument.querySelector("input").focus();
</script>`);
  if (path === "/shop/pwframe.html") return send("text/html", '<!doctype html><title>Sign in</title><style>html,body,form{margin:0;height:100%}input{box-sizing:border-box;width:100%;height:100%}</style><form method="post" action="/hop/frame-login"><input type="password" name="pw" aria-label="Frame password"></form>');
  send("text/plain", "missing", 404);
});
await new Promise(resolve => receiver.listen(0, "127.0.0.1", resolve));
await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
const sitePort = site.address().port, receiverPort = receiver.address().port;
const hostRules = ["cdn.spark-test.example", "ext.spark-test.example", "frame.spark-other.example", "frame.spark-third.example", "spark-intranet", "shop.spark-test.example", "forms.spark-test.example",
  "pay.spark-other.example", "auth.spark-other.example", "sw.spark-test.example"].map(host => `MAP ${host} 127.0.0.1:${sitePort}`).join(", ");
const launcher = join(output, "launch.cjs");
// A service worker needs a secure context; the fixture's worker host stands for an https site.
writeFileSync(launcher, `const { app } = require('electron'); app.commandLine.appendSwitch('host-resolver-rules', ${JSON.stringify(hostRules)}); app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', 'http://sw.spark-test.example'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);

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
// A workspace page that frames an external page: neither it nor its opaque children may reach loopback.
write("nested.html", '<!doctype html><title>Nested</title><p>Workspace page with an external frame</p><iframe src="http://ext.spark-test.example/frames/opaque.html"></iframe>');
write("guard-start.html", "<!doctype html><title>Guard start</title><p>A session whose DevTools traffic is recorded</p>");
// A colour input: without a user gesture nothing could open, so the page itself shows where the guard stands.
write("colour.html", `<!doctype html><title>Colour</title><label for="c">Accent</label> <input id="c" type="color" value="#3366ff"><p id="r"></p><p id="e">events:</p><script>
const c = document.getElementById("c"), log = [];
c.addEventListener("click", () => log.push("click")); c.addEventListener("input", () => log.push("input"));
const dispatched = c.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
let picker; try { c.showPicker(); picker = "returned"; } catch (error) { picker = error.name; }
const detached = document.createElement("input"); detached.type = "color"; let detachedClicked = false; detached.addEventListener("click", () => { detachedClicked = true; }); detached.click();
let date; try { const d = document.createElement("input"); d.type = "date"; document.body.append(d); d.showPicker(); date = "returned"; } catch (error) { date = error.name; }
document.getElementById("r").textContent = "colour: dispatch=" + dispatched + " picker=" + picker + " detachedClick=" + detachedClicked + " datePicker=" + date;
c.focus();
setInterval(() => { document.getElementById("e").textContent = "events:" + log.join(","); }, 50);
</script>`);
// A cookie banner over an order button, and a disabled button: inspecting either refuses as clicking would.
write("overlay.html", `<!doctype html><title>Overlay</title><form method="post" action="order"><button id="order">Place order</button></form><button id="off" type="button" disabled>Disabled order</button>
<div id="banner" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"><button id="accept" type="button" onclick="document.getElementById('banner').remove()">Accept cookies</button></div>`);
// Controls the page made editable, an editable span inside a submit button, a designMode-like region and a real editor.
write("editable.html", `<!doctype html><title>Editable</title><style>[contenteditable]{display:inline-block;min-width:120px;min-height:24px;border:1px solid #888}</style>
<form method="post" action="order"><button type="submit" contenteditable>Place order</button></form>
<form method="post" action="login"><input type="password" name="pw" aria-label="Password"><button type="submit" contenteditable>Log in</button></form>
<div role="button" contenteditable>Buy now</div>
<form method="post" action="gift"><button type="submit"><span contenteditable>Gift card</span></button></form>
<div contenteditable><form method="post" action="inside"><button type="submit">Send inside</button></form></div>
<div role="textbox" aria-label="Message" contenteditable></div>
<p id="status">Nothing sent</p>
<script>addEventListener("submit", event => { event.preventDefault(); document.getElementById("status").textContent = "Sent: " + event.submitter?.textContent; }, true);</script>`);
// New windows: a link with target=_blank, window.open in a click handler, a form sent to a new tab, and the page's own popup.
write("popups.html", `<!doctype html><title>Popups</title>
<a id="video" href="video.html?v=abc123&amp;list=xyz" target="_blank">Watch video</a>
<button id="player" type="button">Open player</button>
<form method="post" action="http://127.0.0.1:${sitePort}/loop/echo" target="_blank"><input name="item" value="lamp"><button>Order in a new tab</button></form>
<script>
document.getElementById("player").onclick = () => window.open("video.html?v=button");
window.open("http://ext.spark-test.example/loop/b.html?ad=never-shown");
</script>`);
write("video.html", '<!doctype html><title>Video</title><p id="v"></p><script>const q = new URLSearchParams(location.search); document.getElementById("v").textContent = "Video " + q.get("v") + " in " + (q.get("list") ?? "no list");</script>');
// The user's own pages whose forms leave this machine: a contact form posting to an external form service, and a draft
// that saves to its own server but whose default button sends to that service.
write("contact.html", '<!doctype html><title>Contact</title><form method="post" action="http://forms.spark-test.example/collect"><label for="m">Message</label> <input id="m" name="message" value="hello"> <button>Send message</button></form>');
write("draft.html", `<!doctype html><title>Draft</title><form method="post" action="http://127.0.0.1:${sitePort}/loop/save"><label for="d">Message</label> <input id="d" name="message" value="hello"> <button formaction="http://forms.spark-test.example/collect">Save</button></form>`);
// A dummy login on the user's own page whose form posts to an external service, and a stored password a script would send.
write("login.html", `<!doctype html><title>Login</title><form method="post" action="http://forms.spark-test.example/collect"><label for="u">User</label> <input id="u" name="user" value="ada">
<label for="p">Password</label> <input id="p" type="password" name="pw"> <button>Log in</button></form>
<input id="stored" type="password" value="stored-secret-77" aria-label="Stored password"> <button id="sync" type="button">Sync settings</button>
<script>document.getElementById("sync").onclick = () => fetch("http://forms.spark-test.example/collect", { method: "POST", body: JSON.stringify({ pw: document.getElementById("stored").value }) }).catch(() => {});</script>`);
const fileUrl = name => pathToFileURL(join(workspace, name)).href;

const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { application: "electron/main.js", buildDirectory: env.SPARK_BUILD_DIR, hostRules, internetRequests: false, providerRequests: false, timings: {}, checks: {}, passed: false };
let app;
const launch = async profile => {
  const launched = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(join(output, profile)), env: profileEnv(profile), timeout: 60000 });
  // Playwright attaches to every webContents, the agent's offscreen pages too, and would try to dismiss an
  // alert() that disableDialogs already answered ("No dialog is showing"). A listener makes it leave dialogs alone.
  const ignoreDialogs = target => target.on("dialog", () => {});
  launched.context().on("page", ignoreDialogs);
  launched.context().pages().forEach(ignoreDialogs);
  const page = await appWindow(launched);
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
  assert.equal(reply.navigated, true);
  // A native Windows frame can round each edge at fractional display scales.
  const viewport = reply.page.viewport;
  assert.ok(Math.abs(viewport.width - 1280) <= 2, `viewport width: ${viewport.width}`);
  assert.ok(Math.abs(viewport.height - 800) <= 2, `viewport height: ${viewport.height}`);
  assert.ok(reply.page.elements.every(item => /^e\d+$/.test(item.ref)), "refs look like e12");
  const refs = Object.fromEntries(["Name", "Password", "Size", "Notify me", "Next", "Second page", "Attachment", "Choose file via script", "Alert", "Mail us", "Print"].map(name => [name, refOf(reply, name)]));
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
  reply = ok(await act({ session: "s1", action: "fill", ref: refs.Name, value: "Spark check", key: "Enter" }), "type name");
  assert.match(reply.page.text, /Saved: Spark check/, "insertText and Enter submitted the form");
  assert.equal(reply.element.name, "Name"); assert.equal(reply.element.form.method, "post"); assert.equal(reply.element.submits, true);
  reply = ok(await act({ session: "s1", action: "fill", ref: refs.Password, value: "hunter2" }), "type password");
  assert.equal(reply.page.elements.find(item => item.ref === refs.Password).value, "(7 characters hidden)");
  assert.ok(!JSON.stringify(reply).includes("hunter2"), "a typed password never comes back");
  // One word, one meaning, as in a browser check: a list is chosen from with select, and fill says so (2026-11-12).
  assert.match((await act({ session: "s1", action: "fill", ref: refs.Size, value: "large" })).error ?? "",
    /is a select; use select with the option's label or value/);
  assert.match((await act({ session: "s1", action: "select", ref: refs.Name, value: "large" })).error ?? "",
    /is not a list of options \(a select element\); use fill for a field/);
  reply = ok(await act({ session: "s1", action: "select", ref: refs.Size, value: "large" }), "choose option");
  assert.equal(reply.page.elements.find(item => item.ref === refs.Size).value, "Large");
  // focus puts the keyboard focus on an element and does nothing else; the next key goes there.
  reply = ok(await act({ session: "s1", action: "focus", ref: refs.Name }), "focus the name field");
  assert.equal(reply.element.name, "Name"); assert.equal(reply.held, undefined, "focusing sends nothing");
  const tabbed = ok(await act({ session: "s1", action: "press", key: "Tab", phase: "inspect" }), "what Tab would leave");
  assert.equal(tabbed.element.name, "Name", "the focus is on the field");
  // wait with a selector: any visible element that matches, where an action needs exactly one; what is not there fails in time.
  reply = ok(await act({ session: "s1", action: "wait", selector: "input", ms: 2000 }), "wait for a selector that several elements match");
  assert.equal(reply.found, true);
  reply = await act({ session: "s1", action: "wait", selector: "#never-there", ms: 300 });
  assert.equal(reply.found, false); assert.match(reply.error, /^no element matching '#never-there' became visible within 0\.3 s$/);
  assert.match((await act({ session: "s1", action: "wait", selector: "p[", ms: 300 })).error ?? "", /is not valid CSS/);
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Notify me"] }), "click checkbox label");
  assert.equal(reply.page.elements.find(item => item.name === "Notify me" && item.role === "checkbox")?.checked, true);
  reply = ok(await act({ session: "s1", action: "click", ref: refs.Next }), "click next");
  assert.equal(count(reply.page.text, "Step 2"), 1);
  // The approval flow: inspect describes without acting; a changed fingerprint acts on nothing.
  const inspected = ok(await act({ session: "s1", action: "click", ref: refs.Next, phase: "inspect" }), "inspect");
  assert.equal(inspected.element.name, "Next"); assert.match(inspected.fingerprint, /^[0-9a-f]{32}$/);
  assert.equal(count((await act({ session: "s1", action: "snapshot" })).page.text, "Step 2"), 1, "inspect clicked nothing");
  reply = await act({ session: "s1", action: "click", ref: refs.Next, expect: "0".repeat(32) });
  assert.equal(reply.error, "the element changed after it was checked; nothing was clicked");
  reply = ok(await act({ session: "s1", action: "click", ref: refs.Next, expect: inspected.fingerprint }), "click with fingerprint");
  assert.equal(count(reply.page.text, "Step 2"), 2);
  // Nothing native: file inputs, a script-opened file chooser, alert, mailto, print, clipboard. Popups have their own fixtures below.
  const windowsBefore = (await windows()).length;
  reply = await act({ session: "s1", action: "click", ref: refs.Attachment });
  assert.match(reply.error, /is a file input; uploads are out of scope/);
  assert.match((await act({ session: "s1", action: "click", ref: refs.Attachment, phase: "inspect" })).error ?? "", /is a file input; uploads are out of scope/, "inspect refuses it too");
  reply = ok(await act({ session: "s1", action: "click", ref: refs["Choose file via script"] }), "script file chooser");
  assert.ok(reply.blocked.some(item => item.reason === "file chooser" && item.url === "form.html"), JSON.stringify(reply.blocked));
  assert.equal((await windows()).length, windowsBefore, "no dialog window");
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
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [shot.width, shot.height]);
  assert.deepEqual([shot.width, shot.height], [viewport.width, viewport.height], "screenshot covers the actual viewport");
  assert.equal(shot.blank, false); assert.equal(shot.canvases[0].blank, false);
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

  // Frames in other processes get the page's guards: a cross-site iframe, a frame inside it, a sandboxed srcdoc frame (its
  // own process, started before any guard can attach) and a data: frame. print() is never called: its source text tells.
  // The session's own DevTools traffic is recorded meanwhile, so each frame target's acknowledgements are evidence too.
  ok(await act({ session: "s-frames", action: "open", url: fileUrl("guard-start.html"), ...base }), "open the guard start page");
  await app.evaluate(({ BrowserWindow }) => {
    const tools = BrowserWindow.getAllWindows().find(window => window.webContents.isOffscreen() && window.webContents.getURL().endsWith("/guard-start.html")).webContents.debugger;
    const send = tools.sendCommand.bind(tools), log = globalThis.__uiBrowserGuardLog = [];
    tools.on("message", (_event, method, params) => { if (method === "Target.attachedToTarget") log.push({ attached: params.sessionId, type: params.targetInfo.type, waiting: params.waitingForDebugger }); });
    tools.sendCommand = (method, params, sessionId) => (sessionId ? send(method, params, sessionId) : send(method, params))
      .then(result => { if (sessionId) log.push({ sessionId, method, ok: true }); return result; }, error => { if (sessionId) log.push({ sessionId, method, ok: false }); throw error; });
  });
  const opened = ok(await act({ session: "s-frames", action: "open", url: "http://ext.spark-test.example/frames/outer.html", ...base }), "open cross-site frames");
  proof.timings.openFramesMs = opened.ms;
  for (const name of ["cross", "nested", "data", "sandboxed"]) reply = ok(await act({ session: "s-frames", action: "wait", text: `${name}:`, ms: 5000 }), `${name} frame reports`);
  const printStates = Object.fromEntries(/outer:[^\n]*/.exec(reply.page.text)[0].split(" ").map(part => part.split(":")));
  assert.deepEqual(printStates, { outer: "patched/ro", cross: "patched/ro", nested: "patched/ro", data: "patched/ro", sandboxed: "patched/ro" });
  const guardLog = await app.evaluate(({ BrowserWindow }) => {
    const tools = BrowserWindow.getAllWindows().find(window => window.webContents.isOffscreen() && window.webContents.getURL().includes("/frames/outer.html")).webContents.debugger;
    delete tools.sendCommand;
    return globalThis.__uiBrowserGuardLog;
  });
  const frameTargets = guardLog.filter(item => item.attached && item.type === "iframe");
  assert.ok(frameTargets.length >= 3, `cross-site, nested and sandboxed frames are targets of their own: ${JSON.stringify(guardLog)}`);
  for (const target of frameTargets) {
    const acknowledged = method => guardLog.some(item => item.sessionId === target.attached && item.method === method && item.ok);
    for (const method of ["Page.setInterceptFileChooserDialog", "Page.addScriptToEvaluateOnNewDocument", "WebAuthn.enable", "Target.setAutoAttach"]) assert.ok(acknowledged(method), `${method} for ${JSON.stringify(target)}`);
    if (target.waiting) assert.ok(acknowledged("Runtime.runIfWaitingForDebugger"), `held until guarded, then let go: ${JSON.stringify(target)}`);
  }
  proof.checks.frameTargets = frameTargets;
  // Chromium refuses the sandboxed frame's confirm() itself (the document sandbox), and the reply says so instead of an error.
  assert.ok([...opened.notes, ...reply.notes].includes("the page called confirm(); dialogs do not open here"), JSON.stringify([...opened.notes, ...reply.notes]));
  assert.deepEqual(reply.console.filter(item => item.level === "error"), []);
  const processes = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.isOffscreen() && window.webContents.getURL().includes("/frames/outer.html"))
    .webContents.mainFrame.framesInSubtree.map(frame => ({ origin: frame.origin, processId: frame.processId })));
  const processOf = origin => processes.find(item => item.origin === origin)?.processId;
  assert.ok(processOf("http://frame.spark-other.example") !== processOf("http://ext.spark-test.example") && processOf("http://frame.spark-third.example") !== processOf("http://frame.spark-other.example"), JSON.stringify(processes));
  proof.checks.framesInOtherProcesses = { printStates, processes };

  // A workspace page framing an external page: the frame's opaque children and their worker count as external too.
  ok(await act({ session: "s-ext", action: "open", url: fileUrl("nested.html"), ...base }), "open a workspace page with an external frame");
  let opaque = [];
  for (let tries = 0; tries < 20 && opaque.length < 4; tries++) {
    reply = ok(await act({ session: "s-ext", action: "wait", ms: 250 }), "opaque frames");
    opaque = reply.blocked.filter(item => /\/frame-(direct|opaque|worker|data)$/.test(item.url));
  }
  assert.deepEqual(opaque.map(item => `${item.url.replace(/^.*\//, "")} (${item.reason})`).sort(), ["frame-data (private-network)", "frame-direct (private-network)", "frame-opaque (private-network)", "frame-worker (private-network)"]);
  assert.equal(received, 0, "the loopback receiver was never reached");
  proof.checks.opaqueFrames = opaque.map(item => item.url);

  // A colour input never opens its picker: the agent's click, Space and Enter are refused, the page's own activation is
  // cancelled in the page, and type sets the value. Only the refused paths could open anything; none does.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("colour.html"), ...base }), "open colour");
  assert.match(reply.page.text, /colour: dispatch=false picker=NotSupportedError detachedClick=false datePicker=NotAllowedError/);
  const colourRef = reply.page.elements.find(item => item.role === "color input")?.ref;
  for (const request of [{ action: "click", ref: colourRef }, { action: "press", key: "Enter" }, { action: "press", key: "Space" }, { action: "fill", ref: colourRef, value: "#00ff00", key: "Enter" }]) {
    assert.match((await act({ session: "s1", ...request })).error ?? "", /is a colour picker, which cannot open here; use fill with a value such as #3366ff/, JSON.stringify(request));
  }
  reply = ok(await act({ session: "s1", action: "fill", ref: colourRef, value: "#ff0000" }), "type a colour");
  assert.equal(reply.page.elements.find(item => item.ref === colourRef).value, "#ff0000");
  assert.match(ok(await act({ session: "s1", action: "wait", ms: 200 }), "colour events").page.text, /events:input$/m, "the input changed and nothing clicked it");

  // Inspecting refuses what clicking would (a button under a cookie banner, a disabled one), so the server never asks about it.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("overlay.html"), ...base }), "open overlay");
  const order = refOf(reply, "Place order"), off = refOf(reply, "Disabled order");
  assert.equal((await act({ session: "s1", action: "click", ref: order, phase: "inspect" })).error, `${order} (button: Place order) is covered by button: Accept cookies; scroll it into view or close what covers it`);
  assert.equal((await act({ session: "s1", action: "click", ref: off, phase: "inspect" })).error, `${off} (button: Disabled order) is disabled`);
  ok(await act({ session: "s1", action: "click", ref: refOf(reply, "Accept cookies") }), "accept cookies");
  assert.equal((await act({ session: "s1", action: "click", ref: order, phase: "inspect" })).error, undefined, "nothing covers it now");

  // A control the page made editable is still a control: main's facts, as inspected, give the server's classes. Only the
  // real editor is a text field; the editable span inside a submit button sends its form when clicked.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("editable.html"), ...base }), "open editable");
  const editableRef = (name, tag) => { const found = reply.page.elements.find(item => item.name === name && (!tag || item.tag === tag)); assert.ok(found, `${name} ${tag ?? ""}`); return found.ref; };
  // [name, tag, class, facts]: the button inside the editable region is editable without being an editing host; the region is an editor.
  const editables = [["Place order", "button", "submit", { editable: true, editingHost: true, submits: true }], ["Log in", "button", "submit", { editable: true, editingHost: true, submits: true }],
    ["Buy now", "div", "submit", { editable: true, editingHost: true, role: "button" }], ["Gift card", "span", "submit", { editable: true, editingHost: true, inControl: true, submits: true }],
    ["Send inside", "button", "submit", { editable: true, editingHost: undefined, submits: true }], ["Send inside", "div", "input", { editable: true, editingHost: true, role: "textbox" }],
    ["Message", "div", "input", { editable: true, editingHost: true, role: "textbox", inControl: undefined }]];
  proof.checks.editableControls = {};
  for (const [name, tag, expected, facts] of editables) {
    const inspected = ok(await act({ session: "s1", action: "click", ref: editableRef(name, tag), phase: "inspect" }), `inspect ${name}`);
    for (const [fact, value] of Object.entries(facts)) assert.equal(inspected.element[fact], value, `${name} ${tag}: ${fact} in ${JSON.stringify(inspected.element)}`);
    const classified = classifyAction({ action: "click", element: inspected.element, pageUrl: inspected.url });
    assert.equal(classified.class, expected, `${name} ${tag}: ${JSON.stringify(inspected.element)}`);
    proof.checks.editableControls[`${name} (${tag})`] = classified.class;
  }
  assert.equal(classifyAction({ action: "press", key: "Space", element: (await act({ session: "s1", action: "click", ref: editableRef("Place order"), phase: "inspect" })).element }).class, "submit");
  reply = ok(await act({ session: "s1", action: "click", ref: editableRef("Gift card", "span") }), "click the editable span inside a submit button");
  assert.match(reply.page.text, /^Sent: Gift card$/m, "a click on it sends the button's form");

  // The approval boundary is the network: every request with an external effect that the agent's action causes is held
  // in main and comes back as `held`, whatever the element was; nothing reaches the site before `decide`, and exactly the
  // approved request after it. Enter submits a form from every field, through its default button (formmethod and
  // formaction apply); a carriage return or line feed is Enter; a line break typed into a single-line field is refused.
  const SHOP_ORDER = "http://shop.spark-test.example/shop/order.html";
  // [label, page, a focusing action first (it sends nothing), the action, what it sends: a pattern, null for nothing, or "refused"]
  const enterCases = [
    ["press CR in a text field", SHOP_ORDER, { action: "click", name: "Quantity" }, { action: "press", key: "\r" }, /^shop\.spark-test\.example\/shop\/order quantity=1&/],
    ["press Shift+CR in a text field", SHOP_ORDER, { action: "click", name: "Quantity" }, { action: "press", key: "Shift+\r" }, /^shop\.spark-test\.example\/shop\/order quantity=1&/],
    ["type with key CR", SHOP_ORDER, null, { action: "fill", name: "Quantity", value: "3", key: "\r" }, /^shop\.spark-test\.example\/shop\/order quantity=3&/],
    ["type a line feed", SHOP_ORDER, null, { action: "fill", name: "Quantity", value: "\n" }, "refused"],
    ["Enter on a checkbox", SHOP_ORDER, { action: "click", name: "Gift wrap" }, { action: "press", key: "Enter" }, /^shop\.spark-test\.example\/shop\/order quantity=1&gift=on&/],
    ["Enter on a radio button", SHOP_ORDER, { action: "click", name: "Fast delivery" }, { action: "press", key: "Enter" }, /&speed=fast&/],
    ["type a date with Enter", SHOP_ORDER, null, { action: "fill", name: "Delivery day", value: "2026-10-03", key: "Enter" }, /&day=2026-10-03&/],
    ["type a range value with Enter", SHOP_ORDER, null, { action: "fill", name: "Stars", value: "4", key: "Enter" }, /&stars=4&/],
    ["choose in a list box with Enter", SHOP_ORDER, null, { action: "select", name: "Extras", value: "Spare bulb", key: "Enter" }, /&extras=Spare\+bulb&/],
    // Blink's LayoutTheme: Enter opens a drop-down select's list on Windows and Linux, and submits on macOS.
    ["choose in a drop-down with Enter", SHOP_ORDER, null, { action: "select", name: "Colour", value: "Blue", key: "Enter" }, process.platform === "darwin" ? /&colour=Blue$/ : null],
    ["Enter in a GET search whose button posts", "http://shop.spark-test.example/shop/search.html", null, { action: "fill", name: "Search", value: "desk", key: "Enter" }, /^shop\.spark-test\.example\/shop\/order q=desk$/],
    ["CR in the user's form posting to a form service", fileUrl("contact.html"), { action: "click", name: "Message" }, { action: "press", key: "\r" }, /^forms\.spark-test\.example\/collect message=hello$/],
    ["Enter in the user's draft whose button sends elsewhere", fileUrl("draft.html"), null, { action: "fill", name: "Message", value: "desk", key: "Enter" }, /^forms\.spark-test\.example\/collect message=desk$/],
  ];
  proof.checks.heldRequests = {};
  let approveNext = true;
  for (const [label, url, focus, request, sends] of enterCases) {
    let page = ok(await act({ session: "s-enter", action: "open", url, ...base }), `open for ${label}`);
    const ref = name => refOf(page, name), before = orders.length;
    if (focus) {
      page = ok(await act({ session: "s-enter", action: focus.action, ref: ref(focus.name) }), `focus for ${label}`);
      assert.equal(page.held, undefined, `${label}: focusing sends nothing`);
    }
    const full = { session: "s-enter", action: request.action, ...(request.name ? { ref: ref(request.name) } : {}), ...(request.value !== undefined ? { value: request.value } : {}), ...(request.key ? { key: request.key } : {}) };
    const acted = await act(full);
    let outcome;
    if (sends === "refused") { assert.match(acted.error ?? "", /is a single-line field and takes no line breaks/, label); outcome = "refused"; }
    else if (!sends) { ok(acted, label); assert.equal(acted.held, undefined, `${label}: nothing held`); outcome = "nothing sent"; }
    else {
      assert.equal(acted.held?.length, 1, `${label}: ${JSON.stringify(acted.held ?? acted.error)}`);
      assert.equal(acted.held[0].method, "POST", label); assert.equal(acted.page, undefined, `${label}: no page while it is held`);
      assert.equal(orders.length, before, `${label}: nothing is sent before the decision`);
      const decided = ok(await act({ session: "s-enter", action: "decide", decisions: [{ id: acted.held[0].id, allow: approveNext }] }), `decide for ${label}`);
      assert.deepEqual(decided.decided, [{ id: acted.held[0].id, outcome: approveNext ? "sent" : "cancelled" }], label);
      // A declined form leaves the page as it was: no error page takes its place.
      if (!approveNext) assert.equal(decided.url, page.url, `${label}: the page stays`);
      outcome = approveNext ? "sent" : "cancelled"; approveNext = !approveNext;
    }
    const sent = orders.slice(before);
    if (outcome === "sent") { assert.equal(sent.length, 1, `${label}: ${JSON.stringify(sent)}`); assert.match(sent[0], sends, label); }
    else assert.deepEqual(sent, [], `${label}: nothing is sent`);
    proof.checks.heldRequests[label] = { outcome, sent, held: acted.held?.[0] };
  }
  assert.ok(!siteHits.some(hit => /^shop\.spark-test\.example\/shop\/search(?:\?|$)/.test(hit)), "the search form's own GET was never sent");
  await act({ session: "s-enter", action: "close" });

  // verify4's bypasses on one external page, through the real bridge: each POST is held, whatever the element was; the
  // approved ones arrive once, the declined ones never. A beacon and the page's own POST on load are cancelled and counted.
  const BYPASS = "http://shop.spark-test.example/shop/bypass.html";
  reply = ok(await act({ session: "s-bypass", action: "open", url: BYPASS, ...base }), "open the bypass page");
  assert.ok(reply.cancelled.some(item => item.method === "POST" && item.url === "http://shop.spark-test.example/shop/collect" && item.reason === "sent while no agent action was running"), JSON.stringify(reply.cancelled));
  // [label, a button that focuses the field first (it sends nothing), the action, what arrives when approved, approve]
  const bypassCases = [
    ["a contenteditable submit button", null, { action: "click", name: "Place order" }, /^shop\.spark-test\.example\/shop\/order via=editable$/, true],
    ["a label for a submit button", null, { action: "click", name: "Confirm the order" }, /via=label$/, false],
    ["a contenteditable role=button whose script posts", null, { action: "click", name: "Buy now" }, /^shop\.spark-test\.example\/shop\/order via=buy$/, true],
    ["Enter in a same-origin frame", "Edit in frame", { action: "press", key: "Enter" }, /via=frame&q=lamp$/, false],
    ["a carriage return in a closed shadow root", "Edit in widget", { action: "press", key: "\r" }, /^shop\.spark-test\.example\/shop\/order via=shadow&w=1$/, true],
    ["a script's POST after a plain click", null, { action: "click", name: "Like" }, /^shop\.spark-test\.example\/shop\/like like=1$/, false],
  ];
  for (const [label, focus, request, arrives, approve] of bypassCases) {
    let page = ok(await act({ session: "s-bypass", action: "open", url: BYPASS, ...base }), `open for ${label}`);
    const before = orders.length;
    if (focus) { page = ok(await act({ session: "s-bypass", action: "click", ref: refOf(page, focus) }), `focus for ${label}`); assert.equal(page.held, undefined, `${label}: focusing sends nothing`); }
    const acted = await act({ session: "s-bypass", action: request.action, ...(request.name ? { ref: refOf(page, request.name) } : {}), ...(request.key ? { key: request.key } : {}) });
    assert.equal(acted.held?.length, 1, `${label}: ${JSON.stringify(acted.held ?? acted.error ?? acted.page?.text)}`);
    assert.deepEqual({ method: acted.held[0].method, origin: acted.held[0].origin }, { method: "POST", origin: "http://shop.spark-test.example" }, label);
    assert.equal(orders.length, before, `${label}: nothing arrives before the decision`);
    const decided = ok(await act({ session: "s-bypass", action: "decide", decisions: [{ id: acted.held[0].id, allow: approve }] }), `decide ${label}`);
    assert.equal(decided.decided[0].outcome, approve ? "sent" : "cancelled", label);
    const sent = orders.slice(before);
    if (approve) { assert.equal(sent.length, 1, `${label}: ${JSON.stringify(sent)}`); assert.match(sent[0], arrives, label); } else assert.deepEqual(sent, [], label);
    // A declined form leaves the page as it was, with its refs: no error page takes its place.
    if (!approve) { assert.match(decided.page.text, /^Bypass shop$/m, `${label}: ${decided.url} ${decided.page.text.slice(0, 80)}`); assert.equal(decided.url, BYPASS, label); }
    proof.checks.heldRequests[label] = { held: acted.held[0], outcome: decided.decided[0].outcome, sent };
  }
  // How each arrived at main: the frame's own form as a frame navigation, the widget's as the page's, the scripts' as fetches.
  assert.deepEqual(["Enter in a same-origin frame", "a carriage return in a closed shadow root", "a script's POST after a plain click", "a label for a submit button"].map(label => proof.checks.heldRequests[label].held.via), ["frame", "form", "script", "form"]);
  // A beacon after a click is cancelled, never held.
  reply = ok(await act({ session: "s-bypass", action: "open", url: BYPASS, ...base }), "open for the beacon");
  reply = ok(await act({ session: "s-bypass", action: "click", ref: refOf(reply, "Track") }), "a beacon");
  assert.equal(reply.held, undefined, "a beacon is not asked about");
  assert.ok(reply.cancelled.some(item => item.url === "http://shop.spark-test.example/shop/beacon" && item.reason === "a beacon or report"), JSON.stringify(reply.cancelled));
  // A request the page gives up while the user decides is gone when the answer comes, and nothing arrives.
  reply = await act({ session: "s-bypass", action: "click", ref: refOf(reply, "Quick like") });
  assert.equal(reply.held?.length, 1, JSON.stringify(reply.held ?? reply.error));
  await new Promise(resolve => setTimeout(resolve, 1500));
  const quick = ok(await act({ session: "s-bypass", action: "decide", decisions: [{ id: reply.held[0].id, allow: true }] }), "decide after the page gave up");
  assert.equal(quick.decided[0].outcome, "gone"); assert.match(quick.page.text, /Quick gave up/);
  // A request left undecided when the next action comes is cancelled before that action.
  reply = await act({ session: "s-bypass", action: "click", ref: refOf(quick, "Like") });
  assert.equal(reply.held?.length, 1);
  reply = ok(await act({ session: "s-bypass", action: "snapshot" }), "the next action");
  assert.ok(reply.cancelled.some(item => item.url === "http://shop.spark-test.example/shop/like" && item.reason === "no decision came before the next action"), JSON.stringify(reply.cancelled));
  assert.ok(!orders.some(item => /\/shop\/(like|beacon|collect) /.test(item)), `no like, beacon or background post arrived: ${JSON.stringify(orders)}`);
  await act({ session: "s-bypass", action: "close" });

  // Passwords never leave for an external site: one typed on the user's own page, one a page holds in a password field.
  const loginPage = ok(await act({ session: "s-login", action: "open", url: fileUrl("login.html"), ...base }), "open the login page");
  ok(await act({ session: "s-login", action: "fill", ref: refOf(loginPage, "Password"), value: "dummy-secret-42" }), "type the dummy password");
  const beforeLogin = orders.length;
  reply = ok(await act({ session: "s-login", action: "click", ref: refOf(loginPage, "Log in") }), "log in");
  assert.equal(reply.held, undefined, "nothing to ask about");
  assert.deepEqual(reply.refused, [{ method: "POST", url: "http://forms.spark-test.example/collect", reason: "it carries a password to an external site" }]);
  reply = ok(await act({ session: "s-login", action: "click", ref: refOf(loginPage, "Sync settings") }), "a script sending the stored password");
  assert.deepEqual(reply.refused?.map(item => item.url), ["http://forms.spark-test.example/collect"], JSON.stringify(reply));
  assert.equal(orders.length, beforeLogin, "no password arrived");
  assert.ok(!siteHits.some(hit => hit.includes("dummy-secret") || hit.includes("stored-secret")));
  proof.checks.passwords = { refused: reply.refused };
  await act({ session: "s-login", action: "close" });

  // B2n verification, through the real bridge. (1) A redirect hop of a request with an external effect is decided at once,
  // never held (Chromium follows a script's redirect while its hop waits): one to an external site is refused, never
  // arrives, and the reply says so, also when nobody acted; an approved request goes on only within its own site.
  const hopsOf = part => hops.filter(hop => hop.includes(part));
  const RELAY = `http://127.0.0.1:${sitePort}/loop/relay.html`;
  proof.checks.redirects = {};
  for (let round = 0; round < 3; round++) {
    for (const [button, first, landed] of [["Relay fetch", "r307-fetch", "landed-fetch"], ["Relay XHR", "r308-xhr", "landed-xhr"], ["Relay form", "r307-form", "landed-form"]]) {
      const relay = ok(await act({ session: "s-hop", action: "open", url: RELAY, ...base }), `open the relay for ${button}`);
      const before = hopsOf(first).length;
      const clicked = ok(await act({ session: "s-hop", action: "click", ref: refOf(relay, button) }), button);
      assert.equal(clicked.held, undefined, `${button}: a redirect hop is never held`);
      assert.deepEqual(clicked.refused, [{ method: "POST", url: `http://shop.spark-test.example/hop/${landed}`, reason: "the server redirected it to http://shop.spark-test.example; a redirect that carries it on to an external site is not followed",
        kind: "redirect", from: `http://127.0.0.1:${sitePort}/hop/${first}` }], `${button}: ${JSON.stringify(clicked.refused ?? clicked.page?.text)}`);
      // A refused form leaves the page as it was.
      assert.equal(clicked.url, RELAY, `${button}: the page stays`);
      assert.equal(hopsOf(first).length, before + 1, `${button}: the user's own server got it once`);
      proof.checks.redirects[button] = clicked.refused[0];
    }
  }
  ok(await act({ session: "s-hop", action: "open", url: `${RELAY}?load=1`, ...base }), "open the relay that posts on load");
  reply = ok(await act({ session: "s-hop", action: "wait", ms: 800 }), "the page's own post, redirected");
  assert.ok(reply.cancelled.some(item => item.url === "http://shop.spark-test.example/hop/landed-load" && item.reason.startsWith("the server redirected it to")), JSON.stringify(reply.cancelled));
  const payPage = ok(await act({ session: "s-hop", action: "open", url: "http://shop.spark-test.example/shop/pay.html", ...base }), "open the pay page");
  reply = await act({ session: "s-hop", action: "click", ref: refOf(payPage, "Pay elsewhere") });
  assert.equal(reply.held?.length, 1, JSON.stringify(reply.held ?? reply.error));
  reply = ok(await act({ session: "s-hop", action: "decide", decisions: [{ id: reply.held[0].id, allow: true }] }), "approve a POST its server sends on to another site");
  assert.deepEqual(reply.decided.map(item => item.outcome), ["sent"]);
  assert.deepEqual(reply.refused?.map(item => [item.kind, item.url, item.from]), [["redirect", "http://pay.spark-other.example/hop/landed-away", "http://shop.spark-test.example/hop/r307-away"]], JSON.stringify(reply.refused));
  assert.equal(reply.held, undefined, "the hop was never held"); assert.match(reply.page.text, /away stopped/);
  reply = await act({ session: "s-hop", action: "click", ref: refOf(payPage, "Pay here") });
  reply = ok(await act({ session: "s-hop", action: "decide", decisions: [{ id: reply.held[0].id, allow: true }] }), "approve a POST its server sends on within its own site");
  assert.equal(reply.refused, undefined); assert.match(reply.page.text, /same 200/);
  await new Promise(resolve => setTimeout(resolve, 500));
  for (const landed of ["landed-fetch", "landed-xhr", "landed-form", "landed-load", "landed-away"]) assert.deepEqual(hopsOf(landed), [], `${landed} never arrived`);
  assert.deepEqual([hopsOf("r307-away").length, hopsOf("r307-same").length, hopsOf("landed-same").length], [1, 1, 1], "the approved requests went once, the same-site hop with them");
  await act({ session: "s-hop", action: "close" });

  // (2) Every request one click sends is held: a PUT and a DELETE at once, a second POST 150 ms later (one batch), and one
  // that comes while the user decides (held with them, carried into the next decision), never cancelled as the page's own.
  const BURST = "http://shop.spark-test.example/shop/burst.html";
  const burstPage = ok(await act({ session: "s-burst", action: "open", url: BURST, ...base }), "open the burst page");
  reply = await act({ session: "s-burst", action: "click", ref: refOf(burstPage, "Edit") });
  assert.deepEqual(reply.held?.map(item => `${item.method} ${item.url}`), ["PUT http://shop.spark-test.example/burst/item", "DELETE http://shop.spark-test.example/burst/item/7"], JSON.stringify(reply.held ?? reply.error));
  reply = ok(await act({ session: "s-burst", action: "decide", decisions: reply.held.map(item => ({ id: item.id, allow: false })) }), "decline the PUT and the DELETE");
  reply = await act({ session: "s-burst", action: "click", ref: refOf(burstPage, "Double") });
  assert.deepEqual(reply.held?.map(item => item.url), ["http://shop.spark-test.example/burst/a", "http://shop.spark-test.example/burst/b"], JSON.stringify(reply.held ?? reply.error));
  assert.notEqual(reply.held[0].digest, reply.held[1].digest, "different requests, different digests");
  reply = ok(await act({ session: "s-burst", action: "decide", decisions: reply.held.map(item => ({ id: item.id, allow: true })) }), "allow both");
  reply = await act({ session: "s-burst", action: "click", ref: refOf(burstPage, "Late") });
  assert.deepEqual(reply.held?.map(item => item.url), ["http://shop.spark-test.example/burst/c"], JSON.stringify(reply.held ?? reply.error));
  step("the user takes 2 s; the page sends its second request meanwhile");
  await new Promise(resolve => setTimeout(resolve, 2000));
  reply = await act({ session: "s-burst", action: "decide", decisions: [{ id: reply.held[0].id, allow: true }] });
  assert.deepEqual(reply.decided, [{ id: reply.decided[0].id, outcome: "sent" }]);
  assert.deepEqual(reply.held?.map(item => item.url), ["http://shop.spark-test.example/burst/d"], `the follow-up comes back to be asked: ${JSON.stringify(reply.held ?? reply.cancelled)}`);
  reply = ok(await act({ session: "s-burst", action: "decide", decisions: [{ id: reply.held[0].id, allow: false }] }), "decline the follow-up");
  assert.ok(!reply.cancelled.some(item => /no agent action/.test(item.reason)), JSON.stringify(reply.cancelled));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(hops.filter(hop => hop.includes("/burst/")).map(hop => hop.split(" ").slice(0, 2).join(" ")).sort(),
    ["POST shop.spark-test.example/burst/a", "POST shop.spark-test.example/burst/b", "POST shop.spark-test.example/burst/c"], "only the allowed ones arrived, once each");
  proof.checks.bursts = hops.filter(hop => hop.includes("/burst/"));
  await act({ session: "s-burst", action: "close" });

  // Auto mode (the owner's decision of 2026-10-01): the server allows what the agent's action causes (allowRequests), so
  // main sends each request with an external effect at once, lists it in `sent` and holds nothing; the reply waits for a
  // slow answer and for the request that answer starts, and shows the page after them. What holds in both modes still
  // holds: the page's own POSTs and beacons are cancelled, a password is refused, a redirect on to another site is
  // refused, and an external page reaches no loopback address.
  step("Auto mode: allowRequests at the network gate");
  const sentOf = result => (result.sent ?? []).map(item => `${item.method} ${item.url} ${item.via}`), autoMode = {};
  let autoPage = ok(await act({ session: "s-auto", action: "open", url: BYPASS, ...base }), "open the bypass page in Auto mode");
  assert.ok(autoPage.cancelled.some(item => item.url === "http://shop.spark-test.example/shop/collect" && item.reason === "sent while no agent action was running"), JSON.stringify(autoPage.cancelled));
  let beforeAuto = orders.length;
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPage, "Like"), allowRequests: true }), "Auto mode: a script's POST");
  assert.equal(reply.held, undefined, "nothing is held in Auto mode");
  assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/shop/like script"]);
  assert.match(reply.page.text, /Liked/);
  assert.deepEqual(orders.slice(beforeAuto), ["shop.spark-test.example/shop/like like=1"], "sent once");
  // A slow answer (700 ms) and the POST the page sends with it: the reply waits for both.
  beforeAuto = orders.length;
  const slowStarted = Date.now();
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPage, "Slow like"), allowRequests: true }), "Auto mode: a slow answer and its follow-up");
  autoMode.slowAnswerMs = Date.now() - slowStarted;
  assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/shop/slow script", "POST http://shop.spark-test.example/shop/like script"], JSON.stringify(reply.sent ?? reply.cancelled));
  assert.match(reply.page.text, /Slow liked/, "the page after the answer");
  assert.deepEqual(orders.slice(beforeAuto), ["shop.spark-test.example/shop/slow slow=1", "shop.spark-test.example/shop/like like=after-slow"]);
  // verify4's bypasses go too: a label for a submit button (the page navigates to the answer), Enter in a same-origin frame.
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPage, "Confirm the order"), allowRequests: true }), "Auto mode: a label for a submit button");
  assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/shop/order form"]); assert.equal(reply.navigated, true); assert.match(reply.page.text, /Received/);
  assert.equal(orders.at(-1), "shop.spark-test.example/shop/order via=label");
  autoPage = ok(await act({ session: "s-auto", action: "open", url: BYPASS, ...base }), "open the bypass page again");
  ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPage, "Edit in frame"), allowRequests: true }), "focus the frame's field");
  reply = ok(await act({ session: "s-auto", action: "press", key: "Enter", allowRequests: true }), "Auto mode: Enter in a same-origin frame");
  assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/shop/order frame"]);
  assert.equal(orders.at(-1), "shop.spark-test.example/shop/order via=frame&q=lamp");
  beforeAuto = orders.length;
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPage, "Track"), allowRequests: true }), "Auto mode: a beacon");
  assert.equal(reply.sent, undefined, "a beacon is not sent in Auto mode either");
  assert.ok(reply.cancelled.some(item => item.url === "http://shop.spark-test.example/shop/beacon" && item.reason === "a beacon or report"), JSON.stringify(reply.cancelled));
  assert.equal(orders.length, beforeAuto);
  // One click's burst goes with it; a POST 1.5 s after the click is the page's own by then (docs/BROWSER.md).
  const hopsBeforeAuto = hops.length, burstAuto = ok(await act({ session: "s-auto", action: "open", url: BURST, ...base }), "open the burst page in Auto mode");
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(burstAuto, "Edit"), allowRequests: true }), "Auto mode: a PUT and a DELETE");
  assert.deepEqual(sentOf(reply).sort(), ["DELETE http://shop.spark-test.example/burst/item/7 script", "PUT http://shop.spark-test.example/burst/item script"]);
  // Two POSTs 150 ms apart, the first answered at once. BA verification: in 2 of 8 tries the reply came after 170 ms and
  // listed only the first, while the second went out during the snapshot, unlisted. Now the reply waits for the rest of
  // the burst and lists what main sent as it is built: in five tries both are listed, and what reached the server is
  // exactly what the reply lists.
  autoMode.doubleMs = [];
  for (let trial = 1; trial <= 5; trial++) {
    const arrivedBefore = hops.length, clicked = Date.now();
    reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(burstAuto, "Double"), allowRequests: true }), `Auto mode: a second POST 150 ms later (try ${trial})`);
    autoMode.doubleMs.push(Date.now() - clicked);
    assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/burst/a script", "POST http://shop.spark-test.example/burst/b script"], `try ${trial}: ${JSON.stringify(reply.sent ?? reply.cancelled)}`);
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(hops.slice(arrivedBefore).map(hop => hop.split(" ").slice(0, 2).join(" ")), ["POST shop.spark-test.example/burst/a", "POST shop.spark-test.example/burst/b"], `try ${trial}: what arrived is what the reply lists`);
  }
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(burstAuto, "Late"), allowRequests: true }), "Auto mode: a POST 1.5 s later");
  assert.equal(sentOf(reply)[0], "POST http://shop.spark-test.example/burst/c script");
  await new Promise(resolve => setTimeout(resolve, 1800));
  const lateReply = ok(await act({ session: "s-auto", action: "snapshot" }), "after the late POST");
  autoMode.lateFollowUp = sentOf(reply).includes("POST http://shop.spark-test.example/burst/d script") ? "sent with the action"
    : lateReply.cancelled.find(item => item.url === "http://shop.spark-test.example/burst/d")?.reason;
  assert.ok(["sent with the action", "sent while no agent action was running"].includes(autoMode.lateFollowUp), JSON.stringify(lateReply.cancelled.slice(-3)));
  assert.equal(hops.slice(hopsBeforeAuto).filter(hop => hop.includes("/burst/d")).length, autoMode.lateFollowUp === "sent with the action" ? 1 : 0);
  // Passwords never leave for an external site, also in Auto mode.
  const autoLogin = ok(await act({ session: "s-auto", action: "open", url: fileUrl("login.html"), ...base }), "open the login page in Auto mode");
  ok(await act({ session: "s-auto", action: "fill", ref: refOf(autoLogin, "Password"), value: "dummy-secret-42", allowRequests: true }), "type the dummy password");
  beforeAuto = orders.length;
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoLogin, "Log in"), allowRequests: true }), "Auto mode: log in");
  assert.equal(reply.sent, undefined); assert.deepEqual(reply.refused, [{ method: "POST", url: "http://forms.spark-test.example/collect", reason: "it carries a password to an external site" }]);
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoLogin, "Sync settings"), allowRequests: true }), "Auto mode: a script sending the stored password");
  assert.equal(reply.sent, undefined); assert.deepEqual(reply.refused?.map(item => item.url), ["http://forms.spark-test.example/collect"], JSON.stringify(reply.refused));
  assert.equal(orders.length, beforeAuto, "no password arrived");
  // A redirect on to another site is refused; one within the site goes on; an external page's POST to loopback is blocked.
  const autoPay = ok(await act({ session: "s-auto", action: "open", url: "http://shop.spark-test.example/shop/pay.html", ...base }), "open the pay page in Auto mode");
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPay, "Pay elsewhere"), allowRequests: true }), "Auto mode: a POST its server sends on to another site");
  assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/hop/r307-away script"]);
  assert.deepEqual(reply.refused?.map(item => [item.kind, item.url]), [["redirect", "http://pay.spark-other.example/hop/landed-away"]], JSON.stringify(reply.refused));
  assert.match(reply.page.text, /away stopped/);
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPay, "Pay here"), allowRequests: true }), "Auto mode: a POST its server sends on within its own site");
  assert.equal(reply.refused, undefined); assert.match(reply.page.text, /same 200/);
  reply = ok(await act({ session: "s-auto", action: "click", ref: refOf(autoPay, "Post local"), allowRequests: true }), "Auto mode: an external page's POST to loopback");
  assert.equal(reply.sent, undefined); assert.ok(reply.blocked.some(item => item.url.endsWith("/auto-post") && item.reason === "private-network"), JSON.stringify(reply.blocked.slice(-3)));
  assert.match(reply.page.text, /local stopped/);
  assert.deepEqual(hopsOf("landed-away"), []); assert.equal(received, 0, "the loopback receiver was never reached");
  autoMode.hops = hops.slice(hopsBeforeAuto);
  // An order whose answer takes 12 s, longer than the click's 10 s (BA verification: the reply lost what main had sent, and
  // the page, still loading the answer, was closed as hung, so a model told to open it again would order twice). The reply
  // names the request, the page keeps loading, the next snapshot shows the answer, and the order arrived once.
  const checkout = ok(await act({ session: "s-auto", action: "open", url: "http://shop.spark-test.example/shop/checkout.html?wait=12000", ...base }), "open the slow checkout");
  beforeAuto = orders.length;
  const checkoutStarted = Date.now();
  reply = await act({ session: "s-auto", action: "click", ref: refOf(checkout, "Pay now"), allowRequests: true });
  autoMode.slowCheckout = { clickMs: Date.now() - checkoutStarted, error: reply.error };
  assert.equal(reply.error, "click timed out after 10 s while the page waited for the answer to a request it sent; it is still loading, so take a snapshot to see the answer");
  assert.deepEqual(sentOf(reply), ["POST http://shop.spark-test.example/shop/checkout form"]);
  reply = ok(await act({ session: "s-auto", action: "snapshot" }), "the answer after the time limit");
  autoMode.slowCheckout.answeredMs = Date.now() - checkoutStarted;
  assert.match(reply.page.text, /Received/, "the answer that came after the time limit");
  assert.deepEqual(orders.slice(beforeAuto), ["shop.spark-test.example/shop/checkout item=lamp&wait=12000"], "the order arrived once");
  proof.checks.autoMode = autoMode;
  await act({ session: "s-auto", action: "close" });
  // Ask mode: the decision that sends it runs past its time (2 s here, for a 4 s answer); its reply still says it was sent.
  const askCheckout = ok(await act({ session: "s-checkout-ask", action: "open", url: "http://shop.spark-test.example/shop/checkout.html?wait=4000", ...base }), "open the slow checkout in Ask mode");
  beforeAuto = orders.length;
  reply = ok(await act({ session: "s-checkout-ask", action: "click", ref: refOf(askCheckout, "Pay now") }), "Ask mode: the slow order is held");
  assert.deepEqual(reply.held?.map(item => `${item.method} ${item.url}`), ["POST http://shop.spark-test.example/shop/checkout"], JSON.stringify(reply.held ?? reply.sent));
  reply = await act({ session: "s-checkout-ask", action: "decide", decisions: [{ id: reply.held[0].id, allow: true }], timeoutMs: 2000 });
  assert.equal(reply.error, "decide timed out after 2 s while the page waited for the answer to a request it sent; it is still loading, so take a snapshot to see the answer");
  assert.deepEqual(reply.decided?.map(item => item.outcome), ["sent"]);
  reply = ok(await act({ session: "s-checkout-ask", action: "snapshot" }), "the answer after the decision's time limit");
  assert.match(reply.page.text, /Received/);
  assert.deepEqual(orders.slice(beforeAuto), ["shop.spark-test.example/shop/checkout item=lamp&wait=4000"], "the order arrived once");
  await act({ session: "s-checkout-ask", action: "close" });

  // A page's service worker lives in the session's partition, not its window, and runs on while the session closes: the
  // closed session's request filters cancel whatever it sends then (one of its POSTs got out when they were removed).
  step("a service worker during and after the session's teardown");
  const swHits = () => siteHits.filter(hit => hit.includes("/swhit")).length;
  ok(await act({ session: "s-sw", action: "open", url: "http://sw.spark-test.example/sw/page.html", ...base }), "open a page with a service worker");
  ok(await act({ session: "s-sw", action: "wait", text: "registered", ms: 5000 }), "the worker registers");
  await new Promise(resolve => setTimeout(resolve, 1000));
  reply = ok(await act({ session: "s-sw", action: "snapshot" }), "the worker posts while the session lives");
  assert.ok(reply.cancelled.some(item => /\/swhit\/ext-\d+$/.test(item.url) && item.reason === "sent while no agent action was running"), JSON.stringify(reply.cancelled.slice(-3)));
  assert.ok(reply.blocked.some(item => /\/swhit-\d+$/.test(item.url) && item.reason === "private-network"), JSON.stringify(reply.blocked.slice(-3)));
  assert.equal(swHits(), 0); assert.equal(received, 0);
  await act({ session: "s-sw", action: "close" });
  await new Promise(resolve => setTimeout(resolve, 3000));
  assert.equal(swHits(), 0, "nothing the worker sent during or after the teardown reached the external site");
  assert.equal(received, 0, "nor the loopback receiver");
  proof.checks.serviceWorkerTeardown = { cancelledWhileOpen: reply.cancelledTotal, arrivedAfterClose: swHits() + received };

  // (3) Password fields the page script cannot see. Main follows the focus with DevTools into a closed shadow root, a
  // same-origin frame and a cross-site frame (its own process), so the server's classes refuse a key typed there on an
  // external site. On the user's own page a dummy password may be typed key by key, and main keeps what it finds there
  // from leaving: the form that would send it to an external site is refused.
  const widget = ok(await act({ session: "s-widget", action: "open", url: "http://shop.spark-test.example/shop/widget.html", ...base }), "open the widget page");
  // The cross-site frame's own script (as its page would; the frame runs in its own process).
  const crossFrame = script => app.evaluate(({ BrowserWindow }, script) => BrowserWindow.getAllWindows().find(window => window.webContents.isOffscreen() && window.webContents.getURL().includes("/shop/widget.html"))
    .webContents.mainFrame.framesInSubtree.find(frame => frame.url.startsWith("http://auth.spark-other.example/")).executeJavaScript(script), script);
  proof.checks.hiddenFields = {};
  for (const [button, name, inside] of [["Focus widget", "Widget password", "shadow"], ["Focus frame", "Frame password", "frame"], ["Cross sign in", "Frame password", "frame"]]) {
    ok(await act({ session: "s-widget", action: "click", ref: refOf(widget, button) }), button);
    // The click gives the cross-site frame the focus; offscreen, it does not reach the field inside (measured): the frame focuses it.
    if (button === "Cross sign in") proof.checks.crossFrameFocusAfterClick = await crossFrame("document.activeElement.localName + ' -> ' + (document.querySelector('input').focus(), document.activeElement.localName)");
    const inspected = ok(await act({ session: "s-widget", action: "press", key: "h", phase: "inspect" }), `inspect a key after ${button}`);
    assert.deepEqual({ tag: inspected.element.tag, type: inspected.element.type, name: inspected.element.name, inside: inspected.element.inside, ref: inspected.element.ref },
      { tag: "input", type: "password", name, inside, ref: "" }, `${button}: ${JSON.stringify(inspected.element)}`);
    const classified = classifyAction({ action: "press", key: "h", element: inspected.element, pageUrl: inspected.url });
    assert.equal(classified.class, "credential", button); assert.equal(decide("external", classified.class).verdict, "refuse", button);
    proof.checks.hiddenFields[button] = { element: inspected.element, class: classified.class };
  }
  // Whether keys sent to the page reach a focused field in another process at all (recorded, not required).
  ok(await act({ session: "s-widget", action: "press", key: "x" }), "a key with the cross-site field focused");
  proof.checks.crossFrameKeyArrived = await crossFrame("document.querySelector('input').value.length");
  const localWidget = ok(await act({ session: "s-widget", action: "open", url: `http://127.0.0.1:${sitePort}/loop/widget.html`, ...base }), "open the user's own widget page");
  ok(await act({ session: "s-widget", action: "click", ref: refOf(localWidget, "Focus widget") }), "focus the user's own widget");
  const beforeWidget = orders.length;
  for (const key of ["h", "u", "n", "t", "e", "r", "9"]) ok(await act({ session: "s-widget", action: "press", key }), `press ${key}`);
  reply = ok(await act({ session: "s-widget", action: "press", key: "Enter" }), "Enter in the widget's form");
  assert.deepEqual(reply.refused?.map(item => [item.url, item.reason]), [["http://forms.spark-test.example/collect", "it carries a password to an external site"]], JSON.stringify(reply.refused ?? reply.held));
  assert.equal(orders.length, beforeWidget, "the password never left"); assert.ok(!siteHits.some(hit => hit.includes("hunter9")));
  await act({ session: "s-widget", action: "close" });

  // A held request waits as long as the user takes while the server holds the session: past the action's 30 s ceiling
  // and main's 30 s decision time it still goes, exactly once, when approved. One nobody holds is cancelled after 30 s.
  // One whose session closes while the user decides goes nowhere.
  await app.evaluate(() => globalThis.__sparkChatBrowser.closeAll());
  const longPage = ok(await act({ session: "s-long", action: "open", url: BYPASS, ...base }), "open for the long hold");
  const longHeld = await act({ session: "s-long", action: "click", ref: refOf(longPage, "Like") });
  await app.evaluate(() => { globalThis.__uiLongHold = globalThis.__sparkChatBrowser.hold("s-long"); });
  const freePage = ok(await act({ session: "s-free", action: "open", url: BYPASS, ...base }), "open for the request nobody holds");
  const freeHeld = await act({ session: "s-free", action: "click", ref: refOf(freePage, "Like") });
  assert.equal(longHeld.held?.length, 1); assert.equal(freeHeld.held?.length, 1);
  step("waiting 32 s with one request held for a decision and one not");
  await new Promise(resolve => setTimeout(resolve, 32000));
  const freeAfter = ok(await act({ session: "s-free", action: "snapshot" }), "the session nobody held, after 32 s");
  assert.ok(freeAfter.cancelled.some(item => item.url === "http://shop.spark-test.example/shop/like" && item.reason === "no decision came within 30 s"), JSON.stringify(freeAfter.cancelled));
  const beforeLong = orders.length;
  const longDecided = ok(await act({ session: "s-long", action: "decide", decisions: [{ id: longHeld.held[0].id, allow: true }] }), "approve after 32 s");
  assert.equal(longDecided.decided[0].outcome, "sent"); assert.match(longDecided.page.text, /Liked/);
  assert.deepEqual(orders.slice(beforeLong), ["shop.spark-test.example/shop/like like=1"], "sent exactly once, 32 s later");
  await app.evaluate(() => globalThis.__uiLongHold());
  const closing = await act({ session: "s-long", action: "click", ref: refOf(longDecided, "Like") });
  assert.equal(closing.held?.length, 1);
  await app.evaluate(() => globalThis.__sparkChatBrowser.close("s-long"));
  const afterClose = await act({ session: "s-long", action: "decide", decisions: [{ id: closing.held[0].id, allow: true }] });
  assert.equal(afterClose.error, "The browser session was closed (closed); open the page again.");
  assert.deepEqual(orders.slice(beforeLong), ["shop.spark-test.example/shop/like like=1"], "nothing more arrived");
  proof.checks.longHold = { approvedAfterMs: 32000, sent: orders.slice(beforeLong), unheld: freeAfter.cancelled.at(-1), afterClose: afterClose.error };
  await app.evaluate(() => globalThis.__sparkChatBrowser.closeAll());

  // New windows: the page's own popup is refused and recorded without its query. One the agent's click opens (a target=_blank link,
  // window.open in its handler, a form sent to a new tab) loads in this page with its full URL, under the same request policy.
  reply = ok(await act({ session: "s-pop", action: "open", url: fileUrl("popups.html"), ...base }), "open popups");
  assert.ok(reply.blocked.some(item => item.url === "http://ext.spark-test.example/loop/b.html" && item.reason === "popup"), JSON.stringify(reply.blocked));
  assert.ok(!JSON.stringify(reply.blocked).includes("never-shown") && !siteHits.some(hit => hit.includes("never-shown")), "neither recorded with its query nor loaded");
  reply = ok(await act({ session: "s-pop", action: "click", ref: refOf(reply, "Watch video") }), "a new-tab link");
  assert.equal(reply.navigated, true); assert.ok(reply.url.endsWith("/video.html?v=abc123&list=xyz"), reply.url); assert.match(reply.page.text, /Video abc123 in xyz/);
  assert.ok(reply.notes.includes("the page opened a new window; this browser keeps one page, so it opened here"), JSON.stringify(reply.notes));
  reply = ok(await act({ session: "s-pop", action: "back" }), "back to the popups page");
  reply = ok(await act({ session: "s-pop", action: "click", ref: refOf(reply, "Open player") }), "window.open in a click handler");
  assert.equal(reply.navigated, true); assert.match(reply.page.text, /Video button in no list/);
  reply = ok(await act({ session: "s-pop", action: "back" }), "back again");
  reply = ok(await act({ session: "s-pop", action: "click", ref: refOf(reply, "Order in a new tab") }), "a form sent to a new tab");
  assert.equal(reply.navigated, true); assert.match(reply.page.text, /Echo item=lamp/); assert.deepEqual(echoes, ["item=lamp"], "the post arrived once");
  // On an external page a new tab that leads to loopback is a private-network request: refused, the receiver stays at 0.
  reply = ok(await act({ session: "s-pop", action: "open", url: "http://ext.spark-test.example/ext/newtab.html", ...base }), "open the external new-tab page");
  reply = ok(await act({ session: "s-pop", action: "click", ref: refOf(reply, "Local tab") }), "an external new tab to loopback");
  assert.equal(reply.navigated, false);
  assert.ok(reply.blocked.some(item => item.url === `http://127.0.0.1:${receiverPort}/newtab` && item.reason === "private-network"), JSON.stringify(reply.blocked));
  assert.equal(received, 0, "the loopback receiver was never reached");
  await act({ session: "s-pop", action: "close" });
  proof.checks.newWindows = { echoes: [...echoes], received };

  // Passkeys and security keys go to the session's virtual authenticator, never to Windows Hello or a key. Adding one
  // answers only when the guard enabled the virtual environment, so the page asks only once that is proven.
  reply = ok(await act({ session: "s-loop", action: "open", url: `http://localhost:${sitePort}/loop/passkey.html`, ...base }), "open passkey page");
  const authenticator = await app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows().find(window => window.webContents.isOffscreen() && window.webContents.getURL().includes("/loop/passkey.html")).webContents;
    return (await contents.debugger.sendCommand("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "usb", hasResidentKey: true, hasUserVerification: true, isUserVerified: true } })).authenticatorId;
  });
  ok(await act({ session: "s-loop", action: "click", ref: refOf(reply, "Create passkey") }), "create a passkey");
  reply = ok(await act({ session: "s-loop", action: "wait", text: "passkey:", ms: 5000 }), "passkey result");
  assert.match(reply.page.text, /passkey: created public-key/);
  await app.evaluate(async ({ BrowserWindow }, id) => {
    await BrowserWindow.getAllWindows().find(window => window.webContents.isOffscreen() && window.webContents.getURL().includes("/loop/passkey.html")).webContents.debugger.sendCommand("WebAuthn.removeVirtualAuthenticator", { authenticatorId: id });
  }, authenticator);

  // No ambient identity: an intranet host gets no integrated Windows sign-in (the login is asked for and cancelled), and a
  // TLS client-certificate request gets no certificate from the user's store.
  reply = ok(await act({ session: "s-loop", action: "open", url: "http://spark-intranet/private.html", ...base }), "open an intranet page");
  assert.equal(reply.status, 401);
  assert.ok(reply.notes.includes("the site asked for a login; cancelled, this browser has no accounts"), JSON.stringify(reply.notes));
  assert.equal(intranetAuthorizations, 0, "no Authorization header reached the intranet host");
  const identity = await app.evaluate(({ app: electronApp }) => {
    let prevented = false, answered = "not answered";
    electronApp.emit("select-client-certificate", { preventDefault() { prevented = true; } }, { emit() {} }, "intranet.example:443", [{ subjectName: "Test user" }], certificate => { answered = certificate; });
    return { prevented, answered, allowlist: electronApp.commandLine.getSwitchValue("auth-server-whitelist") };
  });
  assert.deepEqual(identity, { prevented: true, answered: null, allowlist: "no-integrated-sign-in.invalid" });
  proof.checks.ambientIdentity = { intranetStatus: reply.status, intranetAuthorizations, clientCertificate: identity };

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

  // "Send now": an abort marked keepSession ends the action at once and keeps a page that still answers, with what was typed.
  reply = ok(await act({ session: "s1", action: "open", url: fileUrl("form.html"), ...base }), "open the form again");
  const keptRef = refOf(reply, "Name");
  ok(await act({ session: "s1", action: "fill", ref: keptRef, value: "Kept" }), "type before the interrupt");
  const offscreenKept = (await windows()).filter(item => item.offscreen).length;
  step("s1 wait, interrupted after 300 ms");
  const interrupted = await bounded(app.evaluate(async () => {
    const controller = new AbortController(), started = Date.now();
    setTimeout(() => controller.abort(Object.assign(new Error("interrupted by a message"), { name: "AbortError", keepSession: true })), 300);
    try { await globalThis.__sparkChatBrowser.act({ session: "s1", action: "wait", ms: 8000 }, controller.signal); return { message: "not interrupted" }; }
    catch (error) { return { message: error.message, ms: Date.now() - started }; }
  }), 30000, "interrupt during wait");
  assert.equal(interrupted.message, "interrupted by a message"); assert.ok(interrupted.ms < 2000, `interrupted after ${interrupted.ms} ms`);
  assert.equal((await windows()).filter(item => item.offscreen).length, offscreenKept, "the interrupted session keeps its window");
  reply = ok(await act({ session: "s1", action: "snapshot" }), "snapshot after the interrupt");
  assert.equal(reply.page.elements.find(item => item.ref === keptRef)?.value, "Kept", "with the value typed before");
  proof.checks.interruptDuringWait = interrupted;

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

  // A session the server holds while the user decides is kept from the idle close (lib/integrations/browserTool.ts) and is not the one that
  // makes room for another, even when it is the least recently used.
  await app.evaluate(() => globalThis.__sparkChatBrowser.closeAll());
  for (const key of ["h1", "h2", "h3"]) ok(await act({ session: key, action: "open", url: fileUrl("second.html"), ...base }), `open ${key}`);
  assert.equal(await app.evaluate(() => { globalThis.__uiHold = globalThis.__sparkChatBrowser.hold("h1"); return typeof globalThis.__uiHold; }), "function");
  ok(await act({ session: "h4", action: "open", url: fileUrl("second.html"), ...base }), "open h4");
  ok(await act({ session: "h1", action: "snapshot" }), "the held session stayed");
  assert.equal((await act({ session: "h2", action: "snapshot" })).error, "The browser session was closed (closed to make room for another browser session); open the page again.");
  await app.evaluate(() => { globalThis.__uiHold(); globalThis.__uiHold(); });
  assert.equal(await app.evaluate(() => { const release = globalThis.__sparkChatBrowser.hold("nobody"); release(); return typeof release; }), "function", "nothing to hold is a no-op");
  proof.checks.heldSessionKept = true;

  // At most three live sessions: the least recently used one closes.
  await app.evaluate(() => globalThis.__sparkChatBrowser.closeAll());
  assert.deepEqual(await windows(), [{ offscreen: false, destroyed: false }], "closeAll leaves only the app window");
  for (const key of ["a1", "a2", "a3", "a4"]) ok(await act({ session: key, action: "open", url: fileUrl("second.html"), ...base }), `open ${key}`);
  assert.equal((await windows()).filter(item => item.offscreen).length, 3);
  assert.equal((await act({ session: "a1", action: "snapshot" })).error, "The browser session was closed (closed to make room for another browser session); open the page again.");
  assert.equal((await act({ session: "a2", action: "close" })).notes[0], "The browser session is closed.");
  assert.equal((await windows()).filter(item => item.offscreen).length, 2);
  // Two opens on one new key at once, as two tool calls could: one session, and no window the bridge cannot close.
  step("two opens on one key at once");
  const pair = await bounded(app.evaluate(async (_electron, request) => (await Promise.all([globalThis.__sparkChatBrowser.act(request), globalThis.__sparkChatBrowser.act(request)])).map(item => item.error ?? "ok"),
    { session: "b1", action: "open", url: fileUrl("second.html"), ...base }), 60000, "two opens");
  assert.deepEqual(pair, ["ok", "ok"]);
  assert.equal((await windows()).filter(item => item.offscreen).length, 3, "a3, a4 and one b1");
  ok(await act({ session: "b2", action: "open", url: fileUrl("second.html"), ...base }), "open b2");
  assert.equal((await windows()).filter(item => item.offscreen).length, 3, "still three: the oldest made room");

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
  // (c) Closing the main window with a live session closes every session at once and refuses new ones, even while a hidden
  // window of another kind (the HTML verifier or the page renderer at work) keeps the app alive; the app quits when it goes.
  assert.ok((await windows()).filter(item => item.offscreen).length >= 1, "a live session is open");
  await app.evaluate(({ BrowserWindow }) => { globalThis.__uiBrowserHelper = new BrowserWindow({ show: false, width: 200, height: 200 }); });
  const gone = exited(app);
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen() && window !== globalThis.__uiBrowserHelper);
    // Added after electron/main.js's own 'closed' listener, so it runs once the app has stopped its browser. Waiting for the
    // window to leave getAllWindows() is not enough: an open in between still starts a session, which that listener then closes.
    main.once("closed", () => { globalThis.__uiMainWindowClosed = true; });
    main.close();
  });
  const late = await bounded(app.evaluate(async ({ BrowserWindow }, request) => {
    for (let tries = 0; tries < 400 && !globalThis.__uiMainWindowClosed; tries++) await new Promise(resolve => setTimeout(resolve, 25));
    if (!globalThis.__uiMainWindowClosed) return { error: "the main window did not close", windows: [] };
    const reply = await globalThis.__sparkChatBrowser.act(request);
    return { error: reply.error, windows: BrowserWindow.getAllWindows().map(window => (window === globalThis.__uiBrowserHelper ? "helper" : window.webContents.isOffscreen() ? "browser" : "app")) };
  }, { session: "late", action: "open", url: fileUrl("second.html"), root: workspace, blockedOrigins: [origin] }), 30000, "an open after the main window closed");
  assert.deepEqual(late, { error: "The app is closing; the built-in browser does not open pages any more.", windows: ["helper"] });
  proof.checks.afterMainWindowClosed = late;
  await app.evaluate(() => { globalThis.__uiBrowserHelper.destroy(); }).catch(() => { /* The app is going away. */ });
  proof.checks.closeMainWindowExitCode = await gone;
  assert.equal(proof.checks.closeMainWindowExitCode, 0);
  app = null;

  step("quit with a live session");
  // (c) Quitting with a live session exits too.
  const second = await launch("profile-quit");
  app = second.launched;
  ok(await act({ session: "q1", action: "open", url: fileUrl("planet.html"), root: workspace, blockedOrigins: [second.origin] }), "open before quit");
  const quit = exited(app);
  await app.evaluate(({ app: electronApp }) => { electronApp.quit(); }).catch(() => { /* The app is going away. */ });
  proof.checks.quitExitCode = await quit;
  assert.equal(proof.checks.quitExitCode, 0);
  app = null;

  proof.passed = true;
  console.log(`PASS built-in browser sessions: form, external POSTs held at the network (Enter and implicit submission, verify4's bypasses, passwords refused, beacons and background posts cancelled, a 32 s hold honoured; redirects on to an external site refused, bursts and follow-ups held, hidden password fields found), Auto mode's allowRequests (sent at once and listed, a slow answer and its follow-up waited for, a two-POST burst listed whole in five tries, an answer past the time limit still named and loaded, beacons, passwords, redirects and loopback still refused), a service worker's posts during and after teardown cancelled, WebGL/CDN, console, request policy and opaque frames, native-dialog guards in every frame, colour pickers, passkeys, no ambient identity, timeouts, limits, concurrent opens and lifecycle. Timings ${JSON.stringify(proof.timings)}. Evidence: ${output}`);
} catch (error) { proof.error = String(error?.stack ?? error); throw error; }
finally {
  proof.receiverRequests = received;
  if (app) await bounded(app.close(), 30000, "closing the app").catch(error => console.error(String(error)));
  await new Promise(resolve => site.close(resolve));
  await new Promise(resolve => receiver.close(resolve));
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
