import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { closeDb } from "../lib/storage/db.ts";
import { cancelDownload, importModelFiles, listDownloads, modelHome, startModelDownload, stopModelDownloads } from "../lib/models/modelLibrary.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanup = [], revision = "a".repeat(40), weight = Buffer.from("GGUF fixture model"), GiB = 1024 ** 3;
afterEach(async () => {
  await stopModelDownloads(); mock.restoreAll(); syncBuiltinESMExports(); closeDb();
  for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const name of ["sparkModelDownloads", "sparkHardwareProbe", "sparkNativeRuntime"]) delete globalThis[name];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const busy = code => Object.assign(new Error(`Fixture: ${code} staging directory lock`), { code });
const windows = { skip: process.platform !== "win32" };

function moveFixtureDirectory(root, source, destination, rename) {
  const paths = [source, destination].map(path => resolve(path));
  for (const path of paths) {
    const rel = relative(resolve(root), path);
    assert.ok(rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel), "Fixture move must stay in its isolated workspace");
  }
  // The test's own ancestor move can hit a scanner lock too. Establish the junction before
  // returning the simulated publication error, otherwise this counts setup failures as retries.
  const delays = [20, 40, 60, 80, 100];
  for (let attempt = 0; ; attempt++) {
    try { rename(...paths); return; }
    catch (error) {
      if (attempt >= delays.length || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) {
        throw new Error(`Could not prepare redirected staging fixture: ${error.message}`, { cause: error });
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]);
    }
  }
}

async function setup(onPublish) {
  const tmp = tempWorkspace(); cleanup.push(() => tmp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { NODE_ENV: "test", SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
    SPARK_CHAT_DB: join(tmp.path, "db.sqlite"), AGENT_WORKSPACE: tmp.path, LLAMA_MODEL_DIRS: join(tmp.path, "external"), HF_TOKEN: "" });
  mkdirSync(modelHome(), { recursive: true });
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve({ checkedAt: Date.now(), platform: process.platform, arch: "x64", cpu: "fixture",
    ramTotal: 64 * GiB, ramAvailable: 60 * GiB, diskFree: 200 * GiB, gpus: [], notes: [] }) };
  const server = await fakeProvider((_body, response, _n, request) => {
    if (request.url.startsWith("/api/models/")) response.end(JSON.stringify({ sha: revision, siblings: [{ rfilename: "model.gguf", lfs: { size: weight.length, sha256: createHash("sha256").update(weight).digest("hex") } }] }));
    else { assert.ok(request.url.endsWith(`/resolve/${revision}/model.gguf`)); response.end(weight); }
  }, { metadata: true });
  cleanup.push(() => server.close()); process.env.SPARK_HF_TEST_URL = new URL(server.url).origin;
  const rename = fs.renameSync; let attempts = 0;
  mock.method(fs, "renameSync", (source, destination) => {
    if (dirname(String(source)) === join(modelHome(), ".downloads") && !String(destination).endsWith(".json")) {
      return onPublish({ source, destination, attempt: ++attempts, rename });
    }
    return rename(source, destination);
  }); syncBuiltinESMExports();
  return { root: tmp.path, attempts: () => attempts, start: () => startModelDownload("owner/model", revision, "gguf", "model.gguf") };
}
async function settled(id) {
  for (let n = 0; n < 500; n++) { const job = listDownloads().find(item => item.id === id); if (job?.status !== "downloading") return job; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error("Fixture transfer did not settle");
}

test("Windows model publication retries transient sharing errors and publishes verified bytes", windows, async () => {
  const s = await setup(({ source, destination, attempt, rename }) => {
    if (attempt <= 3) throw busy(["EPERM", "EACCES", "EBUSY"][attempt - 1]);
    return rename(source, destination);
  });
  const job = await s.start(), done = await settled(job.id);
  assert.equal(done.status, "completed", done.error); assert.equal(s.attempts(), 4);
  assert.deepEqual(readFileSync(join(done.destination, "model.gguf")), weight);
});

test("Windows model publication stops after its bounded retry allowance", windows, async () => {
  const s = await setup(() => { throw busy("EPERM"); });
  const job = await s.start(), done = await settled(job.id);
  assert.equal(done.status, "failed"); assert.match(done.error, /EPERM/);
  assert.equal(s.attempts(), 6); assert.equal(existsSync(done.destination), false);
});

test("non-transient model publication failures do not retry", async () => {
  const s = await setup(() => { throw busy("EIO"); });
  const job = await s.start(), done = await settled(job.id);
  assert.equal(done.status, "failed"); assert.match(done.error, /EIO/); assert.equal(s.attempts(), 1);
  assert.equal(existsSync(done.destination), false);
});

for (const source of ["download", "import"]) test(`Stop waits for ${source} cleanup and its final journal before returning`, async () => {
  const s = await setup(() => { throw busy("EIO"); });
  let entered, release;
  const cleaning = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const unlink = fsPromises.unlink;
  mock.method(fsPromises, "unlink", async path => {
    if (String(path).endsWith(".gguf")) { entered(); await gate; }
    return unlink(path);
  }); syncBuiltinESMExports();
  let stopped;
  try {
    const file = join(s.root, "import.gguf"); writeFileSync(file, weight);
    const job = source === "download" ? await s.start() : await importModelFiles([file], "Fixture");
    await cleaning;
    let returned = false;
    stopped = stopModelDownloads().then(() => { returned = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(returned, false, "asynchronous cleanup must settle before Stop finishes");
    assert.equal(listDownloads().find(row => row.id === job.id).status, "downloading");
    release(); await stopped;
    const record = JSON.parse(readFileSync(join(modelHome(), ".downloads", job.id + ".json"), "utf8"));
    assert.equal(record.status, "cancelled");
    assert.equal(existsSync(join(modelHome(), ".downloads", job.id, source === "download" ? "model.gguf" : basename(file))), false);
    assert.deepEqual(readFileSync(file), weight, "the imported original is preserved");
  } finally { release(); await stopped; }
});

test("Stop interrupts a publication retry before another rename", windows, async () => {
  const s = await setup(({ source }) => { queueMicrotask(() => cancelDownload(basename(source))); throw busy("EPERM"); });
  const job = await s.start(), done = await settled(job.id);
  assert.equal(done.status, "cancelled"); assert.equal(s.attempts(), 1); assert.equal(existsSync(done.destination), false);
});

test("a destination created while publication waits is never overwritten", windows, async () => {
  const s = await setup(({ destination }) => { mkdirSync(destination); writeFileSync(join(destination, "keep.txt"), "untouched"); throw busy("EPERM"); });
  const job = await s.start(), done = await settled(job.id);
  assert.equal(done.status, "failed"); assert.match(done.error, /already installed/); assert.equal(s.attempts(), 1);
  assert.deepEqual(readdirSync(done.destination), ["keep.txt"]); assert.equal(readFileSync(join(done.destination, "keep.txt"), "utf8"), "untouched");
});

test("a redirected staging ancestor is rejected before a publication retry or cleanup follows it", windows, async () => {
  let outside, fixtureLockInjected = false;
  const s = await setup(({ source, rename }) => {
    outside = join(s.root, "outside"); mkdirSync(join(outside, basename(source)), { recursive: true });
    writeFileSync(join(outside, basename(source), "model.gguf"), "untouched");
    moveFixtureDirectory(s.root, dirname(source), join(modelHome(), ".old-downloads"), (from, to) => {
      if (!fixtureLockInjected) { fixtureLockInjected = true; throw busy("EPERM"); }
      rename(from, to);
    });
    symlinkSync(outside, join(modelHome(), ".downloads"), "junction"); throw busy("EPERM");
  });
  const job = await s.start(), done = await settled(job.id);
  assert.equal(fixtureLockInjected, true);
  assert.equal(done.status, "failed"); assert.match(done.error, /symbolic links/); assert.equal(s.attempts(), 1);
  assert.equal(existsSync(done.destination), false);
  assert.deepEqual(readdirSync(outside), [job.id]); assert.equal(readFileSync(join(outside, job.id, "model.gguf"), "utf8"), "untouched");
});

test("local model imports share the guarded Windows publication retry and preserve the original", windows, async () => {
  const s = await setup(({ source, destination, attempt, rename }) => { if (attempt === 1) throw busy("EPERM"); return rename(source, destination); });
  const file = join(s.root, "import.gguf"); writeFileSync(file, weight);
  const job = await importModelFiles([file], "Fixture imported model"), done = await settled(job.id);
  assert.equal(done.status, "completed", done.error); assert.equal(s.attempts(), 2);
  assert.deepEqual(readFileSync(file), weight); assert.deepEqual(readFileSync(join(done.destination, "import.gguf")), weight);
});
