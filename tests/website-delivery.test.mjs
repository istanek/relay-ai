import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, saveReceipt } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { executeTool } from "../lib/tools.ts";
import { releaseWorkspaceWriter } from "../lib/toolOperations.ts";
import { buildReceipt } from "../lib/receipts.ts";
import { artifactFromRun, snapshotPreview, websiteArtifactsFromRun } from "../lib/chatTurns.ts";
import { GET as conversationSnapshot } from "../app/api/conversations/[id]/route.ts";
import { POST as openArtifact } from "../app/api/artifacts/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initialEnv = { ...process.env }, entries = [];
let temporary;
afterEach(() => {
  for (const entry of entries.splice(0)) { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); }
  closeDb(); temporary?.cleanup(); temporary = undefined;
  delete globalThis.__sparkChatOpenFile;
  for (const key of Object.keys(process.env)) if (!(key in initialEnv)) delete process.env[key];
  Object.assign(process.env, initialEnv);
});
const hash = "a".repeat(64);
function recorded(extra = {}) {
  const receipt = { workspace: "C:/fixture", changes: [], verification: { passed: true, checkedAt: 15, contractHash: hash,
    artifacts: [{ path: "site/index.html", sha256: hash, bytes: 200 }], results: [{ passed: true }] } };
  return { id: "parent", conversation_id: "chat", status: "completed", workspace: receipt.workspace, started: 10, ended: 20,
    receipt: JSON.stringify(receipt), ...extra };
}

test("a verified HTML result is delivered without a parent write or a model-authored link", () => {
  const run = recorded();
  const target = { kind: "file", path: "site/index.html", root: run.workspace, runId: run.id, sha256: hash, view: "current" };
  assert.deepEqual(websiteArtifactsFromRun(run), [target]);
  assert.deepEqual(artifactFromRun(run), target);
  assert.deepEqual(snapshotPreview([run], undefined), target);
  const receipt = JSON.parse(run.receipt);
  receipt.changes = [{ path: "hero.png", sha256: hash, operation: "generate_image" }];
  assert.deepEqual(artifactFromRun({ ...run, receipt: JSON.stringify(receipt) }), target, "The website wins over its supporting image");
});

test("stale, failed, unfinished or malformed verification cannot advertise a completed website", () => {
  for (const status of ["running", "failed", "needs_review", "stopped"]) assert.deepEqual(websiteArtifactsFromRun(recorded({ status })), []);
  for (const change of [value => value.verification.passed = false,
    value => value.verification.checkedAt = 9, value => value.verification.checkedAt = 21,
    value => delete value.verification.contractHash, value => value.verification.artifacts = null,
    value => value.verification.results[0].passed = false, value => value.verification.results = [],
    value => value.workspace = "C:/another-workspace"]) {
    const run = recorded(), receipt = JSON.parse(run.receipt); change(receipt);
    assert.deepEqual(websiteArtifactsFromRun({ ...run, receipt: JSON.stringify(receipt) }), []);
  }
  assert.deepEqual(websiteArtifactsFromRun(recorded({ receipt: "not JSON" })), []);
});

test("website delivery accepts only bounded relative HTML artifact identities, never URLs or traversal", () => {
  const run = recorded(), receipt = JSON.parse(run.receipt);
  receipt.verification.artifacts = ["https://fixture.example/index.html", "file:///C:/private.html", "C:\\private.html", "//server/share.html",
    "../outside.html", "folder/../../outside.html", "\\private.html", "index.html?query.html", "page.html#fragment.html", "bad\u0000.html", "image.png"]
    .map(path => ({ path, sha256: hash, bytes: 100 }));
  receipt.verification.artifacts.push({ path: "invalid.html", sha256: "not-a-hash", bytes: 100 }, { path: "empty.html", sha256: hash, bytes: 0 });
  assert.deepEqual(websiteArtifactsFromRun(run, receipt), []);
  receipt.verification.artifacts.push({ path: ".\\site\\My page.HTM", sha256: hash, bytes: 100 }, { path: "site/My page.HTM", sha256: hash, bytes: 100 });
  assert.equal(websiteArtifactsFromRun(run, receipt).length, 1);
  assert.equal(websiteArtifactsFromRun(run, receipt)[0].path, "site/My page.HTM");
});

test("real worker file and parent verification survive conversation reload; explicit open refuses changed bytes", async () => {
  temporary = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temporary.path, "agent"), AGENT_WORKSPACE: temporary.path,
    SPARK_CHAT_CONFIG_FILE: join(temporary.path, "config.env") });
  const start = (conversation, options) => { const entry = beginRun(conversation.id, temporary.path, "test", "test-model", undefined, options); entries.push(entry); return entry; };
  const parentChat = createConversation("Website result", "spark"), parent = start(parentChat);
  const parentContext = { conversationId: parentChat.id, runId: parent.run.id, workspace: temporary.path };
  addMessage(parentChat.id, "user", "Create a simple website.", { runId: parent.run.id });
  await executeTool("set_task_contract", { objective: "Create a simple website", scope: ["site/index.html"], constraints: [], decisions: [], risks: [],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [0] }],
    acceptance: ["The page contains the requested title"], checks: [{ kind: "file_contains", target: "site/index.html", expected: "Fixture website", description: "Requested title" }] }, parentContext);
  const childChat = createConversation("Website implementation", "coder"), child = start(childChat, { parentRunId: parent.run.id });
  const written = await executeTool("write_file", { path: "site/index.html", content: "<!doctype html><meta charset=utf-8><title>Fixture website</title><h1>Fixture website</h1>" },
    { conversationId: childChat.id, runId: child.run.id, workspace: temporary.path });
  addMessage(childChat.id, "tool", JSON.stringify(written.result), { name: "write_file", state: "done", runId: child.run.id });
  finishRun(child.run.id, "completed"); releaseWorkspaceWriter(child.run.id); child.dispose();
  saveReceipt(child.run.id, buildReceipt(child.run.id));
  const checked = await executeTool("verify_task", {}, parentContext);
  assert.equal(checked.result.passed, true);
  addMessage(parentChat.id, "tool", JSON.stringify(checked.result), { name: "verify_task", state: "done", runId: parent.run.id });
  addMessage(parentChat.id, "assistant", "Website: `site/index.html` (single file).", { runId: parent.run.id });
  finishRun(parent.run.id, "completed"); releaseWorkspaceWriter(parent.run.id); parent.dispose();
  const receipt = buildReceipt(parent.run.id); saveReceipt(parent.run.id, receipt);
  assert.equal(receipt.changes.length, 0, "Worker authorship stays separate");
  assert.equal(JSON.parse(getRun(child.run.id).receipt).changes.length, 1);
  const response = await conversationSnapshot(new Request(`http://localhost/api/conversations/${parentChat.id}`), { params: Promise.resolve({ id: parentChat.id }) });
  const snapshot = await response.json(), run = snapshot.runs.find(item => item.id === parent.run.id), target = websiteArtifactsFromRun(run)[0];
  assert.equal(target.path, "site/index.html"); assert.equal(target.runId, parent.run.id); assert.equal(target.sha256, written.result.sha256);
  assert.deepEqual(snapshotPreview(snapshot.runs, snapshot.codePreview), target);
  const opened = []; globalThis.__sparkChatOpenFile = async path => { opened.push(path); return ""; };
  const request = extra => new Request("http://localhost/api/artifacts", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ file: target.path, root: target.root, runId: target.runId, sha256: target.sha256, ...extra }) });
  assert.equal((await openArtifact(request())).status, 200);
  assert.deepEqual(opened, [join(temporary.path, "site", "index.html")]);
  writeFileSync(opened[0], "<!doctype html><title>Changed by another editor</title>");
  const stale = await openArtifact(request()); assert.equal(stale.status, 400); assert.match((await stale.json()).error, /changed since this run/);
  assert.equal(opened.length, 1, "A changed result is never opened as the verified bytes");
  assert.equal((await openArtifact(request({ sha256: "invalid" }))).status, 400);
  assert.equal((await openArtifact(request({ root: join(temporary.path, "different") }))).status, 400);
  assert.equal(opened.length, 1);
});
