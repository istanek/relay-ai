import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { closeDb } from "../lib/storage/db.ts";
import { cancelDownload, listDownloads, modelHome, startModelDownload, stopModelDownloads } from "../lib/models/modelLibrary.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

// A download of a large model takes hours on an ordinary line. It used to be ended after one (owner, 2026-12-24).
const initial = { ...process.env }, cleanup = [], revision = "b".repeat(40), GiB = 1024 ** 3;
const weight = Buffer.from("GGUF fixture model that arrives slowly");
afterEach(async () => {
  await stopModelDownloads(); mock.restoreAll(); closeDb();
  for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const name of ["sparkModelDownloads", "sparkHardwareProbe", "sparkNativeRuntime"]) delete globalThis[name];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
async function slowHub(pause) {
  const tmp = tempWorkspace(); cleanup.push(() => tmp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { NODE_ENV: "test", SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
    SPARK_CHAT_DB: join(tmp.path, "db.sqlite"), AGENT_WORKSPACE: tmp.path, LLAMA_MODEL_DIRS: join(tmp.path, "external"), HF_TOKEN: "" });
  mkdirSync(modelHome(), { recursive: true });
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve({ checkedAt: Date.now(), platform: process.platform, arch: "x64", cpu: "fixture",
    ramTotal: 64 * GiB, ramAvailable: 60 * GiB, diskFree: 200 * GiB, gpus: [], notes: [] }) };
  const server = await fakeProvider(async (_body, response, _count, request) => {
    if (request.url.startsWith("/api/models/")) return void response.end(JSON.stringify({ sha: revision, siblings: [{ rfilename: "model.gguf", lfs: { size: weight.length, sha256: createHash("sha256").update(weight).digest("hex") } }] }));
    if (request.headers.range) return void response.end(weight); // The fit check reads the file's head on its own.
    response.writeHead(200, { "content-length": String(weight.length) });
    for (let at = 0; at < weight.length && !response.destroyed; at += 8) { response.write(weight.subarray(at, at + 8)); await delay(pause); }
    response.end();
  }, { metadata: true });
  cleanup.push(() => server.close()); process.env.SPARK_HF_TEST_URL = new URL(server.url).origin;
}
/** Any time limit of a minute or more passes at once, so a test sees in a moment what a download meets after hours. */
function hoursPassAtOnce() {
  const real = AbortSignal.timeout.bind(AbortSignal), limits = [];
  mock.method(AbortSignal, "timeout", ms => { limits.push(ms); return real(ms >= 60_000 ? 20 : ms); });
  return limits;
}
async function settled(id) {
  for (let n = 0; n < 1000; n++) { const job = listDownloads().find(item => item.id === id); if (job?.status !== "downloading") return job; await delay(5); }
  throw new Error("Fixture transfer did not settle");
}

test("a model download that takes hours is not ended by a time limit", async () => {
  await slowHub(40); const limits = hoursPassAtOnce();
  const job = await startModelDownload("owner/slow", revision, "gguf", "model.gguf"), done = await settled(job.id);
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(readFileSync(join(done.destination, "model.gguf")), weight, "every byte arrived");
  assert.ok(limits.length > 0 && limits.every(ms => ms <= 30_000), "the catalogue and the fit check keep their short limits");
});

test("Cancel still ends a slow model download", async () => {
  await slowHub(200);
  const job = await startModelDownload("owner/slow", revision, "gguf", "model.gguf");
  for (let n = 0; n < 1000 && !listDownloads().find(item => item.id === job.id).downloaded; n++) await delay(5);
  assert.deepEqual(cancelDownload(job.id), { cancelled: true });
  assert.equal((await settled(job.id)).status, "cancelled");
});
