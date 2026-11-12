// A delegated teammate with assigned outputs works as a specialist: it creates exactly those files and nothing else.
// Without outputs a delegated teammate stays a read-only consultant. (Decided with the owner on 2026-11-10, after
// Picaso was asked for an image but could only describe it.)
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, listMessages, saveVerification, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { delegateTasks } from "../lib/team/delegation.ts";
import { registeredArtifacts } from "../lib/review/artifactRegistry.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { asSpecialist, asWorker, executionRole, workerToolAllowed, specialistOutputs } from "../lib/team/workerPolicy.ts";
import { evaluateCompletion } from "../lib/harness/completion.ts";
import { pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0" });
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Build the exhibit with the team.", { runId: entry.run.id });
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { temp, provider, entry, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}

test("a specialist may read, browse, generate images and write its files; it may not run commands or delegate", () => {
  asSpecialist(["copy/announcement.md"], () => {
    assert.equal(executionRole(), "specialist");
    assert.deepEqual(specialistOutputs(), ["copy/announcement.md"]);
    for (const tool of ["read_file", "view_image", "browser", "generate_image", "write_file", "edit_file"]) assert.equal(workerToolAllowed(tool), true, tool);
    for (const tool of ["run_command", "delegate_tasks", "dispatch_coding_worker", "set_task_contract", "memory"]) assert.equal(workerToolAllowed(tool), false, tool);
  });
  asWorker(() => {
    assert.equal(executionRole(), "consultation");
    for (const tool of ["write_file", "generate_image", "run_command"]) assert.equal(workerToolAllowed(tool), false, `${tool} stays closed to a consultant`);
    assert.equal(workerToolAllowed("browser"), true, "a consultant tries pages itself");
  });
});

test("a specialist writes only its assigned files, and an image needs an explicit assigned path", async () => {
  const { temp, context } = await setup((_body, response) => reply(response, { content: "unused" }));
  await asSpecialist(["copy/announcement.md"], async () => {
    const written = await executeTool("write_file", { path: "copy/announcement.md", content: "Tidewell launches." }, context);
    assert.equal(written.result.path.replaceAll("\\", "/"), "copy/announcement.md");
    await assert.rejects(executeTool("write_file", { path: "index.html", content: "<p>x</p>" }, context), /writes only its assigned files: copy\/announcement\.md/);
    await assert.rejects(executeTool("generate_image", { prompt: "a submersible" }, context), /Set path to one of them/);
    await assert.rejects(executeTool("run_command", { command: "echo hi" }, context), /specialist may read, use the browser, generate images and write its assigned files only/);
  });
  assert.equal(readFileSync(join(temp.path, "copy/announcement.md"), "utf8"), "Tidewell launches.");
  assert.equal(existsSync(join(temp.path, "index.html")), false);
});

test("completion: a specialist is finished when its files exist, and is told which are missing until then", () => {
  const base = { role: "specialist", artifactDuty: false, verificationRequired: false, verification: null, inputsUnchangedSinceVerification: false,
    codingReview: null, pendingReviews: [], unresolvedOperation: false, cleanupSettled: true, recordedOnly: false };
  const blocked = evaluateCompletion({ ...base, missingOutputs: ["abyss-demo/images/hero.png"] });
  assert.equal(blocked.outcome, "blocked");
  assert.match(blocked.reason, /Not written yet: abyss-demo\/images\/hero\.png/);
  assert.ok(blocked.actions.some(action => /generate_image with path/.test(action)));
  assert.equal(evaluateCompletion({ ...base, missingOutputs: ["a.png"], recordedOnly: true }).outcome, "stop");
  assert.equal(evaluateCompletion({ ...base, missingOutputs: [] }).outcome, "completed");
});

test("the coordinator assigns a file to a specialist, which creates it; the parent sees it as its artifact", async () => {
  const { temp, provider, context } = await setup((body, response) => {
    const worker = body.messages.some(message => typeof message.content === "string" && message.content.includes("delegated specialist"));
    if (!worker) return reply(response, { content: "unused" });
    const wrote = body.messages.some(message => message.role === "tool");
    return wrote ? reply(response, { content: "Wrote the announcement to copy/announcement.md." })
      : reply(response, { calls: [{ name: "write_file", args: { path: "copy/announcement.md", content: "Tidewell measures your water." } }] });
  });
  const stages = [];
  const [worker] = await delegateTasks([{ title: "Write the announcement", prompt: "Write a short launch announcement.", outputs: ["copy/announcement.md"] }],
    { ...context, emit: event => { if (event.type === "stage") stages.push(event.detail); } });
  assert.ok(stages.some(detail => /^Writing copy[\\/]announcement\.md · \d+ B$/.test(detail)), "the parent chat sees what the specialist is writing");
  assert.equal(worker.status, "completed", worker.error);
  assert.deepEqual(worker.outputs, [{ path: "copy/announcement.md", created: true }]);
  assert.equal(readFileSync(join(temp.path, "copy/announcement.md"), "utf8"), "Tidewell measures your water.");
  assert.ok(registeredArtifacts(context.runId).some(item => item.path.replaceAll("\\", "/") === "copy/announcement.md" && item.producer === "specialist"));
  assert.ok(provider.requests.length >= 2);
  assert.ok(listMessages(worker.conversationId).some(row => row.role === "tool" && row.name === "write_file" && row.state === "done"));
});

test("two teammates cannot be assigned the same file, and patterns are refused, before anything starts", async () => {
  const { context } = await setup((_body, response) => reply(response, { content: "unused" }));
  await assert.rejects(delegateTasks([
    { title: "Hero", prompt: "Draw it.", outputs: ["img/hero.png"] },
    { title: "Hero again", prompt: "Draw it too.", outputs: ["img/HERO.png"] },
  ], context), /assigned to two teammates/);
  await assert.rejects(delegateTasks([{ title: "All", prompt: "Draw.", outputs: ["img/*.png"] }], context), /exact file, not a pattern/);
});

// Live ABYSS run, 2026-11-10: with a coding team set up, the coordinator handed the page to Mia as a specialist output,
// so its first version skipped the coding review. Code belongs to the coding worker; images and texts to specialists.
test("in a coding task a specialist is not given code to write, and nothing starts", async () => {
  const { context, provider } = await setup((_body, response) => reply(response, { content: "unused" }));
  setSetting("bot_profiles", JSON.stringify([{ ...getBot(), endpoint: "test", model: "main-model" }, { ...getBot("coder"), endpoint: "test", model: "worker-model" }]));
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  pinCodingConfig(context.runId, prepareCodingConfig());
  for (const path of ["abyss-demo/index.html", "abyss-demo/app.js", "abyss-demo/style.css"]) {
    await assert.rejects(delegateTasks([{ title: "Build it", prompt: "Implement the page.", outputs: [path] }], context),
      new RegExp(`${path.replaceAll(".", "\\.")} is code: in a coding task the coding worker writes it \\(dispatch_coding_worker\\)`));
  }
  assert.equal(provider.requests.length, 0, "the refusal comes before any teammate runs");
});

test("without outputs a delegated teammate stays a read-only consultant", async () => {
  const { temp, context } = await setup((body, response) => {
    const tried = body.messages.some(message => message.role === "tool");
    return tried ? reply(response, { content: "I could only advise." })
      : reply(response, { calls: [{ name: "write_file", args: { path: "notes.md", content: "x" } }] });
  });
  writeFileSync(join(temp.path, "brief.md"), "brief");
  const [worker] = await delegateTasks([{ title: "Advise", prompt: "Advise on the brief." }], context);
  assert.equal(worker.outputs, undefined);
  assert.equal(existsSync(join(temp.path, "notes.md")), false, "a consultant cannot write");
});

// Audit 2026-11-11: an older file counted as "created", a folder was accepted as an output, and a specialist's new
// file left the parent's earlier passing verification in place.
test("a specialist's work is what it wrote: an untouched older file is not created, and writing invalidates the parent's verification", async () => {
  const { temp, context } = await setup((body, response) => {
    const wrote = body.messages.some(message => message.role === "tool");
    // Each teammate works in its own conversation; its assignment is that conversation's first user message.
    const assignment = body.messages.find(message => message.role === "user")?.content ?? "";
    if (/Leave it as it is/.test(assignment)) return reply(response, { content: "I could not improve it." });
    return wrote ? reply(response, { content: "Wrote notes.md." }) : reply(response, { calls: [{ name: "write_file", args: { path: "notes.md", content: "New notes." } }] });
  });
  writeFileSync(join(temp.path, "README.md"), "Existing text.\n");
  const [untouched] = await delegateTasks([{ title: "Leave it", prompt: "Leave it as it is.", outputs: ["README.md"] }], context);
  assert.deepEqual(untouched.outputs, [{ path: "README.md", created: false, existedUnchanged: true }]);
  assert.notEqual(untouched.status, "completed", "a specialist that wrote nothing has not finished its assignment");
  assert.ok(!registeredArtifacts(context.runId).some(item => item.path === "README.md"), "nothing is recorded as the specialist's work");
  saveVerification(context.conversationId, { passed: true, checksPassed: true, checkedAt: Date.now(), contractHash: "x", artifacts: [], results: [] });
  const [writer] = await delegateTasks([{ title: "Write notes", prompt: "Write the notes.", outputs: ["notes.md"] }], context);
  assert.deepEqual(writer.outputs, [{ path: "notes.md", created: true }]);
  assert.equal(getAgentState(context.conversationId).verification, null, "new deliverable bytes need a new verification");
});

test("a folder is not an assignable output", async () => {
  const { temp, context } = await setup((_body, response) => reply(response, { content: "unused" }));
  mkdirSync(join(temp.path, "assets"));
  await assert.rejects(delegateTasks([{ title: "Assets", prompt: "Make them.", outputs: ["assets/"] }], context), /name the file to create, not a folder/);
  await assert.rejects(delegateTasks([{ title: "Assets", prompt: "Make them.", outputs: ["assets"] }], context), /assets is a directory/);
});

test("a teammate's approval request appears in the chat that delegated it, and that run's clock rests meanwhile", async () => {
  const { temp, entry, context } = await setup((body, response) => {
    if (!body.messages.some(message => typeof message.content === "string" && message.content.includes("delegated specialist"))) return reply(response, { content: "unused" });
    if (body.messages.some(message => message.role === "tool")) return reply(response, { content: "Written." });
    return reply(response, { calls: [{ name: "write_file", args: { path: "copy/announcement.md", content: "Tidewell measures your water." } }] });
  });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const work = delegateTasks([{ title: "Write the announcement", prompt: "Write a short launch announcement.", outputs: ["copy/announcement.md"] }],
    { ...context, emit: () => {} });
  let asked = [];
  for (let i = 0; i < 400 && !asked.length; i++) { asked = pendingApprovals(context.conversationId); await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.equal(asked.length, 1, "the request is shown in the parent chat, not only in the teammate's hidden one");
  const [request] = asked;
  assert.equal(request.parentRunId, context.runId); assert.equal(request.teammate, true); assert.notEqual(request.conversationId, context.conversationId);
  assert.equal(request.tool, "write_file"); assert.ok(!existsSync(join(temp.path, "copy/announcement.md")), "nothing is written before the answer");
  assert.throws(() => entry.pauseTimeout(), /already waiting/, "the parent's clock rests while its teammate waits for the user");
  decideApproval(request.id, request.runId, true);
  const [worker] = await work;
  assert.equal(worker.status, "completed", worker.error);
  assert.equal(readFileSync(join(temp.path, "copy/announcement.md"), "utf8"), "Tidewell measures your water.");
  entry.pauseTimeout()();
  assert.equal(pendingApprovals(context.conversationId).length, 0);
});

test("the delegating run's clock starts again only when the last waiting teammate is answered", async () => {
  const { entry } = await setup((_body, response) => reply(response, { content: "unused" }));
  const first = entry.restForTeammate(), second = entry.restForTeammate();
  assert.throws(() => entry.pauseTimeout(), /already waiting/);
  first(); first();
  assert.throws(() => entry.pauseTimeout(), /already waiting/, "one teammate still waits; answering the first twice does not count for the second");
  second();
  entry.pauseTimeout()();
  entry.restForTeammate()();
  entry.pauseTimeout()();
});
