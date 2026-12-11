// A project's own scripts (typecheck, test, build) are run for what a task changed. Owner decision of 2026-12-11: a
// two-step review of a repository named the repository's package.json in a check and among its outputs, changed nothing
// there, and every verification ran the repository's test script against a 45-second limit that its suite cannot meet.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, setSetting } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { planProjectChecks } from "../lib/review/projectChecks.ts";
import { projectCheckScope } from "../lib/review/artifactVerification.ts";
import { findNpmCli } from "../lib/tools/runtimePaths.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  assert.ok(nodeRuntime, "The native test runner must supply SPARK_TEST_NODE");
  setSetting("development.node", nodeRuntime);
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conv = createConversation("Project check scope"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  addMessage(conv.id, "user", "Review the repository in repo and write the review to reviews/a.md.", { runId: entry.run.id });
  return { root: temp.path, conv, ctx: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}
/** A repository that was in the working folder before the task began: a package with three scripts and a source file, an hour old. */
function repository(root, name = "repo") {
  const folder = join(root, name), old = new Date(Date.now() - 3_600_000);
  mkdirSync(join(folder, "src"), { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({ scripts: { typecheck: "node ok.cjs", test: "node ok.cjs", build: "node ok.cjs" } }));
  writeFileSync(join(folder, "ok.cjs"), "console.log('ok');\n");
  writeFileSync(join(folder, "src", "main.js"), "module.exports = 42;\n");
  for (const file of ["package.json", "ok.cjs", join("src", "main.js")]) utimesSync(join(folder, file), old, old);
}
async function created(ctx, path, content) {
  const result = await executeTool("write_file", { path, content, expected_hash: "" }, ctx);
  addMessage(ctx.conversationId, "tool", JSON.stringify(result.result), { name: "write_file", runId: ctx.runId, state: "done" });
}
const projectChecks = value => (value.checks ?? value.results).map(item => item.check.description).filter(name => /^Existing project /.test(name));
const ALL = ["Existing project typecheck: repo", "Existing project test: repo", "Existing project build: repo"];
const review = { objective: "Review the repository", requirements: [
  { requirement: "The repository is in the working folder", kind: "artifact", checks: [{ kind: "file_exists", target: "repo/package.json", description: "The repository is there" }] },
  { requirement: "The review is written", kind: "artifact", checks: [{ kind: "file_contains", target: "reviews/a.md", expected: "Review", description: "The review is there" }] }] };

/** The task wrote its review and nothing else. */
const wroteReview = { changed: path => path === "reviews/a.md", requested: [] };

test("a project the task only names runs none of its scripts; without a scope every named file counts", t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup(); repository(root);
  const plan = planProjectChecks(["repo/package.json", "reviews/a.md"], root, [], wroteReview);
  assert.deepEqual(plan.checks, []);
  assert.ok(plan.notes.includes("repo: existing project scripts not run — this task changed no file of the project."), plan.notes.join("\n"));
  // The checks a coding worker hands back and the names a contract may link are planned without a scope, as before.
  assert.deepEqual(projectChecks(planProjectChecks(["repo/package.json"], root)), ALL);
});

test("a task that changed none of the files it names verifies what exists: the scripts run as before", t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup(); repository(root);
  const plan = planProjectChecks(["repo/package.json", "repo/src/main.js"], root, [], { changed: () => false, requested: [] });
  assert.deepEqual(projectChecks(plan), ALL);
  assert.ok(!plan.notes.some(note => /changed no file/.test(note)));
});

test("one changed file of the project brings all its scripts back", t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup(); repository(root);
  const plan = planProjectChecks(["repo/package.json", "repo/src/main.js"], root, [], { changed: path => path === "repo/src/main.js", requested: [] });
  assert.deepEqual(projectChecks(plan), ALL);
  assert.ok(plan.checks.some(item => item.kind === "syntax" && item.check.description === "Syntax only: repo/src/main.js"));
  assert.ok(!plan.notes.some(note => /changed no file/.test(note)));
});

test("an unchanged file keeps its syntax check; only the project's scripts are left out", () => {
  const { root } = setup(); repository(root);
  const plan = planProjectChecks(["repo/src/main.js", "reviews/a.md"], root, [], wroteReview);
  assert.deepEqual(plan.checks.map(item => item.check.description), ["Syntax only: repo/src/main.js"]);
});

test("an untouched project runs exactly the project checks a requirement names", t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup(); repository(root);
  const plan = planProjectChecks(["repo/package.json", "reviews/a.md"], root, [], { ...wroteReview, requested: ["Existing project test: repo"] });
  assert.deepEqual(projectChecks(plan), ["Existing project test: repo"]);
  assert.ok(plan.notes.includes("repo: this task changed no file of the project; only the project checks a requirement names were selected."));
});

test("projects the task only names take no place among the three a verification checks", t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root } = setup();
  for (const name of ["a", "b", "c", "z"]) repository(root, name);
  const plan = planProjectChecks(["a/package.json", "b/package.json", "c/package.json", "z/src/main.js"], root, [], { changed: path => path.startsWith("z/"), requested: [] });
  assert.deepEqual([...new Set(plan.checks.filter(item => item.kind === "project").map(item => item.cwd))], ["z"]);
  assert.ok(!plan.notes.some(note => /extra project checks omitted/.test(note)));
});

test("changed means that a tool of the task wrote the file or that it was modified since the task began", async () => {
  const { root, conv, ctx } = setup(); repository(root);
  await created(ctx, "reviews/a.md", "# Review\n");
  await created(ctx, "repo/src/extra.js", "module.exports = 1;\n");
  const old = new Date(Date.now() - 3_600_000); utimesSync(join(root, "repo", "src", "extra.js"), old, old);
  writeFileSync(join(root, "repo", "generated.js"), "module.exports = 2;\n"); // What a command wrote without declaring it.
  const scope = projectCheckScope(conv.id, root, ctx.runId);
  assert.equal(scope.changed("reviews/a.md"), true);
  assert.equal(scope.changed("repo/src/extra.js"), true, "a recorded write counts whatever the file's date says");
  assert.equal(scope.changed("repo/generated.js"), true);
  assert.equal(scope.changed("repo/package.json"), false);
  assert.equal(scope.changed("repo\\src\\main.js"), false);
  assert.equal(scope.changed("repo/missing.js"), false);
  assert.deepEqual(scope.requested, []);
  // Listing a file among the outputs is not writing it.
  await executeTool("verify_task", { outputs: ["repo/package.json", "reviews/a.md"] }, ctx);
  assert.equal(projectCheckScope(conv.id, root, ctx.runId).changed("repo/package.json"), false);
});

test("a review that names the repository's package.json verifies without running the repository's scripts", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root, ctx } = setup(); repository(root);
  await executeTool("set_task_contract", review, ctx);
  await created(ctx, "reviews/a.md", "# Review\n");
  const check = (await executeTool("verify_task", { outputs: ["repo/package.json", "reviews/a.md"] }, ctx)).result;
  assert.equal(check.passed, true, JSON.stringify(check.results.filter(result => !result.passed)));
  assert.deepEqual(projectChecks(check), []);
  assert.ok(check.projectChecks.notes.some(note => /^repo: existing project scripts not run/.test(note)), check.projectChecks.notes.join("\n"));
});

test("the same task runs the repository's scripts once it changes a file there", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root, ctx } = setup(); repository(root);
  await executeTool("set_task_contract", review, ctx);
  await created(ctx, "reviews/a.md", "# Review\n");
  await created(ctx, "repo/src/extra.js", "module.exports = 1;\n");
  const check = (await executeTool("verify_task", {}, ctx)).result;
  assert.deepEqual(projectChecks(check), ALL);
  assert.equal(check.passed, true, JSON.stringify(check.results.filter(result => !result.passed)));
});

test("a task that wrote nothing verifies what exists: the repository's scripts run as before", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root, ctx } = setup(); repository(root);
  await executeTool("set_task_contract", { objective: "Check the existing repository", requirements: [
    { requirement: "The repository is in the working folder", kind: "artifact", checks: [{ kind: "file_exists", target: "repo/package.json", description: "The repository is there" }] }] }, ctx);
  const check = (await executeTool("verify_task", { outputs: ["repo/src/main.js"] }, ctx)).result;
  assert.deepEqual(projectChecks(check), ALL);
  assert.equal(check.passed, true, JSON.stringify(check.results.filter(result => !result.passed)));
});

test("a project check that a requirement names runs although the task changed nothing in the project", async t => {
  if (!findNpmCli(nodeRuntime)) return t.skip("Local test Node has no npm distribution");
  const { root, ctx } = setup(); repository(root);
  await executeTool("set_task_contract", { objective: "Say whether the repository's tests pass", requirements: [
    { requirement: "The repository's own tests pass", kind: "behavior", projectChecks: ["Existing project test: repo"],
      checks: [{ kind: "file_exists", target: "repo/package.json", description: "The repository is there" }] }] }, ctx);
  await created(ctx, "reviews/a.md", "# Review\n");
  const check = (await executeTool("verify_task", {}, ctx)).result;
  assert.deepEqual(projectChecks(check), ["Existing project test: repo"]);
  assert.equal(check.passed, true, JSON.stringify(check.results.filter(result => !result.passed)));
  assert.equal(check.acceptanceCoverage.requirements[0].state, "covered");
});
