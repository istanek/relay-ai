import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { addMessage, appendRuntimeNote, closeDb, createConversation, getAgentState, getObservation, insertRun, listMessages, listObservations, saveMemory, saveRunContextBlock } from "../lib/storage/db.ts";
import { runContextBlock } from "../lib/prompt/runContext.ts";
import { estimateTokens, prepareMessages, requestWindow, requiredInputReserve } from "../lib/prompt/assembly.ts";
import { CONTEXT_MARGIN_TOKENS as MARGIN } from "../lib/harness/tokenBudget.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { runChat } from "../lib/agent/llm.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  return { root: temp.path, cfg: { endpoint: resolveEndpoint("test"), model: "fixture", maxTokens: 512, contextTokens: 32768, temperature: 0, enableThinking: false } };
}
const tool = (id, name, args) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } });
function lastGroup(id, content) {
  addMessage(id, "user", content);
  addMessage(id, "assistant", "", { toolCalls: JSON.stringify([tool("latest", "search_files", { query: "needle", path: "page.html" })]) });
  addMessage(id, "tool", JSON.stringify({ error: "Fixture search failed; inspect the file." }), { toolCallId: "latest", name: "search_files", state: "error" });
}
function assertPairs(messages) {
  for (const [index, message] of messages.entries()) {
    for (const [offset, call] of (message.tool_calls ?? []).entries()) {
      assert.equal(messages[index + offset + 1].role, "tool");
      assert.equal(messages[index + offset + 1].tool_call_id, call.id);
    }
  }
}

test("extractive memory fits its actual serialized budget while preserving the latest request and complete call group", async () => {
  const { root, cfg } = setup();
  const request = `Keep every current constraint. ${"A concrete constraint. ".repeat(500)}`;
  const reference = createConversation("Reference required units"); lastGroup(reference.id, request);
  const required = await prepareMessages(reference.id, 1, cfg, root);
  const toolTokens = requestWindow(cfg).tools;
  const budget = estimateTokens(required.messages) + 1900;
  const bounded = { ...cfg, maxTokens: 32768 - toolTokens - MARGIN - budget };
  assert.ok(bounded.maxTokens >= 128);
  const conversation = createConversation("Escaped historical code");
  const old = addMessage(conversation.id, "user", "Earlier details. ".repeat(1000));
  lastGroup(conversation.id, request);
  // 7,000 saved bytes of quotes and slashes: more than the room the memory has, and more than the old fixed
  // 1,700-token reserve, though the model reads each character once.
  const escapedMemory = '\\"'.repeat(3500);
  saveMemory(conversation.id, escapedMemory, [old.id]);
  const before = listMessages(conversation.id);
  const prepared = await prepareMessages(conversation.id, 2, bounded, root);
  assert.equal(prepared.limit, 32768);
  assert.ok(estimateTokens(prepared.messages) <= budget);
  assert.equal(prepared.messages.findLast(message => message.role === "user").content, request);
  assert.equal(prepared.messages.findLast(message => message.role === "tool").tool_call_id, "latest");
  // Since step 5 the compacted memory is the first history message, not part of the head.
  assert.doesNotMatch(prepared.messages[0].content, /conversation_memory/);
  assert.ok(prepared.messages[1].content.startsWith("[Earlier conversation, compacted by the app; fallible evidence]"));
  assert.match(prepared.messages[1].content, /fallible historical evidence/);
  assert.match(prepared.messages[1].content, /excerpt; middle omitted/);
  assert.ok(getAgentState(conversation.id).memory.length < escapedMemory.length);
  assert.deepEqual(listMessages(conversation.id), before);
  assertPairs(prepared.messages);
});

test("compacted memory keeps the start of an old request that had a run block; run blocks and notes are not evidence", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("Run block before an old request");
  // A Continue-sized block: clock, task state and a carried three-step plan, in the same unit as the request it precedes.
  const block = runContextBlock({ runStart: new Date(2026, 8, 24, 9, 30), memoryChanges: "", contract: null, scheduled: "", recovery: "", handoffReference: "", outputRecovery: "", firstRoundNote: "",
    taskState: `Server-owned task state: ${JSON.stringify({ taskId: "t".repeat(36), attempt: 2, remainingModelRequestsAtRunStart: 80, totalModelRequestLimit: 80 })}. ${"Task state detail. ".repeat(20)}`,
    plan: [{ step: "Inspect the brief and existing files", status: "completed" }, { step: "Write the page", status: "in_progress" }, { step: "Verify the page in a browser", status: "pending" }] });
  for (const id of ["old-run", "new-run"]) insertRun({ id, conversation_id: conversation.id, status: "completed", workspace: root, endpoint: "test", model: "fixture", started: Date.now() });
  saveRunContextBlock("old-run", block);
  addMessage(conversation.id, "user", `GOAL-START: build a dashboard for the sales team. ${"Constraint detail. ".repeat(60)}GOAL-END`, { runId: "old-run" });
  const answer = addMessage(conversation.id, "assistant", `Earlier notes ${"detail ".repeat(9000)}`, { runId: "old-run" });
  appendRuntimeNote(answer.id, `Model requests left for this task, including this one: 3. ${"Note detail. ".repeat(40)}`);
  addMessage(conversation.id, "user", "Now add the footer.", { runId: "new-run" });
  const prepared = await prepareMessages(conversation.id, 2, { ...cfg, contextTokens: 24576, skipAuxiliaryReduction: true }, root);
  assert.equal(prepared.shape.memory, "extractive");
  const memory = getAgentState(conversation.id).memory;
  assert.match(memory, /GOAL-START: build a dashboard/); assert.match(memory, /GOAL-END/);
  assert.doesNotMatch(memory, /Run context from the app|Note from the app|Server-owned task state|Verify the page in a browser/);
});

test("large recorded write/edit arguments project under pressure and exact originals remain scoped and recoverable", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("Large completed tool group");
  const html = '<div data-label="fixture">A full original line.</div>\n'.repeat(2500);
  addMessage(conversation.id, "user", "Finish this page and inspect the failed edit.");
  const originals = [
    tool("write", "write_file", { path: "page.html", content: html, expected_hash: "" }),
    tool("edit", "edit_file", { path: "page.html", old_text: html, new_text: `${html}\nnew footer`, expected_hash: "original-hash" }),
    tool("read", "read_file", '{ "path" : "page.html" }'),
  ];
  const recorded = addMessage(conversation.id, "assistant", "Recorded file actions", { toolCalls: JSON.stringify(originals) });
  for (const call of originals) addMessage(conversation.id, "tool", JSON.stringify(call.id === "edit" ? { error: "old_text was not found" } : { path: "page.html", verified: call.id === "write" }), { toolCallId: call.id, name: call.function.name, state: call.id === "edit" ? "error" : "done" });
  const before = listMessages(conversation.id);
  const reserve = requiredInputReserve(conversation.id, 2, cfg, root);
  assert.ok(reserve + cfg.maxTokens < 32768);
  const prepared = await prepareMessages(conversation.id, 2, cfg, root);
  assertPairs(prepared.messages);
  const calls = prepared.messages.find(message => message.tool_calls)?.tool_calls;
  assert.deepEqual(calls.map(call => [call.id, call.function.name]), originals.map(call => [call.id, call.function.name]));
  assert.equal(calls[2].function.arguments, originals[2].function.arguments, "Small arguments retain their original bytes");
  for (let index = 0; index < 2; index++) {
    const args = JSON.parse(calls[index].function.arguments);
    assert.equal(args.path, "page.html"); assert.equal(args.expected_hash, index ? "original-hash" : "");
    const projected = index ? args.old_text : args.content;
    assert.match(projected, /Historical argument omitted, not file content/);
    assert.ok(!projected.includes("A full original line"), "No partial executable source is shown as a replacement value");
    const handle = projected.match(/args_[a-f0-9]{64}/)[0];
    const stored = getObservation(handle);
    assert.equal(JSON.parse(stored.content).arguments, originals[index].function.arguments);
    let recovered = "", pages = 1;
    for (let page = 1; page <= pages; page++) {
      const outcome = await executeTool("obs_recall", { handle, page }, { conversationId: conversation.id, workspace: root });
      pages = outcome.result.pages; recovered += outcome.result.text;
    }
    assert.equal(JSON.parse(recovered).arguments, originals[index].function.arguments);
    const other = createConversation("Other conversation");
    const denied = await executeTool("obs_recall", { handle }, { conversationId: other.id, workspace: root });
    assert.match(denied.result.error, /Unknown handle/);
  }
  assert.match(prepared.messages.find(message => message.role === "tool" && message.tool_call_id === "edit").content, /old_text was not found/);
  assert.deepEqual(listMessages(conversation.id), before);
  assert.equal(listMessages(conversation.id).find(row => row.id === recorded.id).tool_calls, JSON.stringify(originals));
  await prepareMessages(conversation.id, 3, cfg, root);
  assert.equal(listObservations(conversation.id).length, 2, "Repeated accounting and preparation reuse stable argument archives");
});

test("current incoming write and edit arguments execute exactly before only their historical copies are projected", async () => {
  const { root } = setup();
  process.env.LLM_MAX_TOKENS = "16384";
  const html = 'START\n<section data-title="Exact fixture">Original full HTML line.</section>\n'.repeat(1800);
  const edited = `${html}\nEND-OF-EXACT-EDIT`;
  const provider = await fakeProvider((body, response, count) => {
    if (count === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "page.html", content: html, expected_hash: "" } }] });
    const history = body.messages.findLast(message => message.tool_calls)?.tool_calls[0];
    assert.match(history.function.arguments, /Historical argument omitted, not file content/);
    if (count === 2) return reply(response, { calls: [{ name: "edit_file", args: { path: "page.html", old_text: html, new_text: edited } }] });
    return reply(response, { content: "The full page and its footer were written." });
  });
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const conversation = createConversation("Large live HTML output"); addMessage(conversation.id, "user", "Create the full HTML page and add its footer.");
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "fixture", workspace: root });
  assert.equal(outcome.status, "completed"); assert.equal(provider.requests.length, 3);
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), edited);
  const calls = listMessages(conversation.id).filter(row => row.tool_calls).flatMap(row => JSON.parse(row.tool_calls));
  assert.equal(JSON.parse(calls[0].function.arguments).content, html);
  assert.equal(JSON.parse(calls[1].function.arguments).old_text, html);
  assert.equal(JSON.parse(calls[1].function.arguments).new_text, edited);
  assert.ok(calls.every(call => !call.function.arguments.includes("Historical argument omitted")));
});

test("copied historical argument placeholders cannot corrupt live writes, while exact recovery and repairing old_text remain possible", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("Copied projection regression");
  const html = '<p>Complete original content with ordinary … ellipses.</p>\n'.repeat(2200);
  const original = tool("original", "write_file", { path: "page.html", content: html });
  addMessage(conversation.id, "user", "Write and edit this complete page.");
  addMessage(conversation.id, "assistant", "", { toolCalls: JSON.stringify([original]) });
  addMessage(conversation.id, "tool", JSON.stringify({ path: "page.html", verified: true }), { toolCallId: original.id, name: "write_file", state: "done" });
  const before = listMessages(conversation.id);
  const prepared = await prepareMessages(conversation.id, 2, cfg, root);
  const reference = JSON.parse(prepared.messages.find(message => message.tool_calls).tool_calls[0].function.arguments).content;
  const legacy = reference.replace("omitted, not file content", "excerpt, not executable text") + '\n<script>[1,2,\n[… excerpt; middle omitted …]\n3]</script>';
  const context = { conversationId: conversation.id, workspace: root };
  writeFileSync(join(root, "page.html"), html);
  for (const copied of [reference, legacy]) {
    const args = { path: "page.html", old_text: html, new_text: copied };
    await assert.rejects(executeTool("edit_file", args, context), /Historical argument placeholders cannot be written/);
    assert.equal(args.new_text, copied, "The incoming request remains immutable for truthful history");
    assert.equal(readFileSync(join(root, "page.html"), "utf8"), html);
    await assert.rejects(executeTool("write_file", { path: "copy.html", content: copied }, context), /No file was changed/);
    assert.equal(existsSync(join(root, "copy.html")), false);
  }
  // This is the actual failure mode seen with a local model: it copied a
  // synthetic source preview into JSON. A later exact edit must be able to repair it.
  writeFileSync(join(root, "page.html"), legacy);
  const handle = reference.match(/args_[a-f0-9]{64}/)[0];
  let recovered = "", pages = 1;
  for (let page = 1; page <= pages; page++) {
    const outcome = await executeTool("obs_recall", { handle, page }, context);
    pages = outcome.result.pages; recovered += outcome.result.text;
  }
  const complete = JSON.parse(JSON.parse(recovered).arguments).content;
  await executeTool("edit_file", { path: "page.html", old_text: legacy, new_text: complete }, context);
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), html);
  // Ordinary excerpt punctuation and unrelated quoted documentation are not a match.
  const prose = 'Documentation: [… excerpt; middle omitted …] and ordinary … ellipses.';
  await executeTool("write_file", { path: "notes.txt", content: prose }, context);
  const other = createConversation("Independent quotation");
  await executeTool("write_file", { path: "quoted.txt", content: legacy }, { ...context, conversationId: other.id });
  assert.deepEqual(listMessages(conversation.id), before, "Projection and rejection never rewrite recorded originals");
});

test("cancelled context preparation and argument recall stop before any work", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("Cancelled projection"); addMessage(conversation.id, "user", "Stop.");
  const signal = AbortSignal.abort(new DOMException("Stopped fixture", "AbortError"));
  await assert.rejects(prepareMessages(conversation.id, 1, cfg, root, signal), /Stopped fixture/);
  assert.deepEqual(listObservations(conversation.id), []);
  await assert.rejects(executeTool("obs_recall", { handle: "args_fixture" }, { conversationId: conversation.id, workspace: root, signal }), /Stopped fixture/);
});
