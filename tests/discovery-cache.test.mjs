import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { clearModelContextCache, modelContext } from "../lib/models/modelContext.ts";
import { isLocalHost } from "../lib/models/localHost.ts";

// Cloud discovery (speed plan step 6): 5 s per probe, facts kept 10 minutes per connection type, URL and model.
const GLM = { values: ["low", "high", "max"], default: "max" };
const cloud = { id: "cloud", label: "Ollama Cloud", type: "ollama", baseUrl: "https://ollama.com/v1", apiKey: "test-cloud-key-123" };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; clearModelContextCache(); mock.timers.reset(); });
function serve(handler) {
  const calls = [];
  globalThis.fetch = async (url, options) => { calls.push(String(url)); return handler(String(url), options); };
  return calls;
}
const show = () => Response.json({ model_info: { "glm5_next.context_length": 1048576 }, capabilities: ["thinking", "tools"], thinking: GLM });

test("loopback, private and LAN names are local; everything else is a cloud host", () => {
  for (const host of ["127.0.0.1", "localhost", "10.1.2.3", "172.20.0.5", "192.168.1.235", "[::1]", "[fd12:3456::1]", "gpu-box", "spark.local", "100.100.1.2"]) assert.equal(isLocalHost(host), true, host);
  for (const host of ["ollama.com", "inference-api.nvidia.com", "8.8.8.8", "172.32.0.1", "fdsomething.com", "api.x.ai"]) assert.equal(isLocalHost(host), false, host);
});

test("a cloud model is asked once for 10 minutes, concurrent runs share the answer, and each caller's window applies", async () => {
  const calls = serve(async url => { await new Promise(resolve => setTimeout(resolve, 20)); return url.endsWith("/api/show") ? show() : new Response("", { status: 404 }); });
  const results = await Promise.all(Array.from({ length: 6 }, () => modelContext(cloud, "glm-5.3-flash", 262144)));
  assert.deepEqual(calls, ["https://ollama.com/api/show"], "six workers, one /api/show");
  assert.ok(results.every(result => result.limit === 262144 && result.thinking.default === "max"));
  assert.equal((await modelContext(cloud, "glm-5.3-flash", 65536)).limit, 65536, "the same facts serve a smaller window");
  assert.equal(calls.length, 1);
  await modelContext(cloud, "kimi-k3", 262144); assert.equal(calls.length, 2, "per model");
  clearModelContextCache();
  await modelContext(cloud, "glm-5.3-flash", 262144); assert.equal(calls.length, 3, "saving connections clears it");
});

test("a server on this machine is asked every time", async () => {
  const calls = serve(url => url.endsWith("/props") ? Response.json({ default_generation_settings: { n_ctx: 8192 } }) : Response.json({ data: [{ id: "local-model" }] }));
  for (const baseUrl of ["http://127.0.0.1:8080/v1", "http://localhost:8080/v1", "http://[::1]:8080/v1"]) {
    const local = { ...cloud, id: "local", type: "openai", baseUrl };
    assert.equal((await modelContext(local, "local-model", 262144)).limit, 8192);
    assert.equal((await modelContext(local, "local-model", 262144)).limit, 8192);
  }
  assert.equal(calls.length, 12, "the app reloads its own server, and its loaded window changes with it");
});

test("a server elsewhere on the network (LAN, Tailscale) is asked once per half minute", async () => {
  // Audit 2026-10-21: the Tailscale server was probed for up to 2 s before every run, worker and handoff.
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const calls = serve(url => url.endsWith("/props") ? Response.json({ default_generation_settings: { n_ctx: 8192 } }) : Response.json({ data: [{ id: "local-model" }] }));
  for (const baseUrl of ["http://192.168.1.20:8080/v1", "http://100.101.2.3:8080/v1"]) {
    const network = { ...cloud, id: "network", type: "openai", baseUrl };
    const before = calls.length;
    assert.equal((await modelContext(network, "local-model", 262144)).limit, 8192);
    mock.timers.tick(29_000);
    assert.equal((await modelContext(network, "local-model", 65536)).limit, 8192);
    assert.equal(calls.length - before, 2, `${baseUrl}: /props and /models once`);
    mock.timers.tick(2_000);
    await modelContext(network, "local-model", 262144);
    assert.equal(calls.length - before, 4, `${baseUrl}: asked again after 30 s, since someone may have reloaded it`);
  }
});

test("facts expire after 10 minutes; a failed probe keeps the last complete facts and is retried after a minute", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  let fail = false;
  const calls = serve(async url => { if (fail) throw new TypeError("fetch failed"); return url.endsWith("/api/show") ? show() : new Response("", { status: 404 }); });
  await modelContext(cloud, "glm-5.3-flash", 262144);
  mock.timers.tick(9 * 60_000); await modelContext(cloud, "glm-5.3-flash", 262144); assert.equal(calls.length, 1);
  mock.timers.tick(2 * 60_000); fail = true;
  const stale = await modelContext(cloud, "glm-5.3-flash", 262144);
  assert.equal(calls.length, 3, "/api/show, then /api/ps for a window"); assert.deepEqual(stale.thinking, GLM, "the reasoning levels survive a failed /api/show");
  await modelContext(cloud, "glm-5.3-flash", 262144); assert.equal(calls.length, 3, "no new probe within a minute of a failure");
  mock.timers.tick(61_000); fail = false;
  await modelContext(cloud, "glm-5.3-flash", 262144); assert.equal(calls.length, 4);
});

test("an answer that may change on retry is not kept: an auth failure is asked again after a minute", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  let status = 401;
  const calls = serve(url => url.endsWith("/api/show") && status === 200 ? show() : new Response("", { status }));
  assert.equal((await modelContext(cloud, "glm-5.3-flash", 262144)).thinking, undefined);
  mock.timers.tick(61_000); status = 200;
  assert.deepEqual((await modelContext(cloud, "glm-5.3-flash", 262144)).thinking, GLM);
  assert.equal(calls.filter(url => url.endsWith("/api/show")).length, 2);
});

test("a cloud probe waits up to 5 s, a local one 2 s", async () => {
  // Every answer takes 2.5 s: too slow for a server on this network, in time for the cloud.
  serve((url, options) => new Promise((resolve, reject) => {
    if (options.signal.aborted) return reject(options.signal.reason);
    const timer = setTimeout(() => resolve(url.endsWith("/api/show") ? show() : new Response("", { status: 404 })), 2500);
    options.signal.addEventListener("abort", () => { clearTimeout(timer); reject(options.signal.reason); });
  }));
  const [remote, near] = await Promise.all([modelContext(cloud, "glm-5.3-flash", 262144), modelContext({ ...cloud, id: "lan", baseUrl: "http://192.168.1.235:11434/v1" }, "glm-5.3-flash", 262144)]);
  assert.deepEqual(remote.thinking, GLM);
  assert.equal(near.thinking, undefined, "the local probe gave up after 2 s");
});

test("a stopped run stops waiting for a shared cloud probe without failing it for the others", async () => {
  const calls = serve(async () => { await new Promise(resolve => setTimeout(resolve, 50)); return show(); });
  const stop = new AbortController();
  const stopped = modelContext(cloud, "glm-5.3-flash", 262144, stop.signal), other = modelContext(cloud, "glm-5.3-flash", 262144);
  stop.abort(new Error("Stopped by the user"));
  await assert.rejects(stopped, /Stopped by the user/);
  assert.deepEqual((await other).thinking, GLM); assert.equal(calls.length, 1);
});
