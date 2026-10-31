import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, db, getSetting } from "../lib/db.ts";
import { getBot } from "../lib/bots.ts";
import { renderChatMarkdown } from "../lib/chatExport.ts";
import { exportObsidian, saveObsidianVault } from "../lib/obsidian.ts";
import { GET } from "../app/api/conversations/[id]/export/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path });
  return temp.path;
}
const download = id => GET(new Request(`http://localhost/api/conversations/${id}/export`), { params: Promise.resolve({ id }) });

test("chat downloads work without an Obsidian vault and omit private payloads and known secrets", async () => {
  setup();
  const secret = "chat-export-fixture-secret-123456789"; process.env.CHAT_EXPORT_TEST_KEY = secret;
  const chat = createConversation(`Shared notes ${secret}`);
  const user = addMessage(chat.id, "user", `Review this document. Pasted key: ${secret}`);
  addAttachment(user.id, { name: "notes.md", mime: "text/markdown", kind: "document", text: "PRIVATE ATTACHMENT CONTENT", data: "PRIVATE ATTACHMENT DATA", workspace_path: "PRIVATE FILE PATH" });
  const assistant = addMessage(chat.id, "assistant", "Here is the result.", {
    reasoning: "PRIVATE REASONING", toolCalls: '[{"id":"call","function":{"name":"run_command","arguments":"PRIVATE ARGUMENTS"}}]',
    botSnapshot: JSON.stringify({ id: "mia", name: "Mia", instructions: "PRIVATE BOT INSTRUCTIONS" }),
  });
  db().prepare("UPDATE messages SET runtime_note=? WHERE id=?").run("PRIVATE RUNTIME NOTE", assistant.id);
  addMessage(chat.id, "tool", "PRIVATE TOOL PAYLOAD", { detail: "PRIVATE TOOL DETAIL", name: "run_command", state: "done" });
  addMessage(chat.id, "assistant", "PRIVATE REJECTED ANSWER", { state: "rejected" });
  assert.equal(getSetting("obsidian.vault"), null);
  const response = await download(chat.id), markdown = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="chat-${chat.id}.md"`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(markdown, /## You ·/); assert.match(markdown, /## Mia ·/);
  assert.match(markdown, /Here is the result\./); assert.match(markdown, /Attachments \(names only\): notes\.md/);
  assert.match(markdown, /Pasted key: \[redacted\]/);
  assert.ok(!markdown.includes("PRIVATE")); assert.ok(!markdown.includes(secret));
  assert.equal(getSetting("obsidian.vault"), null, "downloading does not configure a vault");
});

test("chat export preserves historical speakers across handoffs and supports old or deleted bots", () => {
  setup();
  const chat = createConversation("Team results", "coder");
  addMessage(chat.id, "assistant", "First speaker", { botSnapshot: JSON.stringify({ id: "spark", name: "Spark at the time" }) });
  addMessage(chat.id, "assistant", "Second speaker", { botSnapshot: JSON.stringify({ id: "mia", name: "Mia" }) });
  addMessage(chat.id, "assistant", "Legacy identity", { botSnapshot: JSON.stringify({ id: "reviewer" }) });
  addMessage(chat.id, "assistant", "Old message", { botSnapshot: "invalid legacy snapshot" });
  addMessage(chat.id, "assistant", "Removed speaker", { botSnapshot: JSON.stringify({ id: "deleted-bot" }) });
  const markdown = renderChatMarkdown(chat);
  assert.match(markdown, /## Spark at the time ·/); assert.match(markdown, /## Mia ·/);
  assert.ok(markdown.includes(`## ${getBot("reviewer").name} ·`));
  assert.ok(markdown.includes(`## ${getBot("coder").name} ·`));
  assert.match(markdown, /## Assistant ·/);
  assert.ok(markdown.indexOf("First speaker") < markdown.indexOf("Second speaker"));
});

test("attachment-only messages export their names and empty chats remain valid Markdown", async () => {
  setup();
  const chat = createConversation("Attachments"), user = addMessage(chat.id, "user", "");
  addAttachment(user.id, { name: "reference.png", mime: "image/png", kind: "image", text: "", data: "PRIVATE PIXELS" });
  addMessage(chat.id, "assistant", "", { reasoning: "PRIVATE THINKING ONLY" });
  const markdown = await (await download(chat.id)).text();
  assert.match(markdown, /## You ·/); assert.match(markdown, /reference\.png/);
  assert.ok(!markdown.includes("PRIVATE")); assert.equal((markdown.match(/^## /gm) ?? []).length, 1);
  const empty = await download(createConversation("Empty chat").id);
  assert.equal(empty.status, 200); assert.match(await empty.text(), /# Empty chat/);
});

test("explicit Obsidian chat export keeps vault snapshots and uses the same safe transcript", () => {
  const root = setup(), chat = createConversation("Review notes");
  addMessage(chat.id, "assistant", "Reviewed by Mia.", { botSnapshot: JSON.stringify({ id: "mia", name: "Mia" }), reasoning: "PRIVATE REASONING" });
  assert.throws(() => exportObsidian({ kind: "chat", conversationId: chat.id }), /Choose your vault/);
  const vault = join(root, "vault"); mkdirSync(vault); saveObsidianVault(vault);
  const first = exportObsidian({ kind: "chat", conversationId: chat.id });
  const saved = readFileSync(join(vault, first.path), "utf8");
  const created = JSON.parse(/^created: (.+)$/m.exec(saved)[1]);
  assert.equal(saved, renderChatMarkdown(chat, { created }));
  assert.match(first.path, /^Agents\/Spark\/Chats\//);
  assert.match(exportObsidian({ kind: "chat", conversationId: chat.id }).path, /\(2\)\.md$/);
});

test("chat download reports missing and oversized chats as errors instead of empty files", async () => {
  setup();
  const missing = await download("does-not-exist");
  assert.equal(missing.status, 404); assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.match((await missing.json()).error, /No such chat/);
  const chat = createConversation("Large chat"); addMessage(chat.id, "assistant", "x".repeat(32 * 1024 * 1024));
  const large = await download(chat.id);
  assert.equal(large.status, 413); assert.equal(large.headers.get("content-disposition"), null);
  assert.match((await large.json()).error, /32 MiB/);
});
