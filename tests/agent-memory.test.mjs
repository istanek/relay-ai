import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { closeDb, createConversation, getConversation, renameConversation, addMessage, updateMessage, listRuns, finishRun, deleteConversation } from "../lib/storage/db.ts";
import { agentDocument, saveAgentDocument, agentSnapshot, putAgentMemory, listAgentMemories, forgetAgentMemory, searchSessions, recordAgentJournal, removeJournalFiles } from "../lib/memory/agentMemory.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { EVIDENCE_BUDGET } from "../lib/review/typesafe.ts";
import { splitHandle } from "../lib/prompt/observations.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { POST as saveProfile } from "../app/api/agent-memory/route.ts";
import { GET as getSettings, POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const saveSettings = async request => settingsRoutePost(await withSettingsRevision(request));
import { search, searchReady } from "../lib/tools/search.ts";
import { connectionSettings } from "../lib/models/connections.ts";
import { onlyPartialReview, runHasOnlyPartialReview } from "../lib/review/reviewPresentation.ts";
import { jevAnswers, fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";

const originalEnv = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(async () => {
  closeDb(); globalThis.fetch = originalFetch;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  return temp.path;
}
const request = body => new Request("http://localhost/api/agent-memory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("partial-review presentation never hides genuine concerns, uncertainty or failed checks", () => {
  const review = { status: "uncertain", coverage: "excerpted", probabilities: { addresses_request: .98, unsupported_completion: .02, criterion_1: .97 } };
  const run = { status: "needs_review", receipt: JSON.stringify({ semanticReview: review, verification: { passed: true } }) };
  assert.equal(onlyPartialReview(review), true); assert.equal(runHasOnlyPartialReview(run), true);
  for (const change of [{ status: "concern" }, { status: "unavailable" }, { coverage: "complete" }, { probabilities: { addresses_request: .5, unsupported_completion: .1 } }, { probabilities: {} }]) assert.equal(onlyPartialReview({ ...review, ...change }), false);
  assert.equal(runHasOnlyPartialReview({ ...run, receipt: JSON.stringify({ semanticReview: review, verification: { passed: false } }) }), false);
  assert.equal(runHasOnlyPartialReview({ ...run, status: "failed" }), false);
  assert.equal(runHasOnlyPartialReview({ ...run, status: "completed" }), true, "A partial review now completes the run; runs stored as needs_review before read the same.");
});

test("automatic chat titles also work after partial Jev review and cannot overwrite a manual rename", async () => {
  const root = setup();
  // Larger than the reviewer is ever shown, so the review is genuinely one made on excerpts (lib/review/typesafe.ts).
  writeFileSync(join(root, "evidence.txt"), "Evidence ".repeat(Math.ceil(EVIDENCE_BUDGET / 9) + 2000));
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, {}, "jev-test"))));
  cleanups.push(() => jev.close()); Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-only", TYPESAFE_BASE_URL: jev.url });
  let manuallyRename = "";
  const fake = await fakeProvider((body, response) => {
    if (!body.stream) {
      if (manuallyRename) renameConversation(manuallyRename, "My own title");
      return response.end(JSON.stringify({ choices: [{ message: { content: "Reading source evidence" } }] }));
    }
    if (!body.messages.some(message => message.role === "tool" && message.name === "read_file")) return reply(response, { calls: [{ name: "read_file", args: { path: "evidence.txt" } }] });
    // Follow actual bounded source pages so the accumulated evidence still
    // exceeds Jev's evidence budget; one giant-line fragment no longer does.
    const last = body.messages.filter(message => message.role === "tool" && message.name === "read_file").at(-1);
    const value = JSON.parse(splitHandle(last.content).content);
    if (value.next) return reply(response, { calls: [{ name: "read_file", args: value.next }] });
    return reply(response, { content: "I read evidence.txt." });
  }); cleanups.push(() => fake.close()); process.env.LLM_TEST_URL = fake.url;
  const send = async id => (await chat(request({ conversationId: id, endpoint: "test", model: "test-model", message: { content: "Read the source file." } }))).text();
  const first = createConversation("New chat"); await send(first.id);
  assert.equal(getConversation(first.id).title, "Reading source evidence");
  const run = listRuns(first.id)[0]; assert.equal(run.status, "completed", "Favorable judgments on excerpts complete the run as not verified"); assert.equal(runHasOnlyPartialReview(run), true);
  const second = createConversation("New chat"); manuallyRename = second.id; await send(second.id);
  assert.equal(getConversation(second.id).title, "My own title");
});
function recordedRun(root, title, text) {
  const conv = createConversation(title), entry = beginRun(conv.id, root, "test", "test-model");
  const message = addMessage(conv.id, "user", text, { runId: entry.run.id });
  finishRun(entry.run.id, "completed"); entry.dispose();
  return { conv, run: entry.run, message };
}

test("identity and scoped memory survive restart, retain provenance and reject stale edits", async () => {
  const root = setup(), doc = agentDocument("SOUL.md");
  saveAgentDocument("SOUL.md", "# Spark\nSpeak Czech and explain decisions briefly.", doc.sha256);
  assert.throws(() => saveAgentDocument("SOUL.md", "stale edit", doc.sha256), /changed/);
  const { conv } = recordedRun(root, "Project", "Remember that we use pnpm.");
  // Agent writes belong to a live attempt, never the archived completed run.
  const active = beginRun(conv.id, root, "test", "unused");
  const message = addMessage(conv.id, "user", "Remember that we use pnpm.", { runId: active.run.id });
  cleanups.push(() => active.dispose());
  const ctx = { workspace: root, conversationId: conv.id, runId: active.run.id };
  await executeTool("memory", { action: "remember", scope: "workspace", key: "Package manager", value: "This project uses pnpm." }, ctx);
  putAgentMemory({ scope: "global", key: "Language", value: "Prefer Czech." }, root);
  putAgentMemory({ scope: "workspace", key: "Other project", value: "Hidden workspace fact." }, join(root, "other"));
  closeDb();
  const snapshot = agentSnapshot(root), notes = listAgentMemories(root);
  assert.match(snapshot.identity, /Speak Czech/); assert.match(snapshot.memory, /pnpm/); assert.match(snapshot.memory, /Prefer Czech/);
  assert.ok(!snapshot.memory.includes("Hidden workspace fact")); assert.equal(notes.length, 2);
  const note = notes.find(item => item.key === "Package manager");
  assert.equal(note.author, "agent"); assert.equal(note.source_conversation_id, conv.id); assert.equal(note.source_message_id, message.id);
  await assert.rejects(executeTool("memory", { action: "remember", scope: "workspace", key: note.key, value: "Now npm." }, ctx), /already exists/);
  const updated = putAgentMemory({ scope: "workspace", key: note.key, value: "Now npm.", expectedUpdated: note.updated }, root);
  assert.throws(() => forgetAgentMemory(updated.id, root, note.updated), /changed/);
  forgetAgentMemory(updated.id, root, updated.updated);
  assert.ok(!readFileSync(join(root, "agent/MEMORY.md"), "utf8").includes("Now npm."));
  assert.equal(agentDocument("SOUL.md").content, "# Spark\nSpeak Czech and explain decisions briefly.");
  finishRun(active.run.id, "completed"); active.dispose();
});

test("history indexes updates and deletions, scopes individual runs and retrieves full originals in pages", () => {
  const root = setup(), first = recordedRun(root, "First project", "Začátek " + "long text ".repeat(650) + " zirconium ending");
  const other = recordedRun(join(root, "other"), "Other project", "zirconium private");
  assert.equal(searchSessions({ query: "zirconium" }).matches.length, 2);
  assert.equal(searchSessions({ query: "zirconium", workspace: root }).matches[0].id, first.message.id);
  assert.equal(searchSessions({ messageId: other.message.id, workspace: root }).matches.length, 0);
  const part1 = searchSessions({ messageId: first.message.id }), part2 = searchSessions({ messageId: first.message.id, offset: part1.nextOffset });
  assert.equal(part1.matches[0].content + part2.matches[0].content, first.message.content); assert.equal(part2.nextOffset, null);
  updateMessage(other.message.id, "changed content"); assert.equal(searchSessions({ query: "zirconium" }).matches.length, 1);
  deleteConversation(first.conv.id); assert.equal(searchSessions({ query: "zirconium" }).matches.length, 0);
  assert.equal(searchSessions({ query: '" OR * )' }).matches.length, 0);
});

test("agent can update About you with stale-write protection, secret checks and no access to SOUL", async () => {
  const root = setup(), conv = createConversation("User profile"), ctx = { workspace: root, conversationId: conv.id };
  const soul = agentDocument("SOUL.md");
  const read = await executeTool("user_profile", { action: "read" }, ctx);
  assert.equal(read.result.document.name, "USER.md");
  const content = "# About the user\n\nName: Jana.\nPrefers concise Czech explanations.\n";
  const update = await executeTool("user_profile", { action: "update", content, expected_hash: read.result.document.sha256 }, ctx);
  assert.equal(update.result.saved, true); assert.equal(readFileSync(join(root, "agent/USER.md"), "utf8"), content);
  await assert.rejects(executeTool("user_profile", { action: "update", content: "stale overwrite", expected_hash: read.result.document.sha256 }, ctx), /changed/);
  await assert.rejects(executeTool("user_profile", { action: "update", content: "missing hash" }, ctx), /expected_hash/);
  await assert.rejects(executeTool("user_profile", { action: "update", name: "SOUL.md", content, expected_hash: update.result.document.sha256 }, ctx), /unknown/);
  await assert.rejects(executeTool("user_profile", { action: "update", content: "API_KEY=credential-that-must-not-be-saved", expected_hash: update.result.document.sha256 }, ctx), /credentials/);
  await assert.rejects(executeTool("user_profile", { action: "update", content: "x".repeat(6001), expected_hash: update.result.document.sha256 }, ctx), /allowed length/);
  assert.equal(agentDocument("USER.md").content, content); assert.equal(agentDocument("SOUL.md").sha256, soul.sha256);
  closeDb(); assert.match(agentSnapshot(join(root, "another-workspace")).identity, /Name: Jana/);
});

test("profile interview saves an answer through model tool calls and makes it available in a new chat", async () => {
  const root = setup();
  const fake = await fakeProvider((body, response) => {
    const question = body.messages.findLast(message => message.role === "user")?.content || "";
    if (question === "Get to know me.") return reply(response, { content: "What should I call you?" });
    if (question === "Do you remember me?") {
      assert.ok(body.messages.some(message => message.role === "system" && message.content.includes("Call the user Jana.")));
      return reply(response, { content: "Hello Jana." });
    }
    const previous = body.messages.findLast(message => message.role === "tool" && message.name === "user_profile");
    if (!previous) return reply(response, { calls: [{ name: "user_profile", args: { action: "read" } }] });
    const saved = JSON.parse(previous.content);
    if (!saved.saved) return reply(response, { calls: [{ name: "user_profile", args: { action: "update", expected_hash: saved.document.sha256, content: saved.document.content + "\nCall the user Jana.\n" } }] });
    return reply(response, { content: "Saved your name in About you." });
  }); cleanups.push(() => fake.close()); process.env.LLM_TEST_URL = fake.url;
  const conv = createConversation("Getting acquainted");
  const send = async (id, content) => (await chat(request({ conversationId: id, endpoint: "test", model: "test-model", message: { content } }))).text();
  assert.match(await send(conv.id, "Get to know me."), /What should I call you/);
  assert.equal(agentDocument("USER.md").content, "# About the user\n");
  assert.match(await send(conv.id, "Call me Jana and save that in About you."), /Saved your name/);
  assert.match(readFileSync(join(root, "agent/USER.md"), "utf8"), /Call the user Jana/);
  const another = createConversation("New chat"); assert.match(await send(another.id, "Do you remember me?"), /Hello Jana/);
});

test("profile mutations enforce origin and credential checks, while memory remains bounded", async () => {
  const root = setup(); process.env.TEST_API_KEY = "test-sensitive-key-value";
  const foreign = new Request(request({ action: "remember", scope: "global", key: "test", value: "test" }), { headers: { origin: "https://foreign.example", "content-type": "application/json" } });
  assert.equal((await saveProfile(foreign)).status, 403);
  assert.equal((await saveProfile(request({ action: "document", name: "../outside", content: "bad" }))).status, 400);
  assert.throws(() => putAgentMemory({ scope: "global", key: "credentials", value: process.env.TEST_API_KEY }, root), /credentials/);
  for (let i = 0; i < 20; i++) putAgentMemory({ scope: "workspace", key: `Note ${i}`, value: "x".repeat(799) }, root);
  const memory = agentSnapshot(root).memory, line = memory.split("\n").find(value => value.startsWith('{"notes":'));
  assert.ok(JSON.parse(line).notes.length < 16); assert.ok(line.length < 4000);
});

test("completed chats automatically journal and inject saved identity and notes into a new conversation", async () => {
  const root = setup();
  const fake = await fakeProvider((_body, response) => reply(response, { content: "A journalled answer." })); cleanups.push(() => fake.close());
  process.env.LLM_TEST_URL = fake.url;
  const doc = agentDocument("SOUL.md"); saveAgentDocument("SOUL.md", "# Spark\nUse concise Czech.", doc.sha256);
  putAgentMemory({ scope: "global", key: "Preference", value: "Remember the violet notebook." }, root);
  const conv = createConversation("Journal test");
  const response = await chat(request({ conversationId: conv.id, endpoint: "test", model: "test-model", message: { content: "Hello again." } }));
  await response.text();
  const run = listRuns(conv.id)[0], path = join(root, "agent/history", `${run.id}.md`);
  assert.equal(run.status, "completed"); assert.ok(existsSync(path));
  assert.match(readFileSync(path, "utf8"), /A journalled answer/);
  const prompt = JSON.stringify(fake.requests[0].messages);
  assert.match(prompt, /Use concise Czech/); assert.match(prompt, /violet notebook/);
  assert.equal(fake.requests.filter(body => body.stream).length, 1, "journalling must not add model requests");
  assert.match(agentSnapshot(root).memory, /Journal|Run/);
  recordAgentJournal(run.id); removeJournalFiles(conv.id); deleteConversation(conv.id);
  assert.ok(!existsSync(path)); assert.ok(!agentSnapshot(root).memory.includes(run.id));
});

test("Google search maps Serper organic results, sends only the query and handles errors without leaking keys", async () => {
  setup(); process.env.SEARCH_PROVIDER = "google"; delete process.env.SEARCH_SERPER_KEY;
  assert.equal(searchReady(), false); await assert.rejects(search("sample"), /Serper API key/);
  process.env.SEARCH_SERPER_KEY = "fake-serper-secret"; assert.equal(searchReady(), true);
  let captured;
  globalThis.fetch = async (url, init) => { captured = { url, ...init }; return Response.json({ organic: [
    { title: "Source", link: "https://example.com/page", snippet: "Search evidence" }, { title: "Unsafe", link: "javascript:alert(1)" }, { title: "Second", link: "https://example.com/other" }
  ] }); };
  assert.deepEqual(await search("Czech research", 1), [{ title: "Source", url: "https://example.com/page", snippet: "Search evidence" }]);
  assert.equal(captured.url, "https://google.serper.dev/search"); assert.equal(captured.method, "POST"); assert.equal(captured.headers["X-API-KEY"], "fake-serper-secret");
  assert.deepEqual(JSON.parse(captured.body), { q: "Czech research", num: 1 }); assert.equal(captured.redirect, "error");
  for (const status of [401, 429, 500]) {
    globalThis.fetch = async () => new Response("fake-serper-secret must not escape", { status });
    await assert.rejects(search("sample"), error => /key|quota|500/.test(error.message) && !error.message.includes("fake-serper-secret"));
  }
  const abort = new AbortController(); abort.abort();
  globalThis.fetch = async (_url, init) => { init.signal.throwIfAborted(); };
  await assert.rejects(search("sample", 2, abort.signal), { name: "AbortError" });
});

test("Google settings persist, preserve and remove a server-only key", async () => {
  const root = setup(), initial = await (await getSettings()).json();
  const save = connections => saveSettings(request({ ...initial.settings, connections }));
  const connections = { ...initial.connections, searchProvider: "google", serperApiKey: "fake-new-serper-secret" };
  assert.equal((await save(connections)).status, 200);
  assert.ok(readFileSync(join(root, "config.env"), "utf8").includes("SEARCH_SERPER_KEY=fake-new-serper-secret"));
  assert.equal(connectionSettings().serperKeyConfigured, true);
  assert.ok(!JSON.stringify(await (await getSettings()).json()).includes("fake-new-serper-secret"));
  assert.equal((await save(connectionSettings())).status, 200); assert.equal(process.env.SEARCH_SERPER_KEY, "fake-new-serper-secret");
  assert.equal((await save({ ...connectionSettings(), removeSerperKey: true })).status, 400);
  assert.equal((await save({ ...connectionSettings(), searchProvider: "duckduckgo", removeSerperKey: true })).status, 200);
  assert.equal(connectionSettings().serperKeyConfigured, false);
});

test("direct Google API uses cx, handles empty results and reports the free-tier quota without exposing request URLs", async () => {
  setup(); Object.assign(process.env, { SEARCH_PROVIDER: "google-cse", SEARCH_GOOGLE_KEY: "fake-google-secret", SEARCH_GOOGLE_CX: "engine:demo" });
  assert.equal(searchReady(), true);
  globalThis.fetch = async (url, init) => {
    assert.equal(url.origin, "https://customsearch.googleapis.com"); assert.equal(url.searchParams.get("key"), "fake-google-secret");
    assert.equal(url.searchParams.get("cx"), "engine:demo"); assert.equal(url.searchParams.get("q"), "architecture");
    assert.equal(url.searchParams.get("num"), "10"); assert.equal(init.redirect, "error");
    return Response.json({ items: [{ title: "Google result", link: "https://example.com/source", snippet: "Excerpt" }] });
  };
  assert.equal((await search("architecture", 10))[0].snippet, "Excerpt");
  globalThis.fetch = async () => Response.json({ searchInformation: { totalResults: "0" } });
  assert.deepEqual(await search("no results"), []);
  globalThis.fetch = async () => Response.json({ error: { message: "fake-google-secret", errors: [{ reason: "dailyLimitExceeded" }] } }, { status: 403 });
  await assert.rejects(search("sample"), error => /quota/.test(error.message) && !error.message.includes("fake-google-secret"));
  globalThis.fetch = async url => { throw new Error(String(url)); };
  await assert.rejects(search("sample"), error => /connection/.test(error.message) && !error.message.includes("fake-google-secret"));
});

test("direct Google settings require an engine ID and keep their key private", async () => {
  setup(); const initial = await (await getSettings()).json();
  const payload = { ...initial.settings, connections: { ...initial.connections, searchProvider: "google-cse", googleApiKey: "fake-google-secret", googleSearchEngineId: "" } };
  assert.equal((await saveSettings(request(payload))).status, 400);
  payload.connections.googleSearchEngineId = "engine:demo";
  assert.equal((await saveSettings(request(payload))).status, 200);
  const saved = await (await getSettings()).json();
  assert.equal(saved.connections.googleKeyConfigured, true); assert.equal(saved.connections.googleSearchEngineId, "engine:demo");
  assert.ok(!JSON.stringify(saved).includes("fake-google-secret"));
  assert.equal((await saveSettings(request({ ...saved.settings, connections: { ...saved.connections, searchProvider: "duckduckgo", removeGoogleKey: true } }))).status, 200);
  assert.equal(connectionSettings().googleKeyConfigured, false);
});

test("a chat's notes can be found by the chat, and forgotten with it", async () => {
  const { conversationMemories, forgetConversationMemories, listAgentMemories, putAgentMemory } = await import("../lib/memory/agentMemory.ts");
  const { createConversation, deleteConversation, closeDb } = await import("../lib/storage/db.ts");
  const { tempWorkspace } = await import("./helpers.mjs");
  const temp = tempWorkspace();
  const before = { ...process.env };
  try {
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent") });
    const taught = createConversation("Taught something", "spark");
    const other = createConversation("Taught something else", "spark");
    putAgentMemory({ scope: "global", key: "deploy-host", value: "builds run on the ARM box" }, temp.path, { conversationId: taught.id });
    putAgentMemory({ scope: "global", key: "review-rule", value: "two approvals" }, temp.path, { conversationId: taught.id });
    putAgentMemory({ scope: "global", key: "unrelated", value: "kept" }, temp.path, { conversationId: other.id });

    assert.deepEqual(conversationMemories([taught.id]).map(row => row.key).sort(), ["deploy-host", "review-rule"]);
    assert.deepEqual(conversationMemories([]).length, 0);

    // Deleting without forgetting leaves them, which is the behaviour that surprised somebody: the link goes, the
    // note stays, and the bot quotes it back.
    deleteConversation(other.id);
    assert.equal(listAgentMemories(temp.path, "", "spark").some(row => row.key === "unrelated"), true);
    assert.deepEqual(conversationMemories([other.id]), [], "and it can no longer be found by its chat");

    assert.equal(forgetConversationMemories([taught.id]), 2);
    const left = listAgentMemories(temp.path, "", "spark").map(row => row.key);
    assert.deepEqual(left.sort(), ["unrelated"], "only what that chat taught is gone");
    assert.equal(forgetConversationMemories([taught.id]), 0, "and asking again removes nothing");
  } finally {
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    temp.cleanup();
  }
});
