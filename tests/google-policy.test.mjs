import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { addMessage, closeDb, createConversation, db, finishRun, getSetting, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { runChat } from "../lib/agent/llm.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { putAgentMemory, recordAgentJournal } from "../lib/memory/agentMemory.ts";
import { backupAgentRun, saveObsidianVault, setObsidianAutoBackup } from "../lib/integrations/obsidian.ts";
import { learnFromRun } from "../lib/memory/learning.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { writeGoogleCredential } from "../lib/integrations/googleCredentialStore.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";
import { withGoogleRun, googleAccountsForBot, googleAccountInstructions, assertGoogleToolAccess,
  recordGoogleSource, hasGoogleSources, setGoogleActiveBot, bindGoogleWorkerConversation,
  inheritGoogleSources, pinGoogleTaskAccounts, bindGoogleTaskConversation, googleTaskMailAccounts } from "../lib/integrations/googleWorkspacePolicy.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const originalFetch = globalThis.fetch;
const cleanup = [];
afterEach(async () => {
  globalThis.fetch = originalFetch;
  await globalThis.__sparkChatStopGoogle?.();
  delete globalThis.__sparkChatGoogleSecureStorage;
  delete globalThis.__sparkChatGoogleRuntimes;
  closeDb();
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function setup() {
  const workspace = tempWorkspace(); cleanup.push(() => workspace.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  process.env.AGENT_WORKSPACE = workspace.path;
  process.env.SPARK_AGENT_HOME = join(workspace.path, "agent");
  const account = { id: "google_fixture", subject: "fixture-subject", email: "fixture@example.test",
    grantedScopes: Object.values(GOOGLE_SERVICE_SCOPES).flat(), enabledServices: ["gmail", "drive", "calendar"],
    grants: [{ botId: "spark", services: ["gmail", "calendar"] }, { botId: "researcher", services: ["drive"] }],
    calendarIds: ["primary"], status: "connected", connectedAt: Date.now(), updatedAt: Date.now() };
  const save = () => setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts: [account] }));
  save();
  const conversation = createConversation("Google fixture", "spark");
  return { account, conversation, save, workspace: workspace.path };
}

test("Google discovery and dispatch use the trusted current bot, never supplied permission claims", async () => {
  const { account, conversation } = setup();
  assert.equal(availableTools().some(tool => tool.function.name === "gmail_search"), false);
  await assert.rejects(executeTool("gmail_search", { account_id: account.id, query: "is:unread" }, { conversationId: conversation.id, bot: getBot() }), /current agent run/);
  await withGoogleRun(conversation.id, "spark", async () => {
    const names = availableTools().map(tool => tool.function.name);
    assert.ok(names.includes("gmail_search")); assert.ok(names.includes("calendar_list_events"));
    assert.ok(!names.includes("drive_search"));
    assert.throws(() => assertGoogleToolAccess(account.id, "drive", conversation.id), /does not have access/);
    await assert.rejects(executeTool("gmail_search", { account_id: account.id, query: "is:unread" }, { conversationId: conversation.id, bot: getBot("researcher") }), /current agent run/);
    setGoogleActiveBot("researcher");
    const after = availableTools().map(tool => tool.function.name);
    assert.ok(after.includes("drive_search")); assert.ok(!after.includes("gmail_search"));
  });
});

test("Google run contexts remain isolated across concurrent bots", async () => {
  const { conversation } = setup();
  const other = createConversation("Scout", "researcher");
  const found = await Promise.all([[conversation.id, "spark"], [other.id, "researcher"]].map(([id, bot]) => withGoogleRun(id, bot, async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    return googleAccountsForBot()[0].services;
  })));
  assert.deepEqual(found, [["gmail", "calendar"], ["drive"]]);
  assert.deepEqual(googleAccountsForBot(), []);
});

test("a connected account without bot grants gives actionable guidance without exposing the account", () => {
  const { account, conversation, save } = setup();
  account.grants = []; save();
  withGoogleRun(conversation.id, "spark", () => {
    const instructions = googleAccountInstructions();
    assert.match(instructions, /Bot access/);
    assert.match(instructions, /Save access/);
    assert.match(instructions, /built-in/i);
    assert.match(instructions, /MCP/);
    assert.ok(!instructions.includes(account.email));
    assert.ok(!instructions.includes(account.id));
    assert.equal(availableTools().some(tool => tool.function.name === "gmail_search"), false);
    assert.throws(() => assertGoogleToolAccess(account.id, "gmail", conversation.id), /does not have access/);
  });
});

test("successful reads record provenance and revocation blocks context before a model request", async () => {
  const { account, conversation, save } = setup();
  const values = new Map();
  globalThis.__sparkChatGoogleSecureStorage = { isAvailable: () => true, encrypt: value => { const key = `encrypted-${values.size}`; values.set(key, value); return key; }, decrypt: key => values.get(key) };
  writeGoogleCredential(account.id, { accessToken: "fixture-token", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3600000 });
  let calls = 0;
  globalThis.fetch = async url => {
    assert.match(String(url), /^https:\/\/gmail.googleapis.com\/gmail\/v1\/users\/me\/messages\?/);
    calls++; return Response.json({ messages: [], resultSizeEstimate: 0 });
  };
  await withGoogleRun(conversation.id, "spark", async () => {
    const result = await executeTool("gmail_search", { account_id: account.id, query: "is:unread" }, { conversationId: conversation.id, bot: getBot() });
    assert.equal(result.result.sourceAccount, account.id);
    assert.equal(hasGoogleSources(conversation.id), true);
    assert.throws(() => setGoogleActiveBot("researcher"), /can no longer access/);
    account.grants = []; save();
    await assert.rejects(prepareMessages(conversation.id, 1, { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: 0.2, enableThinking: false }, process.env.AGENT_WORKSPACE), /can no longer access/);
  });
  await assert.rejects(runChat(conversation.id, () => {}, { bot: getBot() }), /can no longer access/);
  assert.equal(calls, 1);
});

test("Gmail reads follow the calling bot's toolset and the run model's image input", async () => {
  const { account, conversation } = setup();
  const values = new Map();
  globalThis.__sparkChatGoogleSecureStorage = { isAvailable: () => true, encrypt: value => { const key = `encrypted-${values.size}`; values.set(key, value); return key; }, decrypt: key => values.get(key) };
  writeGoogleCredential(account.id, { accessToken: "fixture-token", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3600000 });
  const message = { id: "m1", threadId: "t1", payload: { partId: "", mimeType: "multipart/mixed", parts: [
    { partId: "0", mimeType: "text/plain", body: { data: Buffer.from("See attached").toString("base64url") } },
    { partId: "1", filename: "photo.png", mimeType: "image/png", body: { attachmentId: "img-1", size: 100 } }] } };
  const downloads = [];
  globalThis.fetch = async url => {
    const address = new URL(String(url));
    // The run's model server (llama.cpp /props) says the model has no image input.
    if (address.pathname === "/props") return Response.json({ modalities: { vision: false } });
    if (address.hostname !== "gmail.googleapis.com") return new Response("", { status: 404 });
    if (address.pathname.includes("/attachments/")) { downloads.push(address.pathname); return Response.json({ data: "" }); }
    return Response.json(message);
  };
  await withGoogleRun(conversation.id, "spark", async () => {
    const bot = getBot(), read = context => executeTool("gmail_read_messages", { account_id: account.id, message_ids: ["m1"] }, { conversationId: conversation.id, ...context });
    assert.match((await read({ bot })).result.data.attachmentNote, /read one with gmail_read_attachment/);
    // A toolset saved before gmail_read_attachment existed keeps its list, and its results do not send the bot to it.
    const listed = (await read({ bot: { ...bot, tools: ["gmail_read_messages"] } })).result.data.attachmentNote;
    assert.doesNotMatch(listed, /gmail_read_attachment/); assert.match(listed, /cannot read them/);
    await assert.rejects(executeTool("gmail_read_attachment", { account_id: account.id, message_id: "m1", part_id: "1" }, { conversationId: conversation.id, bot }),
      /Gmail: photo\.png is an image, and this model does not take images/);
    assert.deepEqual(downloads, [], "the picture was refused before any bytes moved");
  });
});

test("worker access is the parent/recipient intersection and survives Continue", async () => {
  const { account, conversation, save } = setup();
  account.grants.find(grant => grant.botId === "researcher").services.push("gmail"); save();
  const worker = createConversation("Worker", "researcher");
  await withGoogleRun(conversation.id, "spark", async () => {
    bindGoogleWorkerConversation(worker.id);
    await asWorker(() => withGoogleRun(worker.id, "researcher", async () => {
      assert.deepEqual(googleAccountsForBot()[0].services, ["gmail"]);
      const names = availableTools().map(tool => tool.function.name);
      assert.ok(names.includes("gmail_search")); assert.ok(!names.includes("mcp_call")); assert.ok(!names.includes("run_command"));
      recordGoogleSource(worker.id, account.id, "gmail");
    }));
    inheritGoogleSources(worker.id, conversation.id, "spark");
  });
  assert.equal(hasGoogleSources(conversation.id), true);
  withGoogleRun(worker.id, "researcher", () => assert.deepEqual(googleAccountsForBot()[0].services, ["gmail"]));
  account.grants.find(grant => grant.botId === "spark").services = []; save();
  assert.throws(() => withGoogleRun(worker.id, "researcher", () => {}), /can no longer access/);
});

test("account-derived history cannot leak through recall or persistent memory", async () => {
  const { account, conversation, save } = setup();
  addMessage(conversation.id, "assistant", "account-private-fixture");
  recordGoogleSource(conversation.id, account.id, "gmail");
  const next = createConversation("Next", "spark");
  await withGoogleRun(next.id, "spark", async () => {
    const found = await executeTool("session_search", { query: "account-private-fixture", scope: "all" }, { conversationId: next.id, bot: getBot() });
    assert.equal(found.result.matches.length, 1);
    assert.equal(hasGoogleSources(next.id), true);
    await assert.rejects(executeTool("memory", { action: "remember", key: "mail", value: "private fixture" }, { conversationId: next.id, bot: getBot() }), /cannot update persistent/);
  });
  account.grants = []; save();
  const denied = createConversation("Denied", "spark");
  await withGoogleRun(denied.id, "spark", async () => {
    const result = await executeTool("session_search", { query: "account-private-fixture", scope: "all" }, { conversationId: denied.id, bot: getBot() });
    assert.deepEqual(result.result.matches, []);
    assert.equal(hasGoogleSources(denied.id), false);
  });
});

test("Google-derived chats bypass auxiliary learning and keep metadata-only journals and backups", async () => {
  const { account, conversation, workspace } = setup();
  const entry = beginRun(conversation.id, workspace, "test", "test-model");
  putAgentMemory({ scope: "global", key: "Private saved lesson", value: "Existing bot note must not enter restricted backups." }, workspace);
  recordGoogleSource(conversation.id, account.id, "gmail");
  addMessage(conversation.id, "user", "Private request", { runId: entry.run.id });
  addMessage(conversation.id, "assistant", "Private answer", { runId: entry.run.id });
  addMessage(conversation.id, "tool", "Private payload", { runId: entry.run.id, name: "gmail_search", detail: "Private detail" });
  finishRun(entry.run.id, "completed", "Private error"); entry.dispose();
  globalThis.fetch = async () => { assert.fail("Account content must not reach an auxiliary service"); };
  const review = await reviewAnswer(conversation.id, entry.run.id, "Private answer");
  assert.equal(review.status, "unavailable");
  assert.equal((await learnFromRun(conversation.id, entry.run.id, workspace, resolveEndpoint("test"), "test-model")).status, "account-history-only");
  recordAgentJournal(entry.run.id);
  const journal = db().prepare("SELECT * FROM agent_journal WHERE run_id = ?").get(entry.run.id);
  assert.equal(journal.workspace, ""); assert.equal(journal.bot_id, "spark");
  assert.match(journal.content, /Status: completed/); assert.ok(journal.content.includes(conversation.id)); assert.ok(journal.content.includes(entry.run.id));
  const local = readFileSync(join(workspace, "agent/bots/spark/history", `${entry.run.id}.md`), "utf8");
  assert.equal(local, journal.content);
  for (const omitted of ["Private", "Existing bot note", workspace, "test-model", "Google fixture"]) assert.ok(!local.includes(omitted), omitted);
  // Even a journal persisted before provenance was assigned cannot leak through automatic backup.
  db().prepare("UPDATE agent_journal SET content='Private stale journal' WHERE run_id=?").run(entry.run.id);
  const vault = join(workspace, "vault"); mkdirSync(vault); saveObsidianVault(vault); setObsidianAutoBackup(true);
  const result = backupAgentRun(entry.run.id); assert.equal(result.status, "saved"); assert.equal(result.files.length, 1);
  const exported = readFileSync(join(vault, result.files[0]), "utf8"); assert.equal(exported, local);
  assert.ok(!exported.includes("Private")); assert.ok(!exported.includes("Existing bot note"));
});

test("scheduled tasks keep their saved account IDs and imported/older tasks gain no implicit access", () => {
  const { account, save } = setup();
  pinGoogleTaskAccounts("scheduled", "spark");
  const scheduled = createConversation("Scheduled"); bindGoogleTaskConversation("scheduled", scheduled.id);
  withGoogleRun(scheduled.id, "spark", () => assert.equal(googleAccountsForBot()[0].id, account.id));
  account.id = "replacement_account"; save();
  withGoogleRun(scheduled.id, "spark", () => assert.deepEqual(googleAccountsForBot(), []));
  const imported = createConversation("Imported"); bindGoogleTaskConversation("unknown", imported.id);
  withGoogleRun(imported.id, "spark", () => assert.deepEqual(googleAccountsForBot(), []));
  assert.deepEqual(JSON.parse(getSetting(`google.binding.${scheduled.id}`)), ["google_fixture"]);
});

test("recall hides denied exact-message length and search pagination", async () => {
  const { account, conversation, save } = setup();
  const message = addMessage(conversation.id, "assistant", "hiddenmail ".repeat(1000));
  for (let index = 0; index < 9; index++) addMessage(conversation.id, "assistant", `hiddenmail item ${index}`);
  recordGoogleSource(conversation.id, account.id, "gmail");
  account.grants = []; save();
  const target = createConversation("Unprivileged", "spark");
  await withGoogleRun(target.id, "spark", async () => {
    const exact = await executeTool("session_search", { message_id: message.id, scope: "all" }, { conversationId: target.id, bot: getBot() });
    assert.deepEqual(exact.result.matches, []); assert.equal(exact.result.nextOffset, null);
    const search = await executeTool("session_search", { query: "hiddenmail", scope: "all" }, { conversationId: target.id, bot: getBot() });
    assert.deepEqual(search.result.matches, []); assert.equal(search.result.more, false);
  });
});

test("worker parent grants remain attached when its evidence is recalled into another chat", async () => {
  const { account, conversation, save } = setup();
  account.grants.find(grant => grant.botId === "researcher").services.push("gmail"); save();
  const worker = createConversation("Worker", "researcher");
  await withGoogleRun(conversation.id, "spark", async () => {
    bindGoogleWorkerConversation(worker.id);
    await withGoogleRun(worker.id, "researcher", async () => recordGoogleSource(worker.id, account.id, "gmail"));
  });
  const message = addMessage(worker.id, "assistant", "sourceworkerprivate ".repeat(500));
  const recipient = createConversation("Recipient", "researcher");
  await withGoogleRun(recipient.id, "researcher", async () => {
    const found = await executeTool("session_search", { message_id: message.id, scope: "all" }, { conversationId: recipient.id, bot: getBot("researcher") });
    assert.equal(found.result.matches.length, 1);
  });
  account.grants.find(grant => grant.botId === "spark").services = []; save();
  assert.throws(() => withGoogleRun(worker.id, "researcher", () => {}), /can no longer access/);
  assert.throws(() => withGoogleRun(recipient.id, "researcher", () => {}), /can no longer access/);
  const fresh = createConversation("Fresh", "researcher");
  await withGoogleRun(fresh.id, "researcher", async () => {
    const found = await executeTool("session_search", { message_id: message.id, scope: "all" }, { conversationId: fresh.id, bot: getBot("researcher") });
    assert.deepEqual(found.result.matches, []); assert.equal(found.result.nextOffset, null);
    assert.ok(googleAccountsForBot()[0].services.includes("gmail"), "An independently granted fresh API read remains available");
  });
});

// The one reading of a Google account outside a run (lib/team/mailTrigger.ts; a proposal of 2026-12-18 that waits for
// the owner's sign-off): which accounts a scheduled task's mail condition may ask Gmail about.
test("a task's mail condition may ask only the accounts pinned at its last save whose mail its bot may read now", () => {
  const { account, save } = setup();
  assert.deepEqual(googleTaskMailAccounts("never-saved", "spark"), [], "a task that was never saved here, as an imported one, has no pin");
  pinGoogleTaskAccounts("bills", "spark");
  assert.deepEqual(googleTaskMailAccounts("bills", "spark"), [account.id]);
  assert.deepEqual(googleTaskMailAccounts("bills", "researcher"), [], "the researcher may read Drive, not mail");
  // Access taken away after the save: the bot's grant, the service, the scope, the connection.
  const without = change => { const kept = structuredClone(account); change(account); save(); const ids = googleTaskMailAccounts("bills", "spark"); Object.assign(account, kept); save(); return ids; };
  assert.deepEqual(without(item => { item.grants = [{ botId: "spark", services: ["calendar"] }]; }), []);
  assert.deepEqual(without(item => { item.enabledServices = ["drive", "calendar"]; }), []);
  assert.deepEqual(without(item => { item.grantedScopes = GOOGLE_SERVICE_SCOPES.drive.slice(); }), []);
  assert.deepEqual(without(item => { item.status = "needs_reauth"; }), []);
  assert.deepEqual(googleTaskMailAccounts("bills", "spark"), [account.id], "and back once it is restored");
  // An account connected after the save is not asked until the user saves the task again.
  const second = { ...structuredClone(account), id: "google_second", subject: "second-subject", email: "second@example.test" };
  setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts: [account, second] }));
  assert.deepEqual(googleTaskMailAccounts("bills", "spark"), [account.id]);
  pinGoogleTaskAccounts("bills", "spark");
  assert.deepEqual(googleTaskMailAccounts("bills", "spark"), [account.id, second.id]);
  // Asked from inside a run that is bound to no account, it gives none: it never reaches past a run's own binding.
  const bound = createConversation("Bound", "spark"); setSetting(`google.binding.${bound.id}`, "[]");
  assert.deepEqual(withGoogleRun(bound.id, "spark", () => googleTaskMailAccounts("bills", "spark")), []);
  setSetting("google.task.broken", '{"not":"a list"}');
  assert.throws(() => googleTaskMailAccounts("broken", "spark"), /Google account binding is invalid/);
});
