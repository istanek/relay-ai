// The decision model is started by the GPU's memory (the owner's word of 2026-12-20): beside a chat model whenever
// both have room, and not at all where the GPU is known to be short. On 2026-12-20 a start beside a 95B chat model
// failed after 144 s, with the app unresponsive for 37 s of them. Nothing real runs here: the engine is an empty
// file with the record of an engine the app installed, and spawn, nvidia-smi, kill and fetch are simulated.
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { decisionServerState, startDecisionServer, stopDecisionServer } from "../lib/review/jevLocalServer.ts";
import { managedJevAddress } from "../lib/review/jevManaged.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { ggufModel } from "./ggufFixture.mjs";
import { llamaOnly } from "./llamaRuntime.mjs";

const DECISION = [["general.architecture", "mistral3"], ["mistral3.context_length", 131072], ["mistral3.decision.type", "nvidia-nemotron-decision"],
  ["tokenizer.chat_template", "{{ messages }}"]];
const initial = { ...process.env };
let temp;
afterEach(async () => {
  await stopDecisionServer().catch(() => {});
  mock.restoreAll();
  syncBuiltinESMExports();
  closeDb();
  for (const name of ["sparkDecisionServer", "sparkChatLlama", "sparkLocalModelChanging", "sparkNativeRuntime", "sparkLlamaHelp"]) delete globalThis[name];
  temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/**
 * One decision model of a few hundred bytes, which with the runtime's allowance needs 1.0 GiB, and an engine with the
 * record `backend` (none: an engine the user placed). `h.gpu` is what nvidia-smi answers, one line for each GPU as
 * "name, total MiB, free MiB", or null when it cannot be run; `h.smi` counts how often it was asked.
 */
function setup({ backend = "cuda-13.5", gpu = "Fixture RTX, 73728, 60000" } = {}) {
  temp = tempWorkspace();
  for (const key of Object.keys(process.env)) if (/^(LLM_|LLAMA_|SPARK_|JEV_)/.test(key)) delete process.env[key];
  useProvider("https://cloud.example/v1");
  const engine = join(temp.path, "engine", "llama-server.exe");
  mkdirSync(join(temp.path, "engine")); writeFileSync(engine, "");
  if (backend) writeFileSync(join(temp.path, "engine", "spark-runtime.json"), JSON.stringify({ release: "b13465", backend, arch: "arm64", installed: 1 }));
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18080", LLAMA_SERVER_EXE: engine, LLAMA_STOP_TIMEOUT_MS: "30", JEV_LOCAL_LOAD_TIMEOUT_MS: "400" });
  delete process.env.TYPESAFE_API_KEY;
  setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, jevService: "local", jevLocalUrl: "" }));
  const folder = join(process.env.SPARK_AGENT_HOME, "models"); mkdirSync(folder, { recursive: true });
  const file = join(folder, "decision-1.gguf"); writeFileSync(file, ggufModel(DECISION));
  const h = { file, gpu, smi: 0, children: [] };
  mock.method(process, "kill", (pid, signal) => {
    const child = h.children.find(item => item.pid === pid);
    assert.ok(child, `Refusing to address a real process (${pid}).`);
    if (!child.alive) throw Object.assign(new Error("No such mocked process"), { code: "ESRCH" });
    if (signal !== 0) { child.alive = false; child.emit("exit", null, null); }
    return true;
  });
  mock.method(childProcess, "spawn", (exe, args) => {
    assert.equal(exe, engine, "Only the fixture's engine may be launched.");
    const child = new EventEmitter(); child.stderr = new EventEmitter();
    Object.assign(child, { pid: 920000 + h.children.length, alive: true, model: args[args.indexOf("--alias") + 1], port: Number(args[args.indexOf("--port") + 1]) });
    h.children.push(child);
    return child;
  });
  mock.method(childProcess, "execFile", (program, args, _options, done) => {
    assert.equal(program, "nvidia-smi", "Nothing but nvidia-smi is run before a decision model is started.");
    assert.deepEqual(args, ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"]);
    h.smi++;
    setImmediate(() => h.gpu === null ? done(new Error("nvidia-smi could not be run")) : done(null, `${h.gpu}\n`, ""));
  });
  syncBuiltinESMExports();
  mock.method(globalThis, "fetch", async url => {
    const child = h.children.findLast(item => item.alive);
    if (child && String(url) === `http://127.0.0.1:${child.port}/health`) return Response.json({ status: "ok" });
    assert.ok(child && String(url) === `http://127.0.0.1:${child.port}/v1/models`, `Only the decision server may be asked (${url}).`);
    return Response.json({ data: [{ id: child.model, architecture: { output_modalities: ["decisions"] } }] });
  });
  return h;
}
const SERVES = /^http:\/\/127\.0\.0\.1:\d+\/v1$/;

test("the model is started by the GPU's memory: nothing is spawned where it is short, and with room it runs", llamaOnly, async () => {
  const h = setup({ gpu: "Fixture RTX, 73728, 512" });
  await assert.rejects(startDecisionServer(h.file), error => {
    assert.equal(error.message, "The decision model was not started: it needs at least 1.0 GiB of GPU memory and 0.5 GiB is free. "
      + "Unload the chat model or close another program that uses the GPU, then run the decision model again.");
    return true;
  });
  assert.equal(h.children.length, 0, "no process took what was left of the GPU's memory");
  const refused = decisionServerState();
  assert.deepEqual([refused.running, refused.starting, refused.errorFile], [false, false, h.file]);
  assert.match(refused.error, /needs at least 1\.0 GiB of GPU memory and 0\.5 GiB is free/, "the model's row says how much is missing");
  // A chat model that holds most of the memory and leaves room: the two run together.
  h.gpu = "Fixture RTX, 73728, 9000";
  assert.match(await startDecisionServer(h.file), SERVES);
  assert.equal(h.children.length, 1); assert.equal(decisionServerState().error, null);
  assert.equal(h.smi, 2, "asked anew for each start: the reading of a start before says nothing of this moment");
});

test("a question finds no room: it is given no address and nothing is spawned for it", llamaOnly, async () => {
  const h = setup({ gpu: "Fixture RTX, 73728, 300" });
  assert.equal(await managedJevAddress(1000), "");
  assert.equal(h.children.length, 0);
  assert.match(decisionServerState().error, /was not started: it needs at least 1\.0 GiB/);
});

test("memory that is not known decides nothing: the start goes on as it did", llamaOnly, async () => {
  for (const gpu of [null, "Fixture RTX, [N/A], [N/A]", ""]) {
    const h = setup({ gpu });
    assert.match(await startDecisionServer(h.file), SERVES, String(gpu));
    assert.equal(h.smi, 1);
    await stopDecisionServer(); mock.restoreAll(); syncBuiltinESMExports(); closeDb(); delete globalThis.sparkDecisionServer; temp.cleanup(); temp = undefined;
  }
});

test("several GPUs count together, and one of them without a reading leaves the question open", llamaOnly, async () => {
  const h = setup({ gpu: "Fixture RTX A, 24576, 600\nFixture RTX B, 24576, 600" });
  assert.match(await startDecisionServer(h.file), SERVES, "1.2 GiB over two GPUs is room for a model of 1.0 GiB: llama.cpp splits its layers");
  await stopDecisionServer();
  h.gpu = "Fixture RTX A, 24576, 300\nFixture RTX B, 24576, [N/A]";
  assert.match(await startDecisionServer(h.file), SERVES);
});

test("only the app's own engine for NVIDIA is asked about: another engine's memory is not known to be the GPU's", llamaOnly, async () => {
  for (const backend of ["", "vulkan", "cpu"]) {
    const h = setup({ backend, gpu: "Fixture RTX, 73728, 100" });
    assert.match(await startDecisionServer(h.file), SERVES, backend || "an engine the user placed");
    assert.equal(h.smi, 0);
    await stopDecisionServer(); mock.restoreAll(); syncBuiltinESMExports(); closeDb(); delete globalThis.sparkDecisionServer; temp.cleanup(); temp = undefined;
  }
});
