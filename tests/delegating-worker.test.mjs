// A teammate that may give parts of its task to teammates of its own (owner's sign-off, 2026-12-14; the plan's "a worker
// that delegates further"). The owner marks the task with delegate: true; the teammates below it only read, nobody
// below them delegates, and every run of the tree draws on the task's one allowance.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asCommandWorker, asDelegatingSpecialist, asDelegatingWorker, asSpecialist, asWorker, DELEGATING_SPECIALIST_NOTE, DELEGATING_WORKER_NOTE, delegatesFurther,
  executionPolicy, executionRole, isWorker, runsCommands, specialistOutputs, WORKER_INSTRUCTION, workerInstruction, workerToolAllowed, workerToolRefusal,
} from "../lib/team/workerPolicy.ts";
import { teamActivityPresentation } from "../lib/client/teamActivityPresentation.ts";
import { readingNote } from "../lib/team/readingAllowance.ts";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { delegatedRuns } from "../lib/team/delegation.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { teamActivitySnapshot } from "../lib/team/teamActivitySnapshot.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { getBot, personaInstruction, bots } from "../lib/team/bots.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkDetachedBatches; delete globalThis.sparkTeammateWaits; delete globalThis.sparkReadingAllowances;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

test("a consultation whose task lets it delegate gains delegate_tasks and nothing else", () => {
  assert.equal(delegatesFurther(), false, "an owner is not a worker");
  asDelegatingWorker(() => {
    assert.deepEqual([executionRole(), isWorker(), delegatesFurther(), runsCommands()], ["consultation", true, true, false], "it is a consultation in every other respect");
    assert.deepEqual([executionPolicy().mayDelegate, executionPolicy().verifiesArtifacts], [false, false], "the consultation's own row is unchanged");
    assert.equal(workerToolAllowed("delegate_tasks"), true);
    for (const kept of ["read_file", "list_files", "search_files", "browser", "update_plan"]) assert.equal(workerToolAllowed(kept), true, kept);
    for (const refused of ["write_file", "edit_file", "run_command", "ensure_runtime", "verify_task", "memory", "mcp_call", "schedule_task", "handoff_to_bot",
      "dispatch_coding_worker"]) assert.equal(workerToolAllowed(refused), false, refused);
    assert.match(workerToolRefusal(), /^This delegated worker may read, search, use the browser and give reading tasks to teammates of its own\./);
    assert.equal(workerInstruction(), WORKER_INSTRUCTION + DELEGATING_WORKER_NOTE);
    assert.match(DELEGATING_WORKER_NOTE, /That replaces what is said above about not delegating\./);
  });
  // Every other worker is as it was: none of them delegates.
  for (const [name, scope] of [["consultation", asWorker], ["commands", asCommandWorker], ["specialist", work => asSpecialist(["notes.txt"], work)]]) {
    scope(() => assert.deepEqual([delegatesFurther(), workerToolAllowed("delegate_tasks")], [false, false], name));
  }
  asCommandWorker(() => assert.deepEqual([runsCommands(), workerToolAllowed("run_command")], [true, true], "a command worker still runs commands"));
});

test("a specialist whose task lets it delegate gains delegate_tasks and is a specialist in every other respect", () => {
  // Owner's sign-off, 2026-12-15: "Ano, povol", asked whether a delegating teammate may also write the file it was given.
  const plain = asSpecialist(["report.md"], () => ({ told: workerInstruction(), refusal: workerToolRefusal() }));
  asDelegatingSpecialist(["report.md"], () => {
    assert.deepEqual([executionRole(), isWorker(), delegatesFurther(), runsCommands()], ["specialist", true, true, false]);
    assert.deepEqual(specialistOutputs(), ["report.md"], "its files are the ones it was given");
    assert.deepEqual([executionPolicy().mayDelegate, executionPolicy().verifiesArtifacts], [false, false], "the specialist's own row is unchanged");
    for (const allowed of ["delegate_tasks", "write_file", "edit_file", "read_file", "browser"]) assert.equal(workerToolAllowed(allowed), true, allowed);
    for (const refused of ["run_command", "ensure_runtime", "verify_task", "memory", "mcp_call", "schedule_task", "handoff_to_bot", "dispatch_coding_worker"]) {
      assert.equal(workerToolAllowed(refused), false, refused);
    }
    assert.equal(workerInstruction(), plain.told + DELEGATING_SPECIALIST_NOTE, "the specialist's instruction, then what it may also do");
    assert.match(DELEGATING_SPECIALIST_NOTE, /They only read and advise: give them no outputs and no commands, and they cannot delegate further\./);
    assert.match(DELEGATING_SPECIALIST_NOTE, /That replaces what is said above about not delegating\. .* write your files from it\.$/);
    assert.match(workerToolRefusal(), /^This specialist may read, use the browser, generate images, write its assigned files and give reading tasks/);
  });
  assert.match(plain.refusal, /^A specialist may read, use the browser, generate images and write its assigned files only\./, "a plain specialist is told what it was");
  assert.ok(!plain.told.includes("delegate_tasks"), "and nothing about delegating");
});

test("the delegation tool offers delegate on a task, and a delegating teammate is told whom it may give reading tasks to", () => {
  useProvider("http://127.0.0.1:1/v1");
  const definition = availableTools().find(tool => tool.function.name === "delegate_tasks").function;
  assert.deepEqual(definition.parameters.properties.tasks.items.properties.delegate, { type: "boolean", description: "May split its task among readers; not with commands." });
  assert.ok(definition.description.includes("With delegate:true it may split its task among readers; no deeper."), definition.description);
  assert.ok(!definition.description.includes("No nesting"));
  const forge = getBot("coder"), roster = bots();
  const told = personaInstruction(forge, roster, true, true), plain = personaInstruction(forge, roster, true);
  assert.ok(told.startsWith(plain), "the worker's persona is as before, and the readers follow it");
  assert.match(told, /You may give reading tasks with delegate_tasks to \(bot_id: name, specialty\):\n- coder: yourself, for an independent part\n- spark: Spark, /);
  assert.match(told, /\nEach may open at most 10 pages for its part: give each a part it can cover with that\.$/, "and how much each of them may read");
  assert.ok(!plain.includes("delegate_tasks"), "a worker that may not delegate is told nothing about it");
  // The teammate's own tool list still decides.
  const offers = bot => asDelegatingWorker(() => availableTools(bot)).some(tool => tool.function.name === "delegate_tasks");
  assert.deepEqual([offers(forge), offers({ ...forge, tools: ["read_file", "list_files"] })], [true, false]);
  assert.equal(asWorker(() => availableTools(forge)).some(tool => tool.function.name === "delegate_tasks"), false);
});

// From here on the whole path, with a model for each run of the tree. The lead is the teammate whose task may delegate.
const text = body => body.messages.filter(message => message.role === "user").map(message => typeof message.content === "string" ? message.content : "").join("\n");
const offered = (body, name) => (body.tools ?? []).some(tool => tool.function.name === name);
const toolRows = body => body.messages.filter(message => message.role === "tool").map(message => String(message.content));
/** lead: what the lead's first request answers with. Readers answer "<Part> read."; `seen` records each request. */
function tree(lead, seen = []) {
  return (body, response) => {
    const user = text(body), part = /Part (one|two|three|four)/.exec(user)?.[0];
    seen.push({ who: part ?? (user.includes("Task lead") ? "lead" : "other"), delegate: offered(body, "delegate_tasks"), told: JSON.stringify(body.messages).includes("give parts of it to up to three teammates"),
      allowances: [...(globalThis.sparkReadingAllowances?.values() ?? [])].map(allowance => allowance.limit), note: user.includes("Reading allowance:") });
    if (part) return reply(response, { content: `${part} read.` });
    const rows = toolRows(body);
    if (!rows.length) return lead(response);
    reply(response, { content: `Lead report: ${rows.join(" ").includes("Part one read.") ? "both parts read" : "no parts"}.` });
  };
}
const PARTS = [{ bot_id: "coder", title: "One", prompt: "Part one: read the notes." }, { bot_id: "reviewer", title: "Two", prompt: "Part two: read the tests." }];
const split = tasks => response => reply(response, { calls: [{ name: "delegate_tasks", args: { tasks } }] });
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model"), events = [];
  addMessage(conversation.id, "user", "Have a teammate lead the review.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { temp, provider, entry, events,
    context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark"), emit: event => events.push(event) } };
}
const leadTask = (more = {}) => ({ bot_id: "coder", title: "Lead", prompt: "Task lead: review the project and split the reading.", delegate: true, ...more });

test("a teammate whose task says delegate gives reading tasks to teammates of its own and reports their findings as its own", async () => {
  const seen = [], s = await setup(tree(split(PARTS), seen));
  const done = await executeTool("delegate_tasks", { tasks: [leadTask()] }, s.context);
  const [lead] = done.result.workers;
  assert.deepEqual([lead.status, lead.answer], ["completed", "Lead report: both parts read."], lead.error);
  const readers = delegatedRuns(lead.runId);
  // Started in the same millisecond, so their order in the list is not fixed.
  assert.deepEqual(readers.map(run => `${run.title} ${run.status}`).sort(), ["One completed", "Two completed"]);
  assert.deepEqual(delegatedRuns(s.entry.run.id).map(run => run.title), ["Lead"], "the owner has one teammate; the readers are the lead's");
  // What each run of the tree was offered and told.
  const first = who => seen.find(request => request.who === who);
  assert.deepEqual([first("lead").delegate, first("lead").told], [true, true], "the lead has the tool and is told what it is for");
  for (const part of ["Part one", "Part two"]) assert.deepEqual([first(part).delegate, first(part).told], [false, false], `${part}: a reader does not delegate`);
  // One task, one allowance: every run of the tree is an attempt of the owner's task.
  const task = taskContext(s.entry.run.id).taskId;
  assert.deepEqual([lead.runId, ...readers.map(run => run.id)].map(id => taskContext(id).taskId), [task, task, task]);
  // Nothing runs out of sight: the readers' steps reach the owner's chat, and the team panel shows the whole tree.
  const steps = s.events.filter(event => event.type === "stage").map(event => event.id);
  for (const run of readers) assert.ok(steps.includes(run.id), `the step of ${run.title} reached the owner's chat`);
  const nodes = teamActivitySnapshot(s.entry.run.id).nodes.map(node => node.runId ?? node.id);
  for (const id of [lead.runId, ...readers.map(run => run.id)]) assert.ok(nodes.includes(id), "the team panel has every run of the tree");
  // A reader below a teammate has a page allowance (owner's word, 2026-12-15): it is told in its assignment, the
  // allowance lasts as long as its run, and the lead, which is the owner's own teammate, has none.
  for (const run of readers) {
    const assignment = listMessages(run.conversation_id).find(row => row.role === "user").content;
    assert.ok(assignment.endsWith(readingNote()), `${run.title} is told its allowance`);
  }
  assert.ok(!listMessages(lead.conversationId).find(row => row.role === "user").content.includes("Reading allowance"), "the lead is not a reader");
  assert.deepEqual([first("lead").note, first("lead").allowances], [false, []], "nothing is granted before the lead delegates");
  for (const part of ["Part one", "Part two"]) {
    assert.equal(first(part).note, true, part);
    assert.ok(first(part).allowances.length >= 1 && first(part).allowances.every(limit => limit === 10), `${part} reads within ten pages`);
  }
  assert.equal(globalThis.sparkReadingAllowances.size, 0, "the allowance ends with the reader's run");
});

test("without delegate on its task a teammate cannot delegate, and is told that it may only read", async () => {
  const seen = [], s = await setup(tree(split(PARTS), seen));
  const done = await executeTool("delegate_tasks", { tasks: [leadTask({ delegate: false })] }, s.context);
  const [lead] = done.result.workers;
  assert.equal(seen.find(request => request.who === "lead").delegate, false, "the tool is not offered");
  assert.deepEqual([lead.status, lead.answer, delegatedRuns(lead.runId).length], ["completed", "Lead report: no parts.", 0]);
  const refused = listMessages(lead.conversationId).find(row => row.role === "tool" && row.name === "delegate_tasks");
  assert.match(JSON.parse(refused.content).error, /^Delegated workers may only read and search/);
});

test("the teammates of a teammate only read: outputs, commands, a third level and a fourth reader are refused before anything starts", async () => {
  for (const [why, tasks, message] of [
    ["a file", [{ ...PARTS[0], outputs: ["notes.txt"] }], /Teammates of a teammate only read and advise: no outputs, no commands and no further delegation\./],
    ["a command", [{ ...PARTS[0], commands: true }], /Teammates of a teammate only read and advise/],
    ["a third level", [{ ...PARTS[0], delegate: true }], /Teammates of a teammate only read and advise/],
    ["four readers", [...PARTS, { bot_id: "coder", title: "Three", prompt: "Part three: read." }, { bot_id: "coder", title: "Four", prompt: "Part four: read." }],
      // The tool's own limit of three refuses it first. Where a connection is set to serve several requests the owner's
      // batch may be wider, and a teammate's own batch is still held to three (delegatingTasks in lib/team/delegation.ts).
      /delegate_tasks\.tasks must be an array with at most 3 items; received 4 items\./],
  ]) {
    const s = await setup(tree(split(tasks)));
    const [lead] = (await executeTool("delegate_tasks", { tasks: [leadTask()] }, s.context)).result.workers;
    const refused = listMessages(lead.conversationId).find(row => row.role === "tool" && row.name === "delegate_tasks");
    assert.match(JSON.parse(refused.content).error, message, why);
    assert.deepEqual([delegatedRuns(lead.runId).length, lead.answer], [0, "Lead report: no parts."], why);
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    closeDb();
  }
});

test("a task that may delegate runs no commands: the owner's batch is refused before anything starts", async () => {
  const s = await setup(tree(split(PARTS)));
  await assert.rejects(() => executeTool("delegate_tasks", { tasks: [leadTask({ commands: true })] }, s.context),
    { message: "A task that may delegate (delegate) runs no commands (commands). Nothing was started." });
  assert.equal(delegatedRuns(s.entry.run.id).length, 0);
});

test("a task with delegate and outputs: the teammate has readers and writes its file from what they return", async () => {
  // Owner's sign-off, 2026-12-15. In their trial that morning the owner bot asked for exactly this, was refused, and ran
  // the teammate twice: once to collect with readers, once to write the file.
  const seen = [];
  const s = await setup((body, response) => {
    const part = /Part (one|two)/.exec(text(body))?.[0], rows = toolRows(body);
    seen.push({ who: part ?? "lead", tools: (body.tools ?? []).map(tool => tool.function.name), told: JSON.stringify(body.messages).includes("write your files from it") });
    if (part) return reply(response, { content: `${part} read.` });
    if (!rows.length) return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: PARTS } }] });
    if (rows.length === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "report.md", content: `# Report\n\n${rows[0].includes("Part one read.") ? "Both parts read." : "No parts."}\n` } }] });
    reply(response, { content: "The report is in report.md." });
  });
  const done = await executeTool("delegate_tasks", { tasks: [leadTask({ outputs: ["report.md"] })] }, s.context);
  const [lead] = done.result.workers;
  assert.deepEqual([lead.status, lead.answer], ["completed", "The report is in report.md."], lead.error);
  assert.equal(readFileSync(join(s.temp.path, "report.md"), "utf8"), "# Report\n\nBoth parts read.\n", "written from what the readers returned");
  const readers = delegatedRuns(lead.runId);
  assert.deepEqual(readers.map(run => `${run.title} ${run.status}`).sort(), ["One completed", "Two completed"]);
  const first = who => seen.find(request => request.who === who);
  assert.deepEqual(["delegate_tasks", "write_file", "run_command"].map(name => first("lead").tools.includes(name)), [true, true, false], "a specialist that also delegates");
  assert.equal(first("lead").told, true, "and is told so");
  for (const part of ["Part one", "Part two"]) {
    assert.deepEqual(["delegate_tasks", "write_file", "run_command"].map(name => first(part).tools.includes(name)), [false, false, false], `${part} only reads`);
  }
  // The teammates below it are held to reading, as below a consultation that delegates.
  await assert.rejects(() => asDelegatingSpecialist(["report.md"], () => executeTool("delegate_tasks", { tasks: [{ ...PARTS[0], outputs: ["notes.txt"] }] },
    { ...s.context, runId: lead.runId, conversationId: lead.conversationId })), /Teammates of a teammate only read and advise|Delegation requires an active parent run/);
  // The Team view: the lead writes files, and its readers are a level below its card.
  const snapshot = teamActivitySnapshot(s.entry.run.id), leadNode = snapshot.nodes.find(node => node.runId === lead.runId);
  assert.equal(leadNode.work, "files");
  const shown = teamActivityPresentation(snapshot);
  assert.deepEqual(shown.nodes.map(node => node.id).sort(), [s.entry.run.id, "agent:coder", "agent:coder>coder", "agent:coder>reviewer"].sort());
});

test("Stop reaches the whole tree: the lead and its readers end with the owner", async () => {
  let release = () => {};
  const held = new Promise(resolve => { release = resolve; });
  const seen = [], s = await setup((body, response) => {
    const part = /Part (one|two)/.exec(text(body))?.[0];
    seen.push(part ?? "lead");
    // The readers' model does not answer until the test lets it.
    if (part) return void held.then(() => reply(response, { content: `${part} read.` }));
    toolRows(body).length ? reply(response, { content: "Lead report." }) : split([PARTS[0]])(response);
  });
  cleanups.push(() => release());
  const delegating = executeTool("delegate_tasks", { tasks: [leadTask()] }, s.context);
  for (let n = 0; n < 800 && !seen.includes("Part one"); n++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(seen.includes("Part one"), "the reader started");
  const leadRun = delegatedRuns(s.entry.run.id)[0], reader = delegatedRuns(leadRun.id)[0];
  assert.deepEqual([getRun(leadRun.id).status, getRun(reader.id).status], ["running", "running"]);
  stopRun(s.entry.run.id);
  await delegating.catch(() => undefined);
  release();
  assert.ok([leadRun.id, reader.id].every(id => getRun(id).status !== "running" && getRun(id).status !== "completed"),
    JSON.stringify([getRun(leadRun.id).status, getRun(reader.id).status]));
});
