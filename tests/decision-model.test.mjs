// The decision model the app runs itself for Jev (lib/review/jevLocalServer.ts; the owner's word of 2026-12-18): a
// GGUF that names a decision type is listed apart from chat models, runs in a llama-server of its own beside the chat
// model's, and is what "This computer" means when no address is given. Every process and request here is simulated.
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import * as local from "../lib/models/localModels.ts";
import { ensureLlamaRuntime, nativeRuntimeStatus } from "../lib/models/nativeRuntime.ts";
import { ggufMemoryMetadata } from "../lib/models/modelMemoryMetadata.ts";
import { decisionModels, decisionServerState, keepDecisionServer, startDecisionServer, stopDecisionServer } from "../lib/review/jevLocalServer.ts";
import { managedJevAddress, managedJevAvailable } from "../lib/review/jevManaged.ts";
import { jevService } from "../lib/review/jevService.ts";
import { harnessSettings } from "../lib/storage/harnessSettings.ts";
import { judgeStart } from "../lib/review/typesafe.ts";
import { GET as readModels, POST as changeModels } from "../app/api/local-models/route.ts";
import { POST as changeLibrary } from "../app/api/model-library/route.ts";
import { actionFailure, decisionRow } from "../lib/client/decisionModelRow.ts";
import { POST as saveSettings } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { ggufHeader, ggufModel } from "./ggufFixture.mjs";
import { llamaOnly } from "./llamaRuntime.mjs";

// The keys of NVIDIA-Nemotron-3.5-Decision-8B-Q8_0.gguf that matter (read from its header on 2026-12-18): the decision
// type stands under the file's own architecture, and the file carries an ordinary chat template as well.
const DECISION = [["general.architecture", "mistral3"], ["mistral3.context_length", 131072], ["mistral3.decision.type", "nvidia-nemotron-decision"],
  ["tokenizer.chat_template", "{{ messages }}"]];
const CHAT = [["general.architecture", "llama"], ["llama.context_length", 8192], ["tokenizer.chat_template", "{{ messages }}"]];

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
 * A model folder with one chat model and `decisions` decision models; spawn, kill and fetch are simulated. A process
 * that is told to end goes within that call. `h.exitAfter` makes it go that many milliseconds later, as a real one
 * does, and `h.autoExit = false` makes it ignore being told, until the test ends it with `h.exit`.
 */
function setup({ decisions = 1, settings = {} } = {}) {
  temp = tempWorkspace();
  for (const key of Object.keys(process.env)) if (/^(LLM_|LLAMA_|SPARK_|JEV_)/.test(key)) delete process.env[key];
  useProvider("https://cloud.example/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18080", LLAMA_SERVER_EXE: process.execPath, LLAMA_STOP_TIMEOUT_MS: "30", JEV_LOCAL_LOAD_TIMEOUT_MS: "400" });
  delete process.env.TYPESAFE_API_KEY;
  setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, jevService: "local", jevLocalUrl: "", ...settings }));
  const folder = join(process.env.SPARK_AGENT_HOME, "models"); mkdirSync(folder, { recursive: true });
  const chat = join(folder, "chat-fixture.gguf"), files = Array.from({ length: decisions }, (_item, index) => join(folder, `decision-${index + 1}.gguf`));
  writeFileSync(chat, ggufModel(CHAT));
  for (const file of files) writeFileSync(file, ggufModel(DECISION));
  const h = { chat, files, children: [], kills: [], asked: [], ready: true, outputs: ["decisions"], listsOutputs: true, health: 200, healthAsked: 0,
    autoExit: true, exitAfter: 0 };
  h.exit = (child, code = 1) => { child.alive = false; child.emit("exit", code, null); };
  mock.method(process, "kill", (pid, signal) => {
    const child = h.children.find(item => item.pid === pid);
    assert.ok(child, `Refusing to address a real process (${pid}).`);
    if (!child.alive) throw Object.assign(new Error("No such mocked process"), { code: "ESRCH" });
    if (signal !== 0) {
      h.kills.push(pid);
      if (h.autoExit && h.exitAfter) setTimeout(() => { if (child.alive) h.exit(child, null); }, h.exitAfter);
      else if (h.autoExit) h.exit(child, null);
    }
    return true;
  });
  mock.method(childProcess, "spawn", (exe, args) => {
    assert.equal(exe, process.execPath, "Only the configured mock runtime may be launched.");
    const child = new EventEmitter(); child.stderr = new EventEmitter();
    Object.assign(child, { pid: 910000 + h.children.length, alive: true, args, model: args[args.indexOf("--alias") + 1], port: Number(args[args.indexOf("--port") + 1]) });
    h.children.push(child);
    h.onSpawn?.(child);
    return child;
  });
  syncBuiltinESMExports();
  mock.method(globalThis, "fetch", async (url, init) => {
    const child = h.children.findLast(item => item.alive);
    // A question of Jev's to the running server, answered as llama-server answers one (tests/jev-service.test.mjs).
    if (child && h.ready && String(url) === `http://127.0.0.1:${child.port}/v1/systemone`) {
      h.asked.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) });
      return Response.json({ model: child.model, answers: { angry: { type: "noul", noul: 0.97 } }, usage: { input_tokens: 90, output_tokens: 0 } });
    }
    if (h.typeSafe && String(url).startsWith("https://typesafe.example/")) { h.asked.push({ url: String(url) }); return h.typeSafe(); }
    // Ready or not is /health's word: the list below answers while the model is still loading, as llama-server's does.
    if (child && String(url) === `http://127.0.0.1:${child.port}/health`) {
      h.healthAsked++;
      return h.health === 404 ? new Response("Not found", { status: 404 }) : Response.json(h.ready ? { status: "ok" } : { error: { message: "Loading model" } }, { status: h.ready ? 200 : 503 });
    }
    assert.ok(child && String(url) === `http://127.0.0.1:${child.port}/v1/models`, `Only the decision server's own model list may be asked (${url}).`);
    return Response.json({ data: [{ id: child.model, ...(h.listsOutputs ? { architecture: { output_modalities: h.outputs } } : {}) }] });
  });
  return h;
}
const post = (body, origin = "http://localhost") => new Request("http://localhost/api/local-models", { method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", origin, host: "localhost", "sec-fetch-site": "same-origin" } });

test("a file's header says that it is a decision model, wherever its architecture puts the key", () => {
  assert.equal(ggufMemoryMetadata(ggufHeader(DECISION)).decisionType, "nvidia-nemotron-decision");
  assert.equal(ggufMemoryMetadata(ggufHeader(DECISION)).architecture, "mistral3");
  assert.equal(ggufMemoryMetadata(ggufHeader([["general.architecture", "lfm2"], ["lfm2.decision.type", "lfm2-d1-omni"]])).decisionType, "lfm2-d1-omni");
  // A chat template does not make a decision model, and a model without the key is none.
  assert.equal(ggufMemoryMetadata(ggufHeader(CHAT)).decisionType, undefined);
  // The key must hold text: a number under that name is not a type.
  assert.equal(ggufMemoryMetadata(ggufHeader([["general.architecture", "x"], ["x.decision.type", 7]])).decisionType, undefined);
});

test("a decision model is listed with its type and is never loaded as the chat model", llamaOnly, async () => {
  const h = setup();
  const listed = local.listLocalModels();
  assert.deepEqual(listed.map(model => [model.name, model.decision]), [["chat-fixture", undefined], ["decision-1", "nvidia-nemotron-decision"]]);
  assert.deepEqual(decisionModels(true).map(model => model.file), h.files);
  await assert.rejects(local.loadLocalModel(h.files[0]), new RegExp(local.DECISION_NOT_CHAT.slice(0, 40)));
  const refused = await changeModels(post({ file: h.files[0] }));
  assert.equal(refused.status, 409); assert.equal((await refused.json()).error, local.DECISION_NOT_CHAT);
  assert.equal(h.children.length, 0, "nothing was started for it");
});

test("Run starts it in a process of its own on a free port of this computer, with the flags it was measured with", llamaOnly, async () => {
  const h = setup();
  const url = await startDecisionServer(h.files[0]);
  const [child] = h.children;
  assert.equal(url, `http://127.0.0.1:${child.port}/v1`); assert.notEqual(child.port, 18080, "never the chat server's port");
  assert.deepEqual(child.args, ["--model", h.files[0], "--alias", "decision-1", "--host", "127.0.0.1", "--port", String(child.port),
    "-ngl", "99", "-fa", "on", "-c", "32768", "-b", "32768", "-ub", "32768", "-np", "1"]);
  const state = decisionServerState();
  assert.deepEqual([state.running, state.starting, state.file, state.model, state.url, state.error], [true, false, h.files[0], "decision-1", url, null]);
  assert.deepEqual(state.models.map(model => model.name), ["decision-1"]);
  // A second Run of the same model joins the server that runs; the chat model's server was never touched.
  assert.equal(await startDecisionServer(h.files[0]), url); assert.equal(h.children.length, 1);
  assert.equal(globalThis.sparkChatLlama?.pid ?? null, null);
  // Stop ends that process and nothing else.
  assert.deepEqual(await stopDecisionServer(), { stopped: true });
  assert.deepEqual(h.kills, [child.pid]); assert.equal(decisionServerState().running, false);
  assert.deepEqual(await stopDecisionServer(), { stopped: false });
});

test("the route starts and stops it, says its state, and refuses anything else", llamaOnly, async () => {
  const h = setup();
  const idle = await (await readModels(new Request("http://localhost/api/local-models?decision=1"))).json();
  assert.deepEqual([idle.decision.running, idle.decision.models.map(model => model.name)], [false, ["decision-1"]]);
  const started = await changeModels(post({ action: "decision_start", file: h.files[0] }));
  assert.equal(started.status, 200); assert.equal((await started.json()).decision.running, true);
  assert.equal((await changeModels(post({ action: "decision_start", file: h.chat }))).status, 409, "a chat model is not a decision model");
  assert.equal(decisionServerState().running, false, "the refused start stopped what ran");
  assert.equal((await changeModels(post({ action: "decision_stop", extra: 1 }))).status, 400);
  assert.equal((await changeModels(post({ action: "decision_stop" }, "https://foreign.example"))).status, 403);
  const stopped = await changeModels(post({ action: "decision_stop" }));
  assert.equal(stopped.status, 200); assert.equal((await stopped.json()).decision.running, false);
});

test("a llama.cpp that does not serve decisions, or that gives the file up, is said so and leaves nothing running", llamaOnly, async () => {
  const h = setup();
  // An older build loads the file as a text model and says so in its list.
  h.outputs = ["text"];
  await assert.rejects(startDecisionServer(), /does not serve this decision model/);
  assert.equal(h.kills.length, 1); assert.equal(decisionServerState().running, false);
  assert.match(decisionServerState().error, /does not serve this decision model/); assert.equal(decisionServerState().file, h.files[0], "the row can say why");
  // The owner's engine of 2026-12-18 (b12987) said this, in colour, and ended: the user is told to update the engine.
  h.outputs = ["decisions"]; h.ready = false;
  h.onSpawn = child => setTimeout(() => {
    child.stderr.emit("data", "\u001b[34m0.03.433.398\u001b[0m \u001b[31mE srv    load_model: failed to init decision model: unsupported decision model type: nvidia-nemotron-decision\u001b[0m\n");
    h.exit(child);
  }, 5);
  await assert.rejects(startDecisionServer(), /does not serve this decision model\. Update the engine in Local models > Advanced, then run the model again\./);
  assert.ok(!decisionServerState().error.includes("\u001b"), "no colour codes in what the row shows");
  // A build that refuses the file never lists it and ends: its last words are passed on.
  h.outputs = ["decisions"]; h.ready = false;
  h.onSpawn = child => setTimeout(() => { child.stderr.emit("data", "llama_model_load: error loading model\nsome other refusal of the file\n"); h.exit(child); }, 5);
  await assert.rejects(startDecisionServer(), /could not start the decision model \(some other refusal of the file\)[\s\S]*b13335/);
  // A server that says nothing about what it puts out is taken at its word once it lists the model.
  h.onSpawn = undefined; h.ready = true; h.listsOutputs = false;
  assert.match(await startDecisionServer(), /^http:\/\/127\.0\.0\.1:\d+\/v1$/); assert.equal(decisionServerState().error, null);
});

test("without an address, This computer is the installed decision model: started for a question and waited for within its time", llamaOnly, async () => {
  const h = setup();
  const settings = harnessSettings();
  assert.equal(managedJevAvailable(), true);
  assert.equal(jevService(settings, managedJevAvailable()).missing, null, "Jev can be asked");
  assert.equal(jevService(settings, false).missing, "local_service_missing", "without a model it cannot, as before");
  // The first question finds nothing running: the server is started and the question waits for it.
  const first = await managedJevAddress(1000);
  assert.equal(first, `http://127.0.0.1:${h.children[0].port}/v1`); assert.equal(h.children.length, 1);
  assert.equal(await managedJevAddress(1000), first, "the next question finds it running");
  assert.equal(h.children.length, 1);
  // A server still loading when the question's time is up gives no address, and goes on loading for the next one.
  await stopDecisionServer(); h.ready = false;
  assert.equal(await managedJevAddress(40), "");
  assert.equal(decisionServerState().starting, true); assert.equal(h.children.length, 2);
  h.ready = true;
  assert.equal(await managedJevAddress(1000), `http://127.0.0.1:${h.children[1].port}/v1`); assert.equal(h.children.length, 2, "the same start was joined");
});

test("a question that comes while the model still loads waits for that start: it is not given a server that is not ready", llamaOnly, async () => {
  const h = setup();
  h.ready = false;
  // Run began the start. Its server has a process and a port from the spawn, and the model has not loaded.
  const starting = startDecisionServer(h.files[0]);
  await until(() => h.children.length === 1);
  assert.equal(await managedJevAddress(40), "", "the question was given a server whose model has not loaded");
  assert.equal(decisionServerState().starting, true);
  h.ready = true;
  const url = `http://127.0.0.1:${h.children[0].port}/v1`;
  assert.deepEqual([await managedJevAddress(1000), await starting], [url, url]);
  assert.equal(h.children.length, 1, "the same start was joined");
});

const ANGRY = { purpose: "start_task_route", request: "I was charged twice and nobody replied.",
  questions: { angry: { type: "noul", instructions: "Is the customer angry?", criteria: { true: "Angry.", false: "Not angry." } } } };

test("a question of Jev's goes to the decision model the app runs, with no key and no pinned model", llamaOnly, async () => {
  const h = setup();
  process.env.TYPESAFE_API_KEY = "typesafe-key-never-sent-locally";
  assert.deepEqual(await judgeStart(ANGRY), { angry: { kind: "noul", value: 0.97 } });
  assert.equal(h.children.length, 1, "the question started the server");
  assert.deepEqual(h.asked.map(item => item.url), [`http://127.0.0.1:${h.children[0].port}/v1/systemone`]);
  assert.equal(h.asked[0].headers.authorization, undefined); assert.ok(!("model" in h.asked[0].body));
  assert.ok(!JSON.stringify(h.asked[0]).includes("typesafe-key-never-sent-locally"));
});

test("a question that comes while the model cannot start goes to TypeSafe when its key is set, as for any local service that does not answer", llamaOnly, async () => {
  const h = setup();
  Object.assign(process.env, { TYPESAFE_API_KEY: "typesafe-key", TYPESAFE_BASE_URL: "https://typesafe.example/v1" });
  h.outputs = ["text"];
  h.typeSafe = () => Response.json({ model: "jev-1.13.0", answers: { angry: { type: "noul", noul: 0.4 } }, usage: { input_tokens: 90, output_tokens: 0 } });
  assert.deepEqual(await judgeStart(ANGRY), { angry: { kind: "noul", value: 0.4 } });
  assert.deepEqual(h.asked.map(item => item.url), ["https://typesafe.example/v1/systemone"]);
  // Without a key there is nobody to ask: the judgment is unavailable, which judgeStart reports as no answers.
  delete process.env.TYPESAFE_API_KEY; h.asked.length = 0;
  assert.equal(await judgeStart(ANGRY), null);
  assert.deepEqual(h.asked, []);
});

test("Settings takes This computer without an address once a decision model is installed", llamaOnly, async () => {
  setup();
  const save = async body => {
    const request = await withSettingsRevision(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const response = await saveSettings(request);
    return { status: response.status, body: await response.json() };
  };
  const saved = await save({ ...harnessSettings(), maxOutputTokens: 512, typeSafeEnabled: true, jevService: "local", jevLocalUrl: "" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual([harnessSettings().jevService, harnessSettings().jevLocalUrl, harnessSettings().typeSafeEnabled], ["local", "", true]);
});

test("a server that lists its model while it still loads is not ready until /health says so; one without that route is taken by its list", llamaOnly, async () => {
  const h = setup();
  h.ready = false;
  const starting = startDecisionServer();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.ok(h.healthAsked >= 1); assert.equal(decisionServerState().running, false, "the list answered, the model had not loaded");
  assert.equal(decisionServerState().starting, true);
  h.ready = true;
  assert.match(await starting, /^http:\/\/127\.0\.0\.1:\d+\/v1$/); assert.equal(decisionServerState().running, true);
  await stopDecisionServer();
  h.health = 404;
  assert.match(await startDecisionServer(), /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
});

test("no decision model, no managed service: nothing is started and Jev is as it was", llamaOnly, async () => {
  const h = setup({ decisions: 0 });
  assert.equal(managedJevAvailable(), false);
  assert.equal(await managedJevAddress(50), ""); assert.equal(h.children.length, 0);
  await assert.rejects(startDecisionServer(), /No decision model is installed/);
  assert.equal(jevService(harnessSettings(), managedJevAvailable()).missing, "local_service_missing");
});

test("the tick warms the server once when the settings ask for it and stops one no question reached for ten minutes", llamaOnly, async () => {
  const h = setup();
  keepDecisionServer();
  await decisionServerState(); await startDecisionServer();
  assert.equal(h.children.length, 1, "warmed once: Jev is on, its service is this computer and no address is given");
  keepDecisionServer(); assert.equal(h.children.length, 1);
  // Nine minutes without a question keep it; eleven stop it.
  keepDecisionServer(Date.now() + 9 * 60_000); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(decisionServerState().running, true);
  keepDecisionServer(Date.now() + 11 * 60_000); await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(decisionServerState().running, false); assert.deepEqual(h.kills, [h.children[0].pid]);
});

test("the tick warms nothing for TypeSafe, for an address of the user's own, or with Jev off", llamaOnly, async () => {
  for (const settings of [{ jevService: "typesafe" }, { jevLocalUrl: "http://127.0.0.1:8091/v1" }, { typeSafeEnabled: false }]) {
    const h = setup({ settings });
    keepDecisionServer(); await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(h.children.length, 0, JSON.stringify(settings));
    mock.restoreAll(); syncBuiltinESMExports(); closeDb(); delete globalThis.sparkDecisionServer; temp.cleanup(); temp = undefined;
  }
});

// Stop, and what it leaves behind. The app must never lose a process it started: a second server beside one it
// forgot would hold the model in the GPU's memory twice.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Waits until `met` holds, looking every few milliseconds, for two seconds at most. */
async function until(met) {
  for (let i = 0; i < 400 && !met(); i++) await pause(5);
  assert.ok(met(), "the awaited state did not come");
}
const alive = h => h.children.filter(child => child.alive).map(child => child.model);
const ownedPid = () => globalThis.sparkDecisionServer?.pid ?? null;
/** The app started again after a quit: the server module's state is its process's, and a quit closes it for good. */
const appStartedAgain = () => { delete globalThis.sparkDecisionServer; };

/**
 * The engine's setup under way, as lib/models/nativeRuntime.ts keeps it: a start that finds no llama-server waits
 * for it. Nothing is downloaded: the setup is a promise the test ends with `ready`.
 */
function engineBeingSetUp() {
  process.env.LLAMA_SERVER_EXE = join(temp.path, "engine-not-installed", "llama-server.exe");
  let ready;
  const promise = new Promise(resolve => { ready = resolve; });
  globalThis.sparkNativeRuntime = { state: { phase: "downloading", message: "", downloaded: 0, total: 0 }, promise };
  return { ready: () => ready(process.execPath) };
}

test("Stop while the engine is still being set up reaches the start before its first wait: nothing is spawned afterwards", llamaOnly, async () => {
  const h = setup(), engine = engineBeingSetUp();
  const starting = startDecisionServer(h.files[0]); starting.catch(() => {});
  await pause(20);
  assert.equal(decisionServerState().starting, true); assert.equal(h.children.length, 0, "the start waits for the engine");
  const stopping = stopDecisionServer();
  // The setup ends only now, after Stop was asked. The start must not go on to spawn a server.
  engine.ready();
  assert.deepEqual(await stopping, { stopped: false }, "there was no process to end");
  await pause(60);
  assert.deepEqual(alive(h), [], "a process was spawned after Stop and nothing owns it");
  assert.equal(h.children.length, 0); assert.equal(ownedPid(), null);
  await assert.rejects(starting, /The decision model was stopped while it was starting\./);
  const state = decisionServerState();
  assert.deepEqual([state.running, state.starting, state.error], [false, false, "The decision model was stopped while it was starting."]);
  // Once the engine is there, Run works again.
  process.env.LLAMA_SERVER_EXE = process.execPath; delete globalThis.sparkNativeRuntime;
  assert.match(await startDecisionServer(h.files[0]), /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.deepEqual(alive(h), ["decision-1"]); assert.equal(ownedPid(), h.children[0].pid);
});

test("Stop while the start waits for its port: the stop is looked for once more right before the spawn", llamaOnly, async () => {
  const h = setup();
  const ports = mock.method(net, "createServer"); syncBuiltinESMExports();
  const starting = startDecisionServer(); starting.catch(() => {});
  assert.equal(ports.mock.callCount(), 1, "the start is waiting for its port"); assert.equal(h.children.length, 0);
  assert.deepEqual(await stopDecisionServer(), { stopped: false });
  await pause(60);
  assert.deepEqual(alive(h), [], "a process was spawned after Stop and nothing owns it");
  assert.equal(h.children.length, 0); assert.equal(ownedPid(), null);
  await assert.rejects(starting, /The decision model was stopped while it was starting\./);
  assert.equal(decisionServerState().starting, false);
});

test("Stop right after the spawn, while the model loads, ends that process and sees it gone", llamaOnly, async () => {
  const h = setup();
  h.ready = false; h.exitAfter = 20;
  const starting = startDecisionServer(); starting.catch(() => {});
  await until(() => h.children.length === 1);
  const [child] = h.children;
  assert.deepEqual(await stopDecisionServer(), { stopped: true });
  assert.equal(child.alive, false); assert.ok(h.kills.includes(child.pid)); assert.equal(ownedPid(), null);
  await assert.rejects(starting, /The decision model was stopped while it was starting\./);
  const state = decisionServerState();
  assert.deepEqual([state.running, state.starting], [false, false]);
});

test("a server that does not end when told to stays the app's: Stop says so, and no second one is started beside it", llamaOnly, async () => {
  const h = setup({ decisions: 2 });
  const url = await startDecisionServer(h.files[0]);
  const [child] = h.children;
  h.autoExit = false;
  const outcome = await stopDecisionServer().then(value => value, error => error);
  assert.ok(outcome instanceof Error, `Stop answered ${JSON.stringify(outcome)} for a process that is still alive`);
  assert.equal(outcome.message, "The decision model did not stop in time. Press Stop again.");
  assert.deepEqual(h.kills, [child.pid]); assert.equal(child.alive, true);
  assert.equal(ownedPid(), child.pid, "the process id stays in the state");
  // What the row in Local models reads is what is true: the model still runs, at its address.
  const state = decisionServerState();
  assert.deepEqual([state.running, state.starting, state.file, state.url], [true, false, h.files[0], url]);
  // The route answers Stop with the reason, and with the state the row shows beside it.
  const refused = await changeModels(post({ action: "decision_stop" }));
  assert.equal(refused.status, 409);
  const said = await refused.json();
  assert.equal(said.error, "The decision model did not stop in time. Press Stop again."); assert.equal(said.decision.running, true);
  // Run of the other decision model would start a second server beside the first: it is refused, in plain words.
  await assert.rejects(startDecisionServer(h.files[1]),
    /The previous decision model server did not stop in time\. A second one was not started; run the model again to retry\./);
  assert.equal(h.children.length, 1); assert.equal(ownedPid(), child.pid);
  assert.equal(decisionServerState().running, true, "the first still runs, and is said to");
  // Once the process has really ended, a start works again.
  h.exit(child);
  assert.equal(ownedPid(), null); assert.equal(decisionServerState().running, false);
  h.autoExit = true;
  assert.equal(await startDecisionServer(h.files[1]), `http://127.0.0.1:${h.children[1].port}/v1`);
  assert.deepEqual(alive(h), ["decision-2"]); assert.equal(decisionServerState().error, null);
});

test("a start that failed keeps its process until that has ended, and the next start ends it first", llamaOnly, async () => {
  const h = setup();
  h.outputs = ["text"]; h.autoExit = false;
  await assert.rejects(startDecisionServer(), /does not serve this decision model/);
  const [child] = h.children;
  assert.equal(child.alive, true); assert.deepEqual(h.kills, [child.pid]);
  assert.equal(decisionServerState().running, false, "a server that failed its start is not one that serves");
  assert.equal(ownedPid(), child.pid, "its process id stays until its end is known");
  h.outputs = ["decisions"];
  await assert.rejects(startDecisionServer(), /A second one was not started/);
  assert.deepEqual(alive(h), ["decision-1"]); assert.equal(h.children.length, 1);
  // The next Run tells it to end once more. This time it does, a little later, and only then is the new one started.
  h.autoExit = true; h.exitAfter = 20;
  assert.equal(await startDecisionServer(), `http://127.0.0.1:${h.children[1].port}/v1`);
  assert.deepEqual(h.children.map(item => item.alive), [false, true]); assert.equal(ownedPid(), h.children[1].pid);
});

test("after a Stop that saw the process end, Run starts a new server; two Stops at once are one", llamaOnly, async () => {
  const h = setup();
  h.exitAfter = 20;
  await startDecisionServer();
  const [first] = h.children;
  assert.deepEqual(await Promise.all([stopDecisionServer(), stopDecisionServer()]), [{ stopped: true }, { stopped: true }]);
  assert.deepEqual(h.kills, [first.pid], "the process was told once"); assert.equal(first.alive, false); assert.equal(ownedPid(), null);
  const url = await startDecisionServer();
  assert.equal(url, `http://127.0.0.1:${h.children[1].port}/v1`); assert.deepEqual(h.children.map(child => child.alive), [false, true]);
  assert.equal(decisionServerState().running, true); assert.equal(ownedPid(), h.children[1].pid);
});

test("Run of another decision model while the first is still starting ends that start: one server, not two", llamaOnly, async () => {
  const h = setup({ decisions: 2 });
  // The first has not spawned yet: it waits for its port.
  let first = startDecisionServer(h.files[0]); first.catch(() => {});
  assert.equal(await startDecisionServer(h.files[1]), `http://127.0.0.1:${h.children.at(-1).port}/v1`);
  await assert.rejects(first, /The decision model was stopped while it was starting\./);
  assert.deepEqual(alive(h), ["decision-2"]); assert.equal(decisionServerState().file, h.files[1]);
  // The first has spawned and loads its model: its process is ended and seen gone before the other is spawned.
  await stopDecisionServer();
  h.ready = false; h.exitAfter = 20;
  first = startDecisionServer(h.files[0]); first.catch(() => {});
  await until(() => alive(h).includes("decision-1"));
  const loading = h.children.at(-1);
  h.onSpawn = () => { assert.equal(loading.alive, false, "spawned beside a process that still lives"); h.ready = true; h.onSpawn = undefined; };
  assert.match(await startDecisionServer(h.files[1]), /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  await assert.rejects(first, /The decision model was stopped while it was starting\./);
  assert.deepEqual(alive(h), ["decision-2"]); assert.equal(ownedPid(), h.children.at(-1).pid);
});

test("the app quitting during a start leaves no process behind, and its hook never fails the quit", llamaOnly, async () => {
  const h = setup(), quit = globalThis.__sparkChatStopDecisionModel;
  // While the start waits for its port.
  let starting = startDecisionServer(); starting.catch(() => {});
  await quit(); await pause(60);
  assert.deepEqual(alive(h), [], "a process was spawned after the app was told to quit");
  await assert.rejects(starting, /The decision model was stopped while it was starting\./);
  // While the model loads. Each quit here is the quit of an app of its own: after one, nothing is started any more.
  appStartedAgain();
  h.ready = false; h.exitAfter = 20;
  starting = startDecisionServer(); starting.catch(() => {});
  await until(() => h.children.length === 1);
  await quit();
  assert.deepEqual(alive(h), []); assert.equal(ownedPid(), null);
  await assert.rejects(starting, /The decision model was stopped while it was starting\./);
  // A server that does not end: Electron waits for every hook with Promise.all, so a hook that rejected would end
  // the wait for the others. This one says what it could not do in the log and lets the quit go on.
  appStartedAgain();
  h.ready = true;
  await startDecisionServer();
  h.autoExit = false;
  await assert.doesNotReject(quit());
  assert.equal(ownedPid(), h.children[1].pid); assert.deepEqual(alive(h), ["decision-1"]);
  h.exit(h.children[1]);
});

test("once the app has begun to quit nothing is started: not for a question during its stop or after it, not by Run or the tick", llamaOnly, async () => {
  const h = setup(), quit = globalThis.__sparkChatStopDecisionModel;
  await startDecisionServer();
  // The server takes a moment to end, as a real one does, and a run that is still winding down asks Jev meanwhile.
  h.exitAfter = 40;
  const quitting = quit(), during = managedJevAddress(1000);
  await quitting;
  assert.equal(decisionServerState().starting, false, "a start was queued behind the quit's stop");
  assert.equal(await during, "", "the question was given a server of an app that is quitting");
  await pause(60);
  assert.equal(h.children.length, 1, "a server was spawned after the app was told to quit"); assert.deepEqual(alive(h), []);
  // After the hook has answered, the same holds for everything that starts one: a question, Run, the tick's warm start.
  assert.equal(await managedJevAddress(1000), "");
  await assert.rejects(startDecisionServer(h.files[0]), { message: "The decision model was not started, because the app is closing." });
  const refused = await changeModels(post({ action: "decision_start", file: h.files[0] }));
  assert.equal(refused.status, 409); assert.equal((await refused.json()).error, "The decision model was not started, because the app is closing.");
  keepDecisionServer();
  await pause(60);
  assert.equal(h.children.length, 1); assert.deepEqual(alive(h), []); assert.equal(ownedPid(), null);
  // A server that did not end by the quit is still the app's, and is not handed a question: the app is going.
  appStartedAgain();
  await startDecisionServer();
  h.autoExit = false;
  await quit();
  assert.equal(ownedPid(), h.children[1].pid); assert.equal(await managedJevAddress(1000), "");
  assert.equal(h.children.length, 2);
  h.exit(h.children[1]);
});

/** What Delete on a model's row in Local models is answered: the reason of a refusal. */
async function deletionRefused(file) {
  const response = await changeLibrary(new Request("http://localhost/api/model-library", { method: "POST", body: JSON.stringify({ action: "delete-model", file }),
    headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost", "sec-fetch-site": "same-origin" } }));
  return (await response.json()).error;
}
const STOP_FIRST = "Stop the decision model before deleting its files.";

test("a server that is being stopped is said to be, whoever asked: its row shows Stopping…, and its file is not deleted before it has ended", llamaOnly, async () => {
  const h = setup();
  await startDecisionServer(h.files[0]);
  assert.equal(await deletionRefused(h.files[0]), STOP_FIRST, "while it runs");
  // A stop this row did not ask for, as the idle stop is. The process takes its time to end, as a real one may: here
  // it ends when the test says so, within the two seconds this stop waits.
  process.env.LLAMA_STOP_TIMEOUT_MS = "2000"; h.autoExit = false;
  const stopping = stopDecisionServer();
  await pause(10);
  let state = decisionServerState();
  assert.deepEqual([state.running, state.starting, state.stopping, state.file, state.url], [false, false, true, h.files[0], ""],
    "the process is alive and the app's, and the state must say what is being done to it");
  assert.deepEqual(decisionRow(h.files[0], state, "", ""), { control: "stopping", problem: "" });
  assert.equal(await deletionRefused(h.files[0]), STOP_FIRST, "the server still has the file open");
  assert.equal(h.children[0].alive, true);
  // Once it has ended, the row offers Run and this guard no longer stands in the way of Delete. What refuses here is
  // the library, for another reason: the fixture is a plain file, not a copy the library made.
  h.exit(h.children[0], null);
  assert.deepEqual(await stopping, { stopped: true });
  state = decisionServerState();
  assert.deepEqual([state.running, state.stopping, state.file], [false, false, null]);
  assert.deepEqual(decisionRow(h.files[0], state, "", ""), { control: "idle", problem: "" });
  assert.match(await deletionRefused(h.files[0]), /^Only downloaded or imported copies/);
  // A stop that fails ends as it began: the server runs, at its address, and its file stays where it is.
  process.env.LLAMA_STOP_TIMEOUT_MS = "30";
  assert.equal(await startDecisionServer(h.files[0]), `http://127.0.0.1:${h.children[1].port}/v1`);
  await assert.rejects(stopDecisionServer(), /did not stop in time/);
  state = decisionServerState();
  assert.deepEqual([state.running, state.stopping, state.file], [true, false, h.files[0]]);
  assert.equal(decisionRow(h.files[0], state, "", "").control, "running");
  assert.equal(await deletionRefused(h.files[0]), STOP_FIRST);
  h.exit(h.children[1]);
});

test("the file of a server that failed its start is not deleted while that server's process is still there", llamaOnly, async () => {
  const h = setup();
  h.outputs = ["text"]; h.autoExit = false;
  await assert.rejects(startDecisionServer(h.files[0]), /does not serve this decision model/);
  // It does not serve and no stop is under way: its row offers Run again, with the reason.
  const row = decisionRow(h.files[0], decisionServerState(), "", "");
  assert.equal(row.control, "idle"); assert.match(row.problem, /does not serve this decision model/);
  assert.equal(h.children[0].alive, true); assert.equal(ownedPid(), h.children[0].pid);
  assert.equal(await deletionRefused(h.files[0]), STOP_FIRST, "the process was told to end and has not: it may have the file open");
  h.exit(h.children[0]);
  assert.match(await deletionRefused(h.files[0]), /^Only downloaded or imported copies/);
});

test("a server that a Run of another model replaces shows Stopping… on its own row until it has ended", llamaOnly, async () => {
  const h = setup({ decisions: 2 });
  await startDecisionServer(h.files[0]);
  // The first server takes its time to end; the Run of the second model waits for that end before it spawns anything.
  process.env.LLAMA_STOP_TIMEOUT_MS = "2000"; h.autoExit = false;
  const replacing = startDecisionServer(h.files[1]);
  await pause(10);
  assert.equal(h.children.length, 1); assert.equal(h.children[0].alive, true);
  assert.equal(decisionRow(h.files[0], decisionServerState(), "", "").control, "stopping", "the first is being ended, and its row did not ask for that");
  assert.equal(await deletionRefused(h.files[0]), STOP_FIRST);
  h.exit(h.children[0], null); h.autoExit = true;
  assert.equal(await replacing, `http://127.0.0.1:${h.children[1].port}/v1`);
  const state = decisionServerState();
  assert.equal(decisionRow(h.files[0], state, "", "").control, "idle"); assert.equal(decisionRow(h.files[1], state, "", "").control, "running");
});

// Why a start or a stop failed: the reason is the server state's, it is about one model, and it ends when what it
// says has ended.
const NOT_STOPPED = "The decision model did not stop in time. Press Stop again.";
const NOT_REPLACED = "The previous decision model server did not stop in time. A second one was not started; run the model again to retry.";
/** What a row reads every few seconds (app/DecisionModelControl.tsx). */
const polled = async () => (await (await readModels(new Request("http://localhost/api/local-models?decision=1"))).json()).decision;
/** What a row shows after its own action was answered: it takes the answer's state and keeps what actionFailure says. */
function answered(file, action, response, body) {
  const kept = actionFailure(action, { ok: response.ok, error: body.error, decision: body.decision });
  return { kept, row: decisionRow(file, body.decision, "", kept) };
}

test("why a Stop failed stands on the row for as long as that server is there: when it has ended by itself, the row asks for no Stop", llamaOnly, async () => {
  const h = setup();
  const [file] = h.files;
  await startDecisionServer(file);
  h.autoExit = false;
  const refused = await changeModels(post({ action: "decision_stop" }));
  assert.equal(refused.status, 409);
  const { kept, row } = answered(file, "decision_stop", refused, await refused.json());
  assert.deepEqual(row, { control: "running", problem: NOT_STOPPED });
  // The server ends by itself a little later, as one does that only needed longer than the wait. The row reads again.
  h.exit(h.children[0]);
  assert.deepEqual(decisionRow(file, await polled(), "", kept), { control: "idle", problem: "" }, "the row offers Run and still says to press Stop again");
  // The reason is the state's, not the row's: a row that did not press Stop, or was opened after it, shows it as well.
  await startDecisionServer(file);
  await assert.rejects(stopDecisionServer(), { message: NOT_STOPPED });
  let state = await polled();
  // It is said of the server that serves, apart from why a start failed, which nothing here did.
  assert.deepEqual([state.running, state.file, state.stopError, state.error, state.errorFile], [true, file, NOT_STOPPED, null, null]);
  assert.deepEqual(decisionRow(file, state, "", ""), { control: "running", problem: NOT_STOPPED });
  // Stop pressed again: while it is on its way the earlier reason is not shown, on this row or another, and it ends with the server.
  assert.deepEqual(decisionRow(file, state, "decision_stop", ""), { control: "stopping", problem: "" });
  process.env.LLAMA_STOP_TIMEOUT_MS = "2000";
  const again = stopDecisionServer();
  await pause(10);
  assert.deepEqual(decisionRow(file, await polled(), "", ""), { control: "stopping", problem: "" });
  h.exit(h.children[1], null);
  assert.deepEqual(await again, { stopped: true });
  state = await polled();
  assert.deepEqual([state.stopError, state.error, state.errorFile], [null, null, null]);
  assert.deepEqual(decisionRow(file, state, "", ""), { control: "idle", problem: "" });
});

test("why a Run failed stands on the row of the model that was to run, never on the row of the server that was there", llamaOnly, async () => {
  const h = setup({ decisions: 2 });
  const [first, second] = h.files;
  await startDecisionServer(first);
  h.autoExit = false;
  // Run of the second model: the first does not end, so nothing is started beside it.
  const refused = await changeModels(post({ action: "decision_start", file: second }));
  assert.equal(refused.status, 409);
  const said = await refused.json();
  assert.equal(said.error, NOT_REPLACED);
  assert.deepEqual(answered(second, "decision_start", refused, said).row, { control: "idle", problem: NOT_REPLACED });
  assert.deepEqual(decisionRow(first, said.decision, "", ""), { control: "running", problem: "" });
  // Stop on the first now works. Its row is not told another model's refused Run, under a Run button.
  h.autoExit = true;
  const stopped = await changeModels(post({ action: "decision_stop" }));
  assert.equal(stopped.status, 200);
  let state = (await stopped.json()).decision;
  assert.deepEqual(decisionRow(first, state, "", ""), { control: "idle", problem: "" }, "a Stop that worked is answered with the reason of another model's Run");
  // The reason was about the server that had not ended. That server is gone, and so is the reason: Run works again.
  assert.deepEqual(decisionRow(second, state, "", ""), { control: "idle", problem: "" });
  assert.deepEqual([state.error, state.errorFile], [null, null]);
  // The same when the first server ends by itself after the refused Run.
  await startDecisionServer(first);
  h.autoExit = false;
  await assert.rejects(startDecisionServer(second), { message: NOT_REPLACED });
  state = await polled();
  assert.deepEqual([state.running, state.file, state.error, state.errorFile], [true, first, NOT_REPLACED, second]);
  assert.equal(decisionRow(second, state, "", "").problem, NOT_REPLACED, "a row opened anew shows it too");
  h.exit(h.children[1]);
  state = await polled();
  assert.deepEqual(decisionRow(first, state, "", ""), { control: "idle", problem: "" });
  assert.deepEqual(decisionRow(second, state, "", ""), { control: "idle", problem: "" });
});

test("a Run that fails before anything is spawned says so on its own row, not on the row of the model that ran last", llamaOnly, async () => {
  const h = setup({ decisions: 2 });
  const [first, second] = h.files;
  await startDecisionServer(first);
  await stopDecisionServer();
  // The engine is gone and its setup fails: the start of the second model ends before it has a process.
  process.env.LLAMA_SERVER_EXE = join(temp.path, "engine-not-installed", "llama-server.exe");
  const setupFailed = Promise.reject(new Error("Not enough disk space for runtime setup.")); setupFailed.catch(() => {});
  globalThis.sparkNativeRuntime = { state: { phase: "downloading", message: "", downloaded: 0, total: 0 }, promise: setupFailed };
  const refused = await changeModels(post({ action: "decision_start", file: second }));
  assert.equal(refused.status, 409);
  const said = await refused.json();
  assert.equal(said.error, "Not enough disk space for runtime setup."); assert.equal(h.children.length, 1, "nothing was spawned for it");
  assert.deepEqual(decisionRow(first, said.decision, "", ""), { control: "idle", problem: "" }, "the reason stands on the row of the model that ran before");
  assert.deepEqual(answered(second, "decision_start", refused, said).row, { control: "idle", problem: "Not enough disk space for runtime setup." });
  assert.deepEqual([said.decision.file, said.decision.errorFile], [second, second]);
  // A start that is under way has no reason yet: the one before it ended when it began.
  process.env.LLAMA_SERVER_EXE = process.execPath; delete globalThis.sparkNativeRuntime;
  h.ready = false;
  const starting = startDecisionServer(second);
  await until(() => h.children.length === 2);
  assert.equal((await polled()).error, null);
  h.ready = true;
  await starting;
  assert.deepEqual(decisionRow(second, await polled(), "", ""), { control: "running", problem: "" });
});

test("a Run that the app's quit refuses says why on its row, and the row keeps only that an action got no answer", llamaOnly, async () => {
  const h = setup(), quit = globalThis.__sparkChatStopDecisionModel;
  await quit();
  const refused = await changeModels(post({ action: "decision_start", file: h.files[0] }));
  assert.equal(refused.status, 409);
  const { kept, row } = answered(h.files[0], "decision_start", refused, await refused.json());
  assert.deepEqual(row, { control: "idle", problem: "The decision model was not started, because the app is closing." });
  assert.equal(kept, "", "the reason is in the state the answer brought; the row keeps no copy of it");
  // No answer at all is the one thing the server's state cannot say. The row drops it at its next read.
  assert.equal(actionFailure("decision_start", null), "The decision model could not be reached.");
  assert.equal(actionFailure("decision_stop", { ok: false, error: "Expected same-origin JSON." }), "Expected same-origin JSON.");
  assert.equal(actionFailure("decision_stop", { ok: false }), "The decision model could not be stopped.");
  assert.equal(actionFailure("decision_start", { ok: false }), "The decision model could not be started.");
  assert.equal(actionFailure("decision_start", { ok: true }), "");
});

// A start before it has a process: the state names its model from the first moment, and a stop cancels the engine's
// setup when the start itself began it.
test("a start names its model from its first moment: its row shows Starting… before anything is spawned, Run of it joins, and its file is in use", llamaOnly, async () => {
  const h = setup({ decisions: 2 }), engine = engineBeingSetUp();
  const [first, second] = h.files;
  // The warm start after the app starts names no model: it is for the first one found. The engine is still being set up.
  keepDecisionServer();
  await pause(20);
  assert.equal(h.children.length, 0, "the start waits for the engine");
  const state = decisionServerState();
  assert.deepEqual([state.running, state.starting, state.file, state.model], [false, true, first, ""]);
  assert.equal(decisionRow(first, state, "", "").control, "starting", "the row offers Run for a model that is being started");
  assert.equal(decisionRow(second, state, "", "").control, "idle");
  assert.equal(await deletionRefused(first), STOP_FIRST, "the file is about to be loaded");
  assert.match(await deletionRefused(second), /^Only downloaded or imported copies/);
  // Run on that row joins the start: to stop it and begin again would start an engine download from zero.
  const warm = globalThis.sparkDecisionServer.starting;
  const run = startDecisionServer(first);
  assert.equal(run, warm, "Run of the model that is being started is that start");
  engine.ready();
  assert.equal(await run, `http://127.0.0.1:${h.children[0].port}/v1`);
  assert.equal(h.children.length, 1); assert.deepEqual(h.kills, []); assert.equal(decisionServerState().model, "decision-1");
  // A start that fails before it has a process says so on the row of the model it was for, also when no model was
  // named: here the first server does not end, and a question's start finds it in the way.
  await stopDecisionServer();
  h.outputs = ["text"]; h.autoExit = false;
  await assert.rejects(startDecisionServer(second), /does not serve this decision model/);
  await assert.rejects(startDecisionServer(), /A second one was not started/);
  const after = decisionServerState();
  assert.deepEqual([after.error, after.errorFile], [NOT_REPLACED, first]);
  h.exit(h.children[1]);
  assert.equal(decisionServerState().error, null);
});

test("Run right after a Stop that reached a start begins a new start: a start that is ending is not joined", llamaOnly, async () => {
  const h = setup(), [file] = h.files;
  // While the model loads.
  h.ready = false; h.exitAfter = 20;
  let ending = startDecisionServer(file); ending.catch(() => {});
  await until(() => h.children.length === 1);
  let stopping = stopDecisionServer(), again = startDecisionServer(file);
  assert.notEqual(again, ending, "Run was handed the start that Stop had just ended");
  h.ready = true;
  assert.equal(await again, `http://127.0.0.1:${h.children[1].port}/v1`);
  await assert.rejects(ending, /The decision model was stopped while it was starting\./);
  assert.deepEqual(await stopping, { stopped: true });
  assert.deepEqual(h.children.map(child => child.alive), [false, true]); assert.equal(decisionServerState().error, null);
  // Before anything is spawned, while the engine is being set up.
  await stopDecisionServer();
  const engine = engineBeingSetUp();
  ending = startDecisionServer(file); ending.catch(() => {});
  await pause(20);
  stopping = stopDecisionServer(); again = startDecisionServer(file);
  assert.notEqual(again, ending);
  engine.ready();
  assert.equal(await again, `http://127.0.0.1:${h.children[2].port}/v1`);
  await assert.rejects(ending, /The decision model was stopped while it was starting\./);
  assert.deepEqual(await stopping, { stopped: false });
  assert.equal(h.children.length, 3); assert.deepEqual(alive(h), ["decision-1"]);
});

test("a Stop cancels the engine's setup when the start itself began it, and whoever else waited for that setup is told",
  { skip: llamaOnly.skip || (process.platform !== "win32" && "the engine is set up automatically on Windows only") }, async () => {
    const h = setup();
    process.env.LLAMA_SERVER_EXE = join(temp.path, "engine-not-installed", "llama-server.exe");
    // The setup's first step asks the NVIDIA driver for its version. Here that question waits until it is cancelled:
    // nothing is run and nothing is downloaded.
    const asked = [];
    mock.method(childProcess, "execFile", (exe, _args, options, done) => {
      asked.push(exe);
      options.signal.addEventListener("abort", () => done(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }), "", ""), { once: true });
    });
    syncBuiltinESMExports();
    const starting = startDecisionServer(h.files[0]); starting.catch(() => {});
    await until(() => asked.length === 1);
    assert.deepEqual(asked, ["nvidia-smi"]); assert.equal(nativeRuntimeStatus().install.phase, "checking");
    assert.equal(decisionRow(h.files[0], decisionServerState(), "", "").control, "starting");
    // Set up llama.cpp, pressed meanwhile, waits for the same setup.
    const other = ensureLlamaRuntime(); other.catch(() => {});
    assert.deepEqual(await stopDecisionServer(), { stopped: false });
    await assert.rejects(starting, { message: "The decision model was stopped while it was starting." });
    await assert.rejects(other);
    assert.deepEqual([nativeRuntimeStatus().install.phase, nativeRuntimeStatus().install.error], ["cancelled", "Runtime setup cancelled."]);
    assert.equal(asked.length, 1); assert.equal(h.children.length, 0); assert.equal(ownedPid(), null);
  });

test("the idle stop of a server that does not end keeps it, and a later tick tries again", llamaOnly, async () => {
  const h = setup();
  keepDecisionServer();
  await startDecisionServer();
  h.autoExit = false;
  keepDecisionServer(Date.now() + 11 * 60_000); await pause(150);
  assert.equal(decisionServerState().running, true, "it was not ended, so it is not said to have stopped");
  assert.equal(ownedPid(), h.children[0].pid); assert.deepEqual(h.kills, [h.children[0].pid]);
  h.autoExit = true;
  keepDecisionServer(Date.now() + 11 * 60_000); await pause(80);
  assert.equal(decisionServerState().running, false); assert.equal(ownedPid(), null);
  assert.deepEqual(h.kills, [h.children[0].pid, h.children[0].pid]); assert.equal(h.children.length, 1);
});

// A stop that fails while something else waits for it. What is said of a server that did not stop is kept apart from
// why a start failed, and a Stop is answered with what is true.
const STOPPED = "The decision model was stopped while it was starting.";
/**
 * Stop pressed on the row of a server that ignores being told to end. It resolves once the stop has begun, which is
 * when the process was told, with the answer that is still on its way: the stop waits for the process's end for a
 * fifth of a second, and what is called meanwhile finds it under way.
 */
async function stopOfAServerThatIgnoresIt(h) {
  h.autoExit = false; process.env.LLAMA_STOP_TIMEOUT_MS = "200";
  const told = h.kills.length, answer = changeModels(post({ action: "decision_stop" }));
  await until(() => h.kills.length > told);
  return { answer };
}

for (const decisions of [1, 2]) {
  test(`a Stop that fails while a question of Jev's waits for it says so on the stopped model's row, and the question is given that server (${decisions} of ${decisions} models runs)`,
    llamaOnly, async () => {
      // With two models the second one runs: a question names no model, and the start it asks for is for the first.
      const h = setup({ decisions }), file = h.files.at(-1), others = h.files.slice(0, -1);
      const url = await startDecisionServer(file);
      const stop = await stopOfAServerThatIgnoresIt(h);
      // A run that is still active asks Jev. Nothing serves while the stop is under way: the question waits behind it.
      const question = managedJevAddress(3000);
      const refused = await stop.answer;
      assert.equal(refused.status, 409);
      const said = await refused.json();
      assert.equal(said.error, NOT_STOPPED);
      assert.deepEqual([said.decision.running, said.decision.starting, said.decision.file], [true, false, file],
        "Stop was answered while the start that waited behind it still counted as one");
      assert.deepEqual(answered(file, "decision_stop", refused, said).row, { control: "running", problem: NOT_STOPPED });
      for (const other of others) assert.deepEqual(decisionRow(other, said.decision, "", ""), { control: "idle", problem: "" });
      // The server did not stop, so it serves: the question is given it, as the next question would be.
      assert.equal(await question, url, "the question was refused beside a server that serves");
      // The row's next read says the same, for as long as that server is there.
      const state = await polled();
      assert.deepEqual(decisionRow(file, state, "", ""), { control: "running", problem: NOT_STOPPED }, "the reason of the Stop was replaced by that of the question's start");
      for (const other of others) assert.deepEqual(decisionRow(other, state, "", ""), { control: "idle", problem: "" }, "a row nobody pressed says why a start was refused");
      // No start failed: the question's was given the server. So the state says one thing, of the server that serves.
      assert.deepEqual([state.file, state.stopError, state.error, state.errorFile], [file, NOT_STOPPED, null, null]);
      assert.equal(h.children.length, 1, "nothing was started beside it"); assert.equal(ownedPid(), h.children[0].pid);
      // It ends with the server, in the state too: a later process must not inherit it with a process id used again.
      h.exit(h.children[0]);
      assert.deepEqual(decisionRow(file, await polled(), "", ""), { control: "idle", problem: "" });
      assert.equal(globalThis.sparkDecisionServer.unstopped, undefined);
    });
}

test("a Stop that fails while Run of another decision model waits for it: each row says its own, and neither reason takes the other's place", llamaOnly, async () => {
  const h = setup({ decisions: 2 }), [first, second] = h.files;
  await startDecisionServer(first);
  const pressed = await stopOfAServerThatIgnoresIt(h);
  // The second model's row offers Run while the first shows Stopping…
  assert.equal(decisionRow(second, await polled(), "", "").control, "idle");
  const running = changeModels(post({ action: "decision_start", file: second }));
  const [stop, run] = [await pressed.answer, await running];
  assert.deepEqual([stop.status, run.status], [409, 409]);
  const stopSaid = await stop.json(), runSaid = await run.json();
  assert.deepEqual([stopSaid.error, runSaid.error], [NOT_STOPPED, NOT_REPLACED]);
  // Both answers bring the same state. The server's row says that it did not stop, under Running and Stop; the row
  // of the model that was to run says that it was not started, under Run.
  for (const said of [stopSaid, runSaid, { decision: await polled() }]) {
    assert.deepEqual(decisionRow(first, said.decision, "", ""), { control: "running", problem: NOT_STOPPED }, "the stopped model's row lost the reason of its Stop");
    assert.deepEqual(decisionRow(second, said.decision, "", ""), { control: "idle", problem: NOT_REPLACED });
  }
  let state = await polled();
  assert.deepEqual([state.running, state.file, state.stopError, state.error, state.errorFile], [true, first, NOT_STOPPED, NOT_REPLACED, second]);
  // Run on the second row once more tells the server to end again, as the start's own first step, and is refused
  // again. That is the start's to say, on its row: what the Stop left on the server's row stands.
  const again = await changeModels(post({ action: "decision_start", file: second }));
  assert.equal(again.status, 409);
  state = (await again.json()).decision;
  assert.deepEqual(decisionRow(first, state, "", ""), { control: "running", problem: NOT_STOPPED }, "a Run of another model ended what the Stop had said of the server");
  assert.deepEqual(decisionRow(second, state, "", ""), { control: "idle", problem: NOT_REPLACED });
  assert.equal(h.children.length, 1);
  // Both are about that server, and both go when it has ended.
  h.exit(h.children[0]);
  state = await polled();
  assert.deepEqual([state.stopError, state.error, state.errorFile], [null, null, null]);
  assert.deepEqual([decisionRow(first, state, "", ""), decisionRow(second, state, "", "")], [{ control: "idle", problem: "" }, { control: "idle", problem: "" }]);
});

test("a Stop asked for while Run of another model already waits for the server's end, which does not come: the server's row says that it did not stop", llamaOnly, async () => {
  const h = setup({ decisions: 2 }), [first, second] = h.files;
  await startDecisionServer(first);
  h.autoExit = false; process.env.LLAMA_STOP_TIMEOUT_MS = "200";
  // Run of the second model tells the first server to end and waits. That stop is the start's own first step.
  const running = changeModels(post({ action: "decision_start", file: second }));
  await until(() => h.kills.length === 1);
  // A Stop through the route joins it. A stop also ends the start under way, which is the second model's.
  const stop = await changeModels(post({ action: "decision_stop" })), stopSaid = await stop.json();
  assert.equal(stop.status, 409); assert.equal(stopSaid.error, NOT_STOPPED);
  assert.deepEqual(decisionRow(first, stopSaid.decision, "", ""), { control: "running", problem: NOT_STOPPED }, "the server runs and its row offers Run, or says nothing of the Stop");
  assert.deepEqual(decisionRow(second, stopSaid.decision, "", ""), { control: "idle", problem: STOPPED });
  const run = await running;
  assert.equal(run.status, 409); assert.equal((await run.json()).error, STOPPED);
  assert.equal(h.children.length, 1);
  h.exit(h.children[0]);
});

test("the idle stop, or a Stop, that fails while the same model is asked for: the request is given the server that is still there, and its row says that it did not stop", llamaOnly, async () => {
  const h = setup(), [file] = h.files;
  keepDecisionServer();
  const url = await startDecisionServer(file);
  h.autoExit = false; process.env.LLAMA_STOP_TIMEOUT_MS = "200";
  // Ten minutes without a question: the tick stops the server, which nobody pressed. A question comes meanwhile.
  keepDecisionServer(Date.now() + 11 * 60_000);
  await until(() => h.kills.length === 1);
  assert.equal(await managedJevAddress(3000), url, "the question was refused beside a server that serves");
  assert.deepEqual(decisionRow(file, await polled(), "", ""), { control: "running", problem: NOT_STOPPED },
    "the row is running and says that a second one was not started");
  // Stop on the row, and a Run of that model through the route while the stop waits: the model runs, so Run is answered with it.
  const pressed = await stopOfAServerThatIgnoresIt(h);
  const run = await changeModels(post({ action: "decision_start", file })), ran = await run.json();
  assert.equal(run.status, 200, `Run of a model that runs was refused: ${ran.error}`);
  assert.deepEqual(decisionRow(file, ran.decision, "", ""), { control: "running", problem: NOT_STOPPED });
  const stop = await pressed.answer;
  assert.equal(stop.status, 409);
  assert.deepEqual(answered(file, "decision_stop", stop, await stop.json()).row, { control: "running", problem: NOT_STOPPED });
  assert.equal(h.children.length, 1, "nothing was started beside it");
  h.exit(h.children[0]);
});

test("a Stop that worked is answered when the server has ended, not when the start that waited behind it has", llamaOnly, async () => {
  const h = setup(), [file] = h.files;
  await startDecisionServer(file);
  h.exitAfter = 20;
  const pressing = changeModels(post({ action: "decision_stop" }));
  await until(() => h.kills.length === 1);
  // The question's start goes on once the server has ended, and its model then takes its time to load.
  h.ready = false;
  const question = managedJevAddress(3000);
  const stopped = await pressing;
  assert.equal(stopped.status, 200);
  const said = await stopped.json();
  assert.deepEqual([said.decision.running, said.decision.starting, said.decision.error], [false, true, null]);
  assert.deepEqual(decisionRow(file, said.decision, "", ""), { control: "starting", problem: "" });
  h.ready = true;
  assert.equal(await question, `http://127.0.0.1:${h.children[1].port}/v1`);
  assert.deepEqual(h.children.map(child => child.alive), [false, true]);
});

test("a start that waited for a Stop which failed takes the stop's word: it does not go on when the process ends in the moment after", llamaOnly, async () => {
  const h = setup(), [file] = h.files;
  await startDecisionServer(file);
  const [child] = h.children;
  const stop = await stopOfAServerThatIgnoresIt(h);
  // The process is gone in the moment after the stop gave up on it, before anything else has looked. Its exit is not
  // known yet. A server started now would take its time to load.
  globalThis.sparkDecisionServer.stopping.catch(() => { child.alive = false; });
  h.ready = false;
  const question = managedJevAddress(3000);
  const refused = await stop.answer;
  assert.equal(refused.status, 409); assert.equal((await refused.json()).error, NOT_STOPPED);
  assert.equal(await question, "", "the question's start went on after a stop that had said the server did not end");
  assert.equal(h.children.length, 1, "a server was started after a stop that had said the one before it did not end");
  // Once the exit is known nothing is left of it, and a question starts the model anew.
  child.emit("exit", null, null);
  const state = await polled();
  assert.deepEqual([state.running, state.error, state.stopError], [false, null, null]); assert.equal(ownedPid(), null);
  h.ready = true;
  assert.equal(await managedJevAddress(3000), `http://127.0.0.1:${h.children[1].port}/v1`);
});

// One start, several who asked for it. A question names no model and Run names one; both may wait for the same
// start, and each is answered by what it asked for.
for (const stopper of ["a Stop", "the idle stop"]) {
  test(`${stopper} that fails while a question waits for it and Run is pressed on another model's row: the question is given the server that is still there, and Run is told on its own row that nothing was started`,
    llamaOnly, async () => {
      const h = setup({ decisions: 2 }), [first, second] = h.files;
      // The second model runs. The tick's warm start finds it running, so the next tick is the one that stops it.
      const url = await startDecisionServer(second);
      keepDecisionServer();
      let stop;
      if (stopper === "a Stop") stop = (await stopOfAServerThatIgnoresIt(h)).answer;
      else {
        h.autoExit = false; process.env.LLAMA_STOP_TIMEOUT_MS = "200";
        keepDecisionServer(Date.now() + 11 * 60_000);
        await until(() => h.kills.length === 1);
      }
      // A run that is still active asks Jev. Its start names no model, so it is for the first one in the list.
      const question = managedJevAddress(3000);
      // The first model's row offers Run while the second shows Stopping…, and Run is pressed: it joins that start.
      let state = await polled();
      assert.deepEqual([decisionRow(first, state, "", "").control, decisionRow(second, state, "", "").control], ["idle", "stopping"]);
      const joined = startDecisionServer(first).then(value => ({ value }), error => ({ error: error.message }));
      const run = await changeModels(post({ action: "decision_start", file: first })), ran = await run.json();
      assert.equal(run.status, 409, "Run of the first model was answered as done, and nothing of that model runs");
      assert.equal(ran.error, NOT_REPLACED);
      assert.deepEqual(await joined, { error: NOT_REPLACED }, "a start of the first model was answered with the address of the second model's server");
      assert.deepEqual(answered(first, "decision_start", run, ran).row, { control: "idle", problem: NOT_REPLACED }, "the row that was pressed says nothing of its Run");
      assert.deepEqual(decisionRow(second, ran.decision, "", ""), { control: "running", problem: NOT_STOPPED });
      // The question named no model. The server that did not stop serves, and the question is given it all the same.
      assert.equal(await question, url, "the question was refused with the Run that had joined its start");
      if (stop) {
        const refused = await stop, said = await refused.json();
        assert.equal(refused.status, 409); assert.equal(said.error, NOT_STOPPED);
        assert.deepEqual(answered(second, "decision_stop", refused, said).row, { control: "running", problem: NOT_STOPPED });
        assert.deepEqual(decisionRow(first, said.decision, "", ""), { control: "idle", problem: NOT_REPLACED });
      }
      // The rows' next read says the same of both, and nothing was started.
      state = await polled();
      assert.deepEqual([state.running, state.starting, state.file, state.url], [true, false, second, url]);
      assert.deepEqual([state.stopError, state.error, state.errorFile], [NOT_STOPPED, NOT_REPLACED, first]);
      assert.deepEqual(decisionRow(first, state, "", ""), { control: "idle", problem: NOT_REPLACED });
      assert.deepEqual(decisionRow(second, state, "", ""), { control: "running", problem: NOT_STOPPED });
      assert.equal(h.children.length, 1, "nothing was started beside it"); assert.equal(ownedPid(), h.children[0].pid);
      // Both notes are about that server and go when it has ended. Run of the first model then starts it.
      h.exit(h.children[0]);
      state = await polled();
      assert.deepEqual([decisionRow(first, state, "", ""), decisionRow(second, state, "", "")], [{ control: "idle", problem: "" }, { control: "idle", problem: "" }]);
      h.autoExit = true;
      assert.equal(await startDecisionServer(first), `http://127.0.0.1:${h.children[1].port}/v1`);
      assert.deepEqual(alive(h), ["decision-1"]);
    });
}

test("a question that joins the start a Run of another model began behind a Stop that fails is given the server that is still there, and Run is refused", llamaOnly, async () => {
  const h = setup({ decisions: 2 }), [first, second] = h.files;
  const url = await startDecisionServer(second);
  const stop = await stopOfAServerThatIgnoresIt(h);
  // Run on the first row comes first this time, and the question joins the start it began.
  const run = startDecisionServer(first); run.catch(() => {});
  const question = managedJevAddress(3000);
  await assert.rejects(run, { message: NOT_REPLACED });
  assert.equal(await question, url, "the question was refused with the Run whose start it had joined");
  assert.equal((await stop.answer).status, 409);
  const state = await polled();
  assert.deepEqual(decisionRow(first, state, "", ""), { control: "idle", problem: NOT_REPLACED });
  assert.deepEqual(decisionRow(second, state, "", ""), { control: "running", problem: NOT_STOPPED });
  assert.equal(h.children.length, 1);
  h.exit(h.children[0]);
});

test("a question whose start a Run of another model took the place of behind a Stop that fails is given the server that is still there, and Run is refused", llamaOnly, async () => {
  const h = setup({ decisions: 2 }), [first, second] = h.files;
  // The first model runs this time, so the question's start is for the model whose server is being stopped.
  const url = await startDecisionServer(first);
  const stop = await stopOfAServerThatIgnoresIt(h);
  const question = managedJevAddress(3000);
  // Run on the second row is a start of another model: it ends the question's start and takes its place.
  const run = await changeModels(post({ action: "decision_start", file: second })), ran = await run.json();
  assert.equal(run.status, 409); assert.equal(ran.error, NOT_REPLACED);
  assert.equal(await question, url, "the question was told that its start was stopped, beside a server that serves");
  assert.equal((await stop.answer).status, 409);
  const state = await polled();
  assert.deepEqual(decisionRow(first, state, "", ""), { control: "running", problem: NOT_STOPPED });
  assert.deepEqual(decisionRow(second, state, "", ""), { control: "idle", problem: NOT_REPLACED });
  assert.equal(h.children.length, 1);
  // A Stop that works is another matter: the Run that took the start's place goes on, and the question is not carried over to it.
  h.autoExit = true; h.exitAfter = 20; process.env.LLAMA_STOP_TIMEOUT_MS = "2000";
  const stopping = stopDecisionServer(), later = managedJevAddress(3000);
  assert.equal(await startDecisionServer(second), `http://127.0.0.1:${h.children[1].port}/v1`);
  assert.equal(await later, ""); assert.deepEqual(await stopping, { stopped: true });
  assert.deepEqual(alive(h), ["decision-2"]);
});

test("Run of the model that is still running, which joined a question's start behind a Stop that fails, is given that server with the question", llamaOnly, async () => {
  const h = setup(), [file] = h.files;
  const url = await startDecisionServer(file);
  const stop = await stopOfAServerThatIgnoresIt(h);
  const question = managedJevAddress(3000);
  // The row shows Stopping… and offers no Run: only a direct request names the model here. It joins the question's start.
  const starting = globalThis.sparkDecisionServer.starting;
  const run = startDecisionServer(file);
  assert.equal(run, starting, "Run of the model that is being started is that start");
  assert.deepEqual([await run, await question], [url, url]);
  const refused = await stop.answer;
  assert.equal(refused.status, 409);
  const state = (await refused.json()).decision;
  assert.deepEqual([state.file, state.stopError, state.error, state.errorFile], [file, NOT_STOPPED, null, null]);
  assert.deepEqual(decisionRow(file, state, "", ""), { control: "running", problem: NOT_STOPPED });
  assert.equal(h.children.length, 1);
  h.exit(h.children[0]);
});

test("a question whose start was told to stop is not given the server that is still there: the app quits while a Stop that fails is under way", llamaOnly, async () => {
  const h = setup(), quit = globalThis.__sparkChatStopDecisionModel;
  await startDecisionServer();
  const stop = await stopOfAServerThatIgnoresIt(h);
  // A run that is winding down asks Jev while the Stop waits, and then the app quits. The quit's stop is the one
  // under way, and it ends the question's start; the server does not end, and serves as far as its state goes.
  const question = managedJevAddress(3000), quitting = quit();
  assert.equal((await stop.answer).status, 409);
  await quitting;
  assert.equal(await question, "", "the question was given a server of an app that is quitting");
  assert.equal(h.children.length, 1); assert.equal(ownedPid(), h.children[0].pid);
  h.exit(h.children[0]);
});

test("a start that named no model, failed and was waited for by nobody is no unhandled rejection", llamaOnly, async () => {
  const h = setup(), unhandled = [], noted = reason => { unhandled.push(String(reason?.message ?? reason)); };
  h.outputs = ["text"];
  process.on("unhandledRejection", noted);
  try {
    // As a caller would that drops the answer. Why the start failed is in the state.
    void startDecisionServer();
    await until(() => decisionServerState().error !== null);
    await pause(20);
    assert.match(decisionServerState().error, /does not serve this decision model/);
    assert.deepEqual(unhandled, []);
  } finally { process.off("unhandledRejection", noted); }
});

// What ggml writes when the GPU's driver refuses it (ggml_cuda_error, then ggml_abort): the error, the device and the
// statement in the server's log, with its prefix and colours, and last a bare line that says where it gave up. That
// last line is all the owner's log kept of the failed start of 2026-12-20; the lines above it are as the source of
// ggml-cuda.cu writes them, not taken from that failure.
const CUDA_GAVE_UP = "D:\\a\\llama.cpp\\llama.cpp\\ggml\\src\\ggml-cuda\\ggml-cuda.cu:115: CUDA error";
const cudaEnd = reason => [`\u001b[34m0.41.102.557\u001b[0m \u001b[31mE CUDA error: ${reason}\u001b[0m`,
  "\u001b[34m0.41.102.561\u001b[0m \u001b[31mE   current device: 0, in function alloc at D:\\a\\llama.cpp\\llama.cpp\\ggml\\src\\ggml-cuda\\ggml-cuda.cu:543\u001b[0m",
  "\u001b[34m0.41.102.563\u001b[0m \u001b[31mE   cudaMalloc((void **) &ptr, size)\u001b[0m", CUDA_GAVE_UP, ""].join("\n");

test("a start that the GPU's driver ended says why it ended, not where: a GPU without memory is named as that", llamaOnly, async () => {
  const h = setup();
  h.ready = false;
  const endsWith = text => { h.onSpawn = child => setTimeout(() => { child.stderr.emit("data", text); h.exit(child); }, 5); };
  endsWith(cudaEnd("out of memory"));
  await assert.rejects(startDecisionServer(), error => {
    assert.equal(error.message, "The GPU ran out of memory while the decision model was starting (CUDA error: out of memory). "
      + "Unload the chat model or close another program that uses the GPU, then run the decision model again.");
    return true;
  });
  assert.doesNotMatch(decisionServerState().error, /ggml-cuda\.cu|\u001b|0\.41\.102/, "neither the place, the colours nor the log's clock");
  // Another error of the driver is passed on by its name, in the sentence a failed start always had.
  endsWith(cudaEnd("unspecified launch failure"));
  await assert.rejects(startDecisionServer(), /could not start the decision model \(CUDA error: unspecified launch failure\)\. It needs llama\.cpp b13335/);
  // When the line that names the error is no longer among what was kept of the output, the last line stands, as before.
  endsWith(`${CUDA_GAVE_UP}\n`);
  await assert.rejects(startDecisionServer(), /could not start the decision model \(D:\\a\\llama\.cpp[^)]*ggml-cuda\.cu:115: CUDA error\)/);
});

test("after a start that failed a question begins no new one for a while; Run does, and so does a question once the while is over", llamaOnly, async () => {
  const h = setup();
  process.env.JEV_LOCAL_RETRY_MS = "150";
  // An engine that does not serve the model: the first question's start spawns a server, which is ended.
  h.outputs = ["text"];
  assert.equal(await managedJevAddress(1000), "");
  assert.equal(h.children.length, 1);
  // A task asks Jev every few seconds. Until 2026-12-20 each of these questions spawned a server again.
  assert.equal(await managedJevAddress(1000), ""); assert.equal(await managedJevAddress(1000), "");
  assert.equal(h.children.length, 1, "no second start for the questions that follow a failed one");
  assert.match(decisionServerState().error, /does not serve this decision model/, "the row still says why the start failed");
  // Run is the user's word and starts the model at once; when that works, the wait is over for the questions too.
  h.outputs = ["decisions"];
  const url = await startDecisionServer(h.files[0]);
  assert.equal(h.children.length, 2); assert.equal(await managedJevAddress(1000), url);
  // A Run that fails begins the wait again, and when it is over the next question starts the model.
  await stopDecisionServer(); h.outputs = ["text"];
  await assert.rejects(startDecisionServer(h.files[0]), /does not serve this decision model/);
  assert.equal(await managedJevAddress(1000), ""); assert.equal(h.children.length, 3);
  await pause(200); h.outputs = ["decisions"];
  assert.match(await managedJevAddress(1000), /^http:\/\/127\.0\.0\.1:\d+\/v1$/); assert.equal(h.children.length, 4);
});

test("a start that was stopped did not fail: the next question starts the model at once", llamaOnly, async () => {
  const h = setup();
  h.ready = false;
  const starting = startDecisionServer();
  await until(() => h.children.length === 1);
  await stopDecisionServer();
  await assert.rejects(starting, /stopped while it was starting/);
  h.ready = true;
  assert.match(await managedJevAddress(1000), /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.equal(h.children.length, 2);
});
