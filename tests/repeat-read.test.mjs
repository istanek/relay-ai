import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, addObservation, closeDb, createConversation, getObservation, insertRun, markObservationsPacked, saveMemory } from "../lib/storage/db.ts";
import { archiveIfLarge, messageObservationHandle, withHandle } from "../lib/prompt/observations.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { writeWorkspaceFile } from "../lib/tools/workspace.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  const conversation = createConversation("Repeat read");
  const runId = "run-repeat";
  insertRun({ id: runId, conversation_id: conversation.id, status: "running", workspace: temp.path, endpoint: "test", model: "m", started: Date.now() });
  return { root: temp.path, context: { conversationId: conversation.id, workspace: temp.path, runId } };
}

/** What the loop does after a tool returns: the result is stored as this run's tool message. */
const store = (context, outcome, name = "read_file") =>
  addMessage(context.conversationId, "tool", JSON.stringify(outcome.result), { toolCallId: `c${Math.random()}`, name, runId: context.runId });

test("reading the same unchanged file twice in a run returns a pointer, not the bytes again", async () => {
  // Observed: four identical reads of a 174 KB file in one run, each archived as its own observation
  // and sent in full until a compaction step packed it.
  const { root, context } = setup();
  writeWorkspaceFile("big.txt", "line one\nline two\nline three\n", root);

  const first = await executeTool("read_file", { path: "big.txt" }, context);
  assert.match(first.result.content, /line two/);
  store(context, first);

  const second = await executeTool("read_file", { path: "big.txt" }, context);
  assert.equal(second.result.unchanged, true);
  assert.equal(second.result.content, undefined, "the bytes are not sent a second time");
  assert.equal(second.result.sha256, first.result.sha256);
  assert.match(second.result.note, /already read this file in this run/);
  assert.match(second.detail, /unchanged since your earlier read/);
});

test("a file that changed between the reads is read again in full", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("notes.md", "before", root);
  store(context, await executeTool("read_file", { path: "notes.md" }, context));
  writeWorkspaceFile("notes.md", "after", root);
  const again = await executeTool("read_file", { path: "notes.md" }, context);
  assert.equal(again.result.content, "after");
  assert.equal(again.result.unchanged, undefined);
});

test("a different range of the same file is a different read", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("long.txt", Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n"), root);
  store(context, await executeTool("read_file", { path: "long.txt", start_line: 1, max_lines: 10 }, context));
  const later = await executeTool("read_file", { path: "long.txt", start_line: 20, max_lines: 10 }, context);
  assert.equal(later.result.unchanged, undefined);
  assert.match(later.result.content, /line 20/);
});

test("a short first page cannot suppress a longer range or a full-file read", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("index.html", Array.from({ length: 150 }, (_, index) => `line ${index + 1}`).join("\n"), root);
  store(context, await executeTool("read_file", { path: "index.html", max_lines: 10 }, context));
  for (const args of [{ path: "index.html", max_lines: 120 }, { path: "index.html" }]) {
    const next = await executeTool("read_file", args, context);
    assert.equal(next.result.unchanged, undefined);
    assert.match(next.result.content, /line 120/);
  }
  store(context, await executeTool("read_file", { path: "index.html" }, context));
  const covered = await executeTool("read_file", { path: "index.html", max_lines: 120 }, context);
  assert.equal(covered.result.unchanged, true, "a genuine covering read still avoids resending identical evidence");
});

test("omitted and packed reads return exact bytes even when an archive still exists", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("small.txt", "original small file", root);
  const row = store(context, await executeTool("read_file", { path: "small.txt" }, context));
  saveMemory(context.conversationId, "Earlier details omitted.", [row.id]);
  assert.equal((await executeTool("read_file", { path: "small.txt" }, context)).result.content, "original small file");

  writeWorkspaceFile("large.txt", "A line of original evidence.\n".repeat(600), root);
  const first = await executeTool("read_file", { path: "large.txt" }, context);
  const original = JSON.stringify(first.result), archived = archiveIfLarge(context.conversationId, "read_file", original, 1);
  assert.ok(archived.handle);
  const saved = addMessage(context.conversationId, "tool", withHandle(original, archived.handle), { name: "read_file", runId: context.runId });
  saveMemory(context.conversationId, "Earlier details omitted.", [row.id, saved.id]);
  const again = await executeTool("read_file", { path: "large.txt" }, context);
  assert.equal(again.result.unchanged, undefined);
  assert.equal(again.result.content, first.result.content);
  assert.equal(again.result.contextRecovery.reason, "omitted");
  saveMemory(context.conversationId, "", []);
  markObservationsPacked([archived.handle], 2);
  const packed = await executeTool("read_file", { path: "large.txt", start_line: 20, max_lines: 5 }, context);
  assert.equal(packed.result.contextRecovery.reason, "packed");
  assert.equal(packed.result.content.split('\n').length, 5);
  const current = store(context, packed);
  assert.ok(current.id);
  assert.equal((await executeTool("read_file", { path: "large.txt", start_line: 20, max_lines: 5 }, context)).result.unchanged, true, "a visible restored range is deduplicated normally");
});

test("a 32k prompt can omit an unnamed 13KB source, restore a targeted range and perform the actual repair", async () => {
  const { root, context } = setup(); useProvider("http://127.0.0.1:1/v1");
  const lines = Array.from({ length: 234 }, (_, i) => `<!-- source line ${i + 1}: ${'preserved '.repeat(4)}-->`);
  lines[0] = '<!doctype html><html><body>'; lines[119] = '<button>BROKEN_CONTROL</button>'; lines[233] = '</body></html>';
  writeWorkspaceFile("index.html", lines.join('\n'), root);
  // Exact human-named inputs now retain priority at this size. Exercise actual
  // omission/recall for ordinary discovered implementation source instead.
  addMessage(context.conversationId, 'user', 'Repair the broken control without changing the rest of the page.', { runId: context.runId });
  let serial = 0;
  const saveCall = (name, args, result) => {
    const id = `context-${++serial}`;
    addMessage(context.conversationId, 'assistant', '', { runId: context.runId, toolCalls: JSON.stringify([{ id, type:'function', function:{name, arguments:JSON.stringify(args)} }]) });
    const payload = JSON.stringify(result), packed = archiveIfLarge(context.conversationId, name, payload, serial);
    return { row:addMessage(context.conversationId, 'tool', withHandle(payload, packed.handle), { name, toolCallId:id, runId:context.runId }), handle:packed.handle };
  };
  const tracker = new RunProgress(), first = await executeTool('read_file', { path:'index.html' }, context);
  const saved = saveCall('read_file', { path:'index.html' }, first.result);
  assert.ok(saved.handle); tracker.observe('read_file', {}, first.result, 'done');
  for (let n=0;n<12;n++) addMessage(context.conversationId, 'assistant', `Earlier task detail ${n}. ` + 'Historical detail does not contain the source bytes. '.repeat(800), { runId:context.runId });
  // Newer implementation sources exceed the actual token budget. A fixed
  // number of tiny reads must no longer evict an otherwise fitting source.
  for (const name of Array.from({ length: 8 }, (_, index) => `helper-${index}`)) {
    const path = `${name}.js`;
    writeWorkspaceFile(path, `export const name = ${JSON.stringify(name)};\n` + '// Implementation details retained for the pending repair.\n'.repeat(210), root);
    const read = await executeTool('read_file', { path }, context);
    assert.equal(read.result.error, undefined);
    saveCall('read_file', { path }, read.result);
  }
  saveCall('list_files', {}, {entries:[]});
  saveCall('list_files', {}, {entries:[]});
  const cfg = { endpoint:resolveEndpoint('test'), model:'fixture', contextTokens:32768, maxTokens:4096, outputReserve:16384, skipAuxiliaryReduction:true, enableThinking:false, temperature:0 };
  const compacted = await prepareMessages(context.conversationId, 1, cfg, root);
  assert.ok(compacted.omittedIds.includes(saved.row.id), 'real context preparation removed the original source');
  assert.ok(getObservation(saved.handle), 'archival availability does not mean bytes remain in the prompt');
  tracker.observe('list_files', {}, {entries:[]}, 'done');
  for (let n=0;n<4;n++) tracker.observe('list_files', {}, {entries:[]}, 'done');
  const restored = await executeTool('read_file', {path:'index.html', start_line:118, max_lines:5}, context);
  assert.match(restored.result.content, /BROKEN_CONTROL/);
  assert.equal(restored.result.contextRecovery.reason, 'omitted');
  const measured = tracker.observe('read_file', {}, restored.result, 'done');
  assert.equal(measured.fresh, false); assert.equal(measured.restored, true); assert.equal(measured.stalled, 4);
  saveCall('read_file', {path:'index.html', start_line:118, max_lines:5}, restored.result);
  const ready = await prepareMessages(context.conversationId, 2, cfg, root);
  assert.match(ready.messages.findLast(message=>message.role==='tool').content, /BROKEN_CONTROL/);
  const edited = await executeTool('edit_file', {path:'index.html', old_text:'BROKEN_CONTROL', new_text:'WORKING_CONTROL', expected_hash:restored.result.sha256}, context);
  assert.equal(tracker.observe('edit_file', {}, edited.result, 'done').stalled, 0);
  const checked = await executeTool('read_file', {path:'index.html', start_line:120, max_lines:1}, context);
  assert.equal(checked.result.content, '<button>WORKING_CONTROL</button>');
});

test("only an evicted prior archive page receives recovery metadata", async () => {
  const {root, context} = setup();
  writeWorkspaceFile('page.txt', 'Original source line.\n'.repeat(800), root);
  const file = await executeTool('read_file', {path:'page.txt'}, context);
  const archived = archiveIfLarge(context.conversationId, 'read_file', JSON.stringify(file.result), 1);
  const first = await executeTool('obs_recall', {handle:archived.handle, page:1}, context);
  assert.equal(first.result.contextRecovery, undefined);
  const row = store(context, first, 'obs_recall');
  assert.equal((await executeTool('obs_recall', {handle:archived.handle, page:1}, context)).result.contextRecovery, undefined);
  saveMemory(context.conversationId, 'Omitted the earlier recalled page.', [row.id]);
  const restored = await executeTool('obs_recall', {handle:archived.handle, page:1}, context);
  assert.equal(restored.result.contextRecovery.reason, 'omitted');
  assert.equal(restored.result.text, first.result.text);

  // A recalled page can itself become an on-demand packed companion, without
  // changing the original journal row or adding an @@obs marker to it.
  saveMemory(context.conversationId, '', []);
  const content = JSON.stringify(first.result);
  const handle = messageObservationHandle(context.conversationId, row.id, content);
  addObservation({handle, conversation_id:context.conversationId, tool:'obs_recall', content, bytes:Buffer.byteLength(content), first_request:3});
  assert.equal((await executeTool('obs_recall', {handle:archived.handle, page:1}, context)).result.contextRecovery, undefined,
    'An archive alone does not make a visible result unavailable');
  markObservationsPacked([handle], 3);
  const packed = await executeTool('obs_recall', {handle:archived.handle, page:1}, context);
  assert.deepEqual(packed.result.contextRecovery, {reason:'packed', sourceMessageId:row.id});
  assert.equal(packed.result.text, first.result.text);
  store(context, packed, 'obs_recall');
  assert.equal((await executeTool('obs_recall', {handle:archived.handle, page:1}, context)).result.contextRecovery, undefined,
    'A newly visible page must not keep receiving neutral-recovery treatment');
});

test("another run's read does not suppress this run's", async () => {
  const { root, context } = setup();
  writeWorkspaceFile("shared.txt", "shared", root);
  store(context, await executeTool("read_file", { path: "shared.txt" }, context));
  // A conversation holds one run at a time, so the other run belongs to another chat.
  const elsewhere = createConversation("Another chat");
  insertRun({ id: "run-other", conversation_id: elsewhere.id, status: "running", workspace: root, endpoint: "test", model: "m", started: Date.now() });
  const fresh = await executeTool("read_file", { path: "shared.txt" }, { ...context, conversationId: elsewhere.id, runId: "run-other" });
  assert.equal(fresh.result.content, "shared", "a run builds its own context and cannot point into another's");
});
