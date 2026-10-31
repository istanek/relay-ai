import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { apiPolicy, checkHttpRequest, httpSession, localOrigin, SESSION_HEADER } from "../lib/httpPerimeter.ts";

const session = { origin: "http://127.0.0.1:3219", token: "a".repeat(64) };
function request(path = "/api/conversations", method = "GET", headers = {}) {
  return new Request(session.origin + path, { method, headers: { host: "127.0.0.1:3219", [SESSION_HEADER]: session.token, ...(method === "POST" || method === "PATCH" ? { "content-type": "application/json" } : {}), ...headers } });
}
const check = (value, options = {}) => checkHttpRequest(value, { session, development: false, ...options })?.status ?? 200;

test("workspace reservation lookup is authenticated and read-only", () => {
  const path = "/api/runs/blocked_run/workspace-blockers";
  assert.equal(check(request(path)), 200);
  assert.equal(check(request(path, "GET", { [SESSION_HEADER]: "" })), 401);
  assert.equal(check(request(path, "GET", { origin: "https://other.example" })), 403);
  for (const method of ["POST", "PATCH", "DELETE"]) assert.equal(check(request(path, method)), 405);
});

test("Chrome extension download is authenticated and read-only in Relay and Fixer", () => {
  const previous = process.env.SPARK_PORTABLE_FIXER;
  try {
    for (const mode of ["0", "1"]) {
      process.env.SPARK_PORTABLE_FIXER = mode;
      assert.equal(check(request("/api/chrome-extension")), 200);
      assert.equal(check(request("/api/chrome-extension", "GET", { [SESSION_HEADER]: "" })), 401);
      assert.equal(check(request("/api/chrome-extension", "GET", { origin: "https://other.example" })), 403);
      assert.equal(check(request("/api/chrome-extension", "POST")), 405);
    }
  } finally { if (previous === undefined) delete process.env.SPARK_PORTABLE_FIXER; else process.env.SPARK_PORTABLE_FIXER = previous; }
});

test("chat Markdown download is authenticated, same-origin and read-only in Relay and Fixer", () => {
  const previous = process.env.SPARK_PORTABLE_FIXER, path = "/api/conversations/chat_id/export";
  try {
    for (const mode of ["0", "1"]) {
      process.env.SPARK_PORTABLE_FIXER = mode;
      for (const method of ["GET", "HEAD"]) {
        assert.equal(check(request(path, method)), 200);
        assert.equal(check(request(path, method, { [SESSION_HEADER]: "" })), 401);
        assert.equal(check(request(path, method, { origin: "https://other.example" })), 403);
      }
      for (const method of ["POST", "PATCH", "DELETE"]) assert.equal(check(request(path, method)), 405);
    }
  } finally { if (previous === undefined) delete process.env.SPARK_PORTABLE_FIXER; else process.env.SPARK_PORTABLE_FIXER = previous; }
});

test("session protects every read, mutation, page and static resource", () => {
  for (const [path, method] of [["/", "GET"], ["/_next/static/app.js", "GET"], ["/api/conversations", "GET"], ["/api/chat", "POST"], ["/api/runs/a/stop", "POST"], ["/api/tool-approvals", "POST"], ["/api/tasks", "POST"], ["/api/bots/transfer", "POST"], ["/api/obsidian", "POST"], ["/api/conversations/a", "DELETE"], ["/api/artifacts?file=hello.png", "GET"]]) {
    assert.equal(check(request(path, method)), 200, path);
    assert.equal(check(request(path, method, { [SESSION_HEADER]: "" })), 401, path);
    assert.equal(check(request(path, method, { [SESSION_HEADER]: "b".repeat(64) })), 401, path);
  }
  assert.equal(check(request("/?token=" + session.token, "GET", { [SESSION_HEADER]: "" })), 401);
});

test("valid token never overrides Host/Origin and cross-site rejection", () => {
  for (const headers of [{ host: "evil.test:3219" }, { host: "127.0.0.1:3220" }, { origin: "https://evil.test" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }, { forwarded: "host=evil.test" }]) assert.equal(check(request("/api/chat", "POST", headers)), 403);
  assert.equal(check(request("/api/chat", "POST", { origin: session.origin })), 200);
  assert.equal(check(request("/api/chat", "POST", { "content-type": "text/plain" })), 415);
  assert.equal(check(request("/api/upload", "POST", { "content-type": "multipart/form-data; boundary=test" })), 200);
  assert.equal(check(request("/api/upload", "POST")), 415);
  assert.equal(check(request("/api/runs/a/stop", "POST", { "content-length": "42" })), 415);
  assert.equal(check(request("/api/local-models", "DELETE", { "content-length": "42" })), 415);
  assert.equal(check(request("/api/models", "DELETE")), 405);
  assert.equal(check(request("/api/future-unreviewed", "POST")), 404);
  assert.equal(check(request("/oauth2callback?state=not-an-exception", "GET", { [SESSION_HEADER]: "" })), 401);
});

test("the agent browser's live view: status and End browser session take the session, frames are read-only", () => {
  for (const [path, method] of [["/api/browser?conversationId=a", "GET"], ["/api/browser", "POST"], ["/api/browser/frame?conversationId=a&after=3", "GET"], ["/api/browser/frame?conversationId=a", "HEAD"]]) {
    assert.equal(check(request(path, method)), 200, `${method} ${path}`);
    assert.equal(check(request(path, method, { [SESSION_HEADER]: "" })), 401, `${method} ${path} without the session`);
    assert.equal(check(request(path, method, { origin: "https://evil.test" })), 403, `${method} ${path} cross-origin`);
  }
  assert.equal(check(request("/api/browser", "POST", { "content-type": "text/plain" })), 415, "End browser session is JSON only");
  for (const method of ["POST", "PATCH", "DELETE"]) assert.equal(check(request("/api/browser/frame", method)), 405, `${method} frame`);
  assert.equal(check(request("/api/browser", "DELETE")), 405);
});

test("production fails closed; dev remains local with exact Origin on writes", () => {
  assert.equal(check(request(), { session: null }), 503);
  const dev = { session: null, development: true };
  assert.equal(check(request(), dev), 200);
  assert.equal(check(request("/api/chat", "POST"), dev), 403);
  assert.equal(check(request("/api/chat", "POST", { origin: session.origin }), dev), 200);
  assert.equal(check(new Request("http://remote.test/api/models", { headers: { host: "remote.test" } }), dev), 403);
  assert.throws(() => localOrigin("http://127.0.0.1:3219/path"));
  assert.throws(() => localOrigin("https://remote.test"));
});

test("the development server listens on loopback only, since its perimeter has no secret", () => {
  // Without -H, next dev listened on every interface (2026-10-21): a LAN client sending a loopback Host and the
  // matching Origin passed the header checks above and could read chats and start runs. Only the firewall stood between.
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(scripts.dev, /^next dev (?:.* )?(?:-H|--hostname) 127\.0\.0\.1(?: |$)/);
});

test("the bot folder picker requires an authenticated same-origin JSON POST", () => {
  assert.equal(check(request("/api/bots/folders", "POST")), 200);
  assert.equal(check(request("/api/bots/folders", "POST", { [SESSION_HEADER]: "" })), 401);
  assert.equal(check(request("/api/bots/folders", "POST", { origin: "https://evil.test" })), 403);
  assert.equal(check(request("/api/bots/folders", "POST", { "content-type": "text/plain" })), 415);
  for (const method of ["GET", "HEAD", "DELETE", "PATCH"]) assert.equal(check(request("/api/bots/folders", method)), 405);
});

test("explicit standalone session requires both origin and a strong token", () => {
  const token = process.env.SPARK_HTTP_TOKEN, origin = process.env.SPARK_HTTP_ORIGIN;
  try {
    delete process.env.SPARK_HTTP_TOKEN; delete process.env.SPARK_HTTP_ORIGIN;
    assert.equal(httpSession(), null);
    process.env.SPARK_HTTP_TOKEN = "weak"; process.env.SPARK_HTTP_ORIGIN = session.origin;
    assert.equal(httpSession(), null);
    process.env.SPARK_HTTP_TOKEN = session.token;
    assert.deepEqual(httpSession(), session);
    process.env.SPARK_HTTP_ORIGIN = "http://untrusted.test";
    assert.equal(httpSession(), null);
  } finally {
    if (token === undefined) delete process.env.SPARK_HTTP_TOKEN; else process.env.SPARK_HTTP_TOKEN = token;
    if (origin === undefined) delete process.env.SPARK_HTTP_ORIGIN; else process.env.SPARK_HTTP_ORIGIN = origin;
  }
});

test("new API handlers cannot silently bypass the central method/body inventory", () => {
  const root = fileURLToPath(new URL("../app/api/", import.meta.url));
  const visit = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name === "route.ts") {
        const url = "/api/" + relative(root, folder).replaceAll("\\", "/").replaceAll(/\[[^\]]+\]/g, "test_id");
        const policy = apiPolicy(url);
        assert.ok(policy, `Declare perimeter policy for ${url}`);
        for (const match of readFileSync(path, "utf8").matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g)) assert.ok(policy.methods.includes(match[1]), `Declare ${match[1]} policy for ${url}`);
      }
    }
  };
  visit(root);
});
