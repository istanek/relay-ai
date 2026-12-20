import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { createConversation, addMessage, closeDb, finishRun, getAgentState, db } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { artifactPaths, verificationIsCurrent } from "../lib/review/artifactVerification.ts";
import { declaredArtifactPaths, declareRunArtifacts, noteArtifactScope, unresolvedArtifactScope, reconcileDirectoryDeclarations, reconcileInputDeclarations, recordRunArtifacts, registeredArtifacts } from "../lib/review/artifactRegistry.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { acquireWorkspaceWriter, releaseWorkspaceWriter, runToolOperation, operationsForRun } from "../lib/tools/toolOperations.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { readWorkspaceFile } from "../lib/tools/workspace.ts";
import { disconnectMcp } from "../lib/integrations/mcpServers.ts";

const cleanups = [];
// A test that started a stdio MCP server and failed before its last call would leave the server running, and the file waiting for it.
afterEach(async () => { await disconnectMcp(); for (const cleanup of cleanups.splice(0).reverse()) cleanup(); closeDb(); });
function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const workspace = tempWorkspace(); cleanups.push(workspace.cleanup);
  const conversation = createConversation("Real artifact checks");
  const entry = beginRun(conversation.id, workspace.path, "test", "test");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  return { root: workspace.path, entry, ctx: { runId: entry.run.id, conversationId: conversation.id, workspace: workspace.path } };
}
const contract = (path, extra = []) => ({ objective: "Produce a valid file", requirements: [{ requirement: "The declared artifact exists", kind: "artifact",
  checks: [{ kind: "file_exists", target: path, description: "Artifact exists" }, ...extra] }] });

test("directory output declarations are rejected before they can poison the file registry", async () => {
  const {root,ctx}=setup();mkdirSync(join(root,'images'));
  assert.throws(()=>declaredArtifactPaths(['images'],root),/directory.*individual/);
  await assert.rejects(executeTool('verify_task',{outputs:['images']},ctx),/directory.*individual/);
  await assert.rejects(executeTool('run_command',{command:'echo should-not-run',outputs:['images']},ctx),/directory.*individual/);
  assert.deepEqual(registeredArtifacts(ctx.runId),[]);
});

test("a misspelled verification output is rejected atomically and the real deliverable can still complete", async () => {
  const { root, ctx } = setup();
  await executeTool('set_task_contract', contract('result.json'), ctx);
  await executeTool('write_file', { path: 'result.json', content: '{"ok":true}' }, ctx);
  const originalArtifacts = registeredArtifacts(ctx.runId);
  const originalContract = structuredClone(getAgentState(ctx.conversationId).contract);
  await assert.rejects(executeTool('verify_task', { outputs: ['result.json', 'misspelled.json'] }, ctx),
    /misspelled\.json.*existing readable file.*no.*saved/i);
  assert.deepEqual(registeredArtifacts(ctx.runId), originalArtifacts, 'No partial registration from the invalid list');
  assert.deepEqual(getAgentState(ctx.conversationId).contract, originalContract);
  assert.equal((await executeTool('verify_task', { outputs: ['result.json'] }, ctx)).result.passed, true);
  assert.deepEqual(registeredArtifacts(ctx.runId).map(row => row.path), ['result.json']);
  unlinkSync(join(root, 'result.json'));
  assert.equal((await executeTool('verify_task', { outputs: [] }, ctx)).result.passed, false,
    'Correcting a typo never excuses a real output that has disappeared');
});

test("an invalid verification list cannot acknowledge unknown output scope or promote a temporary file", async () => {
  const { ctx } = setup();
  await executeTool('set_task_contract', contract('result.json'), ctx);
  await executeTool('write_file', { path: 'result.json', content: '{}' }, ctx);
  await executeTool('write_file', { path: 'helper.txt', content: 'temporary', purpose: 'temporary', expected_hash: '' }, ctx);
  noteArtifactScope(ctx.runId, false);
  await assert.rejects(executeTool('verify_task', { outputs: ['helper.txt', 'missing.txt'] }, ctx), /no.*saved/i);
  assert.equal(unresolvedArtifactScope(ctx.runId), true);
  assert.equal(registeredArtifacts(ctx.runId).find(row => row.path === 'helper.txt').temporary, true);
  assert.equal((await executeTool('verify_task', { outputs: ['result.json'] }, ctx)).result.passed, true);
  assert.equal(unresolvedArtifactScope(ctx.runId), false);
});

test("explicit files repair a legacy directory declaration without discarding file evidence or criteria",async()=>{
  const {root,ctx}=setup();mkdirSync(join(root,'images'));writeFileSync(join(root,'images/a.txt'),'one');writeFileSync(join(root,'images/b.txt'),'two');
  await executeTool('set_task_contract',contract('images/a.txt'),ctx);
  // Reproduce an old admitted declaration; no model or passed verification is seeded.
  declareRunArtifacts(ctx.runId,root,['images'],'run_command');
  const before=structuredClone(getAgentState(ctx.conversationId).contract);
  assert.throws(()=>reconcileDirectoryDeclarations(ctx.runId,root,['images/a.txt']),/including images\/b.txt/);
  assert.equal(registeredArtifacts(ctx.runId).length,1);
  const verified=await executeTool('verify_task',{outputs:['images/a.txt','images/b.txt']},ctx);
  assert.equal(verified.result.passed,true);
  assert.deepEqual(getAgentState(ctx.conversationId).contract,before);
  assert.deepEqual(registeredArtifacts(ctx.runId).map(row=>row.path).sort(),['images/a.txt','images/b.txt']);
  const event=JSON.parse(db().prepare("SELECT payload FROM task_events WHERE type='artifact_directory_declaration_corrected'").get().payload);
  assert.equal(event.records[0].path,'images');assert.equal(event.requiresVerification,true);
  unlinkSync(join(root,'images/b.txt'));
  assert.equal((await executeTool('verify_task',{},ctx)).result.passed,false,'Removing a formerly declared file still fails');
});

// Terminal-Bench, 2026-12-20 (build-pov-ray): the task's own tests passed, and the run ended needs_review after 75
// requests; 11 of its 19 verify_task calls were refused with "Replace directory output povray-2.2/povdoc with all its
// individual files". A folder that exists is refused as an output when the command is admitted (the first test of this
// file). One the command itself creates, an unpacked archive or a build tree, does not exist yet, so its name is taken,
// and from then on the folder stands in the registry. Up to 32 files can still be listed one by one. Beyond that no
// list is taken, the empty one included, for that folder or for any other output, and a verification without a list
// fails on "it is a folder": the only way left is to delete the tree and record its absence.
// Owner's decision of 2026-12-20 ("Ano, možnost A"): the rule of the first test is finished. A folder is not an output,
// so a name under which the command made one is not kept (withdrawFolderOutputs in lib/review/artifactRegistry.ts). The
// run's output scope is open again, and the "Declared output scope" check holds the answer until files, or none, are
// declared with verify_task. Until then every file of such a folder had to be listed.
test("a folder a command created under a declared output name leaves the run a way to declare its outputs", async () => {
  const { root, ctx } = setup();
  const unpack = "const fs=require('node:fs');fs.mkdirSync('src/doc',{recursive:true});for(let i=0;i<40;i++)fs.writeFileSync('src/doc/page'+i+'.txt','text');";
  await executeTool("write_file", { path: "unpack.cjs", content: unpack, purpose: "temporary", expected_hash: "" }, ctx);
  const unpacked = await executeTool("run_command", { command: "node unpack.cjs", outputs: ["src/doc"] }, ctx);
  assert.equal(unpacked.result.exitCode, 0);
  assert.equal(readdirSync(join(root, "src", "doc")).length, 40, "more files than one list of outputs holds");
  // The name is not kept, the result says which, and nothing is reported as missing.
  assert.deepEqual(unpacked.result.folderOutputs, ["src/doc"]);
  assert.equal("artifacts" in unpacked.result, false); assert.equal("artifactWarning" in unpacked.result, false);
  assert.equal(registeredArtifacts(ctx.runId, true).some(row => row.path === "src/doc"), false);
  const event = JSON.parse(db().prepare("SELECT payload FROM task_events WHERE type='artifact_folder_declaration_withdrawn'").get().payload);
  assert.deepEqual(event.paths, ["src/doc"]); assert.equal(event.producer, "run_command");
  // The answer is held as after a call that named no outputs: the check is the same one.
  assert.equal(unresolvedArtifactScope(ctx.runId), true);
  await executeTool("write_file", { path: "result.txt", content: "built" }, ctx);
  const held = await executeTool("verify_task", {}, ctx);
  assert.equal(held.result.passed, false);
  assert.deepEqual(held.result.results.filter(item => !item.passed).map(item => item.check.description), ["Declared output scope"]);
  const verified = await executeTool("verify_task", { outputs: ["result.txt"] }, ctx);
  assert.equal(verified.result.passed, true);
  assert.equal(unresolvedArtifactScope(ctx.runId), false);
  assert.equal(existsSync(join(root, "src", "doc", "page0.txt")), true, "without deleting the tree");
  // Named again now that it exists, the folder is refused when the command is admitted, as any folder is.
  await assert.rejects(executeTool("run_command", { command: "node unpack.cjs", outputs: ["src/doc"] }, ctx), /src\/doc is a directory/);
});

test("files named beside a folder are recorded, and a name the task already had a record of is not withdrawn", async () => {
  const { root, ctx } = setup();
  const build = "const fs=require('node:fs');fs.mkdirSync('site');fs.writeFileSync('site/index.html','<p>x</p>');fs.writeFileSync('out.txt','done');";
  await executeTool("write_file", { path: "build.cjs", content: build, purpose: "temporary", expected_hash: "" }, ctx);
  const built = await executeTool("run_command", { command: "node build.cjs", outputs: ["site", "out.txt"] }, ctx);
  assert.deepEqual(built.result.folderOutputs, ["site"]);
  assert.deepEqual(built.result.artifacts.map(file => [file.path, Boolean(file.sha256)]), [["out.txt", true]]);
  assert.equal((await executeTool("verify_task", { outputs: [] }, ctx)).result.passed, true, "out.txt is verified, the folder was declared as no deliverable");
  assert.deepEqual(registeredArtifacts(ctx.runId, true).filter(row => !row.temporary).map(row => row.path), ["out.txt"]);
  // A name the task already has a record of is not withdrawn: it stays in the registry, without a hash now, and is
  // corrected like any folder there (reconcileDirectoryDeclarations, the test of the legacy declaration above).
  const swap = "const fs=require('node:fs');fs.unlinkSync('out.txt');fs.mkdirSync('out.txt');fs.writeFileSync('out.txt/part','x');";
  await executeTool("write_file", { path: "swap.cjs", content: swap, purpose: "temporary", expected_hash: "" }, ctx);
  const swapped = await executeTool("run_command", { command: "node swap.cjs", outputs: ["out.txt"] }, ctx);
  assert.equal("folderOutputs" in swapped.result, false);
  assert.deepEqual(swapped.result.artifacts.map(file => [file.path, file.sha256]), [["out.txt", null]]);
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, false);
  assert.equal(existsSync(join(root, "out.txt", "part")), true);
});

// The independent reading of 2026-12-20 (F1): a name the registry already holds is not withdrawn, also when it holds
// it only because an earlier call gave it and did not make it. This is the limit as it stands, not a wish: counting
// such a name as new would let a later call retire an output the run still owes, which the owner has not decided.
test("a retry that makes a folder under a name an earlier call gave and did not make is not withdrawn", async () => {
  const { root, ctx } = setup();
  const failed = await executeTool("run_command", { command: "node missing-script.cjs", outputs: ["tree"] }, ctx);
  assert.notEqual(failed.result.exitCode, 0);
  assert.deepEqual(registeredArtifacts(ctx.runId, true).map(row => [row.path, row.sha256]), [["tree", null]], "the name is owed from now on");
  const make = "const fs=require('node:fs');fs.mkdirSync('tree');for(let i=0;i<40;i++)fs.writeFileSync('tree/f'+i,'x');";
  await executeTool("write_file", { path: "make.cjs", content: make, purpose: "temporary", expected_hash: "" }, ctx);
  const retried = await executeTool("run_command", { command: "node make.cjs", outputs: ["tree"] }, ctx);
  assert.equal(retried.result.exitCode, 0); assert.equal("folderOutputs" in retried.result, false);
  assert.deepEqual(retried.result.artifacts.map(file => [file.path, file.sha256]), [["tree", null]]);
  await assert.rejects(executeTool("verify_task", { outputs: [] }, ctx), /Directory output tree exceeds the bounded entry count/);
  assert.equal(readdirSync(join(root, "tree")).length, 40);
});

// The same server makes its folder and answers, or makes it and fails the call. Its answer carries a field named like
// the app's own, which decides nothing.
test("an MCP call that makes a folder under a name it gave is treated as a command is, also when the call fails", async () => {
  const { root, ctx } = setup();
  const previous = process.env.SPARK_MCP_SERVERS;
  cleanups.push(() => { if (previous === undefined) delete process.env.SPARK_MCP_SERVERS; else process.env.SPARK_MCP_SERVERS = previous; });
  const server = folder => { process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ id: "folders", name: "Folder fixture", enabled: true, transport: "stdio",
    command: process.execPath, args: [resolve("tests/fixtures/mcp-folder.mjs"), join(root, folder)], env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {} }])).toString("base64"); };
  server("site");
  const made = await executeTool("mcp_call", { server: "folders", tool: "make", arguments: "{}", outputs: ["site"] }, ctx);
  assert.deepEqual(made.withdrawnOutputs, ["site"]); assert.deepEqual(made.result.folderOutputs, ["site"], "the app's names, not the server's");
  assert.equal(registeredArtifacts(ctx.runId, true).some(row => row.path === "site"), false);
  assert.equal(unresolvedArtifactScope(ctx.runId), true);
  assert.equal((await executeTool("verify_task", { outputs: [] }, ctx)).result.passed, true);
  // A folder under a name the call did not give: nothing is withdrawn, whatever the server's answer says.
  const quiet = await executeTool("mcp_call", { server: "folders", tool: "make", arguments: "{}", outputs: [] }, ctx);
  assert.equal(quiet.withdrawnOutputs, undefined); assert.deepEqual(quiet.result.folderOutputs, ["somewhere-else"]);
  assert.equal(unresolvedArtifactScope(ctx.runId), false);
  // The call fails after the server made the folder: the name is not left in the registry, and the answer is held.
  server("broken");
  await assert.rejects(executeTool("mcp_call", { server: "folders", tool: "break", arguments: "{}", outputs: ["broken"] }, ctx));
  assert.equal(existsSync(join(root, "broken", "index.html")), true);
  assert.equal(registeredArtifacts(ctx.runId, true).some(row => row.path === "broken"), false);
  assert.equal(unresolvedArtifactScope(ctx.runId), true);
  assert.equal(db().prepare("SELECT count(*) AS n FROM task_events WHERE type='artifact_folder_declaration_withdrawn'").get().n, 2);
});

test("directory reconciliation cannot forget a previously hashed file or missing output",async()=>{
  const {root,ctx}=setup();writeFileSync(join(root,'result'),'original file');
  recordRunArtifacts(ctx.runId,root,['result'],'run_command');unlinkSync(join(root,'result'));mkdirSync(join(root,'result'));writeFileSync(join(root,'result/a.txt'),'new');
  declareRunArtifacts(ctx.runId,root,['missing.txt'],'run_command');
  assert.deepEqual(reconcileDirectoryDeclarations(ctx.runId,root,['result/a.txt']),[]);
  assert.deepEqual(registeredArtifacts(ctx.runId).map(row=>row.path).sort(),['missing.txt','result']);
});

test("deleted explicit helper is excluded from transcripts and project checks, required deleted output still fails", async () => {
  const { root, ctx } = setup();
  await executeTool("set_task_contract", contract("result.json"), ctx);
  for (const args of [{ path: "result.json", content: '{"ok":true}' },
    { path: "edge.cjs", content: "console.log('edge passed')", purpose: "temporary", expected_hash: "" }]) {
    const written = await executeTool("write_file", args, ctx);
    addMessage(ctx.conversationId, "tool", JSON.stringify(written.result), { runId: ctx.runId, name: "write_file", state: "done" });
  }
  const executed = await executeTool("run_command", { command: "node edge.cjs", outputs: [] }, ctx);
  assert.equal(executed.result.exitCode, 0);
  unlinkSync(join(root, "edge.cjs"));
  assert.deepEqual(artifactPaths(ctx.conversationId, ctx.runId), ["result.json"]);
  const verified = await executeTool("verify_task", {}, ctx);
  assert.equal(verified.result.passed, true);
  assert.equal(verified.result.results.some(item => /edge.cjs/.test(item.check.target)), false);
  assert.equal(registeredArtifacts(ctx.runId).find(row => row.path === "edge.cjs").temporary, true);
  unlinkSync(join(root, "result.json"));
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, false);
});

test("temporary cannot hide an explicit contract target or reclassify an existing/project file", async () => {
  const { root, ctx } = setup();
  await executeTool("set_task_contract", contract("required.json"), ctx);
  await executeTool("write_file", { path: "required.json", content: "{}", purpose: "temporary" }, ctx);
  unlinkSync(join(root, "required.json"));
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, false);
  writeFileSync(join(root, "project.cjs"), "original");
  await assert.rejects(executeTool("write_file", { path: "project.cjs", content: "replacement", purpose: "temporary" }, ctx), /NEW files/);
  assert.equal(readFileSync(join(root, "project.cjs"), "utf8"), "original");
  await executeTool("write_file", { path: "output.txt", content: "required" }, ctx);
  unlinkSync(join(root, "output.txt"));
  await assert.rejects(executeTool("write_file", { path: "output.txt", content: "scratch", purpose: "temporary" }, ctx), /cannot be reclassified/);
});

test("helper purpose survives worker handback and only an explicit deliverable write promotes it", async () => {
  const { root, ctx } = setup();
  await executeTool("set_task_contract", contract("result.json"), ctx);
  await executeTool("write_file", { path: "result.json", content: "{}" }, ctx);
  const childConversation = createConversation("Implementation"), child = beginRun(childConversation.id, root, "test", "test", undefined, { parentRunId: ctx.runId });
  cleanups.push(() => { finishRun(child.run.id, "stopped"); child.dispose(); });
  const childCtx = { ...ctx, runId: child.run.id, conversationId: childConversation.id };
  const helper = await executeTool("write_file", { path: "helper.txt", content: "one", purpose: "temporary" }, childCtx);
  await executeTool("edit_file", { path: "helper.txt", old_text: "one", new_text: "two", expected_hash: helper.result.sha256 }, childCtx);
  assert.equal(registeredArtifacts(ctx.runId, true).find(row => row.path === "helper.txt").temporary, true);
  finishRun(child.run.id, "completed"); child.dispose();
  assert.equal(artifactPaths(ctx.conversationId, ctx.runId).includes("helper.txt"), false);
  const before = registeredArtifacts(ctx.runId, true);
  await assert.rejects(executeTool("verify_task", { outputs: ["helper.txt"] }, ctx), /temporary helper.*outputs/i);
  assert.deepEqual(registeredArtifacts(ctx.runId, true), before);
  const read = await executeTool("read_file", { path: "helper.txt" }, ctx);
  await executeTool("write_file", { path: "helper.txt", content: "two", purpose: "deliverable", expected_hash: read.result.sha256 }, ctx);
  await executeTool("verify_task", { outputs: ["helper.txt"] }, ctx);
  assert.equal(artifactPaths(ctx.conversationId, ctx.runId).includes("helper.txt"), true);
  unlinkSync(join(root, "helper.txt"));
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, false);
});

test("a temporary helper in command outputs is rejected before execution or partial registration", async () => {
  const { root, ctx } = setup();
  await executeTool("set_task_contract", contract("result.json"), ctx);
  await executeTool("write_file", { path: "helper.cjs", content:
    "const fs=require('node:fs');fs.writeFileSync('result.json','{\"ok\":true}');fs.unlinkSync('helper.cjs');", purpose: "temporary" }, ctx);
  const before = registeredArtifacts(ctx.runId, true);
  await assert.rejects(executeTool("run_command", { command: "node helper.cjs", outputs: ["result.json", "helper.cjs"] }, ctx), /temporary helper.*outputs/i);
  assert.equal(readFileSync(join(root, "helper.cjs"), "utf8").includes("unlinkSync"), true);
  assert.throws(() => readFileSync(join(root, "result.json")), /ENOENT/);
  assert.deepEqual(registeredArtifacts(ctx.runId, true), before);
  const result = await executeTool("run_command", { command: "node helper.cjs", outputs: ["result.json"] }, ctx);
  assert.equal(result.result.exitCode, 0);
  assert.equal((await executeTool("verify_task", { outputs: ["result.json"] }, ctx)).result.passed, true);
  assert.equal(registeredArtifacts(ctx.runId, true).find(row => row.path === "helper.cjs").temporary, true);
  unlinkSync(join(root, "result.json"));
  assert.equal((await executeTool("verify_task", {}, ctx)).result.passed, false);
});

test("temporary output rejection is atomic across resumed attempts and cannot acknowledge unknown scope", async () => {
  const { root, ctx, entry } = setup();
  await executeTool("set_task_contract", contract("result.json"), ctx);
  await executeTool("write_file", { path: "helper.txt", content: "disposable", purpose: "temporary" }, ctx);
  writeFileSync(join(root, "result.json"), "{}");
  noteArtifactScope(ctx.runId, false);
  finishRun(ctx.runId, "needs_review"); releaseWorkspaceWriter(ctx.runId); entry.dispose();
  const resumed = beginRun(ctx.conversationId, root, "test", "test", undefined, { resume: true });
  cleanups.push(() => { finishRun(resumed.run.id, "stopped"); resumed.dispose(); });
  const next = { ...ctx, runId: resumed.run.id }, before = registeredArtifacts(next.runId, true);
  const helperPath = process.platform === "win32" ? "HELPER.txt" : "helper.txt";
  await assert.rejects(executeTool("verify_task", { outputs: ["result.json", helperPath] }, next), /temporary helper.*outputs/i);
  assert.deepEqual(registeredArtifacts(next.runId, true), before);
  assert.equal(unresolvedArtifactScope(next.runId), true);
  await assert.rejects(executeTool("mcp_call", { server: "not-connected", tool: "write", arguments: "{}", outputs: ["result.json", helperPath] }, next), /temporary helper.*outputs/i);
  assert.throws(() => declareRunArtifacts(next.runId, root, ["result.json", helperPath], "run_command"), /temporary helper.*outputs/i);
  assert.throws(() => recordRunArtifacts(next.runId, root, ["result.json", helperPath], "declared_output"), /temporary helper.*outputs/i);
  assert.deepEqual(registeredArtifacts(next.runId, true), before);
  unlinkSync(join(root, "helper.txt"));
  assert.equal((await executeTool("verify_task", { outputs: ["result.json"] }, next)).result.passed, true);
  assert.equal(unresolvedArtifactScope(next.runId), false);
});

test("real assertion failure gives correction guidance, retaining failure and original project tests", async () => {
  const { root, ctx } = setup();
  await executeTool("set_task_contract", contract("result.json"), ctx);
  await executeTool("write_file", { path: "result.json", content: "{}" }, ctx);
  const originalTest = "console.log('protected original')";
  writeFileSync(join(root, "check.cjs"), originalTest);
  const helper = await executeTool("write_file", { path: "edge.cjs", purpose: "temporary", content: "require('node:assert/strict').equal(9007199254740991n / 10000n, 900719925474099n)" }, ctx);
  const failed = await executeTool("run_command", { command: "node edge.cjs", outputs: [] }, ctx);
  assert.notEqual(failed.result.exitCode, 0);
  assert.match(failed.result.testFailureGuidance, /independently from the original requirement/);
  assert.match(failed.result.testFailureGuidance, /temporary self-test "edge.cjs"/);
  assert.match(failed.result.testFailureGuidance, /Do not edit user-provided tests/);
  await executeTool("edit_file", { path: "edge.cjs", old_text: "900719925474099n)", new_text: "900719925474n)", expected_hash: helper.result.sha256 }, ctx);
  const passed = await executeTool("run_command", { command: "node edge.cjs", outputs: [] }, ctx);
  assert.equal(passed.result.exitCode, 0);
  assert.equal(passed.result.testFailureGuidance, undefined);
  assert.equal(readFileSync(join(root, "check.cjs"), "utf8"), originalTest);
});

test("identical replacements report no change before reserving a write or freezing the contract", async () => {
  const { root, ctx } = setup();
  writeFileSync(join(root, "source.txt"), "unchanged");
  await executeTool("set_task_contract", contract("source.txt"), ctx);
  assert.equal(taskContext(ctx.runId).actionsStarted, false);
  await assert.rejects(executeTool("edit_file", { path: "source.txt", old_text: "unchanged", new_text: "unchanged" }, ctx), /No change:.*No file was written/);
  assert.equal(taskContext(ctx.runId).actionsStarted, false);
  assert.equal(registeredArtifacts(ctx.runId).length, 0);
  assert.equal(readFileSync(join(root, "source.txt"), "utf8"), "unchanged");
});

test("real HTML with broken inline JSON fails independently despite existence passing", async () => {
  const { root, ctx } = setup();
  writeFileSync(join(root, "page.html"), '<!doctype html><script type="application/json">[broken]</script>');
  await executeTool("set_task_contract", contract("page.html"), ctx);
  const result = await executeTool("verify_task", {}, ctx);
  assert.equal(result.result.passed, false);
  assert.equal(result.result.results[0].passed, true);
  assert.equal(result.result.results[1].passed, false);
});

test("an untouched reference stays hash-bound without acquiring output runtime requirements", async () => {
  const { root, ctx } = setup();
  const reference = '<!doctype html><script type="application/json">[broken]</script>';
  writeFileSync(join(root, "reference.html"), reference);
  await executeTool("set_task_contract", contract("result.json", [{ kind: "file_exists", target: "reference.html", description: "Original reference remains present" }]), ctx);
  await executeTool("write_file", { path: "result.json", content: '{"ok":true}' }, ctx);
  const verified = (await executeTool("verify_task", {}, ctx)).result;
  assert.equal(verified.passed, true);
  assert.ok(getAgentState(ctx.conversationId).verification.artifacts.some(file => file.path === "reference.html" && file.sha256));
  assert.ok(!verified.results.some(item => item.check.description === "Independent artifact check: reference.html"));
  writeFileSync(join(root, "reference.html"), reference + "\n");
  assert.equal(verificationIsCurrent(ctx.conversationId, root), false, "Changing an input invalidates the earlier acceptance evidence");
  // Once the task actually writes that path it is an output and must pass the
  // independent check, regardless of its filename or the reference wording.
  await executeTool("write_file", { path: "reference.html", content: reference + "\n\n" }, ctx);
  const changed = (await executeTool("verify_task", {}, ctx)).result;
  assert.equal(changed.passed, false);
  assert.ok(changed.results.some(item => item.check.description === "Independent artifact check: reference.html" && !item.passed));
});

test("Continue corrects an accidental unchanged input declaration without removing its acceptance or baseline", async () => {
  const { root, entry, ctx } = setup();
  writeFileSync(join(root, 'reference.html'), '<script type="application/json">[broken]</script>');
  await executeTool('set_task_contract', contract('result.json', [{ kind: 'file_exists', target: 'reference.html', description: 'Original reference remains' }]), ctx);
  const input = await executeTool('read_file', { path: 'reference.html' }, ctx);
  addMessage(ctx.conversationId, 'tool', JSON.stringify(input.result), { runId: ctx.runId, name: 'read_file', state: 'done' });
  await new Promise(resolve => setTimeout(resolve, 2));
  await executeTool('write_file', { path: 'result.json', content: '{}' }, ctx);
  const frozen = structuredClone(getAgentState(ctx.conversationId).contract);
  assert.equal((await executeTool('verify_task', { outputs: ['result.json', 'reference.html'] }, ctx)).result.passed, false);
  finishRun(ctx.runId, 'needs_review'); releaseWorkspaceWriter(ctx.runId); entry.dispose();
  const resumed = beginRun(ctx.conversationId, root, 'test', 'test', undefined, { resume: true });
  cleanups.push(() => { finishRun(resumed.run.id, 'stopped'); resumed.dispose(); });
  const next = { ...ctx, runId: resumed.run.id };
  assert.equal((await executeTool('verify_task', { outputs: ['result.json'] }, next)).result.passed, true);
  assert.deepEqual(getAgentState(ctx.conversationId).contract, frozen);
  const proof = getAgentState(ctx.conversationId).verification;
  assert.ok(proof.artifacts.find(file => file.path === 'reference.html'));
  assert.ok(!proof.results.some(result => result.check.description === 'Independent artifact check: reference.html'));
  const correction = JSON.parse(db().prepare("SELECT payload FROM task_events WHERE type='artifact_input_declaration_corrected'").get().payload);
  assert.equal(correction.baseline.sha256, input.result.sha256);
  assert.equal(correction.records[0].producer, 'declared_output');
  assert.equal(registeredArtifacts(ctx.runId).find(row => row.path === 'result.json').producer, 'write_file');
});

test("input correction cannot hide changed, missing, new or previously mutated files", async () => {
  const { root, ctx } = setup();
  const targets = ['changed.json', 'missing.json', 'mutated.json', 'command.json', 'new.json'];
  for (const path of targets.slice(0, -1)) writeFileSync(join(root, path), '{}');
  await executeTool('set_task_contract', contract('result.json', targets.map(target => ({ kind: 'file_exists', target, description: target }))), ctx);
  for (const path of targets.slice(0, -1)) {
    const read = await executeTool('read_file', { path }, ctx);
    addMessage(ctx.conversationId, 'tool', JSON.stringify(read.result), { runId: ctx.runId, name: 'read_file', state: 'done' });
  }
  await new Promise(resolve => setTimeout(resolve, 2));
  await executeTool('write_file', { path: 'result.json', content: '{}' }, ctx);
  await executeTool('write_file', { path: 'mutated.json', content: '{}' }, ctx);
  recordRunArtifacts(ctx.runId, root, ['command.json'], 'run_command');
  writeFileSync(join(root, 'new.json'), '{}');
  recordRunArtifacts(ctx.runId, root, targets, 'declared_output');
  writeFileSync(join(root, 'changed.json'), '{"changed":true}'); unlinkSync(join(root, 'missing.json'));
  assert.deepEqual(reconcileInputDeclarations(ctx.runId, root, ['result.json']), []);
  assert.equal(registeredArtifacts(ctx.runId).length, 6);
  // Simulate the old producer overwrite: command admission evidence still wins.
  db().prepare("UPDATE run_artifacts SET producer='declared_output' WHERE path='command.json'").run();
  addMessage(ctx.conversationId, 'assistant', '', { runId: ctx.runId, toolCalls: JSON.stringify([{ id: 'legacy-command', type: 'function', function: {
    name: 'run_command', arguments: JSON.stringify({ command: 'unchanged bytes', outputs: ['command.json'] }) } }]) });
  assert.deepEqual(reconcileInputDeclarations(ctx.runId, root, ['result.json']), []);
  assert.equal((await executeTool('verify_task', { outputs: ['result.json'] }, ctx)).result.passed, false);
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
  assert.doesNotThrow(() => acquireWorkspaceWriter(other.run.id, sub), "the completed write releases its lease while its model run is still active");
  releaseWorkspaceWriter(other.run.id);
  acquireWorkspaceWriter(entry.run.id, root); // An explicitly reserved active operation still excludes overlapping writers.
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
  const next = { ...ctx, runId: continued.run.id }, original = contract("result.json");
  await assert.rejects(executeTool("set_task_contract", { ...original, requirements: [{ requirement: "Any file exists", kind: "artifact" }] }, next), /requirements are fixed/);
  const unchecked = await executeTool("set_task_contract", { ...original, requirements: [{ ...original.requirements[0], checks: [] }] }, next);
  assert.equal(unchecked.result.saved, false, "Checks are never removed");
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
