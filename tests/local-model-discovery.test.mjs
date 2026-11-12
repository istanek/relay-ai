import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { closeDb } from "../lib/storage/db.ts";
import { listLocalModels, loadLocalModel } from "../lib/models/localModels.ts";
import { listOfflineModels } from "../lib/models/offlineModels.ts";
import { modelHome } from "../lib/models/modelLibrary.ts";
import { ggufHeader, ggufModel, llama } from "./ggufFixture.mjs";
import { tempWorkspace } from "./helpers.mjs";

const initial = { ...process.env };
let temp;
afterEach(() => {
  closeDb(); delete globalThis.sparkChatLlama;
  temp?.cleanup(); temp = undefined;
  for (const name of Object.keys(process.env)) if (!(name in initial)) delete process.env[name];
  Object.assign(process.env, initial);
});
function setup() {
  temp = tempWorkspace();
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), LLAMA_MODEL_DIRS: join(temp.path, "external"), NODE_ENV: "test" });
  return process.env.LLAMA_MODEL_DIRS;
}
function write(path, bytes) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); return path; }

test("model discovery excludes tiny test files and invalid GGUF headers without changing files", async () => {
  const external = setup(), nested = join(external, "test-results", "fixture with spaces", "models");
  const model = ggufModel(llama());
  const badMagic = Buffer.from(model); badMagic.write("fake", 0, "ascii");
  const badVersion = Buffer.from(model); badVersion.writeUInt32LE(0, 4);
  const impossibleTensors = Buffer.from(model); impossibleTensors.writeBigUInt64LE(0xffffffffffffffffn, 8);
  const impossibleMetadata = Buffer.from(model); impossibleMetadata.writeBigUInt64LE(0xffffffffffffffffn, 16);
  const invalid = new Map([
    [join(nested, "weights.gguf"), Buffer.alloc(21, "x")],
    [join(external, "delete-test", "shared.gguf"), Buffer.alloc(14, "x")],
    [join(nested, "empty.gguf"), Buffer.alloc(0)],
    [join(nested, "bad-magic.gguf"), badMagic],
    [join(nested, "bad-version.gguf"), badVersion],
    [join(nested, "truncated.gguf"), model.subarray(0, 23)],
    [join(nested, "header-only.gguf"), model.subarray(0, 24)],
    [join(nested, "no-tensors.gguf"), ggufHeader(llama())],
    [join(nested, "impossible-tensors.gguf"), impossibleTensors],
    [join(nested, "impossible-metadata.gguf"), impossibleMetadata],
    [join(modelHome(), "invalid-managed.gguf"), Buffer.from("GGUF mock weights")],
  ]);
  for (const [file, bytes] of invalid) write(file, bytes);
  assert.deepEqual(listLocalModels(), []);
  assert.deepEqual(listOfflineModels(), []);
  for (const [file, bytes] of invalid) {
    assert.deepEqual(readFileSync(file), bytes, "discovery must never remove or rewrite source files");
    await assert.rejects(loadLocalModel(file), /not in any configured model directory/);
  }
});

test("small valid GGUF v2/v3 models remain visible with known, unknown or bounded metadata", () => {
  const external = setup();
  const known = write(join(modelHome(), "small-v2.gguf"), ggufModel(llama(32768), { version: 2 }));
  const unknown = write(join(external, "unknown-architecture.gguf"), ggufModel([["general.architecture", "future-architecture"]]));
  const absent = write(join(external, "no-metadata.gguf"), ggufModel());
  // A valid large metadata field can push architecture beyond the prefix read budget.
  const bounded = write(join(external, "bounded.gguf"), ggufModel([["general.description", "x".repeat(512 * 1024)], ...llama()]));
  const models = listLocalModels();
  assert.deepEqual(new Set(models.map(model => model.file)), new Set([known, unknown, absent, bounded]));
  assert.equal(models.find(model => model.file === known).architecture, "llama");
  assert.equal(models.find(model => model.file === known).trainedContext, 32768);
  assert.equal(models.find(model => model.file === unknown).architecture, "future-architecture");
  for (const file of [absent, bounded]) {
    assert.equal(models.find(model => model.file === file).architecture, "");
    assert.equal(models.find(model => model.file === file).trainedContext, 0);
  }
  assert.ok(models.find(model => model.file === known).bytes < 1024, "do not guess validity from an arbitrary minimum model size");
});

test("discovery still excludes support files and shard tails and does not let invalid copies hide valid originals", () => {
  const external = setup(), bytes = ggufModel();
  const first = write(join(external, "split-00001-of-00002.gguf"), bytes);
  for (const name of ["split-00002-of-00002.gguf", "mmproj-F16.gguf", "imatrix.gguf", "mtp-model.gguf"]) write(join(external, name), bytes);
  const original = write(join(external, "original.gguf"), bytes);
  const copy = write(join(modelHome(), "copy", "model.gguf"), Buffer.from("invalid copy"));
  write(join(dirname(copy), "spark-model.json"), JSON.stringify({ importedFrom: [original] }));
  assert.deepEqual(new Set(listLocalModels().map(model => model.file)), new Set([first, original]));
  assert.deepEqual(readFileSync(original), bytes);
});
