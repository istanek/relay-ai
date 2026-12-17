// A refused project check says why the workspace has none and what one is (projectCheckHelp in
// lib/review/projectChecks.ts). The owner's bot reported the old refusal as a deadlock for a behavior that is not a
// page's in a coding task (finding 2 of its report of 2026-12-17): the coordinator may not write a command check, a
// project test is its only proof, and "available: none in this workspace yet" did not say what would make one.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { defineContract } from "../lib/harness/contract.ts";
import { projectCheckHelp } from "../lib/review/projectChecks.ts";

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const WHAT = "A project check is the typecheck, test or build script of the package.json nearest to the task's code files, in their folder or above it, "
  + "which the harness runs with npm; only a test proves a behavior. It can be linked once the script exists, Node.js with npm is set up and the "
  + "project's dependencies are installed.";
const CODING = " In a coding task the scripts are looked for again at each worker handback: have the worker add or repair what is missing, then link the check.";
const REFUSED = 'unknown project check "Existing project test: ."; available: none in this workspace yet. ';
const contractArgs = { objective: "Repair numeric sorting", requirements: [{ requirement: "Numeric ascending order", kind: "behavior",
  checks: [{ kind: "file_exists", target: "sort.cjs" }], projectChecks: ["Existing project test: ."] }] };

/** A workspace with one code file and the given package.json, and a run in it: a coding coordinator's when `coding`. */
function setup(manifest, coding = true) {
  const tmp = tempWorkspace(); cleanup.push(() => tmp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"), AGENT_WORKSPACE: tmp.path, SPARK_MCP_SERVERS: "" });
  writeFileSync(join(tmp.path, "sort.cjs"), "module.exports = values => [...values].sort((a, b) => a - b);\n");
  writeFileSync(join(tmp.path, "check.cjs"), "require('node:assert/strict').deepEqual(require('./sort.cjs')([10,2,1]),[1,2,10]);\n");
  if (manifest) writeFileSync(join(tmp.path, "package.json"), JSON.stringify(manifest));
  setSetting("development.node", process.env.SPARK_TEST_NODE || process.execPath);
  const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  const conv = createConversation("Coding task"), entry = beginRun(conv.id, tmp.path, "test", "main-model");
  cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  addMessage(conv.id, "user", "Repair the numeric sort and verify it.", { runId: entry.run.id });
  if (coding) pinCodingConfig(entry.run.id, prepareCodingConfig());
  return { root: tmp.path, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: tmp.path, bot: main, signal: entry.controller.signal, endpoint: "test", model: "main-model" } };
}
const refusal = saved => saved.notSaved?.[0]?.problems?.[0];

test("a coding coordinator that links a project test the project does not have is told why there is none and what would make one", async () => {
  const s = setup({});
  const saved = (await executeTool("set_task_contract", contractArgs, s.context)).result;
  assert.equal(refusal(saved), `${REFUSED}Left out: .: no existing test, typecheck or build script was found; no tests were invented. ${WHAT}${CODING}`);
  assert.equal(saved.saved, true, "the rest of the contract is saved as before");
  assert.equal(getAgentState(s.conv.id).contract.requirements[0].projectChecks, undefined, "an absent project check is never invented");
});

test("a test script that was left out because the dependencies are not installed is named, and links once they are", async () => {
  const s = setup({ scripts: { test: "node check.cjs" }, dependencies: { "left-pad": "1.0.0" } });
  const saved = (await executeTool("set_task_contract", contractArgs, s.context)).result;
  assert.equal(refusal(saved), `${REFUSED}Left out: . / test: not run — project dependencies are missing; nothing was installed. ${WHAT}${CODING}`);
  // What the worker's `npm install` leaves behind: discovery then selects the script, and the same link is taken.
  mkdirSync(join(s.root, "node_modules"));
  const linked = (await executeTool("revise_checks", { projectChecks: [{ requirement: "r1", names: ["Existing project test: ."] }] }, s.context)).result;
  assert.equal(linked.notSaved, undefined, JSON.stringify(linked.notSaved));
  assert.deepEqual(getAgentState(s.conv.id).contract.requirements[0].projectChecks, ["Existing project test: ."]);
});

test("a run that is not a coding task is told the same without the sentence about worker handbacks, and a workspace without a package.json gets no list", async () => {
  const plain = setup({}, false);
  assert.equal(refusal((await executeTool("set_task_contract", contractArgs, plain.context)).result),
    `${REFUSED}Left out: .: no existing test, typecheck or build script was found; no tests were invented. ${WHAT}`);
  const bare = setup(null, false);
  assert.equal(refusal((await executeTool("set_task_contract", contractArgs, bare.context)).result), `${REFUSED}${WHAT}`);
});

test("only the notes about a project's scripts are listed, four at most, and a caller that passes no help gets the refusal as it was", () => {
  const notes = ["No worker handoff yet; only structured acceptance and artifact checks are available."];
  assert.equal(projectCheckHelp({ notes }, true), `Left out: No worker handoff yet; only structured acceptance and artifact checks are available. ${WHAT}${CODING}`);
  const other = ["a.js: syntax check not run — Node.js is unavailable; nothing was installed.", "No automatic project command was run. Only the explicitly recorded artifact/acceptance checks apply.",
    "Syntax, build and existing tests check only what they exercise; untested requested behavior is not proven. Project commands run with the user's privileges, not in an OS sandbox."];
  assert.equal(projectCheckHelp({ notes: other }, false), WHAT);
  const many = ["a / test: not run — x.", "b / build: not run — y.", "c / typecheck: covered by the task's explicit command checks.",
    "d: existing project scripts not run — this task changed no file of the project.", "e: extra project checks omitted (at most 3 projects per verification).",
    `f / test: not run — ${"z".repeat(400)}.`];
  const help = projectCheckHelp({ notes: [...other, ...many] }, false);
  assert.ok(help.startsWith("Left out: a / test: not run — x | b / build: not run — y | c / typecheck: covered by the task's explicit command checks | "
    + "d: existing project scripts not run — this task changed no file of the project. A project check is"), help);
  const long = projectCheckHelp({ notes: [many[5]] }, false);
  assert.equal(long.length, "Left out: ".length + 240 + ". ".length + WHAT.length, "a note is cut at 240 characters");

  const ctx = { runId: "run", policy: { allowCommands: false }, frozen: false, knownProjectChecks: [] };
  const { rejected } = defineContract(contractArgs, null, ctx);
  assert.equal(rejected[0].problems[0], 'unknown project check "Existing project test: ."; available: none in this workspace yet');
});
