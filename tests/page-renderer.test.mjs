import test from "node:test";
import assert from "node:assert/strict";
import { MAX_RENDERED_CHARS, createPageRenderer, renderRequestAllowed } from "../electron/page-renderer.js";

/**
 * fetch_page's hidden Chromium window (electron/page-renderer.js), played with stand-ins for Electron's session and
 * BrowserWindow. Until 2026-10-21 it had none of these handlers, and Electron's default allows.
 */
function fakeElectron({ load = async () => {}, html = "<html><body>Rendered</body></html>", proxy = "DIRECT" } = {}) {
  const sessions = [], windows = [];
  const session = {
    fromPartition(name, options) {
      const ses = { name, options, handlers: {}, events: {}, cleared: 0, closed: 0, requestListener: undefined, headersListener: undefined,
        setPermissionCheckHandler(fn) { this.handlers.check = fn; },
        setPermissionRequestHandler(fn) { this.handlers.request = fn; },
        setDevicePermissionHandler(fn) { this.handlers.device = fn; },
        on(event, fn) { this.events[event] = fn; },
        webRequest: { onBeforeRequest: fn => { ses.requestListener = fn; }, onHeadersReceived: fn => { ses.headersListener = fn; } },
        async resolveProxy() { return proxy; },
        async closeAllConnections() { this.closed++; },
        async clearStorageData() { this.cleared++; } };
      sessions.push(ses); return ses;
    },
  };
  class BrowserWindow {
    constructor(options) {
      this.options = options; this.destroyed = false; this.events = {}; this.worlds = []; windows.push(this);
      const view = this;
      // The isolated world runs the renderer's script against the document; the main world would hand back the page whole.
      this.webContents = { muted: false, setAudioMuted(value) { this.muted = value; }, setWindowOpenHandler(fn) { view.openHandler = fn; },
        on(event, fn) { view.events[event] = fn; }, getURL: () => view.loaded, executeJavaScript: async () => html,
        executeJavaScriptInIsolatedWorld: async (world, [script]) => { view.worlds.push(world); return new Function("document", `return ${script.code}`)({ documentElement: { outerHTML: html } }); } };
    }
    async loadURL(url) { this.loaded = url; await load(url, this); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  return { electron: { BrowserWindow, session }, sessions, windows };
}
const ask = (listener, details) => new Promise(resolve => listener(details, resolve));
const prevented = (handler, ...args) => { let stopped = false; handler({ preventDefault: () => { stopped = true; } }, ...args); return stopped; };

test("each render gets its own sandboxed, cache-less session, cleared afterwards", async () => {
  const { electron, sessions, windows } = fakeElectron();
  const render = createPageRenderer(electron, { resolve: async () => [{ address: "93.184.215.14", family: 4 }] });
  const first = await render("https://example.org/app", 2000);
  assert.equal(first.html, "<html><body>Rendered</body></html>");
  await render("https://example.org/other", 2000);
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0].name, sessions[1].name, "never shared between calls");
  for (const ses of sessions) {
    assert.match(ses.name, /^spark-render-[0-9a-f-]{36}$/);
    assert.deepEqual(ses.options, { cache: false });
    assert.equal(ses.cleared, 1); assert.equal(ses.closed, 1);
    assert.equal(ses.requestListener, null, "the request listener is removed");
    assert.equal(ses.headersListener, null, "and the response listener");
  }
  const preferences = windows[0].options.webPreferences;
  assert.equal(preferences.session, sessions[0]);
  assert.equal(windows[0].options.show, false);
  for (const [key, value] of Object.entries({ sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false, disableDialogs: true })) {
    assert.equal(preferences[key], value, key);
  }
  assert.equal(preferences.partition, undefined, "the session is the isolated one, not a named partition");
  assert.equal(windows[0].webContents.muted, true);
  assert.ok(windows.every(view => view.destroyed));
});

test("every permission, device, download and pop-up is refused, and navigation stays on the web", async () => {
  const { electron, sessions, windows } = fakeElectron();
  await createPageRenderer(electron, { resolve: async () => [{ address: "93.184.215.14", family: 4 }] })("https://example.org/", 2000);
  const ses = sessions[0], view = windows[0];
  for (const permission of ["media", "openExternal", "notifications", "geolocation", "clipboard-read", "display-capture", "local-network-access", "fullscreen"]) {
    assert.equal(ses.handlers.check(null, permission, "https://example.org", {}), false, permission);
    assert.equal(await new Promise(resolve => ses.handlers.request(null, permission, resolve, { externalURL: "ms-settings:privacy" })), false, permission);
  }
  assert.equal(ses.handlers.device({ deviceType: "usb" }), false);
  assert.equal(prevented(ses.events["will-download"], { getURL: () => "https://example.org/setup.exe" }), true);
  let chosen = "untouched";
  assert.equal(prevented(ses.events["select-usb-device"], {}, value => { chosen = value; }), true);
  assert.equal(chosen, undefined, "no device is picked");
  assert.deepEqual(view.openHandler({ url: "https://example.org/popup" }), { action: "deny" });
  assert.equal(prevented(view.events["will-navigate"], "https://example.org/next"), false);
  for (const target of ["mailto:someone@example.org", "ms-settings:privacy", "file:///C:/Windows/win.ini", "javascript:alert(1)"]) {
    assert.equal(prevented(view.events["will-navigate"], target), true, target);
    assert.equal(prevented(view.events["will-redirect"], target), true, target);
  }
  assert.equal(prevented(view.events["will-attach-webview"]), true);
});

test("no request reaches this machine or the local network, by address or by a name that resolves there", async () => {
  const names = { "public.example": ["93.184.215.14"], "router.example": ["192.168.1.1"], "mixed.example": ["93.184.215.14", "127.0.0.1"], "nowhere.example": [] };
  const { electron, sessions } = fakeElectron({ load: async (_url, view) => {
    const listener = view.options.webPreferences.session.requestListener;
    const decide = async (url, resourceType = "mainFrame") => (await ask(listener, { url, resourceType, method: "GET" })).cancel;
    assert.equal(await decide("https://public.example/"), false);
    assert.equal(await decide("https://public.example/frame", "subFrame"), false);
    for (const url of ["https://router.example/", "https://mixed.example/", "https://nowhere.example/", "https://failing.example/"]) assert.equal(await decide(url), true, url);
    assert.equal(await decide("https://router.example/admin", "subFrame"), true, "a frame too");
    for (const url of ["http://127.0.0.1:3000/api/conversations", "http://localhost:11434/api/tags", "http://192.168.0.1/", "http://10.1.2.3/", "http://[::1]:8188/", "http://169.254.169.254/latest/meta-data/"]) {
      for (const type of ["mainFrame", "subFrame", "xhr", "script", "image", "webSocket"]) assert.equal(await decide(url, type), true, `${type} ${url}`);
    }
    assert.equal(await decide("ws://127.0.0.1:9222/devtools", "webSocket"), true);
    assert.equal(await decide("file:///C:/Users/me/secret.txt", "xhr"), true);
    assert.equal(await decide("https://user:pass@public.example/", "xhr"), true, "credentials in the URL");
    assert.equal(await decide("https://cdn.example/app.js", "script"), false, "a public script loads without a lookup");
    assert.equal(await decide("data:text/plain,hello", "xhr"), false);
    assert.equal(await decide("data:text/html,<h1>x</h1>"), true, "a data: page is not the page asked for");
  } });
  const render = createPageRenderer(electron, { resolve: async host => {
    if (host === "failing.example") throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    return (names[host] ?? ["93.184.215.14"]).map(address => ({ address, family: address.includes(":") ? 6 : 4 }));
  } });
  await render("https://public.example/", 2000);
  assert.equal(sessions.length, 1);
});

// Review of 2026-10-21: Chromium resolves the name again itself, so the lookup above could be answered with a public
// address and the connection made to this machine (DNS rebinding), and a script's request on a name is not looked up.
test("a response that came from this machine or the local network is cancelled and the render refused, unless a proxy sent it", async () => {
  const resolve = async () => [{ address: "93.184.215.14", family: 4 }];
  const served = async (view, ip, url = "https://rebind.example/", resourceType = "mainFrame") =>
    (await ask(view.options.webPreferences.session.headersListener, { url, ip, resourceType, method: "GET", statusCode: 200 })).cancel;
  let verdicts = [];
  const direct = fakeElectron({ load: async (_url, view) => {
    verdicts.push(await served(view, "93.184.215.14"), await served(view, "127.0.0.1"), await served(view, "::1", "https://rebind.example:8188/history", "xhr"),
      await served(view, "192.168.1.1", "https://rebind.example/", "subFrame"), await served(view, undefined, "data:text/plain,x", "xhr"));
  } });
  await assert.rejects(createPageRenderer(direct.electron, { resolve })("https://rebind.example/", 2000), /rebind\.example was served from 127\.0\.0\.1.*not returned/);
  assert.deepEqual(verdicts, [false, true, true, true, false]);
  assert.equal(direct.sessions[0].headersListener, null); assert.equal(direct.sessions[0].cleared, 1); assert.equal(direct.windows[0].destroyed, true);

  verdicts = [];
  const blocked = fakeElectron({ load: async (_url, view) => { verdicts.push(await served(view, "127.0.0.1")); throw new Error("ERR_BLOCKED_BY_CLIENT"); } });
  await assert.rejects(createPageRenderer(blocked.electron, { resolve })("https://rebind.example/", 2000), /served from 127\.0\.0\.1/, "the cancelled page load says why");

  verdicts = [];
  const proxied = fakeElectron({ proxy: "PROXY 10.0.0.2:8080", load: async (_url, view) => { verdicts.push(await served(view, "10.0.0.2")); } });
  const page = await createPageRenderer(proxied.electron, { resolve })("https://example.org/", 2000);
  assert.deepEqual(verdicts, [false], "through a proxy the address is the proxy's");
  assert.match(page.html, /Rendered/);
});

// Review of 2026-10-21: the plain fetch is capped at 5 MiB, but a page could hand the window's whole DOM to the main process.
test("at most MAX_RENDERED_CHARS of markup comes back, cut in a world of the window's own", async () => {
  const resolve = async () => [{ address: "93.184.215.14", family: 4 }];
  const huge = fakeElectron({ html: `<html><body>${"x".repeat(MAX_RENDERED_CHARS + 1000)}</body></html>` });
  const page = await createPageRenderer(huge.electron, { resolve })("https://example.org/", 2000);
  assert.equal(page.html.length, MAX_RENDERED_CHARS); assert.equal(page.truncated, true);
  assert.ok(huge.windows[0].worlds.length === 1 && huge.windows[0].worlds.every(world => world > 0 && world !== 999), "neither the page's world nor Electron's");
  const small = await createPageRenderer(fakeElectron().electron, { resolve })("https://example.org/", 2000);
  assert.equal(small.html, "<html><body>Rendered</body></html>"); assert.equal(small.truncated, undefined);
});

test("a failed or cancelled render still clears its session and closes its window", async () => {
  const failing = fakeElectron({ load: async () => { throw new Error("ERR_BLOCKED_BY_CLIENT"); } });
  await assert.rejects(createPageRenderer(failing.electron)("http://127.0.0.1/", 2000), /ERR_BLOCKED_BY_CLIENT/);
  assert.equal(failing.sessions[0].cleared, 1); assert.equal(failing.windows[0].destroyed, true);
  const controller = new AbortController();
  const hanging = fakeElectron({ load: () => { controller.abort(); return new Promise((_, reject) => setTimeout(() => reject(new Error("destroyed")), 10)); } });
  await assert.rejects(createPageRenderer(hanging.electron)("https://example.org/", 2000, controller.signal));
  assert.equal(hanging.windows[0].destroyed, true, "the abort destroyed it");
  assert.equal(hanging.sessions[0].cleared, 1);
  await assert.rejects(createPageRenderer(hanging.electron)("https://example.org/", 2000, controller.signal), { name: "AbortError" });
  assert.equal(hanging.sessions.length, 1, "an already cancelled call opens nothing");
});

test("the request rule on its own", () => {
  assert.equal(renderRequestAllowed({ url: "https://example.org/", resourceType: "mainFrame" }), "resolve");
  assert.equal(renderRequestAllowed({ url: "https://93.184.215.14/", resourceType: "mainFrame" }), true, "a public address needs no lookup");
  assert.equal(renderRequestAllowed({ url: "https://[2606:2800:220:1::]/", resourceType: "mainFrame" }), true);
  assert.equal(renderRequestAllowed({ url: "http://[::ffff:127.0.0.1]/", resourceType: "image" }), false, "IPv4 inside IPv6");
  assert.equal(renderRequestAllowed({ url: "http://2130706433/", resourceType: "xhr" }), false, "127.0.0.1 written as a number");
  assert.equal(renderRequestAllowed({ url: "chrome://settings", resourceType: "mainFrame" }), false);
  assert.equal(renderRequestAllowed({ url: "not a url" }), false);
});
