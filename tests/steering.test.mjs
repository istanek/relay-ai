import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { runChat } from "../lib/agent/llm.ts";
import { claimLeftovers, queueMessage, queuedMessages, removeQueuedMessage, takeQueuedMessages, QUEUE_LIMIT } from "../lib/agent/steering.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";
import { toTurns } from "../lib/client/chatTurns.ts";
import { GET, POST } from "../app/api/chat/queue/route.ts";
import { runWorkspaceCommand } from "../lib/tools/workspace.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const provider = handler ? await fakeProvider(handler) : null; if (provider) cleanups.push(() => provider.close());
  useProvider(provider?.url ?? "http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  return { temp, provider };
}
function running(temp, title = "Steering") {
  const conv = createConversation(title), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { try { finishRun(entry.run.id, "stopped"); } catch { /* already finished */ } entry.dispose(); });
  return { conv, entry };
}
const request = body => new Request("http://localhost/api/chat/queue", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify(body) });

test("the queue accepts messages only for a running agent of the same conversation, keeps order, and can be withdrawn or claimed", async () => {
  const { temp } = await setup();
  const { conv, entry } = running(temp);
  assert.throws(() => queueMessage(conv.id, entry.run.id, "   "), /Write a message first/);
  assert.throws(() => queueMessage(conv.id, entry.run.id, "x".repeat(20_001)), /at most 20,000 characters/);
  assert.throws(() => queueMessage("other", entry.run.id, "hi"), /no longer running/);
  const first = queueMessage(conv.id, entry.run.id, "  also add tests  "), second = queueMessage(conv.id, entry.run.id, "and update the README");
  assert.equal(first.content, "also add tests");
  assert.deepEqual(queuedMessages(conv.id).map(item => item.content), ["also add tests", "and update the README"]);
  for (let index = 2; index < QUEUE_LIMIT; index++) queueMessage(conv.id, entry.run.id, `item ${index}`);
  assert.throws(() => queueMessage(conv.id, entry.run.id, "one too many"), /At most 10 messages/);
  assert.equal(removeQueuedMessage(conv.id, second.id), true); assert.equal(removeQueuedMessage(conv.id, second.id), false);
  assert.throws(() => claimLeftovers(conv.id), /still running/, "the chat cannot take what the loop may still deliver");
  assert.equal(takeQueuedMessages(entry.run.id).length, QUEUE_LIMIT - 1); assert.deepEqual(queuedMessages(conv.id), []);
  queueMessage(conv.id, entry.run.id, "left behind");
  finishRun(entry.run.id, "stopped");
  assert.throws(() => queueMessage(conv.id, entry.run.id, "too late"), /no longer running/);
  const claimed = claimLeftovers(conv.id);
  assert.deepEqual(claimed.items.map(item => item.content), ["left behind"]); assert.equal(claimed.runStatus, "stopped");
  assert.deepEqual(claimLeftovers(conv.id).items, claimed.items, "claiming is non-destructive until the user explicitly sends or withdraws the draft");
});

test("the queue API follows the same rules and never returns more than the waiting messages", async () => {
  const { temp } = await setup();
  const { conv, entry } = running(temp);
  const queued = await (await POST(request({ action: "queue", conversationId: conv.id, runId: entry.run.id, content: "Use Czech in the report" }))).json();
  assert.equal(queued.queued.content, "Use Czech in the report");
  const listed = await (await GET(new Request(`http://localhost/api/chat/queue?conversationId=${conv.id}`))).json();
  assert.deepEqual(listed.queued.map(item => item.content), ["Use Czech in the report"]);
  assert.equal((await POST(request({ action: "claim", conversationId: conv.id }))).status, 409);
  assert.equal((await POST(request({ action: "queue", conversationId: conv.id, runId: "missing", content: "x" }))).status, 409);
  assert.equal((await POST(request({ action: "teleport", conversationId: conv.id }))).status, 400);
  assert.equal((await POST(new Request("http://localhost/api/chat/queue", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }))).status, 403);
  const removed = await (await POST(request({ action: "remove", conversationId: conv.id, id: queued.queued.id }))).json();
  assert.equal(removed.removed, true);
});

test("a message queued during a tool call reaches the next model request after the tool result, and the run completes", async () => {
  let conv, entry;
  const { temp, provider } = await setup((body, response, count) => {
    if (count === 1) { queueMessage(conv.id, entry.run.id, "Také přidej shrnutí na konec."); return reply(response, { calls: [{ name: "list_files", args: {} }] }); }
    reply(response, { content: "Hotovo, i se shrnutím." });
  });
  ({ conv, entry } = running(temp));
  addMessage(conv.id, "user", "Projdi workspace.", { runId: entry.run.id });
  const events = [];
  const outcome = await runChat(conv.id, event => events.push(event), { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id, signal: entry.controller.signal });
  assert.equal(outcome.status, "completed");
  assert.equal(provider.requests.length, 2);
  const second = provider.requests[1].messages.filter(message => message.role !== "system");
  const roles = second.map(message => message.role);
  assert.deepEqual(roles.slice(-3), ["assistant", "tool", "user"], "provider order: tool calls, their result, then the new user message");
  assert.equal(second.at(-1).content, "Také přidej shrnutí na konec.");
  const delivered = events.filter(event => event.type === "user_message");
  assert.equal(delivered.length, 1); assert.equal(delivered[0].content, "Také přidej shrnutí na konec.");
  const rows = listMessages(conv.id).filter(row => row.role !== "system");
  assert.deepEqual(rows.map(row => row.role), ["user", "assistant", "tool", "user", "assistant"]);
  assert.ok(rows.every(row => row.run_id === entry.run.id), "the delivered message belongs to the same run");
  assert.deepEqual(queuedMessages(conv.id), []);
});

test("a message queued while the model gives its final answer keeps the run going instead of closing the task", async () => {
  let conv, entry;
  const { temp, provider } = await setup((body, response, count) => {
    if (count === 1) { queueMessage(conv.id, entry.run.id, "Ještě to přelož do angličtiny."); return reply(response, { content: "Tady je český text." }); }
    reply(response, { content: "Here is the English text." });
  });
  ({ conv, entry } = running(temp));
  addMessage(conv.id, "user", "Napiš krátký text.", { runId: entry.run.id });
  const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id, signal: entry.controller.signal });
  assert.equal(outcome.status, "completed"); assert.equal(provider.requests.length, 2);
  const second = provider.requests[1].messages.filter(message => message.role !== "system");
  assert.deepEqual(second.slice(-3).map(message => [message.role, message.content]), [["user", "Napiš krátký text."], ["assistant", "Tady je český text."], ["user", "Ještě to přelož do angličtiny."]]);
});

test("the chat view starts a new turn for a delivered message and later events of the run follow it; a reload keeps the receipt on the last turn", () => {
  let state = chatViewReducer(EMPTY_CHAT_VIEW, { type: "runStarted", resume: false });
  state = chatViewReducer(state, { type: "turnAdded", id: "turn-1", question: "Projdi workspace.", attachments: [] });
  const event = (value) => ({ type: "streamEvent", turnId: "turn-1", conversationId: "c1", fallbackBotId: "spark", event: value });
  state = chatViewReducer(state, event({ type: "speaker", messageId: "a1", bot: { id: "spark", name: "Spark", avatar: "S", color: "#000000" } }));
  state = chatViewReducer(state, event({ type: "delta", text: "Dívám se." }));
  state = chatViewReducer(state, event({ type: "user_message", messageId: "u2", queueId: "q1", content: "Také přidej shrnutí." }));
  assert.deepEqual(state.turns.map(turn => [turn.id, turn.question, turn.done]), [["turn-1", "Projdi workspace.", true], ["turn-u2", "Také přidej shrnutí.", false]]);
  state = chatViewReducer(state, event({ type: "speaker", messageId: "a3", bot: { id: "spark", name: "Spark", avatar: "S", color: "#000000" } }));
  state = chatViewReducer(state, event({ type: "delta", text: "Shrnutí hotovo." }));
  state = chatViewReducer(state, event({ type: "run", run: { id: "r1", status: "completed" } }));
  assert.equal(state.turns[0].reply, "Dívám se."); assert.equal(state.turns[1].reply, "Shrnutí hotovo."); assert.equal(state.turns[1].run.id, "r1"); assert.equal(state.turns[0].run, undefined);
  assert.equal(chatViewReducer(state, event({ type: "user_message", messageId: "u2", queueId: "q1", content: "Také přidej shrnutí." })), state, "a replayed delivery does not duplicate the turn");
  state = chatViewReducer(state, { type: "runFinished", turnId: "turn-1" });
  assert.equal(state.turns[1].done, true, "runFinished for the send's turn reaches the redirected turn");
  const runs = [{ id: "r1", status: "completed", stats: "", error: "" }];
  const turns = toTurns([
    { role: "user", id: "m1", content: "Projdi workspace.", runId: "r1" }, { role: "assistant", id: "m2", content: "Dívám se.", runId: "r1" },
    { role: "user", id: "m3", content: "Také přidej shrnutí.", runId: "r1" }, { role: "assistant", id: "m4", content: "Shrnutí hotovo.", runId: "r1" },
  ], runs);
  assert.equal(turns.length, 2); assert.equal(turns[0].run, undefined); assert.equal(turns[0].done, true); assert.equal(turns[1].run.id, "r1");
});

// "Send now": interrupt the current step, not the run.
import { interruptStep, INTERRUPTED_BY_USER } from "../lib/agent/steering.ts";
/** An SSE stream that keeps sending text until the client goes away. */
function endlessStream(response, onStarted) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = text => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  chunk("Píšu dlouhou odpověď");
  const timer = setInterval(() => chunk(" a pokračuju"), 100);
  response.on("close", () => clearInterval(timer));
  onStarted();
}

test("Send now interrupts a long model answer: the partial text stays, the queued message follows it, and the task goes on in the same run", async () => {
  let conv, entry;
  const { temp, provider } = await setup((body, response, count) => {
    if (count === 1) return endlessStream(response, () => setTimeout(() => { queueMessage(conv.id, entry.run.id, "Stačí stručně."); assert.equal(interruptStep(conv.id, entry.run.id), true); }, 250));
    reply(response, { content: "Stručně: hotovo." });
  });
  ({ conv, entry } = running(temp));
  addMessage(conv.id, "user", "Vysvětli to podrobně.", { runId: entry.run.id });
  const started = Date.now();
  const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id, signal: entry.controller.signal });
  assert.equal(outcome.status, "completed"); assert.ok(Date.now() - started < 10_000);
  assert.equal(entry.controller.signal.aborted, false, "the run itself was not stopped");
  const second = provider.requests[1].messages.filter(message => message.role !== "system");
  assert.equal(second.at(-1).role, "user"); assert.equal(second.at(-1).content, "Stačí stručně.");
  assert.equal(second.at(-2).role, "assistant"); assert.match(second.at(-2).content, /^Píšu dlouhou odpověď/, "the partial answer is kept as said");
  assert.ok(!second.at(-2).tool_calls, "no half-streamed tool call survives");
  const rows = listMessages(conv.id).filter(row => row.role === "assistant");
  assert.equal(rows[0].state, "stopped"); assert.equal(rows.at(-1).content, "Stručně: hotovo.");
});

test("Send now stops a running tool; every call of the round gets an interrupted result and the next request carries the message", async () => {
  let conv, entry;
  const sleep = process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30";
  const { temp, provider } = await setup((body, response, count) => {
    if (count === 1) {
      setTimeout(() => { queueMessage(conv.id, entry.run.id, "Nečekej na to, stačí výpis souborů."); interruptStep(conv.id, entry.run.id); }, 1500);
      return reply(response, { calls: [{ name: "run_command", args: { command: sleep, outputs: [] } }, { name: "list_files", args: {} }] });
    }
    reply(response, { content: "Dobře, bez čekání." });
  });
  // Send now comes 1.5 s after the request, and the command has to have started by then. The first command of a
  // process compiles the Windows command host into a new DLL, and Microsoft Defender may hold that DLL's first load
  // for a cloud lookup (tests/workspace.test.mjs has the measurement): alone this test failed 3 times in 12 on
  // 22 Dec 2026, twice after about 9 s. One command is run first, so that the timed one is not the process's first.
  assert.equal((await runWorkspaceCommand(process.platform === "win32" ? "exit 0" : "true", 30000, temp.path)).exitCode, 0);
  ({ conv, entry } = running(temp));
  addMessage(conv.id, "user", "Spusť dlouhý příkaz a pak vypiš soubory.", { runId: entry.run.id });
  const started = Date.now();
  const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id, signal: entry.controller.signal });
  assert.equal(outcome.status, "completed"); assert.ok(Date.now() - started < 20_000, "the 30-second command did not run to its end");
  const tools = listMessages(conv.id).filter(row => row.role === "tool");
  assert.equal(tools.length, 2, "both calls of the interrupted round have a result");
  assert.ok(tools.every(row => row.state === "stopped"), JSON.stringify(tools.map(row => row.state)));
  assert.ok(tools.every(row => row.content.includes(INTERRUPTED_BY_USER)), "the model is told the step was interrupted and may be incomplete");
  const commandResult = JSON.parse(tools[0].content);
  assert.equal(commandResult.cancelled, true); assert.equal(commandResult.cancellationReason, INTERRUPTED_BY_USER);
  assert.equal(commandResult.command, sleep); assert.equal(commandResult.terminationError, "");
  assert.equal(commandResult.terminationProof.empty, true); assert.equal(commandResult.terminationProof.started, true);
  assert.equal(typeof commandResult.stdout, "string"); assert.equal(typeof commandResult.stderr, "string");
  assert.equal(entry.controller.signal.aborted, false, "Send now interrupts this step, not the user's continuing run");
  const second = provider.requests[1].messages.filter(message => message.role !== "system");
  assert.deepEqual(second.slice(-4).map(message => message.role), ["assistant", "tool", "tool", "user"]);
  const delivered = JSON.parse(second.at(-3).content);
  assert.equal(delivered.cancellationReason, INTERRUPTED_BY_USER);
  assert.deepEqual(delivered.terminationProof, commandResult.terminationProof, "The next request gets both the interruption warning and the original settlement proof");
  assert.equal(delivered.stdout, commandResult.stdout); assert.equal(delivered.stderr, commandResult.stderr);
  assert.equal(second.at(-1).content, "Nečekej na to, stačí výpis souborů.");
});

test("interruptStep refuses when nothing waits, when no step runs, and for a run that ended", async () => {
  const { temp } = await setup();
  const { conv, entry } = running(temp);
  assert.equal(interruptStep(conv.id, entry.run.id), false, "no step registered yet");
  finishRun(entry.run.id, "completed");
  assert.throws(() => interruptStep(conv.id, entry.run.id), /no longer running/);
  const response = await POST(request({ action: "interrupt", conversationId: conv.id, runId: entry.run.id }));
  assert.equal(response.status, 409);
});
