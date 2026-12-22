import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { createConversation, closeDb, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { getBot } from "../lib/team/bots.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { approveBotHandoff, approveBrowserAction, decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { scheduledTasks, stopScheduler, settleTasks } from "../lib/team/scheduledTasks.ts";
import { transferRefused } from "../lib/agent/runLoopHandoff.ts";

/**
 * A run nobody can answer. Terminal-Bench, 2026-12-20: Relay's agent loop ran headless in a task container, a command
 * raised an approval card, and the run waited on it for about an hour until the benchmark ended it. A card waits 24
 * hours for an answer, in a scheduled run 15 minutes, and the app could not tell that nobody would come.
 *
 * Owner's decision of 2026-12-21, a tightening under rule 3 of AGENTS.md: asked "Mám postavit okamžité odmítnutí
 * schválení tam, kde nemá kdo odpovědět?", the owner answered "Ano, postavit". Whoever starts the app where nobody
 * will answer says so with AGENT_NOBODY_ANSWERS=1. What would raise a card is then refused at once: nothing is
 * executed, the model is told why, and the run goes on. Without the variable everything is as it was.
 */
const initial = { ...process.env }, cleanups = [], WINDOWS = process.platform === "win32";
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup({ mode = "auto", nobody = "1" } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  if (nobody === null) delete process.env.AGENT_NOBODY_ANSWERS; else process.env.AGENT_NOBODY_ANSWERS = nobody;
  saveHarnessSettings({ ...harnessSettings(), approvalMode: mode, maxRunSeconds: 180 });
  const conv = createConversation("Nobody answers", "spark"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { root: temp.path, entry, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark"), endpoint: "test", model: "test-model" } };
}
/**
 * How an action ended: with its result, with the error it was refused with, or with a card it raised. A card is
 * declined here, so that the action settles and a test that expected no card fails instead of waiting for an answer.
 */
async function outcome(action, context) {
  let settledNow = false;
  const settled = action.then(result => ({ result }), error => ({ error })).finally(() => { settledNow = true; });
  const raised = (async () => {
    while (!settledNow) {
      const card = pendingApprovals(context.conversationId)[0];
      if (card) return { card };
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return null;
  })();
  const first = await Promise.race([settled, raised]);
  if (!first?.card) return settled;
  decideApproval(first.card.id, context.runId, false);
  return { ...(await settled), card: first.card };
}
// What the rules ask about by its text, and what does nothing if a refusal ever let it through: no process and no
// folder of these names is there.
const dangerous = { command: "Stop-Process -Name relay-test-no-such-process -Force" };
const outside = "Remove-Item -Recurse -Force $env:TEMP\\relay-test-no-such-folder";
const ordinary = { command: WINDOWS ? "Write-Output ok" : "echo ok" };

test("where nobody answers, a command Auto mode would ask about is refused at once and the run goes on", async () => {
  const { root, entry, conv, context } = setup();
  const refused = await outcome(executeTool("run_command", dangerous, context), context);
  assert.equal(refused.card, undefined, "no card is raised");
  assert.match(refused.error?.message ?? "", /Ends processes this task did not start/, "the model is told the rule's reason");
  assert.match(refused.error.message, /Nobody is there to approve/);
  assert.match(refused.error.message, /Stop-Process/, "and what the rule matched");
  assert.match(refused.error.message, /nothing was executed/);
  assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(entry.controller.signal.aborted, false, "a refusal is an answer to the model, not a stop");
  assert.equal(getRun(entry.run.id).status, "running");
  // A command another call would run with it is judged before anything is written.
  const written = await outcome(executeTool("write_file", { path: "note.txt", content: "hello", verify_command: outside }, context), context);
  assert.equal(written.card, undefined);
  assert.match(written.error?.message ?? "", /Recursively deletes a location outside the working folder.*Nobody is there to approve/s);
  assert.equal(existsSync(join(root, "note.txt")), false, "nothing is written");
  // The run goes on, and what needs no approval runs as ever.
  const plain = await outcome(executeTool("run_command", ordinary, context), context);
  assert.equal(plain.card, undefined); assert.equal(plain.result?.result.exitCode, 0); assert.match(plain.result.result.stdout, /ok/);
});

// Where this rule meets the cleanup by full paths (lib/security/commandSafety.ts, the owner's decision of 2026-12-21).
// Each was built and read without the other. Such a cleanup needs no approval, so it runs where nobody answers; the
// same words through a link that leaves the folder still ask, so they are refused and nothing outside is removed; and
// offered for a schedule's list, the cleanup is not accepted without a person.
const remove = path => WINDOWS ? `Remove-Item -Recurse -Force "${path}"` : `rm -rf "${path}"`;
// A full path counts as inside only when it is made of plain names; elsewhere the cleanup asks, which is the safe side.
const plainPath = root => /^(?:[a-z]:)?(?:[\\/][\p{L}\p{N}\p{M}_.+@ -]+)+$/iu.test(root) && !/\.\.|[\\/] | [\\/]| $|\.[\\/]|\.$/.test(root);
test("where nobody answers, a cleanup by full paths inside the working folder runs and one that leaves it through a link is refused", async t => {
  const { root, entry, conv, context } = setup();
  if (!plainPath(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "build", "cache"), { recursive: true });
  const ran = await outcome(executeTool("run_command", { command: remove(join(root, "build")) }, context), context);
  assert.equal(ran.card, undefined, "no card is raised"); assert.equal(ran.error, undefined, "and nothing is refused");
  assert.equal(ran.result?.result.exitCode, 0); assert.equal(existsSync(join(root, "build")), false, "the cleanup ran");
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(elsewhere.path, "kept"));
  // A junction needs no privilege on Windows; elsewhere the type is ignored. It is taken away before the workspace is.
  const link = join(root, "out"); symlinkSync(elsewhere.path, link, "junction");
  cleanups.push(() => { try { unlinkSync(link); } catch { rmdirSync(link); } });
  const refused = await outcome(executeTool("run_command", { command: remove(join(root, "out", "kept")) }, context), context);
  assert.equal(refused.card, undefined, "no card is raised");
  assert.match(refused.error?.message ?? "", /outside the working folder.*Nobody is there to approve/s);
  assert.equal(existsSync(join(elsewhere.path, "kept")), true, "nothing outside is removed");
  assert.equal(entry.controller.signal.aborted, false); assert.equal(pendingApprovals(conv.id).length, 0);
  const nightly = { name: "Nightly cleanup", prompt: "Remove the build folder.", every_minutes: 60, allowed_commands: [remove(join(root, "build"))] };
  const schedule = await outcome(executeTool("schedule_task", nightly, context), context);
  assert.equal(schedule.card, undefined); assert.match(schedule.error?.message ?? "", /Nobody is there to confirm a schedule/);
  assert.equal(scheduledTasks().length, 0, "no task and no list without a person");
});

test("where nobody answers, Ask mode refuses every action it would ask about", async () => {
  const { entry, conv, context } = setup({ mode: "ask" });
  const refused = await outcome(executeTool("run_command", ordinary, context), context);
  assert.equal(refused.card, undefined, "no card is raised");
  assert.match(refused.error?.message ?? "", /needs the user's approval.*Nobody is there to approve/s);
  assert.equal(refused.result, undefined, "the command did not run");
  assert.equal(pendingApprovals(conv.id).length, 0); assert.equal(entry.controller.signal.aborted, false);
});

test("where nobody answers, a schedule, a transfer and a browser request are not confirmed and raise no card", async () => {
  const { root, entry, conv, context } = setup();
  const hourly = { name: "Hourly check", prompt: "Check the build and summarize what changed.", every_minutes: 60 };
  const schedule = await outcome(executeTool("schedule_task", hourly, context), context);
  assert.equal(schedule.card, undefined, "no card is raised");
  assert.match(schedule.error?.message ?? "", /Nobody is there to confirm a schedule/);
  assert.doesNotMatch(schedule.error.message, /user declined/);
  assert.equal(scheduledTasks().length, 0); assert.equal(entry.controller.signal.aborted, false);
  const spark = { id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa" };
  assert.equal(await approveBotHandoff({ from: spark, to: { ...spark, id: "researcher", name: "Scout" }, reason: "It knows the sources." }, context, root), false);
  // What the run loop tells the model when the transfer was not confirmed (lib/agent/runLoopHandoff.ts).
  assert.match(transferRefused(), /^Nobody is there to confirm a transfer in this run, so none was made\. Continue the task with the current bot\./);
  assert.doesNotMatch(transferRefused(), /user declined/);
  const preview = { site: "https://forms.example", page: "https://forms.example/contact", action: "click", element: { role: "button", name: "Send" },
    request: { method: "POST", target: "https://forms.example/send", via: "form" }, reason: "The page sends a form.", bot: spark };
  assert.equal(await approveBrowserAction(preview, context, root), false);
  assert.equal(pendingApprovals(conv.id).length, 0);
});

// `set AGENT_NOBODY_ANSWERS=1 && node ...` in cmd stores the value with the blank before `&&`.
test("a blank around the value does not turn it off", async () => {
  for (const nobody of ["1 ", " 1", "1\t"]) {
    const { conv, context } = setup({ nobody });
    const refused = await outcome(executeTool("run_command", dangerous, context), context);
    assert.equal(refused.card, undefined, JSON.stringify(nobody));
    assert.match(refused.error?.message ?? "", /Nobody is there to approve/);
    assert.equal(pendingApprovals(conv.id).length, 0);
    closeDb(); delete globalThis.sparkToolApprovals;
  }
});

test("without the variable, or with another value, a card is raised and waits as before", async () => {
  for (const nobody of [null, "0", "true", ""]) {
    const { conv, context } = setup({ nobody });
    const asked = await outcome(executeTool("run_command", dangerous, context), context);
    assert.equal(asked.card?.risk.kind, "process-termination", `AGENT_NOBODY_ANSWERS=${nobody}`);
    assert.match(asked.error?.message ?? "", /Stopped|rejected/);
    assert.equal(pendingApprovals(conv.id).length, 0);
    assert.match(transferRefused(), /^The user declined this transfer\./);
    closeDb(); delete globalThis.sparkToolApprovals;
  }
});
