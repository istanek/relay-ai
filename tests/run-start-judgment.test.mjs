import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { contractInput, fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { judgedSuggestion, suggestBot } from "../lib/team/botRouting.ts";
import { saveBot } from "../lib/team/bots.ts";

/**
 * What an independent reviewer is asked BEFORE a run has done anything, and what its answer is allowed to change.
 *
 * Three questions reach it at the front: whether this request ends in something a later check could look at, which
 * teammate the work fits when the keyword router could not tell, and - once the agent writes a contract - whether the
 * plan it just wrote still aims at what was asked for. Each one is advisory by construction, so the test that matters
 * most in this file is the one where the reviewer says nothing and the run is byte-for-byte what it was before.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

/** An isolated profile, a model fixture, and a Jev fixture that answers with whatever `judge.values` says. */
async function setup(model, values = {}, env = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(model); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "",
    IMAGE_GENERATOR_ENDPOINT: "", SPARK_LOG_DIR: join(temp.path, "logs"), ...env });
  const judge = { values };
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, judge.values, "jev-test"))));
  cleanups.push(() => jev.close());
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true",
    TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  return { temp, provider, jev, judge };
}

const ANSWER = (_body, response) => reply(response, { content: "Done." });
/** Long enough to be work rather than small talk, which is the only gate in front of the question. */
const REQUEST = "Fix the broken contrast on the Send button and show me the file you changed.";

async function run(prompt = REQUEST) {
  const conversation = createConversation("Start", "spark");
  const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
  await executeRun(entry, () => {});
  return { conversation, rows: listMessages(conversation.id) };
}

/** Only the judgments asked before the work, not the review of the finished answer. */
const starts = jev => jev.requests.filter(item => "checkable_outcome" in item.questions);

/** The run-context block the model was sent on its first request. */
const firstBlock = provider => JSON.stringify(provider.requests[0].messages);

test("a vague fresh-chat repair asks for its target and cannot edit a previous artifact", async () => {
  const { temp, provider } = await setup((body, response) => {
    assert.ok(!body.tools?.length, "clarification has no tool access");
    assert.match(JSON.stringify(body.messages), /Ask one short clarification question/);
    // Even an unsolicited provider action cannot bypass the boundary.
    return reply(response, { content: "Co konkrétně mám opravit?", calls: [{ name: "write_file", args: { path: "notes-app.html", content: "unexpected replacement" } }] });
  }, { request_brief: "missing_target" });
  writeFileSync(join(temp.path, "notes-app.html"), "previous user artifact");
  const old = createConversation("Old task", "spark");
  addMessage(old.id, "user", "Create notes-app.html");
  const { rows } = await run("Oprav to prosím.");
  assert.equal(provider.requests.length, 1);
  assert.equal(readFileSync(join(temp.path, "notes-app.html"), "utf8"), "previous user artifact");
  assert.equal(rows.filter(row => row.role === "tool").length, 0);
  assert.ok(rows.some(row => row.content === "Co konkrétně mám opravit?"));
});

test("an ordinary fresh request and an existing-chat follow-up keep their tools", async () => {
  const { provider, jev } = await setup(ANSWER, { request_brief: "sufficient" });
  await run("Create a notes app.");
  assert.ok(provider.requests[0].tools?.length);
  const before = jev.requests.filter(item => item.questions.request_brief).length;
  const conversation = createConversation("Existing work", "spark");
  addMessage(conversation.id, "user", "Fix the save button in notes-app.html.");
  addMessage(conversation.id, "assistant", "The save handler has an error.");
  const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  addMessage(conversation.id, "user", "Oprav to prosím.", { runId: entry.run.id });
  await executeRun(entry, () => {});
  assert.equal(jev.requests.filter(item => item.questions.request_brief).length, before);
  assert.ok(provider.requests.at(-1).tools?.length);
});

test("a fresh request with supplied evidence is not treated as an empty brief", async () => {
  const { provider, jev } = await setup(ANSWER, { request_brief: "missing_target" });
  const conversation = createConversation("Attached issue", "spark");
  const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  const user = addMessage(conversation.id, "user", "Oprav to prosím.", { runId: entry.run.id });
  addAttachment(user.id, { id: "brief-fixture", name: "issue.txt", mime: "text/plain", kind: "document", text: "The target is notes-app.html; its save button throws TypeError.", data: "", note: "" });
  await executeRun(entry, () => {});
  assert.equal(jev.requests.filter(item => item.questions.request_brief).length, 0);
  assert.ok(provider.requests[0].tools?.length);
});

test("a permitted tool suggestion reaches the working model without filtering its tools or rewriting its answer", async () => {
  const { provider, jev } = await setup(ANSWER, { tool_group: 'research' });
  const { rows } = await run('Compare two storage engines using primary technical documentation and list the limitations.');
  assert.match(firstBlock(provider), /Optional Jev suggestion/);
  assert.match(firstBlock(provider), /No new access or approval is granted/);
  assert.ok(provider.requests[0].tools.some(tool => tool.function.name === 'read_file'));
  assert.ok(provider.requests[0].tools.some(tool => tool.function.name === 'fetch_page'));
  assert.equal(jev.requests.filter(body => body.questions?.tool_group).length, 1);
  assert.equal(provider.requests.length, 1);
  assert.equal(rows.find(row => row.role === 'assistant' && row.content)?.content, 'Done.');
});

test("a request with a checkable outcome is told to write down what done means; a question is not", async () => {
  const { provider, judge, jev } = await setup(ANSWER);
  judge.values = { checkable_outcome: 0.95 };
  await run();
  assert.deepEqual(Object.keys(starts(jev)[0].questions), ["checkable_outcome"]);
  assert.equal(starts(jev)[0].state.candidate_answer, undefined, "there is no answer to judge yet");
  assert.match(starts(jev)[0].state.user_request, /Send button/);
  assert.match(firstBlock(provider), /set_task_contract with the objective and the acceptance criteria/);

  provider.requests.length = 0; jev.requests.length = 0;
  judge.values = { checkable_outcome: 0.02 };
  await run();
  assert.equal(starts(jev).length, 1, "the question is still asked");
  assert.doesNotMatch(firstBlock(provider), /set_task_contract with the objective/, "a no changes nothing");
});

test("the checkable-outcome question is in flight while the skill advice is asked, not queued behind it", async () => {
  // Audit 2026-10-21: the judgments before the first request ran one after another, seconds on every message.
  const { provider } = await setup(ANSWER);
  let inFlight = 0, most = 0;
  const asked = [];
  const slow = await fakeProvider(async (body, response) => {
    inFlight += 1; most = Math.max(most, inFlight); asked.push(Object.keys(body.questions));
    await new Promise(resolve => setTimeout(resolve, 400));
    inFlight -= 1; response.end(JSON.stringify(jevAnswers(body, { checkable_outcome: 0.95 }, "jev-test")));
  });
  cleanups.push(() => slow.close()); process.env.TYPESAFE_BASE_URL = slow.url;
  await run("Compare two storage engines using primary technical documentation and write the comparison to notes.md.");
  assert.ok(asked.some(keys => keys.includes("checkable_outcome")) && asked.some(keys => keys.includes("tool_group")), JSON.stringify(asked));
  assert.ok(most >= 2, "both judgments were outstanding at once");
  assert.match(firstBlock(provider), /set_task_contract with the objective and the acceptance criteria/, "and its answer still reaches the block");
});

test("a fresh chat that only gets a clarification is not asked the checkable-outcome question", async () => {
  // Review 2026-10-21: it was sent before the brief was known, and its answer thrown away when the brief asked to clarify.
  const { provider, jev } = await setup((_body, response) => reply(response, { content: "Which file do you mean?" }), { request_brief: "missing_target" });
  await run("Please fix the problem we talked about before, it still does not work at all.");
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(jev.requests.filter(item => item.questions.request_brief).length, 1);
  assert.match(firstBlock(provider), /Ask one short clarification question/);
  assert.equal(starts(jev).length, 0, "no metered question whose answer nothing reads");
  // An existing chat's follow-up is never a clarification: there it is still asked before anything else is awaited.
  const conversation = createConversation("Existing work", "spark");
  addMessage(conversation.id, "user", "Fix the save button in notes-app.html.");
  addMessage(conversation.id, "assistant", "The save handler has an error.");
  const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  addMessage(conversation.id, "user", "Please fix the problem we talked about before, it still does not work at all.", { runId: entry.run.id });
  await executeRun(entry, () => {});
  assert.equal(starts(jev).length, 1);
});

test("an abstention is not a yes", async () => {
  const { provider, judge } = await setup(ANSWER);
  judge.values = { checkable_outcome: 0.6 };
  await run();
  assert.doesNotMatch(firstBlock(provider), /set_task_contract with the objective/);
});

test("a reviewer that says nothing leaves the run exactly as it was", async () => {
  // The strongest statement this feature can make: an unreachable service is not an error, not a wait and not a
  // change to the prompt - the run is the run it would have been with Jev switched off.
  const { provider } = await setup(ANSWER, { checkable_outcome: 0.99 });
  process.env.TYPESAFE_BASE_URL = "http://127.0.0.1:9";
  const started = Date.now();
  await run();
  assert.doesNotMatch(firstBlock(provider), /set_task_contract with the objective/);
  assert.ok(Date.now() - started < 20000, "a dead service does not hold the run");
});

test("a switched-off reviewer is never asked", async () => {
  const { provider, jev } = await setup(ANSWER, { checkable_outcome: 0.99 }, { TYPESAFE_ENABLED: "false" });
  process.env.TYPESAFE_ENABLED = "false";
  await run();
  assert.equal(jev.requests.length, 0);
  assert.doesNotMatch(firstBlock(provider), /set_task_contract with the objective/);
});

test("nothing is asked where a contract could not be written down anyway", async () => {
  const { judge, jev } = await setup(ANSWER);
  judge.values = { checkable_outcome: 0.99 };
  await run("thanks!");
  assert.equal(starts(jev).length, 0, "small talk is not worth a round trip");
});

test("the contract is read by somebody who did not write it, as a step and nothing more", async () => {
  const contract = { objective: "Raise the Send button's contrast.", scope: ["app/spark.css"], constraints: [],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "behavior", checkIndexes: [] }],
    acceptance: ["The button text contrast is at least 4.5:1"], checks: [], decisions: [], risks: [] };
  const { judge, jev } = await setup((body, response) =>
    body.messages.some(message => message.role === "tool" && message.name === "set_task_contract")
      ? reply(response, { content: "Raised it to 4.6:1." })
      : reply(response, { calls: [{ name: "set_task_contract", args: contractInput(contract) }] }));
  judge.values = { checkable_outcome: 0.99, objective_fits_request: "same_outcome", acceptance_checkable: 0.95 };
  const { rows } = await run();

  const plan = jev.requests.find(item => "acceptance_checkable" in item.questions);
  assert.ok(plan, "the contract is judged when it is written");
  assert.equal(plan.state.declared_objective, contract.objective);
  assert.deepEqual(plan.state.acceptance_criteria, [{ id: "criterion_1", text: contract.acceptance[0] }]);
  assert.equal(jev.requests.some(item => "addresses_request" in item.questions), false,
    "The advisory plan review cannot let the unverified contrast claim bypass deterministic completion");
  assert.ok(rows.findIndex(row => row.name === "set_task_contract") < rows.findIndex(row => row.name === "verify_task"),
    "The contract and its plan review precede the completion check");
  assert.equal(rows.filter(row => row.name === "review_plan").length, 0, "it is a step, not a tool call in the history");
});

test("a plan aimed somewhere else is reported, and the run carries on regardless", async () => {
  const contract = { objective: "Write a report about buttons.", scope: [], constraints: [],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [] }],
    acceptance: ["The report mentions contrast"], checks: [], decisions: [], risks: [] };
  const stages = [];
  const { judge } = await setup((body, response) =>
    body.messages.some(message => message.role === "tool" && message.name === "set_task_contract")
      ? reply(response, { content: "Wrote it." })
      : reply(response, { calls: [{ name: "set_task_contract", args: contractInput(contract) }] }));
  judge.values = { checkable_outcome: 0.99, objective_fits_request: { type: "choice", choice: "different",
    probabilities: { same_outcome: .02, narrower: .08, different: .9 }, confidence: .95 }, acceptance_checkable: 0.02 };
  const conversation = createConversation("Start", "spark");
  const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
  addMessage(conversation.id, "user", REQUEST, { runId: entry.run.id });
  await executeRun(entry, event => { if (event.type === "stage") stages.push(event); });

  const step = stages.findLast(event => event.label === "Checking the plan with Jev");
  assert.ok(step, "the reading is visible in the run's activity");
  assert.equal(step.state, "warning");
  assert.match(step.detail, /aiming at a different outcome/);
  assert.match(step.detail, /The run continues/);
  assert.equal(getRun(entry.run.id).status, "needs_review", "The incomplete evidence gate decides the run, not the advisory plan opinion");
  assert.match(getRun(entry.run.id).error, /Not yet proven: r1 \(needs a check/);
});

// Terminal-Bench, 2026-12-20: "Checking the plan with Jev: The reviewer did not answer" stood in the activity of 9 of
// 11 trials, all run with TYPESAFE_ENABLED=false. Nobody had been asked: the step was shown before the switch was read.
test("with Jev off, or its checks before the work off, a contract shows no plan check in the activity", async () => {
  const contract = { objective: "Raise the Send button's contrast.", scope: [], constraints: [],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [] }],
    acceptance: ["The button's contrast is at least 4.5:1"], checks: [], decisions: [], risks: [] };
  const model = (body, response) => body.messages.some(message => message.role === "tool" && message.name === "set_task_contract")
    ? reply(response, { content: "Raised it." }) : reply(response, { calls: [{ name: "set_task_contract", args: contractInput(contract) }] });
  const planSteps = async () => {
    const stages = [], conversation = createConversation("Start", "spark");
    const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "test-model");
    addMessage(conversation.id, "user", REQUEST, { runId: entry.run.id });
    await executeRun(entry, event => { if (event.type === "stage") stages.push(event); });
    assert.ok(listMessages(conversation.id).some(row => row.name === "set_task_contract"), "the contract was written");
    return stages.filter(event => event.label === "Checking the plan with Jev");
  };
  const { jev, judge } = await setup(model);
  const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
  // Jev's own switch, as the benchmark had it.
  process.env.TYPESAFE_ENABLED = "false";
  assert.deepEqual(await planSteps(), []);
  // Jev on, its checks before the work off.
  process.env.TYPESAFE_ENABLED = "true";
  saveHarnessSettings({ ...harnessSettings(), typeSafeEnabled: true, jevStartChecks: false });
  assert.deepEqual(await planSteps(), []);
  assert.equal(jev.requests.some(item => "acceptance_checkable" in item.questions), false, "and nobody was asked");
  // Both on: the step is there, with the reviewer's reading.
  saveHarnessSettings({ ...harnessSettings(), jevStartChecks: true });
  judge.values = { objective_fits_request: "same_outcome", acceptance_checkable: 0.95 };
  const shown = await planSteps();
  assert.deepEqual(shown.map(event => event.state), ["active", "done"]);
  assert.doesNotMatch(shown.at(-1).detail, /did not answer/, "a reading, not the line for a reviewer that gave none");
  assert.equal(jev.requests.filter(item => "acceptance_checkable" in item.questions).length, 1);
  // Jev on and an answer it cannot use: reported as before, as a reviewer that did not answer.
  judge.values = {};
  const silent = await planSteps();
  assert.deepEqual(silent.map(event => [event.state, event.detail]), [["active", undefined], ["done", "The reviewer did not answer; the run is unchanged."]]);
});

test("the specialist judgment fills the keyword router's silence, and only where it is silent", async () => {
  const { judge, jev } = await setup(ANSWER);
  saveBot({ name: "Picaso", description: "Draws and paints illustrations", instructions: "You illustrate.", handoffs: true,
    endpoint: "test", model: "test-model", avatar: "P", color: "#8a5cf6", teammates: [] });
  const spark = "spark";
  const roster = (await import("../lib/team/bots.ts")).bots();
  const picaso = roster.find(bot => bot.name === "Picaso");
  saveBot({ ...roster.find(bot => bot.id === spark), teammates: [picaso.id] });

  // A request the regexes cannot classify: no specialty word in it at all.
  const vague = "Make me something nice for the wall above my desk, roughly A2 and fairly colourful.";
  assert.equal(suggestBot({ botId: spark, message: vague }), null, "the words decide nothing here");

  judge.values = { route_specialist: { type: "choice", choice: "bot_1", probabilities: { keep_current: .1, bot_1: .9 }, confidence: .9 } };
  const offered = await judgedSuggestion({ botId: spark, message: vague });
  assert.equal(offered.bot.id, picaso.id);
  assert.match(offered.reason, /reviewer's reading of the request, not a keyword match/);
  assert.equal(jev.requests.at(-1).state.team_members[0].option, "bot_1", "options are numbered, never bot ids");
  assert.equal(jev.requests.at(-1).state.team_members[0].instructions, undefined, "a bot's private prompt is never sent");

  // Keeping the current bot, and a judgment under the floor, both mean no offer.
  judge.values = { route_specialist: "keep_current" };
  assert.equal(await judgedSuggestion({ botId: spark, message: vague }), null);
  judge.values = { route_specialist: { type: "choice", choice: "bot_1", probabilities: { keep_current: .45, bot_1: .55 }, confidence: .4 } };
  assert.equal(await judgedSuggestion({ botId: spark, message: vague }), null, "an unsure judgment is not an offer");

  // Short messages and continuations are never judged.
  const before = jev.requests.length;
  assert.equal(await judgedSuggestion({ botId: spark, message: "and again" }), null);
  assert.equal(jev.requests.length, before, "no round trip for small talk");
});
