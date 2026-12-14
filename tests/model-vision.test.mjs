import { ggufModel } from "./ggufFixture.mjs";
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, symlinkSync, readdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { isImageProjector, isModelWeightFile } from "../lib/models/modelFiles.ts";
import { managedModelSnapshot, selectImageProjector, modelImageSupport, preparedProjector } from "../lib/models/modelVision.ts";
import { modelHome, startModelDownload, prepareModelImageSupport, checkModelImageSupport, checkModelDownload, listDownloads, cancelDownload, stopModelDownloads, hubManifest } from "../lib/models/modelLibrary.ts";
import { listLocalModels, loadLocalModel, localServerState, stopLocalServer } from "../lib/models/localModels.ts";
import { listOfflineModels } from "../lib/models/offlineModels.ts";
import { POST } from "../app/api/model-library/route.ts";
import { tempWorkspace, fakeProvider } from "./helpers.mjs";
import { llamaOnly } from "./llamaRuntime.mjs";

const initial = { ...process.env }, cleanups = [], revision = "a".repeat(40), GiB = 1024 ** 3;
const hash = body => createHash("sha256").update(body).digest("hex");
const weight = ggufModel(), pixels = Buffer.from("GGUF mock image projector");
const descriptor = (path, body = pixels) => ({ path, bytes: body.length, sha256: hash(body) });
afterEach(async () => {
  await stopModelDownloads(); mock.restoreAll(); syncBuiltinESMExports(); closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const name of ["sparkModelDownloads", "sparkHardwareProbe", "sparkChatLlama", "sparkNativeRuntime", "sparkLocalModelChanging"]) delete globalThis[name];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  for (const key of Object.keys(process.env)) if (/^(LLAMA_|LLM_|SPARK_)/.test(key)) delete process.env[key];
  Object.assign(process.env, { NODE_ENV: "test", SPARK_AGENT_HOME: join(temp.path, "agent with spaces"), SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), LLAMA_SERVER_EXE: process.execPath, LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_NGL: "99", LLAMA_PORT: "18080", HF_TOKEN: "" });
  mkdirSync(modelHome(), { recursive: true });
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve({ checkedAt: Date.now(), platform: "win32", arch: "x64", cpu: "fixture", ramTotal: 64 * GiB, ramAvailable: 60 * GiB, diskFree: 200 * GiB, gpus: [{ name: "fixture", total: 48 * GiB, free: 44 * GiB, unified: false }], notes: [] }) };
  return temp.path;
}
async function hub(extra = {}) {
  const files = new Map([["model.gguf", weight], ["mmproj-F16.gguf", pixels], ["mmproj-BF16.gguf", Buffer.from("GGUF alternative projector")]]), requests = [];
  const state = { files, mode: "normal", changed: null, revision, ...extra };
  const server = await fakeProvider(async (_body, response, _n, request) => {
    requests.push(request.url);
    if (request.url.startsWith("/api/models/owner/model/revision/")) return response.end(JSON.stringify({ sha: state.revision, siblings: [...state.files].map(([rfilename, body]) => ({ rfilename, lfs: { size: body.length, sha256: hash(body) } })) }));
    assert.ok(request.url.startsWith(`/owner/model/resolve/${revision}/`));
    const name = decodeURIComponent(request.url.split(`/resolve/${revision}/`)[1]), body = state.files.get(name);
    assert.ok(body, `Unexpected weight request ${request.url}`);
    await state.beforeHeaders?.();
    if (state.mode === "corrupt") return response.end(Buffer.alloc(body.length, 0));
    if (state.mode === "slow") { response.write(body.subarray(0, 1)); await new Promise(resolve => setTimeout(resolve, 100)); }
    state.changed?.();
    response.end(state.mode === "slow" ? body.subarray(1) : body);
  }, { metadata: true });
  cleanups.push(() => server.close()); process.env.SPARK_HF_TEST_URL = new URL(server.url).origin;
  return { state, requests };
}
function snapshot(extra = {}) {
  const directory = join(modelHome(), "owner", "model", revision.slice(0, 12), "model"), file = join(directory, "model.gguf");
  mkdirSync(directory, { recursive: true }); writeFileSync(file, weight);
  const metadata = { repo: "owner/model", revision, format: "gguf", files: ["model.gguf"], ...extra };
  writeFileSync(join(directory, "spark-model.json"), JSON.stringify(metadata));
  return { directory, file, metadataPath: join(directory, "spark-model.json") };
}
async function settled(id) {
  for (let i = 0; i < 500; i++) { const job = listDownloads().find(item => item.id === id); if (job?.status !== "downloading") return job; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error("Mock transfer did not settle");
}
const request = body => new Request("http://localhost/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("projector selection handles bare filenames, canonical alternatives and rejects ambiguous pairings", () => {
  for (const path of ["mmproj.gguf", "mmproj-F16.gguf", "folder/mmproj-BF16.gguf"]) { assert.equal(isImageProjector(path), true); assert.equal(isModelWeightFile(path), false); }
  for (const path of ["imatrix_unsloth.gguf", "MTP/mtp-model.gguf"]) assert.equal(isModelWeightFile(path), false);
  assert.equal(isModelWeightFile("model-UD-Q4_K_M.gguf"), true);
  assert.equal(selectImageProjector([descriptor("mmproj-BF16.gguf"), descriptor("mmproj-F16.gguf")]).path, "mmproj-F16.gguf");
  assert.throws(() => selectImageProjector([descriptor("mmproj-other.gguf"), descriptor("mmproj-F16.gguf")]), /ambiguous/);
  assert.throws(() => selectImageProjector([{ path: "mmproj.gguf", bytes: 10 }]), /checksum/);
  assert.throws(() => selectImageProjector([descriptor("other/mmproj.gguf")], "chosen/model.gguf"), /different model directory/);
  assert.throws(() => selectImageProjector([descriptor("Alpha-Q4_K_M.gguf"), descriptor("Beta-Q4_K_M.gguf"), descriptor("mmproj-F16.gguf")], "Beta-Q4_K_M.gguf"), /different model families/);
  assert.equal(selectImageProjector([descriptor("Qwen3.8-27B-UD-Q4_K_M.gguf"), descriptor("BF16/Qwen3.8-27B-BF16-00001-of-00002.gguf"), descriptor("Qwen3.8-27B-UD-IQ1_XXS.gguf"), descriptor("mmproj-F16.gguf")], "Qwen3.8-27B-UD-Q4_K_M.gguf").path, "mmproj-F16.gguf");
});

test("Qwen snapshot F16/BF16/F32 projectors and MXFP4 weights are one family, while real ambiguity is rejected", () => {
  const selected = "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf";
  const files = [selected, "Qwen3.6-35B-A3B-MXFP4_MOE.gguf", "Qwen3.6-35B-A3B-Q8_0.gguf", "BF16/Qwen3.6-35B-A3B-BF16-00001-of-00002.gguf", "mmproj-BF16.gguf", "mmproj-F32.gguf", "mmproj-F16.gguf"].map(path => descriptor(path));
  assert.equal(selectImageProjector(files, selected).path, "mmproj-F16.gguf");
  assert.throws(() => selectImageProjector([...files, descriptor("Other-Model-MXFP4.gguf")], selected), /different model families/);
  assert.throws(() => selectImageProjector([...files, descriptor("other/mmproj-F16.gguf")], selected), /ambiguous/);
  assert.throws(() => selectImageProjector([...files, descriptor("mmproj-Qwen-Other.gguf")], selected), /ambiguous/);
  assert.throws(() => selectImageProjector([descriptor("mmproj-BF16.gguf"), descriptor("mmproj-F32.gguf")]), /ambiguous/);
});

test("new prepare downloads one pinned projector, accounts for its bytes, and never lists it as a model", async () => {
  setup(); const h = await hub();
  h.state.files.set("imatrix_unsloth.gguf", Buffer.from("imatrix")); h.state.files.set("MTP/mtp-model.gguf", Buffer.from("draft"));
  const fit = await checkModelDownload("owner/model", revision, "gguf", "model.gguf");
  assert.equal(fit.downloadBytes, weight.length + pixels.length); assert.equal(fit.weightBytes, weight.length + pixels.length);
  assert.deepEqual(fit.imageComponent, { file: "mmproj-F16.gguf", bytes: pixels.length }); assert.equal(fit.alternatives.length, 0);
  h.requests.length = 0;
  const job = await startModelDownload("owner/model", revision, "gguf", "model.gguf", { autoSetup: true });
  const done = await settled(job.id); assert.equal(done.status, "completed", done.error); assert.equal(done.total, weight.length + pixels.length);
  assert.equal(h.requests.filter(url => url.includes("/resolve/")).length, 2); assert.ok(!h.requests.some(url => url.includes("BF16")));
  const inventory = listOfflineModels(); assert.equal(inventory.length, 1); assert.equal(inventory[0].imageSupport.status, "prepared");
  const metadata = JSON.parse(readFileSync(join(done.destination, "spark-model.json"), "utf8")); assert.equal(metadata.imageProjector.sha256, hash(pixels));
  assert.equal(await preparedProjector(inventory[0].file, modelHome()), join(done.destination, "mmproj-F16.gguf"));
});

test("named Nemotron projectors pair with NVFP4 weights and exclude correction/draft components", async () => {
  setup(); const h = await hub();
  // File layout read from ggml-org/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-GGUF
  // at 3c91ad1be60865386af92e8147dafb32470b097d. Bytes here are tiny mock payloads.
  const family = "NVIDIA-Nemotron-3.5-Super-VL-120B-A12B", selected = `${family}-NVFP4.gguf`;
  h.state.files = new Map([
    ...["BF16", "NVFP4", "Q4_0", "Q8_0"].map(quant => [`${family}-${quant}.gguf`, weight]),
    [`lilicorr-${family}-NVFP4.gguf`, Buffer.from("correction")],
    [`mtp-${family}-BF16.gguf`, Buffer.from("draft")],
    [`mmproj-${family}-Q8_0.gguf`, Buffer.from("quantized projector")],
    [`mmproj-${family}-BF16.gguf`, pixels],
  ]);
  assert.equal(isModelWeightFile(`lilicorr-${family}-NVFP4.gguf`), false);
  const fit = await checkModelDownload("owner/model", revision, "gguf", selected);
  assert.deepEqual(fit.imageComponent, { file: `mmproj-${family}-BF16.gguf`, bytes: pixels.length });
  assert.equal(fit.downloadBytes, weight.length + pixels.length);
  h.requests.length = 0;
  const job = await startModelDownload("owner/model", revision, "gguf", selected, { autoSetup: false });
  const done = await settled(job.id); assert.equal(done.status, "completed", done.error);
  const metadata = JSON.parse(readFileSync(join(done.destination, "spark-model.json"), "utf8"));
  assert.deepEqual(metadata.files, [selected, `mmproj-${family}-BF16.gguf`]);
  assert.equal(h.requests.filter(url => url.includes("/resolve/")).length, 2);
  assert.equal(await preparedProjector(join(done.destination, selected), modelHome()), join(done.destination, `mmproj-${family}-BF16.gguf`));
  const files = [...h.state.files].map(([path, body]) => descriptor(path, body));
  assert.throws(() => selectImageProjector(files, "Other-NVFP4.gguf"), /ambiguous/);
  assert.throws(() => selectImageProjector([...files, descriptor("mmproj-Other-BF16.gguf")], selected), /ambiguous/);
  assert.throws(() => selectImageProjector(files.map(file => file.path.startsWith("mmproj-") ? { ...file, path: `other/${file.path}` } : file), selected), /different model directory/);
  assert.throws(() => selectImageProjector(files.map(file => file.path === `mmproj-${family}-BF16.gguf` ? { ...file, sha256: undefined } : file), selected), /checksum/);
});

// File layout read from unsloth/Inkling-2-Mini-GGUF at 8078d149286eec7193795413b9e0643da6d11fa1 (owner's report of
// 2026-11-30: its compatibility check gave no result and nothing could be downloaded). Bytes here are mock payloads.
test("a DSpark drafter beside the weights is no second model: the Inkling repository pairs its projector", async () => {
  setup(); const h = await hub();
  const family = "Inkling-2-Mini", selected = `${family}-UD-Q8_K_XL.gguf`, drafter = Buffer.from("drafter");
  const drafters = [`dspark-${family}-Q8_0.gguf`, `dspark-${family}-Q8_0_Old.gguf`, `dspark/dspark-${family}-BF16.gguf`];
  h.state.files = new Map([
    ...["UD-IQ1_M", "UD-Q4_K_M", "UD-Q8_K_XL"].map(quant => [`${family}-${quant}.gguf`, weight]), ...drafters.map(path => [path, drafter]),
    [`Mainline_Support/${family}-UD-Q8_K_XL.gguf_file`, weight], ["imatrix_unsloth.gguf_file", Buffer.from("imatrix")],
    ["mmproj-BF16.gguf", Buffer.from("GGUF alternative projector")], ["mmproj-F16.gguf", pixels], ["mmproj-F32.gguf", Buffer.from("GGUF larger projector")],
  ]);
  for (const path of drafters) assert.equal(isModelWeightFile(path), false, path);
  const fit = await checkModelDownload("owner/model", revision, "gguf", selected);
  assert.deepEqual(fit.imageComponent, { file: "mmproj-F16.gguf", bytes: pixels.length });
  assert.equal(fit.imageWithheld, undefined); assert.equal(fit.downloadBytes, weight.length + pixels.length);
  assert.ok(fit.alternatives.every(item => !item.file.includes("dspark")), "a drafter is not offered as a smaller variant");
});

// File layout read from unsloth/Qwen4-35B-A3B-GGUF at 3260a77d6f04ad2a5b227b1915b6a1d148140fad (owner's report of
// 2026-12-13: Prepare image support on the installed model said "different model families"). Bytes here are mock payloads.
test("a DFlash drafter in the MTP folder is no second model: the Qwen4 repository pairs its projector with a split quant", async () => {
  setup(); const h = await hub();
  const family = "Qwen4-35B-A3B", selected = `UD-Q4_K_XL/${family}-UD-Q4_K_XL-00001-of-00002.gguf`, drafter = Buffer.from("drafter");
  const drafters = [`MTP/dflash-${family}-Q4_K_M.gguf`, `MTP/dflash-${family}-Q8_0.gguf`, `MTP/mtp-${family}-BF16.gguf`, `MTP/mtp-${family}-Q4_K.gguf`];
  const split = (quant, parts = 2) => Array.from({ length: parts }, (_, index) => `${quant}/${family}-${quant}-0000${index + 1}-of-0000${parts}.gguf`);
  h.state.files = new Map([
    ...[...split("BF16", 3), ...split("Q8_0"), ...split("UD-IQ1_M"), ...split("UD-IQ4_NL"), ...split("UD-Q4_K_M"), ...split("UD-Q4_K_XL"), ...split("UD-Q8_K_XL")]
      .map(path => [path, weight]),
    ...drafters.map(path => [path, drafter]), [`engram/${family}-engram-Q8_0.gguf_file`, weight], ["imatrix_unsloth.gguf_file", Buffer.from("imatrix")],
    ["mmproj-BF16.gguf", Buffer.from("GGUF alternative projector")], ["mmproj-F16.gguf", pixels], ["mmproj-F32.gguf", Buffer.from("GGUF larger projector")],
  ]);
  for (const path of drafters) assert.equal(isModelWeightFile(path), false, path);
  const files = [...h.state.files.keys()].map(path => descriptor(path, h.state.files.get(path)));
  assert.equal(selectImageProjector(files, selected).path, "mmproj-F16.gguf");
  const fit = await checkModelDownload("owner/model", revision, "gguf", selected);
  assert.deepEqual(fit.imageComponent, { file: "mmproj-F16.gguf", bytes: pixels.length });
  assert.equal(fit.imageWithheld, undefined); assert.equal(fit.downloadBytes, 2 * weight.length + pixels.length);
  assert.ok(fit.alternatives.every(item => !/dflash|mtp-/.test(item.file)), "a drafter is not offered as a smaller variant");
  // A companion of a kind not listed is still a second family: the pairing stays refused, as before.
  assert.throws(() => selectImageProjector([...files, descriptor(`MTP/helper-${family}-Q8_0.gguf`)], selected), /different model families/);
});

test("a projector that cannot be paired does not stop the download: the weights come without it and the review says why", async () => {
  setup(); const h = await hub(), selected = "Model-Q4_K_M.gguf";
  h.state.files = new Map([[selected, weight], ["helper-Model-Q8_0.gguf", Buffer.from("a companion of a kind not known here")], ["mmproj-F16.gguf", pixels]]);
  const fit = await checkModelDownload("owner/model", revision, "gguf", selected);
  assert.equal(fit.imageComponent, undefined); assert.match(fit.imageWithheld, /different model families/);
  assert.equal(fit.downloadBytes, weight.length);
  const job = await startModelDownload("owner/model", revision, "gguf", selected, { autoSetup: false });
  const done = await settled(job.id); assert.equal(done.status, "completed", done.error);
  const metadata = JSON.parse(readFileSync(join(done.destination, "spark-model.json"), "utf8"));
  assert.deepEqual(metadata.files, [selected]); assert.equal(metadata.imageProjector, undefined);
  assert.ok(h.requests.every(url => !url.includes("mmproj")), "the projector was not fetched");
  // Asked for image support later, the installed model gives the same reason and stays a text model.
  await assert.rejects(checkModelImageSupport(join(done.destination, selected)), /different model families/);
  assert.equal(modelImageSupport(join(done.destination, selected), modelHome()).status, "unprepared");
});

test("existing snapshot adds only the missing component, reuses verified files, and repairs a missing component", async () => {
  setup(); const h = await hub(), s = snapshot(), before = readFileSync(s.file);
  assert.equal(modelImageSupport(s.file, modelHome()).status, "unprepared");
  const fit = await checkModelImageSupport(s.file); assert.equal(fit.downloadBytes, pixels.length); assert.equal(fit.weightBytes, weight.length + pixels.length);
  const response = await POST(request({ action: "prepare-image-support", file: s.file })); assert.equal(response.status, 200);
  const job = (await response.json()).job, done = await settled(job.id); assert.equal(done.kind, "image-support"); assert.equal(done.modelFile, s.file); assert.equal(done.status, "completed", done.error);
  assert.deepEqual(readFileSync(s.file), before); assert.equal(h.requests.filter(url => url.includes("/resolve/")).length, 1); assert.ok(h.requests.every(url => !url.includes("/resolve/") || url.endsWith("mmproj-F16.gguf")));
  const again = await prepareModelImageSupport(s.file); assert.equal((await settled(again.id)).status, "completed"); assert.equal(again.total, 0);
  assert.equal(h.requests.filter(url => url.includes("/resolve/")).length, 1);
  unlinkSync(join(s.directory, "mmproj-F16.gguf")); assert.equal(modelImageSupport(s.file, modelHome()).canPrepare, true);
  const repair = await prepareModelImageSupport(s.file); assert.equal((await settled(repair.id)).status, "completed"); assert.equal(h.requests.filter(url => url.includes("/resolve/")).length, 2);
});

test("a transient Windows journal lock retains the previous record and still records the completed transfer", async () => {
  setup(); await hub(); const s = snapshot(), rename = fs.renameSync;
  let contention = 0, previous;
  mock.method(fs, "renameSync", (source, target) => {
    if (!contention && dirname(String(target)) === join(modelHome(), ".downloads") && String(target).endsWith(".json") && existsSync(target)) {
      contention++;
      previous = JSON.parse(readFileSync(target, "utf8"));
      assert.equal(previous.status, "downloading");
      assert.equal(JSON.parse(readFileSync(source, "utf8")).kind, "image-support");
      throw Object.assign(new Error("Fixture: journal target is temporarily open"), { code: "EPERM" });
    }
    return rename(source, target);
  }); syncBuiltinESMExports();
  const job = await prepareModelImageSupport(s.file), done = await settled(job.id);
  assert.equal(contention, 1, "The existing journal replacement hit the injected Windows lock.");
  assert.equal(previous.id, job.id);
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(JSON.parse(readFileSync(join(modelHome(), ".downloads", `${job.id}.json`), "utf8")), done);
  assert.deepEqual(readFileSync(s.file), weight);
});

test("failed and cancelled image transfers preserve text weights and original metadata", async () => {
  setup(); const h = await hub(), s = snapshot(), metadata = readFileSync(s.metadataPath);
  h.state.mode = "corrupt"; const bad = await prepareModelImageSupport(s.file); const failed = await settled(bad.id);
  assert.equal(failed.status, "failed"); assert.match(failed.error, /Integrity/); assert.equal(existsSync(join(s.directory, "mmproj-F16.gguf")), false);
  h.state.mode = "slow"; const slow = await prepareModelImageSupport(s.file); cancelDownload(slow.id); assert.equal((await settled(slow.id)).status, "cancelled");
  assert.deepEqual(readFileSync(s.metadataPath), metadata); assert.deepEqual(readFileSync(s.file), weight); assert.equal(listLocalModels().length, 1);
});

test("existing wrong projector and concurrent destination publication are never overwritten", async () => {
  setup(); const h = await hub(), s = snapshot(), destination = join(s.directory, "mmproj-F16.gguf"), metadata = readFileSync(s.metadataPath);
  writeFileSync(destination, Buffer.alloc(pixels.length, 0)); await assert.rejects(prepareModelImageSupport(s.file), /integrity/); assert.deepEqual(readFileSync(destination), Buffer.alloc(pixels.length, 0));
  unlinkSync(destination); h.state.changed = () => writeFileSync(destination, "another actor's file");
  const job = await prepareModelImageSupport(s.file); assert.equal((await settled(job.id)).status, "failed"); assert.equal(readFileSync(destination, "utf8"), "another actor's file"); assert.deepEqual(readFileSync(s.metadataPath), metadata);
});

test("metadata changes during a transfer prevent activation without touching model weights", async () => {
  setup(); const h = await hub(), s = snapshot(); let edited;
  h.state.changed = () => { edited = JSON.stringify({ repo: "owner/model", revision, format: "gguf", files: ["model.gguf"], marker: "concurrent edit" }); writeFileSync(s.metadataPath, edited); };
  const job = await prepareModelImageSupport(s.file), done = await settled(job.id); assert.equal(done.status, "failed"); assert.match(done.error, /snapshot changed/);
  assert.equal(readFileSync(s.metadataPath, "utf8"), edited); assert.deepEqual(readFileSync(s.file), weight); assert.equal(existsSync(join(s.directory, "mmproj-F16.gguf")), false);
});

test("forged paths, symlinked snapshots and a symlinked transfer journal cannot write outside the library", async () => {
  const root = setup(); const h = await hub(), s = snapshot({ imageProjector: descriptor("../mmproj.gguf"), files: ["model.gguf", "../mmproj.gguf"] });
  await assert.rejects(prepareModelImageSupport(s.file), /snapshot path/);
  snapshot(); const outside = join(root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "model.gguf"), weight);
  symlinkSync(outside, join(modelHome(), "linked"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(prepareModelImageSupport(join(modelHome(), "linked", "model.gguf")), /symbolic links/);
  symlinkSync(outside, join(modelHome(), ".downloads"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(prepareModelImageSupport(s.file), /symbolic links/); assert.deepEqual(readdirSync(outside), ["model.gguf"]);
  assert.equal(h.requests.filter(url => url.includes("/resolve/")).length, 0);
});

test("imports and external models do not trigger downloads, text-only repositories stay usable, revisions cannot drift", async () => {
  const root = setup(), h = await hub(), external = join(root, "external.gguf"); writeFileSync(external, weight);
  await assert.rejects(prepareModelImageSupport(external), /outside/); assert.equal(h.requests.length, 0);
  const s = snapshot({ importedFrom: [external], repo: undefined, revision: undefined }); await assert.rejects(prepareModelImageSupport(s.file), /pinned Hugging Face/); assert.equal(h.requests.length, 0);
  assert.equal(listLocalModels()[0].imageSupport.status, "unavailable");
  snapshot(); h.state.files = new Map([["model.gguf", weight]]); await assert.rejects(prepareModelImageSupport(s.file), /does not provide an image projector/);
  assert.equal(modelImageSupport(s.file, modelHome()).status, "unprepared");
  assert.equal((await checkModelDownload("owner/model", revision, "gguf", "model.gguf")).downloadBytes, weight.length);
  h.state.revision = "b".repeat(40); await assert.rejects(hubManifest("owner/model", revision), /immutable revision/);
});

test("a transfer directory redirected during download cannot publish, erase or journal files outside the library", async () => {
  const root = setup(), h = await hub(), s = snapshot(), metadata = readFileSync(s.metadataPath), outside = join(root, "outside"); mkdirSync(outside);
  let job;
  const redirect = () => {
    assert.ok(job); const trap = join(outside, job.id); mkdirSync(trap); writeFileSync(join(trap, "mmproj-F16.gguf"), "untouched");
    renameSync(join(modelHome(), ".downloads"), join(modelHome(), ".old-downloads"));
    symlinkSync(outside, join(modelHome(), ".downloads"), process.platform === "win32" ? "junction" : "dir");
  };
  // Windows keeps the destination handle open during streaming; redirect just after
  // close and before integrity/publish rather than depending on POSIX rename behavior.
  const open = fsPromises.open;
  mock.method(fsPromises, "open", async (...args) => { const handle = await open(...args); return { writeFile: handle.writeFile.bind(handle), close: async () => { await handle.close(); redirect(); } }; }); syncBuiltinESMExports();
  job = await prepareModelImageSupport(s.file); const done = await settled(job.id); assert.equal(done.status, "failed"); assert.match(done.error, /symbolic links/);
  assert.equal(readFileSync(join(outside, job.id, "mmproj-F16.gguf"), "utf8"), "untouched"); assert.deepEqual(readdirSync(outside), [job.id]); assert.deepEqual(readFileSync(s.metadataPath), metadata);
});

test("redirecting the transfer directory before HTTP headers cannot create an outside file and cancels the response body", async () => {
  const root = setup(), h = await hub(), s = snapshot(), metadata = readFileSync(s.metadataPath), outside = join(root, "outside"); mkdirSync(outside);
  let job, cancelled = 0;
  h.state.beforeHeaders = () => {
    assert.ok(job); mkdirSync(join(outside, job.id));
    renameSync(join(modelHome(), ".downloads"), join(modelHome(), ".old-downloads"));
    symlinkSync(outside, join(modelHome(), ".downloads"), process.platform === "win32" ? "junction" : "dir");
  };
  const fetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (...args) => {
    const response = await fetch(...args);
    if (String(args[0]).includes("/resolve/")) {
      const cancel = response.body.cancel.bind(response.body);
      mock.method(response.body, "cancel", async (...values) => { cancelled++; return cancel(...values); });
    }
    return response;
  });
  job = await prepareModelImageSupport(s.file); const done = await settled(job.id);
  assert.equal(done.status, "failed"); assert.match(done.error, /symbolic links/); assert.equal(cancelled, 1);
  assert.deepEqual(readdirSync(join(outside, job.id)), [], "No file may be opened through the redirected ancestor");
  assert.deepEqual(readdirSync(outside), [job.id]); assert.deepEqual(readFileSync(s.metadataPath), metadata); assert.deepEqual(readFileSync(s.file), weight);
});

test("active runs block the preparation endpoint before any remote request", async () => {
  const root = setup(), h = await hub(), s = snapshot(), conversation = createConversation("fixture"), entry = beginRun(conversation.id, root, "test", "fixture");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); closeDb(); });
  const response = await POST(request({ action: "prepare-image-support", file: s.file })); assert.equal(response.status, 400); assert.match((await response.json()).error, /background agents/); assert.equal(h.requests.length, 0);
});

// llamaOnly: --mmproj and /props vision are the llama.cpp launch; on Linux the server state is vLLM's.
test("launch passes the verified projector as one absolute argument and reports only live vision capability", llamaOnly, async () => {
  setup(); const s = snapshot({ imageProjector: descriptor("mmproj-F16.gguf"), files: ["model.gguf", "mmproj-F16.gguf"] }); writeFileSync(join(s.directory, "mmproj-F16.gguf"), pixels);
  const children = [], kills = []; let vision = false;
  mock.method(process, "kill", (pid, signal) => { const child = children.find(item => item.pid === pid); assert.ok(child, "Only mock processes may be addressed"); if (!child.alive) throw new Error("offline"); if (signal !== 0) { child.alive = false; kills.push(pid); } return true; });
  mock.method(childProcess, "spawn", (command, args) => { assert.equal(command, process.execPath); const child = new EventEmitter(); Object.assign(child, { pid: 900001 + children.length, alive: true, stderr: new EventEmitter(), args }); children.push(child); return child; }); syncBuiltinESMExports();
  mock.method(globalThis, "fetch", async url => {
    assert.ok(["http://127.0.0.1:18080/v1/models", "http://127.0.0.1:18080/props"].includes(String(url)), "No live services");
    if (String(url).endsWith("/props")) return Response.json({ modalities: { vision } });
    if (!children.some(child => child.alive)) throw new Error("offline");
    return Response.json({ data: [{ id: "model" }] });
  });
  const running = await loadLocalModel(s.file); assert.equal(running.supportsImages, false); assert.equal(children.length, 1);
  const args = children[0].args; assert.equal(args[args.indexOf("--mmproj") + 1], join(s.directory, "mmproj-F16.gguf")); assert.ok(args[args.indexOf("--mmproj") + 1].includes("agent with spaces"));
  vision = true; assert.equal((await localServerState()).supportsImages, true);
  writeFileSync(join(s.directory, "mmproj-F16.gguf"), Buffer.alloc(pixels.length, 0));
  await assert.rejects(loadLocalModel(s.file), /integrity/); assert.equal(kills.length, 0, "A broken projector must not stop a working model"); assert.equal(children.length, 1);
});

// llamaOnly: on Linux Stop reaches vLLM and never aborts the llama.cpp preflight this test waits for.
test("Stop aborts projector verification before any process launch or endpoint request", llamaOnly, async () => {
  setup(); const s = snapshot({ imageProjector: descriptor("mmproj-F16.gguf"), files: ["model.gguf", "mmproj-F16.gguf"] }); writeFileSync(join(s.directory, "mmproj-F16.gguf"), pixels);
  let started; const hashing = new Promise(resolve => { started = resolve; });
  mock.method(fs, "createReadStream", (_path, options) => (async function* () {
    started(); await new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })); yield pixels;
  })());
  mock.method(childProcess, "spawn", () => assert.fail("No process launch during cancelled verification")); syncBuiltinESMExports();
  mock.method(globalThis, "fetch", () => assert.fail("No endpoint request during cancelled verification"));
  const loading = loadLocalModel(s.file), rejected = assert.rejects(loading, /abort/i); await hashing; await stopLocalServer(); await rejected;
  assert.equal(globalThis.sparkChatLlama.controller, undefined);
});

// The owner's Qwen4 of 2026-12-13: a split model whose two files are in a subfolder of their repository's snapshot, so
// its spark-model.json is one folder above the model. 2.9.0 and 3.0.0 failed on Load there with "dirname is not defined":
// the source was right, the production build left the step to the parent folder unbound (scripts/check-built-references.mjs).
test("a model in a subfolder of its snapshot is found from the metadata above it, up to eight folders, never the root's", () => {
  setup();
  const snapshot = join(modelHome(), "unsloth--Qwen4-35B-A3B-GGUF"), shard = "UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf";
  const deep = "a/b/c/d/e/f/g/deep.gguf", tooDeep = "a/b/c/d/e/f/g/h/too-deep.gguf";
  for (const path of [shard, deep, tooDeep, "beside.gguf"]) { mkdirSync(dirname(join(snapshot, path)), { recursive: true }); writeFileSync(join(snapshot, path), weight); }
  const metadata = { format: "gguf", repo: "unsloth/Qwen4-35B-A3B-GGUF", revision, files: [shard, deep, tooDeep, "beside.gguf"] };
  writeFileSync(join(snapshot, "spark-model.json"), JSON.stringify(metadata));
  const found = managedModelSnapshot(join(snapshot, shard), modelHome());
  assert.equal(found.directory, snapshot); assert.equal(found.modelPath, shard); assert.equal(found.metadata.repo, "unsloth/Qwen4-35B-A3B-GGUF");
  assert.equal(managedModelSnapshot(join(snapshot, "beside.gguf"), modelHome()).modelPath, "beside.gguf", "a model beside its metadata, as before");
  assert.equal(managedModelSnapshot(join(snapshot, deep), modelHome()).modelPath, deep, "the eighth folder up is still read");
  assert.equal(managedModelSnapshot(join(snapshot, tooDeep), modelHome()), undefined, "the ninth is not");
  // Metadata in the library's root belongs to no model: the walk stops below it.
  const loose = join(modelHome(), "loose"); mkdirSync(loose); writeFileSync(join(loose, "model.gguf"), weight);
  writeFileSync(join(modelHome(), "spark-model.json"), JSON.stringify({ ...metadata, files: ["loose/model.gguf"] }));
  assert.equal(managedModelSnapshot(join(loose, "model.gguf"), modelHome()), undefined);
});
