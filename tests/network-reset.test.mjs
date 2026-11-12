import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resetNetwork, startWakeWatchdog } from "../lib/platform/networkReset.ts";
import { describeError, errorCode } from "../lib/platform/log.ts";
import { listModels } from "../lib/models/modelDiscovery.ts";

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); delete globalThis.sparkNetworkReset; });
const DISPATCHER = Symbol.for("undici.globalDispatcher.1");
// undici returns a socket to its pool shortly after the body ends; back-to-back requests would open a second connection anyway.
const settle = () => new Promise(resolve => setTimeout(resolve, 50));
/** A keep-alive server that counts TCP connections; `stall` makes it stop answering on connections opened before the switch. */
async function server() {
  let connections = 0, stalled = new Set();
  const sockets = new Set(), body = JSON.stringify({ data: [{ id: "cloud-model" }] });
  const http = createServer((request, response) => {
    if (stalled.has(request.socket)) return request.socket.pause();
    // A length lets the client keep the connection for the next request, as a real API does.
    response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    response.end(body);
  });
  http.on("connection", socket => { connections++; sockets.add(socket); });
  await new Promise(resolve => http.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => { http.closeAllConnections(); http.close(resolve); }));
  return { url: `http://127.0.0.1:${http.address().port}`, connections: () => connections, stallOld: () => { stalled = new Set(sockets); } };
}

test("resetNetwork swaps the process-wide fetch dispatcher so the next request opens a new connection; it is debounced", async () => {
  const fake = await server();
  await (await fetch(`${fake.url}/v1/models`)).json(); await settle();
  await (await fetch(`${fake.url}/v1/models`)).json(); await settle();
  assert.equal(fake.connections(), 1, "keep-alive reuses the pooled socket");
  const before = globalThis[DISPATCHER];
  assert.ok(before, "Node created its global dispatcher on the first fetch");
  assert.equal(resetNetwork("test", 1_000_000), true);
  assert.notEqual(globalThis[DISPATCHER], before, "a new dispatcher replaces the old one");
  if (Symbol.for("undici.globalDispatcher.2") in globalThis) assert.equal(globalThis[Symbol.for("undici.globalDispatcher.2")], globalThis[DISPATCHER]);
  await (await fetch(`${fake.url}/v1/models`)).json();
  assert.equal(fake.connections(), 2, "the request after the reset opened a fresh connection");
  assert.equal(resetNetwork("again", 1_005_000), false, "a second reset within 10 s is skipped");
  assert.equal(resetNetwork("later", 1_020_000), true);
});

test("after a reset the model catalog no longer waits on a socket that went silent during sleep", async () => {
  const fake = await server();
  const endpoint = { id: "cloud", label: "Ollama cloud", type: "openai", baseUrl: `${fake.url}/v1`, apiKey: "test-key" };
  assert.deepEqual((await listModels(endpoint)).models, ["cloud-model"]); await settle();
  // Sleep: the pooled connection stays open on this side but nothing answers on it any more.
  fake.stallOld();
  resetNetwork("resume", Date.now() + 60_000);
  const started = Date.now(), fresh = await listModels(endpoint);
  assert.deepEqual(fresh.models, ["cloud-model"]); assert.ok(Date.now() - started < 2000, "after the reset a fresh connection answers at once");
  assert.equal(fake.connections(), 2); await settle();
  // Control: the same silence without a reset hangs on the pooled socket until the 4-second timeout.
  fake.stallOld();
  assert.equal((await listModels(endpoint)).error, "No answer within 4 seconds.");
});

test("the wake watchdog resets once for a clock gap and ignores ordinary ticks", () => {
  let clock = 5_000_000, resets = 0;
  const original = globalThis[DISPATCHER];
  class Fake { constructor() { resets++; } close() { return Promise.resolve(); } }
  globalThis[DISPATCHER] = new Fake(); resets = 0;
  cleanups.push(() => { globalThis[DISPATCHER] = original; });
  const tick = startWakeWatchdog({ now: () => clock, schedule: () => ({ unref() {} }) });
  clock += 5_000; tick(); assert.equal(resets, 0, "a normal 5 s tick does not reset");
  clock += 10 * 60_000; tick(); assert.equal(resets, 1, "a 10-minute gap (sleep) resets once");
  clock += 5_000; tick(); assert.equal(resets, 1, "ordinary ticks after the wake do not reset again");
  clock += 45 * 60_000; tick(); assert.equal(resets, 2, "the next sleep resets again");
});

test("errors keep the network cause code, never the cause message", async () => {
  const error = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND ollama.com secret-host-detail" } });
  assert.equal(errorCode(error), "ENOTFOUND");
  assert.deepEqual(describeError(error), { name: "TypeError", message: "fetch failed", code: "ENOTFOUND" });
  assert.ok(!JSON.stringify(describeError(error)).includes("secret-host-detail"));
  assert.equal(errorCode(new Error("plain")), undefined); assert.deepEqual(describeError(new Error("plain")), { name: "Error", message: "plain" });
  const closed = createServer(); await new Promise(resolve => closed.listen(0, "127.0.0.1", resolve)); const port = closed.address().port; await new Promise(resolve => closed.close(resolve));
  const refused = await listModels({ id: "gone", label: "Gone", type: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "x" });
  assert.match(refused.error, /^fetch failed \(ECONNREFUSED\)$/);
});

test("the app wires the reset to wake: powerMonitor in the shell, the watchdog in the server, quick catalog refresh in the window", () => {
  const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8");
  assert.match(main, /import \{[^}]*powerMonitor[^}]*\} from "electron"/);
  assert.match(main, /for \(const event of \["resume", "unlock-screen"\]\) powerMonitor\.on\(event,[\s\S]*?__sparkChatNetworkReset\?\.\(event\)/);
  assert.equal((main.match(/powerMonitor\.on\("suspend"/g) ?? []).length, 1);
  const instrumentation = readFileSync(new URL("../instrumentation.ts", import.meta.url), "utf8");
  assert.equal((instrumentation.match(/startWakeWatchdog\(\)/g) ?? []).length, 1);
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /window\.addEventListener\("online", online\)/); assert.match(page, /\[5000, 15000\]\.map/);
});
