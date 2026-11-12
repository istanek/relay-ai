import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversation, closeDb, listMessages, listRuns, getAgentState, addMessage, updateMessage, finishRun, markObservationsPacked } from "../lib/storage/db.ts";
import { archiveIfLarge, project, recall, withHandle } from "../lib/prompt/observations.ts";
import { runChat } from "../lib/agent/llm.ts";
import { parseArguments } from "../lib/agent/runLoopDispatch.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { prepareMessages, summarizeForCompaction } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { sseData } from "../lib/platform/sse.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { POST as stop } from "../app/api/runs/[id]/stop/route.ts";
import { GET as browseWorkspace } from "../app/api/workspace/route.ts";
import { GET as conversations } from "../app/api/conversations/route.ts";
import { changeLocalModel, localModelChanging } from "../lib/models/localModels.ts";
import { fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(async () => { closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const workspace = () => { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); process.env.AGENT_WORKSPACE = temp.path; return temp.path; };
const provider = async handler => { const fake = await fakeProvider(handler); cleanups.push(() => fake.close()); useProvider(fake.url); return fake; };

test("disconnect detaches an observer while separate chats run and Stop remains scoped", async () => {
  await provider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Background test" } }] }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Still working" } }] })}\n\n`);
  });
  // This test observes two simultaneous streams; provision that capacity.
  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "2";
  cleanups.push(() => { delete process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS; });
  workspace();
  const first = createConversation("First"), second = createConversation("Second");
  const disconnect = new AbortController();
  const start = (id, signal) => chat(new Request("http://localhost/api/chat", { method: "POST", signal,
    body: JSON.stringify({ conversationId: id, endpoint: "test", model: "test-model", message: { content: "Keep working" } }) }));
  const response = await start(first.id, disconnect.signal);
  for await (const payload of sseData(response.body)) { if (JSON.parse(payload).type === "delta") { disconnect.abort(); break; } }
  const firstRun = listRuns(first.id)[0]; assert.equal(firstRun.status, "running");
  const secondResponse = await start(second.id);
  for await (const payload of sseData(secondResponse.body)) { if (JSON.parse(payload).type === "delta") break; }
  const secondRun = listRuns(second.id)[0]; assert.equal(secondRun.status, "running");
  const rows = (await (await conversations()).json()).conversations;
  assert.ok(rows.filter(row => row.running).length === 2);
  const stopAndWait = async (conversationId, runId) => {
    const response = await stop(new Request("http://localhost", { method: "POST" }), { params: Promise.resolve({ id: runId }) });
    assert.equal(response.status, 200);
    // Stop acknowledges the abort before the provider stream and durable run
    // finish closing. Allow slower Windows/build workers without a fixed sleep.
    const deadline = Date.now() + 5000;
    while (listRuns(conversationId)[0].status === "running" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(listRuns(conversationId)[0].status, "stopped");
  };
  await stopAndWait(first.id, firstRun.id);
  assert.equal(listRuns(second.id)[0].status, "running");
  await stopAndWait(second.id, secondRun.id);
  assert.equal(listMessages(first.id).at(-1).content, "Still working");
});

test("Workspace browses the run's pinned folder, previews files and refuses traversal", async () => {
  useProvider("http://127.0.0.1:1/v1"); const root = workspace();
  const conv = createConversation("Files"), entry = beginRun(conv.id, root, "test", "test-model");
  writeFileSync(join(root, "example.py"), "print('hello')\n");
  addMessage(conv.id, "tool", JSON.stringify({ stdout: "hello", exitCode: 0 }), { name: "run_command", runId: entry.run.id });
  finishRun(entry.run.id, "completed"); entry.dispose();
  process.env.AGENT_WORKSPACE = join(root, "different");
  const tree = await (await browseWorkspace(new Request(`http://localhost/api/workspace?tree=1&runId=${entry.run.id}`))).json();
  assert.equal(tree.root, root); assert.equal(tree.entries[0].path, "example.py"); assert.equal(tree.commands.length, 1);
  const file = await (await browseWorkspace(new Request(`http://localhost/api/workspace?file=example.py&runId=${entry.run.id}`))).json();
  assert.equal(file.content, "print('hello')\n");
  assert.equal((await browseWorkspace(new Request(`http://localhost/api/workspace?file=../outside&runId=${entry.run.id}`))).status, 400);
  assert.equal((await browseWorkspace(new Request("http://localhost/api/workspace?tree=1&runId=missing"))).status, 404);
});

test("an explicit provider context rejection reduces the budget and retries without replaying actions", async () => {
  const fake = await provider((_body, response, count) => {
    // The full tool catalog (MCP installation, scheduling) and the system
    // instructions take about 12.3k tokens; the fixture window leaves the saved
    // 4,096 output intact when testing a recoverable context mismatch.
    if (count === 1) { response.writeHead(400); response.end("maximum context length is 20480 tokens"); }
    else reply(response, { content: "Fits the smaller window." });
  });
  process.env.LLM_MAX_TOKENS = "4096";
  const root = workspace(), conv = createConversation("Context fallback"); addMessage(conv.id, "user", "Hello");
  const result = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "completed"); assert.equal(result.stats.contextLimit, 20480);
  assert.equal(fake.requests.length, 2); assert.equal(fake.requests[1].max_tokens, 4096);
  assert.ok(result.stats.contextTokens + fake.requests[1].max_tokens < 20480, "Input and output still fit the smaller window");
});

test("an unusably small provider context fails clearly without repeated requests", async () => {
  const fake = await provider((_body, response) => { response.writeHead(400); response.end("maximum context length is 4096 tokens"); });
  const root = workspace(), conv = createConversation("Small context"); addMessage(conv.id, "user", "Hello");
  await assert.rejects(runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: root }), /context is too small/);
  assert.equal(fake.requests.length, 1);
});

test("local model changes exclude concurrent reloads and new agent starts on that server", async () => {
  const url = `http://127.0.0.1:${process.env.LLAMA_PORT || 8080}/v1`;
  useProvider(url); workspace(); const conv = createConversation("Reload guard");
  await changeLocalModel(async () => {
    assert.equal(localModelChanging(url), true);
    await assert.rejects(changeLocalModel(() => {}), /already in progress/);
    const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId: conv.id, endpoint: "test", model: "test-model", message: { content: "Start" } }) }));
    assert.equal(response.status, 400); assert.match((await response.json()).error, /local model is loading/); assert.equal(listRuns(conv.id).length, 0);
  });
  assert.equal(localModelChanging(url), false);
  const run = beginRun(conv.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  try { await assert.rejects(changeLocalModel(() => {}), /background agents/); }
  finally { finishRun(run.run.id, "completed"); run.dispose(); }
});

test("single-line JSON stays whole until a compaction step packs it; recall reproduces UTF-8 without crossing conversations", () => {
  useProvider("http://127.0.0.1:1/v1");
  const conversation = createConversation("Archive");
  const other = createConversation("Other");
  const original = JSON.stringify({ text: "Příliš žluťoučký 🦊\n".repeat(9000) });
  const packed = archiveIfLarge(conversation.id, "fetch_page", original, 5);
  // No packing by age: an observation is whole on every request until a compaction step sets packed_at.
  for (let request = 0; request < 12; request++) assert.equal(project(original, packed.handle), original);
  assert.ok(Buffer.byteLength(project(original, packed.handle, "pack")) < 1600, "the view a compaction step would send");
  markObservationsPacked([packed.handle], 9);
  const view = project(original, packed.handle);
  assert.ok(Buffer.byteLength(view) < 1600);
  assert.equal(project(original, packed.handle), view, "a packed view is byte-stable");
  assert.equal(project(original, packed.handle, "full"), original);
  const first = recall(packed.handle, 1, conversation.id);
  const recovered = Array.from({ length: first.pages }, (_, index) => recall(packed.handle, index + 1, conversation.id).text).join("");
  assert.equal(recovered, original);
  assert.equal(recall(packed.handle, 1, other.id), null);
});

test("malformed or missing action arguments cannot overwrite a file", async () => {
  useProvider("http://127.0.0.1:1/v1");
  const root = workspace();
  writeFileSync(join(root, "important.txt"), "keep me");
  const context = { conversationId: createConversation("Validate").id, workspace: root };
  assert.throws(() => parseArguments('{"path":"important.txt","content":"unfinished'), /invalid JSON/);
  await assert.rejects(executeTool("write_file", { path: "important.txt" }, context), /content is required/);
  await assert.rejects(executeTool("run_command", { command: "x", timeout_seconds: -1 }, context), /integer/);
  assert.equal(readFileSync(join(root, "important.txt"), "utf8"), "keep me");
});

test("multi-round agent persists its plan, verifies writes and consumes tool results", async () => {
  const fake = await provider((body, response, count) => {
    if (count === 1) reply(response, { calls: [{ name: "update_plan", args: { steps: [{ step: "Write and inspect the file", status: "in_progress" }] } }] });
    else if (count === 2) reply(response, { calls: [{ name: "write_file", args: { path: "hello.txt", content: "hello", expected_hash: "" } }] });
    else if (count === 3) reply(response, { calls: [{ name: "read_file", args: { path: "hello.txt" } }] });
    else if (count === 4) reply(response, { calls: [{ name: "update_plan", args: { steps: [{ step: "Write and inspect the file", status: "completed" }] } }] });
    else reply(response, { content: "Written and verified.", thinking: "Checked the read result." });
  });
  const root = workspace();
  const conversation = createConversation("Agent");
  addMessage(conversation.id, "user", "Write hello.txt and verify it.");
  const events = [];
  const outcome = await runChat(conversation.id, event => events.push(event), { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.stats.toolCalls, 4);
  assert.equal(outcome.stats.model, "actually-served");
  assert.equal(readFileSync(join(root, "hello.txt"), "utf8"), "hello");
  assert.equal(getAgentState(conversation.id).plan[0].status, "completed");
  assert.equal(listMessages(conversation.id).at(-1).reasoning, "Checked the read result.");
  const ids = listMessages(conversation.id).filter(row => row.role === "tool").map(row => row.tool_call_id);
  assert.equal(new Set(ids).size, 4);
  assert.ok(fake.requests.at(-1).messages.some(message => message.role === "tool" && message.content.includes('"verified":true')));
  assert.ok(events.some(event => event.type === "plan"));
});

test("Stop keeps partial text, marks the run stopped and permits a later run", async () => {
  await provider((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Partial answer" } }] })}\n\n`);
  });
  workspace();
  const conversation = createConversation("Stop");
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId: conversation.id, endpoint: "test", model: "test-model", message: { content: "Think slowly" } }) }));
  let runId;
  const events = [];
  for await (const payload of sseData(response.body)) {
    const event = JSON.parse(payload); events.push(event);
    if (event.type === "run") runId = event.run.id;
    if (event.type === "delta") {
      const stopped = await stop(new Request("http://localhost", { method: "POST" }), { params: Promise.resolve({ id: runId }) });
      assert.equal(stopped.status, 200);
    }
  }
  assert.equal(listRuns(conversation.id)[0].status, "stopped");
  assert.equal(listMessages(conversation.id).at(-1).content, "Partial answer");
  assert.equal(events.filter(event => event.type === "run").at(-1).run.status, "stopped");
  const next = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  finishRun(next.run.id, "completed"); next.dispose();
});

test("cancelled tool group records skipped calls without executing their writes", async () => {
  await provider((_body, response) => reply(response, { calls: [{ name: "write_file", args: { path: "first.txt", content: "first" } }, { name: "write_file", args: { path: "second.txt", content: "second" } }] }));
  const root = workspace();
  const conversation = createConversation("Tool cancellation");
  addMessage(conversation.id, "user", "Make files");
  const controller = new AbortController();
  await assert.rejects(runChat(conversation.id, event => {
    if (event.type === "stage" && event.state === "done") controller.abort(new DOMException("Stopped", "AbortError"));
  }, { endpoint: "test", model: "test-model", workspace: root, signal: controller.signal }), /Stopped/);
  const results = listMessages(conversation.id).filter(row => row.role === "tool");
  assert.equal(results.length, 2);
  assert.equal(results[1].state, "stopped");
  assert.throws(() => readFileSync(join(root, "second.txt")), /ENOENT/);
});

test("budget exhaustion requests a prose-only wrap-up instead of silently ending", async () => {
  const fake = await provider((body, response) => body.tools ? reply(response, { calls: [{ name: "list_files", args: {} }] }) : reply(response, { content: "Inspected the folder; more work remains." }));
  process.env.LLM_MAX_ROUNDS = "1";
  const root = workspace();
  const conversation = createConversation("Budget");
  addMessage(conversation.id, "user", "Inspect everything");
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "budget_exhausted");
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.requests[1].tools, undefined);
  assert.ok(listMessages(conversation.id).at(-1).content.includes("more work remains"));
});

test("context compaction retains the newest request, complete call groups and recoverable history", async () => {
  // Keep room for the expanded real tool schema; the large history below must
  // still compact while retaining the newest user request and complete groups.
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "16000" });
  const root = workspace();
  const conversation = createConversation("Context");
  for (let i = 0; i < 18; i++) {
    addMessage(conversation.id, "user", `Requirement ${i}: ${"Some specific background. ".repeat(150)}`);
    const assistant = addMessage(conversation.id, "assistant", "Checking evidence", { toolCalls: JSON.stringify([{ id: `call-${i}`, type: "function", function: { name: "read_file", arguments: '{"path":"x"}' } }]) });
    addMessage(conversation.id, "tool", JSON.stringify({ text: "Evidence ".repeat(300) }), { toolCallId: `call-${i}`, name: "read_file" });
  }
  addMessage(conversation.id, "user", "Latest request must stay intact.");
  const before = listMessages(conversation.id).length;
  const prepared = await prepareMessages(conversation.id, 1, { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: 0.3, enableThinking: false }, root);
  assert.ok(prepared.messages.length < before);
  assert.ok(prepared.estimatedTokens + 512 < 16000);
  assert.equal(prepared.messages.findLast(message => message.role === "user").content, "Latest request must stay intact.");
  // The compacted memory is the first history message; the head stays the same with or without it.
  assert.ok(!prepared.messages[0].content.includes("conversation_memory"));
  assert.equal(prepared.messages[1].role, "user");
  assert.ok(prepared.messages[1].content.startsWith("[Earlier conversation, compacted by the app; fallible evidence]"));
  assert.ok(prepared.messages[1].content.includes("conversation_memory"));
  for (let index = 0; index < prepared.messages.length; index++) {
    const message = prepared.messages[index];
    for (const call of message.tool_calls ?? []) assert.equal(prepared.messages[index + 1].tool_call_id, call.id);
  }
  assert.equal(listMessages(conversation.id).length, before);
  const recalled = await executeTool("history_recall", { query: "Requirement 0" }, { conversationId: conversation.id, workspace: root });
  assert.ok(recalled.result.text.includes("Requirement 0"));
});

test("verified log receipts are cached and preserve recoverable originals", async () => {
  const fake = await provider((body, response) => {
    const source = JSON.parse(body.messages[1].content);
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ source_sha256: source.source_sha256, exit_code: source.exitCode, quotes: [{ stream: "stderr", text: "missing config.json" }] }) }, finish_reason: "stop" }] }));
  });
  const root = workspace();
  process.env.REDUCER_ENDPOINT = "test"; process.env.REDUCER_MODEL = "cheap-model";
  const conversation = createConversation("Reducer");
  addMessage(conversation.id, "user", "Fix the build");
  const content = JSON.stringify({ exitCode: 2, stderr: "missing config.json\n".repeat(2600) });
  const archive = archiveIfLarge(conversation.id, "run_command", content, 1);
  const group = (id, name, result) => {
    addMessage(conversation.id, "assistant", "", { toolCalls: JSON.stringify([{ id, type: "function", function: { name, arguments: "{}" } }]) });
    addMessage(conversation.id, "tool", result, { toolCallId: id, name });
  };
  group("build", "run_command", withHandle(content, archive.handle));
  group("listing", "list_files", '{"entries":["config.example.json"]}');
  addMessage(conversation.id, "user", "Add the missing config.");
  // The log is whole until the history passes 85% of the budget; the compaction step that packs it reduces it once,
  // before its response limit is planned and its packed view first sent, and the view stays the same bytes afterwards.
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, contextTokens: 24576, temperature: 0.3, enableThinking: false };
  assert.equal(await summarizeForCompaction(conversation.id, cfg, root), 1);
  const first = await prepareMessages(conversation.id, 4, cfg, root);
  assert.equal(await summarizeForCompaction(conversation.id, cfg, root), 0, "no step is due after it");
  const second = await prepareMessages(conversation.id, 5, cfg, root);
  assert.equal(first.shape.compacted, true); assert.equal(second.shape.compacted, false);
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].model, "cheap-model");
  assert.equal(fake.requests[0].tools, undefined);
  const view = first.messages.find(message => message.tool_call_id === "build").content;
  assert.equal(second.messages.find(message => message.tool_call_id === "build").content, view);
  assert.equal(project(content, archive.handle), view);
  assert.ok(view.includes("verified_log_receipt"));
  assert.ok(view.includes('"exit_code":2'));
  assert.equal(recall(archive.handle, 1, conversation.id).text, content.slice(0, 4096));
});

test("exclusive runs reject duplicates and recovery closes incomplete tool calls", () => {
  useProvider("http://127.0.0.1:1/v1"); const root = workspace();
  const conversation = createConversation("Recovery");
  const entry = beginRun(conversation.id, root, "test", "test-model");
  assert.throws(() => beginRun(conversation.id, root, "test", "test-model"), /already/);
  addMessage(conversation.id, "assistant", "", { runId: entry.run.id, toolCalls: JSON.stringify([{ id: "unfinished", type: "function", function: { name: "write_file", arguments: "{}" } }]) });
  finishRun(entry.run.id, "interrupted"); entry.dispose();
  const next = beginRun(conversation.id, root, "test", "test-model");
  const result = listMessages(conversation.id).find(row => row.tool_call_id === "unfinished");
  assert.ok(result.content.includes("may have taken effect"));
  finishRun(next.run.id, "completed"); next.dispose();
});
