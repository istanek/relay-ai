// A command or a check that needs Node.js or Python where neither the app nor PATH has it is told what to do about
// it (lib/tools/missingRuntime.ts; finding 4 of the report the owner's bot made of the harness, 2026-12-17). Nothing
// is installed and the lookup is as it was: Electron's own Node stays the app's.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, runGuards, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { getBot } from "../lib/team/bots.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { missingRuntime, missingRuntimeGuidance, python3Guidance, runtimeNotSetUp } from "../lib/tools/missingRuntime.ts";
import { planProjectChecks } from "../lib/review/projectChecks.ts";
import { guardWords } from "../lib/review/experienceBook.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const POWERSHELL = name => `${name} : The term '${name}' is not recognized as the name of a cmdlet, function, script file, or operable program. Check the spelling of the name, `
  + "or if a path was included, verify that the path is correct and try again.\nAt line:1 char:1\n    + CategoryInfo          : ObjectNotFound: (" + name
  + ":String) [], CommandNotFoundException\n    + FullyQualifiedErrorId : CommandNotFoundException";

test("the shell's own sentence for a program it could not find names the runtime; any other outcome names none", () => {
  const failed = (stderr, exitCode = 1, stdout = "") => missingRuntime({ exitCode, stderr, stdout });
  for (const name of ["node", "npm", "npx", "npm.cmd", "node.exe"]) assert.equal(failed(POWERSHELL(name)), "node", name);
  for (const name of ["python", "python3", "pip", "pip3"]) assert.equal(failed(POWERSHELL(name)), "python", name);
  assert.equal(failed("'node' is not recognized as an internal or external command,\noperable program or batch file.", 1), "node");
  assert.equal(failed("'python' is not recognized as an internal or external command,\noperable program or batch file.", 9009), "python");
  assert.equal(failed("bash: node: command not found", 127), "node");
  assert.equal(failed("sh: 1: npm: not found", 127), "node");
  assert.equal(failed("/bin/sh: pip: command not found", 127), "python");
  assert.equal(failed("zsh: command not found: pip3", 127), "python");
  assert.equal(failed("", 127, "sh: 1: python3: not found"), "python", "a shell that writes it to the output is read as well");
  assert.equal(failed("Python was not found; run without arguments to install from the Microsoft Store, or disable this shortcut from Settings > Manage App Execution Aliases.", 9009),
    "python", "the Store's stand-in for Python on Windows");

  // A command that ended well found what it needed, whatever it printed; one that was stopped has no exit code.
  assert.equal(failed(POWERSHELL("node"), 0), null);
  assert.equal(missingRuntime({ exitCode: null, stderr: POWERSHELL("node") }), null);
  assert.equal(missingRuntime(null), null);
  assert.equal(missingRuntime({ started: true }), null, "a background command that only started");
  // Another program, or Node itself failing, is an ordinary failure.
  for (const other of [POWERSHELL("nodemon"), POWERSHELL("git"), "bash: nodemon: command not found", "zsh: command not found: nodejs", "sh: 1: pipenv: not found",
    "Error: Cannot find module 'left-pad'\nRequire stack:\n- C:\\work\\index.js", "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal",
    "npm error Missing script: \"test\"", "ModuleNotFoundError: No module named 'pytest'"]) assert.equal(failed(other), null, other);
});

test("what is said: ensure_runtime to a run that has it, the user to one that has not, and an installation where the app prepares none", () => {
  assert.equal(missingRuntimeGuidance("node", true, "win32"), "Node.js is not set up for this app's commands, so the shell could not find it. Call ensure_runtime with runtime "
    + "\"node\": it reuses an installation on this computer or, with approval, installs a verified official one into the app's own folder. run_command finds it afterwards.");
  assert.equal(missingRuntimeGuidance("python", false, "win32"), "Python is not set up for this app's commands, so the shell could not find it. This run has no ensure_runtime "
    + "to prepare it: say in your answer that Python has to be prepared first, which a bot with ensure_runtime does in a chat that is not a coding task.");
  for (const offered of [true, false]) assert.equal(missingRuntimeGuidance("node", offered, "darwin"), "Node.js is not set up for this app's commands, so the shell could "
    + "not find it. The app does not install it on this system: say in your answer that Node.js has to be installed and on PATH before this can run.");
  assert.equal(runtimeNotSetUp("Node.js with npm", "win32"), "Node.js with npm is not set up for this app (the ensure_runtime tool prepares it); nothing was installed.");
  assert.equal(runtimeNotSetUp("Python", "linux"), "Python is not installed on this computer's PATH; nothing was installed.");
  assert.equal(guardWords("missing-runtime:node"), "a command needed Node.js, which is not set up");
  assert.equal(guardWords("missing-runtime:python"), "a command needed Python, which is not set up");
});

/** A run in a workspace on a computer that has no Node.js: none recorded by the app, and none in any folder of PATH,
 * neither the one the app looks in nor the one its commands are started with (lib/security/commandEnvironment.ts). */
function withoutNode(bot) {
  useProvider("http://127.0.0.1:1/v1");
  const workspace = tempWorkspace(); cleanups.push(workspace.cleanup);
  const program = process.platform === "win32" ? "node.exe" : "node";
  process.env.PATH = (process.env.PATH ?? "").split(delimiter).filter(folder => folder && !existsSync(join(folder, program))).join(delimiter);
  const launched = globalThis.__sparkChatLaunchEnvironment;
  globalThis.__sparkChatLaunchEnvironment = Object.freeze({ ...process.env });
  cleanups.push(() => { globalThis.__sparkChatLaunchEnvironment = launched; });
  setSetting("development.node", "");
  const conversation = createConversation("No Node.js here"), entry = beginRun(conversation.id, workspace.path, "test", "test");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  addMessage(conversation.id, "user", "Run the script.", { runId: entry.run.id });
  return { root: workspace.path, ctx: { runId: entry.run.id, conversationId: conversation.id, workspace: workspace.path, ...(bot ? { bot } : {}) } };
}

test("a command that needs Node.js where there is none carries the guidance in its result, and the run counts it", { timeout: 60000 }, async () => {
  const { root, ctx } = withoutNode();
  writeFileSync(join(root, "hello.cjs"), "console.log('hello')\n");
  const failed = (await executeTool("run_command", { command: "node hello.cjs", outputs: [] }, ctx)).result;
  assert.notEqual(failed.exitCode, 0);
  assert.equal(failed.runtimeGuidance, missingRuntimeGuidance("node", true), "the preset bot has ensure_runtime");
  assert.equal(Object.keys(failed)[0], "runtimeGuidance", "said first: a model reads the start of a long result");
  assert.deepEqual(runGuards(ctx.runId).map(row => [row.guard, row.variant, row.hits]), [["missing-runtime", "node", 1]]);
  // A command that does not need it is as it was.
  const fine = (await executeTool("run_command", { command: "echo hello", outputs: [] }, ctx)).result;
  assert.equal(fine.exitCode, 0); assert.equal("runtimeGuidance" in fine, false);
});

test("a run that is not offered ensure_runtime is told to say so, not to call it", { timeout: 60000 }, async () => {
  const { ctx } = withoutNode({ ...getBot(), tools: ["run_command", "read_file"] });
  const failed = (await executeTool("run_command", { command: "npm --version", outputs: [] }, ctx)).result;
  assert.equal(failed.runtimeGuidance, missingRuntimeGuidance("node", false));
  assert.doesNotMatch(process.platform === "win32" ? failed.runtimeGuidance : "", /Call ensure_runtime/);
});

// Terminal-Bench, 2026-12-23 (finding 5): the container had /usr/bin/python3 and no `python`, and the model was told to
// say that Python has to be installed.
test("a command that asks for python where only python3 exists is told the name, not to have Python installed", { timeout: 60000 }, async () => {
  const windows = process.platform === "win32", exe = name => windows ? `${name}.exe` : name;
  const { root, ctx } = withoutNode(), bin = join(root, "tools");
  // The name alone decides: nothing starts this file.
  mkdirSync(bin); writeFileSync(join(bin, exe("python3")), "placeholder");
  const lacks = folder => folder && !["python", "pip"].some(name => existsSync(join(folder, exe(name))));
  process.env.PATH = [bin, ...process.env.PATH.split(delimiter).filter(lacks)].join(delimiter);
  globalThis.__sparkChatLaunchEnvironment = Object.freeze({ ...process.env });
  setSetting("development.python", "");
  const failed = (await executeTool("run_command", { command: "python --version", outputs: [] }, ctx)).result;
  assert.notEqual(failed.exitCode, 0);
  assert.equal(failed.runtimeGuidance, python3Guidance(join(bin, exe("python3"))));
  assert.match(failed.runtimeGuidance, /use `python3` in place of `python`/); assert.doesNotMatch(failed.runtimeGuidance, /has to be installed|ensure_runtime/);
  assert.deepEqual(runGuards(ctx.runId).map(row => [row.guard, row.variant]), [["missing-runtime", "python3"]]);
  assert.equal(guardWords("missing-runtime:python3"), "a command asked for `python` where Python is called `python3`");
});

test("a verification's notes say the same of a script and of a syntax check that had no runtime to run with", () => {
  const { root } = withoutNode();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
  writeFileSync(join(root, "check.cjs"), "require('node:assert/strict').equal(1, 1)\n");
  const notes = planProjectChecks(["check.cjs"], root).notes;
  assert.ok(notes.includes(`. / test: not run — ${runtimeNotSetUp("Node.js with npm")}`), notes.join("\n"));
  assert.ok(notes.includes(`check.cjs: syntax check not run — ${runtimeNotSetUp("Node.js")}`), notes.join("\n"));
});
