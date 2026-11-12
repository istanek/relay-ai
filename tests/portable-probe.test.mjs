import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { savePortableSettings, portableStatus, updatePortableVault, clearPortableSession } from "../lib/integrations/portableFixer.ts";
import { testPortableConnection } from "../lib/integrations/portableProbe.ts";
import { encryptPortableConnection } from "../lib/integrations/portableConnection.ts";
import { POST } from "../app/api/portable/route.ts";
import { db, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";

const original = { ...process.env }, cleanups = [];
const origin = "http://127.0.0.1:3219", key = "portable-probe-fixture-key-only";
const connection = { baseUrl: "https://probe.invalid/v1", model: "saved-model", type: "openai" };
afterEach(async () => {
  mock.restoreAll();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); clearPortableSession();
  delete globalThis.__sparkPortableSecretValues; delete globalThis.__sparkPortableSettingsBusy;
  for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const profile = join(temp.path, "profile"), workspace = join(temp.path, "workspace");
  mkdirSync(profile); mkdirSync(workspace);
  useProvider("http://127.0.0.1:1/v1", { SPARK_PORTABLE_FIXER: "1", SPARK_CHAT_PROFILE: profile,
    SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace, SPARK_MCP_HIDDEN: "*" });
  clearPortableSession(); return { profile, workspace, file: join(profile, "portable.json") };
}
function save(overrides = {}) { savePortableSettings({ connection: { ...connection, apiKey: key, ...overrides }, commands: "disabled", readFolders: [] }); }
const request = (body = { action: "test" }, options = {}) => new Request(`${origin}/api/portable`, {
  method: "POST", headers: { host: "127.0.0.1:3219", origin, "content-type": "application/json", ...options.headers },
  body: JSON.stringify(body), ...(options.signal ? { signal: options.signal } : {}),
});
const completion = { choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { completion_tokens: 1 } };
const noLeak = value => assert.ok(!JSON.stringify(value).includes(key), "No response/error may contain the API key");
async function provider(handler) { const server = await fakeProvider(handler, { metadata: true }); cleanups.push(() => server.close()); return server; }

for (const type of ["openai", "ollama", "anthropic"]) test(`saved ${type} test performs one bounded inference without tools, history or settings changes`, async () => {
  const fixture = setup(), seen = [];
  const server = await provider((body, response, _n, incoming) => {
    seen.push({ body, url: incoming.url, headers: incoming.headers });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(type === "anthropic"
      ? { type: "message", role: "assistant", content: [{ type: "text", text: "OK" }], stop_reason: "end_turn" }
      : type === "ollama" ? { done: true, message: { role: "assistant", content: "OK" } } : completion));
  });
  save({ baseUrl: server.url, type });
  const before = portableStatus(), saved = readFileSync(fixture.file, "utf8");
  const counts = () => ["messages", "runs", "conversations"].map(table => db().prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count);
  const beforeCounts = counts();
  const response = await POST(request()); assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json(); noLeak(result);
  assert.equal(result.test.status, "ok"); assert.equal(result.test.model, "saved-model");
  assert.ok(result.test.latencyMs >= 0 && Number.isInteger(result.test.latencyMs));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, type === "ollama" ? "/api/chat" : type === "anthropic" ? "/v1/messages" : "/v1/chat/completions");
  assert.equal(seen[0].headers[type === "anthropic" ? "x-api-key" : "authorization"], type === "anthropic" ? key : `Bearer ${key}`);
  if (type === "anthropic") assert.equal(seen[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(seen[0].body.model, "saved-model"); assert.equal(seen[0].body.stream, false);
  assert.deepEqual(seen[0].body.messages, [{ role: "user", content: "Reply with OK." }]);
  assert.equal(type === "ollama" ? seen[0].body.options.num_predict : seen[0].body.max_tokens, 64);
  assert.equal(seen[0].body.tools, undefined);
  assert.deepEqual(portableStatus(), before); assert.equal(readFileSync(fixture.file, "utf8"), saved);
  assert.deepEqual(counts(), beforeCounts); assert.deepEqual(readdirSync(fixture.workspace), []);
});

test("known OpenAI host uses its supported completion budget and never follows a redirect", async () => {
  setup(); save({ baseUrl: "https://api.openai.com/v1" });
  let called = 0;
  mock.method(globalThis, "fetch", async (url, init) => {
    called++; assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(init.redirect, "error"); assert.ok(init.signal);
    const body = JSON.parse(init.body); assert.equal(body.max_completion_tokens, 64); assert.equal(body.max_tokens, undefined);
    return Response.json(completion);
  });
  assert.equal((await testPortableConnection()).status, "ok"); assert.equal(called, 1);
});

test("forgetting and reimporting the same encrypted file restores the original connection and locks again on restart", async () => {
  const fixture = setup(), password = "portable-reimport-fixture-password";
  const seen = [];
  const server = await provider((body, response, _count, incoming) => {
    assert.equal(incoming.headers.authorization, `Bearer ${key}`);
    assert.equal(body.model, "saved-model"); seen.push(body.model);
    response.setHeader("content-type", "application/json"); response.end(JSON.stringify(completion));
  });
  const savedConnection = { ...connection, baseUrl: server.url };
  // Reuse the same serialized export throughout; forgetting must not revoke or
  // damage a user's independent encrypted JSON file.
  const file = JSON.stringify(await encryptPortableConnection({ ...savedConnection, apiKey: key }, password));
  const importFile = password => POST(request({ action: "import", envelope: JSON.parse(file), password }));
  const checkConnection = async () => {
    const response = await POST(request()); assert.equal(response.status, 200);
    const body = await response.json(); assert.equal(body.test.status, "ok"); noLeak(body);
  };
  assert.equal((await importFile(password)).status, 200);
  await checkConnection();
  clearPortableSession();
  assert.equal(portableStatus().vault.locked, true);
  assert.equal((await POST(request({ action: "unlock", password }))).status, 200);
  await checkConnection();
  assert.equal((await POST(request({ action: "forget" }))).status, 200);
  assert.equal(portableStatus().connection.hasKey, false);
  assert.deepEqual(portableStatus().vault, { stored: false, locked: false });
  assert.equal(portableStatus().configured, false); assert.equal(portableStatus().requiresKey, true);
  const missingKey = await POST(request()); assert.equal(missingKey.status, 400);
  assert.match((await missingKey.json()).error, /needs its API key/);
  assert.equal(seen.length, 2, "Forget prevents an unauthenticated connection probe");
  clearPortableSession();
  assert.equal((await POST(request())).status, 400, "The missing-key guard survives restart");
  assert.equal(seen.length, 2);
  assert.equal((await importFile("incorrect-reimport-password")).status, 400);
  assert.equal(portableStatus().connection.hasKey, false, "Failed import cannot restore a prior live key");
  assert.equal((await importFile(password)).status, 200, "The same export and correct password remain usable");
  assert.deepEqual(portableStatus().connection, { ...savedConnection, hasKey: true });
  await checkConnection();
  const disk = readFileSync(fixture.file, "utf8");
  assert.deepEqual(JSON.parse(disk).vault, JSON.parse(file)); noLeak(disk); assert.ok(!disk.includes(password));
  clearPortableSession();
  assert.equal(portableStatus().vault.locked, true); assert.equal(portableStatus().connection.hasKey, false);
  assert.equal((await POST(request())).status, 400);
  assert.equal(seen.length, 3, "A locked restart does not send an unauthenticated probe");
  assert.equal((await POST(request({ action: "unlock", password }))).status, 200);
  await checkConnection(); assert.equal(seen.length, 4);
});

test("errors distinguish key, unavailable server and missing model without echoing secret-bearing bodies", async () => {
  setup(); save();
  for (const [status, data, expected] of [
    [401, { error: { message: key } }, "invalid_key"], [403, { error: key }, "invalid_key"],
    [429, { error: key }, "unavailable"], [503, { error: key }, "unavailable"],
    [404, { error: { code: "model_not_found", message: key } }, "model_missing"],
    [404, { error: `model '${key}' not found, try pulling it first` }, "model_missing"],
    [404, { error: { type: "not_found_error", message: `model: ${key}` } }, "model_missing"],
    [404, { error: { message: "Route not found " + key } }, "rejected"],
    [400, { error: { message: "Unsupported field " + key } }, "rejected"],
    [200, { error: { message: key } }, "invalid_response"],
    [200, { data: [{ id: "saved-model" }] }, "invalid_response"],
    [200, { choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }] }, "invalid_response"],
  ]) {
    const mocked = mock.method(globalThis, "fetch", async () => Response.json(data, { status }));
    const result = await testPortableConnection(); assert.equal(result.status, expected, `${status} ${expected}`); noLeak(result);
    mocked.mock.restore();
  }
  mock.method(globalThis, "fetch", async () => { throw new Error(`Unreachable ${key}`); });
  const failure = await testPortableConnection(); assert.equal(failure.status, "unavailable"); noLeak(failure);
});

test("reasoning that exhausts the tiny probe budget still proves actual inference occurred", async () => {
  setup(); save();
  mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: { role: "assistant", content: "" }, finish_reason: "length" }], usage: { completion_tokens: 64 } }));
  assert.equal((await testPortableConnection()).status, "ok");
});

test("malformed and oversized responses are bounded and discarded", async () => {
  setup(); save();
  for (const makeResponse of [
    () => new Response(`not-json ${key}`),
    () => new Response(new Uint8Array([0xff, 0xfe])),
    () => new Response("x".repeat(33 * 1024)),
    () => new Response("{}", { headers: { "content-length": String(64 * 1024) } }),
  ]) {
    const mocked = mock.method(globalThis, "fetch", async () => makeResponse());
    const result = await testPortableConnection(); assert.equal(result.status, "invalid_response"); noLeak(result);
    mocked.mock.restore();
  }
});

test("missing/locked settings, client overrides and wrong origins never reach a provider", async () => {
  setup();
  const network = mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected provider call"); });
  assert.equal((await POST(request())).status, 400);
  save();
  for (const extra of [{ model: "other" }, { apiKey: "other" }, { connection: { baseUrl: "https://other.invalid" } }]) {
    const response = await POST(request({ action: "test", ...extra })); assert.equal(response.status, 400); noLeak(await response.json());
  }
  assert.equal((await POST(request(undefined, { headers: { origin: "https://other.invalid" } }))).status, 403);
  const password = "portable-probe-password";
  const envelope = await encryptPortableConnection({ ...connection, apiKey: key }, password);
  await updatePortableVault({ action: "import", envelope, password }); clearPortableSession();
  const locked = await POST(request()); assert.equal(locked.status, 400); assert.match((await locked.json()).error, /Unlock/);
  assert.equal(network.mock.calls.length, 0);
});

test("active tasks prevent testing before sending any inference", async () => {
  const fixture = setup(); save();
  const network = mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected provider call"); });
  const conversation = createConversation("Probe fixture", "fixer"), run = beginRun(conversation.id, fixture.workspace, "portable", "saved-model");
  try { assert.equal((await POST(request())).status, 409); assert.equal(network.mock.calls.length, 0); }
  finally { stopRun(run.run.id); finishRun(run.run.id, "stopped"); run.dispose(); }
});

test("a silent provider times out without retries and releases the settings lock", { timeout: 10_000 }, async () => {
  setup();
  let received; const arrived = new Promise(resolve => { received = resolve; });
  const server = await provider(() => received()); save({ baseUrl: server.url });
  const deadline = new AbortController();
  mock.method(AbortSignal, "timeout", ms => { assert.equal(ms, 30_000); return deadline.signal; });
  const pending = POST(request());
  // Slow CI can spend more than 60 ms connecting. Expire only after the fixture has
  // received its one request, so this tests a silent provider rather than host speed.
  await arrived; deadline.abort(new DOMException("Fixture deadline reached", "TimeoutError"));
  const response = await pending; assert.equal(response.status, 200);
  const result = await response.json(); assert.equal(result.test.status, "timeout"); noLeak(result);
  assert.equal(server.requests.length, 1); assert.equal(globalThis.__sparkPortableSettingsBusy, false);
});

test("closing the test cancels a stalled response body promptly and prevents concurrent settings mutations", async () => {
  setup();
  let started; const arrived = new Promise(resolve => { started = resolve; });
  const server = await provider((_body, response) => {
    response.writeHead(200, { "content-type": "application/json" }); response.write("{"); started();
  });
  save({ baseUrl: server.url });
  const before = portableStatus(), controller = new AbortController();
  const testing = POST(request(undefined, { signal: controller.signal }));
  await arrived;
  assert.equal((await POST(request({ action: "forget" }))).status, 429);
  controller.abort();
  const response = await testing; assert.equal(response.status, 200);
  assert.equal((await response.json()).test.status, "cancelled");
  assert.equal(globalThis.__sparkPortableSettingsBusy, false); assert.deepEqual(portableStatus(), before);
});
