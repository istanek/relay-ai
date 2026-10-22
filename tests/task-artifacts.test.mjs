import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversation, addMessage, closeDb, finishRun, getAgentState, db } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { executeTool } from "../lib/tools.ts";
import { verificationIsCurrent } from "../lib/artifactVerification.ts";
import { acquireWorkspaceWriter, releaseWorkspaceWriter, runToolOperation, operationsForRun } from "../lib/toolOperations.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { readWorkspaceFile } from "../lib/workspace.ts";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); closeDb(); });
function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const workspace = tempWorkspace(); cleanups.push(workspace.cleanup);
  const conversation = createConversation("Real artifact checks");
  const entry = beginRun(conversation.id, workspace.path, "test", "test");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  return { root: workspace.path, entry, ctx: { runId: entry.run.id, conversationId: conversation.id, workspace: workspace.path } };
}
const contract = path => ({ objective: "Produce a valid file", scope: [path], constraints: [], acceptance: ["File works"],
  checks: [{ kind: "file_exists", target: path, description: "Artifact exists" }], decisions: [], risks: [] });

test("real HTML with broken inline JSON fails independently despite existence passing", async () => {
  const { root, ctx } = setup();
  writeFileSync(join(root, "page.html"), '<!doctype html><script type="application/json">[broken]</script>');
  await executeTool("set_task_contract", contract("page.html"), ctx);
  const result = await executeTool("verify_task", {}, ctx);
  assert.equal(result.result.passed, false);
  assert.equal(result.result.results[0].passed, true);
  assert.equal(result.result.results[1].passed, false);
});

test("verification binds actual bytes, retains immutable evidence, invalidates after outside edit", async () => {
  const { root, ctx } = setup(); const path = join(root, "result.json");
  writeFileSync(path, '{"ok":true}');
  await executeTool("set_task_contract", contract("result.json"), ctx);
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, true);
  assert.equal(verificationIsCurrent(ctx.conversationId, root), true);
  const retained = db().prepare("SELECT content FROM artifact_evidence WHERE conversation_id=?").get(ctx.conversationId);
  assert.equal(Buffer.from(retained.content).toString(), '{"ok":true}');
  writeFileSync(path, '{"ok":false}');
  assert.equal(verificationIsCurrent(ctx.conversationId, root), false);
  assert.equal(Buffer.from(retained.content).toString(), '{"ok":true}');
});

test("another run cannot write overlapping workspace until first writer releases", async () => {
  const { root, entry, ctx } = setup(); const sub = join(root, "nested"); mkdirSync(sub);
  const other = beginRun(createConversation("Other").id, sub, "test", "test");
  cleanups.push(() => { finishRun(other.run.id, "stopped"); releaseWorkspaceWriter(other.run.id); other.dispose(); });
  await executeTool("write_file", { path: "first.txt", content: "first" }, ctx);
  assert.throws(() => acquireWorkspaceWriter(other.run.id, sub), /reserved/);
  finishRun(entry.run.id, "completed"); assert.equal(releaseWorkspaceWriter(entry.run.id), true);
  assert.doesNotThrow(() => acquireWorkspaceWriter(other.run.id, sub));
});

test("unknown operation blocks replay and retains ownership after terminal state", async () => {
  const { root, entry } = setup(); let calls = 0;
  const args = { command: "uncertain-operation" };
  await assert.rejects(runToolOperation("run_command", args, entry.run.id, root, async () => { calls++; throw new Error("connection lost after dispatch"); }), /connection lost/);
  await assert.rejects(runToolOperation("run_command", args, entry.run.id, root, async () => { calls++; return { result: {} }; }), /unknown outcome/);
  assert.equal(calls, 1); assert.equal(operationsForRun(entry.run.id)[0].state, "outcome_unknown");
  finishRun(entry.run.id, "failed"); assert.equal(releaseWorkspaceWriter(entry.run.id), false);
});

test("Continue cannot weaken the original contract after an actual file write", async () => {
  const { root, entry, ctx } = setup();
  await executeTool("set_task_contract", contract("result.json"), ctx);
  const result = await executeTool("write_file", { path: "result.json", content: '{"ok":true}' }, ctx);
  addMessage(ctx.conversationId, "tool", JSON.stringify(result.result), { runId: entry.run.id, name: "write_file", state: "done" });
  finishRun(entry.run.id, "needs_review"); releaseWorkspaceWriter(entry.run.id); entry.dispose();
  const continued = beginRun(ctx.conversationId, root, "test", "test", undefined, { resume: true });
  cleanups.push(() => { finishRun(continued.run.id, "stopped"); continued.dispose(); });
  await assert.rejects(executeTool("set_task_contract", { ...contract("result.json"), checks: [] }, { ...ctx, runId: continued.run.id }), /frozen/);
  assert.equal(getAgentState(ctx.conversationId).contract.checks.length, 1);
  assert.equal(readFileSync(join(root, "result.json"), "utf8"), '{"ok":true}');
});

test("line-range edit replaces a large JSON block without echoing original content and preserves CRLF", async () => {
  const { root, ctx } = setup();
  writeFileSync(join(root, "page.html"), '<header>Keep</header>\r\n<script type="application/json">\r\n' + JSON.stringify(Array(5000).fill(7)) + '\r\n</script>\r\n<footer>Keep</footer>\r\n');
  const before = readWorkspaceFile("page.html", root, 3, 1);
  const result = await executeTool("edit_file", { path: "page.html", start_line: 3, end_line: 3, new_text: "[1,2,3]", expected_hash: before.sha256 }, ctx);
  assert.equal(result.result.verified, true);
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), '<header>Keep</header>\r\n<script type="application/json">\r\n[1,2,3]\r\n</script>\r\n<footer>Keep</footer>\r\n');
  const preserved = readFileSync(join(root, "page.html"), "utf8");
  const conflict = await executeTool("edit_file", { path: "page.html", start_line: 3, end_line: 3, new_text: "bad", expected_hash: before.sha256 }, ctx);
  assert.equal(conflict.result.code, "html_version_required"); assert.equal(conflict.result.versionCreated, false);
  assert.equal(conflict.result.originalPreserved, true); assert.equal(conflict.result.suggestedPath, "page-v2.html");
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), preserved);
  assert.throws(() => readFileSync(join(root, "page-v2.html")), { code: "ENOENT" });
  await assert.rejects(executeTool("edit_file", { path: "page.html", start_line: 3, end_line: 3, new_text: "bad" }, ctx), /require/);
});

test("line-range edit rejects ambiguous modes and invalid ranges before writing", async () => {
  const { root, ctx } = setup(); writeFileSync(join(root, "a.txt"), "one\ntwo\nthree");
  const hash = readWorkspaceFile("a.txt", root).sha256;
  await assert.rejects(executeTool("edit_file", { path: "a.txt", start_line: 2, end_line: 99, new_text: "bad", expected_hash: hash }, ctx), /range/);
  await assert.rejects(executeTool("edit_file", { path: "a.txt", old_text: "one", start_line: 1, end_line: 1, new_text: "bad", expected_hash: hash }, ctx), /either/);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\ntwo\nthree");
  await executeTool("edit_file", { path: "a.txt", start_line: 2, end_line: 2, new_text: "", expected_hash: hash }, ctx);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nthree");
});
