import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  CALIBRATION, COMPACTION, CONTEXT_MARGIN_TOKENS, MAX_IMAGE_TOKENS, MESSAGE_OVERHEAD_TOKENS, OUTPUT_RESERVE_TOKENS, TokenCalibration,
  compactionTarget, contextBudget, countMessages, countTools, imageSize, imageTokens, inputRoom, outputReserve, shouldCompact, sourceRetentionCeiling,
  textTokens, utf8Bytes,
} from "../lib/harness/tokenBudget.ts";
import { estimateTokens, observePromptTokens } from "../lib/prompt/assembly.ts";
import { requestBudget, responseRole, sendsTools, tokenCounter } from "../lib/prompt/contextPolicy.ts";
import { asCodingWorker, asWorker } from "../lib/team/workerPolicy.ts";

test("optional sources leave append space only after a near-full step overflows again in the same window", () => {
  const tight = { budget: 20001, afterTokens: 19950 };
  assert.equal(sourceRetentionCeiling(20001, 20000, tight), 17000);
  assert.equal(sourceRetentionCeiling(20001, 20000, tight, 1700), 15300);
  assert.equal(sourceRetentionCeiling(20001, 20000, tight, 9000), compactionTarget(20000));
  assert.equal(sourceRetentionCeiling(20000, 20000, tight), Infinity);
  assert.equal(sourceRetentionCeiling(20001, 20000, null), Infinity);
  assert.equal(sourceRetentionCeiling(20001, 20000, { ...tight, afterTokens: 17000 }), Infinity);
  assert.equal(sourceRetentionCeiling(20001, 20000, { ...tight, budget: 25000 }), Infinity);
});

/**
 * lib/harness/tokenBudget.ts: counting as the model reads it, per-model calibration, and the input budget a request may
 * fill. The module is pure; the app adapter is lib/prompt/contextPolicy.ts.
 */

test("text is counted once, as the model reads it: no second JSON escaping of results or arguments", () => {
  const html = `<div class="card">\n  <p title="a \\"quoted\\" word">Hello</p>\n</div>\n`.repeat(200);
  const result = { role: "tool", tool_call_id: "c1", name: "read_file", content: JSON.stringify({ path: "index.html", content: html }) };
  const call = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "a.html", content: html }) } }] };
  const raw = countMessages([call, result]);
  const visible = utf8Bytes(result.content) + utf8Bytes("write_file") + utf8Bytes(call.tool_calls[0].function.arguments);
  assert.equal(raw.text, Math.ceil(visible / 3) + 2 * MESSAGE_OVERHEAD_TOKENS);
  const old = Math.ceil(utf8Bytes(JSON.stringify([call, result])) / 3);
  assert.ok(old > raw.text * 1.2, `the old estimate (${old}) counted the escaping a second time (${raw.text})`);
  assert.equal(raw.images, 0);
});

test("utf8Bytes matches Buffer, also without Buffer", () => {
  const sample = "plain, čeština ěščřžýáíé, emoji 🚀, CJK 漢字, and a lone \ud800 surrogate";
  assert.equal(utf8Bytes(sample), Buffer.byteLength(sample, "utf8"));
  const saved = globalThis.Buffer;
  try { globalThis.Buffer = undefined; assert.equal(utf8Bytes(sample), saved.byteLength(sample, "utf8")); }
  finally { globalThis.Buffer = saved; }
});

test("images are counted from their own header; text parts beside them as text", async () => {
  const webp = `data:image/webp;base64,${(await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#336699" } }).webp().toBuffer()).toString("base64")}`;
  const lossless = `data:image/webp;base64,${(await sharp({ create: { width: 640, height: 480, channels: 4, background: "#336699" } }).webp({ lossless: true }).toBuffer()).toString("base64")}`;
  const png = `data:image/png;base64,${(await sharp({ create: { width: 300, height: 200, channels: 3, background: "#000" } }).png().toBuffer()).toString("base64")}`;
  assert.deepEqual(imageSize(webp), { width: 1536, height: 1024 });
  assert.deepEqual(imageSize(lossless), { width: 640, height: 480 });
  assert.deepEqual(imageSize(png), { width: 300, height: 200 });
  assert.equal(imageTokens(webp), 2162, "1536×1024 / 750 + 64, as before the move");
  assert.equal(imageTokens(png), 144);
  assert.equal(imageTokens("https://example.com/a.png"), MAX_IMAGE_TOKENS, "no header, the most an image is charged");
  const raw = countMessages([{ role: "user", content: [{ type: "text", text: "abc" }, { type: "image_url", image_url: { url: webp } }] }]);
  assert.deepEqual(raw, { text: 1 + MESSAGE_OVERHEAD_TOKENS, images: 2162 });
});

test("the tool catalog is counted as its JSON text, and an empty catalog costs nothing", () => {
  const tools = [{ type: "function", function: { name: "read_file", description: "Read a file.", parameters: { type: "object", properties: {} } } }];
  assert.equal(countTools(tools), textTokens(JSON.stringify(tools)));
  assert.equal(countTools([]), 0);
});

test("calibration starts at the measured ratio, adopts the first report and then moves gradually", () => {
  const calibration = new TokenCalibration();
  assert.equal(calibration.factor("m"), CALIBRATION.initialRatio * CALIBRATION.headroom);
  assert.equal(calibration.estimate("m", { text: 1000, images: 500 }), Math.ceil(1000 * calibration.factor("m")) + 500, "images are not scaled");
  assert.ok(calibration.observe("m", { text: 10000, images: 0 }, 9000));
  assert.equal(calibration.ratio("m"), 0.9, "the first report replaces the initial guess");
  assert.ok(calibration.observe("m", { text: 10000, images: 0 }, 7000));
  assert.ok(Math.abs(calibration.ratio("m") - (0.9 + CALIBRATION.weight * (0.7 - 0.9))) < 1e-9, "then an exponential moving average");
  assert.equal(calibration.ratio("other"), CALIBRATION.initialRatio, "each model learns separately");
  assert.deepEqual(calibration.store.get("m"), { ratio: calibration.ratio("m"), samples: 2 });
});

test("calibration ignores reports that cannot measure the prompt, and the factor stays within its bounds", () => {
  const calibration = new TokenCalibration();
  assert.equal(calibration.observe("m", { text: 20000, images: 0 }, 100), false, "a proxy's fixed usage figure");
  assert.equal(calibration.observe("m", { text: 20000, images: 0 }, 60000), false, "three times the count is not this prompt");
  assert.equal(calibration.observe("m", { text: 500, images: 0 }, 450), false, "too small to say anything about the tokenizer");
  assert.equal(calibration.observe("m", { text: 20000, images: 0 }, Number.NaN), false);
  assert.equal(calibration.ratio("m"), CALIBRATION.initialRatio);
  assert.ok(calibration.observe("m", { text: 10000, images: 4000 }, 9000), "image tokens are taken out before the ratio");
  assert.equal(calibration.ratio("m"), 0.5);
  assert.ok(calibration.factor("m") >= CALIBRATION.min);
  const store = new Map([["big", { ratio: 1.9, samples: 3 }]]);
  assert.equal(new TokenCalibration(store).factor("big"), CALIBRATION.max, "a persisted store is read as is, and the factor is clamped");
});

test("the input budget: window minus the catalog when it is sent, the role's output reserve and the margin", () => {
  const at32k = (role, toolsSent = true) => contextBudget({ contextLimit: 32768, toolTokens: 6000, toolsSent, role, maxOutputTokens: 16384 });
  assert.deepEqual(at32k("coordinator"), { contextLimit: 32768, tools: 6000, reserve: 4096, margin: CONTEXT_MARGIN_TOKENS, input: 32768 - 6000 - 4096 - 512 });
  assert.equal(at32k("worker").reserve, 6144);
  assert.equal(at32k("consultant").reserve, 4096);
  const closing = at32k("closing", false);
  assert.equal(closing.tools, 0, "a closing answer sends no tools, so none are subtracted");
  assert.equal(closing.reserve, OUTPUT_RESERVE_TOKENS.closing);
  assert.equal(closing.input, 32768 - 3072 - 512);
  assert.equal(inputRoom(at32k("coordinator"), 128), 32768 - 6000 - 512 - 128);
});

test("small windows scale the reserve down; it never exceeds the model's output or a third of what the tools leave", () => {
  const reserve = (contextLimit, role, maxOutputTokens = 16384, toolTokens = 3000) => outputReserve({ contextLimit, toolTokens, toolsSent: true, role, maxOutputTokens });
  assert.equal(reserve(16384, "coordinator"), 2048);
  assert.equal(reserve(16384, "worker"), 3072);
  assert.equal(reserve(8192, "closing"), 1024, "never below the minimum worth planning for");
  assert.equal(reserve(131072, "coordinator"), 4096, "large windows keep the role's reserve");
  assert.equal(reserve(131072, "worker", 2000), 2000, "never more than the model may write");
  assert.equal(reserve(16384, "worker", 16384, 12000), Math.floor((16384 - 12000 - 512) / 3), "a huge catalog leaves history some room");
  assert.equal(contextBudget({ contextLimit: 4096, toolTokens: 9000, toolsSent: true, role: "coordinator", maxOutputTokens: 1000 }).input, 0);
});

test("compaction starts above the trigger and aims for the target; after a step that missed it, it waits for a full budget", () => {
  assert.deepEqual(COMPACTION, { trigger: 0.85, target: 0.55, sameBudget: 0.02 });
  assert.equal(compactionTarget(20000), 11000);
  assert.equal(shouldCompact(17000, 20000), false);
  assert.equal(shouldCompact(17001, 20000), true);
  const missed = { budget: 20000, afterTokens: 15000 }, reached = { budget: 20000, afterTokens: 10000 };
  assert.equal(shouldCompact(19000, 20000, missed), false, "tight: append into the rest of the budget first");
  assert.equal(shouldCompact(20001, 20000, missed), true);
  assert.equal(shouldCompact(17001, 20000, reached), true);
  assert.equal(shouldCompact(17001, 20000, { budget: 25000, afterTokens: 24000 }), true, "a step at another budget does not count");
  // Live run 2026-11-10 (worker at 32k): budgets 23649, 23648, 23634 ... as calibration moved; every request compacted.
  assert.equal(shouldCompact(22894, 23648, { budget: 23649, afterTokens: 22763 }), false, "a budget a few tokens away is the same window");
  assert.equal(shouldCompact(23700, 23648, { budget: 23649, afterTokens: 22763 }), true, "a full budget still compacts");
});

test("the app adapter: closing requests plan without the catalog, roles follow the execution role, reports calibrate per model", () => {
  const cfg = { endpoint: { id: "calibration-test", type: "openai", baseUrl: "http://127.0.0.1:9/v1", label: "Test" }, model: "calibration-model",
    maxTokens: 16384, outputReserve: 16384, contextTokens: 32768, temperature: 0, enableThinking: false };
  assert.equal(sendsTools(cfg), true);
  assert.equal(responseRole(cfg), "coordinator");
  assert.equal(asCodingWorker(() => responseRole(cfg)), "worker");
  assert.equal(asWorker(() => responseRole(cfg)), "consultant");
  const closing = { ...cfg, withoutTools: true };
  assert.equal(sendsTools(closing), false);
  assert.equal(responseRole(closing), "closing");
  assert.equal(requestBudget(closing, 7000).tools, 0);
  assert.equal(requestBudget(cfg, 7000).tools, 7000);
  assert.ok(requestBudget(closing, 7000).input > requestBudget(cfg, 7000).input + 7000, "the closing summary regains the whole catalog");

  const messages = [{ role: "user", content: "x".repeat(30000) }];
  const before = estimateTokens(messages, cfg);
  assert.equal(before, estimateTokens(messages), "an unseen model uses the default ratio");
  assert.equal(observePromptTokens(cfg, messages, [], 100), false, "a test server's fixed usage figure is not a measurement");
  assert.ok(observePromptTokens(cfg, messages, [], 9500));
  const after = estimateTokens(messages, cfg);
  assert.ok(after > before, `a tokenizer that counts more raises the estimate (${before} → ${after})`);
  assert.equal(tokenCounter(cfg).factor, Math.min(CALIBRATION.max, (9500 / countMessages(messages).text) * CALIBRATION.headroom));
  assert.equal(estimateTokens(messages), before, "other models are unaffected");
  const bytes = tokenCounter(cfg).bytes(1000);
  assert.ok(bytes > 0 && Math.abs(bytes / 3 * tokenCounter(cfg).factor - 1000) < 3, "tokens convert back to bytes of text through the same factor");
});
