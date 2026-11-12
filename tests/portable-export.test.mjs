import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { GET, POST } from "../app/api/portable-export/route.ts";
import { decryptPortableConnection } from "../lib/integrations/portableConnection.ts";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { useProvider, fakeProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
const savedSecrets = globalThis.__sparkChatSecrets;
const fixtureKey = "nvidia-fixture-existing-key-never-real";
const password = "portable fixture passphrase";
const origin = "http://127.0.0.1:3210";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  mock.restoreAll();
  closeDb();
  delete globalThis.__sparkPortableExportBusy;
  if (savedSecrets === undefined) delete globalThis.__sparkChatSecrets;
  else globalThis.__sparkChatSecrets = savedSecrets;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  useProvider("https://unselected.example/v1", {
    SPARK_PORTABLE_FIXER: "0", LLM_ENDPOINTS: "nvidia,test,local",
    LLM_NVIDIA_URL: "https://inference-api.nvidia.com/v1", LLM_NVIDIA_TYPE: "openai",
    LLM_NVIDIA_LABEL: "NVIDIA Inference", LLM_NVIDIA_KEY: fixtureKey, LLM_NVIDIA_MODEL: "saved-model",
    LLM_TEST_KEY: "another-fixture-key", LLM_LOCAL_URL: "http://127.0.0.1:8080/v1",
    LLM_LOCAL_TYPE: "openai", LLM_LOCAL_LABEL: "Local", LLM_LOCAL_KEY: "not-needed",
  });
  delete globalThis.__sparkChatSecrets;
  delete globalThis.__sparkPortableExportBusy;
}
const body = (extra = {}) => ({ endpointId: "nvidia", model: "selected-model", password, ...extra });
function request(value = body(), extraHeaders = {}) {
  return new Request(`${origin}/api/portable-export`, { method: "POST",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(value) });
}
const modelRequest = query => new Request(`${origin}/api/portable-export?${query}`);
async function safeFailure(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const text = await response.text();
  assert.ok(!text.includes(fixtureKey)); assert.ok(!text.includes(password));
  return text;
}

test("export lists saved connection metadata without exposing any key or discovered endpoint", async () => {
  setup(); process.env.OLLAMA_LAN_DISCOVERY = "true";
  setSetting("ollama.discovered", JSON.stringify(["127.0.0.1"]));
  setSetting("bots", JSON.stringify([{ id: "other-bot", apiKey: "irrelevant-history-fixture" }]));
  const response = await GET();
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(result.connections.map(item => item.id), ["nvidia", "test", "local"]);
  assert.deepEqual(result.connections[0], { id: "nvidia", label: "NVIDIA Inference",
    baseUrl: "https://inference-api.nvidia.com/v1", type: "openai", model: "saved-model", hasKey: true });
  assert.equal(result.connections[2].hasKey, false);
  const text = JSON.stringify(result);
  for (const value of [fixtureKey, "another-fixture-key", "irrelevant-history-fixture", "lan_ollama"]) assert.ok(!text.includes(value));
  for (const item of result.connections) assert.equal("apiKey" in item, false);
});

test("export encrypts the exact existing NVIDIA connection key and selected model", async () => {
  setup();
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="spark-portable-connection.json"');
  const encrypted = await response.json();
  assert.equal(encrypted.format, "spark-portable-connection"); assert.equal(encrypted.version, 1);
  const serialized = JSON.stringify(encrypted);
  for (const value of [fixtureKey, password, "another-fixture-key", "selected-model", "inference-api.nvidia.com"]) assert.ok(!serialized.includes(value));
  const decrypted = await decryptPortableConnection(encrypted, password);
  assert.deepEqual(decrypted, { label: "NVIDIA Inference", baseUrl: "https://inference-api.nvidia.com/v1",
    type: "openai", model: "selected-model", apiKey: fixtureKey });
  assert.equal(process.env.LLM_NVIDIA_KEY, fixtureKey);
  assert.equal(process.env.LLM_NVIDIA_MODEL, "saved-model", "export does not change the running application's choice");
});

test("client cannot substitute a URL, API key, profile, bot or encryption settings", async () => {
  setup();
  for (const extra of [{ baseUrl: "https://other.example/v1" }, { apiKey: "client-supplied-key" },
    { endpoint: { id: "nvidia", baseUrl: "https://other.example/v1" } }, { profile: "C:/private" },
    { botId: "spark" }, { algorithm: "none" }]) {
    await safeFailure(await POST(request(body(extra))), 400);
  }
  assert.notEqual(globalThis.__sparkPortableExportBusy, true);
});

test("unknown, discovered and ambiguous endpoint IDs cannot export a saved provider's key", async () => {
  setup(); process.env.OLLAMA_LAN_DISCOVERY = "true";
  setSetting("ollama.discovered", JSON.stringify(["127.0.0.1"]));
  for (const endpointId of ["unknown", "lan_ollama_127_0_0_1", "NVIDIA", "nvidia "]) {
    await safeFailure(await POST(request(body({ endpointId }))), 400);
  }
  process.env.LLM_ENDPOINTS = "nvidia,nvidia";
  assert.deepEqual((await (await GET()).json()).connections, []);
  await safeFailure(await POST(request()), 400);
});

test("missing, unopened, malformed and placeholder keys cannot be exported", async () => {
  setup();
  for (const apiKey of ["", "   ", "not-needed", " not-needed ", "saved-encrypted:LLM_NVIDIA_KEY", "saved-encrypted:broken marker",
    "[redacted]", "header\ninjection", "header\tinjection"]) {
    process.env.LLM_NVIDIA_KEY = apiKey;
    const connection = (await (await GET()).json()).connections.find(item => item.id === "nvidia");
    assert.equal(connection.hasKey, false);
    await safeFailure(await POST(request()), 400);
  }
  process.env.LLM_NVIDIA_KEY = fixtureKey;
  globalThis.__sparkChatSecrets = { unopened: ["LLM_NVIDIA_KEY"] };
  assert.equal((await (await GET()).json()).connections[0].hasKey, false);
  await safeFailure(await POST(request()), 400);
  process.env.LLM_ENDPOINTS = ""; process.env.LLM_BASE_URL = "https://saved-default.example/v1";
  process.env.LLM_TYPE = "openai"; process.env.LLM_API_KEY = fixtureKey;
  globalThis.__sparkChatSecrets = { unopened: ["LLM_API_KEY"] };
  await safeFailure(await POST(request(body({ endpointId: "default" }))), 400);
});

test("invalid settings are omitted from metadata and never reflected in an export error", async () => {
  setup();
  process.env.LLM_NVIDIA_URL = `https://unsafe.example/v1?api_key=${fixtureKey}`;
  const list = await (await GET()).json();
  assert.ok(!list.connections.some(item => item.id === "nvidia"));
  assert.ok(!JSON.stringify(list).includes(fixtureKey));
  await safeFailure(await POST(request()), 400);
  process.env.LLM_NVIDIA_URL = "https://inference-api.nvidia.com/v1";
  process.env.LLM_NVIDIA_TYPE = "unsupported-format";
  await safeFailure(await POST(request()), 400);
  assert.equal(globalThis.__sparkPortableExportBusy, false, "validation errors release the export slot");
});

test("portable mode and cross-origin requests cannot export the main application's credentials", async () => {
  setup();
  await safeFailure(await POST(request(body(), { origin: "https://external.example" })), 403);
  await safeFailure(await POST(request(body(), { "content-type": "text/plain" })), 403);
  process.env.SPARK_PORTABLE_FIXER = "1";
  await safeFailure(await GET(), 404);
  await safeFailure(await POST(request()), 404);
});

test("malformed, extra and invalid fields fail without calling encryption", async () => {
  setup();
  for (const value of [null, [], "string", {}, body({ endpointId: "" }), body({ model: "" }),
    body({ model: "a".repeat(301) }), body({ model: "x\0y" }), body({ model: 1 }),
    body({ password: "too-short" }), body({ password: "x".repeat(1025) }), body({ password: 5 }),
    body({ password: "invalid\0password" }), body({ password: "é".repeat(513) })]) {
    await safeFailure(await POST(request(value)), 400);
  }
  const badJson = new Request(`${origin}/api/portable-export`, { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: '{"password":' });
  await safeFailure(await POST(badJson), 400);
  assert.notEqual(globalThis.__sparkPortableExportBusy, true);
});

test("export bounds actual streamed bytes even without Content-Length", async () => {
  setup(); let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(8192).fill(65)); },
    cancel() { cancelled = true; } });
  const oversized = new Request(`${origin}/api/portable-export`, { method: "POST", duplex: "half",
    headers: { origin, "content-type": "application/json" }, body: stream });
  await safeFailure(await POST(oversized), 413); assert.equal(cancelled, true);
  await safeFailure(await POST(request(body(), { "content-length": String(24 * 1024 + 1) })), 413);
  assert.notEqual(globalThis.__sparkPortableExportBusy, true);
});

test("overlapping exports share one bounded encryption slot and release it after completion", async () => {
  setup();
  const responses = await Promise.all([POST(request()), POST(request())]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429]);
  assert.equal(globalThis.__sparkPortableExportBusy, false);
  const next = await POST(request()); assert.equal(next.status, 200);
  assert.equal((await decryptPortableConnection(await next.json(), password)).apiKey, fixtureKey);
});

test("selected saved connection lists all provider models with its own key and no configured fallback", async () => {
  setup();
  let selectedCalls = 0, unrelatedCalls = 0;
  const selected = await fakeProvider((_body, response, _count, req) => {
    selectedCalls++;
    assert.equal(req.url, "/v1/models"); assert.equal(req.headers.authorization, `Bearer ${fixtureKey}`);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: ["zeta", "alpha", "alpha", " beta ", "", "\nunsafe", "nul\0model", "x".repeat(301), fixtureKey]
      .map(id => ({ id })) }));
  }, { metadata: true });
  const unrelated = await fakeProvider((_body, response) => { unrelatedCalls++; response.writeHead(500); response.end(); }, { metadata: true });
  cleanups.push(() => selected.close(), () => unrelated.close());
  process.env.LLM_NVIDIA_URL = selected.url; process.env.LLM_TEST_URL = unrelated.url;
  process.env.OLLAMA_LAN_DISCOVERY = "true";
  setSetting("ollama.discovered", JSON.stringify(["127.0.0.1"]));
  const response = await GET(modelRequest("endpointId=nvidia"));
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(result, { endpointId: "nvidia", models: ["alpha", "beta", "zeta"], error: null });
  assert.equal(selectedCalls, 1); assert.equal(unrelatedCalls, 0);
  assert.ok(!JSON.stringify(result).includes(fixtureKey)); assert.ok(!JSON.stringify(result).includes("another-fixture-key"));
  assert.ok(!result.models.includes("saved-model") && !result.models.includes("test-model"));
  const metadata = await (await GET(new Request(`${origin}/api/portable-export`))).json();
  assert.equal(metadata.connections[0].model, "saved-model"); assert.equal(selectedCalls, 1, "metadata GET remains network-free");
});

test("model discovery output is bounded, deduplicated and sorted", async () => {
  setup();
  const provider = await fakeProvider((_body, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [...Array.from({ length: 10_005 }, (_, i) => ({ id: `model-${String(10_004 - i).padStart(5, "0")}` })), { id: "model-00005" }] }));
  }, { metadata: true });
  cleanups.push(() => provider.close()); process.env.LLM_NVIDIA_URL = provider.url;
  const result = await (await GET(modelRequest("endpointId=nvidia"))).json();
  assert.equal(result.models.length, 10_000); assert.equal(new Set(result.models).size, 10_000);
  assert.deepEqual(result.models, [...result.models].sort());
});

test("empty and failing provider model lists do not claim that the configured model is available or expose provider errors", async () => {
  setup(); let mode = "empty";
  const provider = await fakeProvider((_body, response) => {
    response.writeHead(mode === "error" ? 401 : 200, { "content-type": "application/json" });
    response.end(mode === "error" ? JSON.stringify({ error: `Invalid bearer ${fixtureKey}` }) : JSON.stringify({ data: [] }));
  }, { metadata: true });
  cleanups.push(() => provider.close()); process.env.LLM_NVIDIA_URL = provider.url;
  for (const value of ["empty", "error"]) {
    mode = value;
    const response = await GET(modelRequest("endpointId=nvidia")); assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.endpointId, "nvidia"); assert.deepEqual(result.models, []); assert.equal(typeof result.error, "string");
    assert.ok(!JSON.stringify(result).includes(fixtureKey)); assert.ok(!JSON.stringify(result).includes("saved-model"));
  }
  mock.method(globalThis, "fetch", async () => { throw new Error(`transport echoed ${fixtureKey}`); });
  const response = await GET(modelRequest("endpointId=nvidia"));
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json(); assert.deepEqual(result.models, []);
  assert.ok(!JSON.stringify(result).includes(fixtureKey)); assert.ok(!result.error.includes("transport echoed"));
});

test("export model lookup tolerates a response slower than the background discovery limit", async () => {
  setup();
  const provider = await fakeProvider(async (_body, response) => {
    await new Promise(resolve => setTimeout(resolve, 4200));
    response.end(JSON.stringify({ data: [{ id: "claude-opus-fixture" }] }));
  }, { metadata: true });
  cleanups.push(() => provider.close()); process.env.LLM_NVIDIA_URL = provider.url;
  const result = await (await GET(modelRequest("endpointId=nvidia"))).json();
  assert.deepEqual(result.models, ["claude-opus-fixture"]);
  assert.equal(result.error, null);
});

test("export model lookup reports safe timeout, authentication and rate-limit guidance", async () => {
  setup();
  for (const [status, message] of [[401, /rejected access/], [403, /rejected access/], [429, /rate limited/], [503, /Could not refresh/]]) {
    const stub = mock.method(globalThis, "fetch", async () => new Response(fixtureKey, { status }));
    const result = await (await GET(modelRequest("endpointId=nvidia"))).json();
    assert.match(result.error, message); assert.ok(!JSON.stringify(result).includes(fixtureKey));
    stub.mock.restore();
  }
  mock.method(globalThis, "fetch", async () => { throw new DOMException("Timeout", "TimeoutError"); });
  assert.match((await (await GET(modelRequest("endpointId=nvidia"))).json()).error, /15 seconds/);
});

test("model-list queries reject overrides, unknown/discovered/duplicate IDs and invalid saved settings before any fetch", async () => {
  setup(); let calls = 0;
  mock.method(globalThis, "fetch", async () => { calls++; throw new Error("Model lookup must not run"); });
  process.env.OLLAMA_LAN_DISCOVERY = "true"; setSetting("ollama.discovered", JSON.stringify(["127.0.0.1"]));
  for (const query of ["endpointId=unknown", "endpointId=lan_ollama_127_0_0_1", "endpointId=NVIDIA", "endpointId=nvidia%20", "endpointId=", "endpointId=%00",
    "endpointId=nvidia&endpointId=test", "endpointId=nvidia&apiKey=client-key", "endpointId=nvidia&baseUrl=https%3A%2F%2Fevil.example",
    "endpointId=nvidia&url=https%3A%2F%2Fevil.example", "endpointId=nvidia&model=override", "apiKey=client-key", `endpointId=${"x".repeat(129)}`]) {
    await safeFailure(await GET(modelRequest(query)), 400);
  }
  process.env.LLM_ENDPOINTS = "nvidia,nvidia";
  await safeFailure(await GET(modelRequest("endpointId=nvidia")), 400);
  process.env.LLM_ENDPOINTS = "nvidia";
  process.env.LLM_NVIDIA_URL = `https://unsafe.example/v1?key=${fixtureKey}`;
  await safeFailure(await GET(modelRequest("endpointId=nvidia")), 400);
  process.env.LLM_NVIDIA_URL = "https://inference-api.nvidia.com/v1"; process.env.LLM_NVIDIA_TYPE = "unsupported";
  await safeFailure(await GET(modelRequest("endpointId=nvidia")), 400);
  assert.equal(calls, 0);
});

test("model-list query requires the saved available key and is unavailable in Portable Fixer", async () => {
  setup(); let calls = 0;
  mock.method(globalThis, "fetch", async () => { calls++; throw new Error("Model lookup must not run"); });
  for (const apiKey of ["", "not-needed", "saved-encrypted:LLM_NVIDIA_KEY", "[redacted]", "key\ninjection"]) {
    process.env.LLM_NVIDIA_KEY = apiKey;
    await safeFailure(await GET(modelRequest("endpointId=nvidia")), 400);
  }
  process.env.LLM_NVIDIA_KEY = fixtureKey; globalThis.__sparkChatSecrets = { unopened: ["LLM_NVIDIA_KEY"] };
  await safeFailure(await GET(modelRequest("endpointId=nvidia")), 400);
  delete globalThis.__sparkChatSecrets; process.env.SPARK_PORTABLE_FIXER = "1";
  await safeFailure(await GET(modelRequest("endpointId=nvidia")), 404);
  assert.equal(calls, 0);
});
