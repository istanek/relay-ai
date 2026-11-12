import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, db, finishRun, listAttachments, listMessages, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { delegateTasks, delegatedRuns } from "../lib/team/delegation.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint, streamTurn } from "../lib/models/provider.ts";
import { getBot } from "../lib/team/bots.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const name of Object.keys(process.env)) if (!(name in initial)) delete process.env[name]; Object.assign(process.env, initial);
});
async function setup(handler = (_body, response) => reply(response, { content: "Reviewed the actual image." })) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), AGENT_WORKSPACE: temp.path,
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_CONTEXT_TOKENS: "65536" });
  const bytes = await sharp({ create: { width: 120, height: 60, channels: 3, background: "#ed6e33" } }).png().toBuffer();
  mkdirSync(join(temp.path, "images")); writeFileSync(join(temp.path, "images/example.png"), bytes);
  return { root: temp.path, provider, bytes };
}
function parent(root, prompt = "Review the image.") {
  const conversation = createConversation("Visual review"), entry = beginRun(conversation.id, root, "test", "test-model");
  const message = addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { entry, message, context: { conversationId: conversation.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal, bot: getBot() } };
}
const cfg = () => ({ endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, contextTokens: 65536, temperature: .3, enableThinking: false });
const imageParts = messages => messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === "image_url") : []);

test("delegation transfers explicit workspace pixels and only referenced parent image attachments", async () => {
  const { root, provider, bytes } = await setup(); const { context, message } = parent(root);
  addAttachment(message.id, { name: "reference.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${bytes.toString("base64")}` });
  addAttachment(message.id, { name: "unrelated.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${bytes.toString("base64")}` });
  const [reference] = listAttachments([message.id]);
  const prompt = "Compare generated imagery to reference.png and report uncertainty.";
  const [result] = await delegateTasks([{ title: "Einstein visual review", prompt, bot_id: "reviewer", image_paths: ["images/example.png"], image_attachment_ids: [reference.id] }], context);
  assert.equal(result.status, "completed");
  const request = provider.requests.find(body => body.stream); assert.equal(imageParts(request.messages).length, 2);
  for (const part of imageParts(request.messages)) assert.equal((await sharp(Buffer.from(part.image_url.url.split(",")[1], "base64")).metadata()).width, 120);
  assert.ok(request.tools.some(tool => tool.function.name === "view_image"));
  assert.ok(!request.tools.some(tool => ["generate_image", "write_file", "run_command", "delegate_tasks"].includes(tool.function.name)));
  const childRows = listMessages(result.conversationId), childUser = childRows.filter(row => row.role === "user");
  assert.equal(childUser.length, 1); assert.equal(childUser[0].content, prompt);
  assert.deepEqual(listAttachments([childUser[0].id]).map(item => item.name).sort(), ["example.png", "reference.png"]);
  assert.ok(!JSON.stringify(childRows).includes("base64"));
});

test("exact parent attachment name forwards pixels without requiring a workspace copy", async () => {
  const { root, provider, bytes } = await setup(), { context, message } = parent(root);
  addAttachment(message.id, { name: "sketch.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${bytes.toString("base64")}` });
  const [result] = await delegateTasks([{ title: "Review", prompt: "Review sketch.png." }], context);
  assert.equal(result.status, "completed"); assert.equal(imageParts(provider.requests.find(body => body.stream).messages).length, 1);
});

test("explicit image IDs or paths override filename auto-forwarding for repeated image names", async () => {
  const { root, provider, bytes } = await setup(), { context, message } = parent(root);
  for (let i = 0; i < 5; i++) addAttachment(message.id, { name: "design.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${bytes.toString("base64")}` });
  const [selected] = listAttachments([message.id]);
  const results = await delegateTasks([
    { title: "One chosen version", prompt: "Review design.png.", image_attachment_ids: [selected.id] },
    { title: "Workspace version", prompt: "Compare this to the idea of design.png.", image_paths: ["images/example.png"] },
  ], context);
  assert.ok(results.every(result => result.status === "completed"));
  assert.ok(provider.requests.filter(body => body.stream).every(request => imageParts(request.messages).length === 1));
  assert.deepEqual(results.map(result => listAttachments(listMessages(result.conversationId).map(row => row.id)).map(item => item.name)), [["design.png"], ["example.png"]]);
});

test("delegation rejects foreign/missing attachments and excessive images before reserving children", async () => {
  const { root, provider, bytes } = await setup(), { context } = parent(root);
  const foreign = addMessage(createConversation("Other").id, "user", "Other file");
  addAttachment(foreign.id, { name: "other.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${bytes.toString("base64")}` });
  const [attachment] = listAttachments([foreign.id]);
  for (const task of [
    { image_attachment_ids: [attachment.id] }, { image_attachment_ids: ["missing"] },
    { image_paths: Array.from({ length: 5 }, () => "images/example.png") }, { image_paths: ["../outside.png"] },
  ]) await assert.rejects(delegateTasks([{ title: "Invalid", prompt: "Review", ...task }], context), /parent conversation|four|workspace/);
  assert.equal(delegatedRuns(context.runId).length, 0); assert.equal(provider.requests.length, 0);
});

test("Google source ACL is checked before attachment decode/copy to a teammate", async () => {
  const { root, provider } = await setup(), { context } = parent(root);
  setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts: [{ id: "account", email: "fixture@example.com", subject: "fixture", status: "connected", enabledServices: ["gmail"], grantedScopes: GOOGLE_SERVICE_SCOPES.gmail, grants: [{ botId: "spark", services: ["gmail"] }], calendarIds: ["primary"], connectedAt: 1, updatedAt: 1 }] }));
  setSetting(`google.sources.${context.conversationId}`, JSON.stringify([{ accountId: "account", service: "gmail" }]));
  await assert.rejects(delegateTasks([{ title: "Blocked", prompt: "Review", bot_id: "reviewer", image_paths: ["images/missing.png"] }], context), /Google data/);
  assert.equal(delegatedRuns(context.runId).length, 0); assert.equal(provider.requests.length, 0);
});

test("read-only workers can view pixels but still cannot mutate, run commands or delegate", async () => {
  const { root } = await setup(), { context } = parent(root);
  await asWorker(async () => {
    assert.ok(availableTools().some(tool => tool.function.name === "view_image"));
    const outcome = await executeTool("view_image", { path: "images/example.png" }, context);
    assert.equal(outcome.result.width, 120); assert.equal(outcome.result.height, 60); assert.equal(outcome.images.length, 1);
    assert.ok(!JSON.stringify(outcome.result).includes("base64"));
    for (const [name, args] of [["write_file", { path: "bad.txt", content: "bad" }], ["run_command", { command: "echo bad" }], ["delegate_tasks", { tasks: [{ bot_id: "spark", title: "No", prompt: "No" }] }]]) await assert.rejects(executeTool(name, args, context), /may only read/);
  });
});

async function imageHistory(root) {
  const conversation = createConversation("Image batch"); addMessage(conversation.id, "user", "Review the artwork and file listing.");
  const calls = [{ id: "view-call", type: "function", function: { name: "view_image", arguments: '{"path":"images/example.png"}' } }, { id: "list-call", type: "function", function: { name: "list_files", arguments: "{}" } }];
  addMessage(conversation.id, "assistant", "Inspecting evidence.", { toolCalls: JSON.stringify(calls) });
  const outcome = await executeTool("view_image", { path: "images/example.png" }, { conversationId: conversation.id, workspace: root });
  const imageResult = addMessage(conversation.id, "tool", JSON.stringify(outcome.result), { toolCallId: "view-call", name: "view_image", state: "done" });
  addAttachment(imageResult.id, outcome.images[0]);
  addMessage(conversation.id, "tool", '{"entries":[]}', { toolCallId: "list-call", name: "list_files", state: "done" });
  return { conversation, ...(await prepareMessages(conversation.id, 1, cfg(), root)) };
}

for (const protocol of ["openai", "ollama", "anthropic"]) test(`${protocol} wire carries real image data after the full parallel tool-result batch`, async () => {
  const { root, provider } = await setup((body, response) => {
    if (protocol === "anthropic") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [{ type: "message_start", message: { model: "vision-fixture", usage: {} } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "Seen" } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }]) response.write(`data: ${JSON.stringify(event)}\n\n`);
      response.end();
    } else if (protocol === "ollama") response.end(JSON.stringify({ model: "vision-fixture", message: { role: "assistant", content: "Seen" }, done: true, done_reason: "stop" }) + "\n");
    else reply(response, { content: "Seen" });
  });
  const { messages, conversation } = await imageHistory(root);
  const callIndex = messages.findIndex(message => message.tool_calls?.length);
  assert.deepEqual(messages.slice(callIndex, callIndex + 4).map(message => message.role), ["assistant", "tool", "tool", "user"]);
  assert.match(messages[callIndex + 3].content[0].text, /Tool image evidence.*not a new user request/);
  assert.equal(listMessages(conversation.id).filter(row => row.role === "user").length, 1);
  const config = cfg(); config.endpoint = { ...config.endpoint, type: protocol }; config.ollamaContext = protocol === "ollama" ? 65536 : undefined;
  await streamTurn(messages, config, { onDelta() {}, onThinking() {} });
  const wire = provider.requests.find(body => body.stream); let raw;
  if (protocol === "anthropic") {
    const resultTurn = wire.messages.find(message => message.content.some(part => part.type === "tool_result"));
    assert.deepEqual(resultTurn.content.slice(0, 2).map(part => part.type), ["tool_result", "tool_result"]);
    const image = resultTurn.content.find(part => part.type === "image"); raw = image.source.data;
  } else if (protocol === "ollama") {
    const index = wire.messages.findIndex(message => message.images?.length); assert.equal(wire.messages[index - 1].tool_call_id, "list-call"); raw = wire.messages[index].images[0];
  } else {
    const part = imageParts(wire.messages)[0]; raw = part.image_url.url.split(",")[1];
    assert.ok(wire.messages.filter(message => message.role === "tool").every(message => typeof message.content === "string" && !message.content.includes("base64")));
  }
  const decoded = await sharp(Buffer.from(raw, "base64")).metadata(); assert.deepEqual([decoded.width, decoded.height], [120, 60]);
});

test("actual worker run uses view_image and receives persisted pixels on its next model round", async () => {
  let rounds = 0;
  const { root, provider } = await setup((body, response) => {
    rounds++;
    if (rounds === 1) return reply(response, { calls: [{ name: "view_image", args: { path: "images/example.png" } }] });
    assert.equal(imageParts(body.messages).length, 1, "Successful tool attachments must be persisted by the normal agent loop");
    return reply(response, { content: "The artwork is orange and twice as wide as tall." });
  });
  const { context } = parent(root);
  const [result] = await delegateTasks([{ title: "Critique", prompt: "Inspect images/example.png using view_image, then describe its pixels." }], context);
  assert.equal(result.status, "completed", result.error); assert.match(result.answer, /orange/); assert.equal(provider.requests.length, 2);
  const tool = listMessages(result.conversationId).find(row => row.name === "view_image");
  assert.equal(listAttachments([tool.id]).length, 1); assert.ok(!tool.content.includes("base64"));
});
