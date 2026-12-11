// The session panel beside the chat (app/SessionPanel.tsx) and the folder menu under the message box
// (app/WorkspacePicker.tsx): what they show is computed here, from what the Team view and the file review read.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { contextUsage, planProgress, sessionFiles, sessionTeam, writingRuns } from "../lib/client/sessionPanel.ts";
import { teamActivityPresentation } from "../lib/client/teamActivityPresentation.ts";
import { closeDb, createConversation, db, finishRun, recentRunWorkspaces } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { recentWorkspaceRoots, setWorkspaceRoot, workspaceRoot } from "../lib/tools/workspace.ts";
import { GET } from "../app/api/workspace/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

test("the context line says how full the window was, and nothing before a request measured it", () => {
  assert.equal(contextUsage(null), null);
  assert.equal(contextUsage({ estimatedTokens: 10, limit: 0 }), null);
  assert.deepEqual(contextUsage({ estimatedTokens: 10_700, limit: 32_768 }), { label: "≈ 11k of 33k tokens", percent: 33 });
  assert.deepEqual(contextUsage({ estimatedTokens: 15_000, limit: 1_000_000 }), { label: "≈ 15k of 1M tokens", percent: 2 });
  assert.deepEqual(contextUsage({ estimatedTokens: 640, limit: 800 }), { label: "≈ 640 of 800 tokens", percent: 80 });
  assert.equal(contextUsage({ estimatedTokens: 5000, limit: 4000 }).percent, 100, "an estimate over the window is a full bar, not more");
});

test("the plan line counts the finished steps and names the one in progress", () => {
  assert.equal(planProgress([]), null);
  const plan = [{ step: "Run the tests", status: "completed" }, { step: "Read the docs", status: "in_progress" }, { step: "Write notes", status: "pending" }];
  assert.deepEqual(planProgress(plan), { label: "1 of 3 steps done", current: "Read the docs" });
  assert.deepEqual(planProgress(plan.map(step => ({ ...step, status: "completed" }))), { label: "3 of 3 steps done", current: null });
});

const run = (id, botId, more = {}) => ({ id, runId: id, conversationId: `chat:${id}`, bot: { id: botId, name: botId, avatar: "X", color: "#999999" },
  role: "Consultation", task: `Task ${id}`, state: "working", status: "Responding", detail: "", started: 1, ended: null, lastSignal: 1, lastEvidence: null, ...more });
function snapshot(workers) {
  return { runId: "root", title: "Task", running: true, checkedAt: 100, started: 0, ended: null, phase: "work", phaseStatus: "Work in progress", limited: false,
    nodes: [run("root", "spark", { role: "Orchestrator" }), ...workers],
    edges: workers.filter(node => node.state !== "source").map(node => ({ id: `assign:${node.id}`, from: "root", to: node.id, kind: "assignment", label: "Assigned task" })) };
}

test("the files of a task are asked of its own run and of the teammates that may write, not of those that only read", () => {
  assert.deepEqual(writingRuns(null, "root"), [{ runId: "root" }]);
  const team = snapshot([run("reader", "elon", { work: "read" }), run("tester", "picaso", { work: "commands" }), run("coder", "picaso", { work: "code" }),
    run("writer", "mia", { work: "files" }), run("older", "einstein"), run("history", "elon", { state: "source", runId: null })]);
  assert.deepEqual(writingRuns(team, "root"), [{ runId: "root" }, { runId: "coder", author: "picaso" }, { runId: "writer", author: "mia" }]);
  assert.equal(writingRuns(snapshot(Array.from({ length: 9 }, (_, index) => run(`w${index}`, "mia", { work: "files" }))), "root").length, 6, "a bounded number of requests");
});

test("the file list has one row per file, the latest change of each, and leaves out a change that failed or was undone", () => {
  const change = (id, path, kind, createdAt, more = {}) => ({ id, path, root: "C:/work", kind, createdAt, state: "completed", undoneAt: null, ...more });
  const { files, more } = sessionFiles([
    { runId: "root", changes: [change("c1", "notes.md", "created", 10), change("c2", "notes.md", "modified", 30), change("c3", "old.txt", "deleted", 20),
      change("c4", "failed.txt", "created", 40, { state: "failed" }), change("c5", "undone.txt", "created", 50, { undoneAt: 60 })] },
    { runId: "coder", author: "Picaso", changes: [change("c6", "src/app.py", "modified", 25)] },
  ]);
  assert.equal(more, 0);
  assert.deepEqual(files, [
    { path: "notes.md", root: "C:/work", changeId: "c2", runId: "root", label: "Edited" },
    { path: "src/app.py", root: "C:/work", changeId: "c6", runId: "coder", label: "Edited", author: "Picaso" },
    { path: "old.txt", root: "C:/work", changeId: "c3", runId: "root", label: "Deleted" },
  ]);
  const many = sessionFiles([{ runId: "root", changes: Array.from({ length: 15 }, (_, index) => change(`m${index}`, `file-${index}.txt`, "created", index)) }]);
  assert.deepEqual([many.files.length, many.more, many.files[0].path], [12, 3, "file-14.txt"], "the newest twelve, and how many more");
  assert.deepEqual(sessionFiles([]), { files: [], more: 0 });
});

test("the team of the panel is the count on the owner's card and one line per teammate, the ones that need the user first", () => {
  assert.deepEqual(sessionTeam(null), { summary: null, mates: [], more: 0 });
  const alone = sessionTeam(teamActivityPresentation(snapshot([])));
  assert.deepEqual([alone.summary, alone.mates.length], [null, 0], "a task without teammates has no count and no line");
  const team = sessionTeam(teamActivityPresentation(snapshot([
    run("done", "elon", { state: "completed", status: "Run completed", ended: 5 }), run("busy", "picaso", { status: "Running a command" }),
    run("asks", "einstein", { state: "attention", status: "Waiting for your approval" }),
    run("history", "mia", { state: "source", runId: null, started: null }),
  ])));
  assert.equal(team.summary, "3 subagents · 1 working · 1 waiting for approval · 1 done");
  assert.deepEqual(team.mates.map(mate => [mate.bot.id, mate.status]),
    [["einstein", "Waiting for your approval"], ["picaso", "Running a command"], ["elon", "Run completed"]], "a retrieved source is not a teammate");
  const crowd = sessionTeam(teamActivityPresentation(snapshot(Array.from({ length: 8 }, (_, index) => run(`w${index}`, `bot${index}`)))));
  assert.deepEqual([crowd.mates.length, crowd.more], [5, 3]);
});

// The folder menu offers the folders recent tasks worked in. Nothing is stored for it: it reads the runs.
test("recent folders are those of the latest runs that still exist, the newest first, without the current one", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const folder = name => { const path = join(temp.path, name); mkdirSync(path, { recursive: true }); return path; };
  const current = folder("current"), first = folder("first"), second = folder("second"), gone = folder("gone");
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: current, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  setWorkspaceRoot(current);
  assert.deepEqual(recentWorkspaceRoots(), [], "no run yet, nothing to offer");
  let clock = 1000;
  const used = path => {
    const entry = beginRun(createConversation("Fixture").id, path, "test", "fixture");
    finishRun(entry.run.id, "completed"); entry.dispose();
    // Runs of one test start within a millisecond; the order is what is tested, so their start is set.
    db().prepare("UPDATE runs SET started=? WHERE id=?").run(clock += 1000, entry.run.id);
  };
  [first, current, gone, second, first].forEach(used);
  assert.deepEqual(recentRunWorkspaces(10), [first, second, gone, current], "each folder once, by its latest run");
  rmSync(gone, { recursive: true, force: true });
  assert.deepEqual(recentWorkspaceRoots(), [first, second], "a folder that is gone and the current one are not offered");
  assert.deepEqual(recentWorkspaceRoots(1), [first]);

  const body = await (await GET(new Request("http://localhost/api/workspace?recent=1"))).json();
  assert.equal(body.root, workspaceRoot());
  assert.deepEqual(body.recent, [first, second]);
  assert.equal("recent" in await (await GET(new Request("http://localhost/api/workspace"))).json(), false, "the plain summary is as it was");
});
