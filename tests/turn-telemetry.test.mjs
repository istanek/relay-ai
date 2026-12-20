import test from "node:test";
import assert from "node:assert/strict";
import { markBudget, markDispatch, markEnd, markHeaders, markToken, newTurnTelemetry, readAnthropicUsage, readBuild, readLlamaTimings, readOllamaDone, readOpenAiUsage, turnLogFields } from "../lib/models/turnTelemetry.ts";
import { THINKING_BUDGET_MESSAGE } from "../lib/models/reasoning.ts";

/** A clock the test advances by hand. */
function clock(start = 1000) {
  let now = start;
  return { now: () => now, advance: ms => { now += ms; } };
}
const fresh = () => newTurnTelemetry(clock().now);

test("llama.cpp usage and timings map to prompt, cache reuse, prefill, output, decode and build", () => {
  const t = fresh();
  readOpenAiUsage(t, { prompt_tokens: 47880, completion_tokens: 612, total_tokens: 48492, prompt_tokens_details: { cached_tokens: 46950 } });
  readLlamaTimings(t, { cache_n: 46950, prompt_n: 930, prompt_ms: 640.2, prompt_per_second: 1452.7, predicted_n: 612, predicted_ms: 8290.4, predicted_per_second: 73.8, draft_n: 40, draft_n_accepted: 31 });
  readBuild(t, "b6123-8a1f2c3");
  assert.equal(t.source, "llama.cpp");
  assert.equal(t.promptTokens, 47880); assert.equal(t.cachedTokens, 46950); assert.equal(t.prefillTokens, 930); assert.equal(t.prefillMs, 640.2);
  assert.equal(t.outputTokens, 612); assert.equal(t.decodeMs, 8290.4); assert.equal(t.draftTokens, 40); assert.equal(t.draftAccepted, 31);
  assert.equal(t.build, "b6123-8a1f2c3");
  readOpenAiUsage(t, { completion_tokens: 612 });
  assert.equal(t.promptTokens, 47880, "A later chunk without the field keeps the reported value; values are assigned, never summed.");
  readBuild(t, "b6123 <script>".padEnd(80, "x"));
  assert.ok(t.build.length <= 40 && /^[\w.+-]+$/.test(t.build), "The build is kept as a short id.");
});

test("an older llama.cpp build without cache_n derives the reused tokens from the whole prompt", () => {
  const t = fresh();
  readOpenAiUsage(t, { prompt_tokens: 30000, completion_tokens: 400 });
  readLlamaTimings(t, { prompt_n: 1200, prompt_ms: 900, predicted_n: 400, predicted_ms: 5000 });
  assert.equal(t.cachedTokens, 28800); assert.equal(t.prefillTokens, 1200);
  const noUsage = fresh();
  readLlamaTimings(noUsage, { prompt_n: 1200, predicted_n: 7 });
  assert.equal(noUsage.cachedTokens, null, "Without the whole prompt the reuse is unknown.");
  assert.equal(noUsage.outputTokens, 7, "timings fill the output count when usage is missing");
});

test("native Ollama durations are nanoseconds; the processed share is known only with the cached count", () => {
  const t = fresh();
  readOllamaDone(t, { done: true, total_duration: 9_900_000_000, load_duration: 5_025_959, prompt_eval_count: 26000, prompt_eval_cached_count: 25000, prompt_eval_duration: 700_000_000, eval_count: 290, eval_duration: 4_709_213_000 });
  assert.equal(t.promptTokens, 26000); assert.equal(t.cachedTokens, 25000); assert.equal(t.prefillTokens, 1000);
  assert.equal(t.prefillMs, 700); assert.equal(t.outputTokens, 290); assert.equal(t.decodeMs, 4709); assert.equal(t.loadMs, 5);
  const older = fresh();
  readOllamaDone(older, { done: true, prompt_eval_count: 26, prompt_eval_duration: 2_000_000, eval_count: 5 });
  assert.equal(older.cachedTokens, null); assert.equal(older.prefillTokens, null); assert.equal(older.prefillMs, 2);
});

test("Anthropic keeps the cache read and write split while the prompt stays their sum", () => {
  const t = fresh();
  readAnthropicUsage(t, { input_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 20, output_tokens: 1 });
  readAnthropicUsage(t, { output_tokens: 50 });
  assert.equal(t.promptTokens, 150); assert.equal(t.cachedTokens, 30); assert.equal(t.cacheWriteTokens, 20); assert.equal(t.outputTokens, 50);
});

test("a gateway that passes the OpenAI shape through reports cached and reasoning tokens; Ollama /v1 reports neither", () => {
  const gateway = fresh();
  readOpenAiUsage(gateway, { prompt_tokens: 31000, completion_tokens: 900, prompt_tokens_details: { cached_tokens: 30720 }, completion_tokens_details: { reasoning_tokens: 700 } });
  assert.equal(gateway.cachedTokens, 30720); assert.equal(gateway.reasoningTokens, 700); assert.equal(gateway.decodeMs, null);
  const cloud = fresh();
  readOpenAiUsage(cloud, { prompt_tokens: 31000, completion_tokens: 900, total_tokens: 31900 });
  assert.equal(cloud.cachedTokens, null); assert.equal(cloud.reasoningTokens, null); assert.equal(cloud.prefillTokens, null);
});

test("garbage payloads never throw and leave every field unknown", () => {
  const t = fresh();
  for (const value of [undefined, null, "x", 42, [], { prompt_tokens: "12", completion_tokens: -1, prompt_tokens_details: null, completion_tokens_details: "no" }, { prompt_tokens: NaN, completion_tokens: Infinity }]) {
    readOpenAiUsage(t, value); readLlamaTimings(t, value); readOllamaDone(t, value); readAnthropicUsage(t, value);
  }
  readLlamaTimings(t, { cache_n: -5, prompt_n: "930", prompt_ms: null });
  readOllamaDone(t, { prompt_eval_count: -1, eval_duration: "5" });
  readAnthropicUsage(t, { input_tokens: "100", cache_read_input_tokens: -3 });
  for (const value of [undefined, null, 42, {}, "   ", "<>!"]) readBuild(t, value);
  for (const key of ["promptTokens", "cachedTokens", "cacheWriteTokens", "prefillTokens", "prefillMs", "outputTokens", "reasoningTokens", "decodeMs", "loadMs", "draftTokens", "draftAccepted", "build"]) assert.equal(t[key], null, key);
});

test("the clock measures from dispatch: first token, first answer and stream end, idempotently", () => {
  const time = clock(), t = newTurnTelemetry(time.now);
  time.advance(30); markDispatch(t);          // a failed attempt
  time.advance(300); markDispatch(t);         // the retry that answered
  time.advance(12); markHeaders(t);
  time.advance(400); markToken(t, "reasoning");
  time.advance(100); markToken(t, "reasoning");
  time.advance(900); markToken(t, "tool");
  time.advance(50); markToken(t, "content");
  time.advance(2000); markEnd(t);
  time.advance(5000); markEnd(t); markToken(t, "content");
  assert.equal(t.attempts, 2); assert.equal(t.waitMs, 330); assert.equal(t.headersMs, 12);
  assert.equal(t.ttftMs, 412); assert.equal(t.firstContentMs, 1412); assert.equal(t.streamMs, 3462);
  assert.ok(t.ttftMs <= t.firstContentMs && t.firstContentMs <= t.streamMs);
  const thinkingOnly = newTurnTelemetry(time.now);
  markDispatch(thinkingOnly); time.advance(10); markToken(thinkingOnly, "reasoning"); time.advance(90); markEnd(thinkingOnly);
  assert.equal(thinkingOnly.ttftMs, 10); assert.equal(thinkingOnly.firstContentMs, null, "A reasoning-only round never started its answer.");
  // A request that began to think and was asked again (lib/models/provider.ts streamCompatible): the first deltas are
  // those of the attempt that answered.
  const again = newTurnTelemetry(time.now);
  markDispatch(again); time.advance(40); markToken(again, "reasoning"); time.advance(60); markToken(again, "content");
  time.advance(100); markDispatch(again); time.advance(7); markHeaders(again); time.advance(13); markToken(again, "content"); time.advance(30); markEnd(again);
  assert.deepEqual([again.attempts, again.headersMs, again.ttftMs, again.firstContentMs, again.streamMs], [2, 7, 20, 20, 50]);
  const never = newTurnTelemetry(time.now); markToken(never, "content"); markEnd(never);
  assert.deepEqual([never.attempts, never.streamMs, never.ttftMs], [0, null, null], "A request that was never dispatched has no timings.");
  assert.deepEqual(Object.keys(t).sort(), ["attempts", "build", "cacheWriteTokens", "cachedTokens", "decodeMs", "draftAccepted", "draftTokens", "firstContentMs", "headersMs", "loadMs", "outputTokens",
    "prefillMs", "prefillTokens", "promptTokens", "reasoningBudget", "reasoningTokens", "source", "streamMs", "ttftMs", "waitMs"], "Raw clock readings stay out of the record.");
});

test("llama.cpp's build in every chunk counts the thinking of a stream cut short; a thought the budget cut counts as its budget", () => {
  // b10360 names its build in every chunk; a stream stopped before the final timings is still llama.cpp's.
  const cut = fresh();
  cut.source = "openai"; markDispatch(cut);
  for (let index = 0; index < 6; index++) { readBuild(cut, "b10360-48d22e295"); markToken(cut, "reasoning", "step "); }
  markEnd(cut);
  assert.deepEqual([cut.source, cut.reasoningTokens], ["llama.cpp", 6]);
  const hosted = fresh();
  hosted.source = "openai"; markDispatch(hosted); readBuild(hosted, "fp_44709d6fcb"); markToken(hosted, "reasoning", "x"); markEnd(hosted);
  assert.deepEqual([hosted.source, hosted.build, hosted.reasoningTokens], ["openai", "fp_44709d6fcb", null], "another fingerprint names no llama.cpp build");

  // llama-server cuts the thought at exactly the budget and streams its closing message as thinking deltas after it; the
  // message is its words, not the model's, and a delta can carry more than one token, so a cut thought counts its budget.
  const pieces = THINKING_BUDGET_MESSAGE.split(/(?<= )/), thought = ["Let", " me", " count", " tilings"];
  const think = (closing, deltas, budget = 4) => {
    const t = fresh(); markDispatch(t); markBudget(t, budget, closing); readBuild(t, "b10360-48d22e295");
    for (const delta of deltas) markToken(t, "reasoning", delta);
    markEnd(t); return t.reasoningTokens;
  };
  assert.ok(pieces.length > 5);
  assert.equal(think(THINKING_BUDGET_MESSAGE, [...thought, ...pieces]), 4, "cut at the budget: the message is not counted");
  assert.equal(think(THINKING_BUDGET_MESSAGE, [...thought, ...pieces], 6), 6, "a cut thought of 6 tokens in 4 deltas (some carried more) counts 6");
  assert.equal(think(THINKING_BUDGET_MESSAGE, [...thought.slice(0, 3), thought[3] + pieces[0], ...pieces.slice(1)]), 4,
    "a delta that carries the thought's end with the message's start is still a cut");
  assert.equal(think(THINKING_BUDGET_MESSAGE, thought, 1024), 4, "the model ended its thinking before the budget: its deltas");
  assert.equal(think(THINKING_BUDGET_MESSAGE, [...thought, ...pieces.slice(0, 3)], 1024), 7, "stopped inside the message: the deltas, not the budget");
  assert.equal(think(undefined, [...thought, ...pieces], null), 4 + pieces.length, "without a budget nothing is taken away");
  // A retry without the budget forgets the message.
  const retried = fresh();
  markDispatch(retried); markBudget(retried, 1024, THINKING_BUDGET_MESSAGE); markDispatch(retried); markBudget(retried, undefined, undefined); readBuild(retried, "b10360-48d22e295");
  for (const delta of [...thought, ...pieces]) markToken(retried, "reasoning", delta);
  markEnd(retried);
  assert.deepEqual([retried.reasoningBudget, retried.reasoningTokens], [null, 4 + pieces.length]);
});

test("turnLogFields keeps integers and drops unknown values and defaults", () => {
  const time = clock(), t = newTurnTelemetry(time.now);
  t.source = "openai"; markDispatch(t); time.advance(5.4); markToken(t, "content"); time.advance(100.6); markEnd(t);
  readOpenAiUsage(t, { prompt_tokens: 100, completion_tokens: 20 });
  assert.deepEqual(turnLogFields(t), { src: "openai", ttftMs: 5, firstContentMs: 5, streamMs: 106, promptTokens: 100, outputTokens: 20 });
  markDispatch(t);
  assert.equal(turnLogFields(t).attempts, 2);
  assert.deepEqual(turnLogFields(newTurnTelemetry(time.now)), { attempts: 0 });
});
