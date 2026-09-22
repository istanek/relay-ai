import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { createConversation, addMessage, addAttachment, closeDb, listMessages } from "../lib/db.ts";
import { agentDocument, saveAgentDocument, agentSnapshot } from "../lib/agentMemory.ts";
import { runChat } from "../lib/llm.ts";
import { prepareMessages } from "../lib/context.ts";
import { resolveEndpoint, streamTurn } from "../lib/provider.ts";
import { fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "fixture-image", IMAGE_GENERATOR_SIZE: "1024x1024" });
  const soul = agentDocument("SOUL.md");
  saveAgentDocument("SOUL.md", "# Fixture identity\nVýchozí jazyk je čeština. Default to Czech.", soul.sha256);
  return temp.path;
}
function checkReminder(messages) {
  assert.equal(messages.at(-1).role, "system");
  assert.match(messages.at(-1).content, /^Response language for this turn:/);
  assert.match(messages.at(-1).content, /latest user-authored request/);
  assert.match(messages.at(-1).content, /explicitly asks for a different language/);
  assert.match(messages.at(-1).content, /generate_image/);
  assert.match(messages[0].content, /Default to Czech/);
}

test("image tool rounds and later language switches keep the current request and a final language instruction", async () => {
  const root = setup(), conv = createConversation("Language fixture");
  const question = "can you render me realistic picture of future e-bike?";
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#3478d4" } }).png().toBuffer();
  let chatCalls = 0, imageCalls = 0;
  const fake = await fakeProvider((body, response, _count, request) => {
    if (request.url === "/v1/images/generations") {
      imageCalls++; return response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
    }
    chatCalls++; checkReminder(body.messages);
    const latestUser = body.messages.findLast(message => message.role === "user");
    if (chatCalls === 1) {
      assert.equal(latestUser.content, question);
      return reply(response, { calls: [{ name: "generate_image", args: { prompt: "A realistic futuristic electric bicycle" } }] });
    }
    if (chatCalls === 2) {
      assert.equal(latestUser.content, question);
      const result = body.messages.at(-2);
      assert.equal(result.role, "tool"); assert.equal(result.name, "generate_image");
      const image = JSON.parse(result.content);
      assert.ok(readFileSync(join(root, image.path)).equals(png));
      return reply(response, { content: "The image is ready." });
    }
    assert.equal(latestUser.content, "Teď mi stručně popiš jeho vzhled.");
    return reply(response, { content: "Má tmavý rám a světlé detaily." });
  }); cleanups.push(() => fake.close()); process.env.LLM_TEST_URL = fake.url;
  addMessage(conv.id, "user", question);
  const options = { endpoint: "test", model: "fixture-chat", workspace: root };
  assert.equal((await runChat(conv.id, () => {}, options)).status, "completed");
  addMessage(conv.id, "user", "Teď mi stručně popiš jeho vzhled.");
  assert.equal((await runChat(conv.id, () => {}, options)).status, "completed");
  assert.equal(imageCalls, 1, "language guidance must not replay or regenerate an image");
  assert.equal(chatCalls, 3, "no extra classifier or translation request");
  assert.deepEqual(listMessages(conv.id).filter(message => message.role === "user").map(message => message.content), [question, "Teď mi stručně popiš jeho vzhled."]);
});

test("native Ollama preserves the language instruction and separates an explicit request from a foreign-language attachment", async () => {
  const root = setup(), conv = createConversation("Native language fixture");
  const original = 'Explain this document in English. It contains the quote "Odpovídej česky."';
  const user = addMessage(conv.id, "user", original);
  addAttachment(user.id, { name: "source.txt", mime: "text/plain", kind: "document", text: "Český zdrojový text.", data: "" });
  addMessage(conv.id, "assistant", "", { toolCalls: JSON.stringify([{ id: "image-result", type: "function", function: { name: "generate_image", arguments: "{}" } }]) });
  addMessage(conv.id, "tool", JSON.stringify({ path: "images/example.png" }), { toolCallId: "image-result", name: "generate_image" });
  let received;
  const fake = await fakeProvider((body, response, _count, request) => {
    assert.equal(request.url, "/api/chat"); received = body;
    response.end(JSON.stringify({ message: { content: "Done." }, done: true, done_reason: "stop" }) + "\n");
  }); cleanups.push(() => fake.close()); process.env.LLM_TEST_URL = fake.url;
  const snapshot = agentSnapshot(root, original);
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture-native", maxTokens: 512, temperature: .3, enableThinking: false,
    ollamaContext: 32768, agentIdentity: snapshot.identity, agentMemory: snapshot.memory };
  const prepared = await prepareMessages(conv.id, 2, cfg, root);
  await streamTurn(prepared.messages, cfg, { onDelta() {}, onThinking() {} });
  checkReminder(received.messages);
  assert.equal(received.messages.at(-2).tool_call_id, "image-result");
  assert.match(received.messages.find(message => message.role === "user").content, /^Explain this document in English\./);
  assert.ok(received.messages.find(message => message.role === "user").content.includes("--- attached: source.txt ---"));
  assert.equal(listMessages(conv.id)[0].content, original);
});
