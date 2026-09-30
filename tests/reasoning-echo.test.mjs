import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, NOTES, firstRunSteps, installReplayClock, scriptedProvider, slotReplay, withReasoning } from "./prefixReplayKit.mjs";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Step 12 (a): thinking models on llama.cpp. The model's own turns carry their reasoning back (reasoning_content) to a
 * local llama.cpp server whose chat template renders it, from a 64k window, so every request extends what the server
 * cached; earlier runs' turns too where the template keeps reasoning across user messages (lib/reasoningEcho.ts).
 */
const clock = installReplayClock(); // before any app module reads the time
const { addMessage, closeDb, createConversation, finishRun, getAgentState, listRuns } = await import("../lib/db.ts");
const { beginRun } = await import("../lib/runs.ts");
const { sseData } = await import("../lib/sse.ts");
const { prepareMessages } = await import("../lib/context.ts");
const { resolveEndpoint } = await import("../lib/provider.ts");
const { REASONING_PROBE_MARK, modelContext } = await import("../lib/modelContext.ts");
const { ECHO_SHARE, ECHO_TURN_BYTES, echoedTurns, reasoningEcho } = await import("../lib/reasoningEcho.ts");
const { POST: chat } = await import("../app/api/chat/route.ts");

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const local = { id: "local", label: "Local", baseUrl: "http://127.0.0.1:8080/v1", type: "openai", apiKey: "not-needed" };
const config = (extra = {}) => ({ endpoint: local, model: "qwen", enableThinking: true, temperature: .3, maxTokens: 16384, pastReasoning: "all", runContext: { runId: "r2", block: "" }, ...extra });
const window = { limit: 65536, historyBudget: 40000 };

test("the echo policy: a local llama.cpp template that renders reasoning, a thinking run and a 64k window", () => {
  useProvider("http://127.0.0.1:1/v1");
  const echo = reasoningEcho(config(), window, "spark");
  assert.deepEqual(echo, { scope: "all", runId: "r2", anchor: undefined, botId: "spark", endpoint: "local", model: "qwen", turnBytes: ECHO_TURN_BYTES, runBytes: Math.floor(40000 * ECHO_SHARE) * 3 });
  assert.equal(reasoningEcho(config({ pastReasoning: "run" }), window).scope, "run", "a template that drops reasoning before the last user message");
  assert.equal(reasoningEcho(config(), { limit: 32768, historyBudget: 16000 }), undefined, "below 64k compaction pressure wins");
  assert.equal(reasoningEcho(config({ pastReasoning: undefined }), window), undefined, "a template without reasoning, or a server that is not llama.cpp");
  assert.equal(reasoningEcho(config({ endpoint: { ...local, baseUrl: "https://inference.example.com/v1" } }), window), undefined, "never a hosted API");
  assert.equal(reasoningEcho(config({ ollamaContext: 65536 }), window), undefined, "never native Ollama");
  assert.equal(reasoningEcho(config({ runContext: undefined }), window), undefined, "only inside a run");
  assert.equal(reasoningEcho(config({ reasoningChoice: "off", reasoningSource: "model" }), window), undefined, "a run that does not think sends none");
  assert.equal(reasoningEcho(config({ reasoningEffort: "low", enableThinking: false }), window)?.scope, "all", "output recovery switches thinking off for a request, not the run's echo");
  process.env.SPARK_REASONING_ECHO = "run"; assert.equal(reasoningEcho(config(), window).scope, "run");
  process.env.SPARK_REASONING_ECHO = "off"; assert.equal(reasoningEcho(config(), window), undefined);
  delete process.env.SPARK_REASONING_ECHO; process.env.LLM_ENABLE_THINKING = "false";
  assert.equal(reasoningEcho(config(), window), undefined, "the legacy thinking switch off with the Auto choice");
});

test("the echoed turns: the model's own, bounded per turn and per run, stable as the history grows", () => {
  const spark = JSON.stringify({ id: "spark" }), elon = JSON.stringify({ id: "elon" });
  const turn = (id, run, reasoning, extra = {}) => ({ id, role: "assistant", run_id: run, reasoning, content: "", tool_calls: JSON.stringify([{ id: `${id}c` }]), bot_snapshot: spark, ...extra });
  const runs = [{ id: "r0", endpoint: "local", model: "other", bot_snapshot: spark }, { id: "r1", endpoint: "local", model: "qwen", bot_snapshot: spark }, { id: "r2", endpoint: "local", model: "qwen", bot_snapshot: spark }];
  const rows = [
    turn("old", "r0", "a"),                                         // another model
    turn("e1", "r1", "b".repeat(100)),
    turn("e2", "r1", "c", { bot_snapshot: elon }),                  // another bot after a handoff
    { id: "u", role: "user", run_id: "r2", content: "Next", reasoning: "", tool_calls: "", bot_snapshot: "" },
    turn("t1", "r2", "d".repeat(300)),
    turn("t2", "r2", "e".repeat(2000)),                             // over the turn cap
    turn("t3", "r2", "f", { tool_calls: "", content: "" }),         // not rendered: neither text nor calls
    turn("t4", "r2", "g".repeat(600)),
    turn("t5", "r2", "h".repeat(200), { content: "Answer", tool_calls: "" }),
  ];
  const echo = { scope: "all", runId: "r2", botId: "spark", endpoint: "local", model: "qwen", turnBytes: 1000, runBytes: 1000 };
  assert.deepEqual([...echoedTurns(rows, echo, runs)], ["e1", "t1", "t4"], "t5 would pass the run's 1000 bytes; earlier runs have budgets of their own");
  assert.deepEqual([...echoedTurns(rows, { ...echo, scope: "run" }, runs)], ["t1", "t4"]);
  assert.deepEqual([...echoedTurns(rows, { ...echo, botId: "elon" }, runs)], [], "the recipient of a handoff never gets another bot's reasoning");
  // A turn's choice depends only on the turns before it: appending never changes an earlier one.
  const grown = [...rows, turn("t6", "r2", "i".repeat(50))];
  assert.deepEqual([...echoedTurns(grown, echo, runs)], ["e1", "t1", "t4", "t6"]);
  // Without a runs row the current run starts at its anchor.
  assert.deepEqual([...echoedTurns(rows, { ...echo, scope: "run", runId: undefined, anchor: "u" }, [])], ["t1", "t4"]);
});

test("discovery asks the server's own template whether it keeps reasoning before the last user message", async () => {
  useProvider("http://127.0.0.1:1/v1");
  const serve = async (template, render) => {
    const probes = [];
    const fake = await fakeProvider((body, response, _count, request) => {
      if (request.url === "/props") return response.end(JSON.stringify({ chat_template: template, default_generation_settings: { n_ctx: 65536 } }));
      if (request.url === "/apply-template") { probes.push(body); if (!render) { response.writeHead(404); return response.end(); } return response.end(JSON.stringify({ prompt: render(body) })); }
      response.writeHead(404); response.end();
    }, { metadata: true });
    cleanups.push(() => fake.close());
    return { endpoint: { ...local, baseUrl: fake.url }, probes };
  };
  const keeps = await serve("{{ message.reasoning_content }}", body => body.messages.map(message => `${message.reasoning_content ?? ""}${message.content}`).join("|"));
  assert.equal((await modelContext(keeps.endpoint, "qwen", 262144)).pastReasoning, "all");
  assert.equal(keeps.probes.length, 1); assert.equal(keeps.probes[0].messages[2].reasoning_content, REASONING_PROBE_MARK); assert.equal(keeps.probes[0].messages.at(-1).role, "user");
  assert.deepEqual(keeps.probes[0].chat_template_kwargs, { enable_thinking: true });
  const drops = await serve("{% if loop.index0 > ns.last_query_index %}{{ message.reasoning_content }}{% endif %}", body => body.messages.map(message => message.content).join("|"));
  assert.equal((await modelContext(drops.endpoint, "qwen", 262144)).pastReasoning, "run");
  const older = await serve("{{ message.reasoning_content }}", null);
  assert.equal((await modelContext(older.endpoint, "qwen", 262144)).pastReasoning, "run", "a build without /apply-template");
  const plain = await serve("{# qwen3-coder: no reasoning #}", () => "unused");
  assert.equal((await modelContext(plain.endpoint, "qwen", 262144)).pastReasoning, undefined); assert.equal(plain.probes.length, 0, "a template without reasoning is not asked");
});

async function thinkingConversation({ style, ctx, llama = true, cutoff = false, env = {} }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace");
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "notes.txt"), NOTES);
  clock.reset();
  const provider = await scriptedProvider({ llama, ctx, style, afterReply: () => clock.advance(61000), runs: [firstRunSteps({ cutoff }), FOLLOWUP_STEPS].map(withReasoning) });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  const conversationId = createConversation("Reasoning echo").id;
  for (const content of [FIRST_REQUEST, FOLLOWUP_REQUEST]) {
    const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content } }) }));
    for await (const _ of sseData(response.body)) { /* wait for the durable run */ }
    provider.nextRun();
  }
  const requests = provider.captured.filter(entry => entry.body.tools?.length);
  const reasoned = requests.flatMap(entry => entry.body.messages.filter(message => message.role === "assistant" && message.reasoning_content));
  return { captured: provider.captured, requests, reasoned, probes: provider.requests.filter(body => body.messages?.[2]?.reasoning_content === REASONING_PROBE_MARK),
    thoughts: new Set(provider.captured.map(entry => entry.reply?.thinking).filter(Boolean)), statuses: listRuns(conversationId).map(run => run.status) };
}

test("Qwen3.8-like template at 64k: every turn carries its own reasoning into both runs, and every request extends the server's cache", async () => {
  const { captured, requests, reasoned, probes, thoughts, statuses } = await thinkingConversation({ style: "preserve", ctx: 65536 });
  assert.deepEqual(statuses, ["completed", "completed"]); assert.ok(probes.length >= 2, "each run's discovery asks the template");
  assert.ok(reasoned.every(message => thoughts.has(message.reasoning_content)), "only reasoning the model streamed, unchanged");
  const last = requests.at(-1).body.messages.filter(message => message.role === "assistant");
  assert.ok(last.length >= 12 && last.every(message => thoughts.has(message.reasoning_content)), "the follow-up sends the first run's turns with their reasoning too");
  const rows = slotReplay(captured, "preserve");
  assert.deepEqual(rows.slice(1).filter(row => !row.exact).map(row => `${row.run}.${row.round}`), [], "no warm request leaves the cache before its end");
});

test("Qwen3-like template at 64k: only the current run's turns carry reasoning; after a cutoff the run keeps sending it", async () => {
  const { requests, reasoned, statuses, thoughts } = await thinkingConversation({ style: "turn", ctx: 65536, cutoff: true });
  assert.deepEqual(statuses, ["completed", "completed"]);
  assert.ok(reasoned.length > 0 && reasoned.every(message => thoughts.has(message.reasoning_content)));
  const run1 = requests.filter(entry => entry.run === 1), followUp = requests.filter(entry => entry.run === 2).at(-1).body.messages;
  const recovered = run1.filter(entry => entry.body.chat_template_kwargs?.enable_thinking === false);
  assert.ok(recovered.length > 0, "output recovery switched thinking off for the rest of the run");
  assert.ok(recovered.every(entry => entry.body.messages.some(message => message.reasoning_content)), "the run's earlier turns still carry their reasoning");
  const run1Reasoning = new Set(run1.flatMap(entry => entry.body.messages.map(message => message.reasoning_content)).filter(Boolean));
  assert.ok(followUp.filter(message => message.reasoning_content).every(message => !run1Reasoning.has(message.reasoning_content)), "the follow-up sends no reasoning of the first run");
  assert.ok(followUp.some(message => message.reasoning_content), "its own read_file turn carries its reasoning");
});

test("no reasoning goes back below 64k, to a server without a llama.cpp template, or when switched off", async () => {
  for (const [label, options] of [["32k", { style: "preserve", ctx: 32768 }], ["hosted-like", { style: "preserve", ctx: 65536, llama: false }], ["off", { style: "all", ctx: 65536, env: { SPARK_REASONING_ECHO: "off" } }]]) {
    const { reasoned, statuses, probes } = await thinkingConversation(options);
    assert.deepEqual(statuses, ["completed", "completed"], label); assert.equal(reasoned.length, 0, label);
    if (label === "hosted-like") assert.equal(probes.length, 0, "no /props, no template probe");
    closeDb(); delete globalThis.sparkSteering;
  }
});

test("a compaction step keeps reasoning out of the conversation memory while kept turns still carry it", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "65536", LLM_MAX_TOKENS: "16384", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "" });
  const conv = createConversation("Compaction with reasoning"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Read every file.", { runId: entry.run.id });
  for (let index = 0; index < 14; index++) {
    addMessage(conv.id, "assistant", "", { runId: entry.run.id, reasoning: `REASONING-MARK-${index}: read the next file`, toolCalls: JSON.stringify([{ id: `c${index}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${index}.txt` }) } }]) });
    addMessage(conv.id, "tool", JSON.stringify({ path: `f${index}.txt`, text: `${index} `.repeat(4000) }), { runId: entry.run.id, toolCallId: `c${index}`, name: "read_file" });
  }
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: true, temperature: .3, maxTokens: 16384, contextTokens: 65536, outputReserve: 16384,
    systemMessagesFirst: true, pastReasoning: "all", runContext: { runId: entry.run.id, block: "Run block." } };
  const prepared = await prepareMessages(conv.id, 1, cfg, temp.path);
  assert.equal(prepared.shape.compacted, true, "the history passed 90% of the budget");
  const memory = getAgentState(conv.id).memory;
  assert.ok(memory.includes("read_file") && !memory.includes("REASONING-MARK"), "the memory keeps what was done, not the reasoning");
  const kept = prepared.messages.filter(message => message.role === "assistant");
  assert.ok(kept.length > 0 && kept.every(message => /^REASONING-MARK-\d+/.test(message.reasoning_content)), "the turns the step keeps still carry their reasoning");
});
