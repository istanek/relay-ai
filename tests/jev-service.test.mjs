import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { jevAnswers, tempWorkspace, useProvider, buildReviewScenario } from "./helpers.mjs";
import * as db from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { harnessSettings } from "../lib/storage/harnessSettings.ts";
import { jevRequestTarget, jevService, jevServiceSettings, LOCAL_LABEL } from "../lib/review/jevService.ts";
import { jevRunInstruction, jevRunState } from "../lib/review/jevRunContext.ts";
import { judgeStart, reviewAnswer } from "../lib/review/typesafe.ts";
import { POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  db.closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/** What llama-server b12144 answered at /v1/systemone for NVIDIA Nemotron 3.5 Decision 8B (decision type vllm-d3), 2026-12-15. */
const LLAMA_CPP_ANSWER = { model: "nemotron-decision-8b", answers: {
  route: { type: "choice", choice: "billing", probabilities: { billing: 0.9989757351744717, shipping: 0.00045377008347113884, technical: 0.0005704947420570746 }, confidence: 0.9920100521945736 },
  angry: { type: "noul", noul: 0.9988361824570359 } }, usage: { input_tokens: 597, output_tokens: 0 } };

/** A local decision server: records each request with its headers and answers like llama-server. */
async function decisionServer(answer = body => ({ ...jevAnswers(body, {}, "nemotron-decision-8b"), usage: { input_tokens: 100, output_tokens: 0 } })) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let text = ""; request.setEncoding("utf8");
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text || "{}");
    requests.push({ url: request.url, headers: request.headers, body });
    response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(answer(body)));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

function setup(settings) {
  const temp = tempWorkspace(); cleanups.push(() => { db.closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:9/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  // A TypeSafe key in the environment must never reach a local service.
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "typesafe-key-never-sent-locally", TYPESAFE_BASE_URL: "https://typesafe.example/v1" });
  db.setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, ...settings }));
  return temp;
}

test("TypeSafe stays the default service, with its key, model pin and the rules it always had", () => {
  setup({});
  const settings = harnessSettings();
  assert.equal(settings.jevService, "typesafe"); assert.equal(settings.jevLocalUrl, "");
  assert.deepEqual(jevService(settings), { kind: "typesafe", missing: null, model: "jev-1.13.0", label: "jev-1.13.0" });
  const target = jevRequestTarget(settings);
  assert.equal(target.endpoint.href, "https://typesafe.example/v1/systemone");
  assert.deepEqual(target.headers, { authorization: "Bearer typesafe-key-never-sent-locally", "content-type": "application/json" });
  process.env.TYPESAFE_BASE_URL = "http://typesafe.example/v1";
  assert.throws(() => jevRequestTarget(settings), /TypeSafe requires HTTPS outside localhost\./);
  process.env.TYPESAFE_API_KEY = " ";
  assert.equal(jevService(settings).missing, "api_key_missing");
  assert.throws(() => jevRequestTarget(settings), /TypeSafe API key is not configured\./);
});

test("a local service gets no key and no model pin, and only an address on this computer", () => {
  setup({ jevService: "local", jevLocalUrl: "http://127.0.0.1:8091/v1/" });
  const settings = harnessSettings();
  assert.deepEqual(jevService(settings), { kind: "local", missing: null, label: LOCAL_LABEL });
  assert.deepEqual(jevRequestTarget(settings), { endpoint: new URL("http://127.0.0.1:8091/v1/systemone"), headers: { "content-type": "application/json" } });
  assert.throws(() => jevRequestTarget({ ...settings, jevLocalUrl: "http://192.168.1.20:8091/v1" }), /on this computer/);
  assert.equal(jevService({ ...settings, jevLocalUrl: "  " }).missing, null, "TypeSafe, whose key is set, answers for it");
  delete process.env.TYPESAFE_API_KEY;
  assert.equal(jevService({ ...settings, jevLocalUrl: "  " }).missing, "local_service_missing");
  assert.throws(() => jevRequestTarget({ ...settings, jevLocalUrl: "" }), /local service is not set/);
});

test("the settings form keeps what an older client leaves out and accepts only a local http address", () => {
  setup({ jevService: "local", jevLocalUrl: "http://127.0.0.1:8091/v1" });
  const saved = harnessSettings();
  assert.deepEqual(jevServiceSettings({}, saved), { jevService: "local", jevLocalUrl: "http://127.0.0.1:8091/v1" });
  assert.deepEqual(jevServiceSettings({ jevService: "typesafe" }, saved), { jevService: "typesafe", jevLocalUrl: "http://127.0.0.1:8091/v1" });
  assert.deepEqual(jevServiceSettings({ jevLocalUrl: " http://localhost:9000/v1/ " }, saved), { jevService: "local", jevLocalUrl: "http://localhost:9000/v1" });
  assert.deepEqual(jevServiceSettings({ jevLocalUrl: "" }, saved), { jevService: "local", jevLocalUrl: "" });
  for (const bad of ["http://10.0.0.5:8091/v1", "ftp://127.0.0.1/v1", "http://user:pw@127.0.0.1:8091/v1", "http://127.0.0.1:8091/v1?key=x", "not a url"]) {
    assert.throws(() => jevServiceSettings({ jevLocalUrl: bad }, saved), /local service/, bad);
  }
  assert.throws(() => jevServiceSettings({ jevService: "cloud" }, saved), /Choose which service answers Jev/);
});

test("Settings saves a local service without a TypeSafe key, and asks for its address instead", async () => {
  setup({});
  delete process.env.TYPESAFE_API_KEY;
  const save = async body => {
    const request = await withSettingsRevision(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const response = await settingsRoutePost(request);
    return { status: response.status, body: await response.json() };
  };
  const base = { ...harnessSettings(), maxOutputTokens: 512, typeSafeEnabled: true };
  assert.match((await save({ ...base, jevService: "typesafe" })).body.error, /Enter the TypeSafe API key before enabling Jev/);
  assert.match((await save({ ...base, jevService: "local", jevLocalUrl: "" })).body.error, /Enter the address of Jev's local service/);
  assert.match((await save({ ...base, jevService: "local", jevLocalUrl: "http://10.1.2.3:8091/v1" })).body.error, /on this computer/);
  assert.equal((await save({ ...base, jevService: "local", jevLocalUrl: "http://127.0.0.1:8091/v1/" })).status, 200);
  assert.deepEqual([harnessSettings().jevService, harnessSettings().jevLocalUrl], ["local", "http://127.0.0.1:8091/v1"]);
  const { jevService: _a, jevLocalUrl: _b, ...older } = { ...harnessSettings(), maxOutputTokens: 512 };
  assert.equal((await save(older)).status, 200);
  assert.equal(harnessSettings().jevService, "local", "an older client keeps the saved service");
});

test("run facts name a missing local address, not a missing key", () => {
  setup({ jevService: "local", jevLocalUrl: "" });
  delete process.env.TYPESAFE_API_KEY;
  const conversation = db.createConversation("Local Jev"), entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
  assert.deepEqual(jevRunState(entry.run.id).finalAnswerReview, { status: "unavailable", reason: "local_service_missing" });
  assert.equal(jevRunInstruction(entry.run.id), "Jev final review: unavailable (local service not set).");
  process.env.TYPESAFE_API_KEY = "typesafe-key";
  assert.equal(jevService(harnessSettings()).missing, null, "with a TypeSafe key, TypeSafe answers for a local service without an address");
  db.setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true }));
  process.env.TYPESAFE_API_KEY = "";
  assert.equal(jevRunInstruction(entry.run.id), "Jev final review: unavailable (API key missing).", "TypeSafe's sentence is unchanged");
});

test("a start judgment from llama-server is read like TypeSafe's, without the key or a model pin", async () => {
  const server = await decisionServer(() => LLAMA_CPP_ANSWER);
  setup({ jevService: "local", jevLocalUrl: server.url });
  const answers = await judgeStart({ purpose: "start_task_route", request: "I was charged twice for my order and nobody replied.", questions: {
    route: { type: "choice", instructions: "Which team should handle this?", criteria: { billing: "Payments", shipping: "Delivery", technical: "The app" } },
    angry: { type: "noul", instructions: "Is the customer angry?", criteria: { true: "Angry.", false: "Not angry." } } } });
  assert.deepEqual(answers, { route: { kind: "choice", value: "billing", confidence: LLAMA_CPP_ANSWER.answers.route.confidence, probabilities: LLAMA_CPP_ANSWER.answers.route.probabilities },
    angry: { kind: "noul", value: LLAMA_CPP_ANSWER.answers.angry.noul } });
  assert.equal(server.requests.length, 1);
  const [sent] = server.requests;
  assert.equal(sent.url, "/v1/systemone");
  assert.equal(sent.headers.authorization, undefined, "the TypeSafe key is not sent to a local service");
  assert.ok(!("model" in sent.body), "a local server serves the model it loaded; no version is pinned");
  assert.ok(!JSON.stringify(sent).includes("typesafe-key-never-sent-locally"));
});

test("a final review from a local service records the model that answered, without a version advisory", async () => {
  const server = await decisionServer();
  const temp = setup({ jevService: "local", jevLocalUrl: server.url });
  const { conv, entry } = buildReviewScenario({ db, beginRun }, { id: "local-review", request: "Report the build result.",
    tools: [{ name: "run_command", args: { command: "npm run build" }, result: { exitCode: 0, stdout: "Build finished." } }],
    answer: "The build finished without errors." }, temp.path);
  cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const review = await reviewAnswer(conv.id, entry.run.id, "The build finished without errors.");
  assert.notEqual(review.status, "unavailable", review.detail);
  assert.equal(review.model, "nemotron-decision-8b");
  assert.ok(!/instead of the configured|did not answer/.test(review.advisory ?? ""));
  const [sent] = server.requests;
  assert.equal(sent.headers.authorization, undefined); assert.ok(!("model" in sent.body));
});

test("Continue reviews the original request and user amendments, excluding the app's Continue instruction", async () => {
  const server = await decisionServer();
  const temp = setup({ jevService: "local", jevLocalUrl: server.url });
  const conv = db.createConversation("Review on Continue", "spark");
  const first = beginRun(conv.id, temp.path, "test", "fixture");
  db.addMessage(conv.id, "user", "Compare both libraries and include licensing.", { runId: first.run.id });
  db.finishRun(first.run.id, "needs_review"); first.dispose();
  const next = beginRun(conv.id, temp.path, "test", "fixture", undefined, { resume: true });
  cleanups.push(() => { db.finishRun(next.run.id, "stopped"); next.dispose(); });
  const { CONTINUE_PROMPT } = await import("../lib/agent/continuePrompt.ts");
  db.addMessage(conv.id, "user", CONTINUE_PROMPT, { runId: next.run.id });
  db.addMessage(conv.id, "user", "Also compare speed.", { runId: next.run.id });
  await reviewAnswer(conv.id, next.run.id, "Both are fast.");
  const { state, questions } = server.requests.at(-1).body;
  assert.match(state.user_request, /include licensing[\s\S]*compare speed/);
  assert.ok(!state.user_request.includes(CONTINUE_PROMPT));
  assert.match(questions.addresses_request.instructions, /every explicit outcome/);
});

function downScenario() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const { conv, entry } = buildReviewScenario({ db, beginRun }, { id: "local-down", request: "Say hello.", tools: [], answer: "Hello." }, temp.path);
  cleanups.push(() => { db.finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { conv, entry };
}

test("when the local service does not answer, TypeSafe reviews the same masked request with its key and pinned model", async () => {
  const typeSafe = await decisionServer(body => ({ ...jevAnswers(body, {}, "jev-1.13.0"), usage: { input_tokens: 50, output_tokens: 1 } }));
  setup({ jevService: "local", jevLocalUrl: "http://127.0.0.1:9/v1" });
  process.env.TYPESAFE_BASE_URL = typeSafe.url;
  const { conv, entry } = downScenario();
  const review = await reviewAnswer(conv.id, entry.run.id, "Hello.");
  assert.notEqual(review.status, "unavailable", review.detail);
  assert.equal(review.model, "jev-1.13.0");
  assert.match(review.advisory ?? "", /service on this computer did not answer, so TypeSafe reviewed this answer/);
  assert.equal(typeSafe.requests.length, 1);
  const [sent] = typeSafe.requests;
  assert.equal(sent.headers.authorization, "Bearer typesafe-key-never-sent-locally");
  assert.equal(sent.body.model, "jev-1.13.0");
  const answers = await judgeStart({ purpose: "start_task_route", request: "Route this.", questions: {
    angry: { type: "noul", instructions: "Is the customer angry?", criteria: { true: "Angry.", false: "Not angry." } } } });
  assert.equal(answers?.angry.kind, "noul", "a start judgment is handed on the same way");
});

test("without a TypeSafe key, a local service that does not answer leaves Jev unavailable", async () => {
  setup({ jevService: "local", jevLocalUrl: "http://127.0.0.1:9/v1" });
  delete process.env.TYPESAFE_API_KEY;
  const { conv, entry } = downScenario();
  const review = await reviewAnswer(conv.id, entry.run.id, "Hello.");
  assert.equal(review.status, "unavailable");
  assert.equal(review.model, LOCAL_LABEL);
});

test("a stopped run is not handed on to TypeSafe", async () => {
  const typeSafe = await decisionServer();
  setup({ jevService: "local", jevLocalUrl: "http://127.0.0.1:9/v1" });
  process.env.TYPESAFE_BASE_URL = typeSafe.url;
  const { conv, entry } = downScenario();
  const stop = new AbortController(); stop.abort();
  await assert.rejects(reviewAnswer(conv.id, entry.run.id, "Hello.", stop.signal));
  assert.equal(typeSafe.requests.length, 0);
});
