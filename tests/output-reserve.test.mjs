import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, scriptedProvider, statedLimit, text } from "./prefixReplayKit.mjs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/db.ts";
import { compactionBudget, plannedOutputReserve } from "../lib/contextPolicy.ts";
import { estimateTokens } from "../lib/context.ts";
import { runChat } from "../lib/llm.ts";

/**
 * Adaptive output reservation (lib/contextPolicy.ts): below 64k the history is planned against a quarter of the window
 * for the response instead of the whole output ceiling, each request still gets what its prompt leaves up to the
 * ceiling, and the optional compacted memory never takes the planned reserve.
 */
const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test("the planned reserve is a quarter of a small window, at least 4 KiB, at most the ceiling and a third of what the tools leave; from 64k the ceiling", () => {
  assert.equal(plannedOutputReserve(32768, 16384, 7000), 8192);
  assert.equal(plannedOutputReserve(49152, 16384, 7000), 12288);
  assert.equal(plannedOutputReserve(14336, 8192, 1000), 4096, "at least 4 KiB");
  assert.equal(plannedOutputReserve(32768, 1200, 7000), 1200, "never more than the run's ceiling");
  assert.equal(plannedOutputReserve(65536, 16384, 7000), 16384, "from 64k the whole ceiling, as before");
  assert.equal(plannedOutputReserve(262144, 16384, 7000), 16384);
  assert.equal(plannedOutputReserve(16384, 4096, 7090), 2756, "at 16k a third of what the catalog leaves, so a compaction step keeps some history");
  assert.equal(plannedOutputReserve(32768, 16384, 9090), 7551, "a large catalog lowers it at 32k too");
  assert.equal(compactionBudget(65536, 7090, 16384), 65536 - 7090 - 1024 - 16384, "64k keeps the budget it had");
  assert.equal(compactionBudget(32768, 7090, 16384), 32768 - 7090 - 1024 - 8192, "at 32k about twice the 8,270 tokens the whole ceiling left");
});

const LINE = (name) => `${name}: measurement row with a value and a short status note, all within range.\n`;
/** A scripted run of read_file rounds, one file per round (`sizes[i]` bytes), then an answer; returns the requests and log. */
async function readRounds({ ctx, sizes, followup = false }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace"), logs = join(temp.path, "logs");
  mkdirSync(workspace, { recursive: true });
  sizes.forEach((bytes, index) => writeFileSync(join(workspace, `f${index + 1}.txt`), LINE(`f${index + 1}`).repeat(Math.floor(bytes / LINE(`f${index + 1}`).length)) + `END-OF-f${index + 1}\n`));
  const steps = [...sizes.map((_, index) => ({ label: `read f${index + 1}`, reply: call("read_file", { path: `f${index + 1}.txt` }) })), { label: "answer", reply: { content: "No unusual rows." } }];
  const provider = await scriptedProvider({ llama: true, ctx, runs: [steps,
    ...(followup ? [[{ label: "look at directory", reply: call("list_files", {}) }, { label: "summary", reply: { content: "The earlier inspection found no unusual rows." } }]] : [])] });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: String(sizes.length + 5), AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: logs, SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversation = createConversation("Read rounds");
  addMessage(conversation.id, "user", `Read f1.txt to f${sizes.length}.txt one by one and report anything unusual.`);
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace });
  let followupOutcome, followupFrom;
  if (followup) {
    followupFrom = provider.captured.length;
    provider.nextRun();
    addMessage(conversation.id, "user", "Summarize the earlier findings. Check the directory names, but do not read the files again.");
    followupOutcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace });
  }
  const lines = readFileSync(join(logs, "spark-chat.log"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  return { outcome, followupOutcome, followupFrom, captured: provider.captured, reads: listMessages(conversation.id).filter(row => row.role === "tool" && row.name === "read_file"),
    capacity: lines.find(line => line.event === "run.capacity"), steps: lines.filter(line => line.event === "context.compacted") };
}
/** The rounds whose read_file result a request sends (whole, or as a packed view that keeps an excerpt), and those it
 * sends whole (with the file's last line). */
function reads(messages) {
  const results = messages.filter(message => message.role === "tool" && message.name === "read_file").map(message => text(message.content));
  return { sent: results.map(content => Number(content.match(/"path":"f(\d+)\.txt"/)?.[1])), whole: results.map(content => Number(content.match(/END-OF-f(\d+)/)?.[1])) };
}

// Current coherent source may borrow the soft 8k reserve while retaining at
// least 4k for implementation. Preserve this deliberate policy separately from
// the optional old-history test below; do not force compaction if these bytes fit.
test("32k: 20 current-source reads keep their last 8 results and a 4k implementation reply without repeated compaction", async t => {
  const large = new Set([2, 5]), sizes = Array.from({ length: 20 }, (_, index) => large.has(index + 1) ? 12000 : 900);
  const run = await readRounds({ ctx: 32768, sizes });
  t.diagnostic(JSON.stringify({ compactions: run.steps.length, reserve: run.capacity.outputReserve,
    maxInput: Math.max(...run.captured.map(entry => estimateTokens(entry.body.messages))),
    toolTokens: Math.ceil(Buffer.byteLength(JSON.stringify(run.captured[0].body.tools)) / 3),
    minOutput: Math.min(...run.captured.map(entry => entry.body.max_tokens)) }));
  assert.equal(run.outcome.status, "completed");
  assert.equal(run.captured.length, 21);
  assert.ok(run.capacity.outputReserve >= 4096 && run.capacity.outputReserve <= 8192, `the planned reserve is ${run.capacity.outputReserve}`);
  assert.ok(run.steps.length <= 1, "a coherent source batch must not repeatedly compact");
  for (const [index, entry] of run.captured.entries()) {
    const messages = entry.body.messages, { sent, whole } = reads(messages);
    // Request k (from 0) follows k rounds; the small results among its last 8 are whole, the large ones at least packed.
    for (let round = index; round > Math.max(0, index - 8); round--) {
      assert.ok(sent.includes(round), `request ${index + 1} sends round ${round}'s result`);
      if (!large.has(round)) assert.ok(whole.includes(round), `request ${index + 1} sends round ${round}'s result whole`);
    }
    assert.ok(entry.body.max_tokens >= 4096, `request ${index + 1}: max_tokens ${entry.body.max_tokens} is below the source-retention reply floor`);
    assert.ok(estimateTokens(messages) + Math.ceil(Buffer.byteLength(JSON.stringify(entry.body.tools)) / 3) + entry.body.max_tokens <= 32768,
      `request ${index + 1}: actual serialized wire and reply must fit the physical context`);
    assert.ok(statedLimit(messages) <= entry.body.max_tokens, `request ${index + 1} states no more than max_tokens`);
    assert.equal(messages[0].content, run.captured[0].body.messages[0].content, "the head never changes");
  }
  for (const round of large) assert.ok(run.reads[round - 1].content.includes(`END-OF-f${round}`), "Compaction preserves the original large result in the journal");
  assert.ok(run.captured.slice(0, 2).every(entry => entry.body.max_tokens === 16384), "while the prompt leaves room, a request gets the whole ceiling");
});

test("32k: optional earlier-turn history really compacts and leaves the full planned reply reserve", async t => {
  const sizes = Array.from({ length: 20 }, (_, index) => [2, 5].includes(index + 1) ? 12000 : 900);
  const run = await readRounds({ ctx: 32768, sizes, followup: true });
  assert.equal(run.outcome.status, "completed"); assert.equal(run.followupOutcome.status, "completed");
  const previous = run.captured.slice(0, run.followupFrom), later = run.captured.slice(run.followupFrom);
  assert.equal(previous.length, 21); assert.equal(later.length, 2);
  assert.equal(run.steps.length, 1, "the earlier source batch must exercise a real compaction when it becomes optional history");
  assert.equal(run.reads.length, 20, "compaction must not make the follow-up repeat the original reads");
  assert.ok(later.some(entry => reads(entry.body.messages).sent.length < 20), "earlier results were actually removed from the transmitted window");
  for (const entry of later) {
    assert.ok(entry.body.max_tokens >= run.capacity.outputReserve, `optional history must yield to the planned ${run.capacity.outputReserve}-token reply`);
    assert.ok(statedLimit(entry.body.messages) <= entry.body.max_tokens);
    assert.ok(estimateTokens(entry.body.messages) + Math.ceil(Buffer.byteLength(JSON.stringify(entry.body.tools)) / 3) + entry.body.max_tokens <= 32768);
    assert.equal(entry.body.messages[0].content, previous[0].body.messages[0].content, "compaction never rewrites the head");
  }
  for (let i = 0; i < 20; i++) assert.ok(run.reads[i].content.includes(`END-OF-f${i + 1}`), "exact original results remain in the journal");
  t.diagnostic(JSON.stringify({ compactions: run.steps.length, reserve: run.capacity.outputReserve, followupOutputs: later.map(entry => entry.body.max_tokens) }));
});

// At 16k every request is near the edge: before the planned reserve, a rebuilt memory took the response's room and left
// it about 1.7k tokens, told as 1,024. Now only the app's envelope labels (a few dozen tokens) may come out of it.
test("16k: the compacted memory never takes the response's planned reserve", async () => {
  const run = await readRounds({ ctx: 16384, sizes: Array.from({ length: 8 }, () => 1200) });
  assert.equal(run.outcome.status, "completed");
  assert.equal(run.reads.length, 8);
  for (const [index, result] of run.reads.entries()) {
    assert.equal(result.state, "done", "Hypothetical future memory must not make physically fitting small reads fail");
    assert.ok(result.content.includes(`END-OF-f${index + 1}`), "Each small file is actually returned through its last line");
  }
  assert.ok(run.steps.length > 0, "a 16k window compacts");
  const reserve = run.capacity.outputReserve;
  assert.ok(reserve >= 2048, `the planned reserve is ${reserve}`);
  for (const [index, entry] of run.captured.entries()) {
    assert.ok(entry.body.max_tokens >= reserve - 128, `request ${index + 1}: max_tokens ${entry.body.max_tokens}, planned reserve ${reserve}`);
    assert.ok(statedLimit(entry.body.messages) <= entry.body.max_tokens);
    assert.ok(statedLimit(entry.body.messages) >= 2048, "the model is told at least 2 KiB");
  }
});
