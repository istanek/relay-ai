import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, closeDb, createConversation, finishRun, getRun, listAttachments, listMessages } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
const pixels = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function fixture(vision) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const source = await fakeProvider((_body, response, count) => reply(response, count === 1
    ? { calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Mia can build this site." } }] }
    : { content: "Mia's current server cannot receive the picture. I still own this task and the image is retained." }));
  cleanups.push(() => source.close()); useProvider(source.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const metadata = { vision }, chats = [];
  const recipient = await fakeProvider((body, response, _count, request) => {
    if (request.url === "/props") return response.end(JSON.stringify({ model_alias: "recipient-model", modalities: { vision: metadata.vision } }));
    if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "recipient-model" }] }));
    chats.push(body); reply(response, { content: "I received the picture and can assess the requested layout." });
  }, { metadata: true });
  cleanups.push(() => recipient.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,peer", LLM_PEER_URL: recipient.url, LLM_PEER_TYPE: "openai", LLM_PEER_LABEL: "Mia local model" });
  saveBot({ ...getBot(), name: "Spark", teammates: ["coder"] });
  saveBot({ ...getBot("coder"), name: "Mia", endpoint: "peer", model: "recipient-model" });
  const conversation = createConversation("Image handoff", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  const user = addMessage(conversation.id, "user", "Please pass this image to Mia to assess the website layout.", { runId: entry.run.id });
  addAttachment(user.id, { id: "picture", name: "reference.png", mime: "image/png", kind: "image", data: pixels, text: "", note: "" });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { source, entry, conversation, metadata, chats };
}
async function approval(entry) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const pending = pendingApprovals(entry.run.conversation_id)[0];
    if (pending) return pending;
    if (getRun(entry.run.id)?.status !== "running") break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Expected a transfer approval.");
}

test("image handoff rejects a text-only recipient before approval or changing task owner", async () => {
  const { source, entry, conversation, chats } = await fixture(false), events = [];
  await executeRun(entry, event => events.push(event));
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.equal(chats.length, 0); assert.equal(source.requests.length, 2);
  assert.equal(events.some(event => event.type === "handoff" || event.type === "approval"), false);
  assert.equal(pendingApprovals(conversation.id).length, 0);
  const rows = listMessages(conversation.id), transfer = rows.find(row => row.name === "handoff_to_bot");
  assert.equal(transfer.state, "error"); assert.match(transfer.content, /cannot receive images/);
  assert.equal(JSON.parse(rows.filter(row => row.role === "assistant").at(-1).bot_snapshot).id, "spark");
  assert.equal(listAttachments([rows.find(row => row.role === "user").id])[0].data, pixels);
});

test("image capability is revalidated after approval without sending pixels to an incompatible target", async () => {
  const { source, entry, conversation, metadata, chats } = await fixture(true), events = [];
  const work = executeRun(entry, event => events.push(event));
  const pending = await approval(entry);
  metadata.vision = false;
  decideApproval(pending.id, entry.run.id, true); await work;
  assert.equal(chats.length, 0); assert.equal(source.requests.length, 2);
  assert.equal(events.some(event => event.type === "handoff"), false);
  assert.match(listMessages(conversation.id).find(row => row.name === "handoff_to_bot").content, /cannot receive images/);
});

test("supported and unknown image capabilities preserve the approved handoff and exact pixels", async () => {
  for (const vision of [true, undefined]) {
    const { entry, chats } = await fixture(vision), events = [];
    const work = executeRun(entry, event => events.push(event));
    const pending = await approval(entry); decideApproval(pending.id, entry.run.id, true); await work;
    assert.equal(chats.length, 1); assert.equal(chats[0].model, "recipient-model");
    assert.ok(chats[0].messages.some(row => Array.isArray(row.content) && row.content.some(part => part.type === "image_url" && part.image_url.url === pixels)));
    assert.equal(events.filter(event => event.type === "handoff").length, 1);
    assert.equal(getRun(entry.run.id).status, "completed");
    closeDb();
  }
});
