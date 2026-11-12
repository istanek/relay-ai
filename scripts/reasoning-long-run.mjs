// One long run of a thinking model on llama.cpp, with and without its reasoning sent back (lib/prompt/reasoningEcho.ts).
//
// scripts/prefix-replay.mjs --thinking replays short conversations through the chat route; this plays one run of many
// rounds straight through prepareMessages, so compaction steps come as they would in a long agent run. Each round is one
// read_file call (or write_file with --args) with its reasoning and result. The requests are slot-replayed with a
// Qwen3.8-like template (tests/prefixReplayKit.mjs, every turn renders its reasoning), for reasoning not sent back (the
// app's default) and sent back (SPARK_REASONING_ECHO=all, which in one run is every turn of it until a compaction step).
// Per variant: compaction steps, warm requests that extend the whole cache, KB processed warm (full attention / hybrid
// with checkpoints every 1024 tokens; llama-server b10360 also saves one a few tokens before the end of every prompt, so
// for a turn sent without its reasoning the attention figure is the closer one), every prompt together, the mean prompt
// (what a cold start at a random request processes, and roughly the context decoding attends to) and the largest, and
// the reasoning in a prompt, mean and largest.
//
//   node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/reasoning-long-run.mjs
//     [--runs=ctx/rounds/reasoning/result/args,...] [--variants=off,all]
//
// Nothing here touches a real profile: SPARK_CHAT_DB is :memory:, logging is off, the workspace and agent home are fresh
// folders under tests/.tmp/speed-design/ and are removed at the end.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installReplayClock, slotReplay } from "../tests/prefixReplayKit.mjs";

installReplayClock();
const argv = process.argv.slice(2);
const option = (name, fallback) => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
// Reads with light and heavy results, writes with large arguments; at 128k and 256k, 60 to 200 rounds.
const RUNS = option("runs", ["131072/60/2000/3000/0", "131072/120/3000/1000/0", "131072/120/3000/6000/0", "262144/100/2000/3000/0", "262144/200/3000/1000/0",
  "131072/60/1500/1000/6000", "131072/120/2000/500/3000", "262144/200/2000/500/3000"].join(",")).split(",").map(spec => spec.split("/").map(Number));
const VARIANTS = option("variants", "off,all").split(",");

const repo = resolve(fileURLToPath(new URL("../", import.meta.url)));
const scratch = join(repo, "tests", ".tmp", "speed-design");
mkdirSync(scratch, { recursive: true });
for (const key of Object.keys(process.env)) if (/^LLM_|^REDUCER_|^TYPESAFE_|^X_SEARCH_|^SPARK_MCP_SERVERS$|^IMAGE_GENERATOR_|^SPARK_CHAT_CONFIG_FILE$|^SPARK_REASONING_ECHO/.test(key)) delete process.env[key];
Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_LOG_DIR: "", SPARK_DEFAULT_TEAM: "presets", AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false", OLLAMA_LAN_DISCOVERY: "false" });

const { useProvider } = await import("../tests/helpers.mjs");
const { addMessage, closeDb, createConversation, finishRun, getAgentState, saveRunContextBlock } = await import("../lib/storage/db.ts");
const { beginRun } = await import("../lib/agent/runs.ts");
const { prepareMessages } = await import("../lib/prompt/assembly.ts");
const { resolveEndpoint } = await import("../lib/models/provider.ts");
const { getBot } = await import("../lib/team/bots.ts");
const { systemMessagesFirst } = await import("../lib/models/messageOrder.ts");

async function longRun([ctx, rounds, reasoning, result, args], echo) {
  const temp = mkdtempSync(join(scratch, "long-run-")), workspace = join(temp, "workspace");
  mkdirSync(workspace, { recursive: true });
  try {
    useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp, "agent"), SPARK_MCP_SERVERS: "", SPARK_REASONING_ECHO: echo });
    const bot = getBot("spark"), snapshot = JSON.stringify({ id: bot.id }), conversation = createConversation("Long thinking run");
    const entry = beginRun(conversation.id, workspace, "test", "test-model"), block = "Run 1 started.";
    saveRunContextBlock(entry.run.id, block);
    const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: true, temperature: .3, maxTokens: 16384, contextTokens: ctx, outputReserve: 16384,
      systemMessagesFirst: true, pastReasoning: "all", runContext: { runId: entry.run.id, block } };
    addMessage(conversation.id, "user", "Work through the task.", { runId: entry.run.id });
    const name = args ? "write_file" : "read_file", tools = [{ type: "function", function: { name, parameters: {} } }], captured = [];
    let steps = 0, sent = 0, most = 0;
    for (let round = 1; round <= rounds; round++) {
      const prepared = await prepareMessages(conversation.id, round, cfg, workspace, undefined, undefined, 1, bot);
      if (getAgentState(conversation.id).compaction?.atRequest === round) steps++;
      const carried = prepared.messages.reduce((n, message) => n + Buffer.byteLength(message.reasoning_content ?? ""), 0);
      sent += carried; most = Math.max(most, carried);
      const call = `c${round}`, input = args ? { path: `f${round}.txt`, content: `${round} `.padEnd(args, "y") } : { path: `f${round}.txt` };
      const thought = `Reasoning of round ${round}: `.padEnd(reasoning, "r");
      captured.push({ run: 1, round, step: "", body: { messages: systemMessagesFirst(prepared.messages), tools, chat_template_kwargs: { enable_thinking: true } }, reply: { thinking: thought, calls: [{ name, args: input }] } });
      addMessage(conversation.id, "assistant", "", { runId: entry.run.id, botSnapshot: snapshot, reasoning: thought,
        toolCalls: JSON.stringify([{ id: call, type: "function", function: { name, arguments: JSON.stringify(input) } }]) });
      addMessage(conversation.id, "tool", JSON.stringify({ path: input.path, text: "x".repeat(result) }), { runId: entry.run.id, toolCallId: call, name });
    }
    finishRun(entry.run.id, "completed"); entry.dispose();
    const rows = slotReplay(captured, "preserve", { minStep: 1024 }), warm = rows.slice(1), prompts = rows.reduce((n, row) => n + row.bytes, 0);
    return { steps, exact: warm.filter(row => row.exact).length, warm: warm.length, attention: warm.reduce((n, row) => n + row.attention, 0), hybrid: warm.reduce((n, row) => n + row.hybrid, 0),
      prompts, meanPrompt: prompts / rows.length, maxPrompt: Math.max(...rows.map(row => row.bytes)), meanReasoning: sent / rounds, maxReasoning: most };
  } finally {
    closeDb();
    if (relative(scratch, temp).startsWith("long-run-")) rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const kb = (bytes) => String(Math.round(bytes / 1024)).padStart(5);
console.log("=== One long run of a thinking model on llama.cpp, Qwen3.8-like template. off: reasoning not sent back (the app's default); all: sent back");
console.log("    (SPARK_REASONING_ECHO=all). KB processed warm: full attention / hybrid 1024. mean prompt: what a cold start at a random request processes.");
console.log("  ctx    rounds reasoning result args | echo steps   exact | warm KB attn / 1024 | prompts KB | prompt KB mean / max | reasoning KB mean / max");
for (const run of RUNS) for (const echo of VARIANTS) {
  const [ctx, rounds, reasoning, result, args] = run, item = await longRun(run, echo);
  console.log(`  ${String(ctx).padEnd(6)} ${String(rounds).padStart(6)} ${String(reasoning).padStart(9)} ${String(result).padStart(6)} ${String(args).padStart(4)} | ${echo.padEnd(4)} ${String(item.steps).padStart(5)} ${`${item.exact}/${item.warm}`.padStart(7)} |      ${kb(item.attention)} / ${kb(item.hybrid)} |      ${kb(item.prompts)} |        ${kb(item.meanPrompt)} / ${kb(item.maxPrompt)} |          ${kb(item.meanReasoning)} / ${kb(item.maxReasoning)}`);
}
