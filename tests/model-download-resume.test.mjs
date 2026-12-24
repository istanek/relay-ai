import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { closeDb } from "../lib/storage/db.ts";
import { cancelDownload, discardDownload, listDownloads, modelHome, resumeDownload, startModelDownload, stopModelDownloads } from "../lib/models/modelLibrary.ts";
import { RECONNECT_DELAYS } from "../lib/models/modelTransfer.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

// A download that broke lost everything it had (owner, 2026-12-24: "to pokracovani preruseneho stahovani udelej taky").
const initial = { ...process.env }, delays = [...RECONNECT_DELAYS], cleanup = [], revision = "c".repeat(40), GiB = 1024 ** 3;
const bytes = (name, size) => Buffer.from(Array.from({ length: size }, (_, index) => (index * 7 + name.length * 13 + (index >> 8)) % 256));
const sha256 = data => createHash("sha256").update(data).digest("hex");
afterEach(async () => {
  await stopModelDownloads(); mock.restoreAll(); syncBuiltinESMExports(); closeDb();
  for (const fn of cleanup.splice(0).reverse()) await fn();
  RECONNECT_DELAYS.splice(0, RECONNECT_DELAYS.length, ...delays);
  for (const name of ["sparkModelDownloads", "sparkHardwareProbe", "sparkNativeRuntime"]) delete globalThis[name];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/**
 * A model repository. `serve(at, response, name)` decides how a request for a file from byte `at` ends; it returns the
 * number of bytes to send before the connection breaks, "hold" to send half of the rest and keep the line open, or
 * nothing to send all of it. `asked` lists every request for a file's own bytes as [name, first byte].
 */
async function hub(files = { "model.gguf": bytes("model.gguf", 200_000) }) {
  RECONNECT_DELAYS.splice(0, RECONNECT_DELAYS.length, 5, 5, 5);
  const tmp = tempWorkspace(); cleanup.push(() => tmp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { NODE_ENV: "test", SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
    SPARK_CHAT_DB: join(tmp.path, "db.sqlite"), AGENT_WORKSPACE: tmp.path, LLAMA_MODEL_DIRS: join(tmp.path, "external"), HF_TOKEN: "" });
  mkdirSync(modelHome(), { recursive: true });
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve({ checkedAt: Date.now(), platform: process.platform, arch: "x64", cpu: "fixture",
    ramTotal: 64 * GiB, ramAvailable: 60 * GiB, diskFree: 200 * GiB, gpus: [], notes: [] }) };
  const state = { files, asked: [], serve: () => undefined, continues: true };
  const server = await fakeProvider(async (_body, response, _count, request) => {
    if (request.url.startsWith("/api/models/")) return void response.end(JSON.stringify({ sha: revision, siblings: Object.entries(files).map(([rfilename, data]) => ({ rfilename, lfs: { size: data.length, sha256: sha256(data) } })) }));
    const name = decodeURIComponent(request.url.split("/").at(-1)), whole = files[name], range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    if (range?.[2]) return void response.end(whole.subarray(0, 64)); // The fit check reads the file's head on its own.
    const at = range && state.continues ? Number(range[1]) : 0;
    state.asked.push([name, range ? Number(range[1]) : 0]);
    const plan = state.serve(at, response, name);
    if (plan === "handled") return;
    response.writeHead(at ? 206 : 200, { "content-length": String(whole.length - at), ...(at ? { "content-range": `bytes ${at}-${whole.length - 1}/${whole.length}` } : {}) });
    if (plan === undefined) return void response.end(whole.subarray(at));
    response.write(whole.subarray(at, at + (plan === "hold" ? Math.floor((whole.length - at) / 2) : plan)));
    if (plan !== "hold") { await delay(30); response.destroy(); }
  }, { metadata: true });
  cleanup.push(() => server.close()); process.env.SPARK_HF_TEST_URL = new URL(server.url).origin;
  return state;
}
const find = id => listDownloads().find(item => item.id === id);
async function until(id, ready, what) {
  for (let n = 0; n < 1500; n++) { const job = find(id); if (ready(job)) return job; await delay(4); }
  throw new Error(`${what}: ${JSON.stringify(find(id))}`);
}
const settled = id => until(id, job => job && job.status !== "downloading", "the transfer did not settle");
const start = (file = "model.gguf") => startModelDownload("owner/big", revision, "gguf", file);
const stage = id => join(modelHome(), ".downloads", id);
/** Holds the line open in the middle of the file and returns the bytes that have arrived by then. */
async function halfway(state, id) { return (await until(id, job => job.downloaded >= Math.floor(Object.values(state.files).at(-1).length / 2) - 1, "half of the file")).downloaded; }

test("a connection that breaks is made again and the download goes on from the byte it had", async () => {
  const state = await hub(); let breaks = 2;
  state.serve = () => breaks-- > 0 ? 70_000 : undefined;
  const job = await start(), done = await settled(job.id);
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(state.asked, [["model.gguf", 0], ["model.gguf", 70_000], ["model.gguf", 140_000]], "no byte is asked for twice");
  assert.ok(readFileSync(join(done.destination, "model.gguf")).equals(state.files["model.gguf"]), "every byte, once and in its place");
  assert.equal(done.resumable, undefined); assert.equal(existsSync(stage(job.id)), false);
});

test("a server that does not continue files, or is busy for a moment, is asked again and sends the whole file", async () => {
  const state = await hub(); state.continues = false; let requests = 0;
  state.serve = (_at, response) => {
    if (++requests === 1) return 70_000;
    if (requests === 2) { response.writeHead(503); response.end(); return "handled"; }
  };
  const done = await settled((await start()).id);
  assert.equal(done.status, "completed", done.error); assert.equal(done.downloaded, 200_000, "bytes that were sent again are not counted twice");
  assert.ok(readFileSync(join(done.destination, "model.gguf")).equals(state.files["model.gguf"]));
});

test("when the line stays down the download ends, keeps its part and goes on from it on request", async () => {
  const state = await hub(); let requests = 0;
  state.serve = (_at, response) => { if (++requests === 1) return 90_000; response.destroy(); return "handled"; };
  const job = await start(), ended = await settled(job.id);
  assert.deepEqual([ended.status, ended.resumable, ended.downloaded, ended.total], ["failed", true, 90_000, 200_000]);
  assert.match(ended.error, /connection|could not be reached/i);
  assert.equal(requests, 1 + RECONNECT_DELAYS.length, "a bounded number of tries without a new byte");
  state.serve = () => undefined; state.asked.length = 0;
  const resumed = await resumeDownload(job.id);
  assert.equal(resumed.id, job.id, "the same download, in the same row");
  const done = await settled(job.id);
  assert.equal(done.status, "completed", done.error); assert.deepEqual(state.asked, [["model.gguf", 90_000]]);
  assert.ok(readFileSync(join(done.destination, "model.gguf")).equals(state.files["model.gguf"]));
  assert.equal(listDownloads().length, 1); await assert.rejects(resumeDownload(job.id), /Nothing of this download is kept/);
});

test("closing the app keeps the part, and the next start of the app offers it", async () => {
  const state = await hub(); state.serve = () => "hold";
  const job = await start(), had = await halfway(state, job.id);
  await stopModelDownloads(); // What quitting runs (electron/main.js).
  delete globalThis.sparkModelDownloads; // A new process knows only the files.
  const kept = find(job.id);
  assert.deepEqual([kept.status, kept.resumable, kept.error], ["interrupted", true, "Relay was closed during the download."]);
  assert.ok(kept.downloaded >= had, `${kept.downloaded} of at least ${had}`);
  state.serve = () => undefined; state.asked.length = 0;
  await resumeDownload(job.id); const done = await settled(job.id);
  assert.equal(done.status, "completed", done.error); assert.deepEqual(state.asked, [["model.gguf", kept.downloaded]]);
});

test("after a crash the record still says downloading; the files say how far it came", async () => {
  const state = await hub(); state.serve = () => "hold";
  const job = await start(); await halfway(state, job.id);
  const file = join(modelHome(), ".downloads", `${job.id}.json`), running = readFileSync(file, "utf8");
  await stopModelDownloads(); delete globalThis.sparkModelDownloads; writeFileSync(file, running);
  assert.equal(JSON.parse(running).status, "downloading");
  const kept = find(job.id);
  assert.deepEqual([kept.status, kept.resumable, kept.downloaded], ["interrupted", true, statSync(join(stage(job.id), "model.gguf")).size]);
});

test("Pause keeps the part, Cancel and Remove give the space back", async () => {
  const state = await hub(); state.serve = () => "hold";
  const first = await start(); await halfway(state, first.id);
  assert.deepEqual(cancelDownload(first.id, { pause: true }), { cancelled: true });
  const paused = await settled(first.id);
  assert.deepEqual([paused.status, paused.resumable, paused.error], ["interrupted", true, "You paused this download."]);
  // Choosing the same model again goes on from the part as well: it is the same download.
  state.asked.length = 0; const again = await start(); assert.equal(again.id, first.id);
  await until(first.id, () => state.asked.length === 1, "the request for the rest"); assert.deepEqual(state.asked, [["model.gguf", paused.downloaded]]);
  cancelDownload(first.id);
  const cancelled = await settled(first.id);
  assert.deepEqual([cancelled.status, cancelled.resumable, existsSync(stage(first.id))], ["cancelled", undefined, false]);
  const second = await start(); assert.notEqual(second.id, first.id, "nothing is left to go on from"); await halfway(state, second.id);
  await assert.rejects(discardDownload(second.id), /Nothing of this download is kept/, "a running download is not removed under itself");
  cancelDownload(second.id, { pause: true }); await settled(second.id);
  const { job } = await discardDownload(second.id);
  assert.deepEqual([job.status, job.downloaded, existsSync(stage(second.id))], ["cancelled", 0, false]);
  assert.equal(find(second.id).resumable, undefined);
  assert.deepEqual(readdirSync(join(modelHome(), ".downloads")).filter(name => !name.endsWith(".json")), []);
});

test("a kept part that is not this file's cannot become a model: it is removed and the file taken from its start", async () => {
  const state = await hub(); state.serve = () => "hold";
  const job = await start(); await halfway(state, job.id); cancelDownload(job.id, { pause: true }); await settled(job.id);
  const path = join(stage(job.id), "model.gguf"), data = readFileSync(path); data[10] ^= 255; writeFileSync(path, data);
  state.serve = () => undefined;
  await resumeDownload(job.id); const failed = await settled(job.id);
  assert.deepEqual([failed.status, failed.error, failed.resumable], ["failed", "Integrity check failed for model.gguf.", undefined]);
  assert.equal(existsSync(failed.destination), false, "nothing is installed");
  state.asked.length = 0; const done = await settled((await start()).id);
  assert.equal(done.status, "completed", done.error); assert.deepEqual(state.asked, [["model.gguf", 0]]);
});

test("of a model in several files the finished ones are read, not downloaded again", async () => {
  const names = ["big-00001-of-00002.gguf", "big-00002-of-00002.gguf"], state = await hub({ [names[0]]: bytes("one", 120_000), [names[1]]: bytes("second", 90_000) });
  state.serve = (_at, _response, name) => name === names[1] ? "hold" : undefined;
  const job = await start(names[0]); await until(job.id, item => item.downloaded >= 120_000 + 44_000, "half of the second file");
  cancelDownload(job.id, { pause: true }); const paused = await settled(job.id);
  assert.equal(paused.total, 210_000); assert.ok(paused.downloaded >= 164_000);
  state.serve = () => undefined; state.asked.length = 0;
  await resumeDownload(job.id); const done = await settled(job.id);
  assert.equal(done.status, "completed", done.error); assert.equal(done.downloaded, 210_000);
  assert.deepEqual(state.asked, [[names[1], paused.downloaded - 120_000]]);
  for (const name of names) assert.ok(readFileSync(join(done.destination, name)).equals(state.files[name]), name);
});

/** Every try to put the finished model in its place fails with this code, as when a scanner holds the folder. */
function heldFolder(code) {
  const rename = fs.renameSync;
  mock.method(fs, "renameSync", (from, to) => {
    if (String(to).endsWith(".json")) return rename(from, to);
    throw Object.assign(new Error(`${code}: fixture`), { code });
  });
  syncBuiltinESMExports();
}
test("a complete model that another program held on to is only put in its place by the next try", async () => {
  const state = await hub(); heldFolder("EPERM");
  const job = await start(), failed = await settled(job.id);
  assert.deepEqual([failed.status, failed.resumable, failed.downloaded], ["failed", true, 200_000]); assert.match(failed.error, /EPERM/);
  mock.restoreAll(); syncBuiltinESMExports(); state.asked.length = 0;
  await resumeDownload(job.id); const done = await settled(job.id);
  assert.equal(done.status, "completed", done.error); assert.deepEqual(state.asked, [], "no byte is downloaded again");
  assert.ok(readFileSync(join(done.destination, "model.gguf")).equals(state.files["model.gguf"]));
});

test("files that cannot be put in their place, and a download stopped before its first byte, leave nothing behind", async () => {
  const state = await hub(); heldFolder("EIO");
  const job = await start(), failed = await settled(job.id);
  assert.deepEqual([failed.status, failed.resumable, existsSync(stage(job.id))], ["failed", undefined, false]);
  mock.restoreAll(); syncBuiltinESMExports(); state.asked.length = 0; state.serve = () => "handled"; // The server is silent.
  const silent = await start(); await until(silent.id, () => state.asked.length === 1, "the request");
  cancelDownload(silent.id, { pause: true }); const stopped = await settled(silent.id);
  assert.deepEqual([stopped.status, stopped.resumable, existsSync(stage(silent.id))], ["cancelled", undefined, false]);
});

test("an answer that will not change is not asked for again", async () => {
  const state = await hub(); let requests = 0;
  state.serve = (_at, response) => { requests++; response.writeHead(403); response.end(); return "handled"; };
  const refused = await settled((await start()).id);
  assert.equal(refused.status, "failed"); assert.match(refused.error, /HTTP 403\. Add a Hugging Face read token/); assert.equal(requests, 1);
  assert.equal(refused.resumable, undefined);
  // A body that ends properly and is short is all the server has: the file differs from the manifest.
  requests = 0; state.serve = (_at, response) => { requests++; response.end(Buffer.alloc(1000)); return "handled"; };
  const short = await settled((await start()).id);
  assert.deepEqual([short.status, short.error, requests], ["failed", "Integrity check failed for model.gguf.", 1]);
});
