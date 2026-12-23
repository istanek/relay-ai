import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { changedFile as changed, commandFiles as named, sameFolder, steersCommands, storedFiles } from "../lib/tools/taskCommands.ts";
import { resolveInside } from "../lib/tools/workspace.ts";
import { closeDb, createConversation, db, finishRun } from "../lib/storage/db.ts";
import { ALLOWED_TASK_COMMANDS, allowTaskCommand, allowedTaskCommands, forgetTaskCommands, holdTaskCommands, releaseTaskCommands,
  scheduledTaskOf, taskCommandHold } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { createTask, changeTask } from "../lib/team/scheduledTasks.ts";

/**
 * What is kept with a command the user allowed a scheduled task (lib/tools/taskCommands.ts) and where it is stored
 * (lib/storage/db.ts). The rule that reads them is tested in tests/task-allowed-commands.test.mjs.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function workspace(files = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(temp.path, path, ".."), { recursive: true }); writeFileSync(join(temp.path, path), text); }
  return temp.path;
}
/** A workspace with the app's own storage in it, and the connection the tasks below are made for. */
function stored() {
  const root = workspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: root, SPARK_AGENT_HOME: join(root, "agent"), SPARK_CHAT_CONFIG_FILE: join(root, "config.env") });
  return root;
}
const commandFiles = (command, root) => named(command, root, resolveInside);
const changedFile = (files, root, ...since) => changed(files, root, resolveInside, ...since);
const sha = text => createHash("sha256").update(text).digest("hex");
const paths = files => files.map(file => file.path).sort();

test("a command's files are the places in the workspace that it names, each with its fingerprint or none", () => {
  const root = workspace({ "scripts/report.mjs": "console.log(1)", "data/in.csv": "a,b", "notes.txt": "n" });
  const files = commandFiles("node scripts/report.mjs --in=data/in.csv --verbose", root);
  assert.deepEqual(files.find(file => file.path === "scripts/report.mjs"), { path: "scripts/report.mjs", sha256: sha("console.log(1)") });
  assert.equal(files.find(file => file.path === "data/in.csv").sha256, sha("a,b"), "what follows an equals sign is a name of its own");
  assert.equal(files.find(file => file.path === "node").sha256, null, "a word that names no file is kept as no file there");
  assert.ok(!paths(files).includes("notes.txt"), "a file the command does not name is not its file");
  assert.equal(commandFiles("node scripts/report.mjs; node scripts/report.mjs", root).filter(file => file.path === "scripts/report.mjs").length, 1);
});

test("quoted words, shell signs and a path given another way all name the same file", () => {
  const root = workspace({ "my scripts/run.ps1": "Write-Output 1", "tools/x.py": "print(1)", "a.mjs": "1", "b.mjs": "2" });
  assert.ok(paths(commandFiles("powershell -File \"my scripts/run.ps1\"", root)).includes("my scripts/run.ps1"), "a quoted path with a space");
  assert.ok(paths(commandFiles("bash -c 'python tools/x.py --fast'", root)).includes("tools/x.py"), "a path inside a quoted command");
  assert.deepEqual(paths(commandFiles("(node a.mjs)&&{node b.mjs}|tee out.log", root)).filter(path => path.endsWith(".mjs")), ["a.mjs", "b.mjs"]);
  assert.ok(paths(commandFiles(`node ${join(root, "a.mjs")}`, root)).includes("a.mjs"), "an absolute path below the workspace");
  // A backslash and a drive letter are a path's signs only on Windows; elsewhere they are letters of a file's name.
  const windows = process.platform === "win32";
  assert.ok(paths(commandFiles(windows ? "node .\\tools\\..\\a.mjs" : "node ./tools/../a.mjs", root)).includes("a.mjs"), "a path that goes around");
  assert.deepEqual(commandFiles(`node ../outside.mjs ${windows ? "C:\\Windows\\win.ini " : ""}/etc/passwd *.mjs`, root).map(file => file.path).filter(path => /outside|win\.ini|passwd|\*/.test(path)), [],
    "a place outside the workspace and a wildcard are not kept");
});

test("a command waits again when a file it names is no longer that file, and the reason names the file", () => {
  const root = workspace({ "scripts/report.mjs": "console.log(1)" });
  const files = commandFiles("node scripts/report.mjs out.txt", root);
  assert.equal(changedFile(files, root), null, "nothing changed");
  writeFileSync(join(root, "unrelated.mjs"), "x");
  assert.equal(changedFile(files, root), null, "a file it does not name changes nothing");
  writeFileSync(join(root, "scripts/report.mjs"), "console.log(2)");
  assert.equal(changedFile(files, root), "scripts/report.mjs is not the file it was when you allowed this command");
  assert.equal(changedFile(files, root, "when this card was raised"), "scripts/report.mjs is not the file it was when this card was raised");
  writeFileSync(join(root, "scripts/report.mjs"), "console.log(1)");
  assert.equal(changedFile(files, root), null, "the same bytes are the same file");
  writeFileSync(join(root, "out.txt"), "report");
  assert.equal(changedFile(files, root), "out.txt was not there when you allowed this command", "a named place that was empty counts too");
  rmSync(join(root, "out.txt")); rmSync(join(root, "scripts/report.mjs"));
  assert.equal(changedFile(files, root), "scripts/report.mjs is no longer there");
});

test("a command that names too many places or a file too large to read cannot be allowed", () => {
  const root = workspace();
  const many = Array.from({ length: 41 }, (_, index) => `f${index}.txt`).join(" ");
  assert.throws(() => commandFiles(`type ${many}`, root), /names more than 40 places/);
  assert.equal(commandFiles(`type ${many.split(" ").slice(0, 39).join(" ")}`, root).length, 40);
});

test("a stored list that cannot be read never matches, so its command waits", () => {
  const root = workspace();
  assert.deepEqual(storedFiles(JSON.stringify([{ path: "a.mjs", sha256: null }])), [{ path: "a.mjs", sha256: null }]);
  for (const broken of ["", "{", "{}", "[1]", JSON.stringify([{ path: 1, sha256: null }])]) {
    assert.notEqual(changedFile(storedFiles(broken), root), null, `stored as ${JSON.stringify(broken)}`);
  }
});

test("files that decide what a command runs without being scripts, and two spellings of one folder", () => {
  for (const path of [".git/config", "site\\.git\\hooks\\pre-push", ".npmrc", "web/.npmrc", ".env", ".env.local", "package-lock.json", "yarn.lock",
    "pnpm-lock.yaml", "requirements.txt", "requirements-dev.txt", "pyproject.toml", "setup.cfg", "Pipfile", "Pipfile.lock", "poetry.lock", ".gitmodules", ".yarnrc.yml"]) {
    assert.equal(steersCommands(path), true, path);
  }
  for (const path of ["report.md", "data/table.csv", "notes.txt", "state.json", "my.git/readme.md", "docs/requirements.md", "environment.txt"]) {
    assert.equal(steersCommands(path), false, path);
  }
  const root = workspace();
  assert.equal(sameFolder(root, join(root, "sub", "..")), true);
  assert.equal(sameFolder(root, join(root, "sub")), false);
  if (process.platform === "win32") assert.equal(sameFolder(root.toUpperCase(), root.toLowerCase()), true);
});

test("the list is stored with its task: allowed again it takes new fingerprints, and it goes with the task", () => {
  const root = stored();
  const task = createTask({ name: "Nightly", prompt: "Report.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60, bot_id: "spark" });
  const other = createTask({ name: "Other", prompt: "Report.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60, bot_id: "spark" });
  assert.equal(ALLOWED_TASK_COMMANDS, 40);
  allowTaskCommand(task, root, "node a.mjs", "[]", 1);
  allowTaskCommand(task, root, "node b.mjs", "[]", 2);
  allowTaskCommand(task, root, "node a.mjs", "[{\"path\":\"a.mjs\",\"sha256\":null}]", 3);
  const rows = allowedTaskCommands(task.id);
  assert.deepEqual(rows.map(row => [row.command, row.files, row.created, row.bot_id, row.workspace]),
    [["node b.mjs", "[]", 2, "spark", root], ["node a.mjs", "[{\"path\":\"a.mjs\",\"sha256\":null}]", 3, "spark", root]]);
  assert.deepEqual(allowedTaskCommands(other.id), [], "another task has its own list");
  assert.equal(forgetTaskCommands(task.id, "no-such-id"), 0);
  assert.equal(forgetTaskCommands(other.id, rows[0].id), 0, "a command is removed only from its own task");
  assert.equal(forgetTaskCommands(task.id, rows[0].id), 1);
  assert.deepEqual(allowedTaskCommands(task.id).map(row => row.command), ["node a.mjs"]);

  // Allowed in one moment, as from one schedule card: the order they were written in, not that of their random ids.
  const many = Array.from({ length: 30 }, (_, index) => `echo ${index}`);
  for (const command of many) allowTaskCommand(other, root, command, "[]", 5);
  assert.deepEqual(allowedTaskCommands(other.id).map(row => row.command), many);
  assert.equal(forgetTaskCommands(other.id), 30);

  assert.equal(taskCommandHold(task.id), undefined);
  holdTaskCommands(task.id, "scripts/helper.mjs", "run-1", 10);
  holdTaskCommands(task.id, "scripts/later.mjs", "run-2", 20);
  assert.deepEqual({ ...taskCommandHold(task.id) }, { path: "scripts/helper.mjs", run_id: "run-1", at: 10 }, "the first write is the one on record");
  assert.equal(releaseTaskCommands(task.id), 1); assert.equal(taskCommandHold(task.id), undefined);

  holdTaskCommands(task.id, "x.mjs", "run-3", 30);
  changeTask(task.id, "delete");
  assert.deepEqual(allowedTaskCommands(task.id), []); assert.equal(taskCommandHold(task.id), undefined, "a deleted task takes both with it");
  assert.equal(forgetTaskCommands(other.id), 0);
});

test("the task of a run: the one whose schedule started it, or the one its worker belongs to", () => {
  const root = stored();
  const task = createTask({ name: "Nightly", prompt: "Report.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60, bot_id: "spark" });
  const begin = () => { const chat = createConversation("Run", "spark"), entry = beginRun(chat.id, root, "test", "test-model");
    cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); }); return entry.run.id; };
  const scheduled = begin(), worker = begin(), person = begin();
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, scheduled);
  db().prepare("INSERT INTO delegated_runs (run_id, parent_run_id, title) VALUES (?,?,?)").run(worker, scheduled, "Research");
  assert.deepEqual(scheduledTaskOf(scheduled), { id: task.id, name: "Nightly", bot_id: "spark", workspace: task.workspace, own: true });
  assert.deepEqual(scheduledTaskOf(worker), { id: task.id, name: "Nightly", bot_id: "spark", workspace: task.workspace, own: false });
  assert.equal(scheduledTaskOf(person), undefined, "a run a person started has none");
  assert.equal(scheduledTaskOf("no-such-run"), undefined);
});
