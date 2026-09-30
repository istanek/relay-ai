import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inside, hostKind, matchesBlockedOrigin, isExternalUrl, displayUrl, subresourceAllowed, browserRequestAllowed, urlScope } from "../electron/browser-policy.js";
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
  const { independentArtifactChecks } = await import("../lib/artifactVerification.ts");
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
