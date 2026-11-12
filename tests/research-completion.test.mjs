import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { runChat } from "../lib/agent/llm.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_TOKENS: "4096", LLM_ENABLE_THINKING: "true", LLM_CHAT_TEMPLATE_KWARGS: "1" });
  process.env.X_SEARCH_ENDPOINT = "test";
  const conversation = createConversation("Research completion");
  addMessage(conversation.id, "user", "Summarize today's AI announcements with cited sources.");
  return { conversation, root: temp.path, provider };
}

test("a large batch of speculative X searches is bounded and retained evidence reaches the answer", async () => {
  let searches = 0, turns = 0;
  const { conversation, root } = await setup((body, response, _count, request) => {
    if (request.url.endsWith("/responses")) {
      searches++;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "completed", citations: [`https://x.com/lab/status/${searches}`], output: [{ type: "message", content: [{ type: "output_text", text: `Cited announcement ${searches}` }] }] }));
    } else if (++turns === 1) {
      reply(response, { calls: Array.from({ length: 7 }, (_, index) => ({ name: "x_search", args: { query: `Model lab ${index}` } })) });
    } else {
      const results = body.messages.filter(message => message.role === "tool").map(message => JSON.parse(message.content));
      assert.equal(results.filter(result => result.sources?.length).length, 4);
      assert.equal(results.filter(result => /No further X request was sent/.test(result.error || "")).length, 3);
      assert.deepEqual(results.filter(result => result.sources?.length).map(result => result.passesRemaining), [3, 2, 1, 0], "Each pass reports the shared allowance left");
      assert.match(body.messages.filter(message => message.role === "system").map(message => message.content).join("\n"), /4 passes per run/);
      reply(response, { content: "Four cited announcements are available. Other labs remain unverified." });
    }
  });
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed"); assert.equal(searches, 4); assert.equal(turns, 2);
  assert.match(listMessages(conversation.id).at(-1).content, /Other labs remain unverified/);
});

test("time reserve finishes recorded tools with skipped results and requests a closing summary", async () => {
  let remaining = 100000, turns = 0;
  const { conversation, root } = await setup((body, response) => {
    if (++turns === 1) {
      remaining = 10000;
      reply(response, { calls: [{ name: "x_search", args: { query: "One more speculative search" } }] });
    } else {
      assert.equal(body.tools, undefined);
      assert.equal(body.max_tokens, 4096, "The closing answer retains the configured response ceiling; the original deadline still applies");
      assert.equal(body.chat_template_kwargs.enable_thinking, false);
      assert.match(body.messages.filter(message => message.role === "system").map(message => message.content).join("\n"), /time.*closing summary|closing summary.*time/i);
      assert.match(body.messages.find(message => message.role === "tool").content, /No action was started/);
      reply(response, { content: "The time budget is nearly spent. No cited result is available; the request remains incomplete." });
    }
  });
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root, remainingMs: () => remaining });
  assert.equal(outcome.status, "budget_exhausted"); assert.equal(turns, 2);
  assert.equal(outcome.stats.toolCalls, 0);
  assert.equal(listMessages(conversation.id).find(row => row.role === "tool").state, "error");
});
