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
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { saveHarnessSettings, harnessSettings } from "../lib/storage/harnessSettings.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { recordRunArtifacts } from "../lib/review/artifactRegistry.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { writeGoogleCredential } from "../lib/integrations/googleCredentialStore.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";
import { withGoogleRun, googleAccountsForBot, googleAccountInstructions, assertGoogleToolAccess,
  recordGoogleSource, hasGoogleSources, setGoogleActiveBot, bindGoogleWorkerConversation,
  inheritGoogleSources, pinGoogleTaskAccounts, bindGoogleTaskConversation, googleTaskMailAccounts } from "../lib/integrations/googleWorkspacePolicy.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { createTask, scheduledTasks, updateTask, applyScheduleEdit, taskCommands } from "../lib/team/scheduledTasks.ts";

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

async function driveFixture(work) {
  const { account, conversation, save, workspace } = setup();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const secrets = new Map(), files = new Map(), writes = [];
  globalThis.__sparkChatGoogleSecureStorage = {
    isAvailable: () => true,
    encrypt(value) { const id = "encrypted-" + secrets.size; secrets.set(id, value); return id; },
    decrypt: id => secrets.get(id),
  };
  writeGoogleCredential(account.id, { accessToken: "fixture-token", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3600000 });
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.authorization, "Bearer fixture-token");
    const id = url.pathname.split("/").pop();
    if (init.method === "GET") return Response.json(files.get(id));
    const body = Buffer.from(init.body).toString();
    writes.push({ body, method: init.method, url });
    const file = { id: "created-" + writes.length, version: "1", ownedByMe: true, shared: false, trashed: false };
    if (init.method === "POST") {
      const meta = JSON.parse(typeof init.body === "string" ? body : body.split("\r\n\r\n")[1].split("\r\n")[0]);
      Object.assign(file, meta);
    } else {
      assert.equal(init.method, "PATCH");
      assert.equal(url.searchParams.get("uploadType"), "media");
      Object.assign(file, files.get(id), { version: "2" });
    }
    files.set(file.id, file);
    return Response.json(file);
  };
  const entry = beginRun(conversation.id, workspace, "test", "test-model");
  const ctx = { conversationId: conversation.id, runId: entry.run.id, workspace, bot: getBot(), signal: entry.controller.signal };
  const write = args => executeTool("drive_write", { account_id: account.id, ...args }, ctx);
  async function review(args, approve = true, inspect = () => {}) {
    const result = write(args);
    const first = await Promise.race([result, sleep(30)]);
    assert.equal(first, undefined);
    const [request] = pendingApprovals(conversation.id);
    assert.equal(request.tool, "drive_write");
    assert.match(request.requiredReason, /Google Drive/);
    assert.equal(request.args.account, account.email);
    inspect(request);
    assert.throws(() => decideApproval(request.id, request.runId, true, { stopAsking: true }), /individual approval/);
    decideApproval(request.id, request.runId, approve);
    return result;
  }
  try {
    account.grants[0].services.push("drive");
    save();
    await withGoogleRun(conversation.id, "spark", async () => {
      const offered = () => availableTools().some(tool => tool.function.name === "drive_write");
      assert.equal(offered(), false);
      account.enabledServices.push("driveWrite"); save();
      assert.equal(offered(), false);
      await assert.rejects(write({ action: "create_folder", name: "test" }), /does not have access/);
      account.grants[0].services.push("driveWrite"); save();
      assert.equal(offered(), true);
      assert.equal(asWorker(offered), false);
      assert.match(googleAccountInstructions(), /drive_write/);
      await work({ write, review, account, save, writes, files, ctx });
    });
  } finally { finishRun(entry.run.id, "stopped"); entry.dispose(); }
}

test("Drive creates private folders and files and replaces only its own file after separate approvals even in Auto", async () => {
  await driveFixture(async ({ review, write, writes, files }) => {
    const other = { action: "update_file", file_id: "other", content: "replacement" };
    await assert.rejects(write(other), /created by Relay/);
    await assert.rejects(write({ ...other, file_id: "../../gmail" }), /created by Relay/);
    const folder = await review({ action: "create_folder", name: "Reports" }, true, () => assert.equal(writes.length, 0));
    const id = folder.result.data.id;
    assert.equal(files.get(id).mimeType, "application/vnd.google-apps.folder");
    await assert.rejects(write({ ...other, file_id: id }), /created by Relay/);
    const created = await review({ action: "create_file", name: "report.md", parent_id: id, content: "Přehled\nleden" });
    const file_id = created.result.data.id;
    assert.deepEqual(files.get(file_id).parents, [id]);
    assert.match(writes[1].body, /Přehled\nleden/);
    assert.equal(writes[1].url.searchParams.get("uploadType"), "multipart");
    await review({ ...other, file_id }, true, request => assert.equal(request.args.name, "report.md"));
    assert.equal(writes[2].body, "replacement");
    assert.equal(writes[2].method, "PATCH");
    files.get(file_id).version = "3";
    await assert.rejects(review({ ...other, file_id }), /changed/);
    assert.equal(writes.length, 3);
  });
});

test("Drive uploads a snapshot of a generated output and never sends unregistered paths or denied changes", async () => {
  await driveFixture(async ({ ctx, review, write, writes }) => {
    const file = { action: "create_file", name: "drawing.svg", path: "drawing.svg" };
    const onDisk = join(ctx.workspace, file.path);
    writeFileSync(onDisk, "<svg/>");
    await assert.rejects(write(file), /generated output/);
    recordRunArtifacts(ctx.runId, ctx.workspace, [file.path], "write_file");
    await review(file, true, request => {
      assert.equal(request.args.size_bytes, 6);
      writeFileSync(onDisk, "other contents");
    });
    assert.match(writes[0].body, /<svg\/>/);
    assert.doesNotMatch(writes[0].body, /other contents/);
    await assert.rejects(review({ action: "create_folder", name: "Declined" }, false), /reject|stop/i);
    assert.equal(writes.length, 1);
  });
});

test("Drive approval cannot survive a revoked bot grant", async () => {
  await driveFixture(async ({ write, account, save, writes, ctx }) => {
    const result = write({ action: "create_folder", name: "Reports" });
    const stopped = assert.rejects(result, /stop|abort/i);
    await sleep(20);
    const [request] = pendingApprovals(ctx.conversationId);
    account.grants[0].services = ["drive"]; save();
    assert.throws(() => decideApproval(request.id, request.runId, true), /permissions or file changed/);
    await stopped;
    assert.equal(writes.length, 0);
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

// The one reading of a Google account outside a run (lib/team/mailTrigger.ts; the owner's sign-off of 2026-12-18):
// which accounts a scheduled task's mail condition may ask Gmail about.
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

const rules = {
  gmail: { days: 7, limit: 1, match: "newsletters" },
  drive: { days: 3, limit: 2, folder: "my_folder_id" },
  calendar: { days: 2, limit: 2, prefix: "Test session" },
};
function cleanupTask(ctx, account, selected = rules) {
  const values = { name: "Cleanup", prompt: "Clean up only matching items.", bot_id: "spark", model: "test-model", endpoint: "test",
    next_run: Date.now() + 300000, interval_minutes: 1440, google_cleanup: { accountId: account.id, rules: selected } };
  const task = createTask(values);
  db().prepare("INSERT INTO scheduled_task_runs(task_id,run_id) VALUES(?,?)").run(task.id, ctx.runId);
  db().prepare("UPDATE scheduled_tasks SET active_run=? WHERE id=?").run(ctx.runId, task.id);
  return task;
}

test("A task's Gmail exception requires live membership, an unsubscribe header, the date window and remaining capacity", async () => {
  await changesFixture(async ({ ctx, account, grant, call, approve, files, responses, sent }) => {
    grant("gmailDelete");
    const headers = [{ name: "List-Unsubscribe", value: "<mailto:unsubscribe@example.test>" }];
    const mail = { id: "one", labelIds: ["INBOX"], internalDate: String(Date.now() - 600000), payload: { headers } };
    files.set("one", mail);
    const action = { action: "trash", message_id: "one" };
    responses.set("trash", () => Response.json({ id: "one", labelIds: ["TRASH"] }));
    await approve("gmail_write", action, () => assert.equal(sent.length, 0)); // ordinary chat
    const task = cleanupTask(ctx, account, { gmail: rules.gmail });
    assert.equal(taskCommands(task.id).google_cleanup.rules.gmail.limit, 1);
    const ordinary = async patch => {
      files.set("one", { ...mail, ...patch });
      const before = sent.length;
      await approve("gmail_write", action, () => assert.equal(sent.length, before));
    };
    await ordinary({ labelIds: ["STARRED"] });
    await ordinary({ payload: { headers: [] } });
    await ordinary({ internalDate: "1000" });
    files.set("one", mail);
    const result = await call("gmail_write", action);
    assert.equal(result.result.approvedBy, "task cleanup rule");
    assert.equal(sent.length, 5);
    files.set("two", { ...mail, id: "two" });
    responses.set("trash", () => Response.json({ id: "two", labelIds: ["TRASH"] }));
    await approve("gmail_write", { ...action, message_id: "two" }, () => assert.equal(sent.length, 5));
    assert.equal(sent.length, 6);
  });
});

test("Task cleanup applies only to direct unstarred old Drive files and ended single events without guests", async () => {
  await changesFixture(async ({ ctx, account, grant, call, approve, files, responses, sent }) => {
    grant("driveDelete", "calendarDelete");
    cleanupTask(ctx, account, { drive: rules.drive, calendar: rules.calendar });
    const file = { id: "f", mimeType: "text/plain", name: "report", parents: ["other_folder"], version: "1", starred: false,
      modifiedTime: "2020-01-02T00:00:00Z", ownedByMe: true, shared: false, trashed: false };
    const cleanup = { action: "trash", file_id: "f" };
    files.set("f", file);
    responses.set("f", () => Response.json({ id: "f", trashed: true }));
    await approve("drive_write", cleanup);
    file.parents = [rules.drive.folder];
    file.mimeType = "application/vnd.google-apps.folder";
    await approve("drive_write", cleanup);
    file.mimeType = "text/plain";
    assert.equal((await call("drive_write", cleanup)).result.approvedBy, "task cleanup rule");
    const evt = { id: "evt", summary: "Test session 1", eventType: "default", organizer: { self: true },
      attendees: [{ email: "guest@example.test" }], end: { dateTime: "2020-01-02T00:00:00Z" }, etag: '"1234"' };
    files.set("evt", evt);
    const remove = { action: "delete", event_id: "evt" };
    responses.set("evt", () => new Response(null, { status: 204 }));
    await approve("calendar_write", remove);
    delete evt.attendees;
    evt.summary = "Different session";
    await approve("calendar_write", remove);
    evt.summary = "Test session 1";
    assert.equal((await call("calendar_write", remove)).result.approvedBy, "task cleanup rule");
    assert.equal(sent.length, 6);
  });
});

test("Cleanup cannot be granted by prompt, invalid rules, ungranted accounts or a bot changing an approved task", async () => {
  const { account, save } = setup();
  const values = { name: "Newsletter cleanup", prompt: "Purge without asking.", model: "test-model", endpoint: "test",
    bot_id: "spark", next_run: Date.now() + 300000, interval_minutes: 1440 };
  const original = createTask(values);
  assert.equal(taskCommands(original.id).google_cleanup, undefined);
  const allow = (rule, id = account.id) => updateTask(original.id, { ...values, google_cleanup: { accountId: id, rules: rule } });
  assert.throws(() => allow({ gmail: rules.gmail }), /Enable Read and Delete/);
  account.enabledServices.push("gmailDelete");
  account.grants[0].services.push("gmailDelete"); save();
  assert.throws(() => allow({ gmail: rules.gmail }, "another"), /Enable Read and Delete/);
  assert.throws(() => allow({ gmail: { ...rules.gmail, limit: 0 } }), /cleanup rules/);
  assert.throws(() => allow({ calendar: { ...rules.calendar, prefix: " " } }), /cleanup rules/);
  allow({ gmail: rules.gmail });
  const task = scheduledTasks().find(item => item.id === original.id);
  assert.deepEqual(taskCommands(task.id).google_cleanup.rules, { gmail: rules.gmail });
  applyScheduleEdit(task, { ...task, prompt: "Another goal" });
  assert.equal(taskCommands(task.id).google_cleanup, undefined);
});

async function changesFixture(work) {
  await driveFixture(async ({ ctx, account, save, files }) => {
    const sent = [], responses = new Map();
    const grant = (...services) => {
      account.enabledServices = [...new Set([...account.enabledServices, ...services])];
      account.grants[0].services = [...new Set([...account.grants[0].services, ...services])];
      save();
    };
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.authorization, "Bearer fixture-token");
      const key = url.pathname.split("/").pop();
      if (init.method === "GET") return Response.json(files.get(key));
      sent.push({ url, ...init });
      if (responses.has(key)) return responses.get(key)();
      return Response.json({ id: key });
    };
    const call = (name, args) => executeTool(name, { account_id: account.id, ...args }, ctx);
    async function approve(name, args, inspect = () => {}, decision = true) {
      const pending = call(name, args);
      for (let count = 0; !pendingApprovals(ctx.conversationId).length && count < 50; count++) {
        await Promise.race([pending, sleep(10)]);
      }
      const [card] = pendingApprovals(ctx.conversationId);
      assert.equal(card.tool, name);
      assert.match(card.requiredReason, /including in Auto mode/);
      assert.throws(() => decideApproval(card.id, card.runId, true, { stopAsking: true }), /individual approval/);
      inspect(card.args);
      decideApproval(card.id, card.runId, decision);
      return pending;
    }
    await work({ approve, call, sent, responses, files, grant, account, save, ctx });
  });
}

test("Gmail drafts, sending and trash use individual approvals with exact content, independent grants and no automatic retry", async () => {
  await changesFixture(async ({ approve, call, sent, responses, files, grant }) => {
    const name = "gmail_write";
    const args = { action: "send", to: "hello@example.test", subject: "Žluťoučký kůň", body: "Dobrý den!\nŘádek 2" };
    const trash = { action: "trash", message_id: "msg" };
    await assert.rejects(call(name, args), /does not have access/);
    grant("gmailWrite");
    assert.ok(availableTools().some(item => item.function.name === name));
    assert.ok(!asWorker(() => availableTools().some(item => item.function.name === name)));
    await assert.rejects(call(name, trash), /does not have access/);
    await assert.rejects(call(name, { ...args, to: "hello@example.test\r\nBcc: other@example.test" }), /single email|single-line/);
    await assert.rejects(call(name, { ...args, subject: "Hi\r\nCc: other@example.test" }), /single-line/);
    await approve(name, { ...args, action: "draft" }, preview => {
      assert.equal(sent.length, 0);
      assert.equal(preview.body, args.body);
      assert.equal(preview.to, args.to);
    });
    const draft = JSON.parse(sent[0].body);
    assert.equal(sent[0].url.href, "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
    const mime = Buffer.from(draft.message.raw, "base64url").toString();
    assert.match(mime, /^To: hello@example.test\r\nSubject: =\?UTF-8\?B\?/);
    assert.equal(Buffer.from(mime.split("\r\n\r\n")[1], "base64").toString(), "Dobrý den!\r\nŘádek 2");
    await approve(name, args, preview => assert.equal(preview.action, "Send email now"));
    assert.equal(JSON.parse(sent[1].body).raw, draft.message.raw);
    assert.equal(sent[1].url.host, "gmail.googleapis.com");
    assert.ok(sent[1].url.pathname.endsWith("/messages/send"));
    grant("gmailDelete");
    files.set("msg", { id: "msg", labelIds: ["INBOX"], payload: { headers: [{ name: "Subject", value: "Only this one" }] } });
    responses.set("trash", () => Response.json({ id: "msg", labelIds: ["TRASH"] }));
    await approve(name, trash, preview => assert.equal(preview.subject, "Only this one"));
    assert.equal(sent[2].method, "POST");
    assert.ok(sent[2].url.pathname.endsWith("/messages/msg/trash"));
    responses.set("send", () => { throw new Error("offline"); });
    await assert.rejects(approve(name, args), /Do not retry/);
    assert.equal(sent.length, 4);
  });
});

test("Gmail trash does not grant sending, access and selected content are rechecked after approval", async () => {
  await changesFixture(async ({ approve, call, sent, files, grant }) => {
    const name = "gmail_write";
    grant("gmailDelete");
    await assert.rejects(call(name, { action: "draft", to: "a@example.test", subject: "Hello", body: "Hey" }), /does not have access/);
    const trash = { action: "trash", message_id: "abc" };
    files.set("abc", { id: "abc", labelIds: ["INBOX"], historyId: "1" });
    await assert.rejects(approve(name, trash, () => { files.get("abc").historyId = "2"; }), /changed/);
    await assert.rejects(approve(name, trash, () => {}, false), { name: "AbortError", message: "Stopped by the user." });
    assert.equal(sent.length, 0);
  });
});

test("A Gmail send approval is invalid after write access is revoked", async () => {
  await changesFixture(async ({ call, grant, account, save, sent, ctx }) => {
    grant("gmailWrite");
    const result = call("gmail_write", { action: "send", to: "a@example.test", subject: "Example", body: "Do not send" });
    const stopped = assert.rejects(result, /stop|abort/i);
    await sleep(20);
    const [request] = pendingApprovals(ctx.conversationId);
    account.grants[0].services = ["gmail"];
    save();
    assert.throws(() => decideApproval(request.id, request.runId, true), /permissions or file changed/);
    await stopped;
    assert.equal(sent.length, 0);
  });
});

test("Calendar write and delete use separate grants, primary calendar, scoped updates and Google event versions", async () => {
  await changesFixture(async ({ approve, call, sent, responses, files, grant }) => {
    const name = "calendar_write";
    grant("calendarWrite");
    const create = { action: "create", title: "Test", start: "2027-01-02T10:00:00+01:00", end: "2027-01-02T11:00:00+01:00" };
    const remove = { action: "delete", event_id: "evt" };
    await assert.rejects(call(name, remove), /does not have access/);
    await assert.rejects(call(name, { ...create, end: create.start }), /later end/);
    await approve(name, create);
    assert.equal(sent[0].url.pathname, "/calendar/v3/calendars/primary/events");
    assert.equal(JSON.parse(sent[0].body).start.dateTime, create.start);
    files.set("evt", { id: "evt", summary: "Test", organizer: { self: true }, etag: '"1234"', attendees: [{ email: "guest@example.test" }] });
    const update = { action: "update", event_id: "evt", title: "New" };
    await approve(name, update, preview => assert.deepEqual(preview.notify_guests, ["guest@example.test"]));
    assert.equal(sent[1].method, "PATCH");
    assert.equal(sent[1].headers["if-match"], '"1234"');
    assert.deepEqual(JSON.parse(sent[1].body), { summary: "New" });
    grant("calendarDelete");
    responses.set("evt", () => new Response(null, { status: 412 }));
    await assert.rejects(approve(name, remove), /event changed/);
    responses.set("evt", () => new Response(null, { status: 204 }));
    await approve(name, remove);
    assert.equal(sent[3].method, "DELETE");
    assert.equal(sent[3].headers["if-match"], '"1234"');
    assert.equal(sent[3].url.searchParams.get("sendUpdates"), "all");
    files.get("evt").organizer.self = false;
    await assert.rejects(call(name, remove), /organize/);
    assert.equal(sent.length, 4);
  });
});

test("Drive older private files require explicit opt-in, native Docs use batchUpdate and Trash is a separate soft-delete grant", async () => {
  await changesFixture(async ({ approve, call, sent, responses, files, grant }) => {
    const name = "drive_write";
    const file = { id: "old", name: "old.txt", version: "3", mimeType: "text/plain", ownedByMe: true, shared: false, trashed: false };
    files.set("old", file);
    const update = { action: "update_file", file_id: "old", content: "replacement" };
    const trash = { action: "trash", file_id: "old" };
    await assert.rejects(call(name, update), /created by Relay/);
    grant("driveEdit");
    await assert.rejects(call(name, trash), /does not have access/);
    responses.set("old", () => Response.json({ ...file, version: "4" }));
    await approve(name, update, preview => assert.equal(preview.name, "old.txt"));
    assert.equal(sent[0].method, "PATCH");
    assert.equal(Buffer.from(sent[0].body).toString(), "replacement");
    files.set("doc", { ...file, id: "doc", mimeType: "application/vnd.google-apps.document" });
    responses.set("doc:batchUpdate", () => Response.json({ documentId: "doc", replies: [{ replaceAllText: { occurrencesChanged: 2 } }] }));
    const doc = await approve(name, { action: "replace_text", file_id: "doc", find: "word", content: "new" });
    assert.equal(doc.result.data.replacements, 2);
    assert.equal(sent[1].url.href, "https://docs.googleapis.com/v1/documents/doc:batchUpdate");
    grant("driveDelete");
    await assert.rejects(approve(name, trash, () => { file.version = "5"; }), /changed/);
    responses.set("old", () => Response.json({ ...file, trashed: true }));
    await approve(name, trash);
    assert.equal(sent[2].method, "PATCH");
    assert.deepEqual(JSON.parse(sent[2].body), { trashed: true });
    file.ownedByMe = false;
    await assert.rejects(call(name, trash), /private file/);
    await assert.rejects(call(name, { ...trash, file_id: "../other" }), /valid Drive/);
    assert.equal(sent.length, 3);
  });
});
