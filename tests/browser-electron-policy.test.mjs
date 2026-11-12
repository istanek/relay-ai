import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inside, hostKind, matchesBlockedOrigin, isExternalUrl, displayUrl, subresourceAllowed, browserRequestAllowed, urlScope, DOCUMENT_SANDBOX, withDocumentSandbox, externalEffect, requestVia, carriesSecret, redirectRefusal, requestDigest } from "../electron/browser-policy.js";
import { parseKey, keyLabel, clipboardShortcut, keyEvents, canvasStats, browserUserAgent, fingerprint, frameLease, idleClock, pageScript, NO_NATIVE_DIALOGS, actionRefusal, CLIPBOARD_REFUSAL, DEEP_ACTIVE, ACTIVE_IN_ROOT, DESCRIBE_ELEMENT } from "../electron/browser-page.js";
import { tempWorkspace } from "./helpers.mjs";

const temp = tempWorkspace();
after(() => temp.cleanup());
const root = join(temp.path, "workspace"), outside = join(temp.path, "outside");
mkdirSync(join(root, "sub"), { recursive: true }); mkdirSync(outside);
writeFileSync(join(root, "index.html"), "<!doctype html>");
writeFileSync(join(root, "app.js"), "export {}");
writeFileSync(join(root, "tool.exe"), "MZ");
writeFileSync(join(root, "big.js"), Buffer.alloc(9 * 1024 * 1024));
writeFileSync(join(outside, "secret.html"), "<p>outside</p>");
// A junction inside the workspace that leads out of it (no admin rights needed on Windows).
symlinkSync(outside, join(root, "link"), "junction");
const real = realpathSync(root);
const code = (fn, expected) => assert.throws(fn, error => error.code === expected, `expected ${expected}`);
const file = path => pathToFileURL(join(root, path)).href;

test("inside() confines files to the real workspace and rejects escapes, UNC, streams and devices", () => {
  assert.equal(inside("index.html", root), join(real, "index.html"));
  assert.equal(inside(join(root, "sub", "..", "app.js"), root), join(real, "app.js"), "an absolute path inside is fine");
  code(() => inside("../outside/secret.html", root), "outside");
  code(() => inside(join(outside, "secret.html"), root), "outside");
  code(() => inside("link/secret.html", root), "outside");
  code(() => inside("link", root, { directory: true }), "outside");
  code(() => inside("\\\\server\\share\\index.html", root), "invalid");
  code(() => inside("//server/share/index.html", root), "invalid");
  code(() => inside("\\\\?\\C:\\Windows\\win.ini", root), "invalid");
  code(() => inside("index.html:stream", root), "invalid");
  code(() => inside(`${join(root, "index.html")}:x`, root), "invalid");
  if (process.platform === "win32") for (const name of ["nul", "NUL.html", "con.txt", "sub/aux", "com1.js", "lpt9"]) code(() => inside(name, root), "invalid");
  code(() => inside("missing.html", root), "missing");
  code(() => inside("link/missing.html", root), "outside", "a missing file behind a junction is outside, not missing");
  code(() => inside("sub", root), "not-file");
  assert.equal(inside("sub", root, { directory: true }), join(real, "sub"));
});

test("hostKind separates loopback, private and public hosts, including IPv4 inside IPv6", () => {
  const table = {
    loopback: ["http://127.0.0.1/", "http://127.8.9.10:81/x", "http://localhost:3000", "http://LOCALHOST./", "http://app.localhost/", "http://[::1]:8080/", "http://[::]/",
      "http://0.0.0.0:5000/", "http://2130706433/", "http://0x7f.1/", "http://127.1/", "http://[::ffff:127.0.0.1]/", "ws://localhost:9/"],
    private: ["http://10.0.0.5/", "http://172.16.0.1/", "http://172.31.255.255/", "http://192.168.1.235:11434/", "http://169.254.169.254/latest", "http://100.64.0.1/",
      "http://[fd12:3456::1]/", "http://[fc00::1]/", "http://[fe80::1]/", "http://[::ffff:192.168.1.1]/", "http://[64:ff9b::a00:1]/"],
    public: ["http://172.32.0.1/", "http://8.8.8.8/", "https://cdn.jsdelivr.net/npm/three", "https://example.com", "http://[2001:4860:4860::8888]/", "http://100.128.0.1/",
      "http://192.169.0.1/", "https://cdn.spark-test.example/three.module.js", "not a url"],
  };
  for (const [kind, urls] of Object.entries(table)) for (const url of urls) assert.equal(hostKind(url), kind, url);
  assert.equal(hostKind(new URL("http://127.0.0.1:1/")), "loopback");
});

test("blocked origins cover every loopback name and scheme on their port", () => {
  const blocked = ["http://127.0.0.1:4321", "http://localhost:8080"];
  for (const url of ["http://127.0.0.1:4321/api/chat", "http://localhost:4321/", "ws://[::1]:4321/", "https://app.localhost:4321/", "http://127.0.0.1:8080/v1/models", "http://[::1]:8080/props"]) assert.equal(matchesBlockedOrigin(url, blocked), true, url);
  for (const url of ["http://127.0.0.1:4322/", "https://example.com:4321/", "http://192.168.1.2:8080/", "file:///C:/x.html", "nonsense"]) assert.equal(matchesBlockedOrigin(url, blocked), false, url);
  assert.equal(matchesBlockedOrigin("https://ollama.example.com/v1", ["https://ollama.example.com"]), true, "a remote origin matches exactly");
  // A LAN model server named by host: its host and port in every web scheme, with or without a trailing dot.
  for (const url of ["http://dgx-spark:11434/api/tags", "ws://dgx-spark:11434/", "http://DGX-SPARK.:11434/api/generate"]) assert.equal(matchesBlockedOrigin(url, ["http://dgx-spark:11434"]), true, url);
  for (const url of ["http://dgx-spark:11435/", "http://dgx-spark/", "http://192.168.1.50:11434/", "file:///C:/dgx-spark"]) assert.equal(matchesBlockedOrigin(url, ["http://dgx-spark:11434"]), false, url);
  assert.equal(isExternalUrl("https://example.com/x"), true);
  assert.equal(isExternalUrl("http://10.0.0.1/"), true, "a LAN address is external");
  assert.equal(isExternalUrl("blob:https://example.com/9b1c"), true);
  for (const value of ["http://127.0.0.1:3000/", "file:///C:/index.html", "about:blank", "null", "blob:http://localhost:5173/9b1c"]) assert.equal(isExternalUrl(value), false, value);
});

test("displayUrl never shows a query string and shows workspace files relative to the root", () => {
  assert.equal(displayUrl("https://example.com/a/b?token=secret#frag"), "https://example.com/a/b");
  assert.equal(displayUrl("wss://example.com:444/socket?key=1"), "wss://example.com:444/socket");
  assert.equal(displayUrl(`${file("sub/page.html")}?x=1#top`, real), "sub/page.html");
  assert.equal(displayUrl(pathToFileURL(join(outside, "secret.html")).href, real), join(realpathSync(outside), "secret.html"));
  assert.equal(displayUrl("data:image/png;base64,AAAA"), "data:image/png");
  assert.equal(displayUrl("blob:https://example.com/0f7c"), "blob:https://example.com");
  assert.equal(displayUrl("mailto:someone@example.com?subject=x"), "mailto:someone@example.com");
});

test("the verifier allows public GET subresources and blocks frames, navigation, other methods, sockets, private hosts and the app", () => {
  const context = { root: real, blockedOrigins: ["http://127.0.0.1:4321"] };
  const check = (url, resourceType = "script", method = "GET") => subresourceAllowed({ url, resourceType, method }, context);
  for (const type of ["script", "stylesheet", "font", "image", "media", "xhr", "other"]) {
    assert.deepEqual(check("https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js", type), { allowed: true, external: true }, type);
  }
  assert.deepEqual(check("http://cdn.spark-test.example/three.module.js"), { allowed: true, external: true });
  const reasons = {
    "http://127.0.0.1:9/must-not-receive": "private network", "http://localhost:3000/api": "private network", "http://192.168.1.2/x.js": "private network",
    "http://10.1.2.3/x.js": "private network", "http://127.0.0.1:4321/api/conversations": "app or model server", "http://localhost:4321/": "app or model server",
    "ws://cdn.example.com/socket": "websocket", "wss://cdn.example.com/socket": "websocket", "https://user:pass@cdn.example.com/x.js": "credentials in URL",
    "ftp://example.com/x.js": "ftp URL", "chrome://settings/": "chrome URL",
  };
  for (const [url, reason] of Object.entries(reasons)) assert.deepEqual(check(url), { allowed: false, reason }, url);
  assert.deepEqual(check("https://cdn.example.com/log", "xhr", "POST"), { allowed: false, reason: "POST request" });
  assert.deepEqual(check("https://cdn.example.com/socket", "webSocket"), { allowed: false, reason: "websocket" });
  assert.deepEqual(check("https://cdn.example.com/beacon", "ping"), { allowed: false, reason: "ping" });
  assert.deepEqual(check("https://example.com/embed", "subFrame"), { allowed: false, reason: "frame" });
  assert.deepEqual(check("https://example.com/", "mainFrame"), { allowed: false, reason: "navigation" });
  assert.deepEqual(check(file("app.js")), { allowed: true });
  assert.deepEqual(check("data:image/png;base64,AAAA", "image"), { allowed: true });
  assert.deepEqual(check("blob:file:///0f7c", "script"), { allowed: true });
  assert.deepEqual(check(pathToFileURL(join(outside, "secret.html")).href, "xhr"), { allowed: false, reason: "outside workspace" });
  assert.deepEqual(check(file("link/secret.html"), "xhr"), { allowed: false, reason: "outside workspace" });
  assert.deepEqual(check(file("missing.png"), "image"), { allowed: false, reason: "not found", missing: true });
  assert.deepEqual(check(file("tool.exe"), "other"), { allowed: false, reason: "file type .exe" });
  assert.deepEqual(check(file("big.js")), { allowed: false, reason: "larger than 8 MiB" });
  assert.deepEqual(check("file://server/share/app.js"), { allowed: false, reason: "UNC path" });
});

test("the agent browser keeps external pages and redirects away from loopback and private hosts", () => {
  const context = { root: real, blockedOrigins: ["http://127.0.0.1:4321", "http://127.0.0.1:8080"] };
  const check = (url, extra = {}) => browserRequestAllowed({ url, resourceType: "xhr", ...extra }, context);
  const external = "https://shop.example.com/cart";
  assert.deepEqual(check("http://127.0.0.1:5173/api", { requester: external }), { allowed: false, reason: "private-network" });
  assert.deepEqual(check("http://192.168.1.10/admin", { requester: external }), { allowed: false, reason: "private-network" });
  assert.deepEqual(check("ws://localhost:5173/hmr", { requester: external, resourceType: "webSocket" }), { allowed: false, reason: "private-network" });
  assert.deepEqual(check("http://127.0.0.1:5173/", { requester: "https://evil.example/redirect", resourceType: "mainFrame" }), { allowed: false, reason: "private-network" }, "a redirect hop from an external URL");
  assert.deepEqual(check("https://cdn.example.com/lib.js", { requester: external }), { allowed: true });
  assert.deepEqual(check("http://192.168.1.10:8080/app.js", { requester: "http://192.168.1.10/" }), { allowed: true }, "a LAN page loads from its own host");
  assert.deepEqual(check("http://127.0.0.1:5173/", { requester: "http://192.168.1.10/" }), { allowed: false, reason: "private-network" });
  assert.deepEqual(check("http://127.0.0.1:5173/api", { requester: "file:///C:/work/index.html" }), { allowed: true }, "workspace pages may test local servers");
  assert.deepEqual(check("http://127.0.0.1:5173/api", { requester: "http://localhost:5173/" }), { allowed: true });
  assert.deepEqual(check("http://127.0.0.1:5173/", { requester: external, resourceType: "mainFrame", expected: true }), { allowed: true }, "the server's own open");
  for (const url of ["http://127.0.0.1:4321/api/chat", "http://localhost:8080/v1/chat/completions", "ws://[::1]:4321/"]) {
    assert.deepEqual(check(url, { requester: file("index.html"), expected: true }), { allowed: false, reason: "app or model server" }, url);
  }
  assert.deepEqual(check("https://user:pw@example.com/"), { allowed: false, reason: "credentials in URL" });
  assert.deepEqual(check("data:text/html,<p>x", { resourceType: "mainFrame" }), { allowed: false, reason: "data: page" });
  assert.deepEqual(check("data:image/png;base64,AAAA", { resourceType: "image" }), { allowed: true });
  assert.deepEqual(check("about:blank", { resourceType: "subFrame" }), { allowed: true });
  for (const url of ["javascript:alert(1)", "chrome://settings", "devtools://devtools/bundled/inspector.html", "view-source:https://example.com", "mailto:a@example.com", "ms-settings:privacy"]) {
    assert.equal(check(url, { resourceType: "mainFrame" }).allowed, false, url);
  }
  assert.deepEqual(check(file("sub"), { resourceType: "mainFrame" }), { allowed: true }, "a folder listing as the page");
  assert.deepEqual(check(file("sub"), { resourceType: "image" }), { allowed: false, reason: "not a regular file" });
  assert.deepEqual(check(file("big.js"), { resourceType: "script" }), { allowed: true }, "the browser allows files up to 64 MiB of any type");
  assert.deepEqual(check(pathToFileURL(join(outside, "secret.html")).href, { resourceType: "mainFrame" }), { allowed: false, reason: "outside workspace" });
  assert.deepEqual(check(file("link/secret.html"), { resourceType: "subFrame" }), { allowed: false, reason: "outside workspace" });
});

test("verify_task states every reason a page failed and the CDN origins a passing page used", async () => {
  const { independentArtifactChecks } = await import("../lib/review/artifactVerification.ts");
  writeFileSync(join(root, "page.html"), "<!doctype html><p>Planet</p>");
  const replies = [
    { passed: true, errors: [], blockedRequests: 0, externalRequests: ["https://cdn.jsdelivr.net/npm/three/build/three.module.js", "https://cdn.jsdelivr.net/npm/three/examples/jsm/controls/OrbitControls.js", "https://fonts.gstatic.com/s/inter.woff2"] },
    { passed: false, errors: ["failed to load https://cdn.jsdelivr.net/npm/three/build/three.module.js (net::ERR_NAME_NOT_RESOLVED)"], blockedRequests: 0, externalRequests: ["https://cdn.jsdelivr.net/npm/three/build/three.module.js"] },
    // A verifier that only counted blocked requests: the detail still says why.
    { passed: false, errors: [], blockedRequests: 2 },
  ];
  globalThis.__sparkChatVerifyHtml = async () => replies.shift();
  try {
    const [passing] = await independentArtifactChecks(["page.html"], root);
    assert.equal(passing.passed, true);
    assert.match(passing.detail, /isolated browser loaded without JavaScript errors; loaded 3 external resources from https:\/\/cdn\.jsdelivr\.net, https:\/\/fonts\.gstatic\.com$/);
    const [offline] = await independentArtifactChecks(["page.html"], root);
    assert.equal(offline.passed, false);
    assert.match(offline.detail, /; browser check failed: failed to load https:\/\/cdn\.jsdelivr\.net\/npm\/three\/build\/three\.module\.js \(net::ERR_NAME_NOT_RESOLVED\)$/);
    const [counted] = await independentArtifactChecks(["page.html"], root);
    assert.match(counted.detail, /; browser check failed: 2 blocked request\(s\)$/);
  } finally { delete globalThis.__sparkChatVerifyHtml; }
});

test("keys become the events Chromium gets from a real key press, and clipboard shortcuts are recognised", () => {
  assert.deepEqual(parseKey("Enter"), { name: "Enter", keyCode: "Enter", char: "\r", modifiers: [] });
  assert.deepEqual(parseKey(" "), { name: "Space", keyCode: "Space", char: " ", modifiers: [] });
  assert.deepEqual(parseKey("ArrowDown"), { name: "Down", keyCode: "Down", modifiers: [] });
  assert.deepEqual(parseKey("Control+A"), { name: "A", keyCode: "A", modifiers: ["control"] }, "Control combinations type nothing");
  assert.deepEqual(parseKey("shift+a"), { name: "a", keyCode: "a", char: "A", modifiers: ["shift"] });
  assert.deepEqual(parseKey("Ctrl+Shift+Tab").modifiers, ["control", "shift"]);
  assert.deepEqual(parseKey("Control++"), { name: "+", keyCode: "+", modifiers: ["control"] });
  assert.equal(parseKey("F5").keyCode, "F5");
  assert.equal(parseKey("Control+Enter").char, undefined);
  for (const bad of ["", "Hyper+A", "Foo", "x".repeat(41), 7]) assert.throws(() => parseKey(bad), /key|modifier/i, String(bad));
  for (const key of ["Control+C", "control+v", "Ctrl+X", "Meta+V", "Cmd+c", "Control+Insert", "Shift+Insert", "Shift+Delete"]) assert.equal(clipboardShortcut(parseKey(key)), true, key);
  for (const key of ["Control+A", "Shift+A", "Enter", "Delete", "v"]) assert.equal(clipboardShortcut(parseKey(key)), false, key);
  assert.deepEqual(keyEvents(parseKey("Enter")).map(event => [event.type, event.keyCode]), [["keyDown", "Enter"], ["char", "\r"], ["keyUp", "Enter"]]);
  assert.deepEqual(keyEvents(parseKey("Control+A")).map(event => [event.type, event.keyCode, event.modifiers.join()]), [["keyDown", "A", "control"], ["keyUp", "A", "control"]]);
});

test("a carriage return or line feed is pressed as Enter, and other invisible characters are no key", () => {
  // Sent as a raw character, Chromium took "\r" for Return and submitted forms (measured), while the server read no key.
  const enter = keyEvents(parseKey("Enter"));
  for (const key of ["\r", "\n", "\r\n"]) {
    assert.deepEqual(parseKey(key), { name: "Enter", keyCode: "Enter", char: "\r", modifiers: [] }, JSON.stringify(key));
    assert.deepEqual(keyEvents(parseKey(key)), enter, JSON.stringify(key));
  }
  assert.deepEqual(parseKey("Shift+\r"), { name: "Enter", keyCode: "Enter", char: "\r", modifiers: ["shift"] });
  assert.deepEqual(parseKey("Control+\n"), { name: "Enter", keyCode: "Enter", modifiers: ["control"] });
  assert.deepEqual(parseKey("\t"), { name: "Tab", keyCode: "Tab", modifiers: [] });
  assert.deepEqual(parseKey("Control+ a"), { name: "a", keyCode: "a", modifiers: ["control"] }, "blanks around a name are not part of it");
  assert.equal(clipboardShortcut(parseKey("control + v")), true);
  // Escape, backspace and delete characters reach Chromium as named keys; separators and format characters type nothing meant.
  for (const key of ["\u001b", "\b", "\u007f", "\u000b", "\u00a0", "\u2028", "\u3000", "\u200b", "\ufeff", "  ", " \r", "Shift+\u001b"]) {
    assert.throws(() => parseKey(key), /^Error: Unknown key '/, JSON.stringify(key));
  }
  assert.throws(() => parseKey("\u001b"), { message: /^Unknown key '\\u001b'; use Enter, Tab, Escape/ });
  assert.throws(() => parseKey("\u00a0"), { message: /^Unknown key '\\u00a0';/ });
  assert.throws(() => parseKey("\r+a"), { message: /^Unknown modifier '' in '\\u000d\+a'/ });
  // Summaries and the approval card name such keys as they are pressed; any other key stays as written.
  assert.equal(keyLabel("\r"), "Enter"); assert.equal(keyLabel("Shift+\n"), "Shift+Enter"); assert.equal(keyLabel("Control+\r"), "Control+Enter");
  assert.equal(keyLabel("ArrowDown"), "ArrowDown"); assert.equal(keyLabel("control+a"), "control+a"); assert.equal(keyLabel(" "), " ");
  assert.equal(keyLabel("\u001b"), "'\\u001b'");
});

test("typing never sends a form: a line break into a single-line field is refused, when inspected as when acting", () => {
  const field = { ref: "e2", tag: "input", role: "textbox", name: "Quantity", type: "text", editable: true };
  const refusal = "e2 (textbox: Quantity) is a single-line field and takes no line breaks; fill it without them, and add key Enter to press Enter";
  // Measured: inserting "\n" into a text input submits its form as Enter does; other line breaks are dropped from the value.
  for (const text of ["\n", "2\n", "\r", "a\r\nb"]) assert.equal(actionRefusal("fill", field, { value: text }), refusal, JSON.stringify(text));
  for (const type of ["search", "email", "url", "tel", "password", "number"]) assert.match(actionRefusal("fill", { ...field, type }, { value: "x\n" }) ?? "", /is a single-line field and takes no line breaks/, type);
  assert.equal(actionRefusal("fill", field, { value: "2", key: parseKey("\r") }), undefined, "Enter as the key is classified and asked about by the server");
  assert.equal(actionRefusal("fill", field, { value: "" }), undefined);
  // Fields that hold line breaks, or take no typed text at all, are not concerned.
  for (const facts of [{ ...field, tag: "textarea", role: "textbox", type: undefined }, { ref: "e3", tag: "div", role: "textbox", name: "Message", editable: true, editingHost: true },
    { ...field, type: "date", role: "date input", editable: false }]) {
    assert.equal(actionRefusal("fill", facts, { value: "a\nb" }), undefined, JSON.stringify(facts));
  }
  assert.equal(actionRefusal("select", { ref: "e4", tag: "select", role: "combobox", name: "Size" }, { value: "a\nb" }), undefined, "a list takes its option by select");
});

test("main's refusals of click, fill, select, focus and press come from the target's facts alone, so inspecting gives the same answer as acting", () => {
  const button = { ref: "e1", tag: "button", role: "button", name: "Place order", type: "submit" }, field = { ref: "e2", tag: "input", role: "textbox", name: "Name", type: "text", editable: true };
  const colour = { ref: "e3", tag: "input", role: "color input", name: "Accent", type: "color" }, key = name => parseKey(name);
  const cases = [
    ["click", button, {}, undefined],
    ["click", button, { covered: "button: Accept cookies" }, "e1 (button: Place order) is covered by button: Accept cookies; scroll it into view or close what covers it"],
    ["click", { ...button, disabled: true }, { covered: "button: Accept cookies" }, "e1 (button: Place order) is disabled"],
    ["click", button, { error: "e1 (button: Place order) is not visible" }, "e1 (button: Place order) is not visible"],
    ["click", { ...field, type: "file", role: "file input", editable: false }, {}, "e2 (file input: Name) is a file input; uploads are out of scope"],
    ["click", { ref: "e4", tag: "a", role: "link", name: "Invoice", href: "https://example.com/i.pdf", download: true }, {}, "e4 (link: Invoice) downloads a file; downloads are out of scope"],
    ["click", { ref: "e5", tag: "select", role: "combobox", name: "Size" }, {}, "e5 (combobox: Size) is a select; use select with the option's label or value"],
    ["click", colour, {}, "e3 (color input: Accent) is a colour picker, which cannot open here; use fill with a value such as #3366ff"],
    ["fill", field, { key: key("Enter") }, undefined],
    // One word, one meaning, as in a browser check (owner decision 2026-11-12): a list is chosen from with select, a field
    // is filled, and each says so when it is asked for the other.
    ["fill", { ref: "e5", tag: "select", role: "combobox", name: "Size" }, {}, "e5 (combobox: Size) is a select; use select with the option's label or value"],
    ["select", { ref: "e5", tag: "select", role: "combobox", name: "Size" }, {}, undefined],
    ["select", { ref: "e5", tag: "select", role: "combobox", name: "Size", disabled: true }, {}, "e5 (combobox: Size) is disabled"],
    ["select", field, {}, "e2 (textbox: Name) is not a list of options (a select element); use fill for a field or click for another control"],
    ["focus", field, {}, undefined],
    ["focus", button, {}, undefined],
    ["focus", { ...field, disabled: true }, {}, "e2 (textbox: Name) is disabled"],
    ["fill", { ...field, type: "date", role: "date input", editable: false }, {}, undefined],
    ["fill", { ...field, disabled: true }, {}, "e2 (textbox: Name) is disabled"],
    ["fill", { ...field, type: "checkbox", role: "checkbox", editable: false }, {}, "e2 is a checkbox; use click to change it"],
    ["fill", button, {}, "e1 (button: Place order) does not take text; use click"],
    ["fill", field, { key: key("Control+V") }, CLIPBOARD_REFUSAL],
    ["fill", colour, { key: key("Enter") }, "e3 (color input: Accent) is a colour picker, which cannot open here; use fill with a value such as #3366ff, without a key"],
    ["fill", colour, {}, undefined],
    ["press", { ref: "", tag: "body", role: "document", name: "" }, { key: key("Enter") }, undefined],
    ["press", colour, { key: key("Space") }, "e3 (color input: Accent) is a colour picker, which cannot open here; use fill with a value such as #3366ff"],
    ["press", field, { key: key("Shift+Insert") }, CLIPBOARD_REFUSAL],
  ];
  for (const [action, facts, target, expected] of cases) assert.equal(actionRefusal(action, facts, target), expected, `${action} ${JSON.stringify(facts)} ${JSON.stringify(target)}`);
});

test("canvas statistics tell a flat canvas from a drawn one and a still one from an animating one", () => {
  const size = { width: 64, height: 40 }, viewport = { width: 64, height: 40 }, rect = { x: 0, y: 0, width: 64, height: 40 };
  const bitmap = (paint, stride = size.width * 4) => {
    const buffer = Buffer.alloc(stride * size.height);
    for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) { const [b, g, r] = paint(x, y); buffer.set([b, g, r, 255], y * stride + x * 4); }
    return buffer;
  };
  const flat = bitmap(() => [40, 20, 10]), split = bitmap(x => (x < 32 ? [0, 0, 0] : [255, 255, 255])), moved = bitmap(x => (x < 16 ? [0, 0, 0] : [255, 255, 255]));
  assert.deepEqual(canvasStats(flat, flat, size, viewport, rect), { visible: true, stdev: 0, blank: true, diff: 0, changed: false });
  const drawn = canvasStats(split, moved, size, viewport, rect);
  assert.equal(drawn.blank, false); assert.ok(drawn.stdev > 100); assert.equal(drawn.changed, true);
  assert.equal(canvasStats(split, split, size, viewport, rect).changed, false);
  assert.deepEqual(canvasStats(split, undefined, size, viewport, { x: 100, y: 0, width: 10, height: 10 }), { visible: false });
  assert.equal(canvasStats(split, undefined, size, viewport, { x: 0, y: 0, width: 30, height: 40 }).blank, true, "only the rectangle counts");
  // Device pixels at twice the CSS size, and padded rows.
  assert.equal(canvasStats(split, undefined, size, { width: 32, height: 20 }, { x: 16, y: 0, width: 16, height: 20 }).blank, true);
  const padded = bitmap(x => (x < 32 ? [0, 0, 0] : [255, 255, 255]), size.width * 4 + 16);
  assert.equal(canvasStats(padded, undefined, size, viewport, { x: 0, y: 0, width: 30, height: 40 }).blank, true);
  assert.equal(canvasStats(padded, undefined, size, viewport, rect).blank, false);
});

test("the agent browser looks like plain Chrome, fingerprints ignore position, and page scripts are self-contained", () => {
  assert.equal(browserUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) spark-chat/1.0.6 Chrome/152.0.7977.78 Electron/44.4.1 Safari/537.36", "152.0.7977.78"),
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36");
  const button = { ref: "e3", tag: "button", role: "button", name: "Place order", type: "submit", value: "go", submits: true, form: { method: "post", action: "https://shop.example.com/order", hasPassword: false } };
  assert.equal(fingerprint(button), fingerprint({ ...button }));
  assert.match(fingerprint(button), /^[0-9a-f]{32}$/);
  for (const changed of [{ name: "Delete account" }, { value: "all" }, { form: { ...button.form, action: "https://evil.example/order" } }, { ref: "e4" }, { disabled: true }]) assert.notEqual(fingerprint({ ...button, ...changed }), fingerprint(button), JSON.stringify(changed));
  const field = { ref: "e5", tag: "input", role: "textbox", name: "Name", type: "text", value: "a" };
  assert.equal(fingerprint({ ...field, value: "typed meanwhile" }), fingerprint(field), "a field's own value is not its identity");
  // Whether a click is a click into a text field is part of what was approved: an editor the page moves into a button is another target.
  const editor = { ref: "e6", tag: "div", role: "textbox", name: "Message", editable: true, editingHost: true };
  for (const changed of [{ editable: false }, { editingHost: false }, { inControl: true }, { submits: true, form: button.form }]) assert.notEqual(fingerprint({ ...editor, ...changed }), fingerprint(editor), JSON.stringify(changed));
  const code = pageScript("snapshot", { filter: "buy", next: 12 });
  assert.doesNotThrow(() => new Function(code)); assert.ok(code.endsWith('("snapshot", {"filter":"buy","next":12})'));
  assert.doesNotThrow(() => new Function(NO_NATIVE_DIALOGS));
  // What main sends DevTools to follow the focus into closed shadow roots and frames: an expression and two functions.
  assert.doesNotThrow(() => new Function(`return ${DEEP_ACTIVE}`));
  for (const source of [ACTIVE_IN_ROOT, DESCRIBE_ELEMENT]) assert.equal(typeof new Function(`return (${source})`)(), "function");
  // Where the focus went is part of the target: a field inside a closed root or a frame, or one main could not look into.
  const hidden = { ref: "", tag: "input", role: "textbox", name: "Password", type: "password", editable: true, inside: "shadow" };
  assert.notEqual(fingerprint(hidden), fingerprint({ ...hidden, inside: "frame" }));
  assert.notEqual(fingerprint({ ref: "e3", tag: "iframe", role: "clickable", name: "" }), fingerprint({ ref: "e3", tag: "iframe", role: "clickable", name: "", opaque: "frame" }));
});

test("the live view keeps frames only while a viewer polls: at most one per 250 ms, the newest paint last, none once the lease lapses", () => {
  // Fake timers that fire in order, each at its own time.
  let now = 1000;
  const pending = [];
  const timers = { setTimeout: (callback, ms) => { const timer = { at: now + ms, callback }; pending.push(timer); return timer; }, clearTimeout: timer => { const index = pending.indexOf(timer); if (index >= 0) pending.splice(index, 1); } };
  const advance = ms => {
    const end = now + ms;
    for (let due; (due = pending.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0]);) { pending.splice(pending.indexOf(due), 1); now = due.at; due.callback(); }
    now = end;
  };
  let numbered = 0;
  const encoded = [], events = [], next = () => ++numbered;
  const options = { encode: image => { encoded.push(image); return image === "unreadable" ? null : { jpeg: Buffer.from(image), width: 960, height: 600 }; }, next,
    onWatch: () => events.push(`watch@${now}`), onLapse: () => events.push(`lapse@${now}`), now: () => now, timers };
  const lease = frameLease(options);
  lease.paint("p0");
  assert.deepEqual(encoded, [], "without a viewer a paint is dropped unencoded");
  assert.equal(lease.watched, false); assert.equal(lease.seq, 0);
  assert.equal(lease.watch(0), null, "nothing is kept before the first poll"); assert.deepEqual(events, ["watch@1000"], "the first poll asks main for a paint");
  lease.paint("p1");
  assert.deepEqual(encoded, ["p1"], "the first paint is encoded at once");
  assert.deepEqual(lease.watch(0), { jpeg: Buffer.from("p1"), width: 960, height: 600, seq: 1 });
  assert.equal(lease.watch(1), null, "nothing newer than the viewer's frame");
  // An action paints at 60 fps for half a second: one frame per 250 ms, each the newest paint of its interval.
  for (let index = 2; index <= 30; index++) { advance(16); lease.paint(`p${index}`); }
  advance(300);
  assert.deepEqual(encoded, ["p1", "p16", "p30"], "at most 4 frames a second, and the last paint is never lost");
  assert.equal(lease.watch(1).jpeg.toString(), "p30"); assert.equal(lease.seq, 3);
  lease.paint("unreadable"); advance(300);
  assert.equal(lease.seq, 3, "a paint that does not encode keeps the frame before it");
  // The viewer stops polling after its poll at 1764: 3 s later the frame goes, and paints are dropped again.
  advance(4763 - now);
  assert.equal(lease.watched, true); assert.equal(lease.seq, 3);
  advance(1);
  assert.deepEqual(events, ["watch@1000", "lapse@4764"]);
  assert.equal(lease.watched, false); assert.equal(lease.seq, 0, "nothing is kept for nobody");
  lease.paint("p31"); advance(500);
  assert.equal(encoded.includes("p31"), false);
  // A viewer comes back: a new first frame, numbered after the old ones.
  assert.equal(lease.watch(3), null); assert.equal(events.at(-1), `watch@${now}`);
  lease.paint("p32");
  assert.equal(lease.watch(3).seq, 4);
  // Another session counts on: a viewer's `after` from this one never hides its first frame.
  const other = frameLease({ ...options, onWatch: undefined, onLapse: undefined });
  other.watch(4); other.paint("q1");
  assert.equal(other.watch(4).seq, 5);
  lease.stop(); other.stop();
  assert.equal(lease.seq, 0); assert.equal(lease.watch(0), null, "a closed session keeps and gives nothing"); lease.paint("p33");
  assert.equal(encoded.includes("p33"), false);
  assert.equal(pending.length, 0, "no timer left behind");
});

test("a session's idle close waits while the server holds it for the user's decision, and counts again from the answer", () => {
  // Fake timers: a timer fires when the clock passes its time.
  let now = 0;
  const pending = [], fired = [];
  const timers = { setTimeout: (callback, ms) => { const timer = { at: now + ms, callback }; pending.push(timer); return timer; }, clearTimeout: timer => { const index = pending.indexOf(timer); if (index >= 0) pending.splice(index, 1); } };
  const advance = ms => { now += ms; for (const timer of pending.filter(item => item.at <= now)) { pending.splice(pending.indexOf(timer), 1); timer.callback(); } };
  const MINUTES = 60_000, clock = idleClock(10 * MINUTES, () => fired.push(now), timers);
  clock.busy(); advance(15 * MINUTES); assert.deepEqual(fired, [], "not while an action runs");
  clock.idle(); advance(10 * MINUTES - 1); assert.deepEqual(fired, []); advance(1); assert.deepEqual(fired, [25 * MINUTES], "10 minutes after the last action");
  // Inspected, then held while the user takes an hour to decide.
  clock.busy(); clock.idle();
  const release = clock.hold();
  assert.equal(clock.held, true); advance(60 * MINUTES); assert.equal(fired.length, 1, "no idle close while held");
  release(); release();
  assert.equal(clock.held, false, "a second call lets go of nothing more");
  advance(10 * MINUTES - 1); assert.equal(fired.length, 1); advance(1); assert.equal(fired.length, 2, "10 minutes counted from the answer");
  // Let go while the approved action runs: the clock starts when the action ends.
  const during = clock.hold(); clock.busy(); during(); advance(15 * MINUTES); assert.equal(fired.length, 2);
  clock.idle(); advance(10 * MINUTES); assert.equal(fired.length, 3);
  // Two holds: the clock starts when the last one lets go. A stopped clock never fires.
  const first = clock.hold(), second = clock.hold();
  first(); advance(15 * MINUTES); assert.equal(fired.length, 3, "still held by the second");
  second(); clock.stop(); advance(15 * MINUTES); assert.equal(fired.length, 3);
  assert.equal(pending.length, 0, "no timer left behind");
});

test("every web document gets a sandbox that allows everything but modal dialogs, added to its own policy", () => {
  const tokens = DOCUMENT_SANDBOX.split(" ");
  assert.equal(tokens[0], "sandbox");
  assert.ok(!tokens.includes("allow-modals"), "print(), alert(), confirm() and prompt() are refused");
  for (const token of ["allow-scripts", "allow-same-origin", "allow-forms", "allow-popups", "allow-downloads", "allow-top-navigation", "allow-top-navigation-to-custom-protocols"]) assert.ok(tokens.includes(token), token);
  // Popups, downloads and app links stay allowed by the sandbox so the session's own handlers see and record them.
  assert.deepEqual(withDocumentSandbox({ "content-type": ["text/html"], "Content-Security-Policy": ["default-src 'self'"] }),
    { "content-type": ["text/html"], "Content-Security-Policy": ["default-src 'self'", DOCUMENT_SANDBOX] });
  assert.deepEqual(withDocumentSandbox({ "content-security-policy": "frame-ancestors 'none'" }), { "content-security-policy": ["frame-ancestors 'none'", DOCUMENT_SANDBOX] });
  assert.deepEqual(withDocumentSandbox({ "x-frame-options": ["DENY"] }), { "x-frame-options": ["DENY"], "Content-Security-Policy": [DOCUMENT_SANDBOX] });
  assert.deepEqual(withDocumentSandbox(undefined), { "Content-Security-Policy": [DOCUMENT_SANDBOX] });
  const original = { "Content-Security-Policy": ["default-src *"] };
  withDocumentSandbox(original);
  assert.deepEqual(original, { "Content-Security-Policy": ["default-src *"] }, "the received headers are not changed in place");
});

test("urlScope names the rules a page falls under", () => {
  assert.equal(urlScope(file("index.html"), real), "workspace");
  assert.equal(urlScope(file("sub"), real), "workspace");
  assert.equal(urlScope(pathToFileURL(join(outside, "secret.html")).href, real), "blocked");
  assert.equal(urlScope("http://localhost:5173/", real), "loopback");
  assert.equal(urlScope("http://[::1]:3000/", real), "loopback");
  assert.equal(urlScope("https://example.com/", real), "external");
  assert.equal(urlScope("http://192.168.1.5/", real), "external");
  assert.equal(urlScope("blob:http://127.0.0.1:3000/0f7c", real), "loopback");
  assert.equal(urlScope("blob:https://example.com/0f7c", real), "external");
});

test("a request that can change something on an external site is any method but GET, HEAD or OPTIONS to a host that is not loopback", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "post", "PROPFIND"]) {
    assert.equal(externalEffect({ method, url: "https://shop.example.com/order" }), true, method);
    assert.equal(externalEffect({ method, url: "http://192.168.1.20/form" }), true, `${method} to a LAN address is external`);
    assert.equal(externalEffect({ method, url: "wss://chat.example.com/socket" }), true, `${method} over wss`);
    for (const url of ["http://127.0.0.1:5173/save", "http://localhost:3000/api", "http://app.localhost/x", "http://[::1]:8080/", file("index.html"), "data:text/plain,x", "blob:https://shop.example.com/1"]) {
      assert.equal(externalEffect({ method, url }), false, `${method} ${url}`);
    }
  }
  for (const method of ["GET", "HEAD", "OPTIONS", "get", undefined]) assert.equal(externalEffect({ method, url: "https://shop.example.com/order" }), false, String(method));
  // How main names what sent it (measured in Electron 44: fetch, XHR and fetch with keepalive are xhr; sendBeacon is ping).
  assert.deepEqual(["mainFrame", "subFrame", "xhr", "ping", "cspReport", "webSocket", "other"].map(requestVia), ["form", "frame", "script", "beacon", "report", "other", "other"]);
});

test("a redirect that is not followed says where it led, and a held request's digest tells identical requests from different ones without showing either", () => {
  assert.equal(redirectRefusal("http://pay.example.com/hit/pay?card=never-shown"), "the server redirected it to http://pay.example.com; a redirect that carries it on to an external site is not followed");
  const digest = requestDigest({ method: "POST", url: "https://shop.example.com/api/twice?a=1", body: Buffer.from("x=1") });
  assert.match(digest, /^[0-9a-f]{16}$/);
  assert.equal(requestDigest({ method: "post", url: "https://shop.example.com/api/twice?a=1", body: "x=1" }), digest, "the same request, however its body and method are given");
  for (const other of [{ url: "https://shop.example.com/api/twice?a=2", body: "x=1" }, { url: "https://shop.example.com/api/twice?a=1", body: "x=2" }, { url: "https://shop.example.com/api/twice?a=1" }]) {
    assert.notEqual(requestDigest({ method: "POST", ...other }), digest, JSON.stringify(other));
  }
  assert.notEqual(requestDigest({ method: "PUT", url: "https://shop.example.com/api/twice?a=1", body: "x=1" }), digest);
});

test("a request carries a secret when its body or URL holds a typed password in any usual encoding", () => {
  const secrets = ["hunter22!", "dummy secret"];
  const body = text => Buffer.from(text);
  const url = "https://accounts.example.com/login";
  assert.equal(carriesSecret(body("user=ada&password=hunter22%21"), url, secrets), true, "form-encoded");
  assert.equal(carriesSecret(body("user=ada&password=dummy+secret"), url, secrets), true, "form-encoded with a space");
  assert.equal(carriesSecret(body('{"password":"hunter22!"}'), url, secrets), true, "JSON");
  assert.equal(carriesSecret(body("--b\r\nContent-Disposition: form-data; name=\"pw\"\r\n\r\nhunter22!\r\n--b--"), url, secrets), true, "multipart");
  assert.equal(carriesSecret(body(Buffer.from("hunter22!").toString("base64")), url, secrets), true, "base64");
  assert.equal(carriesSecret(body("q=dummy%20secret"), url, secrets), true, "URI-encoded");
  assert.equal(carriesSecret(undefined, `${url}?pw=hunter22%21`, secrets), true, "in the query of a GET");
  assert.equal(carriesSecret(Buffer.from("pässwörd1", "latin1"), url, ["pässwörd1"]), true, "a Latin-1 body");
  assert.equal(carriesSecret(body("user=ada&password=other"), url, secrets), false);
  assert.equal(carriesSecret(undefined, url, secrets), false, "no body and a clean URL");
  // Values under four characters would match by chance; a stream body main cannot see carries nothing it can find.
  assert.equal(carriesSecret(body("a=abc"), url, ["abc"]), false);
  assert.equal(carriesSecret(body("anything"), url, []), false);
});
