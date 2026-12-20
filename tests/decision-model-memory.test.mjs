// The decision model is started by the GPU's memory (the owner's words of 2026-12-20): beside a chat model whenever
// both have room, with the largest context that memory has room for, and not at all where the GPU is known to be
// short of the smallest. On 2026-12-20 a start beside a 95B chat model
// failed after 144 s, with the app unresponsive for 37 s of them. Nothing real runs here: the engine is an empty
// file with the record of an engine the app installed, and spawn, nvidia-smi, kill and fetch are simulated.
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as db from "../lib/storage/db.ts";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { decisionServerState, startDecisionServer, stopDecisionServer } from "../lib/review/jevLocalServer.ts";
import { managedJevAddress, managedJevContext } from "../lib/review/jevManaged.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";
import { buildReviewScenario, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { ggufModel } from "./ggufFixture.mjs";
import { llamaOnly } from "./llamaRuntime.mjs";

/** A decision model's header. NEMOTRON is the type whose memory was measured; the fixture's own type was not. */
const NEMOTRON = "nvidia-nemotron-decision";
const decision = type => [["general.architecture", "mistral3"], ["mistral3.context_length", 131072], ["mistral3.decision.type", type],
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
 * One decision model of a few hundred bytes and of the decision type `type`, and an engine with the record `backend`
 * (none: an engine the user placed). A type whose memory was not measured needs the file and the runtime's allowance,
 * 1.0 GiB here; Nemotron needs what it was measured to take beside its file with each context: 12.9, 5.8 and 2.7 GiB.
 * `h.gpu` is what nvidia-smi answers, one line for each GPU as "name, total MiB, free MiB", or null when it cannot
 * be run; `h.smi` counts how often it was asked. A child keeps the `context` it was spawned with. `h.asked` lists
 * the questions that reached the server or, when `h.typeSafe` answers, TypeSafe.
 */
function setup({ backend = "cuda-13.5", gpu = "Fixture RTX, 73728, 60000", type = "fixture-decision" } = {}) {
  temp = tempWorkspace();
  for (const key of Object.keys(process.env)) if (/^(LLM_|LLAMA_|SPARK_|JEV_)/.test(key)) delete process.env[key];
  useProvider("https://cloud.example/v1");
  const engine = join(temp.path, "engine", "llama-server.exe");
  mkdirSync(join(temp.path, "engine")); writeFileSync(engine, "");
  if (backend) writeFileSync(join(temp.path, "engine", "spark-runtime.json"), JSON.stringify({ release: "b13465", backend, arch: "arm64", installed: 1 }));
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18080", LLAMA_SERVER_EXE: engine, LLAMA_STOP_TIMEOUT_MS: "30", JEV_LOCAL_LOAD_TIMEOUT_MS: "400",
    AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: "" });
  delete process.env.TYPESAFE_API_KEY;
  setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, jevService: "local", jevLocalUrl: "" }));
  const folder = join(process.env.SPARK_AGENT_HOME, "models"); mkdirSync(folder, { recursive: true });
  const file = join(folder, "decision-1.gguf"); writeFileSync(file, ggufModel(decision(type)));
  const h = { file, gpu, smi: 0, children: [], asked: [] };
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
    const flag = name => args[args.indexOf(name) + 1];
    assert.deepEqual([flag("-b"), flag("-ub")], [flag("-c"), flag("-c")], "the batch is the context: the model reads a question in one batch");
    Object.assign(child, { pid: 920000 + h.children.length, alive: true, model: flag("--alias"), port: Number(flag("--port")), context: Number(flag("-c")) });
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
  mock.method(globalThis, "fetch", async (url, init) => {
    const child = h.children.findLast(item => item.alive);
    if (child && String(url) === `http://127.0.0.1:${child.port}/health`) return Response.json({ status: "ok" });
    if (child && String(url) === `http://127.0.0.1:${child.port}/v1/systemone`) {
      const body = JSON.parse(init.body); h.asked.push("decision model");
      return Response.json({ ...jevAnswers(body, {}, child.model), usage: { input_tokens: 400, output_tokens: 0 } });
    }
    if (h.typeSafe && String(url).startsWith("https://typesafe.example/")) { h.asked.push("TypeSafe"); return Response.json(jevAnswers(JSON.parse(init.body), {}, "jev-1.13.0")); }
    assert.ok(child && String(url) === `http://127.0.0.1:${child.port}/v1/models`, `Only the decision server may be asked (${url}).`);
    return Response.json({ data: [{ id: child.model, architecture: { output_modalities: ["decisions"] } }] });
  });
  return h;
}
const SERVES = /^http:\/\/127\.0\.0\.1:\d+\/v1$/;
/** What a start that found no room says after the two sizes. */
const OR_RUN = "Unload the chat model or close another program that uses the GPU. Run starts it all the same, with the smallest room for a question, "
  + "and it then takes the computer's memory where the GPU's is short.";

test("the model is started by the GPU's memory: a start nobody pressed Run for spawns nothing where it is short, and with room it runs", llamaOnly, async () => {
  const h = setup({ gpu: "Fixture RTX, 73728, 512" });
  // A start without a model's name is a question's, or the app's own after it starts.
  await assert.rejects(startDecisionServer(), error => {
    assert.equal(error.message, `The decision model was not started: it needs at least 1.0 GiB of GPU memory and 0.5 GiB is free. ${OR_RUN}`);
    return true;
  });
  assert.equal(h.children.length, 0, "no process took what was left of the GPU's memory");
  const refused = decisionServerState();
  assert.deepEqual([refused.running, refused.starting, refused.errorFile], [false, false, h.file]);
  assert.match(refused.error, /needs at least 1\.0 GiB of GPU memory and 0\.5 GiB is free/, "the model's row says how much is missing");
  // A chat model that holds most of the memory and leaves room: the two run together.
  h.gpu = "Fixture RTX, 73728, 9000";
  assert.match(await startDecisionServer(), SERVES);
  assert.equal(h.children.length, 1); assert.equal(decisionServerState().error, null);
  assert.equal(h.children[0].context, 32768, "a type that was not measured is started with the whole context or not at all");
  assert.equal(h.smi, 2, "asked anew for each start: the reading of a start before says nothing of this moment");
});

test("a question finds no room: it is given no address and nothing is spawned for it", llamaOnly, async () => {
  const h = setup({ gpu: "Fixture RTX, 73728, 300" });
  assert.equal(await managedJevAddress(1000), "");
  assert.equal(h.children.length, 0);
  assert.match(decisionServerState().error, /was not started: it needs at least 1\.0 GiB/);
  // A review that is asked then says that the model is not running and why. It said "Jev's local service is not set."
  const review = await answerToReview(h, "not-running", 2);
  assert.equal(review.status, "unavailable");
  assert.match(review.detail, /^Jev's service on this computer is not running\. The decision model was not started: it needs at least 1\.0 GiB of GPU memory and 0\.3 GiB is free\./);
  assert.equal(h.children.length, 0, "and the review began no second start inside the wait after the first");
});

test("Run is the user's own word: where there is no room it starts the model all the same, with the smallest context it is known to run with", llamaOnly, async () => {
  // A GPU that never has the room for the model: the desktop's share of its memory is enough to refuse every start.
  const h = setup({ type: NEMOTRON, gpu: "NVIDIA GeForce RTX 4060, 8188, 2048" });
  await assert.rejects(startDecisionServer(), /needs at least 2\.7 GiB of GPU memory and 2\.0 GiB is free\. Unload the chat model or close another program that uses the GPU\. Run starts it all the same/);
  assert.equal(h.children.length, 0);
  assert.match(await startDecisionServer(h.file), SERVES);
  assert.deepEqual([h.children.length, h.children[0].context, decisionServerState().context, decisionServerState().error], [1, 8192, 8192, null]);
  assert.equal(await managedJevAddress(1000), decisionServerState().url, "and the questions that follow are answered by it");
  await stopDecisionServer(); mock.restoreAll(); syncBuiltinESMExports(); closeDb(); delete globalThis.sparkDecisionServer; temp.cleanup(); temp = undefined;
  // A type that was not measured has one context, the whole one: Run starts it with that, as 3.3.0 did.
  const other = setup({ gpu: "NVIDIA GeForce RTX 4060, 8188, 512" });
  assert.match(await startDecisionServer(other.file), SERVES);
  assert.equal(other.children[0].context, 32768);
});

test("memory that is not known decides nothing: the start goes on as it did", llamaOnly, async () => {
  for (const gpu of [null, "Fixture RTX, [N/A], [N/A]", ""]) {
    const h = setup({ gpu, type: NEMOTRON });
    assert.match(await startDecisionServer(h.file), SERVES, String(gpu));
    assert.equal(h.smi, 1); assert.equal(h.children[0].context, 32768, "with the whole context");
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

test("Nemotron 3.5 Decision is started with the largest context the GPU's free memory has room for: 32,768, 16,384 or 8,192 tokens", llamaOnly, async () => {
  // The owner's GPU on 2026-12-20: 72 GiB, of which the desktop took 3.7 and a 95B chat model's files 53.8.
  const h = setup({ type: NEMOTRON, gpu: "NVIDIA RTX Spark N1X, 73728, 14848" });
  const startedWith = async (gpu, context) => {
    h.gpu = gpu;
    assert.match(await startDecisionServer(h.file), SERVES);
    assert.deepEqual([h.children.at(-1).context, decisionServerState().context, managedJevContext()], [context, context, context], gpu);
    await stopDecisionServer();
    assert.deepEqual([decisionServerState().context, managedJevContext()], [null, null], "no server, no context");
  };
  await startedWith("NVIDIA RTX Spark N1X, 73728, 14848", 32768);
  // Until this commit the model was refused here: the whole context takes 12.9 GiB beside the file, and 11 are free.
  await startedWith("NVIDIA RTX Spark N1X, 73728, 11264", 16384);
  await startedWith("NVIDIA RTX Spark N1X, 73728, 4096", 8192);
  h.gpu = "NVIDIA RTX Spark N1X, 73728, 2048";
  await assert.rejects(startDecisionServer(), /was not started: it needs at least 2\.7 GiB of GPU memory and 2\.0 GiB is free\. Unload the chat model/);
  assert.equal(h.children.length, 3, "nothing was spawned for a start nobody pressed Run for, with no room for the smallest context");
});

/** A finished answer whose run has `results` command results of 1 kB each, ready for its review. */
function answerToReview(h, id, results) {
  const tools = Array.from({ length: results }, (_item, index) => ({ name: "run_command", args: { command: `node step-${index}.mjs` },
    result: { exitCode: 0, stdout: `step ${index}: ${"measured value ".repeat(64)}` } }));
  const { conv, entry } = buildReviewScenario({ db, beginRun }, { id, request: "Run every step and report.", tools, answer: "Every step ran." }, temp.path);
  const review = reviewAnswer(conv.id, entry.run.id, "Every step ran.");
  return review.finally(() => { db.finishRun(entry.run.id, "completed"); entry.dispose(); });
}

test("a request with a question larger than the context the server runs with is not sent to it: TypeSafe answers, or nobody", llamaOnly, async () => {
  const h = setup({ type: NEMOTRON, gpu: "NVIDIA RTX Spark N1X, 73728, 4096" });
  Object.assign(process.env, { TYPESAFE_API_KEY: "typesafe-key-of-the-fixture", TYPESAFE_BASE_URL: "https://typesafe.example/v1" });
  h.typeSafe = true;
  // A review of a short run fits a server that was started with 8,192 tokens, and that server answers it.
  const small = await answerToReview(h, "fits", 2);
  assert.equal(small.model, "decision-1", small.detail);
  assert.equal(h.children[0].context, 8192); assert.deepEqual(h.asked, ["decision model"]);
  // Forty results make a state of some 45 kB, about 15,000 tokens with one question: more than the server takes.
  h.asked.length = 0;
  const large = await answerToReview(h, "does-not-fit", 40);
  assert.deepEqual(h.asked, ["TypeSafe"], "the question was not sent to a server that would have refused it");
  assert.equal(large.model, "jev-1.13.0", large.detail);
  assert.match(large.advisory, /service on this computer did not answer, so TypeSafe reviewed this answer/);
  // Without a TypeSafe key nobody is asked, and the review says why.
  delete process.env.TYPESAFE_API_KEY; h.asked.length = 0;
  const unanswered = await answerToReview(h, "does-not-fit-and-no-key", 40);
  assert.deepEqual(h.asked, []);
  assert.equal(unanswered.status, "unavailable");
  assert.match(unanswered.detail, /^Jev's service on this computer runs with room for 8,192 tokens in one question, and this request has one of about 1\d,\d{3}\. It was not sent\.$/);
  assert.equal(h.children.length, 1, "the server went on serving: it was neither restarted nor asked");
});
