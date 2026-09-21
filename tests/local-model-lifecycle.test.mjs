import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, getSetting, setSetting } from "../lib/db.ts";
import * as local from "../lib/localModels.ts";
import { readConfig } from "../lib/provider.ts";
import { POST as loadModel, DELETE as stopModel } from "../app/api/local-models/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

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
  temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/** Every process and HTTP request is simulated; these tests cannot stop a real server. */
function setup() {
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
  const folder = join(process.env.SPARK_AGENT_HOME, "models");
  mkdirSync(folder, { recursive: true });
  const first = join(folder, "qwen-fixture.gguf"), second = join(folder, "second-fixture.gguf");
  writeFileSync(first, "GGUF fixture"); writeFileSync(second, "GGUF fixture");
  const h = { first, second, children: [], kills: [], requests: [], nativeCommands: [], foreign: null, ready: true, autoExit: true, status: 200 };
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
    h.nativeCommands.push(args);
    throw new Error("Native runtime installation must not run in lifecycle tests.");
  });
  syncBuiltinESMExports();
  mock.method(globalThis, "fetch", async url => {
    h.requests.push(String(url));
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

test("successful load survives app shutdown and is restored once with a usable connection", async () => {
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

test("explicit Stop clears the remembered model even after its process already exited", async () => {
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

test("startup restoration leaves a foreign service alone and does not keep retrying", async () => {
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

test("startup restoration reports missing files and runtimes without downloading or spawning", async () => {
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

test("HTTP 503 is an occupied port, not a ready model or permission to replace the service", async () => {
  const h = setup(); h.foreign = "user-managed-model"; h.status = 503;
  const status = await local.localServerState();
  assert.equal(status.running, false); assert.equal(status.model, null); assert.equal(status.ours, false);
  await assert.rejects(local.loadLocalModel(h.first), /already|port|serving/i);
  assert.equal(h.children.length, 0); assert.equal(h.kills.length, 0);
});

test("a crash after readiness records stderr and the exit reason across an app restart", async () => {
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

test("late exit and error callbacks from an old process cannot erase a replacement model", async () => {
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

test("a child exiting during the readiness probe cannot be recorded as a successful load", async () => {
  const h = setup();
  h.afterProbe = child => { h.afterProbe = undefined; h.exit(child, null, "SIGTERM"); };
  const failed = await local.loadLocalModel(h.first);
  assert.equal(failed.running, false); assert.equal(failed.ours, false);
  assert.ok(failed.error); assert.match(failed.error, /SIGTERM|signal/i);
  assert.ok(!getSetting("models.lastLoadedFile"));
  assert.equal(h.children.length, 1);
});

test("reload waits for the previous process to terminate before starting its replacement", async () => {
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

test("a process that refuses to stop prevents a competing replacement from starting", async () => {
  const h = setup();
  await local.loadLocalModel(h.first);
  h.autoExit = false;
  await assert.rejects(local.loadLocalModel(h.second), /stop|exit|terminat/i);
  assert.equal(h.children.length, 1); assert.equal(h.children[0].alive, true);
  assert.equal(getSetting("models.lastLoadedFile"), h.first);
});

test("an HTTP error during loading is not readiness or a new remembered model", async () => {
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

test("Stop cancels a Load request already waiting for model readiness without recording a crash", async () => {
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

test("Stop during the initial port probe cancels the pending Load before it can spawn", async () => {
  const h = setup(), gate = pauseProbe(h);
  const pending = local.loadLocalModel(h.first).then(value => ({ value }), error => ({ error }));
  await gate.waiting;
  try { await local.stopLocalServer(); } finally { gate.release(); }
  const result = await pending;
  assert.equal(h.children.length, 0, "A cancelled preflight must never resume by spawning a model.");
  assert.ok(result.error);
  assert.ok(!getSetting("models.lastLoadedFile")); assert.ok(!getSetting("models.lastError"));
});

test("Stop while Reload is waiting for the old process prevents a replacement launch", async () => {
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

test("quitting during startup restoration preserves the last successful selection without a crash diagnostic", async () => {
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

test("Stop during timeout cleanup prevents the older Load from restoring a failure diagnostic", async () => {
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
