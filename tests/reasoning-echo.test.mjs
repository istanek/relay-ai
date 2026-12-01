import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, NOTES, firstRunSteps, installReplayClock, scriptedProvider, slotReplay, withReasoning } from "./prefixReplayKit.mjs";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Step 12 (a): thinking models on llama.cpp. By default no turn carries its reasoning back (reasoning_content): in long
 * runs and cold starts it costs more than the exact extensions save (lib/prompt/reasoningEcho.ts). SPARK_REASONING_ECHO forces it
 * for measurements, to a local llama.cpp server whose template renders past reasoning: run = the current run's turns;
 * all = every turn the template keeps, the current run's bounded only by compaction and earlier runs' oldest first within
 * ECHO_EARLIER_BYTES (SPARK_REASONING_ECHO_EARLIER_KB: another bound), until a point where the prompt is processed again
 * anyway (a compaction step, a restore, a cold start the app sees) drops them. Then every request of a run extends what
 * the server cached, and a follow-up leaves it no earlier than the first earlier turn the bound leaves out.
 */
const clock = installReplayClock(); // before any app module reads the time
const { addMessage, closeDb, createConversation, finishRun, getAgentState, listMessages, listRuns, saveRunContextBlock } = await import("../lib/storage/db.ts");
const { beginRun } = await import("../lib/agent/runs.ts");
const { sseData } = await import("../lib/platform/sse.ts");
const { prepareMessages, requestWindow } = await import("../lib/prompt/assembly.ts");
const { resolveEndpoint } = await import("../lib/models/provider.ts");
const { getBot } = await import("../lib/team/bots.ts");
const { stopLocalServer } = await import("../lib/models/localModels.ts");
const { llamaOnly } = await import("./llamaRuntime.mjs");
const { REASONING_PROBE_MARK, modelContext } = await import("../lib/models/modelContext.ts");
const { ECHO_EARLIER_BYTES, ECHO_STEP_SHARE, ECHO_TURN_BYTES, echoAtRunStart, echoedTurns, reasoningEcho } = await import("../lib/prompt/reasoningEcho.ts");
const { POST: chat } = await import("../app/api/chat/route.ts");

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering; delete globalThis.sparkReasoningServed; delete globalThis.sparkChatLlama;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
/** The app's own local server "runs": this process stands in for it (never stopped: stopLocalServer would kill it). */
const ownServer = () => { globalThis.sparkChatLlama = { pid: process.pid, file: "test.gguf", loading: null, error: null }; };

const local = { id: "local", label: "Local", baseUrl: "http://127.0.0.1:8080/v1", type: "openai", apiKey: "not-needed" };
const config = (extra = {}) => ({ endpoint: local, model: "qwen", enableThinking: true, temperature: .3, maxTokens: 16384, pastReasoning: "all", runContext: { runId: "r2", block: "" }, ...extra });
const window = { limit: 131072, historyBudget: 100000 }, small = { limit: 65536, historyBudget: 40000 };
const reasoned = (messages) => messages.filter(message => message.role === "assistant" && message.reasoning_content).map(message => message.reasoning_content);
/** What a compaction step keeps of the current run's newest reasoning, for a speaker's catalog (lib/prompt/assembly.ts sizes it the same way). */
const stepBytesFor = (cfg, bot) => reasoningEcho(cfg, { limit: cfg.contextTokens, historyBudget: requestWindow(cfg, bot).budget.input }, bot?.id).stepBytes;

test("the echo policy: none by default; forced, a local llama.cpp template that renders past reasoning and a thinking run, at any window", () => {
  useProvider("http://127.0.0.1:1/v1");
  for (const template of ["all", "run"]) for (const size of [window, small]) assert.equal(reasoningEcho(config({ pastReasoning: template }), size), undefined, `by default none: ${template}, ${size.limit}`);
  process.env.SPARK_REASONING_ECHO = "sometimes"; assert.equal(reasoningEcho(config(), window), undefined, "an unknown value is the default");
  process.env.SPARK_REASONING_ECHO = "off"; assert.equal(reasoningEcho(config(), window), undefined);
  // The variants for measurements, at any window; never to a hosted API or a run that does not think.
  process.env.SPARK_REASONING_ECHO = "all";
  const echo = reasoningEcho(config(), window, "spark", "m7", ["m3"]);
  assert.deepEqual(echo, { scope: "all", runId: "r2", anchor: undefined, botId: "spark", endpoint: "local", model: "qwen", turnBytes: ECHO_TURN_BYTES, stepBytes: Math.floor(100000 * ECHO_STEP_SHARE) * 3,
    earlierBytes: ECHO_EARLIER_BYTES, from: "m7", omitted: new Set(["m3"]) });
  assert.equal(ECHO_EARLIER_BYTES, 16 * 1024, "the bound on earlier runs' reasoning the measurements chose");
  assert.equal(reasoningEcho(config(), window).from, "", "no horizon: every earlier turn");
  assert.equal(reasoningEcho(config(), small).scope, "all"); assert.equal(reasoningEcho(config({ pastReasoning: "run" }), small).scope, "run", "as far as the template keeps them");
  assert.equal(reasoningEcho(config({ pastReasoning: undefined }), window), undefined, "a template without reasoning, or a server that is not llama.cpp");
  assert.equal(reasoningEcho(config({ endpoint: { ...local, baseUrl: "https://inference.example.com/v1" } }), window), undefined, "never a hosted API");
  assert.equal(reasoningEcho(config({ ollamaContext: 131072 }), window), undefined, "never native Ollama");
  assert.equal(reasoningEcho(config({ runContext: undefined }), window), undefined, "only inside a run");
  assert.equal(reasoningEcho(config({ reasoningChoice: "off", reasoningSource: "model" }), window), undefined, "a run that does not think sends none");
  assert.equal(reasoningEcho(config({ reasoningEffort: "low", enableThinking: false }), window)?.scope, "all", "output recovery switches thinking off for a request, not the run's echo");
  process.env.SPARK_REASONING_ECHO_EARLIER_KB = "8"; assert.equal(reasoningEcho(config(), window).earlierBytes, 8192, "another bound, for measurements");
  delete process.env.SPARK_REASONING_ECHO_EARLIER_KB;
  process.env.SPARK_REASONING_ECHO = "run";
  assert.equal(reasoningEcho(config(), window).scope, "run"); assert.equal(reasoningEcho(config({ pastReasoning: "run" }), small).scope, "run");
  assert.equal(reasoningEcho(config({ endpoint: { ...local, baseUrl: "https://inference.example.com/v1" } }), small), undefined);
  assert.equal(reasoningEcho(config({ reasoningChoice: "off", reasoningSource: "model" }), small), undefined);
  process.env.LLM_ENABLE_THINKING = "false";
  assert.equal(reasoningEcho(config(), window), undefined, "the legacy thinking switch off with the Auto choice");
});

test("the echoed turns: every turn of the current run, earlier runs' oldest first within the bound over the turns sent, after the horizon, stable as the history grows", () => {
  const spark = JSON.stringify({ id: "spark" }), elon = JSON.stringify({ id: "elon" });
  const turn = (id, run, reasoning, extra = {}) => ({ id, role: "assistant", run_id: run, reasoning, content: "", tool_calls: JSON.stringify([{ id: `${id}c` }]), bot_snapshot: spark, ...extra });
  const user = (id, run) => ({ id, role: "user", run_id: run, content: "Next", reasoning: "", tool_calls: "", bot_snapshot: "" });
  const qwen = (id) => ({ id, endpoint: "local", model: "qwen", bot_snapshot: spark });
  const runs = [{ id: "r0", endpoint: "local", model: "other", bot_snapshot: spark }, qwen("r1"), qwen("r2")];
  const rows = [
    turn("old", "r0", "a"),                                         // another model
    turn("e1", "r1", "b".repeat(500)),
    turn("e2", "r1", "c", { bot_snapshot: elon }),                  // another bot after a handoff
    turn("e3", "r1", "d".repeat(400)),                              // no longer fits the bound: it closes it
    turn("e4", "r1", "x".repeat(50)),                               // would fit, but the bound is closed
    user("u", "r2"),
    turn("t1", "r2", "d".repeat(300)),
    turn("t2", "r2", "e".repeat(2000)),                             // over the turn cap
    turn("t3", "r2", "f", { tool_calls: "", content: "" }),         // not rendered: neither text nor calls
    turn("t4", "r2", "g".repeat(600)),
    turn("t5", "r2", "h".repeat(900), { content: "Answer", tool_calls: "" }),
  ];
  const echo = { scope: "all", runId: "r2", botId: "spark", endpoint: "local", model: "qwen", turnBytes: 1000, stepBytes: 1000, earlierBytes: 800, from: "", omitted: new Set() };
  const kinds = (turns) => Object.fromEntries(turns);
  assert.deepEqual(kinds(echoedTurns(rows, echo, runs)), { e1: "earlier", t1: "current", t4: "current", t5: "current" },
    "the current run is bounded by the turn cap only (1800 bytes here), earlier runs by the bound, which e3 closes");
  assert.deepEqual([...echoedTurns(rows, { ...echo, scope: "run" }, runs).keys()], ["t1", "t4", "t5"]);
  assert.deepEqual([...echoedTurns(rows, { ...echo, botId: "elon" }, runs).keys()], [], "the recipient of a handoff never gets another bot's reasoning");
  assert.deepEqual([...echoedTurns(rows, { ...echo, earlierBytes: 0 }, runs).keys()], ["t1", "t4", "t5"], "no earlier run's turn without room for it");
  // Only what the request sends counts: a turn a compaction step omitted takes nothing from the bound.
  assert.deepEqual(kinds(echoedTurns(rows, { ...echo, omitted: new Set(["t1", "e1"]) }, runs)), { e3: "earlier", e4: "earlier", t4: "current", t5: "current" });
  // Appending never changes an earlier choice. The next run keeps e1; the bound is closed, so this run's turns stay out
  // and the follow-up's prompt leaves the cache at t1 at the earliest. With more room they join it oldest first until the
  // first that does not fit (t4), where the follow-up leaves the cache at the earliest.
  const grown = [...rows, user("u3", "r3"), turn("n1", "r3", "i".repeat(850))], next = { ...echo, runId: "r3" }, all = [...runs, qwen("r3")];
  assert.deepEqual(kinds(echoedTurns(grown, next, all)), { e1: "earlier", n1: "current" });
  assert.deepEqual(kinds(echoedTurns(rows, { ...echo, earlierBytes: 1500 }, runs)), { e1: "earlier", e3: "earlier", e4: "earlier", t1: "current", t4: "current", t5: "current" });
  assert.deepEqual(kinds(echoedTurns(grown, { ...next, earlierBytes: 1500 }, all)), { e1: "earlier", e3: "earlier", e4: "earlier", t1: "earlier", n1: "current" });
  // Only turns after the horizon; one no row matches leaves every turn in.
  assert.deepEqual([...echoedTurns(rows, { ...echo, from: "u" }, runs).keys()], ["t1", "t4", "t5"]);
  assert.deepEqual(kinds(echoedTurns(rows, { ...echo, from: "e1" }, runs)), { e3: "earlier", e4: "earlier", t1: "current", t4: "current", t5: "current" }, "after e1 the bound starts again");
  assert.deepEqual([...echoedTurns(rows, { ...echo, from: "gone" }, runs).keys()], ["e1", "t1", "t4", "t5"]);
  // Without a runs row the current run starts at its anchor.
  assert.deepEqual([...echoedTurns(rows, { ...echo, scope: "run", runId: undefined, anchor: "u" }, []).keys()], ["t1", "t4", "t5"]);
});

test("forced, ten runs of heavy reasoning: the current run always carries its own, earlier runs' stays within the bound, and only a follow-up leaves the cache, at a turn the bound leaves out", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "131072", LLM_MAX_TOKENS: "16384", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", SPARK_REASONING_ECHO: "all" });
  const bot = getBot("spark"), snapshot = JSON.stringify({ id: bot.id }), conv = createConversation("Ten thinking runs");
  let previous, request = 0, steps = 0, earlierSent = 0, tenth = 0, left = 0;
  for (let run = 1; run <= 10; run++) {
    const entry = beginRun(conv.id, temp.path, "test", "test-model"), block = `Run ${run} started.`;
    saveRunContextBlock(entry.run.id, block);
    const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: true, temperature: .3, maxTokens: 16384, contextTokens: 131072, outputReserve: 16384,
      systemMessagesFirst: true, pastReasoning: "all", runContext: { runId: entry.run.id, block } };
    const first = addMessage(conv.id, "user", `Request ${run}: read the next ten files.`, { runId: entry.run.id });
    for (let round = 1; round <= 10; round++) {
      const prepared = await prepareMessages(conv.id, ++request, cfg, temp.path, undefined, undefined, 1, bot);
      const state = getAgentState(conv.id), stepped = state.compaction?.atRequest === request, sent = reasoned(prepared.messages);
      const own = prepared.messages.filter(message => message.role === "assistant" && message.tool_calls?.[0]?.id.startsWith(`c${run}_`));
      const earlier = sent.filter(text => !text.startsWith(`REASONING-MARK run ${run} `));
      // The absolute bound on earlier runs' reasoning, in every request: what a cold start the app does not see pays for it.
      assert.ok(Buffer.byteLength(earlier.join("")) <= ECHO_EARLIER_BYTES, `request ${request}: ${Buffer.byteLength(earlier.join(""))} bytes of earlier runs' reasoning`);
      if (stepped) {
        steps++;
        // The step drops every earlier run's reasoning; the current run's newest turns keep theirs (here all of them: 30 KB
        // at most, within an eighth of the history budget).
        assert.equal(earlier.length, 0, `request ${request}: only the current run's reasoning`);
        assert.ok(own.every(message => message.reasoning_content?.startsWith(`REASONING-MARK run ${run} `)), `request ${request}: the current run keeps its reasoning`);
        const rows = listMessages(conv.id), at = rows.findIndex(row => row.id === state.reasoningFrom);
        assert.ok(at >= rows.findIndex(row => row.id === first.id) - 1 && rows.slice(at + 1).every(row => row.run_id === entry.run.id), "the horizon: no earlier run's turn after it");
        assert.ok(!state.memory.includes("REASONING-MARK"), "and none goes into the memory");
      } else if (previous) {
        // Every turn of the current run carries its reasoning.
        assert.ok(own.every(message => message.reasoning_content?.startsWith(`REASONING-MARK run ${run} `)), `request ${request}: the current run's turns carry their reasoning`);
        const kept = previous.length - 1, at = prepared.messages.findIndex((message, index) => index >= kept || !isDeepStrictEqual(message, previous[index]));
        if (round > 1) {
          assert.equal(at, kept, `request ${request} extends the one before`);
          assert.ok(sent.at(-1)?.startsWith(`REASONING-MARK run ${run} round ${round - 1}:`), `request ${request}: ${sent.at(-1)?.slice(0, 40)}`);
        } else if (at < kept) {
          // A follow-up leaves the cache only at a turn of the previous run that the bound leaves out: the same turn, without
          // its reasoning; everything before it is the previous request's.
          const { reasoning_content: dropped, ...rest } = previous[at];
          assert.ok(dropped?.startsWith(`REASONING-MARK run ${run - 1} `), `request ${request}: leaves the cache at ${JSON.stringify(previous[at]).slice(0, 80)}`);
          assert.deepEqual(prepared.messages[at], rest);
          left++;
        }
        earlierSent += earlier.length ? 1 : 0;
        tenth += run === 10 && round > 1 ? 1 : 0;
      }
      previous = prepared.messages;
      // The model's turn: 3 KB of reasoning, one read_file call and its 6 KB result.
      const call = `c${run}_${round}`;
      addMessage(conv.id, "assistant", "", { runId: entry.run.id, botSnapshot: snapshot, reasoning: `REASONING-MARK run ${run} round ${round}: `.padEnd(3000, "r"),
        toolCalls: JSON.stringify([{ id: call, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${run}_${round}.txt` }) } }]) });
      addMessage(conv.id, "tool", JSON.stringify({ path: `f${run}_${round}.txt`, text: `${round} `.repeat(3000) }), { runId: entry.run.id, toolCallId: call, name: "read_file" });
    }
    finishRun(entry.run.id, "completed"); entry.dispose();
  }
  assert.ok(steps >= 3, `${steps} compaction steps over 100 requests`);
  assert.ok(earlierSent >= 10, `${earlierSent} requests sent earlier runs' reasoning between steps`);
  assert.ok(left >= 1, `${left} follow-ups left the cache at a turn the bound left out`);
  assert.ok(tenth >= 7, `the tenth run sent its previous turn's reasoning in ${tenth} of its 9 later requests`);
});

test("one long run at 128k: by default no reasoning goes back and no step comes; forced, every request outside a compaction step extends the one before and carries the previous turn's reasoning", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "131072", LLM_MAX_TOKENS: "16384", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "" });
  const bot = getBot("spark"), snapshot = JSON.stringify({ id: bot.id });
  const play = async (echo) => {
    if (echo) process.env.SPARK_REASONING_ECHO = echo; else delete process.env.SPARK_REASONING_ECHO;
    const conv = createConversation("One long thinking run"), entry = beginRun(conv.id, temp.path, "test", "test-model");
    let finished = false;
    cleanups.push(() => { if (!finished) { finishRun(entry.run.id, "completed"); entry.dispose(); } });
    const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: true, temperature: .3, maxTokens: 16384, contextTokens: 131072, outputReserve: 16384,
      systemMessagesFirst: true, pastReasoning: "all", runContext: { runId: entry.run.id, block: "Run block." } };
    addMessage(conv.id, "user", "Read every file.", { runId: entry.run.id });
    const stepBytes = echo ? stepBytesFor(cfg, bot) : 0;
    let previous, steps = 0, carried = 0;
    for (let round = 1; round <= 120; round++) {
      const prepared = await prepareMessages(conv.id, round, cfg, temp.path, undefined, undefined, 1, bot);
      const turns = prepared.messages.filter(message => message.role === "assistant"), sent = reasoned(prepared.messages);
      const stepped = getAgentState(conv.id).compaction?.atRequest === round;
      if (!echo) {
        assert.deepEqual(sent, [], `request ${round}: no turn carries reasoning`);
        if (previous && !stepped) assert.deepEqual(prepared.messages.slice(0, previous.length - 1), previous.slice(0, -1), `request ${round} extends the one before`);
      } else {
        assert.equal(turns.at(-1)?.reasoning_content?.slice(0, 30), round > 1 ? `REASONING-MARK round ${round - 1}: `.padEnd(30, "r") : undefined, `request ${round}: the previous turn's reasoning`);
        if (stepped) {
          // The step keeps the newest turns' reasoning, within an eighth of the history budget, and the turns before them none.
          const marks = sent.map(text => Number(text.match(/^REASONING-MARK round (\d+):/)[1]));
          assert.deepEqual(marks, Array.from({ length: marks.length }, (_, offset) => round - marks.length + offset), `request ${round}: the newest turns`);
          assert.ok(marks.length > 0 && Buffer.byteLength(sent.join("")) <= stepBytes, `request ${round}: ${marks.length} turns kept theirs`);
        } else if (previous) {
          assert.deepEqual(prepared.messages.slice(0, previous.length - 1), previous.slice(0, -1), `request ${round} extends the one before`);
          assert.equal(sent.length, carried + 1, `request ${round}: every turn since the last step carries its reasoning`);
        }
      }
      steps += stepped ? 1 : 0;
      previous = prepared.messages; carried = sent.length;
      // The model's turn: 3 KB of reasoning, one read_file call and its 1 KB result.
      addMessage(conv.id, "assistant", "", { runId: entry.run.id, botSnapshot: snapshot, reasoning: `REASONING-MARK round ${round}: `.padEnd(3000, "r"),
        toolCalls: JSON.stringify([{ id: `c${round}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${round}.txt` }) } }]) });
      addMessage(conv.id, "tool", JSON.stringify({ path: `f${round}.txt`, text: "x".repeat(1000) }), { runId: entry.run.id, toolCallId: `c${round}`, name: "read_file" });
    }
    finishRun(entry.run.id, "completed"); entry.dispose(); finished = true;
    return steps;
  };
  // The reason for the default: sent back, the reasoning brings compaction steps that process the prompt again.
  assert.equal(await play(undefined), 0, "not sent: 120 rounds of 3 KB reasoning and 1 KB results take no step");
  const forced = await play("all");
  assert.ok(forced >= 1, `${forced} compaction steps over 120 requests with the reasoning sent back`);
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

/** restart: the fake is the app's own local server (LLAMA_PORT), and the app restarts with it before each run. */
async function thinkingConversation({ style, ctx, llama = true, cutoff = false, env = {}, restart = false }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace");
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "notes.txt"), NOTES);
  clock.reset();
  const provider = await scriptedProvider({ llama, ctx, style, afterReply: () => clock.advance(61000), runs: [firstRunSteps({ cutoff }), FOLLOWUP_STEPS].map(withReasoning) });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: join(temp.path, "logs"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "",
    ...(restart ? { LLAMA_PORT: new URL(provider.url).port } : {}), ...env });
  if (restart) ownServer();
  const conversationId = createConversation("Reasoning echo").id;
  for (const content of [FIRST_REQUEST, FOLLOWUP_REQUEST]) {
    if (restart) delete globalThis.sparkReasoningServed; // a new app process remembers no conversation on its server
    const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content } }) }));
    for await (const _ of sseData(response.body)) { /* wait for the durable run */ }
    provider.nextRun();
  }
  const requests = provider.captured.filter(entry => entry.body.tools?.length);
  const reasonedTurns = requests.flatMap(entry => entry.body.messages.filter(message => message.role === "assistant" && message.reasoning_content));
  const logFile = join(temp.path, "logs", "spark-chat.log");
  const capacity = (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean) : []).filter(line => JSON.parse(line).event === "run.capacity");
  return { captured: provider.captured, requests, reasoned: reasonedTurns, probes: provider.requests.filter(body => body.messages?.[2]?.reasoning_content === REASONING_PROBE_MARK), capacity,
    thoughts: new Set(provider.captured.map(entry => entry.reply?.thinking).filter(Boolean)), statuses: listRuns(conversationId).map(run => run.status), conversationId };
}

test("forced, Qwen3.8-like template at 128k: every turn carries its own reasoning into both runs, and every request extends the server's cache", async () => {
  const { captured, requests, reasoned: turns, probes, thoughts, statuses, capacity } = await thinkingConversation({ style: "preserve", ctx: 131072, env: { SPARK_REASONING_ECHO: "all" } });
  assert.deepEqual(statuses, ["completed", "completed"]); assert.ok(probes.length >= 2, "each run's discovery asks the template");
  assert.ok(capacity.length >= 2 && capacity.every(line => Buffer.byteLength(line) < 650), "one run.capacity line per run, within the log bound");
  assert.deepEqual(capacity.map(line => [JSON.parse(line).pastReasoning, JSON.parse(line).echo]), capacity.map(() => ["all", "all"]), "the log says what the run sends back");
  assert.ok(turns.every(message => thoughts.has(message.reasoning_content)), "only reasoning the model streamed, unchanged");
  const last = requests.at(-1).body.messages.filter(message => message.role === "assistant");
  assert.ok(last.length >= 12 && last.every(message => thoughts.has(message.reasoning_content)), "the follow-up sends the first run's turns with their reasoning too");
  const rows = slotReplay(captured, "preserve");
  assert.deepEqual(rows.slice(1).filter(row => !row.exact).map(row => `${row.run}.${row.round}`), [], "no warm request leaves the cache before its end");
});

test("Qwen3-like template: none by default; forced, only the current run's turns carry reasoning, also after a cutoff", async () => {
  const plain = await thinkingConversation({ style: "turn", ctx: 262144, cutoff: true });
  assert.deepEqual(plain.statuses, ["completed", "completed"]); assert.equal(plain.reasoned.length, 0, "every user-role message would re-render the tool loop before it");
  assert.ok(plain.probes.length >= 2, "discovery still asks the template");
  assert.ok(plain.capacity.length >= 2 && plain.capacity.every(line => JSON.parse(line).pastReasoning === "run" && JSON.parse(line).echo === "none"));
  closeDb(); delete globalThis.sparkSteering;
  const { requests, reasoned: turns, statuses, thoughts } = await thinkingConversation({ style: "turn", ctx: 65536, cutoff: true, env: { SPARK_REASONING_ECHO: "all" } });
  assert.deepEqual(statuses, ["completed", "completed"]);
  assert.ok(turns.length > 0 && turns.every(message => thoughts.has(message.reasoning_content)));
  const run1 = requests.filter(entry => entry.run === 1), followUp = requests.filter(entry => entry.run === 2).at(-1).body.messages;
  const recovered = run1.filter(entry => entry.body.chat_template_kwargs?.enable_thinking === false);
  assert.ok(recovered.length > 0, "output recovery switched thinking off for the rest of the run");
  assert.ok(recovered.every(entry => entry.body.messages.some(message => message.reasoning_content)), "the run's earlier turns still carry their reasoning");
  const run1Reasoning = new Set(run1.flatMap(entry => entry.body.messages.map(message => message.reasoning_content)).filter(Boolean));
  assert.ok(followUp.filter(message => message.reasoning_content).every(message => !run1Reasoning.has(message.reasoning_content)), "the follow-up sends no reasoning of the first run");
  assert.ok(followUp.some(message => message.reasoning_content), "its own read_file turn carries its reasoning");
});

test("no reasoning goes back by default, to a server without a llama.cpp template, or when switched off", async () => {
  for (const [label, options] of [["default", { style: "preserve", ctx: 131072 }], ["default 256k", { style: "all", ctx: 262144 }],
    ["hosted-like", { style: "preserve", ctx: 131072, llama: false, env: { SPARK_REASONING_ECHO: "all" } }], ["off", { style: "all", ctx: 131072, env: { SPARK_REASONING_ECHO: "off" } }]]) {
    const { captured, reasoned: turns, statuses, probes, capacity } = await thinkingConversation(options);
    assert.deepEqual(statuses, ["completed", "completed"], label); assert.equal(turns.length, 0, label);
    if (label === "hosted-like") assert.equal(probes.length, 0, "no /props, no template probe");
    if (label.startsWith("default")) {
      assert.deepEqual(capacity.map(line => [JSON.parse(line).pastReasoning, JSON.parse(line).echo]), capacity.map(() => ["all", "none"]), "the template keeps reasoning, the run sends none");
      // Every warm request leaves the cache where the request before it ended: the turn after it, without its reasoning.
      const rows = slotReplay(captured, options.style);
      assert.deepEqual(rows.slice(1).filter((row, index) => row.prefix !== rows[index].bytes).map(row => `${row.run}.${row.round}`), [], label);
    }
    closeDb(); delete globalThis.sparkSteering;
  }
});

test("a compaction step keeps the current run's newest reasoning within an eighth of the history budget, and the next request extends it", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  // Forced at 64k, where the default sends none, so steps come early.
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "65536", LLM_MAX_TOKENS: "16384", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", SPARK_REASONING_ECHO: "all" });
  const conv = createConversation("Compaction with reasoning"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Read every file.", { runId: entry.run.id });
  // 2.5 KB of reasoning and a small result a turn: the first step only drops reasoning, a later one omits the oldest turns
  // (nothing can be packed).
  const turn = (index) => {
    addMessage(conv.id, "assistant", "", { runId: entry.run.id, reasoning: `REASONING-MARK-${index}: `.padEnd(2500, "r"), toolCalls: JSON.stringify([{ id: `c${index}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${index}.txt` }) } }]) });
    addMessage(conv.id, "tool", JSON.stringify({ path: `f${index}.txt`, text: `${index} `.repeat(400) }), { runId: entry.run.id, toolCallId: `c${index}`, name: "read_file" });
  };
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: true, temperature: .3, maxTokens: 16384, contextTokens: 65536, outputReserve: 16384,
    systemMessagesFirst: true, pastReasoning: "all", runContext: { runId: entry.run.id, block: "Run block." } };
  const marks = (messages) => reasoned(messages).map(text => Number(text.match(/^REASONING-MARK-(\d+)/)[1]));
  const newest = (list, last) => Array.from({ length: list.length }, (_, offset) => last - list.length + 1 + offset);
  const stepBytes = stepBytesFor(cfg);
  let previous, steps = 0, omitting = 0;
  for (let index = 0; index < 160 && !omitting; index++) {
    turn(index);
    const prepared = await prepareMessages(conv.id, index + 1, cfg, temp.path), now = marks(prepared.messages);
    if (prepared.shape.compacted) {
      steps++;
      // Before it every turn since the horizon carried its reasoning: the newest ones, up to the turn before this one.
      const before = marks(previous.messages);
      assert.deepEqual(before, newest(before, index - 1), `before step ${steps} turns ${before[0]}-${before.at(-1)}`);
      // The newest turns keep theirs, as many as an eighth of the history budget holds, the ones before them none.
      const kept = Buffer.byteLength(reasoned(prepared.messages).join(""));
      assert.deepEqual(now, newest(now, index), `after step ${steps} turns ${now[0]}-${now.at(-1)} carry reasoning`);
      assert.ok(now.length < before.length + 1 && kept <= stepBytes && kept + 2500 > stepBytes, `step ${steps}: ${now.length} turns, ${kept} of ${stepBytes} bytes`);
      const state = getAgentState(conv.id), rows = listMessages(conv.id);
      assert.equal(rows[rows.findIndex(row => row.id === state.reasoningFrom) + 1].tool_calls.includes(`"c${now[0]}"`), true, "the horizon: the row before the oldest of them");
      if (prepared.shape.omittedUnits) { omitting++; assert.ok(!state.memory.includes("REASONING-MARK"), "the memory keeps what was done, not the reasoning"); }
    } else if (previous?.shape.compacted) {
      assert.deepEqual(prepared.messages.slice(0, previous.messages.length - 1), previous.messages.slice(0, -1), "the next request extends the step's");
      assert.equal(now.at(-1), index, "and its newest turn carries its reasoning");
    }
    previous = prepared;
  }
  assert.ok(steps >= 2 && omitting === 1, `${steps} steps, the last one omitting turns`);
});

test("history compacted at a smaller window comes back whole without earlier runs' reasoning, and the new run's turns carry theirs", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "131072", LLM_MAX_TOKENS: "16384", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", SPARK_REASONING_ECHO: "all" });
  const conv = createConversation("Restore with reasoning"), turn = (runId, index) => {
    addMessage(conv.id, "assistant", "", { runId, reasoning: `REASONING-MARK-${index}: `.padEnd(2500, "r"), toolCalls: JSON.stringify([{ id: `c${index}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${index}.txt` }) } }]) });
    addMessage(conv.id, "tool", JSON.stringify({ path: `f${index}.txt`, text: `${index} `.repeat(400) }), { runId, toolCallId: `c${index}`, name: "read_file" });
  };
  const config = (runId, contextTokens, extra = {}) => ({ endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: true, temperature: .3, maxTokens: 4096, contextTokens,
    outputReserve: 4096, systemMessagesFirst: true, pastReasoning: "all", runContext: { runId, block: "Run block." }, ...extra });
  // A first run at 32k: its steps omit the oldest turns.
  const first = beginRun(conv.id, temp.path, "test", "test-model");
  addMessage(conv.id, "user", "Read every file.", { runId: first.run.id });
  let request = 0, last;
  for (let index = 0; index < 40 && !getAgentState(conv.id).omittedIds.length; index++) { turn(first.run.id, index); last = await prepareMessages(conv.id, ++request, config(first.run.id, 32768), temp.path); }
  assert.ok(getAgentState(conv.id).omittedIds.length > 0 && reasoned(last.messages).length > 0, "compacted at 32k, the run's newest turns with their reasoning");
  finishRun(first.run.id, "completed"); first.dispose();
  // The next run at 128k: its first request restores the whole history, which is processed again anyway.
  const second = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(second.run.id, "completed"); second.dispose(); });
  const ask = addMessage(conv.id, "user", "Now summarize.", { runId: second.run.id });
  const restored = await prepareMessages(conv.id, ++request, config(second.run.id, 131072, { restoreHistory: true }), temp.path);
  assert.ok(getAgentState(conv.id).omittedIds.length === 0 && restored.messages.filter(message => message.role === "assistant").length >= 10, "restored");
  assert.deepEqual(reasoned(restored.messages), [], "no earlier run's turn carries its reasoning");
  assert.equal(getAgentState(conv.id).reasoningFrom, ask.id, "the horizon: the newest row");
  turn(second.run.id, 99);
  const next = await prepareMessages(conv.id, ++request, config(second.run.id, 131072), temp.path);
  assert.deepEqual(next.messages.slice(0, restored.messages.length - 1), restored.messages.slice(0, -1), "the next request extends the restored one");
  assert.deepEqual(reasoned(next.messages).map(text => text.slice(0, 18)), ["REASONING-MARK-99:"]);
});

// llamaOnly: the model reload below goes through stopLocalServer, which on Linux stops vLLM and leaves the llama.cpp generation alone.
test("a cold start the app sees, its own local server started after the conversation's last run on it, drops earlier runs' reasoning", llamaOnly, async () => {
  useProvider("http://127.0.0.1:1/v1", { SPARK_REASONING_ECHO: "all" });
  const conv = createConversation("Cold starts"), cfg = config();          // local: http://127.0.0.1:8080, the app's own port by default
  addMessage(conv.id, "user", "First"); const first = addMessage(conv.id, "assistant", "Done", { reasoning: "thought" });
  assert.equal(echoAtRunStart(conv.id, cfg), false, "no server of its own runs: taken as warm, even on its port");
  assert.equal(getAgentState(conv.id).reasoningFrom, "");
  ownServer(); delete globalThis.sparkReasoningServed;                     // the app restarts and starts its server
  assert.equal(echoAtRunStart(conv.id, cfg), true, "a new app process has sent nothing to the server it starts");
  assert.equal(getAgentState(conv.id).reasoningFrom, first.id);
  const second = addMessage(conv.id, "user", "Second");
  assert.equal(echoAtRunStart(conv.id, cfg), false, "the same server in the same process keeps the conversation");
  assert.equal(getAgentState(conv.id).reasoningFrom, first.id);
  // A model reload stops the server and starts another: its generation changes (pid null so this process is not stopped).
  globalThis.sparkChatLlama.pid = null; await stopLocalServer({ preserveSelection: true }); globalThis.sparkChatLlama.pid = process.pid;
  assert.equal(echoAtRunStart(conv.id, cfg), true, "a model reload");
  assert.equal(getAgentState(conv.id).reasoningFrom, second.id);
  addMessage(conv.id, "user", "Third"); delete globalThis.sparkReasoningServed; // an app restart
  assert.equal(echoAtRunStart(conv.id, config({ reasoningChoice: "off", reasoningSource: "model" })), true, "a run that sends no reasoning starts cold too");
  assert.equal(getAgentState(conv.id).reasoningFrom, second.id, "but moves nothing");
  assert.equal(echoAtRunStart(conv.id, cfg), false, "and its request reached the server");
  delete globalThis.sparkReasoningServed; delete process.env.SPARK_REASONING_ECHO;
  assert.equal(echoAtRunStart(conv.id, cfg), true, "by default the same cold start (run.capacity logs it)");
  assert.equal(getAgentState(conv.id).reasoningFrom, second.id, "and moves nothing either");
  delete globalThis.sparkReasoningServed; process.env.SPARK_REASONING_ECHO = "all"; process.env.LLAMA_PORT = "18097";
  assert.equal(echoAtRunStart(conv.id, cfg), false, "a server on another port is not the app's own");
  assert.equal(getAgentState(conv.id).reasoningFrom, second.id);
});

test("forced, after an app restart the follow-up sends no earlier reasoning: its first request is processed whole anyway, and its own turns extend it", async () => {
  const { captured, requests, statuses, capacity, conversationId, thoughts } = await thinkingConversation({ style: "preserve", ctx: 131072, restart: true, env: { SPARK_REASONING_ECHO: "all" } });
  assert.deepEqual(statuses, ["completed", "completed"]);
  assert.equal(capacity.filter(line => JSON.parse(line).coldStart === 1).length, 2, "each run.capacity line says so");
  const followUp = requests.filter(entry => entry.run === 2), own = new Set(captured.filter(entry => entry.run === 2).map(entry => entry.reply?.thinking));
  assert.ok(followUp.every(entry => entry.body.messages.every(message => !message.reasoning_content || own.has(message.reasoning_content))), "none of the first run's");
  assert.ok(followUp.at(-1).body.messages.some(message => message.reasoning_content && thoughts.has(message.reasoning_content)), "its own read_file turn carries its reasoning");
  const run1 = listMessages(conversationId).filter(row => row.run_id === listRuns(conversationId)[0].id);
  assert.equal(getAgentState(conversationId).reasoningFrom, listMessages(conversationId).find(row => row.role === "user" && row.run_id === listRuns(conversationId)[1].id).id);
  assert.ok(run1.some(row => row.reasoning), "the rows keep their reasoning; only the prompt leaves it out");
  const rows = slotReplay(captured, "preserve", { cold: true });
  assert.deepEqual(rows.filter(row => row.run === 2).slice(1).map(row => row.exact), [true], "the follow-up's next request extends its first");
});
