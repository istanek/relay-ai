import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { getBot } from "../lib/team/bots.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { wholeFileWrites } from "../lib/tools/fileChanges.ts";
import { REPEATED_WRITE_FROM, repeatedWriteHint } from "../lib/tools/repeatedWrites.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

// The owner's trial of 2026-12-11: two writers wrote one file whole 32 and 24 times to bring it down to a length.
// From the third whole write of a file in a run, the result says so; the write itself is never refused.
const initial = { ...process.env }, entries = [], directories = [];
afterEach(() => {
  for (const entry of entries.splice(0).reverse()) { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); }
  closeDb();
  for (const directory of directories.splice(0)) directory.cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function fixture() {
  const temp = tempWorkspace(); directories.push(temp);
  useProvider("http://127.0.0.1:1/v1");
  const root = join(temp.path, "workspace"); mkdirSync(root);
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "profile.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: root });
  const conversation = createConversation("Repeated writes");
  const begin = () => {
    const entry = beginRun(conversation.id, root, "test", "test"); entries.push(entry);
    return { entry, context: { conversationId: conversation.id, runId: entry.run.id, workspace: root } };
  };
  const end = entry => { finishRun(entry.run.id, "completed"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); entries.splice(entries.indexOf(entry), 1); };
  return { root, conversation, begin, end };
}
const write = (context, path, content) => executeTool("write_file", { path, content }, context);

test("the hint starts at the third whole write and says nothing before it", () => {
  assert.equal(REPEATED_WRITE_FROM, 3);
  assert.equal(repeatedWriteHint(1, "notes.md", true), undefined);
  assert.equal(repeatedWriteHint(2, "notes.md", true), undefined);
  assert.equal(repeatedWriteHint(3, "notes.md", true),
    "This run has now written the whole of notes.md 3 times, and every such write sends the complete file again. "
    + "For a further change, use edit_file with the exact text to replace. "
    + "If this file already meets the task, leave it as it is: go on to what remains of the task, or give your answer.");
  // A run that is not offered edit_file is not sent to it: a call to a tool a request does not offer is dropped.
  const without = repeatedWriteHint(32, "docs/notes.md", false);
  assert.match(without, /written the whole of docs\/notes\.md 32 times/);
  assert.doesNotMatch(without, /edit_file/);
  assert.match(without, /Write it again only for a change the task still needs\./);
});

test("the third whole write of a file in a run carries the hint, and the file is written all the same", async () => {
  const f = fixture(), { context } = f.begin();
  const first = await write(context, "notes.md", "one\n"), second = await write(context, "notes.md", "one two\n");
  for (const outcome of [first, second]) {
    assert.equal("hint" in outcome.result, false);
    assert.match(outcome.detail, /^(Created|Replaced) notes\.md; readback verified$/);
  }
  const third = await write(context, "notes.md", "one two three\n");
  assert.equal(third.result.hint, repeatedWriteHint(3, "notes.md", true));
  assert.equal(third.detail, "Replaced notes.md; readback verified; whole write 3 of this file in this run");
  assert.equal(third.result.verified, true); assert.equal(third.result.replaced, true);
  assert.equal(readFileSync(join(f.root, "notes.md"), "utf8"), "one two three\n", "the write is never refused");
  const fourth = await write(context, "notes.md", "one two three four\n");
  assert.match(fourth.result.hint, /4 times/);
  assert.equal(readFileSync(join(f.root, "notes.md"), "utf8"), "one two three four\n");
});

test("only completed whole writes of the same file in the same run count", async () => {
  const f = fixture(), first = f.begin();
  await write(first.context, "a.md", "1\n"); await write(first.context, "a.md", "2\n");
  // An edit is the step the hint asks for, and a refused write changed nothing: neither is a whole write.
  const edited = await executeTool("edit_file", { path: "a.md", old_text: "2", new_text: "3" }, first.context);
  assert.equal("hint" in edited.result, false);
  await assert.rejects(executeTool("write_file", { path: "a.md", content: "stale\n", expected_hash: "0".repeat(64) }, first.context));
  assert.equal(readFileSync(join(f.root, "a.md"), "utf8"), "3\n");
  // Another file of the same run starts its own count.
  const other = await write(first.context, "b.md", "1\n");
  assert.equal("hint" in other.result, false); assert.equal(wholeFileWrites(other.result.changeId), 1);
  const third = await write(first.context, "a.md", "4\n");
  assert.equal(wholeFileWrites(third.result.changeId), 3); assert.match(third.result.hint, /whole of a\.md 3 times/);
  f.end(first.entry);
  // The next run of the same chat has written nothing yet.
  const second = f.begin(), again = await write(second.context, "a.md", "5\n");
  assert.equal(wholeFileWrites(again.result.changeId), 1); assert.equal("hint" in again.result, false);
});

test("a bot without edit_file is told to write again only for a needed change", async () => {
  const f = fixture(), { context } = f.begin();
  const bot = { ...getBot("spark"), tools: ["read_file", "write_file"] };
  for (const text of ["1\n", "2\n"]) await write({ ...context, bot }, "a.md", text);
  const third = await write({ ...context, bot }, "a.md", "3\n");
  assert.equal(third.result.hint, repeatedWriteHint(3, "a.md", false));
  assert.doesNotMatch(third.result.hint, /edit_file/);
});
