import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import sharp from "sharp";
import { addAttachment, addMessage, closeDb, createConversation } from "../lib/storage/db.ts";
import { estimateTokens, imageTokens, prepareMessages, requiredInputReserve } from "../lib/prompt/assembly.ts";
import { CONTEXT_MARGIN_TOKENS as MARGIN } from "../lib/harness/tokenBudget.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  return { root: temp.path, cfg: { endpoint: resolveEndpoint("test"), model: "fixture", maxTokens: 1024, contextTokens: 32768, temperature: 0, enableThinking: false } };
}
const image = async (width, height, format = "webp") => {
  const buffer = await sharp({ create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } } })[format]().toBuffer();
  return `data:image/${format};base64,${buffer.toString("base64")}`;
};

test("an image counts what its size costs, not a flat 4,096 tokens", async () => {
  // A screen-sharing run on 2026-10-20 was estimated 37% above what the server counted (73,684 against 53,864).
  const frame = await image(1536, 864);
  assert.equal(imageTokens(frame), Math.ceil(1536 * 864 / 750) + 64, "a frame the app prepared: about 1,800");
  assert.equal(imageTokens(await image(1024, 1024, "png")), Math.ceil(1024 * 1024 / 750) + 64);
  assert.equal(imageTokens(await image(64, 64, "png")), 128, "a small image still costs its framing");
  assert.equal(imageTokens(await image(4000, 3000, "png")), 4096, "never above the flat figure");
  assert.equal(imageTokens(await image(320, 200, "jpeg")), 4096, "a header it does not read keeps the flat figure");
  assert.equal(imageTokens(`data:image/png;base64,${"A".repeat(400)}`), 4096);
  const message = [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: frame } }] }];
  assert.equal(estimateTokens(message) - estimateTokens([{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: "" } }] }]), imageTokens(frame) - 4096);
});

/** One screen-sharing turn: the question, a view_shared_screen call and its frame, and the answer. */
function turn(conversationId, index, frame) {
  addMessage(conversationId, "user", `Question ${index} about what is on the screen.`);
  const id = `screen_${index}`;
  addMessage(conversationId, "assistant", "", { toolCalls: JSON.stringify([{ id, type: "function", function: { name: "view_shared_screen", arguments: "{}" } }]) });
  const result = addMessage(conversationId, "tool", JSON.stringify({ frame_id: `frame-${index}`, evidence: "User-shared screen pixels attached inline." }), { toolCallId: id, name: "view_shared_screen", state: "done" });
  addAttachment(result.id, { name: `shared-screen-${index}.jpg`, mime: "image/webp", kind: "image", text: "", data: frame, note: "" });
  addMessage(conversationId, "assistant", `Answer ${index}: ${"the screen shows a long article. ".repeat(40)}`);
}

test("earlier frames are named instead of re-sent before any earlier turn is dropped, and stay that way", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("Screen sharing");
  const frame = await image(1536, 864);
  for (let index = 1; index <= 14; index++) turn(conversation.id, index, frame);
  addMessage(conversation.id, "user", "And now?");
  const prepared = await prepareMessages(conversation.id, 1, cfg, root);
  const wire = JSON.stringify(prepared.messages);
  const pixels = wire.split(frame).length - 1, stubs = wire.split("Its pixels were left out to make room").length - 1;
  assert.ok(pixels >= 1 && pixels < 14, `some frames keep their pixels, the newest among them: ${pixels}`);
  assert.equal(pixels + stubs, 14, "every frame is either carried or named");
  assert.ok(wire.includes(`shared-screen-14.jpg`) && wire.lastIndexOf(frame) > wire.indexOf("shared-screen-14.jpg"), "the newest frame keeps its pixels");
  assert.match(wire, /shared-screen-1\.jpg \(attachment_id: [^)]+\)\. Its pixels were left out to make room\. It was a screen frame, historical and not a current view/);
  assert.equal(prepared.shape.omittedUnits, 0, "frames go before any turn does");
  for (let index = 1; index <= 14; index++) assert.ok(wire.includes(`Question ${index} about`), `question ${index} is still there`);
  assert.ok(prepared.estimatedTokens < 32768);
  // Recorded: the next request renders the same frames the same way, so its prompt starts with this one.
  const next = await prepareMessages(conversation.id, 2, cfg, root);
  assert.equal(JSON.stringify(next.messages), wire);
  assert.equal(next.shape.compacted, false, "no second step");
});

test("a short screen-sharing chat keeps every frame", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("Two frames");
  const frame = await image(1536, 864);
  for (let index = 1; index <= 2; index++) turn(conversation.id, index, frame);
  addMessage(conversation.id, "user", "And now?");
  const wire = JSON.stringify((await prepareMessages(conversation.id, 1, cfg, root)).messages);
  assert.equal(wire.split(frame).length - 1, 2);
  assert.doesNotMatch(wire, /pixels were left out/);
});

test("four 1536×1024 tool images fit a 32k desktop-sized prompt without dropping the latest group", async () => {
  // Reported run: four generated images were re-opened together after an invalid
  // attachment-id recall. Flat 4096/image accounting rejected the next round;
  // the real 1536×1024 pixels need about half that estimate. Synthetic fixed
  // context makes this boundary independent of personal memory or account keys.
  const { root, cfg } = setup(), chat = createConversation("Four visual candidates");
  const frame = await image(1536, 1024);
  addMessage(chat.id, "user", "Compare the four saved image candidates.");
  const calls = Array.from({ length: 4 }, (_, i) => ({ id: `candidate-${i}`, type: "function", function: { name: "view_image", arguments: JSON.stringify({ path: `candidate-${i}.png` }) } }));
  addMessage(chat.id, "assistant", "Compare the four images.", { toolCalls: JSON.stringify(calls) });
  for (const call of calls) {
    const row = addMessage(chat.id, "tool", JSON.stringify({ name: call.id, evidence: "Pixels attached separately." }), { toolCallId: call.id, name: "view_image", state: "done" });
    addAttachment(row.id, { kind: "image", name: `${call.id}.png`, mime: "image/webp", text: "", data: frame });
  }
  const bounded = { ...cfg, maxTokens: 16384, outputReserve: 16384, agentMemory: "Synthetic retained workspace fact. ".repeat(1100) };
  const reserve = requiredInputReserve(chat.id, 1, bounded, root);
  bounded.maxTokens = Math.max(128, Math.min(bounded.maxTokens, 32768 - reserve));
  const prepared = await prepareMessages(chat.id, 1, bounded, root);
  assert.ok(bounded.maxTokens >= 1024, "the batch leaves a useful response allowance");
  assert.ok(prepared.estimatedTokens + bounded.maxTokens + MARGIN <= 32768);
  assert.ok(prepared.estimatedTokens + 4 * (4096 - imageTokens(frame)) + 128 + MARGIN > 32768, "this fixture reaches the original flat-image overflow");
  const group = prepared.messages.findIndex(message => message.tool_calls?.length === 4);
  assert.deepEqual(prepared.messages[group].tool_calls, calls);
  assert.deepEqual(prepared.messages.slice(group + 1, group + 5).map(message => message.tool_call_id), calls.map(call => call.id));
  const pixels = prepared.messages[group + 5].content.filter(part => part.type === "image_url");
  assert.equal(pixels.length, 4);
  assert.ok(pixels.every(part => part.image_url.url === frame), "all four original model views remain intact");
});
