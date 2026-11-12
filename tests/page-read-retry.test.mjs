import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { fetchPublicPage, PageAddressError, PageAdmissionError } from "../lib/tools/pageFetch.ts";
import { fetchPage } from "../lib/tools/search.ts";
import { readRetryDelay, retryAfterMilliseconds, transientReadCode } from "../lib/tools/httpReadRetry.ts";
import { fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";

const initial = { ...process.env }, originalRender = globalThis.__sparkChatRenderPage, cleanups = [];
afterEach(async () => {
  closeDb();
  globalThis.__sparkChatRenderPage = originalRender;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const allowPrivate = host => host === "127.0.0.1";
async function serve(handler) {
  let hits = 0;
  const server = http.createServer((request, response) => handler(request, response, ++hits));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { url: new URL(`http://127.0.0.1:${server.address().port}/`), hits: () => hits };
}
function publicResponse(t, status, headers = {}) {
  let hits = 0, renders = 0;
  t.mock.method(dns, "lookup", async () => [{ address: "93.184.215.14", family: 4 }]);
  t.mock.method(http, "request", (_url, _options, callback) => {
    const request = new EventEmitter();
    request.end = () => { hits++; callback(Object.assign(Readable.from(["Temporary page"]), { statusCode: status, headers })); };
    return request;
  });
  globalThis.__sparkChatRenderPage = async url => { renders++; return { url, html: "<p>Rendered source content.</p>" }; };
  return { hits: () => hits, renders: () => renders };
}

test("temporary HTTP failures retry at most twice, with observable backoff and an intact final result", async () => {
  const site = await serve((_req, res, hit) => { res.writeHead(hit < 3 ? 503 : 200, { "content-type": "text/plain" }); res.end(hit < 3 ? "Busy" : "Recovered source"); });
  const notices = [];
  const page = await fetchPublicPage(site.url, { allowPrivate, onRetry: notice => notices.push(notice) });
  assert.equal(page.body, "Recovered source"); assert.equal(page.ok, true); assert.equal(site.hits(), 3);
  assert.deepEqual(notices, [{ retry: 1, delayMs: 250, reason: "HTTP_503" }, { retry: 2, delayMs: 750, reason: "HTTP_503" }]);
});

test("a connection reset can recover but an exhausted HTTP retry still returns the real failure", async () => {
  const reset = await serve((req, res, hit) => { if (hit === 1) req.socket.destroy(); else res.end("Recovered"); });
  assert.equal((await fetchPublicPage(reset.url, { allowPrivate })).body, "Recovered"); assert.equal(reset.hits(), 2);
  const busy = await serve((_req, res) => { res.writeHead(502); res.end("Still unavailable"); });
  const page = await fetchPublicPage(busy.url, { allowPrivate });
  assert.equal(busy.hits(), 3); assert.equal(page.ok, false); assert.equal(page.status, 502); assert.equal(page.body, "Still unavailable");
});

test("permanent statuses, content that mentions a failure, and disabled retry never trigger a second GET", async () => {
  for (const status of [200, 401, 403, 404, 500, 503]) {
    const site = await serve((_req, res) => { res.writeHead(status); res.end("503 ECONNRESET please retry"); });
    await fetchPublicPage(site.url, { allowPrivate, ...(status === 503 ? { retry: false } : {}) });
    assert.equal(site.hits(), 1, String(status));
  }
  assert.equal(transientReadCode(new Error("ECONNRESET")), null);
  assert.equal(transientReadCode({ code: "ECONNRESET" }), null);
  assert.equal(transientReadCode(Object.assign(new Error("transport"), { code: "ENOTFOUND" })), null);
});

test("server wait hints and the remaining task budget bound retry without shortening Retry-After", () => {
  const now = Date.parse("2026-10-28T10:00:00Z");
  assert.equal(retryAfterMilliseconds("2", now), 2000);
  assert.equal(retryAfterMilliseconds("Wed, 28 Oct 2026 10:00:03 GMT", now), 3000);
  assert.equal(retryAfterMilliseconds("invalid", now), undefined);
  assert.equal(readRetryDelay(0, 1500), 1500);
  assert.equal(readRetryDelay(0, 3000), null);
  assert.equal(readRetryDelay(0, undefined, 300), null);
  assert.equal(readRetryDelay(2), null);
});

for (const status of [429, 503]) test(`HTTP ${status} with a long Retry-After cannot bypass the wait through the renderer`, async t => {
  const fixture = publicResponse(t, status, { "retry-after": "60" });
  await assert.rejects(fetchPage("http://busy.example/"), /requested a later retry/);
  assert.equal(fixture.hits(), 1); assert.equal(fixture.renders(), 0);
});

test("Stop interrupts backoff immediately and no later request is sent", async () => {
  const site = await serve((_req, res) => { res.writeHead(503); res.end(); });
  const controller = new AbortController();
  await assert.rejects(fetchPublicPage(site.url, { allowPrivate, signal: controller.signal,
    onRetry: () => setTimeout(() => controller.abort(), 10) }), { name: "AbortError" });
  assert.equal(site.hits(), 1);
});

test("a Retry-After refusal is honored even when the error response body never finishes", async () => {
  const site = await serve((_req, res) => { res.writeHead(503, { "retry-after": "60" }); res.write("Unfinished error page"); });
  await assert.rejects(fetchPage(site.url.href, undefined, { allowPrivate, until: Date.now() + 5000 }), /requested a later retry/);
  assert.equal(site.hits(), 1);
});

test("deadline expiry aborts an in-flight read and cannot start the browser fallback", async () => {
  const site = await serve((_req, res) => { res.writeHead(200); res.write("Partial"); });
  let renders = 0;
  globalThis.__sparkChatRenderPage = async () => { renders++; throw new Error("Must not render"); };
  await assert.rejects(fetchPage(site.url.href, undefined, { allowPrivate, until: Date.now() + 100 }), PageAdmissionError);
  assert.equal(site.hits(), 1); assert.equal(renders, 0);
  await assert.rejects(fetchPublicPage(site.url, { allowPrivate, until: Date.now() - 1 }), PageAdmissionError);
  assert.equal(site.hits(), 1);
});

test("every retry rechecks DNS and durable run admission, with no browser bypass on refusal", async t => {
  const fixture = publicResponse(t, 503);
  let lookups = 0;
  t.mock.method(dns, "lookup", async () => [{ address: ++lookups === 1 ? "93.184.215.14" : "127.0.0.1", family: 4 }]);
  await assert.rejects(fetchPage("http://rebind.example/"), PageAddressError);
  assert.equal(fixture.hits(), 1); assert.equal(fixture.renders(), 0);
  let allowed = true;
  t.mock.method(dns, "lookup", async () => [{ address: "93.184.215.14", family: 4 }]);
  await assert.rejects(fetchPage("http://paused.example/", undefined, {
    onRetry: () => { allowed = false; }, beforeAttempt: () => { if (!allowed) throw new Error("Run is no longer active"); },
  }), PageAdmissionError);
  assert.equal(fixture.hits(), 2); assert.equal(fixture.renders(), 0);
});

test("redirects share one retry budget instead of resetting it at each hop", async () => {
  const site = await serve((_req, res, hit) => {
    if (hit === 2 || hit === 4) res.writeHead(302, { location: "/hop" + hit });
    else res.writeHead(504);
    res.end("Busy");
  });
  const page = await fetchPublicPage(site.url, { allowPrivate });
  assert.equal(page.status, 504); assert.equal(site.hits(), 5);
});

for (const stop of [false, true]) test(`real harness: ${stop ? "Stop during backoff cancels" : "HTTP recovery stays inside one tool call"}`, async () => {
  const site = await serve((_req, res, hit) => { res.writeHead(hit === 1 ? 503 : 200, { "content-type": "text/plain" }); res.end(hit === 1 ? "Busy" : "Source: 42"); });
  let modelCalls = 0;
  const provider = await fakeProvider((body, res) => {
    if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] }));
    reply(res, ++modelCalls === 1 ? { calls: [{ name: "fetch_page", args: { url: site.url.href } }] } : { content: "The source says 42." });
  });
  cleanups.push(() => provider.close());
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path });
  saveBot({ ...getBot("spark"), tools: ["fetch_page"], handoffs: false, teammates: [] });
  const conv = createConversation("Read retry fixture", "spark"), entry = beginRun(conv.id, temp.path, "test", "test-model", 30);
  addMessage(conv.id, "user", `Read ${site.url.href} and report its value.`, { runId: entry.run.id });
  let retryEvents = 0;
  const outcome = await executeRun(entry, event => {
    if (event.type === "stage" && event.detail?.includes("temporary connection")) {
      retryEvents++; if (stop) stopRun(entry.run.id, "User Stop during retry");
    }
  });
  const rows = listMessages(conv.id).filter(row => row.role === "tool");
  assert.equal(retryEvents, 1, JSON.stringify({ status: outcome.run.status, rows, modelCalls, hits: site.hits() })); assert.equal(rows.length, 1); assert.equal(rows[0].name, "fetch_page");
  assert.equal(site.hits(), stop ? 1 : 2); assert.equal(modelCalls, stop ? 1 : 2);
  assert.equal(outcome.run.status, stop ? "stopped" : "completed");
  if (!stop) assert.match(rows[0].content, /Source: 42/);
});
