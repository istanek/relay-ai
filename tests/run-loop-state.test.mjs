import test from "node:test";
import assert from "node:assert/strict";
import { closeForLimit, closeRun, endRun, recordedClosing, roomForAnotherRound, roundAndTimeLeft, runStats } from "../lib/agent/runLoopState.ts";
import { SUMMARY_TIME_REASON, SHARED_RESERVE_REASON, attemptLimitReason, prepareClosing, shrinkToReportedContext, adoptHandoffCapacity, appendRuntimeSystemMessages, closingInstruction } from "../lib/agent/runBudget.ts";
import { isContextRejection, canRecoverStream, canRecoverOutput } from "../lib/agent/runLoopTurn.ts";
import { InterruptedModelStreamError } from "../lib/models/interruptedStream.ts";
import { OUTPUT_RECOVERY_HINT } from "../lib/agent/outputBudget.ts";
import { WORKER_INSTRUCTION } from "../lib/team/workerPolicy.ts";

const endpoint = (id, extra = {}) => ({ id, label: id, baseUrl: `http://127.0.0.1:1/${id}`, type: "openai", apiKey: "not-needed", ...extra });
const ledger = (extra = {}) => ({ promptTokens: 10, completionTokens: 5, generatedChars: 0, rounds: 2, toolCount: 3, contextTokens: 400, contextWindow: 32768, servedModel: "served", modelsUsed: new Set(["Test: a"]), ...extra });

test("runStats derives estimated tokens from characters only when the provider reported none, and joins the models a handoff used", () => {
  const started = Date.now() - 2000;
  const reported = runStats(ledger(), started, "Test");
  assert.equal(reported.estimated, false); assert.equal(reported.completionTokens, 5); assert.equal(reported.promptTokens, 10);
  assert.equal(reported.model, "served"); assert.equal(reported.endpoint, "Test"); assert.equal(reported.rounds, 2); assert.equal(reported.toolCalls, 3);
  assert.equal(reported.contextTokens, 400); assert.equal(reported.contextLimit, 32768); assert.ok(reported.ms >= 2000);
  const estimated = runStats(ledger({ completionTokens: 0, generatedChars: 42 }), started, "Test");
  assert.equal(estimated.estimated, true); assert.equal(estimated.completionTokens, 11);
  assert.equal(runStats(ledger({ generatedChars: 0, completionTokens: 0 }), started, "Test").estimated, false, "No output at all is not an estimate.");
  const joined = runStats(ledger({ modelsUsed: new Set(["Cloud: deepseek", "Local: qwen"]) }), started, "Local");
  assert.equal(joined.model, "Cloud: deepseek → Local: qwen"); assert.equal(joined.endpoint, "Local");
  assert.equal(runStats(ledger(), Date.now(), "Test").ms >= 1, true, "Elapsed time never reads as zero.");
});

test("prepareClosing preserves the configured and context-limited allowance without auxiliary reduction", () => {
  const cfg = { endpoint: endpoint("test"), model: "m", enableThinking: true, temperature: 0.3, maxTokens: 4096, contextTokens: 32768, outputReserve: 4096 };
  const budget = { outputCeiling: 4096, recoveringOutput: false };
  prepareClosing(cfg, budget);
  assert.equal(budget.outputCeiling, 4096); assert.equal(cfg.maxTokens, 4096); assert.equal(cfg.skipAuxiliaryReduction, true); assert.equal(cfg.enableThinking, false);
  assert.equal(cfg.outputReserve, 4096, "the compaction budget keeps the run's reserve: a closing answer does not move its thresholds");
  const small = { endpoint: endpoint("test"), model: "m", enableThinking: false, temperature: 0.3, maxTokens: 900, contextTokens: 8192 };
  const smallBudget = { outputCeiling: 1200, recoveringOutput: false };
  prepareClosing(small, smallBudget);
  assert.equal(smallBudget.outputCeiling, 1200); assert.equal(small.maxTokens, 900, "Existing context pressure is never bypassed.");
});

test("shrinkToReportedContext adopts the provider's number for the context, the ceiling and a native Ollama window", () => {
  const cfg = { endpoint: endpoint("test"), model: "m", enableThinking: true, temperature: 0.3, maxTokens: 8192, contextTokens: 32768, ollamaContext: 32768, outputReserve: 8192 };
  const budget = { outputCeiling: 8192, recoveringOutput: false };
  shrinkToReportedContext(cfg, budget, 8192);
  assert.equal(cfg.outputReserve, budget.outputCeiling, "the compaction reserve shrinks with the reported window");
  assert.equal(cfg.contextTokens, 8192); assert.equal(cfg.ollamaContext, 8192); assert.ok(budget.outputCeiling < 8192, `ceiling ${budget.outputCeiling} must leave room for input`);
  const plain = { endpoint: endpoint("test"), model: "m", enableThinking: true, temperature: 0.3, maxTokens: 8192, contextTokens: 32768 };
  shrinkToReportedContext(plain, { outputCeiling: 8192, recoveringOutput: false }, 16384);
  assert.equal(plain.ollamaContext, undefined, "No native window is invented for an OpenAI-compatible server.");
});

test("adoptHandoffCapacity resets the sender's measured flags, applies the recipient's capacity and re-reduces reasoning during output recovery", () => {
  const cfg = { endpoint: endpoint("sender"), model: "a", enableThinking: true, temperature: 0.3, maxTokens: 2000, contextTokens: 8192, ollamaContext: 8192, supportsThinking: true, supportsImages: true, reasoningEffort: "low", systemMessagesFirst: true, thinking: { values: ["low", "high", "max"], default: "max" } };
  const budget = { outputCeiling: 2000, recoveringOutput: false };
  adoptHandoffCapacity(cfg, budget, 16384, { endpoint: endpoint("recipient"), model: "b", capacity: { limit: 65536, supportsImages: false } });
  assert.equal(cfg.endpoint.id, "recipient"); assert.equal(cfg.model, "b"); assert.equal(cfg.contextTokens, 65536);
  assert.equal(cfg.ollamaContext, undefined); assert.equal(cfg.supportsThinking, undefined); assert.equal(cfg.reasoningEffort, undefined); assert.equal(cfg.systemMessagesFirst, undefined);
  assert.equal(cfg.thinking, undefined, "the sender's reasoning levels do not travel to another model");
  const kimi = { values: [false, "low", "high", "max"], default: "max" }, relisted = { ...cfg };
  adoptHandoffCapacity(relisted, { outputCeiling: 100, recoveringOutput: false }, 16384, { endpoint: endpoint("recipient", { type: "ollama", reasoning: "medium" }), model: "kimi", capacity: { limit: 65536, thinking: kimi } });
  assert.deepEqual(relisted.thinking, kimi); assert.equal(relisted.endpoint.reasoning, "medium", "the recipient's connection choice applies");
  assert.equal(cfg.supportsImages, false, "The recipient's measured capability wins over the reset.");
  assert.equal(cfg.maxTokens, 16384); assert.equal(budget.outputCeiling, 16384); assert.equal(cfg.enableThinking, true);
  assert.equal(cfg.outputReserve, 16384, "compaction measures the recipient's window against the recipient's ceiling");
  const recovering = { ...cfg, enableThinking: true };
  adoptHandoffCapacity(recovering, { outputCeiling: 100, recoveringOutput: true }, 16384, { endpoint: endpoint("recipient"), model: "b", capacity: { limit: 65536, maxOutputTokens: 4096 } });
  assert.equal(recovering.maxTokens, 4096, "The model's own output maximum caps the requested budget."); assert.equal(recovering.enableThinking, false);
  assert.equal(recovering.reasoningEffort, "low", "a handoff while recovering still lowers reasoning");
});

test("runtime system messages keep their fixed order and the closing reasons are the exact recorded strings", () => {
  const messages = [{ role: "user", content: "Hi" }];
  // The recovery hint and a review repair are not system messages any more: they reach the model in the history (lib/prompt/runContext.ts).
  appendRuntimeSystemMessages(messages, { worker: true, closing: closingInstruction(SUMMARY_TIME_REASON, 3) });
  assert.deepEqual(messages.slice(1).map(message => message.role), ["system", "system"]);
  assert.equal(messages[1].content, WORKER_INSTRUCTION); assert.match(messages[2].content, /^The run is reserving its remaining time for a closing summary\. Tool execution is now disabled/);
  assert.ok(messages.every(message => message.content !== OUTPUT_RECOVERY_HINT));
  const none = [{ role: "user", content: "Hi" }];
  appendRuntimeSystemMessages(none, { worker: false }); assert.equal(none.length, 1);
  assert.equal(SHARED_RESERVE_REASON, "The task is reserving its last shared model request for a closing answer; Continue does not reset the shared allowance.");
  assert.equal(attemptLimitReason(20), "Reached this attempt's limit of 20 tool rounds. Continue uses the remaining shared task allowance; it does not reset that allowance.");
});

test("isContextRejection recognizes provider context errors and nothing else", () => {
  for (const text of ["This model's maximum context length is 8192 tokens", "context window exceeded", "Request too many tokens", "the context limit of 4096 was exceeded"]) assert.equal(isContextRejection(new Error(text)), true, text);
  for (const text of ["CUDA allocation failed", "Model endpoint returned 500. Internal error", "Unknown model"]) assert.equal(isContextRejection(new Error(text)), false, text);
});

test("canRecoverStream and canRecoverOutput are once-only and respect every gate in order", () => {
  const interrupted = new InterruptedModelStreamError({ content: "", reasoning: "", toolCalls: [], promptTokens: 1, completionTokens: 0, generatedChars: 0, finishReason: "", servedModel: "" });
  let timeChecks = 0, roundChecks = 0;
  const gate = (overrides = {}) => ({ aborted: false, final: false, streamRecoveries: 0, round: 0, maxRounds: 8, summaryTimeReached: () => { timeChecks++; return false; }, roundsRemaining: () => { roundChecks++; return Infinity; }, ...overrides });
  assert.equal(canRecoverStream(interrupted, gate()), true); assert.equal(timeChecks, 1); assert.equal(roundChecks, 1);
  timeChecks = roundChecks = 0;
  assert.equal(canRecoverStream(new Error("other"), gate()), false); assert.equal(timeChecks, 0, "Cheap conjuncts fail first; the live reads are not touched.");
  for (const overrides of [{ aborted: true }, { final: true }, { streamRecoveries: 1 }, { round: 7 }, { summaryTimeReached: () => true }, { roundsRemaining: () => 1 }]) assert.equal(canRecoverStream(interrupted, gate(overrides)), false, JSON.stringify(Object.keys(overrides)));
  timeChecks = roundChecks = 0;
  assert.equal(canRecoverStream(interrupted, gate({ summaryTimeReached: () => { timeChecks++; return true; } })), false);
  assert.equal(timeChecks, 1); assert.equal(roundChecks, 0, "The shared-rounds SQLite read is skipped once the time reserve is reached.");
  // Two consecutive tool cutoffs get one distinct strict strategy; other adjacent cutoffs remain bounded.
  assert.equal(canRecoverOutput({ outputRecoveries: 0, round: 0, maxRounds: 8 }), true);
  assert.equal(canRecoverOutput({ outputRecoveries: 1, round: 4, maxRounds: 8, lastRecoveryRound: 1 }), true, "a second, later cutoff still recovers");
  assert.equal(canRecoverOutput({ outputRecoveries: 1, round: 4, maxRounds: 8, lastRecoveryRound: 3, lastOutputKind: "tool", currentKind: "tool" }), true);
  assert.equal(canRecoverOutput({ outputRecoveries: 1, round: 4, maxRounds: 8, lastRecoveryRound: 3, lastOutputKind: "reasoning", currentKind: "tool" }), false);
  for (const overrides of [{ outputRecoveries: 2 }, { round: 7 }, { round: 3, lastRecoveryRound: 2 }]) {
    assert.equal(canRecoverOutput({ outputRecoveries: 0, round: 0, maxRounds: 8, ...overrides }), false, JSON.stringify(overrides));
  }
});

import { newSpeedLedger } from "../lib/agent/runTelemetry.ts";
const turn = (fields = {}) => ({ source: "llama.cpp", attempts: 1, waitMs: 0, headersMs: 5, ttftMs: null, firstContentMs: null, streamMs: null, promptTokens: null, cachedTokens: null, cacheWriteTokens: null,
  prefillTokens: null, prefillMs: null, outputTokens: null, reasoningTokens: null, decodeMs: null, loadMs: null, draftTokens: null, draftAccepted: null, build: null, ...fields });
const sample = (t, extra = {}) => ({ t: turn(t), kind: "tool", wireChars: null, sysChars: null, prefixChars: null, ...extra });

test("runStats aggregates the speed ledger: token-weighted rates, median first token, cache reuse only where reported, front changes", () => {
  assert.equal("speed" in runStats(ledger(), Date.now(), "Test"), false, "A ledger without telemetry adds no speed key.");
  const speed = newSpeedLedger();
  Object.assign(speed, { sources: ["llama.cpp"], outputCeiling: 16384, maxTokensMin: 12000, prepareMs: 41.4, toolsMs: 1200.2, reviewMs: 300, packedMax: 2, forcedPacking: 1, omittedMax: 3, compactions: 1 });
  speed.samples.push(
    sample({ promptTokens: 30000, cachedTokens: 0, prefillTokens: 30000, prefillMs: 21000, outputTokens: 400, decodeMs: 5400, ttftMs: 21400, firstContentMs: 21500, streamMs: 26800 }, { wireChars: 90000, sysChars: 20000 }),
    sample({ promptTokens: 33000, cachedTokens: 29900, prefillTokens: 3100, prefillMs: 2200, outputTokens: 700, decodeMs: 9500, ttftMs: 2300, firstContentMs: 2400, streamMs: 11800 }, { wireChars: 99000, sysChars: 20000, prefixChars: 88000 }),
    sample({ promptTokens: 36000, prefillTokens: 3100, prefillMs: 2250, outputTokens: 300, decodeMs: 4100, ttftMs: 2350, streamMs: 6450, waitMs: 120 }, { wireChars: 108000, sysChars: 20500, prefixChars: 10000, kind: "answer" }),
    sample({ ttftMs: 90, firstContentMs: 90, streamMs: 500 }, { kind: undefined, outcome: "interrupted" }),
    sample({ attempts: 2, promptTokens: 36500, outputTokens: 16384, ttftMs: 3000, streamMs: 90000, waitMs: 400 }, { kind: "cutoff" }),
    sample({ attempts: 0, source: "openai" }, { kind: undefined, outcome: "error" }));
  const stats = runStats(ledger({ speed }), Date.now() - 5000, "Local");
  assert.equal(stats.rounds, 2, "Existing fields keep their meaning.");
  const s = stats.speed;
  assert.equal(s.source, "llama.cpp"); assert.equal(s.contextSource, "setting"); assert.equal(s.outputCeiling, 16384); assert.equal(s.maxTokensMin, 12000);
  assert.equal(s.measured, 5, "The request that never reached the server is not measured.");
  assert.equal(s.promptTokensMax, 36500);
  assert.equal(s.cachedTokens, 29900); assert.equal(s.cacheHitPct, 47, "Only requests that report reuse count: 29,900 of 63,000.");
  assert.equal(s.prefixPct, 47, "Client-side prefix over the second request on: 98,000 of 207,000 characters.");
  assert.equal(s.frontChanges, 1, "Only the request whose repeated start is shorter than its leading system message.");
  assert.equal(s.prefillTokens, 36200); assert.equal(s.prefillMs, 25450); assert.equal(s.prefillTps, 1422.4);
  assert.equal(s.decodeSource, "server"); assert.equal(s.decodeTps, 73.7, "1,400 tokens over 19 s, not the average of per-request rates.");
  assert.equal(s.ttftMs, 2350); assert.equal(s.ttftMaxMs, 21400); assert.equal(s.firstContentMs, 2400);
  assert.equal(s.waitMs, 520); assert.equal(s.modelMs, 520 + 26800 + 11800 + 6450 + 500 + 90000);
  assert.deepEqual([s.prepareMs, s.toolsMs, s.reviewMs], [41, 1200, 300]);
  assert.equal(s.retries, 1); assert.equal(s.cutoffs, 1);
  assert.deepEqual([s.packedMax, s.forcedPacking, s.omittedMax, s.compactions], [2, 1, 3, 1]);
  assert.ok(Buffer.byteLength(JSON.stringify(s)) < 1024, "The stored aggregate stays small.");
  for (const key of Object.keys(s)) assert.doesNotMatch(key, /(token|key|secret)$/i, key);
});

test("without server timings the decode rate is measured in the app, only over long enough outputs, and unknown cache reuse stays unknown", () => {
  const speed = newSpeedLedger();
  speed.sources.push("ollama-v1");
  speed.samples.push(sample({ source: "ollama-v1", promptTokens: 31000, outputTokens: 900, ttftMs: 1000, streamMs: 10000 }),
    sample({ source: "ollama-v1", promptTokens: 32000, outputTokens: 8, ttftMs: 900, streamMs: 1500 }));
  const s = runStats(ledger({ speed }), Date.now(), "Cloud").speed;
  assert.equal(s.decodeSource, "client"); assert.equal(s.decodeTps, 100, "900 tokens over the 9 s after the first token; the 8-token reply is too short to count.");
  assert.equal(s.cachedTokens, null); assert.equal(s.cacheHitPct, null); assert.equal(s.prefillTps, null); assert.equal(s.prefixPct, null);
  const empty = runStats(ledger({ speed: newSpeedLedger() }), Date.now(), "Cloud").speed;
  assert.deepEqual([empty.measured, empty.decodeTps, empty.decodeSource, empty.ttftMs, empty.source], [0, null, null, null, ""]);
});

const verdict = () => ({ finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false });

test("a closing's cause decides the status its answer adopts, and a limit takes over only a stall or a worker's handback", () => {
  const limit = verdict(); closeRun(limit, "limit", "time");
  assert.deepEqual([limit.closingCause, limit.closingStatus, limit.stagnating, limit.finalReason], ["limit", "budget_exhausted", false, "time"]);
  const stalled = verdict(); closeRun(stalled, "stagnation", "no new evidence");
  assert.deepEqual([stalled.closingStatus, stalled.stagnating, recordedClosing(stalled)], ["needs_review", true, true]);
  const handback = verdict(); closeRun(handback, "worker_handback", "batch done");
  assert.deepEqual([handback.closingStatus, handback.stagnating, recordedClosing(handback)], ["needs_review", false, true]);
  closeForLimit(stalled, "time"); closeForLimit(handback, "requests");
  assert.deepEqual([stalled.closingCause, stalled.closingStatus, stalled.finalReason], ["limit", "budget_exhausted", "time"]);
  assert.deepEqual([handback.closingCause, handback.finalReason], ["limit", "requests"]);
  // A limit already set keeps its reason, and a run that ended keeps its ending.
  closeForLimit(limit, "rounds"); assert.equal(limit.finalReason, "time");
  const ended = verdict(); endRun(ended, "needs_review", "clarify first"); closeForLimit(ended, "time");
  assert.deepEqual([ended.status, ended.closingStatus, ended.finalReason, ended.closingCause], ["needs_review", "needs_review", "clarify first", undefined]);
  const open = verdict(); closeForLimit(open, "rounds"); assert.equal(open.closingCause, "limit");
});

test("room for another round needs a round and time left, and a request besides the closing one", () => {
  const ctx = (time = false) => ({ maxRounds: 4, summaryTimeReached: () => time });
  assert.equal(roundAndTimeLeft(ctx(), 2), true); assert.equal(roundAndTimeLeft(ctx(), 3), false); assert.equal(roundAndTimeLeft(ctx(true), 0), false);
  assert.equal(roomForAnotherRound(ctx(), 0, 2), true); assert.equal(roomForAnotherRound(ctx(), 0, 1), false);
  assert.equal(roomForAnotherRound(ctx(), 0, Infinity), true); assert.equal(roomForAnotherRound(ctx(), 3, Infinity), false);
});
