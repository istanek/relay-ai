import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getRun, listConversations, listMessages, listRuns, setSetting } from "../lib/storage/db.ts";
import { bots, getBot, personaInstruction, saveBot } from "../lib/team/bots.ts";
import { assertBotRoutingConversation, assertBotRoutingTransfer, bindBotRoutingTransfer, suggestBot } from "../lib/team/botRouting.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";
import { POST as suggestion } from "../app/api/bots/suggest/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { POST as createChat } from "../app/api/conversations/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: "Completed by the selected bot." })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const roster = [
    { id: "scientist", name: "Einstein", avatar: "E", description: "Physics and mathematics specialist.", instructions: "Explain scientific ideas carefully." },
    { id: "artist", name: "Picaso", avatar: "P", description: "Illustrator and digital artist.", instructions: "Create images and visual artwork." },
    { id: "coder", name: "Forge", avatar: "F", description: "Programming and debugging.", instructions: "Implement focused software changes." },
    { id: "researcher", name: "Scout", avatar: "S", description: "Research and primary sources.", instructions: "Investigate claims using primary evidence." },
    { id: "reviewer", name: "Sage", avatar: "R", description: "Independent review and critique.", instructions: "Review carefully and identify defects." },
    { id: "writer", name: "Mia", avatar: "M", description: "Writer and editor.", instructions: "Write clear prose." },
  ];
  setSetting("bot_profiles", JSON.stringify(roster.map(bot => ({ ...bot, color: "#123456", endpoint: "", model: "", handoffs: true, teammates: roster.filter(other => other.id !== bot.id).map(other => other.id) }))));
  return { root: temp.path, provider };
}
const request = (path, body, origin) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
async function waitApproval(id) {
  for (let i = 0; i < 400; i++) { const pending = pendingApprovals(id)[0]; if (pending) return pending; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error("No pending handoff approval appeared.");
}
function parent(root) {
  const conversation = createConversation("Routing fixture", "scientist"), entry = beginRun(conversation.id, root, "test", "test-model");
  addMessage(conversation.id, "user", "Complete the requested task.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return entry;
}
function googleFixture(source, grants = ["scientist", "artist"]) {
  const account = { id: "account", subject: "fixture", email: "fixture@example.test", grantedScopes: GOOGLE_SERVICE_SCOPES.gmail,
    enabledServices: ["gmail"], grants: grants.map(botId => ({ botId, services: ["gmail"] })), calendarIds: ["primary"], status: "connected", connectedAt: 1, updatedAt: 1 };
  const save = () => setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts: [account] }));
  save(); setSetting(`google.sources.${source.id}`, JSON.stringify([{ accountId: account.id, service: "gmail" }]));
  return { account, save };
}

test("local routing suggests the matching named specialist, preserves identity and makes no provider call", async () => {
  const { provider } = await setup();
  for (const [botId, message, expected] of [
    ["scientist", "Create an image of a mountain lake.", "artist"], ["scientist", "Nakresli obrázek horského jezera.", "artist"],
    ["artist", "Vysvětli kvantovou fyziku.", "scientist"], ["artist", "Debug the Python script.", "coder"],
    ["scientist", "Find primary sources about solar energy.", "researcher"], ["artist", "Review the generated artwork.", "reviewer"],
    ["scientist", "Write an article about autumn.", "writer"], ["scientist", "Switch to Picaso for the next request.", "artist"],
  ]) {
    const response = await suggestion(request("bots/suggest", { botId, message, checkCoding: false }));
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json(); assert.equal(data.checkedBotId, botId); assert.equal(data.suggestion.bot.id, expected, message);
    assert.equal(data.suggestion.bot.avatar, getBot(expected).avatar); assert.ok(!Object.hasOwn(data.suggestion.bot, "instructions"));
  }
  assert.equal(provider.requests.length, 0); assert.equal(listConversations().length, 0);
});

test("routing leaves current expertise, ambiguous tasks and contextual follow-ups with the original bot", async () => {
  await setup(); const conversation = createConversation("Earlier work", "scientist");
  for (const input of [
    { botId: "artist", message: "Create an image of a forest." }, { botId: "scientist", message: "Explain quantum physics." },
    { botId: "scientist", message: "Hello there" }, { botId: "scientist", message: "Create an image and write an article." },
    { botId: "scientist", message: "Review this again.", conversationId: conversation.id },
  ]) assert.equal(suggestBot(input), null, input.message);
  const twin = { ...getBot("artist"), id: "", name: "Second artist" };
  const created = saveBot(twin); saveBot({ ...getBot("scientist"), teammates: [...getBot("scientist").teammates, created.id] });
  assert.equal(suggestBot({ botId: "scientist", message: "Create an image of a forest." }), null);
  saveBot({ ...getBot("scientist"), teammates: [] });
  assert.equal(suggestBot({ botId: "scientist", message: "Picaso, draw a forest." }), null);
});

test("suggestion API validates origins, shape, bounded input and conversation identity", async () => {
  await setup(); const conversation = createConversation("Artist chat", "artist");
  const base = { botId: "scientist", message: "Draw a forest." };
  assert.equal((await suggestion(request("bots/suggest", base, "https://evil.test"))).status, 403);
  for (const invalid of [null, [], { ...base, hasImages: "yes" }, { ...base, extra: true }, { ...base, botId: "missing" }, { ...base, message: "x".repeat(12001) }, { ...base, conversationId: conversation.id }]) assert.equal((await suggestion(request("bots/suggest", invalid))).status, 400);
  assert.equal((await suggestion(request("bots/suggest", { ...base, message: "x".repeat(25000) }))).status, 413);
});

test("transfer checks teammate and Google grants before creation and target provenance survives deletion of the source chat", async () => {
  const { provider } = await setup(); const source = createConversation("Original", "scientist");
  addMessage(source.id, "assistant", "Private source history must never be copied.");
  const { account, save } = googleFixture(source, ["scientist"]);
  assert.equal(suggestBot({ botId: "scientist", message: "Draw a forest.", conversationId: source.id }), null);
  assert.throws(() => assertBotRoutingTransfer({ sourceConversationId: source.id, targetBotId: "artist" }), /Google data/);
  assert.equal((await createChat(request("conversations", { bot_id: "artist", routingSourceConversationId: source.id }))).status, 400);
  assert.equal(listConversations().length, 1);
  account.grants.push({ botId: "artist", services: ["gmail"] }); save();
  const target = createConversation("Target", "artist"); bindBotRoutingTransfer(source.id, target.id);
  assert.deepEqual(listMessages(target.id), []);
  deleteConversation(source.id); saveBot({ ...getBot("scientist"), teammates: [] });
  assert.doesNotThrow(() => assertBotRoutingConversation(target.id));
  account.grants = account.grants.filter(grant => grant.botId !== "artist"); save();
  const response = await chat(request("chat", { conversationId: target.id, message: { content: "Draw a forest." }, keepCurrentBot: true }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /Google data/);
  assert.equal(provider.requests.length, 0); assert.equal(listRuns(target.id).length, 0);
});

test("declining the preflight suggestion hard-blocks model handoff only for that run", async () => {
  const { provider } = await setup((_body, response, count) => count === 1
    ? reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: "artist", reason: "Artwork" } }] })
    : reply(response, { content: "I will complete your request here." }));
  const conversation = createConversation("Stay here", "scientist");
  const response = await chat(request("chat", { conversationId: conversation.id, message: { content: "Draw a forest." }, keepCurrentBot: true }));
  assert.equal(response.status, 200); await response.text();
  const run = listRuns(conversation.id)[0]; assert.equal(run.status, "completed"); assert.equal(JSON.parse(run.bot_snapshot).handoffs, false);
  assert.equal(getBot("scientist").handoffs, true); assert.equal(pendingApprovals(conversation.id).length, 0);
  assert.match(listMessages(conversation.id).find(row => row.name === "handoff_to_bot").content, /disabled/);
  assert.ok(provider.requests.every(body => JSON.stringify(body.messages).includes("Einstein")));
  const next = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  assert.equal(JSON.parse(next.run.bot_snapshot).handoffs, true); finishRun(next.run.id, "stopped"); next.dispose();
  assert.match(personaInstruction(getBot("scientist"), bots(), false), /user's agreement/);
});

test("model handoff always requests named confirmation in Auto mode and rejection continues without another offer", async () => {
  const { root, provider } = await setup((_body, response, count) => count <= 2
    ? reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: "artist", reason: "Picaso specializes in images." } }] })
    : reply(response, { content: "I stayed with your chosen bot." }));
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const entry = parent(root), work = executeRun(entry), approval = await waitApproval(entry.run.conversation_id);
  assert.equal(approval.handoff.from.name, "Einstein"); assert.equal(approval.handoff.to.name, "Picaso"); assert.equal(approval.handoff.to.avatar, "P");
  assert.equal(provider.requests.length, 1); const remaining = entry.remainingMs(); await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(entry.remainingMs(), remaining);
  decideApproval(approval.id, entry.run.id, false); assert.equal(entry.controller.signal.aborted, false); await work;
  assert.equal(getRun(entry.run.id).status, "completed"); assert.equal(pendingApprovals(entry.run.conversation_id).length, 0);
  const results = listMessages(entry.run.conversation_id).filter(row => row.name === "handoff_to_bot");
  assert.match(results[0].content, /declined/); assert.match(results[1].content, /disabled/);
  assert.equal(provider.requests.length, 3); assert.throws(() => decideApproval(approval.id, entry.run.id, true), /expired/);
});

test("handoff checks revoked Google access again after confirmation without sending anything to the target", async () => {
  const { root, provider } = await setup((_body, response, count) => count === 1
    ? reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: "artist", reason: "Artwork" } }] })
    : reply(response, { content: "Transfer was prevented." }));
  const entry = parent(root), source = { id: entry.run.conversation_id }; const { account, save } = googleFixture(source);
  saveBot({ ...getBot("artist"), endpoint: "test", model: "artist-model" });
  const work = executeRun(entry), approval = await waitApproval(source.id);
  account.grants = account.grants.filter(grant => grant.botId !== "artist"); save();
  decideApproval(approval.id, entry.run.id, true); await work;
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.ok(provider.requests.every(body => body.model === "test-model"));
  assert.match(listMessages(source.id).find(row => row.name === "handoff_to_bot").content, /Google data/);
});

test("handoff rejects invalid recipients before prompting and expires a valid pending request on Stop", async () => {
  const { root, provider } = await setup((_body, response, count) => reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: count === 1 ? "missing" : "artist", reason: "Switch" } }] }));
  const entry = parent(root), work = executeRun(entry), approval = await waitApproval(entry.run.conversation_id);
  assert.equal(provider.requests.length, 2); assert.equal(approval.handoff.to.id, "artist");
  stopRun(entry.run.id); await work;
  assert.equal(getRun(entry.run.id).status, "stopped"); assert.equal(pendingApprovals(entry.run.conversation_id).length, 0);
  assert.throws(() => decideApproval(approval.id, entry.run.id, true), /expired/);
});
