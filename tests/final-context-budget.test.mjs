import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, getAgentState, nextRequestIndex } from "../lib/storage/db.ts";
import { archiveIfLarge } from "../lib/prompt/observations.ts";
import { estimateTokens } from "../lib/prompt/assembly.ts";
import { tokenCounter } from "../lib/prompt/contextPolicy.ts";
import { CONTEXT_MARGIN_TOKENS as MARGIN } from "../lib/harness/tokenBudget.ts";
import { runChat } from "../lib/agent/llm.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { root: temp.path, provider };
}

test("final summary preserves its time reserve by skipping both configured auxiliary reducers", async () => {
  let auxiliary = 0;
  const { root, provider } = await setup((body, response) => {
    if (!body.stream) { auxiliary++; return response.end(JSON.stringify({ choices: [{ message: { content: "Reduced history." } }] })); }
    assert.equal(body.tools, undefined);
    // Closing uses its existing effective ceiling; the AbortSignal remains the
    // time bound rather than a token cap based on assumed generation speed.
    assert.ok(body.max_tokens > 2048 && body.max_tokens <= 4096, 'The actual prompt may lower the effective 4096-token ceiling; the former 2048 cap does not');
    assert.ok(estimateTokens(body.messages) + body.max_tokens + MARGIN <= 16384);
    reply(response, { content: "Verified progress remains available; this run reached its time limit." });
  });
  saveHarnessSettings({ ...harnessSettings(), contextTokens: 16384, maxOutputTokens: 16384, reducerEndpoint: "test", reducerModel: "reducer-fixture" });
  const conversation = createConversation("Final summary fixture");
  for (let i = 0; i < 30; i++) {
    addMessage(conversation.id, "user", `Earlier requirement ${i}: ${"long historical note ".repeat(150)}`);
    addMessage(conversation.id, "assistant", "Earlier evidence was reviewed.");
  }
  archiveIfLarge(conversation.id, "web_fetch", "Archived research evidence. ".repeat(1000), 0);
  for (let i = 0; i < 3; i++) nextRequestIndex(conversation.id);
  addMessage(conversation.id, "user", "Finish with the available evidence.");
  let budgetReads = 0; const events = [];
  const outcome = await runChat(conversation.id, event => events.push(event), { endpoint: "test", model: "test-model", workspace: root, remainingMs: () => budgetReads++ === 0 ? 100000 : 1000 });
  assert.equal(outcome.status, "budget_exhausted"); assert.match(outcome.reason, /closing summary/);
  assert.equal(auxiliary, 0, "No observation reducer or history summarizer may consume the reserved closing time");
  assert.equal(provider.requests.length, 1);
  assert.ok(events.some(event => event.type === "context" && event.omittedMessages > 0));
  assert.match(getAgentState(conversation.id).memory, /Extractive memory/);
});

test("a deliberating reducer still writes working memory: the budget leaves room, and a cut-off memory says where the rest is", async () => {
  // The chat-title bug again, in the place where it is invisible. At 800 tokens a model that cannot switch
  // deliberation off spent the whole budget before its first visible word, came back with finish_reason "length",
  // and lib/prompt/assembly.ts set memory = "" - so long conversations quietly dropped to an extractive dump and nothing
  // said so. The budget now leaves room; a memory that is still cut off keeps what arrived and names where the rest is.
  const budgets = [];
  const { root } = await setup((body, response) => {
    if (body.stream) return reply(response, { content: "Done." });
    const system = String(body.messages?.[0]?.content ?? "");
    if (!/working memory/i.test(system)) return response.end(JSON.stringify({ choices: [{ message: { content: "Reduced evidence." } }] }));
    budgets.push(Number(body.max_tokens ?? body.max_completion_tokens ?? 0));
    const deliberation = "Weighing which constraints still matter. ".repeat(20);
    return response.end(JSON.stringify({ choices: [{ message: { content: "The user wants the report; the search step failed", reasoning_content: deliberation }, finish_reason: "length" }] }));
  });
  saveHarnessSettings({ ...harnessSettings(), contextTokens: 16384, maxOutputTokens: 16384, reducerEndpoint: "test", reducerModel: "reducer-fixture" });
  const conversation = createConversation("Deliberating reducer");
  for (let i = 0; i < 30; i++) {
    addMessage(conversation.id, "user", `Earlier requirement ${i}: ${"long historical note ".repeat(150)}`);
    addMessage(conversation.id, "assistant", "Earlier evidence was reviewed.");
  }
  addMessage(conversation.id, "user", "Finish with the available evidence.");
  await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.ok(budgets.length, "the working-memory reduction ran");
  assert.ok(budgets.every(room => room >= 1600), `a deliberating model needs room before its answer: ${budgets}`);
  const { memory } = getAgentState(conversation.id);
  assert.match(memory, /The user wants the report/, "what the reducer managed to write is kept");
  assert.match(memory, /history_recall still has the conversation in full/, "and the agent is told it is incomplete");
  assert.doesNotMatch(memory, /Extractive memory/, "a truncated reduction is not a silent fallback");
});

test("the original run deadline still interrupts a closing stream without an auxiliary call or retry", async () => {
  const controller = new AbortController();
  const { root, provider } = await setup((body, response) => {
    assert.equal(body.tools, undefined);
    assert.equal(body.stream, true);
    assert.ok(body.max_tokens <= harnessSettings().maxOutputTokens);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial verified summary' } }] })}\n\n`);
  });
  const conversation = createConversation('Closing deadline fixture');
  addMessage(conversation.id, 'user', 'Summarize the available evidence.');
  await assert.rejects(runChat(conversation.id, event => {
    if (event.type === 'delta') controller.abort(new DOMException('Original deadline reached', 'TimeoutError'));
  }, { endpoint: 'test', model: 'test-model', workspace: root,
    signal: controller.signal, remainingMs: () => 1000 }), error => error.name === 'TimeoutError');
  assert.equal(provider.requests.length, 1, 'No retry or extra summarizer may outlive the run deadline');
});

test("large indispensable document input reduces the response ceiling while retaining the saved16k preference", async () => {
  const { root, provider } = await setup((body, response) => {
    assert.ok(body.max_tokens < 16384 && body.max_tokens >= 128);
    const catalog = tokenCounter().tools(body.tools);
    assert.ok(estimateTokens(body.messages) + catalog + body.max_tokens + MARGIN <= 32768);
    assert.match(JSON.stringify(body.messages), /LAST-DOCUMENT-LINE/);
    reply(response, { content: "The complete supplied document was considered." });
  });
  saveHarnessSettings({ ...harnessSettings(), contextTokens: 32768, maxOutputTokens: 16384 });
  const conversation = createConversation("Large document"), message = addMessage(conversation.id, "user", "Summarize this complete document.");
  addAttachment(message.id, { id: "document", name: "requirements.txt", mime: "text/plain", kind: "document", text: "Detailed project requirements and constraints. ".repeat(800) + "LAST-DOCUMENT-LINE", data: "", note: "" });
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed"); assert.equal(provider.requests.length, 1); assert.equal(harnessSettings().maxOutputTokens, 16384);
});
