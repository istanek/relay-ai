import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, appendRuntimeNote, closeDb, createConversation, getAgentState, listAttachments, listMessages, restoreRuntimeNote } from "../lib/storage/db.ts";
import { limitNote, runContextBlock } from "../lib/prompt/runContext.ts";
import { COMPACTED_ENVELOPE_TOKENS, estimateTokens, prepareMessages, requestWindow, requiredInputReserve } from "../lib/prompt/assembly.ts";
import { CONTEXT_MARGIN_TOKENS as MARGIN } from "../lib/harness/tokenBudget.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

async function fixture(imageCount = 4) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 65536, maxTokens: 512, temperature: 0, enableThinking: false };
  const conversation = createConversation("Four visual results near the context boundary");
  const old = addMessage(conversation.id, "user", "Earlier transcript already completed. ".repeat(800));
  const request = "Build the website from these images. Preserve the requested interactions.";
  addMessage(conversation.id, "user", request);
  const calls = Array.from({ length: imageCount }, (_, index) => ({ id: `image-call-${index}`, type: "function", function: { name: "view_image", arguments: JSON.stringify({ path: `reference-${index}.png` }) } }));
  addMessage(conversation.id, "assistant", "", { toolCalls: JSON.stringify(calls) });
  for (const [index, call] of calls.entries()) {
    const result = addMessage(conversation.id, "tool", JSON.stringify({ path: `reference-${index}.png`, evidence: "Pixels attached separately." }), { toolCallId: call.id, name: "view_image", state: "done" });
    addAttachment(result.id, { kind: "image", name: `reference-${index}.png`, mime: "image/png", text: "", data: image });
  }
  // Measure the actual wire packet with ample space, then exclude only the old
  // user turn. The budget under test is independent of the reserve calculation.
  const full = await prepareMessages(conversation.id, 1, cfg, temp.path);
  const mandatory = full.messages.filter(message => message.content !== old.content);
  assert.equal(full.messages.length - mandatory.length, 1);
  const rows = listMessages(conversation.id), attachments = listAttachments(rows.map(row => row.id));
  return { root: temp.path, cfg, conversation, request, calls, mandatory, rows, attachments,
    requiredTokens: estimateTokens(mandatory), toolTokens: requestWindow(cfg).tools };
}

// 12,000 spare tokens leave more than the response's planned reserve (lib/harness/tokenBudget.ts), so there a memory fits too.
// The old turn is omitted, so the compacted envelope is sent as well, with or without a memory: it tells the model that
// history_recall brings omitted messages back. Mandatory input includes it.
for (const pressure of [1, 0.65]) for (const spare of [0, 500, 1200, 12000]) {
  test(`four complete visual results survive with ${spare} extra tokens at pressure ${pressure}`, async () => {
    const f = await fixture(), required = f.requiredTokens + COMPACTED_ENVELOPE_TOKENS;
    const contextTokens = f.toolTokens + MARGIN + 128 + Math.ceil((required + spare) / pressure);
    const cfg = { ...f.cfg, contextTokens, maxTokens: 16384 };
    const reserve = requiredInputReserve(f.conversation.id, 2, cfg, f.root, pressure);
    assert.ok(reserve + 128 <= contextTokens, "Optional historical memory must leave room for a minimum response");
    cfg.maxTokens = Math.max(128, Math.min(cfg.maxTokens, contextTokens - reserve));
    const withoutMemory = contextTokens - f.toolTokens - MARGIN - Math.ceil(required / pressure);
    const planned = requestWindow({ ...cfg, outputReserve: 16384 }).budget.reserve;
    assert.ok(cfg.maxTokens >= Math.min(1024, withoutMemory), "Optional memory must not consume the available useful response allowance");
    assert.ok(cfg.maxTokens >= Math.min(planned, withoutMemory), `Optional memory never takes the response's planned reserve of ${planned} tokens`);
    const budget = Math.floor((contextTokens - cfg.maxTokens - f.toolTokens - MARGIN) * pressure);
    const prepared = await prepareMessages(f.conversation.id, 2, cfg, f.root, undefined, undefined, pressure);
    // A response of at most 1 KiB keeps its room: the envelope's framing then uses the margin, as a run block's label does.
    const framing = cfg.maxTokens <= 1024 ? COMPACTED_ENVELOPE_TOKENS : 0;
    assert.ok(estimateTokens(prepared.messages) <= budget + framing);
    assert.ok(prepared.estimatedTokens + cfg.maxTokens + MARGIN <= contextTokens + framing);
    assert.ok(prepared.messages.some(message => message.role === "user" && message.content === f.request));
    const group = prepared.messages.findIndex(message => message.tool_calls?.length);
    assert.deepEqual(prepared.messages[group].tool_calls, f.calls);
    for (const [index, call] of f.calls.entries()) {
      assert.equal(prepared.messages[group + index + 1].role, "tool");
      assert.equal(prepared.messages[group + index + 1].tool_call_id, call.id);
    }
    const envelope = prepared.messages[group + f.calls.length + 1];
    assert.equal(envelope.role, "user");
    assert.deepEqual(envelope.content, f.mandatory.find(message => Array.isArray(message.content)).content,
      "Every image and its identifying text remains byte-for-byte intact after all four tool results");
    assert.equal(envelope.content.filter(part => part.type === "image_url").length, 4);
    const state = getAgentState(f.conversation.id);
    const compacted = prepared.messages[1].content;
    assert.ok(compacted.startsWith("[Earlier conversation, compacted by the app") && compacted.includes("history_recall"), "the envelope is never dropped while older units are omitted");
    if (withoutMemory <= planned) {
      assert.equal(state.memory, "", "Near the boundary, mandatory input and the response's planned reserve take precedence over historical memory");
      assert.ok(!compacted.includes("<conversation_memory>"));
    } else if (spare >= 12000) assert.ok(state.memory && Buffer.byteLength(state.memory) < 4400, "Memory fits only the space left after the planned reserve");
    assert.ok(spare > 0 || withoutMemory <= planned, "with no spare room the fixture is at the boundary");
    assert.deepEqual(listMessages(f.conversation.id), f.rows);
    assert.deepEqual(listAttachments(f.rows.map(row => row.id)), f.attachments);
  });
}

for (const ceiling of [128, 512]) {
  test(`memory reservation respects a saved ${ceiling}-token response ceiling`, async () => {
    const f = await fixture();
    const cfg = { ...f.cfg, contextTokens: f.toolTokens + MARGIN + f.requiredTokens + 128 + 500, maxTokens: ceiling };
    const reserve = requiredInputReserve(f.conversation.id, 2, cfg, f.root);
    const allocated = Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve));
    assert.equal(allocated, ceiling, "Historical memory must not shrink an already small requested response");
    const prepared = await prepareMessages(f.conversation.id, 2, { ...cfg, maxTokens: allocated }, f.root);
    assert.ok(prepared.estimatedTokens + allocated + MARGIN <= cfg.contextTokens);
    assert.equal(cfg.maxTokens, ceiling, "Reservation never changes the configured ceiling");
  });
}

for (const pressure of [1, 0.65]) {
  test(`a single oversized mandatory image still fails accurately at pressure ${pressure}`, async () => {
    // A multi-image tool batch may be paged, but the last current picture cannot disappear.
    const f = await fixture(1);
    const contextTokens = f.toolTokens + MARGIN + 128 + Math.ceil((f.requiredTokens - 2) / pressure);
    const cfg = { ...f.cfg, contextTokens, maxTokens: 128 };
    assert.ok(requiredInputReserve(f.conversation.id, 2, cfg, f.root, pressure) + 128 > contextTokens);
    const state = getAgentState(f.conversation.id);
    await assert.rejects(prepareMessages(f.conversation.id, 2, cfg, f.root, undefined, undefined, pressure), /current message and latest tool result exceed/);
    assert.deepEqual(getAgentState(f.conversation.id), state);
    assert.deepEqual(listMessages(f.conversation.id), f.rows);
    assert.deepEqual(listAttachments(f.rows.map(row => row.id)), f.attachments);
  });
}

// Run blocks and notes (lib/prompt/runContext.ts) carry facts the head used to carry, plus a label and, at small windows, a
// response-limit line. That framing is paid from the memory reserve, then from a response above 1 KiB, and only then
// from the margin, so a small response keeps the room the same input gave it without the framing.
test("run block and note framing takes no response room below 1 KiB, comes from memory, and above 1 KiB leaves the margin whole", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { X_SEARCH_ENDPOINT: "test" });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  const conversation = createConversation("Envelope framing");
  const request = addMessage(conversation.id, "user", "Summarize the pasted rows.\n" + "Row: measurement 42 units, status ok.\n".repeat(200));
  const facts = { runStart: new Date(2026, 8, 24, 9, 30), taskState: 'Server-owned task state: {"remainingModelRequestsAtRunStart":80}.', memoryChanges: "", contract: null, plan: [],
    scheduled: "", recovery: "", handoffReference: "", outputRecovery: "" };
  const plain = runContextBlock({ ...facts, firstRoundNote: "" }), stated = runContextBlock({ ...facts, firstRoundNote: limitNote(700) });
  const cfg = (block, contextTokens) => ({ endpoint: resolveEndpoint("test"), model: "fixture", contextTokens, maxTokens: 4096, temperature: 0, enableThinking: false, runContext: { block, anchor: request.id } });
  const roomy = requiredInputReserve(conversation.id, 1, cfg(plain, 65536), temp.path);
  // Each envelope's framing is estimated on its own, so a reserve may differ from the one without it by a rounding token.
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1, `${actual} is not ${expected}`);

  // About 600 tokens of room: the limit line in the block and a limit note on the request take none of it.
  const tight = roomy + 600;
  const reserve = requiredInputReserve(conversation.id, 1, cfg(plain, tight), temp.path);
  assert.ok(tight - reserve > 600 && tight - reserve < 1024, "the block's label already uses the margin here");
  appendRuntimeNote(request.id, limitNote(600));
  near(requiredInputReserve(conversation.id, 1, cfg(stated, tight), temp.path), reserve);
  const small = { ...cfg(stated, tight), maxTokens: tight - requiredInputReserve(conversation.id, 1, cfg(stated, tight), temp.path) };
  const prepared = await prepareMessages(conversation.id, 1, small, temp.path);
  assert.ok(prepared.messages.some(message => typeof message.content === "string" && message.content.endsWith(limitNote(600))), "the note is sent");
  assert.ok(prepared.estimatedTokens + small.maxTokens + MARGIN > tight, "the framing uses the margin");
  assert.ok(prepared.estimatedTokens + small.maxTokens + MARGIN <= tight + 100, "only the framing uses it");
  // The head states the run's ceiling where it used to state this request's limit, a few tokens more; limitOverhead
  // (lib/agent/llm.ts) lets those use the margin too. Past the largest response that fits without it, one fits with it.
  const fits = (maxTokens, limitOverhead) => prepareMessages(conversation.id, 1, { ...small, maxTokens, limitOverhead }, temp.path).then(() => true, () => false);
  let most = small.maxTokens, over = tight;
  while (most + 1 < over) { const middle = Math.floor((most + over) / 2); if (await fits(middle, 0)) most = middle; else over = middle; }
  assert.equal(await fits(most + 3, 0), false);
  assert.equal(await fits(most + 3, 3), true, "the head's longer statement uses the margin");
  restoreRuntimeNote(request.id, "");

  // Plenty of room and nothing to compact: the limit line takes its tokens from the response, and the margin stays whole.
  const wide = roomy + 6000, line = requiredInputReserve(conversation.id, 1, cfg(stated, wide), temp.path) - roomy;
  assert.ok(line > 0 && line < 30, `the limit line costs ${line} tokens`);
  const large = { ...cfg(stated, wide), maxTokens: wide - roomy - line };
  const full = await prepareMessages(conversation.id, 1, large, temp.path);
  assert.ok(full.estimatedTokens + large.maxTokens + MARGIN <= wide);

  // Earlier history to compact: the memory reserve pays for the line, the response keeps its room.
  const later = addMessage(conversation.id, "user", "And the earlier rows too?");
  // Keep this final branch in the intended memory-reserve regime after catalog descriptions became smaller.
  // The earlier framing-only branches retain their measured budgets and unchanged assertions.
  let repetitions = 16;
  const history = (block, contextTokens) => ({ ...cfg(block, contextTokens), runContext: { block, anchor: later.id },
    agentIdentity: "\nFixture mandatory context: retain the current task and verify its result.".repeat(repetitions) });
  let withMemory = requiredInputReserve(conversation.id, 2, history(plain, 16384), temp.path);
  // Grow the identity until the reserve drops: from there a compaction step omits the earlier rows and rebuilds a memory.
  for (let previous = 0; withMemory > previous && repetitions < 200;) {
    previous = withMemory; repetitions++;
    withMemory = requiredInputReserve(conversation.id, 2, history(plain, 16384), temp.path);
  }
  near(requiredInputReserve(conversation.id, 2, history(stated, 16384), temp.path), withMemory);
  const remembered = await prepareMessages(conversation.id, 2, { ...history(plain, 16384), maxTokens: 16384 - withMemory }, temp.path);
  assert.ok(remembered.shape.omittedMessages > 0, "fixture actually compacts the earlier rows into memory");
  assert.ok(16384 - withMemory < 4096, "the response is below the ceiling, so the reserve decides it");
});
