import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { mkdirSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { saveMcpServer, publicMcpServers, listMcpTools, callMcpTool, disconnectMcp, removeMcpServer } from "../lib/integrations/mcpServers.ts";
import { addSkill, readSkill, listSkills, updateSkill, removeSkill, skillInstructions } from "../lib/tools/skills.ts";
import { inspectSkill } from "../lib/tools/skillCompatibility.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { POST } from "../app/api/integrations/route.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
const initial = { ...process.env }, cleanups = [];
afterEach(async () => { await disconnectMcp(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); for (const name of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpErrors", "sparkMcpGenerations"]) delete globalThis[name]; for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
function setup() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1"); Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", AGENT_WORKSPACE: temp.path }); return temp.path; }
const local = { id: "local", name: "Local fixture", enabled: true, transport: "stdio", url: "", command: "node", args: [resolve("tests/fixtures/mcp-server.mjs")], cwd: "", env: { TEST_SECRET: "local-private-secret" }, token: "" };
const request = body => new Request("http://localhost/api/integrations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("MCP stdio connects, discovers actual schemas and calls tools without exposing environment values", async () => {
  setup(); await saveMcpServer(local); const tools = await listMcpTools("local"); assert.equal(tools[0].name, "echo"); assert.equal(tools[0].inputSchema.required[0], "text");
  const result = await callMcpTool("local", "echo", '{"text":"hello"}'); assert.equal(result.output.content[0].text, "hello");
  assert.ok(!JSON.stringify(publicMcpServers()).includes("local-private-secret")); assert.deepEqual(publicMcpServers()[0].envNames, ["TEST_SECRET"]);
  assert.ok(availableTools().some(tool => tool.function.name === "mcp_call"));
  await saveMcpServer({ ...local, enabled: false, env: undefined }); await assert.rejects(listMcpTools("local"), /disabled/);
  await removeMcpServer("local"); assert.equal(publicMcpServers().length, 0); assert.ok(!availableTools().some(tool => tool.function.name === "mcp_call"));
});

test("MCP HTTP sends bearer auth, respects approval before a remote action and redacts errors", async () => {
  const root = setup(); let calls = 0, fail = false;
  const mock = await fakeProvider(async (body, response, _n, request) => {
    assert.equal(request.headers.authorization, "Bearer remote-private-secret");
    if (request.method === "GET") { response.writeHead(405); response.end(); return; }
    if (body.id === undefined) { response.writeHead(202); response.end(); return; }
    if (fail) { response.writeHead(500); response.end("remote-private-secret"); return; }
    const result = body.method === "initialize" ? { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "1" } } : body.method === "tools/list" ? { tools: [{ name: "record", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: `called ${++calls}` }] };
    response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  }, { metadata: true }); cleanups.push(() => mock.close());
  await saveMcpServer({ ...local, id: "http", transport: "http", url: mock.url, token: "remote-private-secret" }); await listMcpTools("http");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" }); const conv = createConversation("MCP"), entry = beginRun(conv.id, root, "test", "test");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  const pending = executeTool("mcp_call", { server: "http", tool: "record", arguments: "{}" }, { runId: entry.run.id, conversationId: conv.id, workspace: root });
  for (let i = 0; i < 100 && !pendingApprovals(conv.id).length; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(calls, 0); const approval = pendingApprovals(conv.id)[0]; assert.equal(approval.tool, "mcp_call"); decideApproval(approval.id, entry.run.id, true); await pending; assert.equal(calls, 1);
  fail = true; await assert.rejects(callMcpTool("http", "record", "{}"), error => !error.message.includes("remote-private-secret")); assert.equal(calls, 1);
});

test("Skills load progressively, confine resources, retain original files and reject invalid imports", async () => {
  const root = setup(), source = join(root, "source"), outside = join(root, "outside"); mkdirSync(source); mkdirSync(outside);
  const doc = "---\nname: writing\ndescription: >\n  Write clear\n  project notes.\n---\n\nRead reference.md first.";
  writeFileSync(join(source, "SKILL.md"), doc); writeFileSync(join(source, "reference.md"), "Resource"); writeFileSync(join(outside, "secret.txt"), "outside"); writeFileSync(join(source, ".env"), "SECRET=value");
  const id = addSkill({ path: source }); assert.match(skillInstructions(), /Write clear project notes/); assert.ok(!skillInstructions().includes("Read reference.md"));
  assert.equal(readSkill(id).content, doc); assert.equal(readSkill(id, "reference.md").content, "Resource");
  assert.throws(() => readSkill(id, "../outside/secret.txt")); assert.throws(() => readSkill(id, ".env"));
  symlinkSync(outside, join(source, "escape"), "junction"); assert.throws(() => readSkill(id, "escape/secret.txt"), /outside/);
  updateSkill(id, false); assert.throws(() => readSkill(id), /disabled/); assert.equal(skillInstructions(), ""); updateSkill(id); assert.ok(existsSync(join(source, "SKILL.md")));
  addSkill({ content: doc }); assert.ok(listSkills()[0].path.includes("agent")); assert.throws(() => addSkill({ content: "# Missing metadata" }), /frontmatter/);
});

test("Integration mutations reject foreign-origin requests and changes during an agent run", async () => {
  const root = setup(); assert.equal((await POST(new Request(request({ action: "save-mcp", server: local }), { headers: { origin: "https://foreign.example", "content-type": "application/json" } }))).status, 403);
  const conv = createConversation("Busy"), entry = beginRun(conv.id, root, "test", "test"); cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  assert.equal((await POST(request({ action: "save-mcp", server: local }))).status, 409); assert.equal(publicMcpServers().length, 0);
});

test("Skill preflight inspects scripts/dependencies without executing them and blocks Claude-only tool scopes", () => {
  const root = setup(), folder = join(root, "scripted"); mkdirSync(join(folder, "scripts"), { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), "---\nname: report-builder\ndescription: Build project reports.\nallowed-tools: Read Write\n---\nUse scripts/build.mjs.");
  writeFileSync(join(folder, "scripts/build.mjs"), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(join(root, "should-never-exist"))}, 'executed');`);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ dependencies: { example: "^1" }, scripts: { postinstall: "node scripts/build.mjs" } }));
  const id = addSkill({ path: folder }), skill = listSkills()[0]; assert.equal(skill.enabled, false); assert.equal(skill.compatibility.status, "review-required");
  assert.deepEqual(skill.compatibility.scripts, ["scripts/build.mjs"]); assert.ok(skill.compatibility.dependencies.includes("npm: example ^1")); assert.ok(!existsSync(join(root, "should-never-exist")));
  updateSkill(id, true); assert.match(readSkill(id).content, /scripts\/build/);
  writeFileSync(join(folder, "SKILL.md"), "---\nname: report-builder\ndescription: Build project reports.\nallowed-tools: Bash(python:*) Task\ncontext: fork\n---\nClaude workflow");
  assert.equal(listSkills()[0].compatibility.status, "blocked"); assert.throws(() => readSkill(id), /incompatible/); assert.throws(() => updateSkill(id, true), /requirements/); assert.equal(skillInstructions(), "");
});

test("Bash Markdown examples allow review/enable on Windows; real shell scripts still require Bash", () => {
  const root = setup(), folder = join(root, "pdf-examples"); mkdirSync(folder);
  process.env.PATH = folder;
  const content = "---\nname: pdf\ndescription: Work on PDFs.\nallowed-tools: Bash Read\n---\n```bash\nqpdf --empty --pages a.pdf b.pdf -- result.pdf\npython scripts/example.py\n```";
  writeFileSync(join(folder, "SKILL.md"), content);
  const id = addSkill({ path: folder }); assert.equal(listSkills()[0].compatibility.status, "review-required");
  assert.equal(listSkills()[0].compatibility.runtimes.length, 0); updateSkill(id, true); assert.equal(readSkill(id).content, content);
  writeFileSync(join(folder, "actual.sh"), "#!/bin/bash\necho ready\n");
  const required = inspectSkill(folder, content, ["Bash"]); assert.equal(required.status, "blocked"); assert.deepEqual(required.runtimes, [{ name: "bash", path: null }]);
  assert.throws(() => readSkill(id), /incompatible/);
});

test("Deleting a managed skill removes its copy; external imports can only be unregistered", () => {
  const root = setup(), folder = join(root, "original"); mkdirSync(folder);
  const content = "---\nname: notes\ndescription: Useful notes.\n---\nBe concise."; writeFileSync(join(folder, "SKILL.md"), content);
  const external = addSkill({ path: folder }), managed = addSkill({ content }), managedSkill = listSkills().find(item => item.id === managed);
  assert.equal(managedSkill.canDeleteFiles, true); assert.equal(listSkills().find(item => item.id === external).canDeleteFiles, false);
  assert.throws(() => removeSkill(external, true), /managed skill copies/); assert.ok(existsSync(join(folder, "SKILL.md")));
  removeSkill(managed, true); assert.equal(existsSync(managedSkill.path), false); assert.ok(existsSync(join(root, "agent", "skills")));
  removeSkill(external); assert.ok(existsSync(join(folder, "SKILL.md"))); assert.equal(listSkills().length, 0);
});

test("Deleting a managed skill removes a junction inside its copy, not the folder the junction points to", () => {
  // Electron's Node 24.21 rmSync({ recursive }) deleted the target's files; a managed copy is still the user's to edit.
  const root = setup(), outside = join(root, "notes"); mkdirSync(outside); writeFileSync(join(outside, "keep.md"), "mine");
  const managed = addSkill({ content: "---\nname: notes\ndescription: Useful notes.\n---\nBe concise." }), copy = listSkills().find(item => item.id === managed).path;
  symlinkSync(outside, join(copy, "references"), process.platform === "win32" ? "junction" : "dir");
  removeSkill(managed, true); assert.equal(existsSync(copy), false); assert.ok(existsSync(join(outside, "keep.md")));
});
