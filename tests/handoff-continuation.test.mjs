import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { approvedHandoffInstruction, isPendingHandoffReply } from "../lib/team/handoffContinuation.ts";
import { addMessage, closeDb, createConversation, db, finishRun, getConversation, getRun, listConversations, listMessages } from "../lib/storage/db.ts";
import { searchSessions } from "../lib/memory/agentMemory.ts";
import { botConversationTurns, handoffTakeoverIndex } from "../lib/team/botConversationView.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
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
  assert.equal(getConversation(conversation.id).bot_id, "coder");
  assert.ok(listConversations().find(chat => chat.id === conversation.id).handoffBotIds.includes("spark"));
  const question = rows.find(row => row.role === "user");
  assert.ok(searchSessions({ botId: "coder", conversationId: conversation.id }).matches.some(row => row.id === question.id));
  assert.equal(searchSessions({ botId: "coder", messageId: question.id }).matches[0].content, question.content);
  assert.equal(searchSessions({ botId: "reviewer", messageId: question.id }).matches.length, 0);
  assert.equal(searchSessions({ botId: "coder", messageId: question.id, excludeConversations: [conversation.id] }).matches.length, 0);
  const unrelated = createConversation("Unrelated private sender chat", "spark"), privateMessage = addMessage(unrelated.id, "user", "Unrelated content");
  assert.equal(searchSessions({ botId: "coder", messageId: privateMessage.id }).matches.length, 0);
});

test("bot chat views separate sender and recipient output while preserving the original task", () => {
  const source = { id: "s", bot: handoff.from, content: "Passing to Mia", thinking: "Source reasoning", handoff };
  const recipient = { id: "r", bot: handoff.to, content: "Created page.txt", thinking: "Recipient reasoning" };
  const turns = [{ id: "turn", question: "Create page.txt", responses: [source, recipient], stages: [{ id: "transfer", botId: "spark" }, { id: "write", botId: "coder" }], reply: "shared", thinking: "shared" }];
  const before = structuredClone(turns);
  const mia = botConversationTurns(turns, "coder", "coder");
  assert.deepEqual(mia[0].responses, [recipient]); assert.equal(mia[0].question, "Create page.txt"); assert.deepEqual(mia[0].stages.map(item => item.id), ["write"]);
  const picaso = botConversationTurns(turns, "spark", "coder");
  assert.deepEqual(picaso[0].responses, [source]); assert.equal(picaso[0].responses[0].handoff.to.id, "coder");
  assert.deepEqual(turns, before, "Presentation must never discard shared execution history");
  // The recipient's view starts where it took over: earlier turns are the sender's history, even a row an older build attributed to the recipient's identity.
  const earlier = { id: "e", bot: handoff.from, content: "Earlier sender work", thinking: "" }, legacy = { id: "l", bot: handoff.to, content: "Row without a bot snapshot", thinking: "" };
  const history = [{ id: "one", question: "Earlier request", responses: [earlier], stages: [{ id: "search", botId: "spark" }], reply: earlier.content, thinking: "" }, { id: "two", question: "Legacy request", responses: [legacy], stages: [], reply: legacy.content, thinking: "" }, ...turns];
  assert.equal(handoffTakeoverIndex(history, "coder"), 2); assert.equal(handoffTakeoverIndex(history, "spark"), -1);
  assert.deepEqual(botConversationTurns(history, "coder", "coder").map(turn => turn.id), ["turn"]);
  assert.deepEqual(botConversationTurns(history, "coder", "coder")[0].responses, [recipient]);
  assert.deepEqual(botConversationTurns(history, "spark", "coder").map(turn => turn.id), ["one", "turn"], "The sender's history keeps its own turns.");
  // A transfer back in a later turn: the returning bot's view starts at the return, not at its original turns.
  const back = { ...handoff, from: handoff.to, to: handoff.from };
  const returned = [...history, { id: "return", question: "Take it back", responses: [{ id: "b", bot: handoff.to, content: "Returning", thinking: "", handoff: back }, { id: "c", bot: handoff.from, content: "Back with Picaso", thinking: "" }], stages: [], reply: "", thinking: "" }];
  assert.deepEqual(botConversationTurns(returned, "spark", "spark").map(turn => turn.id), ["return"]);
  assert.deepEqual(botConversationTurns(returned, "spark", "spark")[0].responses.map(part => part.id), ["c"]);
});

test("recipient recovers once from an incomplete cloud stream without executing its partial tool", async () => {
  const { temp, entry, conversation, recipient } = await fixture((body, response, count) => {
    if (count === 1) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Unfinished candidate", tool_calls: [{ index: 0, id: "cut", type: "function", function: { name: "write_file", arguments: '{"path":"never.txt","content":"cut' } }] } }] })}\n\n`); return;
    }
    assert.match(JSON.stringify(body.messages), /incompleteCallsExecuted/);
    assert.match(JSON.stringify(body.messages), /Create page.txt/);
    if (count === 2) return reply(response, { calls: [{ name: "write_file", args: { path: "page.txt", content: "Recovered", expected_hash: "" } }] });
    reply(response, { content: "Created page.txt after recovery." });
  });
  const events = [], work = executeRun(entry, event => events.push(event)); await approve(entry); await work;
  assert.equal(getRun(entry.run.id).status, "completed", getRun(entry.run.id).error);
  assert.equal(readFileSync(join(temp.path, "page.txt"), "utf8"), "Recovered");
  assert.equal(existsSync(join(temp.path, "never.txt")), false);
  assert.equal(recipient.requests.length, 3);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "write_file").length, 1);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_stream").length, 1);
  assert.ok(events.some(event => event.type === "replace_reply"));
});

test("repeated incomplete streams stop after one recovery with the approved recipient still owning the task", async () => {
  const { entry, recipient, conversation } = await fixture((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" }); response.end('data: {"choices":[{"delta":{"reasoning_content":"cut"}}]}\n\n');
  });
  const work = executeRun(entry); await approve(entry); await work;
  // Owner decision 2026-11-11 (audit B4): after the one recovery the run asks once more, for a closing turn without tools. A connection that drops that too still ends the run failed.
  assert.equal(getRun(entry.run.id).status, "failed"); assert.equal(recipient.requests.length, 3);
  assert.equal(getConversation(conversation.id).bot_id, "coder");
  assert.match(getRun(entry.run.id).error, /completion marker/);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_stream").length, 1);
  // 1.0.4 transferred the task ledger but left the conversation on its sender.
  const history = listMessages(conversation.id);
  db().prepare("UPDATE conversations SET bot_id='spark' WHERE id=?").run(conversation.id);
  assert.equal(getConversation(conversation.id).bot_id, "coder");
  assert.equal(listConversations().find(chat => chat.id === conversation.id).bot_id, "coder");
  assert.deepEqual(listMessages(conversation.id), history, "Opening a legacy transfer must preserve its shared context");
  const question = history.find(row => row.role === "user");
  assert.equal(searchSessions({ botId: "coder", messageId: question.id }).matches[0].content, question.content);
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
