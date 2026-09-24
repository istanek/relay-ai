import test from "node:test";
import assert from "node:assert/strict";
import { runStats, INSPECTION_TOOLS } from "../lib/runLoopState.ts";
import { SUMMARY_TIME_REASON, SHARED_RESERVE_REASON, attemptLimitReason, prepareClosing, shrinkToReportedContext, adoptHandoffCapacity, appendRuntimeSystemMessages, closingInstruction } from "../lib/runBudget.ts";
import { isContextRejection, canRecoverStream, canRecoverOutput } from "../lib/runLoopTurn.ts";
import { InterruptedModelStreamError } from "../lib/interruptedStream.ts";
import { OUTPUT_RECOVERY_HINT } from "../lib/outputBudget.ts";
import { WORKER_INSTRUCTION } from "../lib/workerPolicy.ts";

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
  assert.equal(INSPECTION_TOOLS.size, 16); assert.ok(INSPECTION_TOOLS.has("read_file")); assert.ok(!INSPECTION_TOOLS.has("write_file"));
});

test("prepareClosing bounds the closing answer to 2048 tokens without auxiliary reduction and keeps a smaller ceiling", () => {
  const cfg = { endpoint: endpoint("test"), model: "m", enableThinking: true, temperature: 0.3, maxTokens: 4096, contextTokens: 32768 };
  const budget = { outputCeiling: 4096, recoveringOutput: false };
  prepareClosing(cfg, budget);
  assert.equal(budget.outputCeiling, 2048); assert.equal(cfg.maxTokens, 2048); assert.equal(cfg.skipAuxiliaryReduction, true); assert.equal(cfg.enableThinking, false);
  const small = { endpoint: endpoint("test"), model: "m", enableThinking: false, temperature: 0.3, maxTokens: 900, contextTokens: 8192 };
  const smallBudget = { outputCeiling: 1200, recoveringOutput: false };
  prepareClosing(small, smallBudget);
  assert.equal(smallBudget.outputCeiling, 1200); assert.equal(small.maxTokens, 900, "A ceiling below 2048 is never raised.");
});

test("shrinkToReportedContext adopts the provider's number for the context, the ceiling and a native Ollama window", () => {
  const cfg = { endpoint: endpoint("test"), model: "m", enableThinking: true, temperature: 0.3, maxTokens: 8192, contextTokens: 32768, ollamaContext: 32768 };
  const budget = { outputCeiling: 8192, recoveringOutput: false };
  shrinkToReportedContext(cfg, budget, 8192);
  assert.equal(cfg.contextTokens, 8192); assert.equal(cfg.ollamaContext, 8192); assert.ok(budget.outputCeiling < 8192, `ceiling ${budget.outputCeiling} must leave room for input`);
  const plain = { endpoint: endpoint("test"), model: "m", enableThinking: true, temperature: 0.3, maxTokens: 8192, contextTokens: 32768 };
  shrinkToReportedContext(plain, { outputCeiling: 8192, recoveringOutput: false }, 16384);
  assert.equal(plain.ollamaContext, undefined, "No native window is invented for an OpenAI-compatible server.");
});

test("adoptHandoffCapacity resets the sender's measured flags, applies the recipient's capacity and re-reduces reasoning during output recovery", () => {
  const cfg = { endpoint: endpoint("sender"), model: "a", enableThinking: true, temperature: 0.3, maxTokens: 2000, contextTokens: 8192, ollamaContext: 8192, supportsThinking: true, supportsImages: true, reasoningEffort: "low", systemMessagesFirst: true };
  const budget = { outputCeiling: 2000, recoveringOutput: false };
  adoptHandoffCapacity(cfg, budget, 16384, { endpoint: endpoint("recipient"), model: "b", capacity: { limit: 65536, supportsImages: false } });
  assert.equal(cfg.endpoint.id, "recipient"); assert.equal(cfg.model, "b"); assert.equal(cfg.contextTokens, 65536);
  assert.equal(cfg.ollamaContext, undefined); assert.equal(cfg.supportsThinking, undefined); assert.equal(cfg.reasoningEffort, undefined); assert.equal(cfg.systemMessagesFirst, undefined);
  assert.equal(cfg.supportsImages, false, "The recipient's measured capability wins over the reset.");
  assert.equal(cfg.maxTokens, 16384); assert.equal(budget.outputCeiling, 16384); assert.equal(cfg.enableThinking, true);
  const recovering = { ...cfg, enableThinking: true };
  adoptHandoffCapacity(recovering, { outputCeiling: 100, recoveringOutput: true }, 16384, { endpoint: endpoint("recipient"), model: "b", capacity: { limit: 65536, maxOutputTokens: 4096 } });
  assert.equal(recovering.maxTokens, 4096, "The model's own output maximum caps the requested budget."); assert.equal(recovering.enableThinking, false);
});

test("runtime system messages keep their fixed order and the closing reasons are the exact recorded strings", () => {
  const messages = [{ role: "user", content: "Hi" }];
  appendRuntimeSystemMessages(messages, { worker: true, recoveringOutput: true, repair: "Repair line", closing: closingInstruction(SUMMARY_TIME_REASON, 3) });
  assert.deepEqual(messages.slice(1).map(message => message.role), ["system", "system", "system", "system"]);
  assert.equal(messages[1].content, WORKER_INSTRUCTION); assert.equal(messages[2].content, OUTPUT_RECOVERY_HINT); assert.equal(messages[3].content, "Repair line"); messages.splice(3, 1); assert.match(messages[3].content, /^The run is reserving its remaining time for a closing summary\. Tool execution is now disabled/);
  const none = [{ role: "user", content: "Hi" }];
  appendRuntimeSystemMessages(none, { worker: false, recoveringOutput: false }); assert.equal(none.length, 1);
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
  // Any cutoff recovers (reasoning, prose or a cut-off tool call); at most twice per run, never in two consecutive rounds, never in the last round.
  assert.equal(canRecoverOutput({ outputRecoveries: 0, round: 0, maxRounds: 8 }), true);
  assert.equal(canRecoverOutput({ outputRecoveries: 1, round: 4, maxRounds: 8, lastRecoveryRound: 1 }), true, "a second, later cutoff still recovers");
  for (const overrides of [{ outputRecoveries: 2 }, { round: 7 }, { round: 3, lastRecoveryRound: 2 }]) {
    assert.equal(canRecoverOutput({ outputRecoveries: 0, round: 0, maxRounds: 8, ...overrides }), false, JSON.stringify(overrides));
  }
});
