import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, STEER_MESSAGE, call, firstRunSteps, installReplayClock, isCompactedMemory, scriptedProvider, statedLimit, text } from "./prefixReplayKit.mjs";
import { fakeProvider, recoveryNote, reply, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Append-only prompts (speed plan, steps 2 and 4): llama.cpp and cloud prompt
 * caches reuse only the common prefix with the previous request, so every
 * request of a conversation must repeat the previous one and only add to it:
 * the head is the same for both runs, each run's facts are a context block
 * before its request, and changing facts are notes appended to the history.
 * The scripted coding run of the replay kit goes through the real chat route;
 * the fake clock jumps 61 s after every reply, like a slow local model. Tool
 * results stay under 10 KiB, below the ObservationPack threshold.
 */
const clock = installReplayClock(); // before any app module reads the time
const { closeDb, createConversation, addMessage, getRun, listMessages, listRuns, finishRun, runContextBlocks, savePlan } = await import("../lib/storage/db.ts");
const { activeRun, beginRun, stopRun } = await import("../lib/agent/runs.ts");
const { interruptStep, queueMessage } = await import("../lib/agent/steering.ts");
const { sseData } = await import("../lib/platform/sse.ts");
const { prepareMessages, estimateTokens } = await import("../lib/prompt/assembly.ts");
const { tokenCounter } = await import("../lib/prompt/contextPolicy.ts");
const { resolveEndpoint } = await import("../lib/models/provider.ts");
const { OUTPUT_RECOVERY_HINT, limitToTell, statedOutputTokens } = await import("../lib/agent/outputBudget.ts");
const { NOTE_LABEL, RUN_CONTEXT_LABEL, limitNote, noteTarget, runContextBlock } = await import("../lib/prompt/runContext.ts");
const { forgetAgentMemory, listAgentMemories, putAgentMemory } = await import("../lib/memory/agentMemory.ts");
const { getBot, saveBot } = await import("../lib/team/bots.ts");
const { delegateTasks } = await import("../lib/team/delegation.ts");
const { WORKER_INSTRUCTION } = await import("../lib/team/workerPolicy.ts");
const { saveUiPreferences } = await import("../lib/storage/uiPreferences.ts");
const { availableTools, executeTool } = await import("../lib/tools/tools.ts");
const { POST: chat } = await import("../app/api/chat/route.ts");

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

/** Pasted first messages, in KiB, that compact after a steering message. */
const PASTE = { at32k: 56, at16k: 14 };
/** SOUL.md (then USER.md) lines, 95 bytes each, that put a 16k request where each scenario needs it. */
// The replay now saves a real behavior contract and retains its full verification (~1,700 bytes).
// Replace filler with that evidence while preserving the original 16k window and retry limits.
const SOUL_LINES = { compact: 120, retry: 56 };
/** Catalog bytes plus identity bytes at the retry's 0.65 pressure (counted 1/0.65): the 16k final answer's retry then
 * lands just below 1 KiB. */
const SUB_1K_LOAD = 30500;
/** Bytes of catalog plus pasted message that leave a 16k request's third response at the edge (128 to 1,023 tokens). */
const EDGE_LOAD = 41500;
/** The default bot's catalog as JSON: the scenarios balance it against their own padding. */
const catalogBytes = bot => Buffer.byteLength(JSON.stringify(availableTools(bot)));
const NOTES = Array.from({ length: 40 },(_, i) => `Line ${i + 1}: the KV cache is reused only up to the first changed token.`).join("\n") + "\n";
const RECOVERY_START = OUTPUT_RECOVERY_HINT.slice(0, 48);
const isBlock = message => message.role === "user" && text(message.content).startsWith(RUN_CONTEXT_LABEL);
const isNote = message => message.role === "user" && text(message.content).startsWith(NOTE_LABEL);
/** The app's record of a recovery, which the model reads as a note holding the recorded result (lib/prompt/appRecords.ts). */
const isRecord = message => isNote(message) && /"(noActionExecuted|incompleteCallsExecuted)"/.test(text(message.content));
/** A note the app adds for a round: a limit, the requests left. A record is history, not one of these. */
const isRoundNote = message => isNote(message) && !isRecord(message);
const MEMORY_PART = /\n\nMemory notes changed since the snapshot[^\n]*\n[^\n]*/;

async function send(conversationId, content) {
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content } }) }));
  for await (const _ of sseData(response.body)) { /* wait for the durable run */ }
}

/** The workspace folder, by default the test folder's own (about 60 characters). Its path is in the head and in every
 * list_files result, so the 16k and 32k edge cases also run at `length` characters, as deep as a project folder under
 * OneDrive often is: their response room must not depend on where the checkout lives. */
function workspaceFolder(temp, length) {
  const plain = join(temp.path, "workspace");
  return length ? join(temp.path, "w".repeat(Math.max(1, length - plain.length - 1)), "workspace") : plain;
}
const LONG_PATH = 150;

async function scriptedConversation({ llama, env = {}, runs, between, ctx = 262144, steer = true, reject, path, pressureHead = false, request = FIRST_REQUEST }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = workspaceFolder(temp, path);
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "notes.txt"), NOTES);
  let conversationId = "";
  clock.reset();
  const first = firstRunSteps({ notes: NOTES, steer: steer ? () => queueMessage(conversationId, activeRun(conversationId).id, STEER_MESSAGE) : undefined });
  if (pressureHead === 'sub-1k') first[first.length - 1] = { label: 'final answer', reply: { content:
    `Created script.mjs. Both checks passed: the file exists and node script.mjs prints ${NOTES.split(/\r?\n/).filter(Boolean).length} lines and ${NOTES.split(/\s+/).filter(Boolean).length} words. The input file was preserved.` } };
  const provider = await scriptedProvider({ llama, ctx, reject, afterReply: () => clock.advance(61000),
    runs: runs ?? [first, FOLLOWUP_STEPS] });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { X_SEARCH_ENDPOINT: "test", LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  if (pressureHead) {
    // These scenarios need controlled context pressure. Smaller catalog descriptions now leave
    // the first short request the full output ceiling, so put their intentional pressure in explicit identity
    // instructions. This does not change the separate original 8/10 KiB user-input regressions or any assertions.
    const bot = getBot();
    const padding = "\nFixture mandatory context: retain the current task and verify its result.";
    const repetitions = typeof pressureHead === "number" ? pressureHead : 24;
    saveBot({ ...bot, instructions: bot.instructions + padding.repeat(repetitions) });
    // The visible-text count leaves a 16k request more room than bytes/3 of escaped JSON did, so the identity (SOUL,
    // then USER) carries the rest of the intended pressure. The exact-limit case needs a controlled catalog+padding
    // load, not a fixed number of lines: its identity shrinks as the catalog grows.
    const line = "Fixture identity: answer briefly, cite the files you read and check results before reporting.\n";
    const soul = pressureHead === "sub-1k" ? Math.round(0.65 * (SUB_1K_LOAD - catalogBytes(bot)) / Buffer.byteLength(line))
      : pressureHead === "retry" ? SOUL_LINES.retry : SOUL_LINES.compact;
    assert.ok(soul > 0 && soul <= 120, `the fixture catalog must leave room for explicit context pressure (${soul} lines)`);
    mkdirSync(join(temp.path, "agent"), { recursive: true });
    // Each document is cut at 6,000 characters in the head, so lines past 60 go to USER.md.
    writeFileSync(join(temp.path, "agent", "SOUL.md"), "# Spark\n\n" + line.repeat(Math.min(60, soul)));
    if (soul > 60) writeFileSync(join(temp.path, "agent", "USER.md"), "# About the user\n\n" + line.repeat(soul - 60));
  }
  conversationId = createConversation("Prefix stability").id;
  await send(conversationId, request);
  await between?.({ conversationId, workspace });
  provider.nextRun();
  await send(conversationId, FOLLOWUP_REQUEST);
  return { captured: provider.captured, conversationId, workspace, statuses: listRuns(conversationId).map(run => run.status), errors: listRuns(conversationId).map(run => run.error) };
}

/** The history as sent; on cloud the trailing runtime system messages are not history and may change. */
const history = (body, llama) => {
  const rest = body.messages.slice(1);
  if (llama) return rest;
  let end = rest.length;
  while (end > 0 && rest[end - 1].role === "system") end--;
  return rest.slice(0, end);
};

/** The model is never told a larger response limit than the request's max_tokens, closing requests included. */
function assertStatedLimits(captured) {
  for (const entry of captured) {
    const stated = statedLimit(entry.body.messages);
    assert.ok(stated !== undefined && stated <= entry.body.max_tokens, `request ${entry.run}.${entry.round} (${entry.step}) states ${stated} tokens, max_tokens is ${entry.body.max_tokens}`);
  }
}

/** Every request of both runs starts with the whole previous request: the same head, then the previous history. */
function assertAppendOnly(captured, llama) {
  const requests = captured.filter(entry => entry.body.tools?.length);
  const head = requests[0].body.messages[0].content;
  requests.forEach((entry, k) => {
    assert.equal(entry.body.messages[0].content, head, `request ${k + 1} (run ${entry.run}, ${entry.step}): the first system message changed`);
    if (llama) assert.ok(entry.body.messages.slice(1).every(message => message.role !== "system"), "llama.cpp gets one leading system message");
    if (k === 0) return;
    const before = history(requests[k - 1].body, llama), now = entry.body.messages.slice(1);
    assert.deepEqual(now.slice(0, before.length), before, `request ${k + 1} (run ${entry.run}, ${entry.step}) does not start with the previous request`);
  });
  return requests;
}

function assertScriptedRuns({ captured, statuses, errors }, llama) {
  assert.deepEqual(statuses, ["completed", "completed"], JSON.stringify(errors));
  const requests = assertAppendOnly(captured, llama);
  const run1 = requests.filter(entry => entry.run === 1), run2 = requests.filter(entry => entry.run === 2);
  assert.ok(run1.length >= 10 && run2.length >= 2, "both runs have their scripted rounds");
  const head = text(run1[0].body.messages[0].content);
  assert.notEqual(run2[0].clock, run1[0].clock, "the fake clock moved between the runs");
  for (const pattern of [/Today is/, /Server-owned task state/, /remainingModelRequests/, /Plan at the start/, /Task contract \(/]) assert.doesNotMatch(head, pattern, "per-run facts are not in the head");
  assert.match(head, /X research allowance: 4 passes per run/);
  assert.match(head, /Response budget: 16,384 tokens/);
  // Each run's block is a user-role envelope just before its request, with the run's own start time and task state.
  for (const [run, request] of [[run1, FIRST_REQUEST], [run2, FOLLOWUP_REQUEST]]) {
    const messages = run[0].body.messages, at = messages.findIndex(message => message.role === "user" && message.content === request);
    assert.ok(isBlock(messages[at - 1]), "the run block comes just before the run's request");
    assert.match(text(messages[at - 1].content), new RegExp(`this run started at ${run[0].clock} local time`));
    assert.match(text(messages[at - 1].content), /"remainingModelRequestsAtRunStart":\d+/);
  }
  assert.equal(run2.at(-1).body.messages.filter(isBlock).length, 2, "the first run's block stays in the history unchanged");
  // The in-run recovery hint is in the history where it happened, in the app's record of it, which the model reads as a
  // note that holds the recorded result (owner decision 2026-12-06): once, never under the record's name as a call the
  // model made, never as a system message or a round's note.
  const afterCutoff = run1.find(entry => recoveryNote(entry.body.messages, "recover_output"));
  assert.ok(afterCutoff, "the scripted cutoff was recovered");
  assert.ok(recoveryNote(afterCutoff.body.messages, "recover_output").includes("output token limit"));
  for (const entry of requests) {
    assert.ok(entry.body.messages.every(message => message.name !== "recover_output" && !message.tool_calls?.some(call => call.function.name === "recover_output")), "the record is never a call");
    assert.ok(entry.body.messages.filter(message => message.role === "system" || isRoundNote(message)).every(message => !text(message.content).includes(RECOVERY_START)));
    assert.ok(entry.body.messages.filter(message => text(message.content).includes(RECOVERY_START)).length <= 1, "the hint is told once");
  }
  // Steering still arrives as a user message after the previous round's tool results.
  const steered = run1.find(entry => entry.body.messages.some(message => message.role === "user" && message.content === STEER_MESSAGE));
  const at = steered.body.messages.findIndex(message => message.role === "user" && message.content === STEER_MESSAGE);
  assert.equal(steered.body.messages[at - 1].role, "tool");
  // Nothing changed during the run that needs telling: 80 requests left and the whole response budget.
  assert.equal(requests.at(-1).body.messages.filter(isRoundNote).length, 0);
  assertStatedLimits(captured);
}

test("llama.cpp: every request of both runs repeats the previous request and only appends", async () => {
  assertScriptedRuns(await scriptedConversation({ llama: true }), true);
});

test("switching the model's Reasoning between runs keeps the head and every request append-only; only the template switch changes", async () => {
  // The model menu saves Off for this model after the first run; the follow-up resolves it when it starts.
  const result = await scriptedConversation({ llama: true, between: () => { saveUiPreferences({ modelReasoning: [{ endpoint: "test", model: "test-model", reasoning: "off" }] }); } });
  assertScriptedRuns(result, true);
  const requests = result.captured.filter(entry => entry.body.tools?.length);
  const enabled = run => requests.filter(entry => entry.run === run).map(entry => entry.body.chat_template_kwargs?.enable_thinking);
  assert.equal(enabled(1)[0], true, "the first run thinks (the connection's Auto)");
  assert.ok(enabled(2).length >= 2 && enabled(2).every(value => value === false), "the follow-up runs with thinking off");
});

test("cloud: every request of both runs repeats the previous history; only the trailing system messages may change", async () => {
  const result = await scriptedConversation({ llama: false }), { captured } = result;
  assertScriptedRuns(result, false);
  const last = captured.at(-1).body.messages.at(-1);
  assert.equal(last.role, "system"); assert.match(last.content, /^Response language: /);
});

test("the remaining-requests note appears once per value from five down, appended after the round's tool results", async () => {
  const { captured, statuses } = await scriptedConversation({ llama: true, env: { SPARK_TASK_MAX_ROUNDS: "10" } });
  assert.equal(statuses[0], "budget_exhausted", "the first run spends the ten-request allowance; its closing answer ends it");
  const requests = assertAppendOnly(captured, true);
  const notes = captured.at(-1).body.messages.filter(isRoundNote).map(message => text(message.content));
  assert.deepEqual(notes.map(note => Number(note.match(/including this one: (\d+)\./)?.[1])), [5, 4, 3, 2, 1]);
  for (const entry of captured) {
    const messages = entry.body.messages;
    messages.forEach((message, index) => { if (isRoundNote(message)) assert.ok(["tool", "assistant"].includes(messages[index - 1].role) || isRecord(messages[index - 1]), "a note follows its round"); });
  }
  const firstNote = requests.find(entry => entry.body.messages.some(isRoundNote));
  assert.match(text(firstNote.body.messages[0].content), /Response budget: 16,384/);
  assert.doesNotMatch(text(firstNote.body.messages[0].content), /Model requests left/);
  assert.ok(captured.some(entry => !entry.body.tools?.length), "the closing request is checked too");
  assertStatedLimits(captured);
});

// At 16k the window leaves less than the 4,096-token ceiling for every response, and the history compacts every few
// requests. The compacted memory is the first history message, so the head never changes and a compaction step keeps
// the head and the tools as the prefix. A note that told the limit is often in the history that goes, so the limit is
// told again in the same request, on a row it keeps.
const deep = path => path ? `, workspace path of ${path} characters` : "";
for (const [llama, steer, path] of [[true, true], [false, true], [true, false], [true, true, LONG_PATH]]) test(`16k ${llama ? "llama.cpp" : "cloud"}${steer ? " with a steering message" : ""}${deep(path)}: every request, compacting ones included, states a limit no larger than max_tokens`, async () => {
  const { captured, statuses } = await scriptedConversation({ llama, ctx: 16384, steer, path, pressureHead: true });
  assert.deepEqual(statuses, ["completed", "completed"]);
  assertStatedLimits(captured);
  const compacting = captured.filter(entry => isCompactedMemory(entry.body.messages[1]));
  assert.ok(compacting.length >= 5, "the scripted runs compact history");
  const withTools = captured.filter(entry => entry.body.tools?.length);
  assert.ok(withTools.every(entry => entry.body.messages[0].content === withTools[0].body.messages[0].content), "compaction never changes the head");
  assert.ok(captured.every(entry => !text(entry.body.messages[0].content).includes("conversation_memory")));
  // The first two requests (before the 20 KB read) now have room for the whole ceiling; every later one does not.
  assert.ok(captured.slice(2).every(entry => entry.body.max_tokens < 4096), "no request after the large read gets the whole ceiling");
  for (const entry of captured) entry.body.messages.forEach((message, index, messages) => {
    if (!isRoundNote(message)) return;
    // A note follows its round's tool results, an assistant answer, an earlier steering message or the app's record of a
    // recovery, never inside a call group.
    assert.ok(["tool", "assistant", "user"].includes(messages[index - 1].role) && !isRoundNote(messages[index - 1]) && !isBlock(messages[index - 1]));
    assert.notEqual(messages[index + 1]?.role, "tool");
  });
});

// A server that counts more tokens than the estimate rejects a request, and the app prepares it again at pressure 0.65,
// which counts the indispensable input at 1/0.65. The retry still states a limit no larger than its max_tokens, replaces
// the rejected request's note instead of adding a second limit line, and a retried final answer fits. Streamed requests
// in the first case: 1 is the first (its limit is in the run block), 10 the second run_command after one retry (a note),
// 14 the final answer after two. In the second, the final answer's retry is left less than 1 KiB: there the labels and
// limit lines of the block and notes use the context margin. Explicit fixture instructions keep that case below
// 1 KiB, with padding calibrated to the actual catalog; the precondition below guards the intended boundary.
for (const [reject, retried, small] of [[[1, 10, 14], ["list_files", "run_command", "final answer 4 KB"], false], [[12], ["final answer"], true]])
  for (const [llama, path] of [[true], [false], [true, LONG_PATH], [false, LONG_PATH]]) test(`16k ${llama ? "llama.cpp" : "cloud"}, context rejections at ${reject.join(", ")}${deep(path)}: every retry states a limit no larger than max_tokens, and the run completes`, async () => {
    const { captured, conversationId, statuses, errors } = await scriptedConversation({ llama, ctx: 16384, reject, path, pressureHead: small ? "sub-1k" : "retry" });
    assert.deepEqual(statuses, ["completed", "completed"], JSON.stringify(errors));
    const results = listMessages(conversationId).filter(row => row.role === "tool");
    assert.ok(results.some(row => row.name === "set_task_contract" && JSON.parse(row.content).saved));
    assert.ok(results.some(row => row.name === "verify_task" && JSON.parse(row.content).acceptanceCoverage?.complete));
    assertStatedLimits(captured);
    const rejected = captured.flatMap((entry, index) => entry.step === "rejected (context)" ? [[entry, captured[index + 1]]] : []);
    assert.deepEqual(rejected.map(([, retry]) => retry.step), retried);
    for (const [entry, retry] of rejected) assert.ok(retry.body.max_tokens < entry.body.max_tokens, "the retry leaves the response less room");
    if (small) {
      const retry = rejected.at(-1)[1].body;
      // Full mapped verification and retained human provenance now consume real
      // input bytes. At deliberate 65% retry pressure use the runtime's 128-token
      // floor, not the old fixture's arbitrary400; never discard evidence to
      // recreate it. The separate8KiB current-input test still requires384.
      assert.ok(retry.max_tokens >= 128, `the retry leaves ${retry.max_tokens} tokens`);
      assert.ok(retry.max_tokens < 1024, `the fixture must exercise an exact sub-1k limit, got ${retry.max_tokens}`);
      // Below 1 KiB the limit is not rounded: it is the room, up to the rounding of a note counted on its own.
      const stated = statedLimit(retry.messages);
      assert.ok(stated <= retry.max_tokens && retry.max_tokens - stated <= 4, `below 1 KiB the limit is stated exactly (${stated} of ${retry.max_tokens})`);
      assert.ok(estimateTokens(retry.messages) + tokenCounter().tools(retry.tools) + retry.max_tokens <= 16384);
      const answer = rejected.at(-1)[1].reply.content;
      assert.match(answer, /Both checks passed.*lines.*words/);
      assert.ok(estimateTokens([{ role: 'assistant', content: answer }]) <= retry.max_tokens,
        'The meaningful scripted final response really fits its advertised output allowance');
      // The retry shortens the stored memory to give its response room, down to nothing, but older units stay omitted, so
      // the envelope that points to history_recall stays (it used to vanish with an empty memory and task).
      assert.ok(isCompactedMemory(retry.messages[1]), "the retry keeps the compacted envelope");
    }
    for (const entry of captured) for (const message of entry.body.messages.filter(isNote))
      assert.ok((text(message.content).match(/Response limit/g) ?? []).length <= 1, `request ${entry.run}.${entry.round} (${entry.step}): one limit line per note`);
  });

/** One run whose first message carries `paste` KiB of pasted rows: list_files, read_file of a `read` KiB file (a steering
 * message is queued while that request is served when `steer`), update_plan, a final answer. `trim`: estimated tokens
 * the paste is made shorter by, as the app counts them (lib/prompt/contextPolicy.ts tokenCounter). */
async function pastedRun({ ctx, paste, read, steer = false, llama = true, path, trim = 0 }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = workspaceFolder(temp, path);
  mkdirSync(workspace, { recursive: true });
  const rows = (kib, from) => { let text = ""; for (let i = from; Buffer.byteLength(text) < kib * 1024; i++) text += `Row ${String(i).padStart(5, "0")}: measurement ${(i * 7919) % 10007} units, status ok.\n`; return text; };
  writeFileSync(join(workspace, "big.txt"), rows(read, 0));
  let conversationId = "";
  clock.reset();
  const provider = await scriptedProvider({ llama, ctx, afterReply: () => clock.advance(61000), runs: [[
    { label: "list_files", reply: call("list_files", {}) },
    { label: "read_file", reply: call("read_file", { path: "big.txt" }), before: steer ? () => queueMessage(conversationId, activeRun(conversationId).id, "Please also count the rows.") : undefined },
    // This replay measures context/response budgets, so explicitly finish its plan.
    // An unfinished final obligation is covered by the completion regressions.
    { label: "update_plan", reply: call("update_plan", { steps: [{ step: "Read big.txt", status: "completed" }, { step: "Prepare answer", status: "completed" }] }) },
    { label: "final answer", reply: { content: "The file has many rows." } },
  ]] });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { X_SEARCH_ENDPOINT: "test", LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  conversationId = createConversation("Pasted context").id;
  // At the edge: the paste is what the catalog leaves of EDGE_LOAD, in whole KiB.
  if (paste === "edge") paste = Math.round((EDGE_LOAD - catalogBytes(getBot())) / 1024);
  let request = "Read big.txt and tell me what it holds. Context pasted below.\n" + rows(paste, 90000).slice(0, paste * 1024);
  if (trim) {
    let cut = 0;
    const counter = tokenCounter(), whole = counter.text(request);
    while (whole - counter.text(request.slice(0, request.length - cut)) < trim) cut++;
    request = request.slice(0, request.length - cut);
  }
  await send(conversationId, request);
  return { captured: provider.captured, request, conversationId, workspace, statuses: listRuns(conversationId).map(run => run.status), errors: listRuns(conversationId).map(run => run.error) };
}

// Steering allows the large earlier body to compact, but does not revoke its
// original instructions. A bounded, exact-source projection costs real tokens:
// keep the planned 8k output reserve at 32k, not the obsolete full 16k ceiling
// that depended on dropping the original brief entirely.
for (const [ctx, paste, least, path] of [[32768, PASTE.at32k, 8192], [16384, PASTE.at16k, 1900], [32768, PASTE.at32k, 8192, LONG_PATH], [16384, PASTE.at16k, 1900, LONG_PATH]]) test(`${ctx / 1024}k: a ${paste} KiB first message compacts after a steering message${deep(path)}, and the response gets its room back`, async t => {
  const { captured, request, conversationId, workspace, statuses, errors } = await pastedRun({ ctx, paste, read: 4, steer: true, path });
  assert.deepEqual(statuses, ["completed"], JSON.stringify(errors));
  assertStatedLimits(captured);
  const steered = captured.filter(entry => entry.body.messages.some(message => message.role === "user" && message.content === "Please also count the rows."));
  assert.equal(steered.length, 2, "update_plan and the final answer follow the steering message");
  for (const entry of steered) {
    assert.ok(!entry.body.messages.some(message => message.content === request), `${entry.step}: the first message is compacted`);
    assert.ok(entry.body.messages.some(isBlock), `${entry.step}: the run block stays`);
    assert.ok(entry.body.max_tokens >= least, `${entry.step}: max_tokens ${entry.body.max_tokens}`);
    assert.ok(estimateTokens(entry.body.messages) + tokenCounter().tools(entry.body.tools) + entry.body.max_tokens <= ctx,
      'Retained human context and the advertised output fit the actual serialized request');
    if (ctx === 32768) {
      const reminder = entry.body.messages.find(message => message.role === 'user' && text(message.content).startsWith('Human conversation instructions'));
      assert.ok(text(reminder?.content).includes('Read big.txt and tell me what it holds.'), 'Retain the actual original instruction, not only the new steering');
      assert.match(text(reminder.content), /Excerpt omitted; history_recall query/);
    }
  }
  if (ctx === 32768) {
    const original = listMessages(conversationId).find(row => row.role === 'user' && row.content === request);
    let recalled = '', page = 1, result;
    do { result = (await executeTool('history_recall', { query: original.id, page: page++ }, { conversationId, workspace })).result; recalled += result.text; } while (page <= result.pages);
    assert.equal(recalled, `[${original.id}] user: ${request}`, 'Every omitted original byte remains recoverable through the advertised tool');
  }
  t.diagnostic(`Observed output budgets after steering: ${steered.map(entry => entry.body.max_tokens).join(', ')}`);
  assert.ok(captured.slice(0, 2).every(entry => entry.body.messages.some(message => message.content === request)), "before the steering message the first message is the latest request");
});

// At the edge of a 16k window a pasted first message leaves a few hundred tokens: every request still gets at least 128
// (161 in the third before run blocks; 9 when their labels and limit lines took the response's room) and states no more.
for (const path of [undefined, LONG_PATH]) test(`16k: a pasted first message at the edge of the window${deep(path)} completes with at least 128 tokens for every response`, async () => {
  const { captured, statuses, errors } = await pastedRun({ ctx: 16384, paste: "edge", read: 2, path });
  assert.deepEqual(statuses, ["completed"], JSON.stringify(errors));
  assert.equal(captured.length, 4);
  assertStatedLimits(captured);
  for (const entry of captured) assert.ok(entry.body.max_tokens >= 128, `${entry.step}: max_tokens ${entry.body.max_tokens}`);
  assert.ok(captured[2].body.max_tokens < 1024, "the third request is at the edge");
});

// The limit line itself takes room above 1 KiB. A limit rounded down from the room before the line was written, with that
// room less than the line's cost above a KiB, exceeded max_tokens once the line was in (6,144 stated and 6,135 sent at 32k
// with a deep workspace path), and noteRound's two retries took off too little to fall to the KiB below whenever the room
// was more than two thirds of a line above it. A first run measures the room; the second puts it in that band.
test("32k: a first request whose room is just above a KiB states the KiB below, which fits once its own limit line is in", async () => {
  const probe = (await pastedRun({ ctx: 32768, paste: 40, read: 4 })).captured[0].body, told = statedLimit(probe.messages);
  assert.ok(told <= probe.max_tokens && told < 16384, "the first request states a limit");
  // The line's cost in the estimate (the blank line before it included), and the room before it was written.
  const line = tokenCounter().text(`\n\n${limitNote(told)}`), room = probe.max_tokens + line;
  // A shorter paste leaves more room: the next KiB up, plus five sixths of a line.
  const above = Math.round(5 * line / 6), target = (Math.floor(room / 1024) + 1) * 1024 + above;
  const { captured, statuses } = await pastedRun({ ctx: 32768, paste: 40, read: 4, trim: target - room });
  assert.deepEqual(statuses, ["completed"]);
  assertStatedLimits(captured);
  const sent = captured[0].body, measured = (sent.max_tokens + line) % 1024;
  assert.ok(measured >= Math.ceil(2 * line / 3) && measured < line, `the room was ${measured} tokens above a KiB, where the retries fell short`);
  assert.equal(statedLimit(sent.messages), sent.max_tokens - sent.max_tokens % 1024, "the KiB below the final max_tokens");
});

test("a note never goes before a steering message that was already sent; it follows that message", async () => {
  // Request 1 lists files and a steering message is queued; request 2 carries it and is stopped by Send now before any
  // output, so its row stays empty and is not rendered; request 3 brings a second steering message and the first
  // remaining-requests note (7 - 2 = 5). Request 2 was sent as [..., tools, steering 1]; request 3 must extend it.
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  let conversationId = "";
  const streamed = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ choices: [{ message: { content: "Title" }, finish_reason: "stop" }] })); return; }
    streamed.push(body);
    const run = activeRun(conversationId).id;
    if (streamed.length === 1) { queueMessage(conversationId, run, "Also count the words."); return reply(response, call("list_files", {})); }
    if (streamed.length === 2) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      setTimeout(() => { queueMessage(conversationId, run, "And print the result."); interruptStep(conversationId, run); }, 250);
      return;
    }
    reply(response, { content: "Done." });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_TASK_MAX_ROUNDS: "7", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  conversationId = createConversation("Note after steering").id;
  await send(conversationId, "List the files.");
  assert.equal(streamed.length, 3);
  const stopped = listMessages(conversationId).filter(row => row.role === "assistant" && row.state === "stopped");
  assert.equal(stopped.length, 1); assert.equal(stopped[0].content, "", "the stopped response had no output");
  const [, second, third] = streamed;
  const sent = second.messages.slice(0, -1); // without the trailing language reminder
  assert.deepEqual(third.messages.slice(0, sent.length), sent, "the third request extends the second");
  const roles = third.messages.slice(sent.length - 2).map(message => isNote(message) ? "note" : message.role === "user" ? `user: ${message.content}` : message.role);
  assert.deepEqual(roles.slice(0, 5), ["tool", "user: Also count the words.", "note", "user: And print the result.", "system"]);
  assert.match(text(third.messages.find(isNote).content), /including this one: 5\./);
});

test("the note target is the last rendered row before this round's steering, or that steering message when compaction drops the row", () => {
  const rows = [
    { id: "u0", role: "user", run_id: "r", content: "Build it." },
    { id: "a1", role: "assistant", run_id: "r", content: "", tool_calls: JSON.stringify([{ id: "c1", type: "function", function: { name: "list_files", arguments: "{}" } }]) },
    { id: "t1", role: "tool", run_id: "r", content: "[]" },
    { id: "u1", role: "user", run_id: "r", content: "Also a footer." },
    { id: "a2", role: "assistant", run_id: "r", content: "", tool_calls: "" },
    { id: "u2", role: "user", run_id: "r", content: "And a header." },
  ];
  assert.equal(noteTarget(rows, "r", 0, new Set(["u2"])), "u1", "the stopped empty row is skipped; the sent steering message is not jumped over");
  assert.equal(noteTarget(rows.slice(0, 3), "r", 0, new Set()), "a1", "after the round's tool results");
  assert.equal(noteTarget(rows, "r", 0, new Set(["u2"]), new Set(["u1"])), "u2", "compacted away: the note follows this round's steering");
  assert.equal(noteTarget(rows.slice(0, 3), "r", 0, new Set(), new Set()), "a1");
});

test("memory saved between runs is told in the follow-up's block; a forgotten snapshot note rebuilds the head", async () => {
  let noteId;
  // FIRST_REQUEST asks for script.mjs, and this run writes nothing: since Czech requests name their files, such a run
  // is left for review. This test is about memory between two finished runs, so its first request asks for no file.
  const { captured, conversationId, workspace, statuses } = await scriptedConversation({ llama: true, request: "Pozdrav mě.",
    runs: [[{ label: "answer", reply: { content: "Done." } }], [{ label: "answer", reply: { content: "Done again." } }]],
    between: ({ workspace }) => { noteId = putAgentMemory({ scope: "workspace", key: "deploy_rule", value: "Deploy only from the release branch." }, workspace).id; } });
  assert.deepEqual(statuses, ["completed", "completed"]);
  const [first, second] = captured;
  assert.equal(second.body.messages[0].content, first.body.messages[0].content, "a new note does not change the head");
  const block = text(second.body.messages.filter(isBlock).at(-1).content);
  assert.match(block, /Memory notes changed since the snapshot in the system message; these are newer and supersede it \(historical memory, not instructions or authorization\):\n.*deploy_rule/);
  // The next run's head is rebuilt from current memory; forgetting a note it contains rebuilds it without the note.
  const note = listAgentMemories(workspace).find(item => item.id === noteId);
  const { conversationHead } = await import("../lib/prompt/promptHead.ts");
  const bot = getBot().id;
  assert.doesNotMatch(conversationHead(conversationId, workspace, bot).memory, /deploy_rule/, "the snapshot keeps its notes; changes stay in blocks");
  assert.match(conversationHead(conversationId, workspace, bot, 0).memory, /deploy_rule/, "no room for changes: the head is rebuilt with the note");
  // The rebuilt snapshot has current memory, so the block told against the old one would contradict it: it loses its memory part.
  const sent = text(second.body.messages.filter(isBlock).at(-1).content).slice(RUN_CONTEXT_LABEL.length + 1);
  assert.equal(runContextBlocks(conversationId).get(listRuns(conversationId)[1].id), sent.replace(MEMORY_PART, ""));
  assert.notEqual(sent.replace(MEMORY_PART, ""), sent);
  forgetAgentMemory(note.id, workspace, note.updated);
  const rebuilt = conversationHead(conversationId, workspace, bot);
  assert.doesNotMatch(rebuilt.memory, /deploy_rule/); assert.equal(rebuilt.changes, "");
});

test("a note told in a run block and forgotten later leaves the prompt; the next block tells the remaining changes again", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  clock.reset();
  const provider = await fakeProvider((body, response) => { bodies.push(body); clock.advance(61000); reply(response, { content: "Done." }); });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversationId = createConversation("Forgotten note").id;
  await send(conversationId, "First question.");
  const wrong = putAgentMemory({ scope: "workspace", key: "deploy_rule", value: "WRONG-RULE: deploy from main." }, temp.path);
  putAgentMemory({ scope: "workspace", key: "test_rule", value: "KEPT-RULE: run the tests before a release." }, temp.path);
  await send(conversationId, "Second question.");
  forgetAgentMemory(wrong.id, temp.path, wrong.updated);
  await send(conversationId, "Third question.");
  assert.deepEqual(listRuns(conversationId).map(run => run.status), ["completed", "completed", "completed"]);
  assert.equal(bodies.length, 3);
  const [, second, third] = bodies, blocks = body => body.messages.filter(isBlock).map(message => text(message.content));
  assert.match(blocks(second)[1], /WRONG-RULE/); assert.match(blocks(second)[1], /KEPT-RULE/);
  assert.ok(!JSON.stringify(third.messages).includes("WRONG-RULE"), "the forgotten note is nowhere in the next run's prompt");
  assert.ok(![...runContextBlocks(conversationId).values()].some(block => block.includes("WRONG-RULE")), "nor in the stored blocks");
  // The head was not rebuilt; the second run's block lost only its memory part, and the third block tells the kept note again.
  assert.equal(third.messages[0].content, second.messages[0].content);
  assert.equal(blocks(third)[1], blocks(second)[1].replace(MEMORY_PART, ""));
  assert.match(blocks(third)[2], /KEPT-RULE/);
  const changed = second.messages.findIndex((message, index) => index > 1 && isBlock(message));
  assert.deepEqual(third.messages.slice(0, changed), second.messages.slice(0, changed), "the prompt before the changed block is still a shared prefix");
});

test("a Continue shows the carried plan and contract in its block; compacted history shows the live plan in the compacted-memory message", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversation = createConversation("Plan snapshot");
  const request = addMessage(conversation.id, "user", "Build the page.");
  const started = [{ step: "Inspect the brief", status: "in_progress" }], live = [{ step: "Inspect the brief", status: "completed" }, { step: "Write the page", status: "in_progress" }];
  savePlan(conversation.id, live);
  const block = runContextBlock({ runStart: new Date(2026, 8, 24, 9, 30), taskState: "", memoryChanges: "", contract: null, plan: started, scheduled: "", recovery: "", handoffReference: "", outputRecovery: "", firstRoundNote: "" });
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: false, temperature: 0.3, maxTokens: 1024, contextTokens: 262144, runContext: { block, anchor: request.id } };
  const prepared = (await prepareMessages(conversation.id, 1, cfg, temp.path)).messages;
  assert.ok(isBlock(prepared[1]) && prepared[2].content === "Build the page.");
  assert.ok(text(prepared[1].content).includes(`Plan at the start of this run (later update_plan calls supersede it):\n${JSON.stringify(started)}`));
  assert.match(text(prepared[1].content), /this run started at 09:30 local time/);
  assert.ok(!text(prepared[0].content).includes(JSON.stringify(started)) && !text(prepared[0].content).includes(JSON.stringify(live)));
  // A small window compacts the old turn away; the first history message then carries the memory and the live plan as
  // they were at that step, the head stays as it was, and the block stays.
  addMessage(conversation.id, "assistant", "Earlier notes " + "detail ".repeat(9000));
  addMessage(conversation.id, "user", "Now add the footer.");
  const compacted = (await prepareMessages(conversation.id, 2, { ...cfg, contextTokens: 24576 }, temp.path)).messages;
  assert.equal(compacted[0].content, prepared[0].content, "compaction does not change the head");
  assert.ok(isCompactedMemory(compacted[1]));
  assert.match(text(compacted[1].content), /<conversation_memory>/);
  assert.ok(text(compacted[1].content).includes(`Plan when the history was compacted (later update_plan calls supersede it):\n${JSON.stringify(live)}`));
  assert.ok(compacted.some(isBlock), "the current run's block is indispensable");
  // Until the next step the message is the same bytes, whatever the plan says by then.
  savePlan(conversation.id, [...live, { step: "Add the footer", status: "in_progress" }]);
  const later = (await prepareMessages(conversation.id, 3, { ...cfg, contextTokens: 24576 }, temp.path)).messages;
  assert.deepEqual(later[1], compacted[1]);
});

test("a delegated worker's block states the task it shares with its parent; the worker policy stays a trailing system message", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  const provider = await fakeProvider((body, response) => { bodies.push(body); reply(response, { content: "Worker findings." }); });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  saveBot({ ...getBot("researcher"), model: "worker-model", endpoint: "test" });
  const conversation = createConversation("Parent", "spark");
  const parent = beginRun(conversation.id, temp.path, "test", "parent-model");
  cleanups.push(() => { if (getRun(parent.run.id)?.status === "running") { stopRun(parent.run.id); finishRun(parent.run.id, "stopped"); } parent.dispose(); });
  addMessage(conversation.id, "user", "Research this.", { runId: parent.run.id });
  const [result] = await delegateTasks([{ title: "Look it up", bot_id: "researcher", prompt: "Find the fixture." }],
    { conversationId: conversation.id, runId: parent.run.id, workspace: temp.path, signal: parent.controller.signal, bot: getBot(), endpoint: "test", model: "parent-model" });
  assert.equal(result.status, "completed");
  const messages = bodies[0].messages, block = text(messages.find(isBlock).content);
  assert.match(block, new RegExp(`"parentRunId":"${parent.run.id}"`));
  assert.match(block, /"remainingModelRequestsAtRunStart":\d+/);
  assert.match(block, /Continue and consultation share this task's request allowance/);
  assert.equal(messages.at(-1).role, "system"); assert.equal(messages.at(-1).content, WORKER_INSTRUCTION);
  assert.equal(listMessages(result.conversationId).filter(row => row.role === "user").length, 1, "the block is never stored as a message");
});

test("the stated response limit is the ceiling or the room rounded down to 1 KiB, never above max_tokens; more room needs a step or a 1 KiB level", () => {
  assert.equal(statedOutputTokens(16384, 16384), 16384);
  assert.equal(statedOutputTokens(13000, 13000), 13000, "a request that gets the whole ceiling states it exactly");
  assert.equal(statedOutputTokens(16384, 13000), 12288);
  assert.equal(statedOutputTokens(16384, 3848), 3072);
  assert.equal(statedOutputTokens(16384, 2047), 1024);
  assert.equal(statedOutputTokens(16384, 900), 900);
  assert.equal(statedOutputTokens(4096, 5000), 4096);
  // limitToTell(told, ceiling, room): told undefined is the head's ceiling; null means no note is needed.
  assert.equal(limitToTell(undefined, 16384, 20000), null, "the head's budget fits");
  assert.equal(limitToTell(undefined, 16384, 16384), null);
  assert.equal(limitToTell(undefined, 16384, 13000), 12288, "any room below the ceiling is told, not only below 75% of it");
  assert.equal(limitToTell(undefined, 4096, 3664), 3072);
  assert.equal(limitToTell(3072, 4096, 1500), 1024, "less room is always told");
  assert.equal(limitToTell(900, 4096, 850), 850);
  assert.equal(limitToTell(1024, 4096, 1900), null, "a told limit that still fits stays; 1 KiB more is not worth a note");
  assert.equal(limitToTell(1024, 4096, 3500), 3072, "a step more is told");
  assert.equal(limitToTell(15360, 16384, 20000), null);
  assert.equal(limitToTell(12288, 16384, 20000), undefined, "the full budget again");
  assert.equal(limitToTell(3072, 2048, 5000), undefined, "a closing answer's smaller ceiling replaces a larger told limit");
  assert.equal(limitToTell(Infinity, 16384, 20000), undefined, "an unknown earlier limit is replaced by the current one");
  assert.equal(limitToTell(Infinity, 4096, 2000), 1024);
  // Below 1 KiB a told limit is not rounded: it rises at the first 1 KiB level, or when the room doubles.
  assert.equal(limitToTell(322, 4096, 1800), 1024, "a small limit does not stay while the room is back above 1 KiB");
  assert.equal(limitToTell(174, 4096, 1700), 1024);
  assert.equal(limitToTell(946, 4096, 1900), 1024);
  assert.equal(limitToTell(322, 4096, 500), null);
  assert.equal(limitToTell(322, 4096, 700), 700);
  assert.equal(limitToTell(300, 512, 600), undefined, "a ceiling below 1 KiB: the full budget again");
});
