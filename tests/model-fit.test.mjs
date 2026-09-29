import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { inspectHardware, parseNvidiaMemory, availableDisk } from "../lib/modelHardware.ts";
import { assessModelFit, contextMemory, estimateKv, memoryPlan, RECURRENT_STATE_BYTES } from "../lib/modelFit.ts";
import { ggufHeader, laguna, qwen35, qwen3next } from "./ggufFixture.mjs";
import { ggufMemoryMetadata } from "../lib/modelMemoryMetadata.ts";
import { checkModelDownload, startModelDownload, listDownloads, stopModelDownloads } from "../lib/modelLibrary.ts";
import { POST } from "../app/api/model-library/route.ts";
import { closeDb } from "../lib/db.ts";
import { tempWorkspace, fakeProvider } from "./helpers.mjs";
const GiB = 1024 ** 3, initial = { ...process.env }, cleanups = [];
const hardware = (extra = {}) => ({ checkedAt: Date.now(), platform: "win32", arch: "x64", cpu: "Fixture CPU", ramTotal: 64 * GiB, ramAvailable: 48 * GiB, diskFree: 200 * GiB,
  gpus: [{ name: "Fixture GPU", total: 16 * GiB, free: 15 * GiB, unified: false }], notes: [], ...extra });
const metadata = { architecture: "llama", layers: 32, embedding: 4096, heads: 32, kvHeads: 8, context: 131072 };
const fit = (extra = {}) => assessModelFit({ hardware: hardware(), weightBytes: 4 * GiB, downloadBytes: 4 * GiB, contextTokens: 32768, metadata, ...extra });
function gguf(entries = Object.entries({ "general.architecture": "llama", "llama.block_count": 32, "llama.embedding_length": 4096, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8, "llama.context_length": 131072 })) {
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }, str = s => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  return Buffer.concat([Buffer.from("GGUF"), u32(3), u64(1), u64(entries.length), ...entries.flatMap(([key, value]) => [str(key), u32(typeof value === "string" ? 8 : 4), typeof value === "string" ? str(value) : u32(value)])]);
}
afterEach(async () => { await stopModelDownloads(); closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); delete globalThis.sparkHardwareProbe; delete globalThis.sparkModelDownloads; for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
async function fixture(files, prefix = gguf()) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { NODE_ENV: "test", SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), LLM_CONTEXT_TOKENS: "32768", LLAMA_NGL: "99", LLAMA_EXTRA_ARGS: "" });
  const revision = "d".repeat(40), requests = [];
  const provider = await fakeProvider((_body, response, _n, request) => {
    requests.push({ url: request.url, range: request.headers.range });
    if (request.url.startsWith("/api/models/")) return response.end(JSON.stringify({ sha: revision, siblings: files.map(f => ({ rfilename: f.path, size: f.bytes })) }));
    response.end(prefix);
  }, { metadata: true }); cleanups.push(() => provider.close()); process.env.SPARK_HF_TEST_URL = new URL(provider.url).origin;
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve(hardware()) };
  return { temp, revision, requests };
}
test("NVIDIA readings preserve unknown/free-zero values and never merge multiple GPUs", () => {
  const rows = parseNvidiaMemory('"Fixture, GPU", 8192, 0\nNVIDIA GB10, [N/A], [N/A]\nOther GPU, 4096, 2048\nmalformed');
  assert.equal(rows.length, 3); assert.equal(rows[0].total, 8 * GiB); assert.equal(rows[0].free, 0); assert.equal(rows[0].name, "Fixture, GPU");
  assert.equal(rows[1].total, null); assert.equal(rows[1].unified, true); assert.equal(rows[2].free, 2 * GiB);
});
test("hardware probing recognizes Apple shared memory and missing driver evidence without invented VRAM", async () => {
  const h = hardware({ platform: "darwin", arch: "x64", cpu: "Apple M fixture" });
  const apple = await inspectHardware(h, async (exe, args) => { if (exe.includes("sysctl")) { assert.deepEqual(args, ["-n", "hw.optional.arm64"]); return "1"; } throw new Error("No NVIDIA"); });
  assert.equal(apple.gpus[0].unified, true); assert.equal(apple.gpus[0].total, null);
  const win = await inspectHardware(hardware(), async exe => { if (exe.includes("powershell")) return "AMD fixture GPU\n"; throw new Error("Driver unavailable"); });
  assert.equal(win.gpus[0].total, null); assert.ok(win.notes.some(n => n.includes("could not be measured")));
});
test("known GQA metadata includes context cache and a larger context changes the recommendation", () => {
  assert.equal(estimateKv(metadata, 32768), 4 * GiB); assert.equal(fit().status, "fits");
  const smaller = hardware({ gpus: [{ name: "8 GiB", total: 8 * GiB, free: 8 * GiB, unified: false }] });
  assert.equal(fit({ hardware: smaller, contextTokens: 32768 }).status, "not-recommended");
  assert.equal(fit({ hardware: smaller, contextTokens: 4096 }).status, "fits");
  assert.equal(fit({ contextTokens: 1000000, metadata: { ...metadata, context: 8192 } }).contextTokens, 8192);
});
test("oversize variants are discouraged even when CPU offloading could fit in system RAM", () => {
  const result = fit({ weightBytes: 24 * GiB, downloadBytes: 24 * GiB });
  assert.equal(result.status, "not-recommended"); assert.ok(result.reasons.some(s => s.includes("CPU offload"))); assert.ok(result.suggestions.some(s => s.includes("smaller")));
});
test("busy GPU and unknown metadata stay cautious; unsupported/hybrid cache layouts never become a green recommendation", () => {
  assert.equal(fit({ hardware: hardware({ gpus: [{ name: "Busy", total: 16 * GiB, free: GiB, unified: false }] }) }).status, "caution");
  assert.equal(fit({ metadata: {} }).status, "caution"); assert.equal(fit({ metadata: { ...metadata, architecture: "qwen3next" } }).kvBytes, null);
  assert.equal(fit({ customRuntime: true }).status, "caution"); assert.equal(fit({ hardware: hardware({ gpus: [] }) }).status, "unknown");
  const lowRam = fit({ hardware: hardware({ ramTotal: 4 * GiB, ramAvailable: GiB }) });
  assert.equal(lowRam.status, "caution"); assert.ok(lowRam.reasons.some(s => s.includes("System RAM")));
  assert.equal(estimateKv({ ...metadata, kvHeads: 0 }, 32768), null);
});
test("unified memory is counted once and two small GPUs are not treated as one large GPU", () => {
  const unified = fit({ hardware: hardware({ ramTotal: 16 * GiB, ramAvailable: 12 * GiB, gpus: [{ name: "Apple", total: 16 * GiB, free: 12 * GiB, unified: true }] }) });
  assert.equal(unified.memoryBudget, 16 * GiB * .7); assert.ok(unified.memoryBudget < 16 * GiB);
  const pair = [1, 2].map(n => ({ name: `GPU ${n}`, total: 8 * GiB, free: 8 * GiB, unified: false }));
  assert.equal(fit({ hardware: hardware({ gpus: pair }), weightBytes: 10 * GiB }).status, "not-recommended");
});
test("disk shortfall and explicit CPU mode have separate recommendations", () => {
  const lowDisk = fit({ hardware: hardware({ diskFree: GiB }) }); assert.equal(lowDisk.diskEnough, false); assert.equal(lowDisk.title, "Not enough disk space");
  const cpu = fit({ cpuOnly: true }); assert.equal(cpu.status, "caution"); assert.ok(cpu.memoryLabel.includes("CPU"));
  const temp = tempWorkspace(); try { assert.ok(availableDisk(join(temp.path, "not-created", "models")) > 0); } finally { temp.cleanup(); }
});
test("bounded GGUF metadata handles valid headers, truncation and malicious counts", () => {
  assert.deepEqual(ggufMemoryMetadata(gguf()), { ...metadata, keyLength: undefined, valueLength: undefined });
  for (const bytes of [Buffer.from("not GGUF"), gguf().subarray(0, 20), Buffer.alloc(100)]) assert.deepEqual(ggufMemoryMetadata(bytes), {});
  const malformed = gguf(); malformed.writeBigUInt64LE(999999999999n, 16); assert.deepEqual(ggufMemoryMetadata(malformed), {});
  assert.equal(ggufMemoryMetadata(gguf().subarray(0, gguf().length - 2)).layers, 32);
});
test("preflight counts all shards and suggests smaller complete variants without starting any download job", async () => {
  const f = await fixture([{ path: "Q8-00001-of-00002.gguf", bytes: 8 * GiB }, { path: "Q8-00002-of-00002.gguf", bytes: 8 * GiB }, { path: "Q4.gguf", bytes: 7 * GiB }, { path: "broken-00001-of-00002.gguf", bytes: GiB }]);
  const result = await checkModelDownload("fixture/sharded", f.revision, "gguf", "Q8-00001-of-00002.gguf");
  assert.equal(result.weightBytes, 16 * GiB); assert.equal(result.downloadBytes, 16 * GiB); assert.equal(result.status, "not-recommended");
  assert.deepEqual(result.alternatives, [{ file: "Q4.gguf", bytes: 7 * GiB }]); assert.equal(listDownloads().length, 0);
  assert.equal(f.requests.filter(r => r.url.includes("/resolve/")).length, 1); assert.equal(f.requests.at(-1).range, "bytes=0-524287");
});
test("download guard prevents runtime/weight writes until an unsuitable model is explicitly acknowledged", async () => {
  const f = await fixture([{ path: "large.gguf", bytes: 24 * GiB }]);
  const request = acknowledgeRisk => new Request("http://localhost/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "download", repo: "fixture/large", revision: f.revision, format: "gguf", file: "large.gguf", runtime: "llama", autoSetup: false, acknowledgeRisk }) });
  assert.equal((await POST(request(false))).status, 409); assert.equal(listDownloads().length, 0); assert.ok(f.requests.every(r => !r.url.includes("/resolve/")));
  assert.equal((await POST(request("true"))).status, 409);
  const accepted = await POST(request(true)); assert.equal(accepted.status, 200); assert.equal(listDownloads().length, 1);
  await stopModelDownloads();
});
test("unreadable headers remain uncertain, invalid selections do not probe model weights, and cross-origin actions fail", async () => {
  const f = await fixture([{ path: "unknown.gguf", bytes: GiB }], Buffer.alloc(600000));
  const result = await checkModelDownload("fixture/unknown", f.revision, "gguf", "unknown.gguf"); assert.equal(result.status, "caution"); assert.equal(result.kvBytes, null);
  const before = f.requests.length; await assert.rejects(checkModelDownload("fixture/unknown", f.revision, "gguf", "absent.gguf")); assert.equal(f.requests.length, before + 1);
  const foreign = new Request("http://localhost/api/model-library", { method: "POST", headers: { origin: "https://evil.test", "content-type": "application/json" }, body: JSON.stringify({ action: "check-fit" }) });
  assert.equal((await POST(foreign)).status, 403); assert.equal(listDownloads().length, 0);
});

// The owner's RTX Spark N1X: 64 GiB installed, 46.2 GiB visible to Windows, 16,320 MiB dedicated to the GPU.
const n1x = (extra = {}) => hardware({ arch: "arm64", ramTotal: 49606561792, ramAvailable: 40 * GiB, gpus: [{ name: "NVIDIA RTX Spark N1X", total: 16320 * 1024 ** 2, free: 15 * GiB, unified: true }], ...extra });
test("hybrid and sliding-window layouts are read from GGUF metadata", () => {
  const next = ggufMemoryMetadata(ggufHeader(qwen3next()));
  assert.deepEqual([next.architecture, next.layers, next.kvHeads, next.keyLength, next.fullAttentionInterval, next.recurrent, next.slidingWindow], ["qwen3next", 48, 2, 256, 4, true, undefined]);
  const swa = ggufMemoryMetadata(ggufHeader(laguna()));
  assert.deepEqual([swa.architecture, swa.slidingWindow, swa.heads, swa.recurrent], ["laguna", 512, undefined, undefined], "per-layer head counts stay unknown");
});
test("a hybrid model's cache counts only its full-attention layers, plus the recurrent state", () => {
  const next = ggufMemoryMetadata(ggufHeader(qwen3next()));
  assert.deepEqual(contextMemory(next), { perToken: 24576, fixed: RECURRENT_STATE_BYTES, attentionLayers: 12 });
  assert.equal(estimateKv(next, 131072), 3 * GiB + RECURRENT_STATE_BYTES);
  assert.equal(contextMemory(ggufMemoryMetadata(ggufHeader(qwen35()))).perToken, 65536, "16 of 65 blocks keep a cache");
  assert.equal(estimateKv(ggufMemoryMetadata(ggufHeader(laguna())), 32768), null, "sliding-window caches stay unknown");
  assert.equal(estimateKv({ ...next, fullAttentionInterval: undefined }, 32768), null, "without its interval a hybrid stays unknown");
});
test("RTX Spark N1X plans with RAM plus the GPU's dedicated memory, so Qwen3-Coder-Next is judged by its context", () => {
  const plan = memoryPlan(n1x());
  assert.equal(plan.carveOut, 16320 * 1024 ** 2); assert.equal(Number((plan.capacity / GiB).toFixed(2)), 43.5);
  const coder = contextTokens => assessModelFit({ hardware: n1x(), weightBytes: 36282685440, downloadBytes: 0, metadata: ggufMemoryMetadata(ggufHeader(qwen3next())), contextTokens });
  // Before: weights plus 20% alone (40.6 GiB) exceeded 70% of the RAM Windows sees (32.3 GiB), at any context.
  const small = coder(32768);
  assert.notEqual(small.status, "not-recommended"); assert.equal(small.kvBytes, 24576 * 32768 + RECURRENT_STATE_BYTES);
  assert.ok(small.reasons.some(reason => reason.includes("dedicated 15.9 GiB")) && small.reasons.some(reason => reason.includes("12 full-attention layers")));
  const full = coder(262144);
  assert.equal(full.status, "not-recommended"); assert.ok(full.reasons.some(reason => /context memory need 47\.\d GiB/.test(reason)));
  assert.ok(full.suggestions.some(suggestion => suggestion.includes("Server context window")));
  assert.equal(memoryPlan(n1x({ ramTotal: 48 * GiB, gpus: [{ name: "NVIDIA GB10", total: 46 * GiB, free: 40 * GiB, unified: true }] })).capacity, 48 * GiB * .7, "a unified GPU reporting about the whole pool is not counted twice");
});
