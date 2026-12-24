import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, getSetting, setSetting } from "../lib/storage/db.ts";
import * as local from "../lib/models/localModels.ts";
import { readConfig } from "../lib/models/provider.ts";
import { GET as readModels, POST as loadModel, DELETE as stopModel } from "../app/api/local-models/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { ggufModel, laguna, llama, qwen3next } from "./ggufFixture.mjs";
import { REFUSED_MISTRAL5 } from "./llamaEngineFixture.mjs";
// The llama.cpp server lifecycle: every test in this file takes llamaOnly and is skipped on Linux, where the runtime is vLLM.
import { llamaOnly } from "./llamaRuntime.mjs";
import { localWindowFacts } from "../lib/models/localWindowFacts.ts";
import { describeLocalWindow } from "../lib/models/localWindow.ts";
import { knownBudget } from "../lib/models/reasoning.ts";

const initial = { ...process.env };
const localUrl = "http://127.0.0.1:18080/v1";
let temp;
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  closeDb();
  delete globalThis.sparkChatLlama;
  delete globalThis.sparkLocalModelChanging;
  delete globalThis.sparkNativeRuntime;
  delete globalThis.sparkLlamaHelp;
  delete globalThis.sparkHardwareProbe;
  temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/** Every process and HTTP request is simulated; these tests cannot stop a real server. */
function setup({ autoRestore = true } = {}) {
  temp = tempWorkspace();
  for (const key of Object.keys(process.env)) if (/^(LLM_|LLAMA_|SPARK_)/.test(key)) delete process.env[key];
  useProvider("https://cloud.example/v1");
  Object.assign(process.env, {
    SPARK_CHAT_DB: join(temp.path, "test.db"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_AGENT_HOME: join(temp.path, "agent"),
    LLAMA_MODEL_DIRS: join(temp.path, "external"),
    LLAMA_PORT: "18080", LLAMA_SERVER_EXE: process.execPath,
    LLAMA_LOAD_TIMEOUT_MS: "30", LLAMA_STOP_TIMEOUT_MS: "30",
  });
  // Lifecycle tests opt in when exercising restoration. Missing preference is separately covered below.
  if (autoRestore !== null) local.saveLocalModelAutoRestore(autoRestore);
  const folder = join(process.env.SPARK_AGENT_HOME, "models");
  mkdirSync(folder, { recursive: true });
  const first = join(folder, "qwen-fixture.gguf"), second = join(folder, "second-fixture.gguf");
  writeFileSync(first, ggufModel()); writeFileSync(second, ggufModel());
  // help: the mocked binary's --help text (undefined: --help is not expected); props: what its /props answers.
  const h = { first, second, children: [], kills: [], requests: [], nativeCommands: [], helpCalls: [], help: undefined, props: undefined, foreign: null, ready: true, autoExit: true, status: 200 };
  const exit = (child, code = 0, signal = null) => {
    child.alive = false; child.exitCode = code; child.signalCode = signal;
    child.emit("exit", code, signal);
    child.emit("close", code, signal);
  };
  h.exit = exit;
  mock.method(process, "kill", (pid, signal) => {
    const child = h.children.find(item => item.pid === pid);
    assert.ok(child, `Refusing to address a real process (${pid}).`);
    if (!child.alive) throw Object.assign(new Error("No such mocked process"), { code: "ESRCH" });
    if (signal !== 0) {
      h.kills.push({ pid, signal });
      h.onKill?.();
      if (h.autoExit) exit(child, null, signal || "SIGTERM");
    }
    return true;
  });
  mock.method(childProcess, "spawn", (exe, args) => {
    assert.equal(exe, process.execPath, "Only the configured mock runtime may be launched.");
    const child = new EventEmitter(); child.stderr = new EventEmitter();
    Object.assign(child, { pid: 900000 + h.children.length, alive: true, exitCode: null, signalCode: null,
      model: args[args.indexOf("--alias") + 1], args });
    child.kill = signal => process.kill(child.pid, signal || "SIGTERM");
    h.children.push(child);
    return child;
  });
  mock.method(childProcess, "execFile", (...args) => {
    if (args[1]?.[0] === "--help" && h.help !== undefined) { h.helpCalls.push(args[0]); args.at(-1)(null, h.help, ""); return; }
    h.nativeCommands.push(args);
    throw new Error("Native runtime installation must not run in lifecycle tests.");
  });
  syncBuiltinESMExports();
  mock.method(globalThis, "fetch", async url => {
    h.requests.push(String(url));
    if (h.props && String(url) === localUrl.replace(/\/v1$/, "/props") && h.children.some(child => child.alive)) return Response.json(h.props);
    assert.equal(String(url), `${localUrl}/models`, "Restoring may only probe the local model endpoint.");
    await h.beforeProbe?.();
    const child = h.children.findLast(item => item.alive);
    if (h.foreign) return h.status === 200
      ? Response.json({ data: [{ id: h.foreign }] })
      : Response.json({ error: "still loading" }, { status: h.status });
    if (!child) throw new Error("Mock local server is offline");
    if (h.status !== 200) return Response.json({ error: "still loading" }, { status: h.status });
    const result = Response.json({ data: h.ready ? [{ id: child.model }] : [] });
    h.afterProbe?.(child);
    return result;
  });
  return h;
}

test("successful load survives app shutdown and is restored once with a usable connection", llamaOnly, async () => {
  const h = setup();
  const loaded = await local.loadLocalModel(h.first);
  assert.equal(loaded.model, "qwen-fixture"); assert.equal(loaded.error, null);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
  await local.shutdownLocalModel();
  assert.equal(h.children[0].alive, false);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
  delete globalThis.sparkChatLlama;

  await Promise.all([local.restoreLocalModel(), local.restoreLocalModel()]);
  await local.restoreLocalModel();
  assert.equal(h.children.length, 2, "Concurrent and repeated startup calls must share one restoration.");
  assert.equal((await local.localServerState()).model, "qwen-fixture");
  const endpoints = readConfig().endpoints;
  assert.equal(endpoints.filter(endpoint => endpoint.baseUrl === localUrl).length, 1);
  assert.equal(endpoints.find(endpoint => endpoint.id === "test").baseUrl, "https://cloud.example/v1");
});

const startupRequest = (autoRestore, extra = {}, origin = "http://localhost") => new Request("http://localhost/api/local-models", {
  method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ action: "startup", autoRestore, ...extra }),
});

test("a missing startup preference keeps the remembered local model unloaded", llamaOnly, async () => {
  const h = setup({ autoRestore: null }); setSetting("models.lastLoadedFile", h.first);
  assert.equal(local.localModelAutoRestore(), false);
  await local.restoreLocalModel();
  assert.equal(h.children.length, 0); assert.equal(h.requests.length, 0);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
  const loaded = await local.loadLocalModel(h.first);
  assert.equal(loaded.running, true);
  assert.equal(local.localModelAutoRestore(), false, "Explicit Load never opts in to loading on app startup.");
});

test("disabled startup persists, never scans or launches, and still permits explicit Load", llamaOnly, async () => {
  const h = setup();
  assert.equal(local.localModelAutoRestore(), true, "This fixture explicitly opted in to automatic restoration.");
  setSetting("models.lastLoadedFile", h.first);
  const response = await loadModel(startupRequest(false));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { autoRestore: false });
  closeDb();
  assert.equal(local.localModelAutoRestore(), false, "The preference survives reopening its database.");
  const scan = mock.method(fs, "readdirSync", () => { throw new Error("Disabled startup must not enumerate any model directory."); });
  syncBuiltinESMExports();
  await Promise.all([local.restoreLocalModel(), local.restoreLocalModel()]);
  delete globalThis.sparkChatLlama;
  await local.restoreLocalModel();
  assert.equal(scan.mock.callCount(), 0);
  assert.equal(h.children.length, 0); assert.equal(h.requests.length, 0); assert.equal(h.nativeCommands.length, 0);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
  scan.mock.restore(); syncBuiltinESMExports();

  const loaded = await local.loadLocalModel(h.first);
  assert.equal(loaded.running, true); assert.equal(h.children.length, 1);
  assert.equal(local.localModelAutoRestore(), false, "Loading on demand does not re-enable startup loading.");
  await local.shutdownLocalModel(); delete globalThis.sparkChatLlama;
  await local.restoreLocalModel();
  assert.equal(h.children.length, 1);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
});

test("startup preference reads and validation do not probe models or alter the remembered file", llamaOnly, async () => {
  const h = setup(); setSetting("models.lastLoadedFile", h.first);
  const initial = await readModels(new Request("http://localhost/api/local-models?preferences=1"));
  assert.deepEqual(await initial.json(), { autoRestore: true });
  assert.equal(h.requests.length, 0); assert.equal(h.children.length, 0);
  for (const value of ["false", null, 0]) {
    assert.equal((await loadModel(startupRequest(value))).status, 400);
    assert.equal(local.localModelAutoRestore(), true);
  }
  assert.equal((await loadModel(startupRequest(false, { file: h.first }))).status, 400);
  assert.equal((await loadModel(startupRequest(false, {}, "https://foreign.example"))).status, 403);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
  assert.equal(h.requests.length, 0); assert.equal(h.children.length, 0);
  await loadModel(startupRequest(false));
  const status = await readModels(new Request("http://localhost/api/local-models?status=1"));
  assert.equal((await status.json()).autoRestore, false);
});

test("changing startup loading leaves the running model alone and takes effect next startup", llamaOnly, async () => {
  const h = setup(); await local.loadLocalModel(h.first);
  await loadModel(startupRequest(false));
  assert.equal(h.children[0].alive, true); assert.equal(h.kills.length, 0);
  await local.shutdownLocalModel(); delete globalThis.sparkChatLlama;
  await local.restoreLocalModel(); assert.equal(h.children.length, 1);
  await loadModel(startupRequest(true));
  await local.restoreLocalModel();
  assert.equal(h.children.length, 1, "Enabling the future startup preference does not initiate a load now.");
  delete globalThis.sparkChatLlama;
  await local.restoreLocalModel();
  assert.equal(h.children.length, 2); assert.equal(h.children[1].alive, true);
});

test("explicit Stop clears the remembered model even after its process already exited", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  await local.stopLocalServer();
  assert.ok(!getSetting("models.lastLoadedFile"));
  assert.equal(h.children[0].alive, false);
  assert.equal((await local.localServerState()).error, null, "Intentional Stop is not reported as a crash.");
  delete globalThis.sparkChatLlama;
  await local.restoreLocalModel();
  assert.equal(h.children.length, 1);

  await local.loadLocalModel(h.first);
  h.exit(h.children[1], 1);
  assert.ok(!getSetting("models.lastLoadedFile"));
  await local.stopLocalServer();
  assert.ok(!getSetting("models.lastLoadedFile"));
});

test("startup restoration leaves a foreign service alone and does not keep retrying", llamaOnly, async () => {
  const h = setup();
  setSetting("models.lastLoadedFile", h.first); h.foreign = "user-managed-model";
  await local.restoreLocalModel();
  assert.equal(h.children.length, 0); assert.equal(h.kills.length, 0);
  assert.equal((await local.localServerState()).model, "user-managed-model");
  h.foreign = null;
  await local.restoreLocalModel();
  assert.equal(h.children.length, 0, "A failed startup attempt is not an automatic restart loop.");
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
});

test("startup restoration reports missing files and runtimes without downloading or spawning", llamaOnly, async () => {
  const h = setup();
  setSetting("models.lastLoadedFile", join(temp.path, "removed.gguf"));
  await local.restoreLocalModel();
  assert.equal(h.children.length, 0);
  assert.ok((await local.localServerState()).error);

  delete globalThis.sparkChatLlama;
  setSetting("models.lastLoadedFile", h.first);
  process.env.LLAMA_SERVER_EXE = join(temp.path, "missing-llama-server.exe");
  await local.restoreLocalModel();
  assert.equal(h.children.length, 0);
  assert.match((await local.localServerState()).error, /runtime|executable|install/i);
  assert.ok(h.requests.every(url => url === `${localUrl}/models`));
  assert.equal(h.nativeCommands.length, 0);
});

test("HTTP 503 is an occupied port, not a ready model or permission to replace the service", llamaOnly, async () => {
  const h = setup(); h.foreign = "user-managed-model"; h.status = 503;
  const status = await local.localServerState();
  assert.equal(status.running, false); assert.equal(status.model, null); assert.equal(status.ours, false);
  await assert.rejects(local.loadLocalModel(h.first), /already|port|serving/i);
  assert.equal(h.children.length, 0); assert.equal(h.kills.length, 0);
});

test("a crash after readiness records stderr and the exit reason across an app restart", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  const child = h.children[0];
  child.stderr.emit("data", Buffer.from("CUDA error: out of memory\n"));
  h.exit(child, 1);
  const failed = await local.localServerState();
  assert.equal(failed.running, false); assert.equal(failed.ours, false); assert.equal(failed.loading, null);
  assert.match(failed.error, /qwen-fixture/i); assert.match(failed.error, /out of memory/i);
  assert.ok(getSetting("models.lastError"));
  delete globalThis.sparkChatLlama;
  assert.match((await local.localServerState()).error, /out of memory/i);
  assert.ok(!getSetting("models.lastLoadedFile"), "A crashed model must not enter an automatic startup crash loop.");
  await local.restoreLocalModel();
  await local.restoreLocalModel();
  assert.equal(h.children.length, 1);
});

test("a model of a type the engine does not know says so, not that it was slow or that it failed", llamaOnly, async () => {
  const h = setup(); h.ready = false; process.env.LLAMA_LOAD_TIMEOUT_MS = "5000";
  const loading = local.loadLocalModel(h.first);
  while (!h.children.length) await new Promise(resolve => setTimeout(resolve, 5));
  const child = h.children[0];
  // As on the owner's PC: the process is gone at once, and its lines and its end are heard of only afterwards.
  child.alive = false; child.exitCode = 1;
  child.emit("exit", 1, null);
  setTimeout(() => { child.stderr.emit("data", Buffer.from(REFUSED_MISTRAL5)); child.emit("close", 1, null); }, 400);
  const failed = await loading;
  assert.equal(failed.running, false); assert.equal(failed.loading, null);
  assert.match(failed.error, /^qwen-fixture would not load\. The installed llama\.cpp does not know its model type, "mistral5"\./);
  assert.doesNotMatch(failed.error, /in time|smaller model|\u001b|failed to load/);
  assert.equal(getSetting("models.lastError"), failed.error);
  assert.ok(!getSetting("models.lastLoadedFile"));
});

test("a server that ends without a word while loading is not called slow", llamaOnly, async () => {
  const h = setup(); h.ready = false; process.env.LLAMA_LOAD_TIMEOUT_MS = "5000";
  const loading = local.loadLocalModel(h.first);
  while (!h.children.length) await new Promise(resolve => setTimeout(resolve, 5));
  h.exit(h.children[0], 3);
  assert.equal((await loading).error, "qwen-fixture would not load (exit code 3). Load the model again to retry.");
});

test("a server that ends while its state is being read is not reported as still serving beside its failure", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  // What ui-local-model-connection met on the 3.4.0 release build: the process ended after /v1/models had answered and
  // before the read finished, and one answer said "ours, running, the model" beside "stopped unexpectedly". The
  // Local models page showed Running and Serving next to the failure until its next status poll, up to ten seconds.
  h.afterProbe = child => { h.afterProbe = undefined; h.exit(child, 1); };
  const read = await local.localServerState();
  assert.match(read.error, /qwen-fixture stopped unexpectedly/);
  assert.deepEqual([read.running, read.ours, read.occupied, read.model, read.pid], [false, false, false, null, null]);
});

test("a server found gone before its exit was delivered still gets the reason its exit records", llamaOnly, async t => {
  const h = setup();
  await local.loadLocalModel(h.first);
  const child = h.children[0];
  child.stderr.emit("data", Buffer.from("CUDA error: out of memory\n"));
  // On Windows a request to a server that has just ended fails before Node delivers the child's exit, while
  // process.kill(pid, 0) already says the process is gone (measured with a real child on 22 Dec 2026: 25 of 25). A read
  // that reported the failure itself at that moment wrote the general sentence, and the exit, which knows the exit
  // code and what the server printed, found nothing left to report.
  // The exit's timer ends with the test: where the read failed early it would otherwise report into the next test.
  let exits; t.after(() => clearTimeout(exits));
  h.afterProbe = () => { h.afterProbe = undefined; child.alive = false; exits = setTimeout(() => h.exit(child, 1), 20); };
  const read = await local.localServerState();
  assert.match(read.error, /qwen-fixture stopped unexpectedly \(exit code 1\)/); assert.match(read.error, /out of memory/);
  assert.deepEqual([read.running, read.ours, read.occupied, read.model, read.pid], [false, false, false, null, null]);
});

test("a read whose server is gone and whose exit never comes ends after half a second with the general failure", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  const child = h.children[0];
  // The wait for the exit is bounded. Nothing else ends it for a read alone: after a stop that timed out the process
  // keeps its place in the state and its exit is no longer listened to, so a wait without a bound would hold the
  // read until another one cleared the state. The failure is then the general one, since no exit named a reason.
  h.afterProbe = () => { h.afterProbe = undefined; child.alive = false; };
  const started = Date.now();
  const read = await local.localServerState();
  const took = Date.now() - started;
  assert.ok(took >= 400 && took < 5000, `the read took ${took} ms`);
  assert.match(read.error, /^The local model server stopped unexpectedly/);
  assert.deepEqual([read.running, read.ours, read.occupied, read.model, read.pid], [false, false, false, null, null]);
});

test("late exit and error callbacks from an old process cannot erase a replacement model", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  const old = h.children[0];
  await local.loadLocalModel(h.second);
  old.stderr.emit("data", Buffer.from("error: obsolete process\n"));
  old.emit("exit", 1, null);
  old.emit("error", new Error("late old process failure"));
  const current = await local.localServerState();
  assert.equal(current.pid, h.children[1].pid); assert.equal(current.model, "second-fixture");
  assert.equal(current.error, null); assert.equal(current.ours, true);
  assert.equal(getSetting("models.lastLoadedFile"), h.second);
  assert.ok(!getSetting("models.lastError"));
});

test("a child exiting during the readiness probe cannot be recorded as a successful load", llamaOnly, async () => {
  const h = setup();
  h.afterProbe = child => { h.afterProbe = undefined; h.exit(child, null, "SIGTERM"); };
  const failed = await local.loadLocalModel(h.first);
  assert.equal(failed.running, false); assert.equal(failed.ours, false);
  assert.ok(failed.error); assert.match(failed.error, /SIGTERM|signal/i);
  assert.ok(!getSetting("models.lastLoadedFile"));
  assert.equal(h.children.length, 1);
});

test("reload waits for the previous process to terminate before starting its replacement", llamaOnly, async () => {
  const h = setup(); process.env.LLAMA_STOP_TIMEOUT_MS = "500";
  await local.loadLocalModel(h.first);
  h.autoExit = false;
  const pending = local.loadLocalModel(h.second);
  let loaded;
  try {
    // Give the reload a chance to observe the live process and request termination.
    for (let i = 0; i < 20 && !h.kills.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(h.kills.length); assert.equal(h.children.length, 1);
  } finally {
    h.exit(h.children[0], null, "SIGTERM");
    loaded = await pending;
  }
  assert.equal(h.children.length, 2); assert.equal(loaded.model, "second-fixture");
  assert.equal(loaded.error, null);
});

test("a process that refuses to stop prevents a competing replacement from starting", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  h.autoExit = false;
  await assert.rejects(local.loadLocalModel(h.second), /stop|exit|terminat/i);
  assert.equal(h.children.length, 1); assert.equal(h.children[0].alive, true);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
});

test("an HTTP error during loading is not readiness or a new remembered model", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  await local.shutdownLocalModel();
  h.status = 503;
  const failed = await local.loadLocalModel(h.second);
  assert.ok(failed.error); assert.equal(failed.loading, null);
  assert.ok(!getSetting("models.lastLoadedFile"));
  assert.equal(h.children.length, 2, "Failed loads must not spawn an automatic retry.");
  assert.equal(h.children[1].alive, false, "The timed-out owned process must be cleaned up.");
});

function pauseProbe(h, afterSpawn = false) {
  let release, arrived;
  const waiting = new Promise(resolve => { arrived = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  h.beforeProbe = async () => {
    if (afterSpawn && !h.children.length) return;
    h.beforeProbe = undefined;
    arrived();
    await gate;
  };
  return { waiting, release };
}

test("Stop cancels a Load request already waiting for model readiness without recording a crash", llamaOnly, async () => {
  const h = setup(), gate = pauseProbe(h, true);
  const request = new Request("http://localhost/api/local-models", { method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ file: h.first }) });
  const pending = loadModel(request);
  await gate.waiting;
  let stopped;
  try { stopped = await stopModel(); } finally { gate.release(); }
  const loaded = await pending;
  assert.equal(stopped.status, 200); assert.equal(loaded.status, 409);
  assert.equal(h.children.length, 1); assert.equal(h.children[0].alive, false);
  const status = await local.localServerState();
  assert.equal(status.running, false); assert.equal(status.loading, null); assert.equal(status.error, null);
  assert.ok(!getSetting("models.lastLoadedFile")); assert.ok(!getSetting("models.lastError"));
});

test("Stop during the initial port probe cancels the pending Load before it can spawn", llamaOnly, async () => {
  const h = setup(), gate = pauseProbe(h);
  const pending = local.loadLocalModel(h.first).then(value => ({ value }), error => ({ error }));
  await gate.waiting;
  try { await local.stopLocalServer(); } finally { gate.release(); }
  const result = await pending;
  assert.equal(h.children.length, 0, "A cancelled preflight must never resume by spawning a model.");
  assert.ok(result.error);
  assert.ok(!getSetting("models.lastLoadedFile")); assert.ok(!getSetting("models.lastError"));
});

test("Stop while Reload is waiting for the old process prevents a replacement launch", llamaOnly, async () => {
  const h = setup(); process.env.LLAMA_STOP_TIMEOUT_MS = "500";
  await local.loadLocalModel(h.first); h.autoExit = false;
  const pending = local.loadLocalModel(h.second).then(value => ({ value }), error => ({ error }));
  let stopped;
  try {
    for (let i = 0; i < 20 && !h.kills.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(h.kills.length);
    stopped = local.stopLocalServer();
  } finally { h.exit(h.children[0], null, "SIGTERM"); }
  await stopped;
  const result = await pending;
  assert.equal(h.children.length, 1, "An explicit Stop must cancel the reload waiting behind process termination.");
  assert.ok(result.error);
  assert.ok(!getSetting("models.lastLoadedFile")); assert.ok(!getSetting("models.lastError"));
});

test("quitting during startup restoration preserves the last successful selection without a crash diagnostic", llamaOnly, async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  await local.shutdownLocalModel();
  delete globalThis.sparkChatLlama;
  const gate = pauseProbe(h, true);
  // Exclude the historical child so this pause occurs after the restored child starts.
  const originalProbe = h.beforeProbe;
  h.beforeProbe = () => h.children.length > 1 ? originalProbe() : undefined;
  const pending = local.restoreLocalModel();
  await gate.waiting;
  try { await local.shutdownLocalModel(); } finally { gate.release(); }
  await pending;
  assert.equal(h.children.length, 2); assert.equal(h.children[1].alive, false);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
  assert.ok(!getSetting("models.lastError"), "Normal app shutdown must not be logged as a failed restoration.");
});

test("Stop during timeout cleanup prevents the older Load from restoring a failure diagnostic", llamaOnly, async () => {
  const h = setup(); process.env.LLAMA_STOP_TIMEOUT_MS = "500";
  h.ready = false; h.autoExit = false;
  const cleanupStarted = new Promise(resolve => { h.onKill = resolve; });
  const pending = local.loadLocalModel(h.first).then(value => ({ value }), error => ({ error }));
  await cleanupStarted;
  const stopped = local.stopLocalServer();
  h.exit(h.children[0], null, "SIGTERM");
  await stopped;
  const result = await pending;
  assert.ok(result.error); assert.match(result.error.message, /cancel/i);
  assert.equal(h.children.length, 1); assert.equal(h.children[0].alive, false);
  const status = await local.localServerState();
  assert.equal(status.loading, null); assert.equal(status.error, null);
  assert.ok(!getSetting("models.lastLoadedFile"));
  assert.ok(!getSetting("models.lastError"), "Explicit Stop must not acquire a late timeout diagnostic.");
});

// The launch window and the prompt-checkpoint flag (speed plan step 6). Every process, --help and HTTP answer is mocked.
const HELP = "-c,    --ctx-size N                     size of the prompt context\n-cms,  --checkpoint-min-step N          minimum spacing between context checkpoints in tokens (default: 8192)\n";
const arg = (child, flag) => child.args.includes(flag) ? child.args[child.args.indexOf(flag) + 1] : undefined;
const localConnection = (extra = {}) => Object.assign(process.env, { LLM_ENDPOINTS: "test,local_llama", LLM_LOCAL_LLAMA_URL: localUrl, LLM_LOCAL_LLAMA_TYPE: "openai", LLM_LOCAL_LLAMA_LABEL: "Local · llama.cpp", ...extra });
const logged = event => readFileSync(join(process.env.SPARK_LOG_DIR, "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.event === event);
const modelFile = (name, header) => { const file = join(process.env.SPARK_AGENT_HOME, "models", name); writeFileSync(file, ggufModel(header)); return file; };

test("the launch window: the Agent setting, the local connection's window (even above it), LLAMA_MAX_CTX only until one is saved, never above the trained context", llamaOnly, async () => {
  const h = setup(); process.env.SPARK_LOG_DIR = join(temp.path, "logs");
  const shortModel = modelFile("short-fixture.gguf", llama(8192));
  const started = async (file = h.first) => { await local.loadLocalModel(file); return Number(arg(h.children.at(-1), "--ctx-size")); };
  assert.equal(await started(), 32768, "no local connection: the Agent setting");
  localConnection({ LLM_LOCAL_LLAMA_CONTEXT_TOKENS: "131072" });
  assert.equal(await started(), 131072, "the connection's window, above the Agent's 32,768");
  process.env.LLM_LOCAL_LLAMA_CONTEXT_TOKENS = ""; process.env.LLAMA_MAX_CTX = "16384";
  assert.equal(await started(), 16384, "LLAMA_MAX_CTX while the connection has no window");
  process.env.LLM_LOCAL_LLAMA_CONTEXT_TOKENS = "65536";
  assert.equal(await started(), 65536, "a saved window wins over LLAMA_MAX_CTX");
  assert.equal(await started(shortModel), 8192, "an 8k-trained model starts at 8k");
  assert.equal(local.contextFor({ trainedContext: 262144 }), 65536); assert.equal(local.contextFor({ trainedContext: 0 }), 65536);
  assert.deepEqual(logged("local_model.spawned").map(entry => [entry.ctx, entry.ctxLimit, entry.trained]), [[32768, "agent", null], [131072, "setting", null], [16384, "legacy", null], [65536, "setting", null], [8192, "trained", 8192]]);
  assert.deepEqual(h.helpCalls, [], "models that can roll back their cache need no --help check");
  assert.ok(h.children.every(child => !child.args.includes("--checkpoint-min-step")));
});

test("hybrid and sliding-window models start with --checkpoint-min-step 1024 when the build lists it; --help runs once per build and a user's value is kept", llamaOnly, async () => {
  const h = setup(); h.help = HELP; process.env.SPARK_LOG_DIR = join(temp.path, "logs");
  const hybrid = modelFile("coder-fixture.gguf", qwen3next()), swa = modelFile("laguna-fixture.gguf", laguna()), plain = modelFile("plain-fixture.gguf", llama(32768));
  await local.loadLocalModel(hybrid); assert.equal(arg(h.children.at(-1), "--checkpoint-min-step"), "1024");
  await local.loadLocalModel(swa); assert.equal(arg(h.children.at(-1), "--checkpoint-min-step"), "1024");
  await local.loadLocalModel(plain); assert.equal(arg(h.children.at(-1), "--checkpoint-min-step"), undefined);
  assert.deepEqual(h.helpCalls, [process.execPath], "one --help for the build");
  assert.deepEqual(logged("local_model.spawned").map(entry => [entry.kind, entry.checkpointMinStep]), [["hybrid", 1024], ["sliding-window", 1024], [null, null]]);
  process.env.LLAMA_EXTRA_ARGS = "--checkpoint-min-step 4096";
  await local.loadLocalModel(hybrid);
  assert.equal(h.children.at(-1).args.filter(value => value === "--checkpoint-min-step").length, 1); assert.equal(arg(h.children.at(-1), "--checkpoint-min-step"), "4096");
  process.env.LLAMA_EXTRA_ARGS = ""; process.env.LLAMA_ARG_CHECKPOINT_MIN_SPACING_NT = "2048";
  await local.loadLocalModel(hybrid); assert.equal(arg(h.children.at(-1), "--checkpoint-min-step"), undefined, "llama-server reads the user's variable itself");
});

// b10360's own lines for the checkpoint count, its default wrapped onto the next line.
const HELP_B10360 = HELP + "-ctxcp, --ctx-checkpoints, --swa-checkpoints N\n                                        max number of context checkpoints to create per slot (default:\n"
  + "                                        32)[(more info)](https://github.com/ggml-org/llama.cpp/pull/15293)\n                                        (env: LLAMA_ARG_CTX_CHECKPOINTS)\n";
test("hybrid and sliding-window models keep at most 8 prompt checkpoints per slot when the build lists the flag; a user's count is theirs and logged", llamaOnly, async () => {
  const h = setup(); h.help = HELP_B10360; process.env.SPARK_LOG_DIR = join(temp.path, "logs");
  const hybrid = modelFile("coder-fixture.gguf", qwen3next()), swa = modelFile("laguna-fixture.gguf", laguna()), plain = modelFile("plain-fixture.gguf", llama(32768));
  await local.loadLocalModel(hybrid); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), "8");
  assert.deepEqual(h.children.at(-1).args.slice(h.children.at(-1).args.indexOf("--jinja") + 1), ["--checkpoint-min-step", "1024", "--ctx-checkpoints", "8"]);
  await local.loadLocalModel(swa); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), "8");
  await local.loadLocalModel(plain); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), undefined, "a full-attention model makes no checkpoints");
  process.env.LLAMA_EXTRA_ARGS = "-ctxcp 16";
  await local.loadLocalModel(hybrid);
  assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), undefined); assert.equal(arg(h.children.at(-1), "-ctxcp"), "16", "the user's flag, once");
  process.env.LLAMA_EXTRA_ARGS = "--swa-checkpoints=2";
  await local.loadLocalModel(hybrid); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), undefined);
  process.env.LLAMA_EXTRA_ARGS = ""; process.env.LLAMA_ARG_CTX_CHECKPOINTS = "4";
  await local.loadLocalModel(hybrid); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), undefined, "llama-server reads the user's variable itself");
  assert.deepEqual(h.helpCalls, [process.execPath], "one --help for the build");
  assert.deepEqual(logged("local_model.spawned").map(entry => [entry.kind, entry.checkpointMinStep, entry.ctxCheckpoints]),
    [["hybrid", 1024, 8], ["sliding-window", 1024, 8], [null, null, null], ["hybrid", 1024, 16], ["hybrid", 1024, 2], ["hybrid", 1024, 4]]);
});

test("a build that names only --swa-checkpoints gets that spelling; one that names neither keeps its own count", llamaOnly, async () => {
  const h = setup(); h.help = HELP + "--swa-checkpoints N                     max number of SWA checkpoints per slot (default: 3)\n"; process.env.SPARK_LOG_DIR = join(temp.path, "logs");
  await local.loadLocalModel(modelFile("coder-fixture.gguf", qwen3next()));
  assert.equal(arg(h.children.at(-1), "--swa-checkpoints"), "8"); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), undefined);
  delete globalThis.sparkLlamaHelp; h.help = HELP; // another build: its help is read again
  await local.loadLocalModel(modelFile("laguna-fixture.gguf", laguna()));
  assert.equal(arg(h.children.at(-1), "--swa-checkpoints"), undefined); assert.equal(arg(h.children.at(-1), "--ctx-checkpoints"), undefined);
  assert.deepEqual(logged("local_model.spawned").map(entry => entry.ctxCheckpoints), [8, null], "unknown: the build's count is not named");
});

test("an older llama-server whose --help lacks the flag starts a hybrid model without it", llamaOnly, async () => {
  const h = setup(); h.help = "-c,    --ctx-size N\n--swa-full\n";
  const loaded = await local.loadLocalModel(modelFile("coder-fixture.gguf", qwen3next()));
  assert.equal(loaded.error, null); assert.equal(arg(h.children.at(-1), "--checkpoint-min-step"), undefined);
  assert.deepEqual(h.helpCalls, [process.execPath]);
});

test("the window facts read the running server's n_ctx and slots, the model's trained context and a memory estimate, without asking the server again", llamaOnly, async () => {
  const h = setup(); h.help = HELP_B10360; h.props = { default_generation_settings: { n_ctx: 32768 }, total_slots: 4 };
  process.env.SPARK_LOG_DIR = join(temp.path, "logs"); process.env.LLM_CONTEXT_TOKENS = "262144"; process.env.LLAMA_MAX_CTX = "32768";
  localConnection();
  const GiB = 1024 ** 3;
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve({ checkedAt: Date.now(), platform: "win32", arch: "arm64", cpu: "Fixture", ramTotal: 48 * GiB, ramAvailable: 40 * GiB, diskFree: null,
    gpus: [{ name: "NVIDIA RTX Spark N1X", total: 16 * GiB, free: 15 * GiB, unified: true }], notes: [] }) };
  const loaded = await local.loadLocalModel(modelFile("coder-fixture.gguf", qwen3next()));
  assert.deepEqual([loaded.contextTokens, loaded.slots, loaded.launchedContext], [32768, 4, 32768]);
  assert.deepEqual(logged("local_model.ready").map(entry => [entry.ctx, entry.slots]), [[32768, 4]]);
  const requests = h.requests.length, facts = await localWindowFacts();
  assert.equal(h.requests.length, requests, "the facts come from what the load recorded");
  // Qwen3-Coder-Next's recurrent state per sequence (75 MiB): one per slot, and what each prompt checkpoint copies.
  const state = 36 * (3 * 8192 + 128 * 4096) * 4;
  assert.deepEqual({ ...facts, memory: undefined }, { setting: null, legacy: 32768, agent: 262144, model: "coder-fixture", trained: 262144, launched: 32768, reported: 32768, slots: 4, memory: undefined,
    checkpointMinStep: 1024, ctxCheckpoints: 8, checkpointBytes: state, kind: "hybrid" });
  assert.equal(facts.memory.perToken, 24576); assert.equal(facts.memory.budget, (48 + 16) * GiB * .7);
  const weights = statSync(join(process.env.SPARK_AGENT_HOME, "models", "coder-fixture.gguf")).size;
  assert.equal(facts.memory.baseBytes, weights + GiB + state * (4 + 8), "the state of 4 slots and 8 checkpoints of one busy slot");
  const view = describeLocalWindow(facts);
  assert.equal(view.window, 32768); assert.deepEqual(view.limits, ["legacy"]); assert.equal(view.reloadNeeded, false);
  await local.stopLocalServer();
  const stopped = await localWindowFacts();
  assert.deepEqual([stopped.launched, stopped.reported, stopped.model], [null, null, null], "after Stop nothing is running or remembered");
});

test("loading a model reads whether its llama-server caps thinking per request, and loading one on another build reads it again", llamaOnly, async () => {
  const h = setup(); h.props = { build_info: "b10360-48d22e295", default_generation_settings: { n_ctx: 32768 } };
  assert.equal((await local.loadLocalModel(h.first)).error, null);
  assert.equal(knownBudget(localUrl), true, "a run whose /props probe then gets no answer in time still sends Low's budget");
  h.props = { build_info: "b9000-0", default_generation_settings: { n_ctx: 32768 } };
  assert.equal((await local.loadLocalModel(h.second)).error, null);
  assert.equal(knownBudget("http://localhost:18080/v1/"), false, "the same server, however its address is written");
});
