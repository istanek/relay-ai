// The limit on a thought that goes on although the request asked for none (OFF_THINKING_LIMIT, lib/models/reasoning.ts).
// Terminal-Bench, 2026-12-23, GLM-5.3-Flash behind vLLM: a response went wholly on thinking, the recovery switched
// thinking off, the server thought another 16,380 tokens to the response limit and the run ended. The switch was ignored
// there, the lowest effort beside it shortened the thinking without bounding it, and nothing in the app did.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { runChat } from "../lib/agent/llm.ts";
import { canRecoverOutput } from "../lib/agent/runLoopTurn.ts";
import { OUTPUT_RECOVERY_HINT, THINKING_LIMIT_HINT, THINKING_OFF_STRICT_HINT } from "../lib/agent/outputBudget.ts";
import { clearModelContextCache } from "../lib/models/modelContext.ts";
import { streamTurn } from "../lib/models/provider.ts";
import { OFF_THINKING_LIMIT, THINKING_BUDGET, THINKING_CHARS_PER_TOKEN } from "../lib/models/reasoning.ts";
import { fakeProvider, recoveryNote, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  closeDb(); for (const close of cleanup.splice(0).reverse()) await close();
  clearModelContextCache();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const PIECE = "Once more from the start, weighing every case. ".repeat(20), LIMIT_CHARS = OFF_THINKING_LIMIT * THINKING_CHARS_PER_TOKEN;
/** Enough pieces to pass the limit twice over, so a request that is read to its end is told from one that was ended. */
const PIECES = Math.ceil(LIMIT_CHARS * 2 / PIECE.length);
const asksOff = body => body.chat_template_kwargs?.enable_thinking === false;
const sent = body => [body.chat_template_kwargs?.enable_thinking, body.reasoning_effort];

/** Thinks `pieces` pieces, then says `answer`, or nothing and ends at the response limit. Records whether the app left first. */
async function think(response, seen, { pieces = PIECES, answer } = {}) {
  const row = { written: 0, left: false }; seen.push(row);
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.on("close", () => { if (!response.writableEnded) row.left = true; });
  for (; row.written < pieces && !row.left; row.written++) {
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: PIECE } }] })}\n\n`);
    await new Promise(resolve => setTimeout(resolve, 4));
  }
  if (row.left) return;
  if (answer) response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`);
  response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: answer ? "stop" : "length" }], usage: { prompt_tokens: 100, completion_tokens: 50 } })}\n\ndata: [DONE]`);
}

/** One chat with a server that ignores the switch and the effort. `act(body)`: what it does instead of thinking on, if anything. */
async function chat(model, act = () => undefined, env = {}) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const seen = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] }));
    const instead = act(body);
    if (instead?.pieces) return think(response, seen, instead);
    return instead ? (seen.push({ written: 0, left: false }), reply(response, instead)) : think(response, seen);
  });
  cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", LLM_ENABLE_THINKING: "true", LLM_CHAT_TEMPLATE_KWARGS: "1", AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  const conversation = createConversation("A server that thinks although it was asked not to");
  addMessage(conversation.id, "user", "Which of the two numbers is larger, 17 or 71?");
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model, workspace: temp.path });
  const rows = listMessages(conversation.id);
  const recoveries = rows.filter(row => row.role === "tool" && row.name === "recover_output").map(row => JSON.parse(row.content));
  return { outcome, rows, recoveries, seen, requests: provider.requests.filter(body => body.stream) };
}
const told = (body, hint) => (recoveryNote(body.messages, "recover_output") ?? "").includes(hint);

test("a thought that goes on with thinking switched off is ended at the limit, and the run takes one more, different step", async () => {
  const answer = "71 is larger.";
  const { outcome, rows, recoveries, seen, requests } = await chat("glm-endless", body => told(body, THINKING_OFF_STRICT_HINT) ? { content: answer } : undefined);
  assert.equal(outcome.status, "completed", outcome.reason);
  assert.equal(rows.at(-1).content, answer);
  // The first request thinks as the connection is set, to the response limit. The recovery switches thinking off; that
  // request is ended at its first thought and asked again with the lowest effort, and the server thinks all the same.
  assert.deepEqual(requests.map(sent), [[true, undefined], [false, undefined], [false, "low"], [false, "low"]]);
  assert.equal(seen[0].left, false, "a request that may think is read to its end, as before");
  assert.equal(seen[2].left, true, "the request that asked for no thinking was ended");
  assert.ok(seen[2].written * PIECE.length > LIMIT_CHARS - PIECE.length && seen[2].written < PIECES, `soon after the limit: ${seen[2].written} of ${PIECES}`);
  // Two recoveries, each with its own instruction; the second says what happened.
  assert.deepEqual(recoveries.map(row => row.instruction), [OUTPUT_RECOVERY_HINT, THINKING_OFF_STRICT_HINT]);
  assert.equal(recoveries[1].detail, "Thinking was switched off, and the model still thought past 2,048 tokens without an answer or a tool call, so the request was ended there. "
    + "Trying one very small step; nothing was executed and the response limit is unchanged.");
  assert.equal(recoveries[1].noActionExecuted, true);
});

test("a server that never stops thinking is asked a bounded number of times, and the last request is read to its end", async () => {
  const { outcome, recoveries, seen, requests } = await chat("glm-never");
  assert.equal(outcome.status, "budget_exhausted");
  assert.equal(recoveries.length, 2, "two recoveries at most for unchanged work");
  assert.equal(requests.length, 4, "the first, the watched one, the one with the effort and the last one");
  // Nothing follows the last one, so ending it early could only lose an answer: a recovered request of the benchmark
  // thought 15,576 of 16,384 tokens and then answered.
  assert.equal(seen.at(-1).left, false); assert.equal(seen.at(-1).written, PIECES);
  assert.match(outcome.reason, /per-response output token limit .*2 automatic recoveries were already attempted/s);
});

test("the last request may still answer after a long thought", async () => {
  const answer = "71, after all of that.";
  const { outcome, rows, seen } = await chat("glm-late", body => told(body, THINKING_OFF_STRICT_HINT) ? { pieces: PIECES, answer } : undefined);
  assert.equal(outcome.status, "completed", outcome.reason);
  assert.equal(rows.at(-1).content, answer);
  assert.equal(seen.at(-1).written, PIECES);
});

test("with Reasoning set to Off the first request is ended at the limit too, and asked for the next step", async () => {
  const { outcome, recoveries, seen, requests } = await chat("glm-off", body => told(body, THINKING_LIMIT_HINT) ? { content: "71." } : undefined, { LLM_TEST_REASONING: "off" });
  assert.equal(outcome.status, "completed", outcome.reason);
  assert.deepEqual(requests.map(sent), [[false, undefined], [false, "low"], [false, "low"]]);
  assert.deepEqual(seen.map(row => row.left), [true, true, false]);
  assert.deepEqual(recoveries.map(row => row.instruction), [THINKING_LIMIT_HINT]);
  assert.match(recoveries[0].detail, /^Thinking was switched off, and the model still thought past 2,048 tokens .*Asking for the next step again;/);
});

test("a server that honours the switch, or thinks a while and answers, is read as before", async () => {
  const honours = await chat("glm-honours", body => asksOff(body) ? { content: "71." } : undefined);
  assert.equal(honours.outcome.status, "completed", honours.outcome.reason);
  assert.deepEqual(honours.requests.map(sent), [[true, undefined], [false, undefined]]);
  assert.deepEqual(honours.recoveries.map(row => row.instruction), [OUTPUT_RECOVERY_HINT]);
  closeDb();
  const short = Math.floor(LIMIT_CHARS / PIECE.length);
  const brief = await chat("glm-brief", body => asksOff(body) ? { pieces: short, answer: "71 it is." } : undefined);
  assert.equal(brief.outcome.status, "completed", brief.outcome.reason);
  assert.equal(brief.seen.at(-1).left, false, "a thought within the limit is not ended");
  assert.equal(brief.recoveries.length, 1);
});

test("the limit holds only where the caller has another step, and only for a request that could have been without thinking", async () => {
  const seen = [], server = await fakeProvider((body, response) => think(response, seen));
  cleanup.push(() => server.close());
  const endpoint = { id: "vllm", label: "vLLM", baseUrl: server.url, type: "openai", apiKey: "not-needed" };
  const ask = async (model, extra, mayEndThought) => {
    const asked = [];
    const turn = await streamTurn([{ role: "user", content: "Hi." }], { endpoint, model, maxTokens: 4096, temperature: 0, enableThinking: false, reasoningChoice: "off", reasoningSource: "bot", ...extra },
      { onDelta() {}, onThinking() {}, useTools: false, ...(mayEndThought === undefined ? {} : { mayEndThought: () => { asked.push(true); return mayEndThought; } }) });
    return { turn, asked: asked.length, left: seen.at(-1).left };
  };
  const ended = await ask("a", {}, true);
  assert.deepEqual([ended.turn.finishReason, ended.turn.thinkingLimit, ended.turn.thinkingOff, ended.asked], ["length", OFF_THINKING_LIMIT, true, 1]);
  const kept = await ask("a", {}, false);
  assert.deepEqual([kept.turn.finishReason, kept.turn.thinkingLimit, kept.asked, kept.left], ["length", undefined, 1, false], "asked once, then read to its end");
  const closing = await ask("a", {});
  assert.deepEqual([closing.turn.thinkingLimit, closing.left], [undefined, false], "a caller that takes no further step");
  // gpt-oss: its template has no switch, so Off is its lowest effort and its thinking is what was asked for.
  const lowest = await ask("gpt", { template: { thinks: true, effort: { values: ["low", "medium", "high"], default: "medium" } } }, true);
  assert.deepEqual([lowest.turn.thinkingLimit, lowest.asked, lowest.left], [undefined, 0, false]);
  const thinks = await ask("a", { enableThinking: true, reasoningChoice: "on" }, true);
  assert.deepEqual([thinks.turn.thinkingLimit, thinks.asked, thinks.left], [undefined, 0, false], "a request that may think");
  assert.equal(OFF_THINKING_LIMIT, THINKING_BUDGET.medium);
});

test("one more recovery in a row is for a thought that was ended with thinking off, after a response that went on thinking", () => {
  const row = { outputRecoveries: 1, round: 4, maxRounds: 8, lastRecoveryRound: 3, lastOutputKind: "reasoning", currentKind: "reasoning" };
  assert.equal(canRecoverOutput({ ...row, thinkingOff: true }), true);
  assert.equal(canRecoverOutput(row), false, "a second response cut off at its limit ends the run, as before");
  for (const over of [{ outputRecoveries: 2 }, { round: 7, lastRecoveryRound: 6 }, { lastOutputKind: "prose" }, { lastOutputKind: "tool" }]) {
    assert.equal(canRecoverOutput({ ...row, thinkingOff: true, ...over }), false, JSON.stringify(over));
  }
});
