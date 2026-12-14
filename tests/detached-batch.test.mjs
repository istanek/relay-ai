// The user writes while teammates work (lib/team/detachedBatch.ts): the owner stops waiting for them and answers, with
// or without "Send now", and the teammates go on. The owner only reads meanwhile, the run collects the teammates'
// results once the owner has answered, and a run that ends stops them.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { runChat } from "../lib/agent/llm.ts";
import { delegatedRuns } from "../lib/team/delegation.ts";
import { abandonDetachedBatch, detachedBatch, TEAMMATES_CONTINUE, TEAMMATES_WORKING, userWrote } from "../lib/team/detachedBatch.ts";
import { INTERRUPTED_BY_USER, interruptStep, queueMessage, takeQueuedMessages } from "../lib/agent/steering.ts";
import { isRunRecord } from "../lib/agent/runLoopDispatch.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { STOPPED_BY_OWNER } from "../lib/team/detachedBatch.ts";
import { getBot } from "../lib/team/bots.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkDetachedBatches; delete globalThis.sparkSteeringSteps; delete globalThis.sparkTeammateWaits;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const OWNER = "Coordinate the team.";
const TASKS = [{ bot_id: "coder", title: "One", prompt: "Task one: report." }, { bot_id: "coder", title: "Two", prompt: "Task two: report." }];
const users = body => body.messages.filter(message => message.role === "user").map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content));
const ownerRequest = body => users(body).some(text => text.includes(OWNER));
/** Teammates whose model does not answer until released; `owner` answers the owner's requests. */
function team(owner = (_body, response) => reply(response, { content: "Nothing to do." })) {
  const held = [], state = { open: false, arrived: 0 };
  const handler = (body, response, count) => {
    if (ownerRequest(body)) return owner(body, response, count);
    const task = /Task (one|two)/.exec(users(body).join("\n"))?.[0] ?? "Task";
    state.arrived++;
    const answer = () => reply(response, { content: `${task} is done.` });
    if (state.open) answer(); else held.push(answer);
  };
  return { handler, state, release: () => { state.open = true; for (const answer of held.splice(0)) answer(); } };
}
/** extra: more of the environment; the loop tests state how many requests the connection serves at once. */
async function setup(handler, extra = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...extra });
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", OWNER, { runId: entry.run.id });
  cleanups.push(async () => {
    await abandonDetachedBatch(entry.run.id, new Error("The test ended."));
    if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); }
    entry.dispose();
  });
  // A step of the run, as the loop's round has one: interrupting it is "Send now".
  const step = () => {
    const controller = new AbortController();
    return { interrupt: () => controller.abort(Object.assign(new Error(INTERRUPTED_BY_USER), { name: "AbortError", interrupted: true })),
      context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, bot: getBot("spark"),
        signal: AbortSignal.any([entry.controller.signal, controller.signal]) } };
  };
  return { temp, provider, entry, conversation, step };
}
async function until(predicate) {
  for (let n = 0; n < 800; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error("The condition was not reached.");
}
const statuses = runId => delegatedRuns(runId).map(run => run.status);

test("a batch nobody interrupts is awaited as before, and nothing is kept", async () => {
  const mates = team(), s = await setup(mates.handler);
  mates.release();
  const done = await executeTool("delegate_tasks", { tasks: TASKS }, s.step().context);
  assert.deepEqual(done.result.workers.map(worker => [worker.status, worker.answer]), [["completed", "Task one is done."], ["completed", "Task two is done."]]);
  assert.equal(detachedBatch(s.entry.run.id), undefined);
});

test("a step the user interrupts returns while the teammates go on; the owner only reads until the run has collected them", async () => {
  const mates = team(), s = await setup(mates.handler), first = s.step();
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, first.context);
  await until(() => mates.state.arrived > 0);
  first.interrupt();
  const interrupted = await delegating, { teammates, ...told } = interrupted.result;
  assert.deepEqual(told, { cancelled: true, teammates_still_working: ["One", "Two"], note: TEAMMATES_CONTINUE });
  // How each teammate stands, in names, a state and times: what the owner needs to answer "who is doing what".
  assert.deepEqual(teammates.map(mate => [mate.title, mate.bot, mate.state]), [["One", "Forge", "working"], ["Two", "Forge", "working"]]);
  assert.ok(teammates.every(mate => typeof mate.doing === "string" && mate.minutes >= 0), JSON.stringify(teammates));
  assert.equal(interrupted.detail, "2 teammates keep working; their results arrive after the reply");
  assert.deepEqual(statuses(s.entry.run.id), ["running", "running"], "nobody was stopped");
  assert.equal(s.entry.controller.signal.aborted, false);
  assert.deepEqual([detachedBatch(s.entry.run.id).titles, detachedBatch(s.entry.run.id).finished], [["One", "Two"], false]);

  // The owner's next step: it reads and keeps its plan, and nothing else, a new batch included.
  const next = s.step();
  assert.ok((await executeTool("list_files", {}, next.context)).result);
  await assert.rejects(() => executeTool("write_file", { path: "notes.txt", content: "x" }, next.context), { message: TEAMMATES_WORKING });
  await assert.rejects(() => executeTool("run_command", { command: "echo no", outputs: [] }, next.context), { message: TEAMMATES_WORKING });
  await assert.rejects(() => executeTool("delegate_tasks", { tasks: TASKS }, next.context), { message: TEAMMATES_WORKING });

  // The run's own call, without tasks: it waits for the teammates and returns what the interrupted call would have.
  const collecting = executeTool("delegate_tasks", {}, next.context);
  mates.release();
  const collected = await collecting;
  assert.deepEqual(collected.result.workers.map(worker => [worker.title, worker.status, worker.answer]),
    [["One", "completed", "Task one is done."], ["Two", "completed", "Task two is done."]]);
  assert.equal(collected.detail, "2 delegated workers returned; review each status and evidence.");
  assert.deepEqual([detachedBatch(s.entry.run.id), statuses(s.entry.run.id)], [undefined, ["completed", "completed"]]);
  // With the results delivered the owner works as before.
  assert.equal((await executeTool("write_file", { path: "notes.txt", content: "x" }, s.step().context)).result.path, "notes.txt");
});

test("a message the user writes while the owner waits ends the wait by itself: no Send now, and the step is not interrupted", async () => {
  const mates = team(), s = await setup(mates.handler), first = s.step();
  assert.equal(userWrote(s.entry.run.id), false, "a run that is not waiting for teammates is left alone");
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, first.context);
  await until(() => mates.state.arrived > 0);
  queueMessage(s.conversation.id, s.entry.run.id, "How far are they?");
  assert.deepEqual((await delegating).result.teammates_still_working, ["One", "Two"]);
  assert.deepEqual([first.context.signal.aborted, statuses(s.entry.run.id)], [false, ["running", "running"]]);
  // Until the loop has delivered the message, the collection does not wait either: the owner answers first.
  assert.deepEqual((await executeTool("delegate_tasks", {}, s.step().context)).result.teammates_still_working, ["One", "Two"]);
  assert.equal(takeQueuedMessages(s.entry.run.id).length, 1);
  // The owner has answered and the run waits for the teammates: a second message ends that wait too.
  const collecting = executeTool("delegate_tasks", {}, s.step().context);
  queueMessage(s.conversation.id, s.entry.run.id, "And now?");
  assert.deepEqual((await collecting).result.teammates_still_working, ["One", "Two"]);
  takeQueuedMessages(s.entry.run.id);
  const last = executeTool("delegate_tasks", {}, s.step().context);
  mates.release();
  assert.deepEqual((await last).result.workers.map(worker => worker.status), ["completed", "completed"]);
  assert.equal(userWrote(s.entry.run.id), false, "the wait is over");
});

test("a message that was already waiting when the batch starts: the teammates start and the owner answers first", async () => {
  const mates = team(), s = await setup(mates.handler);
  queueMessage(s.conversation.id, s.entry.run.id, "Before you go on: use metric units.");
  const started = await executeTool("delegate_tasks", { tasks: TASKS }, s.step().context);
  assert.deepEqual(started.result.teammates_still_working, ["One", "Two"]);
  assert.deepEqual(statuses(s.entry.run.id), ["running", "running"]);
});

test("interrupted again while it collects, the run leaves the teammates working again; results that are ready are returned at once", async () => {
  const mates = team(), s = await setup(mates.handler), first = s.step();
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, first.context);
  await until(() => mates.state.arrived > 0);
  first.interrupt(); await delegating;
  const second = s.step(), collecting = executeTool("delegate_tasks", {}, second.context);
  second.interrupt();
  assert.deepEqual((await collecting).result.teammates_still_working, ["One", "Two"]);
  assert.deepEqual(statuses(s.entry.run.id), ["running", "running"]);
  mates.release();
  await detachedBatch(s.entry.run.id).results;
  assert.equal(detachedBatch(s.entry.run.id).finished, true, "finished, and kept until it is collected");
  await assert.rejects(() => executeTool("write_file", { path: "notes.txt", content: "x" }, s.step().context), { message: TEAMMATES_WORKING },
    "results nobody has read yet: the owner still only reads");
  const collected = await executeTool("delegate_tasks", {}, s.step().context);
  assert.deepEqual(collected.result.workers.map(worker => worker.status), ["completed", "completed"]);
});

test("Stop stops the teammates, and a run that ends while they work does not leave them working", async () => {
  const mates = team(), s = await setup(mates.handler), first = s.step();
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, first.context);
  await until(() => mates.state.arrived > 0);
  first.interrupt(); await delegating;
  stopRun(s.entry.run.id);
  await detachedBatch(s.entry.run.id).results;
  assert.ok(statuses(s.entry.run.id).every(status => status !== "running" && status !== "completed"), JSON.stringify(statuses(s.entry.run.id)));
  assert.equal(await abandonDetachedBatch(s.entry.run.id, new Error("ended")), true);
  assert.equal(await abandonDetachedBatch(s.entry.run.id, new Error("ended")), false, "nothing is kept any more");
});

test("a run that ends by itself stops the teammates that still work for it", async () => {
  const mates = team(), s = await setup(mates.handler), first = s.step();
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, first.context);
  await until(() => mates.state.arrived > 0);
  first.interrupt(); await delegating;
  assert.equal(await abandonDetachedBatch(s.entry.run.id, Object.assign(new Error("The owner's run ended before these teammates returned."), { name: "AbortError" })), true);
  assert.ok(statuses(s.entry.run.id).every(status => status !== "running"), JSON.stringify(statuses(s.entry.run.id)));
  assert.equal(s.entry.controller.signal.aborted, false, "the owner's run was not stopped by it");
  assert.equal(detachedBatch(s.entry.run.id), undefined);
});

test("through the run loop: Send now during a batch, the owner answers, the teammates finish, and the task goes on with their results", async () => {
  let s, interrupted = false;
  const tools = body => body.messages.filter(message => message.role === "tool").map(message => String(message.content));
  const mates = team((body, response) => {
    const seen = tools(body);
    if (!seen.length) return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: TASKS } }] });
    if (!seen.some(text => text.includes("is done."))) {
      // The owner answers the user; the teammates' model answers a moment later.
      setTimeout(() => mates.release(), 300);
      return reply(response, { content: "Two teammates are still on it." });
    }
    reply(response, { content: "Both tasks are done." });
  });
  // A connection that serves several requests: the owner's reply does not wait for a teammate's request to end.
  s = await setup(mates.handler, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" });
  const sendNow = until(() => mates.state.arrived > 0).then(() => {
    queueMessage(s.conversation.id, s.entry.run.id, "How far are they?");
    interrupted = interruptStep(s.conversation.id, s.entry.run.id);
  });
  const outcome = await runChat(s.conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: s.temp.path, runId: s.entry.run.id,
    signal: s.entry.controller.signal });
  await sendNow;
  assert.equal(interrupted, true); assert.equal(outcome.status, "completed");
  assert.deepEqual(statuses(s.entry.run.id), ["completed", "completed"], "the teammates finished their tasks");
  assert.equal(detachedBatch(s.entry.run.id), undefined);

  const rows = listMessages(s.conversation.id), delegations = rows.filter(row => row.role === "tool" && row.name === "delegate_tasks");
  assert.deepEqual(delegations.map(row => row.state), ["stopped", "done"]);
  const first = JSON.parse(delegations[0].content);
  assert.deepEqual([first.cancelled, first.teammates_still_working, first.note, first.cancellationReason], [true, ["One", "Two"], TEAMMATES_CONTINUE, INTERRUPTED_BY_USER]);
  assert.deepEqual(JSON.parse(delegations[1].content).workers.map(worker => [worker.title, worker.status, worker.answer]),
    [["One", "completed", "Task one is done."], ["Two", "completed", "Task two is done."]]);
  // The order of the chat: the batch, the user's message, the owner's reply, the run's own collection, the final answer.
  const told = rows.filter(row => row.role === "user" || (row.role === "assistant" && row.content.trim())).map(row => row.content);
  assert.deepEqual(told, [OWNER, "How far are they?", "Two teammates are still on it.", "Both tasks are done."]);
  const collection = rows.find(row => row.role === "assistant" && isRunRecord(row));
  assert.match(JSON.parse(collection.tool_calls)[0].id, /^team_/, "the collection is a call the run made, not the model");

  const owner = s.provider.requests.filter(ownerRequest);
  assert.equal(owner.length, 3, "three requests of the owner: the batch, the reply to the user, the answer on the results");
  const second = owner[1].messages.filter(message => message.role !== "system");
  assert.deepEqual(second.slice(-3).map(message => message.role), ["assistant", "tool", "user"]);
  assert.ok(second.at(-2).content.includes(TEAMMATES_CONTINUE)); assert.equal(second.at(-1).content, "How far are they?");
  assert.ok(tools(owner[2]).some(text => text.includes("Task one is done.") && text.includes("Task two is done.")), "the next request carries the teammates' results");
});

test("on a connection that serves one request at a time the owner's reply waits its turn at the model, and the batch still finishes", async () => {
  let s, interrupted = false;
  const tools = body => body.messages.filter(message => message.role === "tool").map(message => String(message.content));
  // Teammates answer after a moment each; nothing is held back, so the one lane is never blocked for good.
  const handler = (body, response) => {
    if (!ownerRequest(body)) {
      const task = /Task (one|two)/.exec(users(body).join("\n"))?.[0] ?? "Task";
      if (!interrupted) { queueMessage(s.conversation.id, s.entry.run.id, "How far are they?"); interrupted = interruptStep(s.conversation.id, s.entry.run.id); }
      return void setTimeout(() => reply(response, { content: `${task} is done.` }), 300);
    }
    const seen = tools(body);
    if (!seen.length) return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: TASKS } }] });
    reply(response, { content: seen.some(text => text.includes("is done.")) ? "Both tasks are done." : "Two teammates are still on it." });
  };
  s = await setup(handler);
  const outcome = await runChat(s.conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: s.temp.path, runId: s.entry.run.id,
    signal: s.entry.controller.signal });
  assert.deepEqual([interrupted, outcome.status, statuses(s.entry.run.id), detachedBatch(s.entry.run.id)], [true, "completed", ["completed", "completed"], undefined]);
  const rows = listMessages(s.conversation.id);
  assert.deepEqual(rows.filter(row => row.role === "tool" && row.name === "delegate_tasks").map(row => row.state), ["stopped", "done"]);
  assert.deepEqual(rows.filter(row => row.role === "user" || (row.role === "assistant" && row.content.trim())).map(row => row.content),
    [OWNER, "How far are they?", "Two teammates are still on it.", "Both tasks are done."]);
});

test("a run at its last round does not wait for the teammates: it closes, and they are stopped with it", async () => {
  let s;
  const tools = body => body.messages.filter(message => message.role === "tool").map(message => String(message.content));
  const mates = team((body, response) => tools(body).length ? reply(response, { content: "Out of rounds; the teammates had not returned." })
    : reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: TASKS } }] }));
  s = await setup(mates.handler, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" });
  const sendNow = until(() => mates.state.arrived > 0).then(() => {
    queueMessage(s.conversation.id, s.entry.run.id, "Stop there and tell me what you have.");
    interruptStep(s.conversation.id, s.entry.run.id);
  });
  const outcome = await runChat(s.conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: s.temp.path, runId: s.entry.run.id,
    signal: s.entry.controller.signal, maxRounds: 2 });
  await sendNow;
  assert.ok(["completed", "needs_review", "budget_exhausted"].includes(outcome.status), outcome.status);
  assert.equal(detachedBatch(s.entry.run.id), undefined);
  assert.ok(statuses(s.entry.run.id).every(status => status !== "running"), JSON.stringify(statuses(s.entry.run.id)));
  assert.equal(listMessages(s.conversation.id).filter(row => row.role === "tool" && row.name === "delegate_tasks").length, 1, "nothing was collected");
});

test("through the run loop without Send now: a message written while the teammates work is answered, and the task goes on with their results", async () => {
  let s;
  const tools = body => body.messages.filter(message => message.role === "tool").map(message => String(message.content));
  const mates = team((body, response) => {
    const seen = tools(body);
    if (!seen.length) return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: TASKS } }] });
    if (!seen.some(text => text.includes("is done."))) { setTimeout(() => mates.release(), 300); return reply(response, { content: "Two teammates are still on it." }); }
    reply(response, { content: "Both tasks are done." });
  });
  s = await setup(mates.handler, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" });
  const wrote = until(() => mates.state.arrived > 0).then(() => queueMessage(s.conversation.id, s.entry.run.id, "How far are they?"));
  const outcome = await runChat(s.conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: s.temp.path, runId: s.entry.run.id,
    signal: s.entry.controller.signal });
  await wrote;
  assert.deepEqual([outcome.status, statuses(s.entry.run.id), detachedBatch(s.entry.run.id)], ["completed", ["completed", "completed"], undefined]);
  const rows = listMessages(s.conversation.id), delegations = rows.filter(row => row.role === "tool" && row.name === "delegate_tasks");
  assert.deepEqual(delegations.map(row => row.state), ["stopped", "done"]);
  const first = JSON.parse(delegations[0].content);
  assert.deepEqual([first.teammates_still_working, first.note, first.cancellationReason], [["One", "Two"], TEAMMATES_CONTINUE, undefined],
    "nothing was interrupted, so the result does not say so");
  assert.deepEqual(rows.filter(row => row.role === "user" || (row.role === "assistant" && row.content.trim())).map(row => row.content),
    [OWNER, "How far are they?", "Two teammates are still on it.", "Both tasks are done."]);
  const second = s.provider.requests.filter(ownerRequest)[1].messages.filter(message => message.role !== "system");
  assert.deepEqual(second.slice(-3).map(message => message.role), ["assistant", "tool", "user"]);
  assert.equal(second.at(-1).content, "How far are they?");
});

test("the owner can stop one teammate of the batch it keeps: the tool is offered only then, and the others go on", async () => {
  const mates = team(), s = await setup(mates.handler, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" }), first = s.step();
  const offered = bot => availableTools(bot, s.conversation.id).some(tool => tool.function.name === "stop_teammate");
  assert.equal(offered(getBot("spark")), false, "nobody to stop: the tool is not in the catalog");
  await assert.rejects(() => executeTool("stop_teammate", { title: "One" }, first.context), { message: "No teammates are working for this run; nothing was stopped." });
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, first.context);
  await until(() => mates.state.arrived > 1);
  first.interrupt(); await delegating;
  assert.equal(offered(getBot("spark")), true);
  // A saved toolset that has delegate_tasks has it too; one without does not.
  assert.deepEqual([offered({ ...getBot("spark"), tools: ["read_file", "delegate_tasks"] }), offered({ ...getBot("spark"), tools: ["read_file"] })], [true, false]);
  const next = s.step();
  await assert.rejects(() => executeTool("stop_teammate", { title: "Three" }, next.context),
    { message: 'No working teammate has the task "Three". Working now: "One", "Two". Nothing was stopped.' });
  const stopped = await executeTool("stop_teammate", { title: " two " }, next.context);
  assert.equal(stopped.result.stopped, "Two"); assert.equal(stopped.detail, 'Stopped the teammate working on "Two"');
  const collecting = executeTool("delegate_tasks", {}, next.context);
  mates.release();
  const workers = (await collecting).result.workers;
  assert.deepEqual(workers.map(worker => [worker.title, worker.status]), [["One", "completed"], ["Two", "stopped"]]);
  assert.equal(workers[1].error, STOPPED_BY_OWNER, "the result says who stopped it");
  assert.equal(offered(getBot("spark")), false, "collected: nobody is left to stop");
  assert.equal(s.entry.controller.signal.aborted, false);
});

test("the user stops one teammate from the Team view: the others go on, and the owner reads who stopped it", async () => {
  const mates = team(), s = await setup(mates.handler, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" });
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, s.step().context);
  await until(() => mates.state.arrived > 1);
  // What the button does: the run's Stop route, for the teammate's run.
  const one = delegatedRuns(s.entry.run.id).find(run => run.title === "One");
  stopRun(one.id);
  await until(() => getRun(one.id).status !== "running");
  assert.deepEqual([statuses(s.entry.run.id).filter(status => status === "running").length, getRun(s.entry.run.id).status], [1, "running"], "the other and the owner go on");
  mates.release();
  const workers = (await delegating).result.workers;
  assert.deepEqual(workers.map(worker => [worker.title, worker.status]), [["One", "stopped"], ["Two", "completed"]]);
  assert.equal(workers[0].error, "Stopped by the user.");
});
