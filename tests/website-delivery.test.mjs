import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, saveReceipt } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { artifactFromRun, recordedOpenPaths, snapshotPreview, websiteArtifactsFromRun } from "../lib/client/chatTurns.ts";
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

test("Open under an answer is held to the recorded bytes for a verified website and an unchanged declared output only", () => {
  // Turn 1 writes chart.png and turn 2 writes it again. Open on turn 1's row then answered "This file changed since this
  // run" and opened nothing, because the redesigned row handed the recorded hash to Open for every file (review before
  // 3.3.0). Before the redesign only a website and a declared output stood for their bytes; a file the run changed and
  // a picture it only looked at opened as they are now.
  const run = recorded(), receipt = JSON.parse(run.receipt);
  receipt.changes = [
    { path: "site\\index.html", sha256: hash, operation: "write" }, // the verified website, written by this run
    { path: "chart.png", sha256: hash, operation: "write" }, // changed, and declared as an output below
    { path: "docs\\page.html", sha256: hash, operation: "write" }, // changed only
    { path: "screenshots/shot.png", sha256: hash, operation: "browser" }, // the browser's own evidence
  ];
  receipt.artifacts = [
    { path: "chart.png", sha256: hash, bytes: 10, producer: "write_file" },
    { path: "report.pdf", sha256: hash, bytes: 10, producer: "run_command" }, // declared, with no change of it recorded
    { path: "screenshots/shot.png", sha256: hash, bytes: 10, producer: "browser" },
  ];
  receipt.viewed = [{ path: "reference.png", sha256: hash }];
  assert.deepEqual([...recordedOpenPaths(run, receipt)].sort(), ["report.pdf", "site/index.html"]);
  receipt.changes = [];
  assert.deepEqual([...recordedOpenPaths(run, receipt)].sort(), ["chart.png", "report.pdf", "screenshots/shot.png", "site/index.html"],
    "with no change of them recorded, the declared outputs stand for their bytes");
  assert.deepEqual([...recordedOpenPaths({ ...run, status: "failed" }, receipt)].sort(), ["chart.png", "report.pdf", "screenshots/shot.png"],
    "a run that did not complete advertises no website");

  // Turn 1 plots trend.png with a script (a declared output of run_command, so no change of it is recorded) and looks at
  // it with view_image; turn 2 runs the script again. Before the redesign the picture stood in two rows under turn 1:
  // Outputs, whose Open refused the changed file, and Pictures, whose Open opened it as it is now. The redesign left one
  // row, and the rule above gave it the hash, so nothing opened it any more. The one row follows the Pictures row: a
  // decision taken with the second review before 3.3.0, which the exclusion of viewed pictures in the rule carries alone.
  for (const name of ["trend.png", "trend.JPG", "trend.jpeg", "trend.webp", "trend.gif"]) {
    const plotted = { ...receipt, artifacts: [...receipt.artifacts, { path: `plots\\${name}`, sha256: hash, bytes: 10, producer: "run_command" }] };
    assert.ok(recordedOpenPaths(run, plotted).has(`plots/${name}`), `${name}: made by a command and not looked at, it stands for its bytes`);
    plotted.viewed = [...receipt.viewed, { path: `plots/${name}`, sha256: hash }];
    assert.deepEqual([...recordedOpenPaths(run, plotted)].sort(), ["chart.png", "report.pdf", "screenshots/shot.png", "site/index.html"],
      `${name}: made by a command and then looked at, it opens as it is now`);
  }
  // Only a picture had that second row, so a viewed entry that is no picture releases nothing; and a picture among the
  // reference rows is released like one among the outputs, however its path was written.
  receipt.viewed = [{ path: "reference.png", sha256: hash }, { path: "report.pdf", sha256: hash }, { path: "screenshots\\shot.png" }];
  assert.deepEqual([...recordedOpenPaths(run, receipt)].sort(), ["chart.png", "report.pdf", "site/index.html"]);

  // app/RunReceiptView.tsx has no component harness here, so this pins its wiring at the source: the row's review
  // button gets the target with its hash, and Open gets the hash only for a path the rule names.
  const view = readFileSync(new URL("../app/RunReceiptView.tsx", import.meta.url), "utf8");
  assert.match(view, /onClick=\{\(\) => open\(target\)\}/);
  assert.match(view, /<OpenFileButton target=\{recorded \? target : \{ \.\.\.target, sha256: undefined \}\}/);
  assert.match(view, /const recorded = recordedOpenPaths\(run, receipt\);/);
  assert.equal(view.match(/recorded\.has\(path\)/g)?.length, 2, "the output rows and the reference rows both ask the rule");
});

test("real worker file and parent verification survive conversation reload; explicit open refuses changed bytes", async () => {
  temporary = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temporary.path, "agent"), AGENT_WORKSPACE: temporary.path,
    SPARK_CHAT_CONFIG_FILE: join(temporary.path, "config.env") });
  const start = (conversation, options) => { const entry = beginRun(conversation.id, temporary.path, "test", "test-model", undefined, options); entries.push(entry); return entry; };
  const parentChat = createConversation("Website result", "spark"), parent = start(parentChat);
  const parentContext = { conversationId: parentChat.id, runId: parent.run.id, workspace: temporary.path };
  addMessage(parentChat.id, "user", "Create a simple website.", { runId: parent.run.id });
  await executeTool("set_task_contract", { objective: "Create a simple website", requirements: [{ requirement: "The page contains the requested title", kind: "artifact",
    checks: [{ kind: "file_contains", target: "site/index.html", expected: "Fixture website", description: "Requested title" }] }] }, parentContext);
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
