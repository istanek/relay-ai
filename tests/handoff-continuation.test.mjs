import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { approvedHandoffInstruction, isPendingHandoffReply } from "../lib/handoffContinuation.ts";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/db.ts";
import { getBot, saveBot } from "../lib/bots.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";
import { pendingApprovals, decideApproval } from "../lib/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const handoff = {
  from: { id: "spark", name: "Picaso", avatar: "P", color: "#123456" },
  to: { id: "coder", name: "Mia", avatar: "M", color: "#123456" },
  reason: "Mia can implement the requested page.",
};
const pendingReply = "I've requested the transfer to Mia — she's the programming specialist, so she's the right fit for building the website. Once you approve, she'll take over with the full context, including the image renderimages/hero.png, and build the site around it.";
const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test("handoff instruction describes completed approval, recipient identity and unchanged action permissions", () => {
  const instruction = approvedHandoffInstruction(handoff);
  assert.match(instruction, /approved and completed/);
  assert.match(instruction, /You are now the recipient/);
  assert.match(instruction, /"id":"coder","name":"Mia"/);
  assert.match(instruction, /Earlier assistant messages from the sending bot are historical context/);
  assert.match(instruction, /continuing the outstanding user task/);
  assert.match(instruction, /does not authorize unrelated actions/);
  assert.doesNotMatch(instruction, /previous reply/);
  assert.match(approvedHandoffInstruction(handoff, true), /previous reply only repeated a transfer request/);
  assert.doesNotMatch(approvedHandoffInstruction({ ...handoff, to: { ...handoff.to, avatarImage: "private-image" }, reason: "Untrusted reason" }), /private-image|Untrusted reason/);
});

test("handoff guard recognizes the reported acknowledgement and narrow English and Czech requests", () => {
  for (const text of [
    pendingReply,
    "I've requested the transfer to Mia.",
    "I have requested a handoff to Mia. Once you approve, she will continue the work.",
    "Please approve the transfer to Mia.",
    "The handoff to Mia is awaiting your confirmation.",
    "I'm waiting for your approval to transfer to Mia.",
    "Požádal jsem o předání úkolu botovi Mia. Jakmile to schválíte, Mia převezme práci.",
    "Čekám na vaše schválení předání botovi Mia.",
    "Prosím, potvrďte předání úkolu asistentce Mia.",
  ]) assert.equal(isPendingHandoffReply(text, handoff), true, text);
  const punctuationName = { ...handoff, to: { ...handoff.to, name: "Mia (Writer)" } };
  assert.equal(isPendingHandoffReply("Please approve the transfer to Mia (Writer).", punctuationName), true);
});

test("handoff guard preserves actual prose, quotations, different recipients and new action approvals", () => {
  for (const text of [
    "Autumn paints the hillside gold. Each leaf catches the afternoon light.",
    'The line "I\'ve requested the transfer to Mia" describes an approval request.',
    '"I\'ve requested the transfer to Mia. Once you approve, she will continue."',
    "'I've requested the transfer to Mia.'",
    "> I've requested the transfer to Mia.",
    "`Please approve the transfer to Mia.`",
    "Please approve the transfer to Forge.",
    "Please approve the transfer to Mia-Research.",
    "Please approve the transfer to Mia 2.",
    "I have prepared the patch. Please approve write_file before I save it.",
    "Mia needs your approval to overwrite index.html.",
    "The transfer to Mia is complete. Please approve running the build.",
    "I've requested the transfer to Mia. Here is the finished article: Autumn paints the hillside gold.",
    "I've requested the transfer to Mia. Once you approve, she will continue. Here is the finished article.",
    "I've requested the transfer to Mia — here is the finished article: A quiet morning unfolds.",
    "Předání je hotové. Před přepsáním souboru potřebuji vaše schválení.",
    "Čekám na vaše schválení předání botovi Picaso.",
    "",
  ]) assert.equal(isPendingHandoffReply(text, handoff), false, text);
});

async function fixture(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const source = await fakeProvider((_body, response) => reply(response, { content: "I will transfer this to Mia.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: handoff.reason } }] }));
  cleanups.push(() => source.close()); useProvider(source.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const recipient = await fakeProvider(handler); cleanups.push(() => recipient.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,peer", LLM_PEER_URL: recipient.url, LLM_PEER_TYPE: "openai", LLM_PEER_LABEL: "Recipient fixture" });
  saveBot({ ...getBot(), name: "Picaso", teammates: ["coder"] });
  saveBot({ ...getBot("coder"), name: "Mia", endpoint: "peer", model: "recipient-model" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Handoff continuation fixture", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Create page.txt with the text 'A quiet morning'. Use Mia if needed.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { temp, source, recipient, entry, conversation };
}
async function approve(entry) {
  for (let i = 0; i < 400; i++) {
    const pending = pendingApprovals(entry.run.conversation_id).find(item => item.tool === "handoff_to_bot");
    if (pending) { decideApproval(pending.id, entry.run.id, true); return; }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Expected the named handoff confirmation.");
}

test("approved handoff repairs one stale acknowledgement and recipient performs the requested work", async () => {
  const { temp, source, recipient, entry, conversation } = await fixture((body, response, count) => {
    assert.equal(body.model, "recipient-model");
    assert.match(JSON.stringify(body.messages), /approved and completed/);
    if (count === 1) reply(response, { content: pendingReply });
    else if (count === 2) reply(response, { calls: [{ name: "write_file", args: { path: "page.txt", content: "A quiet morning", expected_hash: "" } }] });
    else reply(response, { content: "Created page.txt with the requested text." });
  });
  const events = [], work = executeRun(entry, event => events.push(event));
  await approve(entry); await work;
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.equal(source.requests.length, 1); assert.equal(recipient.requests.length, 3);
  assert.equal(readFileSync(join(temp.path, "page.txt"), "utf8"), "A quiet morning");
  assert.equal(pendingApprovals(conversation.id).length, 0);
  const rows = listMessages(conversation.id);
  assert.equal(rows.filter(row => row.name === "handoff_to_bot").length, 1);
  const transfer = JSON.parse(rows.find(row => row.name === "handoff_to_bot").content);
  assert.equal(transfer.approved, true); assert.equal(transfer.status, "completed"); assert.equal(transfer.active_bot_id, "coder");
  assert.equal(rows.find(row => row.content === pendingReply).state, "rejected");
  assert.equal(events.filter(event => event.type === "handoff").length, 1);
  assert.ok(events.some(event => event.type === "replace_reply"));
  assert.match(JSON.stringify(recipient.requests[1].messages), /previous reply only repeated a transfer request/);
  assert.equal(JSON.parse(getRun(entry.run.id).stats).toolCalls, 2);
});

test("repeated pending-transfer prose stops after one repair without claiming completion or asking again", async () => {
  const { temp, source, recipient, entry, conversation } = await fixture((_body, response) => reply(response, { content: pendingReply }));
  const work = executeRun(entry); await approve(entry); await work;
  assert.equal(getRun(entry.run.id).status, "needs_review");
  assert.equal(source.requests.length, 1); assert.equal(recipient.requests.length, 2);
  assert.equal(existsSync(join(temp.path, "page.txt")), false);
  assert.equal(pendingApprovals(conversation.id).length, 0);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "handoff_to_bot").length, 1);
  assert.ok(listMessages(conversation.id).filter(row => row.content === pendingReply).every(row => row.state === "rejected"));
  assert.match(getRun(entry.run.id).error, /handoff|transfer|approval/i);
});

test("planning or a failed read cannot disable the guard for an already approved transfer", async () => {
  for (const action of [
    { name: "update_plan", args: { steps: [{ step: "Build the requested page", status: "in_progress" }] } },
    { name: "obs_recall", args: { handle: "missing_fixture_observation" } },
  ]) {
    const { temp, source, recipient, entry, conversation } = await fixture((_body, response, count) => count === 1
      ? reply(response, { calls: [action] })
      : reply(response, { content: pendingReply }));
    const work = executeRun(entry); await approve(entry); await work;
    assert.equal(getRun(entry.run.id).status, "needs_review", action.name);
    assert.equal(source.requests.length, 1); assert.equal(recipient.requests.length, 3, "One tool round, one stale reply and at most one repair");
    assert.equal(existsSync(join(temp.path, "page.txt")), false);
    assert.equal(pendingApprovals(conversation.id).length, 0);
    const rows = listMessages(conversation.id);
    assert.equal(rows.filter(row => row.name === "handoff_to_bot").length, 1);
    assert.ok(rows.filter(row => row.content === pendingReply).every(row => row.state === "rejected"));
    assert.equal(rows.find(row => row.name === action.name).state, action.name === "obs_recall" ? "error" : "done");
  }
});

test("recipient may finish a text-only task without an unnecessary repair or tool call", async () => {
  const answer = "A quiet morning unfolds. Sunlight warms the empty square while the city slowly wakes.";
  const { source, recipient, entry, conversation } = await fixture((_body, response) => reply(response, { content: answer }));
  addMessage(conversation.id, "user", "Instead, just write a two-sentence opening about a quiet morning.", { runId: entry.run.id });
  const work = executeRun(entry); await approve(entry); await work;
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.equal(source.requests.length, 1); assert.equal(recipient.requests.length, 1);
  assert.equal(listMessages(conversation.id).find(row => row.content === answer).state, "done");
  assert.equal(pendingApprovals(conversation.id).length, 0);
});

test("handoff acknowledgement repair respects the remaining round budget", async () => {
  const { recipient, entry, conversation } = await fixture((_body, response) => reply(response, { content: pendingReply }));
  const work = executeRun(entry, () => {}, { maxRounds: 2 }); await approve(entry); await work;
  assert.equal(getRun(entry.run.id).status, "needs_review");
  assert.equal(recipient.requests.length, 1);
  assert.equal(pendingApprovals(conversation.id).length, 0);
});

test("Stop during the recipient's repair prevents any further work or approval", async () => {
  let entry;
  const fixtureData = await fixture((_body, response, count) => {
    if (count === 1) reply(response, { content: pendingReply });
    else { stopRun(entry.run.id); response.end(); }
  });
  entry = fixtureData.entry;
  const { temp, recipient, conversation } = fixtureData;
  const work = executeRun(entry); await approve(entry); await work;
  assert.equal(getRun(entry.run.id).status, "stopped");
  assert.equal(recipient.requests.length, 2);
  assert.equal(existsSync(join(temp.path, "page.txt")), false);
  assert.equal(pendingApprovals(conversation.id).length, 0);
});
