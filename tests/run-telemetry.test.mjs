import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, setSetting } from "../lib/storage/db.ts";
import { diagnosticsReport } from "../lib/agent/diagnostics.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { scrub } from "../lib/platform/log.ts";
import { interruptStep, queueMessage } from "../lib/agent/steering.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { newSpeedLedger, recordRound } from "../lib/agent/runTelemetry.ts";
import { markBudget, markDispatch, markEnd, markHeaders, markToken, newTurnTelemetry, readLlamaTimings, turnLogFields } from "../lib/models/turnTelemetry.ts";
import { THINKING_BUDGET } from "../lib/models/reasoning.ts";
import { LAGUNA_TEMPLATE } from "./fixtures/chat-templates.mjs";

/**
 * The speed telemetry end to end: a llama.cpp-like server (chat template in
 * /props, a usage chunk with timings after every reply), real runs through
 * executeRun, and the JSON lines they leave in the app log.
 */
const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering; delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const PROMPT = "Count the purple giraffes in the garden", ANSWER = "Green elephants dance at noon", THINKING = "Pondering the orange walrus";

/** Streams one llama.cpp reply: deltas, the finish chunk, then usage + timings on a chunk without choices. thoughts: thinking
 * streamed one delta per token, as llama-server mostly does. */
function stream(response, { content = "", thinking = "", thoughts = [], calls = [], finish = calls.length ? "tool_calls" : "stop", prompt = 12000, cached = 0 } = {}) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = value => response.write(`data: ${JSON.stringify({ model: "qwen", system_fingerprint: "b6123-8a1f2c3", ...value })}\n\n`);
  if (thinking) send({ choices: [{ delta: { reasoning_content: thinking } }] });
  for (const thought of thoughts) send({ choices: [{ delta: { reasoning_content: thought } }] });
  if (content) send({ choices: [{ delta: { content } }] });
  calls.forEach((call, index) => send({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] }));
  send({ choices: [{ delta: {}, finish_reason: finish }] });
  const output = Math.max(1, Math.ceil((content.length + thinking.length) / 4));
  send({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: output, total_tokens: prompt + output, prompt_tokens_details: { cached_tokens: cached } },
    timings: { cache_n: cached, prompt_n: prompt - cached, prompt_ms: (prompt - cached) / 2, predicted_n: output, predicted_ms: output * 12 } });
  response.end("data: [DONE]\n\n");
}

async function setup(handler, { nCtx = 32768, env = {}, props = {} } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  const server = await fakeProvider(async (body, response, _count, request) => {
    if (request.url === "/props") return response.end(JSON.stringify({ chat_template: "fixture", default_generation_settings: { n_ctx: nCtx }, ...props }));
    // Discovery asks a template that renders reasoning whether it keeps it (lib/models/modelContext.ts); not a model request.
    if (request.url === "/apply-template") return response.end(JSON.stringify({ prompt: "" }));
    if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [] }));
    bodies.push(body);
    await handler(body, response, bodies.length);
  }, { metadata: true });
  cleanups.push(() => server.close());
  const logs = join(temp.path, "logs");
  useProvider(server.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_LOG_DIR: logs, SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  delete process.env.SPARK_LOG_LEVEL;
  const raw = () => existsSync(join(logs, "spark-chat.log")) ? readFileSync(join(logs, "spark-chat.log"), "utf8") : "";
  const lines = () => raw().split("\n").filter(Boolean);
  const events = (event, runId) => lines().map(line => JSON.parse(line)).filter(row => row.event === event && (!runId || row.runId === runId));
  return { root: temp.path, bodies, raw, lines, events };
}
function start(root, { bot, model = "test-model", text = PROMPT } = {}) {
  const conversation = createConversation("Telemetry fixture", bot);
  const entry = beginRun(conversation.id, root, "test", model);
  addMessage(conversation.id, "user", text, { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return entry;
}
const speedOf = runId => JSON.parse(getRun(runId).stats).speed;

test("a run logs one capacity line and one round line per request, numbers and ids only, each under 650 bytes", async () => {
  const fixture = await setup((_body, response, count) => count === 1
    ? stream(response, { thinking: THINKING, calls: [{ name: "list_files", args: {} }], prompt: 241880, cached: 0 })
    : stream(response, { thinking: THINKING, content: ANSWER, prompt: 247880, cached: 240950 }));
  const entry = start(fixture.root, { model: "Qwen3-Coder-Next-UD-Q3_K_XL" });
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const runId = entry.run.id, capacity = fixture.events("run.capacity", runId), rounds = fixture.events("run.round", runId);
  assert.equal(capacity.length, 1);
  assert.equal(capacity[0].ctx, 32768); assert.equal(capacity[0].ctxSource, "setting"); assert.equal(capacity[0].endpoint, "test"); assert.equal(capacity[0].model, "Qwen3-Coder-Next-UD-Q3_K_XL");
  assert.equal(capacity[0].outputCeiling, 512); assert.equal(capacity[0].outputSetting, 512); assert.equal(capacity[0].thinking, true); assert.equal(typeof capacity[0].discoveryMs, "number");
  assert.equal(rounds.length, fixture.bodies.length, "One run.round per model request.");
  assert.deepEqual(rounds.map(row => row.kind), ["tool", "answer"]);
  assert.deepEqual(rounds.map(row => row.round), [0, 1]);
  for (const row of rounds) {
    assert.equal(row.src, "llama.cpp"); assert.equal(row.ctx, 32768); assert.equal(row.maxTokens, fixture.bodies[row.round].max_tokens);
    assert.equal(typeof row.prepareMs, "number"); assert.equal(typeof row.streamMs, "number"); assert.equal(typeof row.wireChars, "number"); assert.ok(row.sysChars > 0);
  }
  assert.equal(rounds[0].prefixChars, undefined, "The first request has nothing to repeat.");
  assert.ok(rounds[1].prefixChars > 0 && rounds[1].prefixChars < rounds[1].wireChars);
  assert.equal(rounds[0].build, "b6123-8a1f2c3", "The build is named once, on its first sighting."); assert.equal(rounds[1].build, undefined);
  assert.deepEqual([rounds[1].promptTokens, rounds[1].cachedTokens, rounds[1].prefillTokens], [247880, 240950, 6930]);
  assert.equal(rounds[0].calls, 1); assert.equal(rounds[0].finish, "tool_calls"); assert.equal(rounds[1].textChars, ANSWER.length); assert.equal(rounds[1].thinkChars, THINKING.length);
  assert.equal(rounds[0].names, "list_files"); assert.equal(rounds[1].names, undefined);
  assert.match(rounds[0].catalog, /^[0-9a-f]{8}$/); assert.equal(rounds[1].catalog, rounds[0].catalog); assert.equal(rounds[1].catalogChanged, undefined);
  const finished = fixture.events("run.finished", runId)[0];
  assert.equal(finished.contextLimit, 32768); assert.equal(finished.outputCeiling, 512); assert.equal(finished.ctxSource, "setting");
  assert.equal(finished.cacheHitPct, Math.round(100 * 240950 / (241880 + 247880))); assert.equal(finished.learnMs, undefined, "Optional learning is timed separately and does not extend task completion"); assert.equal(finished.cutoffs, 0);
  const speed = speedOf(runId);
  assert.equal(speed.source, "llama.cpp"); assert.equal(speed.measured, 2); assert.equal(speed.cacheHitPct, finished.cacheHitPct); assert.equal(speed.decodeSource, "server");
  assert.equal(speed.promptTokensMax, 247880); assert.ok(speed.toolsMs >= 0 && speed.prepareMs >= 0);
  const text = fixture.raw();
  for (const secret of ["purple giraffes", "Green elephants", "orange walrus"]) assert.ok(!text.includes(secret), `${secret} must not reach the log`);
  for (const line of fixture.lines().filter(line => /"event":"run\.(capacity|round)"/.test(line))) {
    assert.ok(Buffer.byteLength(line) < 650, `${Buffer.byteLength(line)} bytes: ${line}`);
    assert.equal(scrub(line), line, "Field names and values survive the log scrubber, also when Diagnostics rescrubs the text.");
  }
});

test("Send now logs the interrupted request, and the next request starts with the queued message", async () => {
  let entry;
  const fixture = await setup((_body, response, count) => {
    if (count > 1) return stream(response, { content: "Short answer." });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = text => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    chunk("A long answer");
    const timer = setInterval(() => chunk(" continues"), 50);
    response.on("close", () => clearInterval(timer));
    setTimeout(() => { queueMessage(entry.run.conversation_id, entry.run.id, "Keep it short."); interruptStep(entry.run.conversation_id, entry.run.id); }, 200);
  });
  entry = start(fixture.root);
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const rounds = fixture.events("run.round", entry.run.id);
  assert.equal(rounds.length, fixture.bodies.length);
  assert.equal(rounds[0].outcome, "interrupted"); assert.equal(rounds[0].kind, undefined); assert.equal(typeof rounds[0].streamMs, "number"); assert.ok(rounds[0].textChars > 0);
  assert.equal(rounds[1].kind, "answer");
  const second = fixture.bodies[1].messages.filter(message => message.role !== "system");
  assert.equal(second.at(-1).content, "Keep it short.", "The steering message still leads the next request.");
});

test("an output-limit cutoff is logged as a cutoff round and counted once", async () => {
  const fixture = await setup((_body, response, count) => count === 1
    ? stream(response, { thinking: "A very long plan", finish: "length" })
    : stream(response, { content: "Done in small steps." }));
  const entry = start(fixture.root);
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(fixture.events("run.round", entry.run.id).map(row => row.kind), ["cutoff", "answer"]);
  assert.equal(speedOf(entry.run.id).cutoffs, 1);
  assert.equal(fixture.events("run.finished", entry.run.id)[0].cutoffs, 1);
});

test("a provider's smaller reported window is logged as a context retry and a second capacity line", async () => {
  const fixture = await setup((_body, response, count) => {
    if (count === 1) { response.writeHead(400); return response.end("maximum context length is 20480 tokens"); }
    stream(response, { content: "Fits the smaller window." });
  });
  const entry = start(fixture.root);
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const rounds = fixture.events("run.round", entry.run.id), capacity = fixture.events("run.capacity", entry.run.id);
  assert.deepEqual(rounds.map(row => row.outcome ?? row.kind), ["context-retry", "answer"]);
  assert.deepEqual(capacity.map(row => [row.ctx, row.ctxSource]), [[32768, "setting"], [20480, "reported"]]);
  assert.equal(rounds[1].ctx, 20480);
  assert.equal(speedOf(entry.run.id).retries, 1); assert.equal(speedOf(entry.run.id).contextSource, "reported");
});

test("an approved handoff to another model logs its capacity and starts a new prefix baseline", async () => {
  const fixture = await setup((body, response) => body.model === "artist-model"
    ? stream(response, { content: "The artist finished it." })
    : stream(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: "artist", reason: "Artwork." } }] }));
  const roster = [
    { id: "scientist", name: "Einstein", avatar: "E", description: "Physics specialist.", instructions: "Explain carefully.", endpoint: "", model: "" },
    { id: "artist", name: "Picaso", avatar: "P", description: "Illustrator.", instructions: "Create artwork.", endpoint: "test", model: "artist-model" },
  ];
  setSetting("bot_profiles", JSON.stringify(roster.map(bot => ({ ...bot, color: "#123456", handoffs: true, teammates: roster.filter(other => other.id !== bot.id).map(other => other.id) }))));
  const entry = start(fixture.root, { bot: "scientist" });
  const work = executeRun(entry);
  let approval;
  for (let attempt = 0; attempt < 400 && !approval; attempt++) { approval = pendingApprovals(entry.run.conversation_id)[0]; if (!approval) await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(approval, "The handoff asks for confirmation.");
  decideApproval(approval.id, entry.run.id, true);
  await work;
  assert.equal(getRun(entry.run.id).status, "completed");
  const rounds = fixture.events("run.round", entry.run.id), capacity = fixture.events("run.capacity", entry.run.id);
  assert.deepEqual(capacity.map(row => row.model), ["test-model", "artist-model"]);
  assert.deepEqual(rounds.map(row => row.model), ["test-model", "artist-model"]);
  assert.equal(rounds[1].prefixChars, undefined, "Another model's cache shares nothing with the sender's requests.");
  assert.equal(typeof rounds[1].wireChars, "number");
});

test("a delegated worker's run is logged as a worker", async () => {
  const fixture = await setup((_body, response) => stream(response, { content: "Worker findings." }));
  const parent = start(fixture.root), entry = start(fixture.root);
  db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(entry.run.id, parent.run.id, "Fixture worker");
  await asWorker(() => executeRun(entry, () => {}, { maxRounds: 8 }));
  assert.equal(getRun(entry.run.id).status, "completed");
  const [recent] = diagnosticsReport().speed.recent;
  assert.equal(recent.runId, entry.run.id); assert.equal(recent.kind, "worker", "Diagnostics labels the run by its worker link.");
  assert.equal(recent.model, "qwen", "the model the server says it ran"); assert.equal(typeof recent.decodeTps, "number"); assert.equal(recent.cacheHitPct, 0);
  assert.equal(fixture.events("run.started", entry.run.id)[0].worker, true);
  assert.equal(fixture.events("run.capacity", entry.run.id)[0].worker, true);
  assert.equal(fixture.events("run.round", entry.run.id).length, fixture.bodies.length);
  assert.equal(fixture.events("run.finished", entry.run.id)[0].learnMs, undefined, "Workers never learn, so nothing is timed.");
});

test("a 16k server window completes and every round logs the response limit it was given", async () => {
  const fixture = await setup((_body, response, count) => count === 1
    ? stream(response, { calls: [{ name: "list_files", args: {} }] })
    : stream(response, { content: "Small window answer." }), { nCtx: 16384 });
  const entry = start(fixture.root);
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const capacity = fixture.events("run.capacity", entry.run.id)[0], rounds = fixture.events("run.round", entry.run.id);
  assert.equal(capacity.ctx, 16384); assert.equal(capacity.ctxSource, "server", "The loaded slot window, not the 32k setting, bounds the run.");
  assert.equal(rounds.length, 2);
  for (const row of rounds) { assert.equal(row.ctx, 16384); assert.equal(row.maxTokens, fixture.bodies[row.round].max_tokens); }
});

test("a fully populated round line stays under 650 bytes and survives the scrubber", async () => {
  const fixture = await setup(() => {});
  let now = 0;
  const t = newTurnTelemetry(() => now);
  for (let attempt = 0; attempt < 3; attempt++) { now += 12345; markDispatch(t); }
  now += 999; markHeaders(t); now += 99999; markToken(t, "reasoning"); now += 99999; markToken(t, "content"); now += 999999; markEnd(t);
  Object.assign(t, { source: "llama.cpp", promptTokens: 999999, cachedTokens: 999999, cacheWriteTokens: 999999, prefillTokens: 999999, prefillMs: 999999, outputTokens: 65536, reasoningTokens: 65536, reasoningBudget: 65536,
    decodeMs: 9999999, loadMs: 99999, draftTokens: 65536, draftAccepted: 65536, build: "b".repeat(40) });
  const speed = newSpeedLedger(), messages = [{ role: "system", content: "s".repeat(900000) }, { role: "user", content: "u" }];
  const cfg = { endpoint: { id: "nvidia-inference-connection", label: "x", baseUrl: "http://127.0.0.1:1/v1", type: "openai", apiKey: "" }, model: "openai/openai/gpt-5.6-sol-preview-2026-09", enableThinking: true, temperature: 0.3, maxTokens: 65536, contextTokens: 1000000, systemMessagesFirst: true };
  const facts = { runId: "mft8k2x9abcdefgh", round: 199, cfg, prepareMs: 99999, tools: 64, telemetry: t, content: "x".repeat(99999), reasoning: "y".repeat(999999),
    prepared: { messages, estimatedTokens: 999999, shape: { units: 999, omittedUnits: 999, omittedMessages: 9999, packed: 999, forced: true, memory: "extractive" } },
    turn: { toolCalls: Array.from({ length: 32 }, () => ({ id: "c", type: "function", function: { name: "write_file", arguments: "z".repeat(99999) } })), finishReason: "tool_calls" }, kind: "tool" };
  recordRound(speed, facts);
  recordRound(speed, { ...facts, telemetry: newTurnTelemetry(), outcome: "stream-recovery", kind: undefined });
  recordRound(speed, facts);
  const lines = fixture.lines().filter(line => line.includes('"event":"run.round"'));
  assert.equal(lines.length, 2, "The same request is never logged twice.");
  const kept = JSON.parse(lines[0]);
  for (const key of ["kind", "model", "src", "maxTokens", "wireChars", "sysChars", "attempts", "ttftMs", "firstContentMs", "streamMs", "promptTokens", "cachedTokens", "prefillTokens", "prefillMs", "outputTokens", "reasoningTokens", "reasoningBudget", "decodeMs", "thinkChars", "finish"]) {
    assert.ok(key in kept, `${key} is kept; only rare extras give way`);
  }
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line) < 650, `${Buffer.byteLength(line)} bytes: ${line}`);
    assert.equal(scrub(line), line);
  }
});

test("a round line names its calls, repeats folded, and flags a tool catalog that changed since the previous request", async () => {
  // 2026-10-20: rounds 7-11 of one run were near-identical and the log could not say which tool repeated, and the
  // catalog went from 29 to 30 to 28 tools mid-run without a trace.
  const fixture = await setup(() => {});
  const speed = newSpeedLedger(), call = name => ({ id: "c", type: "function", function: { name, arguments: "{}" } });
  const cfg = { endpoint: { id: "test", label: "x", baseUrl: "http://127.0.0.1:1/v1", type: "openai", apiKey: "" }, model: "m", enableThinking: true, temperature: 0.3, maxTokens: 512, contextTokens: 32768 };
  const round = (index, catalog, calls) => recordRound(speed, { runId: "telemetry-names", round: index, cfg, prepareMs: 1, tools: catalog.length, catalog, telemetry: newTurnTelemetry(),
    content: "", reasoning: "", prepared: { messages: [{ role: "user", content: "u" }], estimatedTokens: 10 }, turn: { toolCalls: calls, finishReason: "tool_calls" }, kind: "tool" });
  round(0, ["read_file", "web_search"], [call("read_file"), call("read_file"), call("read_file"), call("web_search"), call("read_file")]);
  round(1, ["read_file", "web_search"], [call("read_file")]);
  round(2, ["read_file"], [call("read_file"), call("bad name\n{\"x\":1}")]);
  const rows = fixture.events("run.round", "telemetry-names");
  assert.deepEqual(rows.map(row => row.names), ["read_file*3,web_search,read_file", "read_file", "read_file,bad?name???x??1?"]);
  assert.deepEqual(rows.map(row => row.catalogChanged), [undefined, undefined, 1]);
  assert.equal(rows[0].catalog, rows[1].catalog); assert.notEqual(rows[1].catalog, rows[2].catalog);
});

test("Low on a llama-server that caps thinking: each round line names the budget sent and the thinking tokens streamed, and the run keeps both", async () => {
  // Laguna's template thinks only when asked; b10360 takes a thinking budget per request. The first round's thought is
  // cut: llama-server ends it at the budget with the closing message, so it counts the budget whatever deltas carried it.
  const thoughts = count => Array.from({ length: count }, (_, index) => `step ${index} `);
  const fixture = await setup((body, response, count) => count === 1
    ? stream(response, { thoughts: [...thoughts(7), ...body.reasoning_budget_message.split(/(?<= )/)], calls: [{ name: "list_files", args: {} }] })
    : stream(response, { thoughts: thoughts(3), content: ANSWER }), { props: { chat_template: LAGUNA_TEMPLATE, build_info: "b10360-48d22e295" }, env: { LLM_TEST_REASONING: "low" } });
  const entry = start(fixture.root);
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(fixture.bodies.map(body => [body.chat_template_kwargs?.enable_thinking, body.reasoning_budget_tokens, typeof body.reasoning_budget_message, body.reasoning_effort]),
    [[true, THINKING_BUDGET.low, "string", undefined], [true, THINKING_BUDGET.low, "string", undefined]], "Laguna reads no effort, so Low is the budget alone");
  assert.equal(fixture.events("run.capacity", entry.run.id)[0].effort, `template=on+budget=${THINKING_BUDGET.low}`);
  const rounds = fixture.events("run.round", entry.run.id);
  assert.deepEqual(rounds.map(row => [row.reasoningBudget, row.reasoningTokens]), [[THINKING_BUDGET.low, THINKING_BUDGET.low], [THINKING_BUDGET.low, 3]],
    "a cut thought counts its budget (the closing message is the server's); one the model ended counts its deltas, about one per token");
  const speed = speedOf(entry.run.id);
  assert.deepEqual([speed.reasoningLevel, speed.reasoningBudget, speed.reasoningPerRequest, speed.reasoningMax, speed.reasoningTokens],
    ["low", THINKING_BUDGET.low, THINKING_BUDGET.low, THINKING_BUDGET.low, THINKING_BUDGET.low + 3]);
  const [row] = diagnosticsReport().speed.models;
  assert.deepEqual([row.reasoningLevel, row.reasoningBudget, row.reasoningPerRequest, row.reasoningMax], ["low", THINKING_BUDGET.low, THINKING_BUDGET.low, THINKING_BUDGET.low],
    "Diagnostics > Speed shows them per model");
});

test("an older llama-server build sends no budget, and only llama.cpp deltas count as thinking tokens", async () => {
  const fixture = await setup((_body, response) => stream(response, { thoughts: ["a ", "b "], content: ANSWER }), { props: { chat_template: LAGUNA_TEMPLATE, build_info: "b9000-0" }, env: { LLM_TEST_REASONING: "low" } });
  const entry = start(fixture.root);
  await executeRun(entry);
  assert.deepEqual([fixture.bodies[0].reasoning_budget_tokens, fixture.bodies[0].reasoning_effort], [undefined, "low"], "an older build: the level as before, without a budget");
  assert.deepEqual(fixture.events("run.round", entry.run.id).map(row => [row.reasoningBudget, row.reasoningTokens]), [[undefined, 2]]);
  assert.equal(speedOf(entry.run.id).reasoningBudget, null);
  // The counter: one per thinking delta of the attempt that answered, kept only when the server named itself llama.cpp.
  const t = newTurnTelemetry(() => 0);
  markDispatch(t); markToken(t, "reasoning"); markDispatch(t); markBudget(t, 512);
  for (let index = 0; index < 4; index++) markToken(t, "reasoning");
  markToken(t, "content"); readLlamaTimings(t, { prompt_n: 10, predicted_n: 9 }); markEnd(t);
  assert.deepEqual([t.reasoningTokens, t.reasoningBudget, turnLogFields(t).reasoningBudget], [4, 512, 512], "a retry starts the count again");
  const hosted = newTurnTelemetry(() => 0);
  markDispatch(hosted); markToken(hosted, "reasoning"); markEnd(hosted);
  assert.equal(hosted.reasoningTokens, null, "elsewhere a delta can carry several tokens");
  const none = newTurnTelemetry(() => 0);
  markDispatch(none); markBudget(none, undefined); markToken(none, "content"); readLlamaTimings(none, { prompt_n: 10, predicted_n: 3 }); markEnd(none);
  assert.deepEqual(["reasoningBudget" in turnLogFields(none), none.reasoningTokens], [false, null], "a request that did not think reports no thinking count");
});

test("a llama.cpp thought cut short by Send now still counts its thinking: every chunk names the build, no final timings needed", async () => {
  let entry, sent = 0;
  const fixture = await setup((_body, response, count) => {
    if (count > 1) return stream(response, { content: "Short answer." });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const thought = () => { sent += 1; response.write(`data: ${JSON.stringify({ model: "qwen", system_fingerprint: "b10360-48d22e295", choices: [{ delta: { reasoning_content: `step ${sent} ` } }] })}\n\n`); };
    thought();
    const timer = setInterval(thought, 40);
    response.on("close", () => clearInterval(timer));
    setTimeout(() => { queueMessage(entry.run.conversation_id, entry.run.id, "Keep it short."); interruptStep(entry.run.conversation_id, entry.run.id); }, 200);
  }, { props: { chat_template: LAGUNA_TEMPLATE, build_info: "b10360-48d22e295" }, env: { LLM_TEST_REASONING: "high" } });
  entry = start(fixture.root);
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const [interrupted] = fixture.events("run.round", entry.run.id);
  assert.deepEqual([interrupted.outcome, interrupted.src], ["interrupted", "llama.cpp"]);
  assert.ok(interrupted.reasoningTokens >= 1 && interrupted.reasoningTokens <= sent, `${interrupted.reasoningTokens} of ${sent} thinking deltas`);
  assert.equal(speedOf(entry.run.id).reasoningMax, interrupted.reasoningTokens, "the run's thinking includes the interrupted request");
});
