import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, insertRun, saveMemory } from "../lib/db.ts";
import { archiveIfLarge, withHandle } from "../lib/observations.ts";
import { executeTool } from "../lib/tools.ts";
import { writeWorkspaceFile } from "../lib/workspace.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  const conversation = createConversation("Repeat read");
  const runId = "run-repeat";
  insertRun({ id: runId, conversation_id: conversation.id, status: "running", workspace: temp.path, endpoint: "test", model: "m", started: Date.now() });
  return { root: temp.path, context: { conversationId: conversation.id, workspace: temp.path, runId } };
}

/** What the loop does after a tool returns: the result is stored as this run's tool message. */
const store = (context, outcome, name = "read_file") =>
  addMessage(context.conversationId, "tool", JSON.stringify(outcome.result), { toolCallId: `c${Math.random()}`, name, runId: context.runId });

test("reading the same unchanged file twice in a run returns a pointer, not the bytes again", async () => {
  // Observed: four identical reads of a 174 KB file in one run, each archived as its own observation
  // and sent in full until a compaction step packed it.
  const { root, context } = setup();
  writeWorkspaceFile("big.txt", "line one\nline two\nline three\n", root);

  const first = await executeTool("read_file", { path: "big.txt" }, context);
  assert.match(first.result.content, /line two/);
  store(context, first);

  const second = await executeTool("read_file", { path: "big.txt" }, context);
  assert.equal(second.result.unchanged, true);
  assert.equal(second.result.content, undefined, "the bytes are not sent a second time");
  assert.equal(second.result.sha256, first.result.sha256);
  assert.match(second.result.note, /already read this file in this run/);
  assert.match(second.detail, /unchanged since your earlier read/);
});

test("a file that changed between the reads is read again in full", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("notes.md", "before", root);
  store(context, await executeTool("read_file", { path: "notes.md" }, context));
  writeWorkspaceFile("notes.md", "after", root);
  const again = await executeTool("read_file", { path: "notes.md" }, context);
  assert.equal(again.result.content, "after");
  assert.equal(again.result.unchanged, undefined);
});

test("a different range of the same file is a different read", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("long.txt", Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n"), root);
  store(context, await executeTool("read_file", { path: "long.txt", start_line: 1, max_lines: 10 }, context));
  const later = await executeTool("read_file", { path: "long.txt", start_line: 20, max_lines: 10 }, context);
  assert.equal(later.result.unchanged, undefined);
  assert.match(later.result.content, /line 20/);
});

test("a short first page cannot suppress a longer range or a full-file read", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("index.html", Array.from({ length: 150 }, (_, index) => `line ${index + 1}`).join("\n"), root);
  store(context, await executeTool("read_file", { path: "index.html", max_lines: 10 }, context));
  for (const args of [{ path: "index.html", max_lines: 120 }, { path: "index.html" }]) {
    const next = await executeTool("read_file", args, context);
    assert.equal(next.result.unchanged, undefined);
    assert.match(next.result.content, /line 120/);
  }
  store(context, await executeTool("read_file", { path: "index.html" }, context));
  const covered = await executeTool("read_file", { path: "index.html", max_lines: 120 }, context);
  assert.equal(covered.result.unchanged, true, "a genuine covering read still avoids resending identical evidence");
});

test("compaction cannot leave an unchanged pointer to omitted evidence without a recoverable archive", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("small.txt", "original small file", root);
  const row = store(context, await executeTool("read_file", { path: "small.txt" }, context));
  saveMemory(context.conversationId, "Earlier details omitted.", [row.id]);
  assert.equal((await executeTool("read_file", { path: "small.txt" }, context)).result.content, "original small file");

  writeWorkspaceFile("large.txt", "A line of original evidence.\n".repeat(600), root);
  const first = await executeTool("read_file", { path: "large.txt" }, context);
  const original = JSON.stringify(first.result), archived = archiveIfLarge(context.conversationId, "read_file", original, 1);
  assert.ok(archived.handle);
  const saved = addMessage(context.conversationId, "tool", withHandle(original, archived.handle), { name: "read_file", runId: context.runId });
  saveMemory(context.conversationId, "Earlier details omitted.", [row.id, saved.id]);
  const again = await executeTool("read_file", { path: "large.txt" }, context);
  assert.equal(again.result.unchanged, true);
  assert.ok(again.result.note.includes(archived.handle), "an omitted large read is still reachable by its exact archive handle");
});

test("another run's read does not suppress this run's", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("shared.txt", "shared", root);
  store(context, await executeTool("read_file", { path: "shared.txt" }, context));
  // A conversation holds one run at a time, so the other run belongs to another chat.
  const elsewhere = createConversation("Another chat");
  insertRun({ id: "run-other", conversation_id: elsewhere.id, status: "running", workspace: root, endpoint: "test", model: "m", started: Date.now() });
  const fresh = await executeTool("read_file", { path: "shared.txt" }, { ...context, conversationId: elsewhere.id, runId: "run-other" });
  assert.equal(fresh.result.content, "shared", "a run builds its own context and cannot point into another's");
});
