import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { complaint, engineKnowsArchitecture, refusalReason, refusedArchitecture, unknownArchitectureFailure, unknownArchitectureReason } from "../lib/models/llamaRefusal.ts";
import { engineLibrary, REFUSED_MISTRAL5 } from "./llamaEngineFixture.mjs";
import { tempWorkspace } from "./helpers.mjs";

let temp;
afterEach(() => { temp?.cleanup(); temp = undefined; });
const kept = text => text.split("\n").map(complaint).filter(Boolean);

test("the cause of a refused load is found above the lines that only repeat that it failed", () => {
  const lines = kept(REFUSED_MISTRAL5);
  assert.ok(lines.every(line => !line.includes("\u001b")), "colours are not part of the reason");
  assert.equal(refusedArchitecture(lines), "mistral5");
  assert.equal(refusalReason(lines), "error loading model: unknown model architecture: 'mistral5'", "said once, without the paths and the repeats");
});

test("other refusals keep their own words", () => {
  const ternary = kept(["0.00.1 E gguf_init_from_file_impl: tensor 'blk.0.attn_q.weight' has invalid ggml type 142", "0.00.2 E llama_model_load: error loading model: llama_model_loader: failed to load model from C:\\m\\t.gguf",
    "0.00.3 E srv    load_model: failed to load model, 'C:\\m\\t.gguf'", "0.00.4 E srv  server_run_i: exiting due to model loading error"].join("\n"));
  assert.equal(refusedArchitecture(ternary), undefined);
  assert.equal(refusalReason(ternary), "tensor 'blk.0.attn_q.weight' has invalid ggml type 142");
  assert.equal(refusalReason(kept("CUDA error: out of memory\n")), "CUDA error: out of memory");
  assert.equal(refusalReason(kept("0.1 E srv load_model: failed to load model, 'x.gguf'")), "failed to load model, 'x.gguf'", "a consequence is better than nothing");
  assert.equal(refusalReason([]), "");
  assert.equal(complaint("0.1 I srv  init: slots = 4"), "");
});

test("an engine says which model types it knows, from its library or from a program built as one file", async () => {
  temp = tempWorkspace();
  const folder = name => { const path = join(temp.path, name); mkdirSync(path); return path; };
  for (const library of ["llama.dll", "libllama.so", "libllama.so.0", "libllama.dylib"]) {
    const engine = folder(library.replaceAll(".", "-")), server = join(engine, "llama-server.exe");
    writeFileSync(server, "a small starter"); writeFileSync(join(engine, library), engineLibrary(["nemochonk"]));
    assert.equal(await engineKnowsArchitecture(server, "nemochonk"), true, library);
    assert.equal(await engineKnowsArchitecture(server, "mistral5"), false, library);
    assert.equal(await engineKnowsArchitecture(server, "nemo"), false, "the start of a known name is not that name");
  }
  const single = join(folder("single"), "llama-server.exe"); writeFileSync(single, engineLibrary(["mistral5"]));
  assert.equal(await engineKnowsArchitecture(single, "mistral5"), true);
});

test("nothing is claimed about an engine that is missing, unreadable or built another way", async () => {
  temp = tempWorkspace();
  const server = join(temp.path, "llama-server.exe"), library = join(temp.path, "llama.dll");
  assert.equal(await engineKnowsArchitecture(join(temp.path, "absent", "llama-server.exe"), "mistral5"), null);
  assert.equal(await engineKnowsArchitecture(server, "mistral5"), null, "not installed yet");
  writeFileSync(server, "a small starter"); assert.equal(await engineKnowsArchitecture(server, "mistral5"), null);
  writeFileSync(library, "unknown model architecture"); assert.equal(await engineKnowsArchitecture(server, "mistral5"), null, "without the common types the names are not where they are looked for");
  writeFileSync(library, engineLibrary([])); assert.equal(await engineKnowsArchitecture(server, "mistral5"), false);
  for (const odd of ["", "a b", "x".repeat(101), "a\0b"]) assert.equal(await engineKnowsArchitecture(server, odd), null);
  rmSync(library); writeFileSync(library, engineLibrary(["mistral5", "another"]));
  assert.equal(await engineKnowsArchitecture(server, "mistral5"), true, "an updated engine is read again");
});

test("the messages name the engine's build only when it is known", () => {
  assert.match(unknownArchitectureFailure("Nemo", "mistral5", "b13685"), /^Nemo would not load\. The installed llama\.cpp \(b13685\) does not know its model type, "mistral5"\. .*another publisher/);
  assert.match(unknownArchitectureReason("mistral5", ""), /^The installed llama\.cpp does not know this file's model type, "mistral5"/);
});
