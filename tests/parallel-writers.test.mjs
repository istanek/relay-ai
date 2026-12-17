// Teammates with files of their own work at the same time (the owner's word, 2026-12-11). Three reviewers, each asked
// to write its own file, had worked one after another: 19 minutes, then 16, and the third never started. A teammate
// that writes files writes only the ones assigned to it and no two teammates of a batch share a file, so each write
// reserves its one file. A teammate that runs commands still has the folder to itself.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { delegateTasks, workspaceTurns } from "../lib/team/delegation.ts";
import { acquireWorkspaceWriter, releaseWorkspaceWriter, WorkspaceBusyError } from "../lib/tools/toolOperations.ts";
import { getBot } from "../lib/team/bots.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
async function setup(handler = (_body, response) => reply(response, { content: "unused" })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const run = title => {
    const conversation = createConversation(title), entry = beginRun(conversation.id, temp.path, "test", "test-model");
    addMessage(conversation.id, "user", "Review the project with the team.", { runId: entry.run.id });
    cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
    return { conversation, entry };
  };
  const owner = run("Owner");
  return { temp, provider, run, entry: owner.entry,
    context: { conversationId: owner.conversation.id, runId: owner.entry.run.id, workspace: temp.path, signal: owner.entry.controller.signal, bot: getBot("spark") } };
}

test("the order of a batch: file writers together, a command worker alone, readers never wait", async () => {
  const log = [], settled = promise => { let done = false; promise.then(() => { done = true; }); return () => done; };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const turn = workspaceTurns();
  const a = turn("files"), b = turn("files"), reader = turn("read"), command = turn("commands"), c = turn("files"), second = turn("commands");
  const started = { a: settled(a.start), b: settled(b.start), reader: settled(reader.start), command: settled(command.start), c: settled(c.start), second: settled(second.start) };
  const state = () => Object.fromEntries(Object.entries(started).map(([name, done]) => [name, done()]));
  await tick(); log.push(state());
  assert.deepEqual(log.at(-1), { a: true, b: true, reader: true, command: false, c: false, second: false }, "both file writers and the reader start at once");
  a.finish(); await tick();
  assert.equal(state().command, false, "the command worker waits for every file writer before it");
  b.finish(); await tick();
  assert.deepEqual(state(), { a: true, b: true, reader: true, command: true, c: false, second: false }, "then it has the folder; those after it wait");
  command.finish(); await tick();
  assert.deepEqual([state().c, state().second], [true, false], "a file writer after it starts; the next command worker waits for that one too");
  c.finish(); await tick();
  assert.equal(state().second, true);
  reader.finish(); second.finish();
});

test("a write reserves its one file: two teammates' files do not exclude each other, the whole folder and a file do", async () => {
  const s = await setup();
  const first = s.run("First teammate").entry.run.id, second = s.run("Second teammate").entry.run.id, other = s.run("Another chat").entry.run.id;
  const file = name => join(s.temp.path, "reviews", name);
  const scope = acquireWorkspaceWriter(first, s.temp.path, file("first.md"));
  assert.equal(acquireWorkspaceWriter(second, s.temp.path, file("second.md")), scope, "both operations are recorded under the workspace");
  assert.throws(() => acquireWorkspaceWriter(second, s.temp.path, file("first.md")), WorkspaceBusyError, "one file has one writer at a time");
  assert.throws(() => acquireWorkspaceWriter(second, s.temp.path, file("FIRST.md")), WorkspaceBusyError, "by any spelling");
  assert.throws(() => acquireWorkspaceWriter(other, s.temp.path), WorkspaceBusyError, "a run that wants the whole folder waits for both");
  assert.equal(releaseWorkspaceWriter(first), true);
  assert.throws(() => acquireWorkspaceWriter(other, s.temp.path), WorkspaceBusyError, "and still for the second");
  assert.equal(releaseWorkspaceWriter(second), true);
  assert.equal(acquireWorkspaceWriter(other, s.temp.path), scope);
  assert.throws(() => acquireWorkspaceWriter(first, s.temp.path, file("first.md")), WorkspaceBusyError, "a teammate's file waits for the run that holds the folder");
  assert.equal(releaseWorkspaceWriter(other), true);
  assert.throws(() => acquireWorkspaceWriter(first, s.temp.path, join(s.temp.path, "..", "outside.md")), /not inside the workspace/);
  assert.equal(acquireWorkspaceWriter(first, s.temp.path, file("first.md")), scope, "the refused reservation left nothing behind");
  releaseWorkspaceWriter(first);
});

// One file is one reservation by any spelling of its name, on every system (2026-12-18). Until then the name was
// lower-cased on Windows only, and the case above asked the other systems for an error with an empty message, which a
// reservation that succeeds cannot give: it failed on every system but Windows. A Mac's usual file system does not tell
// "first.md" from "FIRST.md" either, nor a composed "é" from a decomposed one, so there two teammates of two chats
// could hold one file. The other systems' rule runs here by saying which platform this is.
test("one file is one reservation by any spelling of its name, whatever the platform", async () => {
  const s = await setup();
  const first = s.run("First teammate").entry.run.id, second = s.run("Second teammate").entry.run.id;
  const actual = Object.getOwnPropertyDescriptor(process, "platform");
  cleanups.push(() => Object.defineProperty(process, "platform", actual));
  const same = [["reviews/first.md", "reviews/FIRST.md"], ["reviews/first.md", "Reviews/First.md"], ["reviews/first.md", "./reviews/first.md"],
    ["reviews/first.md", "reviews/../reviews/first.md"], ["résumé.md", "résumé.md"], ["Straße.md", "STRASSE.md"],
    // Either separator is one on Windows; elsewhere a backslash is a character of the name.
    ...(sep === "\\" ? [["reviews/first.md", "reviews\\first.md"]] : [])];
  for (const platform of ["win32", "darwin", "linux"]) {
    Object.defineProperty(process, "platform", { ...actual, value: platform });
    for (const [held, asked] of same) {
      acquireWorkspaceWriter(first, s.temp.path, join(s.temp.path, held));
      assert.throws(() => acquireWorkspaceWriter(second, s.temp.path, join(s.temp.path, asked)), WorkspaceBusyError, `${platform}: ${asked} is ${held}`);
      assert.equal(releaseWorkspaceWriter(first), true);
    }
    // Another name is another file, and a refused reservation left nothing behind.
    acquireWorkspaceWriter(first, s.temp.path, join(s.temp.path, "reviews/first.md"));
    acquireWorkspaceWriter(second, s.temp.path, join(s.temp.path, "reviews/first.txt"));
    assert.deepEqual([releaseWorkspaceWriter(first), releaseWorkspaceWriter(second)], [true, true]);
  }
});

/** A model for teammates: each writes the file its task names, the one whose task says "slow" after a pause. */
function writers(seen, pause = 350) {
  return (body, response) => {
    // A file writer is known by the file its instruction names, not by the task's words: a teammate that starts after
    // others have finished also reads what they were asked.
    const text = JSON.stringify(body.messages), offered = (body.tools ?? []).some(tool => tool.function.name === "run_command");
    const task = /Produce these files: reviews\/(one|two|three)\.md/.exec(text)?.[1] ?? (offered && text.includes("Task two") ? "two" : "");
    if (!task) return reply(response, { content: "unused" });
    const returned = body.messages.some(message => message.role === "tool");
    seen.push(`${task}${returned ? ":after" : ":first"}`);
    const answer = () => {
      if (returned) return reply(response, { content: `Task ${task} is done.` });
      if ((body.tools ?? []).some(tool => tool.function.name === "run_command")) {
        return reply(response, { calls: [{ name: "run_command", args: { command: process.platform === "win32" ? "Write-Output checked" : "echo checked", outputs: [] } }] });
      }
      return reply(response, { calls: [{ name: "write_file", args: { path: `reviews/${task}.md`, content: `Review ${task}.` } }] });
    };
    if (text.includes("slow") && !returned) return void setTimeout(answer, pause);
    return answer();
  };
}
const review = (task, more = {}) => ({ title: `Review ${task}`, prompt: `Task ${task}: write your review${more.slow ? ", slow" : ""}.`, outputs: [`reviews/${task}.md`] });

test("teammates with files of their own work at the same time, and each writes its own", async () => {
  const seen = [], s = await setup(writers(seen));
  const workers = await delegateTasks([review("one", { slow: true }), review("two"), review("three")], s.context);
  assert.deepEqual(workers.map(worker => worker.status), ["completed", "completed", "completed"], JSON.stringify(workers.map(worker => worker.error)));
  for (const task of ["one", "two", "three"]) assert.equal(readFileSync(join(s.temp.path, "reviews", `${task}.md`), "utf8"), `Review ${task}.`);
  assert.deepEqual(workers.map(worker => worker.outputs), ["one", "two", "three"].map(task => [{ path: `reviews/${task}.md`, created: true }]));
  // Every teammate has asked its model before any of them has written its file: none waited for another to finish.
  // One after another, as it was, this would read one:first one:after two:first two:after three:first three:after.
  assert.deepEqual(seen.slice(0, 3).sort(), ["one:first", "three:first", "two:first"], seen.join(" "));
  assert.equal(seen.length, 6, seen.join(" "));
});

test("a teammate that runs commands still waits for the file writers before it, and one after it waits for it", async () => {
  const seen = [], s = await setup(writers(seen));
  const workers = await delegateTasks([review("one", { slow: true }),
    { bot_id: "coder", title: "Run the check", prompt: "Task two: run the check, slow.", commands: true }, review("three")], s.context);
  assert.deepEqual(workers.map(worker => worker.status), ["completed", "completed", "completed"], JSON.stringify(workers.map(worker => worker.error)));
  assert.deepEqual(seen, ["one:first", "one:after", "two:first", "two:after", "three:first", "three:after"],
    "the command worker starts when the writer before it has finished, and the writer after it when the command worker has");
  assert.equal(existsSync(join(s.temp.path, "reviews", "three.md")), true);
});
