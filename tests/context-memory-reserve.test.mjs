import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, closeDb, createConversation, getAgentState, listAttachments, listMessages } from "../lib/db.ts";
import { estimateTokens, prepareMessages, requiredInputReserve } from "../lib/context.ts";
import { resolveEndpoint } from "../lib/provider.ts";
import { availableTools } from "../lib/tools.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=";

async function fixture() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 65536, maxTokens: 512, temperature: 0, enableThinking: false };
  const conversation = createConversation("Four visual results near the context boundary");
  const old = addMessage(conversation.id, "user", "Earlier transcript already completed. ".repeat(800));
  const request = "Build the website from these images. Preserve the requested interactions.";
  addMessage(conversation.id, "user", request);
  const calls = Array.from({ length: 4 }, (_, index) => ({ id: `image-call-${index}`, type: "function", function: { name: "view_image", arguments: JSON.stringify({ path: `reference-${index}.png` }) } }));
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
    requiredTokens: estimateTokens(mandatory), toolTokens: Math.ceil(Buffer.byteLength(JSON.stringify(availableTools())) / 3) };
}

for (const pressure of [1, 0.65]) for (const spare of [0, 500, 1200]) {
  test(`four complete visual results survive with ${spare} extra tokens at pressure ${pressure}`, async () => {
    const f = await fixture();
    const contextTokens = f.toolTokens + 1024 + 128 + Math.ceil((f.requiredTokens + spare) / pressure);
    const cfg = { ...f.cfg, contextTokens, maxTokens: 16384 };
    const reserve = requiredInputReserve(f.conversation.id, 2, cfg, f.root, pressure);
    assert.ok(reserve + 128 <= contextTokens, "Optional historical memory must leave room for a minimum response");
    cfg.maxTokens = Math.max(128, Math.min(cfg.maxTokens, contextTokens - reserve));
    const withoutMemory = contextTokens - f.toolTokens - 1024 - Math.ceil(f.requiredTokens / pressure);
    assert.ok(cfg.maxTokens >= Math.min(1024, withoutMemory), "Optional memory must not consume the available useful response allowance");
    const budget = Math.floor((contextTokens - cfg.maxTokens - f.toolTokens - 1024) * pressure);
    const prepared = await prepareMessages(f.conversation.id, 2, cfg, f.root, undefined, undefined, pressure);
    assert.ok(estimateTokens(prepared.messages) <= budget);
    assert.ok(prepared.estimatedTokens + cfg.maxTokens + 1024 <= contextTokens);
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
    if (spare <= 500) assert.equal(state.memory, "", "Near the boundary, mandatory input and a useful response take precedence over historical memory");
    else assert.ok(state.memory && Buffer.byteLength(state.memory) < 4400, "Memory fits only the space actually left");
    assert.deepEqual(listMessages(f.conversation.id), f.rows);
    assert.deepEqual(listAttachments(f.rows.map(row => row.id)), f.attachments);
  });
}

for (const ceiling of [128, 512]) {
  test(`memory reservation respects a saved ${ceiling}-token response ceiling`, async () => {
    const f = await fixture();
    const cfg = { ...f.cfg, contextTokens: f.toolTokens + 1024 + f.requiredTokens + 128 + 500, maxTokens: ceiling };
    const reserve = requiredInputReserve(f.conversation.id, 2, cfg, f.root);
    const allocated = Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve));
    assert.equal(allocated, ceiling, "Historical memory must not shrink an already small requested response");
    const prepared = await prepareMessages(f.conversation.id, 2, { ...cfg, maxTokens: allocated }, f.root);
    assert.ok(prepared.estimatedTokens + allocated + 1024 <= cfg.contextTokens);
    assert.equal(cfg.maxTokens, ceiling, "Reservation never changes the configured ceiling");
  });
}

for (const pressure of [1, 0.65]) {
  test(`truly oversized mandatory visual evidence still fails accurately at pressure ${pressure}`, async () => {
    const f = await fixture();
    const contextTokens = f.toolTokens + 1024 + 128 + Math.ceil((f.requiredTokens - 2) / pressure);
    const cfg = { ...f.cfg, contextTokens, maxTokens: 128 };
    assert.ok(requiredInputReserve(f.conversation.id, 2, cfg, f.root, pressure) + 128 > contextTokens);
    const state = getAgentState(f.conversation.id);
    await assert.rejects(prepareMessages(f.conversation.id, 2, cfg, f.root, undefined, undefined, pressure), /current message and latest tool result exceed/);
    assert.deepEqual(getAgentState(f.conversation.id), state);
    assert.deepEqual(listMessages(f.conversation.id), f.rows);
    assert.deepEqual(listAttachments(f.rows.map(row => row.id)), f.attachments);
  });
}
