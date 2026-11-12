import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { handoffContext } from "../lib/team/handoffContext.ts";
import { handoffReferenceInstruction, selectHandoffImages } from "../lib/team/handoffReference.ts";
import { estimateTokens, prepareMessages, requestWindow } from "../lib/prompt/assembly.ts";
import { CONTEXT_MARGIN_TOKENS as MARGIN } from "../lib/harness/tokenBudget.ts";
import { requiredRunEvidence } from "../lib/prompt/runEvidenceContext.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [], entries = [];
afterEach(() => {
  for (const entry of entries.splice(0)) entry.dispose();
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const artifact = (path, extra = {}) => ({ kind: "workspace_file", path, recordedSha256: "a".repeat(64), ...extra });
const references = Array.from({ length: 5 }, (_, i) => artifact(`images/render-${i}.png`));

function fixture() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  return { root: temp.path, conversation: createConversation("One supplied picture") };
}
function start(f, options = {}, root = f.root) {
  const entry = beginRun(f.conversation.id, root, "test", "fixture", undefined, options);
  entries.push(entry); return entry;
}
function finish(entry) { finishRun(entry.run.id, "failed", "Synthetic retry fixture"); entry.dispose(); }
function saveHandoff(f, entry, { reason = "Build the page from images/render-2.png", request = "Use the picture Picaso supplied.", artifacts = references, state = "done", approved = true, status = "completed", work, raw } = {}) {
  const callId = `handoff-${listMessages(f.conversation.id).length}`;
  addMessage(f.conversation.id, "assistant", "", { runId: entry.run.id, toolCalls: JSON.stringify([{ id: callId, type: "function", function: { name: "handoff_to_bot", arguments: JSON.stringify({ bot_id: "coder", reason }) } }]) });
  const packet = { handoff: { from: { id: "picaso", avatarImage: "PRIVATE-AVATAR" }, to: { id: "coder" }, reason }, approved, status,
    work: work ?? { objective: { request }, artifact: artifacts } };
  return addMessage(f.conversation.id, "tool", raw ?? JSON.stringify(packet), { runId: entry.run.id, toolCallId: callId, name: "handoff_to_bot", state });
}
const instruction = (f, entry, root = f.root) => handoffReferenceInstruction(f.conversation.id, entry.run.id, root);

test("an exact named render selects one picture rather than every neighboring artifact", () => {
  const path = process.platform === "win32" ? "IMAGES\\RENDER-2.PNG" : "images\\render-2.png";
  assert.deepEqual(selectHandoffImages(references, "Make a website from this picture", `Use \`${path}\`.`), ["images/render-2.png"]);
  assert.deepEqual(selectHandoffImages(references, "Use images/render-2.png.backup or other/images/render-2.png", ""), []);
  assert.deepEqual(selectHandoffImages(references, "No image was selected", "Continue the task"), []);
});

test("an explicit comparison preserves both named references", () => {
  assert.deepEqual(selectHandoffImages(references, "Compare images/render-1.png with images/render-3.png.", ""), ["images/render-1.png", "images/render-3.png"]);
});

test("unsafe, malformed and unverified references cannot establish image focus", () => {
  const bad = [artifact("../outside.png"), artifact("C:\\private.png"), artifact("/private.png"), artifact("images/render.txt"),
    artifact("images/missing-hash.png", { recordedSha256: "" }), artifact("images/wrong-kind.png", { kind: "attachment" }), null, "images/string.png"];
  assert.deepEqual(selectHandoffImages(bad, JSON.stringify(bad), ""), []);
  assert.deepEqual(selectHandoffImages(null, "images/render-2.png", ""), []);
});

test("handoff selection retains a specifically requested older render before artifact truncation", () => {
  const f = fixture(), entry = start(f);
  for (let i = 0; i < 12; i++) addMessage(f.conversation.id, "tool", JSON.stringify({ verified: true, path: `images/render-${i}.png`, sha256: "b".repeat(64) }), { runId: entry.run.id, name: "generate_image" });
  addMessage(f.conversation.id, "user", "Make a website from the supplied picture.", { runId: entry.run.id });
  const work = handoffContext(f.conversation.id, entry.run.id, f.root, "Use images/render-0.png");
  assert.deepEqual(work.referenceFocus.imagePaths, ["images/render-0.png"]);
  assert.equal(work.artifact.length, 8);
  assert.ok(work.artifact.some(item => item.path === "images/render-0.png"));
  saveHandoff(f, entry, { reason: "Use images/render-0.png", work });
  assert.match(instruction(f, entry), /images\/render-0\.png/);
  assert.doesNotMatch(instruction(f, entry), /images\/render-11\.png/);
});

test("legacy successful handoff packets recover one reference without copying avatar data or rewriting history", () => {
  const f = fixture(), entry = start(f);
  const row = saveHandoff(f, entry);
  const before = listMessages(f.conversation.id);
  const text = instruction(f, entry);
  assert.match(text, /images\/render-2\.png/);
  assert.match(text, new RegExp(row.id));
  assert.doesNotMatch(text, /render-[0134]\.png|PRIVATE-AVATAR/);
  assert.deepEqual(listMessages(f.conversation.id), before);
});

test("a reference beyond the bounded request excerpt remains available from persisted handoff focus", () => {
  const f = fixture(), entry = start(f);
  addMessage(f.conversation.id, "tool", JSON.stringify({ verified: true, path: "images/late-reference.png", sha256: "c".repeat(64) }), { runId: entry.run.id, name: "generate_image" });
  addMessage(f.conversation.id, "user", `${"Website layout details. ".repeat(200)} Use images/late-reference.png`, { runId: entry.run.id });
  const work = handoffContext(f.conversation.id, entry.run.id, f.root, "Build the requested website");
  assert.doesNotMatch(work.objective.request, /late-reference\.png/);
  assert.deepEqual(work.referenceFocus.imagePaths, ["images/late-reference.png"]);
  saveHandoff(f, entry, { reason: "Build the requested website", work });
  assert.match(instruction(f, entry), /images\/late-reference\.png/);
  finish(entry);
  const resumed = start(f, { resume: true });
  assert.match(instruction(f, resumed), /images\/late-reference\.png/);
});

test("Continue preserves reference focus across attempts but a fresh request starts without stale focus", () => {
  const f = fixture(), first = start(f);
  saveHandoff(f, first);
  const expected = instruction(f, first), taskId = taskContext(first.run.id).taskId;
  finish(first);
  const second = start(f, { resume: true });
  assert.equal(taskContext(second.run.id).taskId, taskId);
  assert.equal(instruction(f, second), expected);
  finish(second);
  const third = start(f, { resume: true });
  assert.equal(instruction(f, third), expected);
  finish(third);
  const fresh = start(f);
  addMessage(f.conversation.id, "user", "Write a short text introduction, without pictures.", { runId: fresh.run.id });
  assert.notEqual(taskContext(fresh.run.id).taskId, taskId);
  assert.equal(instruction(f, fresh), "");
});

test("declined, failed, stopped and malformed handoffs create no reference focus", () => {
  const f = fixture(), entry = start(f);
  for (const options of [{ approved: false }, { status: "pending" }, { state: "error" }, { state: "stopped" }, { raw: "{invalid-json" }]) {
    saveHandoff(f, entry, options);
    assert.equal(instruction(f, entry), "");
  }
});

test("the latest completed handoff supersedes old focus even when its new references are ambiguous", () => {
  const f = fixture(), entry = start(f);
  saveHandoff(f, entry);
  assert.match(instruction(f, entry), /render-2\.png/);
  saveHandoff(f, entry, { reason: "Continue the text-writing task", request: "Write an introduction" });
  assert.equal(instruction(f, entry), "");
});

test("a different workspace, conversation or delegated child cannot inherit a parent's image focus", () => {
  const f = fixture(), parent = start(f);
  saveHandoff(f, parent);
  assert.equal(instruction(f, parent, join(f.root, "different")), "");
  const other = { ...f, conversation: createConversation("A separate worker") };
  assert.equal(handoffReferenceInstruction(other.conversation.id, parent.run.id, f.root), "");
  const child = start(other, { parentRunId: parent.run.id });
  saveHandoff(other, child);
  assert.equal(taskContext(child.run.id).taskId, taskContext(parent.run.id).taskId);
  assert.equal(instruction(other, child), "");
  finish(parent);
  const relocated = start(f, { resume: true }, join(f.root, "different"));
  assert.equal(instruction(f, relocated, relocated.run.workspace), "");
});

test("the one-source runtime reference survives removal of the original handoff unit during context compaction", async () => {
  const f = fixture(), first = start(f);
  const request = "Build a website from the picture Picaso supplied.";
  addMessage(f.conversation.id, "user", request, { runId: first.run.id });
  const handoff = saveHandoff(f, first);
  finish(first);
  const resumed = start(f, { resume: true });
  const call = { id: "latest-listing", type: "function", function: { name: "list_files", arguments: '{"path":"."}' } };
  addMessage(f.conversation.id, "assistant", "", { runId: resumed.run.id, toolCalls: JSON.stringify([call]) });
  addMessage(f.conversation.id, "tool", '{"entries":["images"]}', { runId: resumed.run.id, toolCallId: call.id, name: "list_files" });
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 65536, maxTokens: 512, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true,
    runContext: { runId: resumed.run.id, block: instruction(f, resumed).trim() } };
  const full = await prepareMessages(f.conversation.id, 1, cfg, f.root);
  const mandatory = full.messages.filter(message => !message.tool_calls?.some(item => item.function.name === "handoff_to_bot") && message.name !== "handoff_to_bot");
  // Compaction must also retain the durable journal pointer; reserve that actual
  // mandatory input while keeping insufficient room for the handoff's full packet.
  mandatory.push({ role: "user", content: `[Historical task checkpoint]\n${requiredRunEvidence(f.conversation.id, resumed.run.id, true)}` });
  const toolTokens = requestWindow(cfg).tools;
  cfg.contextTokens = estimateTokens(mandatory) + toolTokens + MARGIN + cfg.maxTokens;
  const rows = listMessages(f.conversation.id);
  const prepared = await prepareMessages(f.conversation.id, 2, cfg, f.root);
  assert.ok(getAgentState(f.conversation.id).omittedIds.includes(handoff.id));
  assert.ok(prepared.messages.some(message => message.role === "user" && message.content === request));
  assert.ok(prepared.messages.some(message => message.tool_call_id === call.id));
  assert.ok(!prepared.messages.some(message => message.name === "handoff_to_bot"));
  const wire = JSON.stringify(prepared.messages);
  assert.match(wire, /images\/render-2\.png/);
  assert.doesNotMatch(wire, /render-[0134]\.png|PRIVATE-AVATAR/);
  assert.deepEqual(listMessages(f.conversation.id), rows);
  assert.equal(instruction(f, resumed).trim(), cfg.runContext.block);
});
