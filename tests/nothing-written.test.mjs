// A run whose every write failed does not end as completed (filesNeverWritten in lib/review/artifactVerification.ts,
// nothingWritten in lib/harness/completion.ts). Seen on 2026-12-25 with Qwen3-4B: fifteen refused writes of three new
// files, "Here are the three files", and a completed run.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
/** One run over a scripted model: each step is a list of calls or an answer; the last step repeats. */
async function run(steps, prepare = () => {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let step = 0; const bodies = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Files" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    bodies.push(body); const now = steps[Math.min(step++, steps.length - 1)];
    return reply(response, typeof now === "string" ? { content: now } : { calls: now });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  prepare(temp.path);
  const conversation = createConversation("Files", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Write one.txt with the text 1 and two.txt with the text 2.", { runId: entry.run.id });
  const outcome = await executeRun(entry, () => {}, { maxRounds: 8 });
  return { root: temp.path, outcome, notes: listMessages(conversation.id).map(row => row.runtime_note ?? "").filter(note => /^TASK NOT FINISHED/.test(note)) };
}
const write = (path, content, expected_hash) => ({ name: "write_file", args: { path, content, expected_hash } });
const refused = [write("one.txt", "1", "last_read"), write("two.txt", "2", "last_read")], claim = "I wrote one.txt and two.txt.";

test("an answer after nothing but failed writes is sent back, and the run completes once the files are there", async () => {
  const { root, outcome, notes } = await run([refused, claim, [write("one.txt", "1", ""), write("two.txt", "2", "")], claim]);
  assert.equal(outcome.run.status, "completed"); assert.equal(readFileSync(join(root, "two.txt"), "utf8"), "2");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /No file was written: every write of this run failed, and one\.txt, two\.txt do not exist\./);
});

test("a run that goes on claiming files it never wrote ends for the user to look at", async () => {
  const { root, outcome } = await run([refused, claim]);
  assert.equal(outcome.run.status, "needs_review"); assert.equal(existsSync(join(root, "one.txt")), false);
  assert.match(outcome.run.error, /No file was written: every write of this run failed/);
});

test("one write that went through, or a failed edit of a file that is there, is no such run", async () => {
  const other = await run([refused, [write("three.txt", "3", "")], "I used three.txt instead."]);
  assert.equal(other.outcome.run.status, "completed"); assert.equal(other.notes.length, 0);
  const edit = await run([[{ name: "edit_file", args: { path: "kept.txt", old_text: "absent", new_text: "new" } }], "Nothing had to change."], root => writeFileSync(join(root, "kept.txt"), "kept\n"));
  assert.equal(edit.outcome.run.status, "completed"); assert.equal(edit.notes.length, 0);
});
