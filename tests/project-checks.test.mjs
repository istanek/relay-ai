import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, setSetting } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { verificationIsCurrent } from "../lib/review/artifactVerification.ts";
import { planProjectChecks, runProjectChecks } from "../lib/review/projectChecks.ts";
import { findDevelopmentExecutable, findNpmCli } from "../lib/tools/runtimePaths.ts";
import { verificationForModel } from "../lib/review/verification.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
// A production shell strips Electron's Node-mode flag. Project checks therefore
// need the actual Node distribution, including its npm, just like the app.
const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup(mode = "auto") {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  assert.ok(nodeRuntime, "The native test runner must supply SPARK_TEST_NODE");
  setSetting("development.node", nodeRuntime);
  saveHarnessSettings({ ...harnessSettings(), approvalMode: mode });
  const conv = createConversation("Automatic code checks"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { root: temp.path, entry, conv, ctx: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}
async function created(ctx, path, content) {
  const result = await executeTool("write_file", { path, content, expected_hash: "" }, ctx);
  addMessage(ctx.conversationId, "tool", JSON.stringify(result.result), { name: "write_file", runId: ctx.runId, state: "done" });
}
async function pending(conv) {
  for (let i = 0; i < 100; i++) { const approval = pendingApprovals(conv.id)[0]; if (approval) return approval; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error("No approval requested");
}

test("JavaScript without an agent contract gets a real syntax check without executing its code", async () => {
  const { root, ctx } = setup();
  await created(ctx, "script.mjs", 'import {writeFileSync} from "node:fs"; writeFileSync("must-not-exist", "bad"); const broken = ;');
  await created(ctx, "valid.cjs", 'require("node:fs").writeFileSync("must-not-exist", "bad"); throw new Error("must not execute");');
  const check = (await executeTool("verify_task", {}, ctx)).result;
  assert.equal(check.passed, false);
  const syntax = check.results.find(result => result.check.description === "Syntax only: script.mjs");
  assert.equal(syntax.passed, false); assert.match(syntax.evidence.stderr, /SyntaxError/);
  assert.equal(check.results.find(result => result.check.description === "Syntax only: valid.cjs").passed, true);
  assert.equal(existsSync(join(root, "must-not-exist")), false);
  assert.ok(check.projectChecks.notes.some(note => /untested requested behavior/.test(note)));
  // The provider gets actionable checks, not the receipt's duplicate command / freshness bookkeeping.
  assert.equal(check.projectChecks.configFiles, undefined);
  assert.equal(syntax.evidence.command, undefined);
  const saved = getAgentState(ctx.conversationId).verification;
  assert.ok(saved.projectChecks.configFiles.some(input => input.path === "script.mjs" && input.sha256.length === 64));
  assert.equal(saved.results.find(result => result.check.description === syntax.check.description).evidence.command, syntax.check.target);
});

test("compact verification keeps command failures and termination uncertainty while leaving the receipt intact", () => {
  const raw = { passed: false, checkedAt: 123, contractHash: "hash", artifacts: [],
    results: [{ check: { kind: "command", target: "node test.cjs", description: "Existing test" }, passed: false, detail: "Termination unconfirmed",
      evidence: { command: "node test.cjs", exitCode: null, timedOut: true, cancelled: false, stdout: "partial stdout", stderr: "failure", outputTruncated: true,
        terminationError: "Termination unconfirmed", terminationProof: { empty: false }, ms: 3000, valid: false } }],
    projectChecks: { configFiles: [{ path: "test.cjs", sha256: "x", bytes: 8 }], notes: ["Browser behavior was not checked."] } };
  const before = structuredClone(raw), compact = verificationForModel(raw);
  assert.deepEqual(raw, before);
  assert.deepEqual(compact.results[0].check, raw.results[0].check);
  assert.equal(compact.passed, false);
  assert.equal(compact.results[0].evidence.terminationError, "Termination unconfirmed");
  assert.equal(compact.results[0].evidence.exitCode, null);
  assert.equal(compact.results[0].evidence.timedOut, true);
  assert.equal(compact.results[0].evidence.outputTruncated, true);
  assert.equal(compact.results[0].evidence.valid, false);
  assert.equal(compact.results[0].evidence.stdout, "partial stdout");
  assert.equal(compact.results[0].evidence.stderr, "failure");
  assert.deepEqual(compact.projectChecks.notes, raw.projectChecks.notes);
});

test("existing test, typecheck and build scripts run with bounded commands and no pre/post hooks", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root, ctx } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: {
    typecheck: "node typecheck.cjs", test: "node test.cjs", build: "node build.cjs", pretest: "node forbidden.cjs", posttest: "node forbidden.cjs",
  } }));
  writeFileSync(join(root, "typecheck.cjs"), 'console.log("checked types")');
  writeFileSync(join(root, "test.cjs"), 'if (process.env.CI !== "true") process.exit(9); console.log("existing test passed")');
  writeFileSync(join(root, "build.cjs"), 'console.error("build fixture failed"); process.exit(3)');
  writeFileSync(join(root, "forbidden.cjs"), 'require("node:fs").writeFileSync("hook-ran", "bad")');
  await created(ctx, "main.js", 'module.exports = 42;');
  const check = (await executeTool("verify_task", {}, ctx)).result;
  assert.equal(check.passed, false);
  assert.equal(check.results.find(result => /project test:/.test(result.check.description)).passed, true);
  const build = check.results.find(result => /project build:/.test(result.check.description));
  assert.equal(build.passed, false); assert.notEqual(build.evidence.exitCode, 0);
  assert.match(build.evidence.stderr, /build fixture failed/);
  assert.equal(existsSync(join(root, "hook-ran")), false);
  assert.ok(check.results.filter(result => result.evidence.kind === "project").every(result => /--ignore-scripts/.test(result.check.target)));
});

test("watch, package-install and placeholder scripts are reported as not run without installing anything", () => {
  const { root } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { typecheck: "tsc --watch", test: 'echo "Error: no test specified" && exit 1', build: "npx vite build" } }));
  writeFileSync(join(root, "app.ts"), "export const answer = 42;");
  const plan = planProjectChecks(["app.ts"], root);
  assert.equal(plan.checks.length, 0);
  assert.ok(plan.notes.some(note => /watch\/server/.test(note)));
  assert.ok(plan.notes.some(note => /placeholder/.test(note)));
  assert.ok(plan.notes.some(note => /dependency downloads/.test(note)));
  assert.equal(existsSync(join(root, "node_modules")), false);
});

test("an existing nonwatch test configuration stays eligible and direct script entry bytes are pinned", () => {
  const { root } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node test.cjs --watch=false" } }));
  writeFileSync(join(root, "test.cjs"), "module.exports = true;"); writeFileSync(join(root, "app.js"), "module.exports = 42;");
  const plan = planProjectChecks(["app.js"], root);
  assert.ok(plan.checks.some(item => item.script === "node test.cjs --watch=false"));
  assert.ok(plan.inputs.some(input => input.path === "test.cjs" && input.sha256.length === 64));
});

test("Python syntax parsing uses existing Python and never executes generated code or writes bytecode", async t => {
  const { root, ctx } = setup();
  if (!findDevelopmentExecutable("python")) return t.skip("No existing Python runtime; automatic setup is deliberately not invoked");
  await created(ctx, "script.py", 'from pathlib import Path\nPath("must-not-exist").write_text("bad")\nraise RuntimeError("must not execute")\n');
  const result = (await executeTool("verify_task", {}, ctx)).result;
  assert.equal(result.results.find(check => check.check.description === "Syntax only: script.py").passed, true);
  assert.equal(existsSync(join(root, "must-not-exist")), false); assert.equal(existsSync(join(root, "__pycache__")), false);
});

test("missing dependencies are explicit and never installed by verification", () => {
  const { root } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { typescript: "5" }, scripts: { typecheck: "tsc --noEmit" } }));
  writeFileSync(join(root, "app.ts"), "export const answer = 42;");
  const plan = planProjectChecks(["app.ts"], root);
  assert.equal(plan.checks.length, 0); assert.ok(plan.notes.some(note => /dependencies are missing/.test(note)));
});

test("nearest nested project is selected, while unrelated root scripts and directories stay untouched", () => {
  const { root } = setup(); mkdirSync(join(root, "web"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node unrelated.cjs" } }));
  writeFileSync(join(root, "web", "package.json"), JSON.stringify({ scripts: { test: "node test.cjs" } }));
  writeFileSync(join(root, "web", "main.js"), "export const x = 1;");
  const plan = planProjectChecks(["web/main.js"], root);
  assert.ok(plan.checks.some(item => item.cwd === "web" && item.script === "node test.cjs"));
  assert.ok(!plan.checks.some(item => item.script?.includes("unrelated")));
});

test("Ask shows exact discovered command and script and blocks execution until approval", async () => {
  const { root, ctx, conv, entry } = setup();
  await created(ctx, "main.js", "module.exports = 42;");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const action = executeTool("verify_task", {}, ctx), approval = await pending(conv);
  assert.equal(approval.tool, "verify_task");
  assert.match(approval.args.checks[0].target, /--check/);
  assert.ok(approval.args.projectChecks.inputs.some(input => input.path === "main.js" && input.sha256.length === 64));
  assert.equal(verificationIsCurrent(conv.id, root), false);
  decideApproval(approval.id, entry.run.id, true);
  assert.equal((await action).result.passed, true);
});

test("editing package configuration while an approval waits invalidates it instead of running a new command", async () => {
  const { root, ctx, conv, entry } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node first.cjs" } }));
  writeFileSync(join(root, "first.cjs"), 'require("node:fs").writeFileSync("executed", "bad")');
  await created(ctx, "main.js", "module.exports = 42;");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const action = executeTool("verify_task", {}, ctx), rejection = assert.rejects(action, /Stopped/), approval = await pending(conv);
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node second.cjs" } }));
  assert.throws(() => decideApproval(approval.id, entry.run.id, true), /configuration changed/);
  await rejection; assert.equal(existsSync(join(root, "executed")), false);
});

test("a new nearer package manifest invalidates earlier verification evidence", async () => {
  const { root, ctx, conv } = setup();
  await created(ctx, "main.js", "module.exports = 42;");
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, true);
  assert.equal(verificationIsCurrent(conv.id, root), true);
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node actual-test.cjs" } }));
  assert.equal(verificationIsCurrent(conv.id, root), false);
});

test("a stopped automatic project plan starts no command", async () => {
  const { root } = setup(); writeFileSync(join(root, "main.js"), "module.exports = 42;");
  const plan = planProjectChecks(["main.js"], root), stopped = new AbortController(); stopped.abort(new Error("Stopped fixture"));
  await assert.rejects(runProjectChecks(plan, root, stopped.signal), /Stopped fixture/);
  assert.equal(readFileSync(join(root, "main.js"), "utf8"), "module.exports = 42;");
});

// Owner decision of 2026-12-11. The limit belongs to the automatic check, not to the project: a suite that needs six
// minutes cannot finish in 45 seconds, and nothing the task does changes that. Reported as failed, it blocked a task
// that could neither pass it nor remove it.
test("a project script that reaches the automatic limit is reported as not finished, not as failed", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { typecheck: "node ok.cjs", test: "node slow.cjs" } }));
  writeFileSync(join(root, "ok.cjs"), 'console.log("checked")');
  writeFileSync(join(root, "slow.cjs"), "setTimeout(() => {}, 60000)");
  writeFileSync(join(root, "main.js"), "module.exports = 42;");
  const plan = planProjectChecks(["main.js"], root);
  plan.checks.find(item => item.script === "node slow.cjs").timeoutMs = 1500;
  const stages = [], run = await runProjectChecks(plan, root, undefined, event => stages.push(event));
  assert.deepEqual(run.results.map(result => [result.check.description, result.passed]), [["Existing project typecheck: .", true], ["Syntax only: main.js", true]]);
  assert.match(run.notes[0], /^Existing project test: \.: not finished — stopped at the automatic limit of [12] s, which says nothing about the script's result\. /);
  assert.match(run.notes[0], /run the script with run_command and a timeout_seconds that fits it\.$/);
  const stage = stages.findLast(event => event.label === "Existing project test: .");
  assert.equal(stage.state, "warning"); assert.match(stage.detail, /^Not finished within the automatic limit/);
});

test("a project script that fails within the limit is still a failed check", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node failing.cjs" } }));
  writeFileSync(join(root, "failing.cjs"), "process.exit(2)");
  writeFileSync(join(root, "main.js"), "module.exports = 42;");
  const run = await runProjectChecks(planProjectChecks(["main.js"], root), root);
  const result = run.results.find(item => item.check.description === "Existing project test: .");
  assert.equal(result.passed, false); assert.match(result.detail, /^Exit [1-9]/);
  assert.ok(!run.notes.some(note => /not finished/.test(note)));
});
