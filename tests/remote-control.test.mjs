import test, { afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { closeDb, createConversation, db, finishRun, getRun, getSetting } from "../lib/db.ts";
import { getBot } from "../lib/bots.ts";
import { beginRun, stopAllRuns } from "../lib/runs.ts";
import { harnessSettings } from "../lib/harnessSettings.ts";
import { taskModelFetch } from "../lib/taskUsageContext.ts";
import { remoteControlConfig, remoteControlPublicConfig, remoteTokenAccepted, resolveRemoteProfile, rotateRemoteToken, saveRemoteControlConfig } from "../lib/remoteControlSettings.ts";
import { withRemoteModelPolicy, pinRemotePolicy } from "../lib/remoteModelPolicy.ts";
import { remoteCatalog, remoteTaskStatus, settleRemoteTasks, stopRemoteTask, submitRemoteTask } from "../lib/remoteTasks.ts";
import { remoteControlState, stopRemoteControlServer, syncRemoteControlServer } from "../lib/remoteControlServer.ts";
import { GET, POST } from "../app/api/remote-control/route.ts";
import { checkHttpRequest } from "../lib/httpPerimeter.ts";
import { warmProcessOwner } from "../lib/processOwner.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [], entries = [];
before(() => warmProcessOwner());
afterEach(async () => {
  stopAllRuns(); await settleRemoteTasks(); await stopRemoteControlServer();
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); }
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: "Remote fixture completed." })) {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, "remote.db"), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_TEST_MODEL: "global-model" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const token = rotateRemoteToken("initial");
  saveRemoteControlConfig({ ...remoteControlPublicConfig(), port, enabled: true,
    profiles: [{ id: "local", name: "Local team", localOnly: true, endpoint: "test", model: "remote-model", bots: {} }],
    projects: [{ id: "demo", name: "Demo", workspace: temp.path, botId: "spark", profiles: ["local"] }] });
  return { temp, provider, port, token, url: `http://127.0.0.1:${port}/mcp` };
}
async function connect(fixture, token = fixture.token) {
  const client = new Client({ name: "remote-test", version: "1" }); cleanup.push(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(fixture.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const input = (patch = {}) => ({ requestId: "request-one", projectId: "demo", profileId: "local", prompt: "Say remote fixture completed. Do not use tools.", ...patch });
const parse = result => JSON.parse(result.content[0].text);
async function until(predicate) { for (let i = 0; i < 1000; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error("Fixture did not reach the expected state."); }

test("remote control defaults off; owner API reveals neither token nor token hash", async () => {
  const f = await setup();
  const saved = remoteControlConfig();
  assert.notEqual(saved.tokenHash, f.token); assert.equal(saved.tokenHash.length, 64);
  const data = await (await GET()).json();
  assert.equal(data.config.tokenConfigured, true); assert.equal(JSON.stringify(data).includes(f.token), false);
  assert.equal(JSON.stringify(data).includes(saved.tokenHash), false);
  assert.equal(JSON.stringify(remoteCatalog()).includes(f.temp.path), false);
  assert.equal(remoteTokenAccepted(`Bearer ${f.token}`), true);
  assert.equal(remoteTokenAccepted(`Bearer ${"0".repeat(64)}`), false);
  saveRemoteControlConfig({ ...remoteControlPublicConfig(), enabled: false });
  await syncRemoteControlServer(); assert.equal(remoteControlState().listening, false); assert.equal(remoteTokenAccepted(`Bearer ${f.token}`), false);
  closeDb(); process.env.SPARK_CHAT_DB = ":memory:";
  assert.equal(remoteControlPublicConfig().enabled, false); assert.equal(remoteControlPublicConfig().tokenConfigured, false);
});

test("local-only validation rejects cloud targets and stale settings atomically", async () => {
  await setup(); const before = getSetting("remote.control.v1");
  process.env.LLM_ENDPOINTS = "test,cloud"; process.env.LLM_CLOUD_URL = "https://api.example.com/v1";
  for (const change of [{ revision: "old" }, { publicUrl: "http://example.com/mcp" }, { port: 80 },
    { profiles: [{ ...remoteControlConfig().profiles[0], endpoint: "cloud" }] },
    { profiles: [{ ...remoteControlConfig().profiles[0], bots: { coder: { endpoint: "cloud", model: "cloud-model" } } }] },
    { projects: [{ ...remoteControlConfig().projects[0], workspace: "relative-folder" }] }]) {
    assert.throws(() => saveRemoteControlConfig({ ...remoteControlPublicConfig(), ...change }));
    assert.equal(getSetting("remote.control.v1"), before);
  }
});

test("desktop perimeter still rejects remote credentials and Portable Fixer has no settings endpoint", async () => {
  const f = await setup();
  const response = checkHttpRequest(new Request("http://127.0.0.1:9000/api/remote-control", { headers: { host: "127.0.0.1:9000", authorization: `Bearer ${f.token}` } }), { session: { origin: "http://127.0.0.1:9000", token: "a".repeat(64) } });
  assert.equal(response.status, 401);
  process.env.SPARK_PORTABLE_FIXER = "1";
  assert.equal((await GET()).status, 404);
  assert.equal(remoteTokenAccepted(`Bearer ${f.token}`), false);
});

test("MCP discovers only bounded task tools, rejects invalid hosts/origins/auth and rotates credentials", async () => {
  const f = await setup(); await syncRemoteControlServer();
  assert.equal(remoteControlState().listening, true);
  const client = await connect(f), tools = await client.listTools();
  assert.deepEqual(tools.tools.map(t => t.name).sort(), ["relay_catalog", "relay_stop_task", "relay_submit_task", "relay_task_result", "relay_task_status"]);
  for (const [headers, status] of [[{}, 401], [{ Authorization: `Bearer ${f.token}`, Origin: "https://evil.example" }, 403], [{ Authorization: `Bearer ${f.token}`, Host: "evil.example" }, 403]]) {
    const actual = await new Promise((resolve, reject) => {
      const req = httpRequest(f.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      req.on("error", reject); req.end("{}");
    });
    assert.equal(actual, status);
  }
  const oversized = await fetch(f.url, { method: "POST", headers: { Authorization: `Bearer ${f.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "x".repeat(66000) });
  assert.equal(oversized.status, 413);
  const nextToken = rotateRemoteToken(remoteControlConfig().revision);
  await assert.rejects(client.listTools());
  assert.ok((await (await connect(f, nextToken)).listTools()).tools.length);
});

test("actual MCP task runs once, survives client disconnect, and resolves duplicate IDs after reopening DB", async () => {
  const f = await setup(); await syncRemoteControlServer();
  const globalBot = getBot("spark"), client = await connect(f);
  const accepted = parse(await client.callTool({ name: "relay_submit_task", arguments: input() }));
  assert.equal(accepted.duplicate, false); assert.equal(accepted.model, "remote-model");
  await client.close(); await settleRemoteTasks();
  assert.equal(remoteTaskStatus(input().requestId).status, "completed");
  const result = remoteTaskStatus(input().requestId, true);
  assert.equal(result.answer, "Remote fixture completed.");
  assert.ok(f.provider.requests.length); assert.ok(f.provider.requests.every(r => r.model === "remote-model"));
  assert.deepEqual(getBot("spark"), globalBot);
  const count = f.provider.requests.length; closeDb();
  const retry = submitRemoteTask(input());
  assert.equal(retry.duplicate, true); assert.equal(retry.runId, accepted.runId);
  assert.equal(f.provider.requests.length, count);
  assert.equal(db().prepare("SELECT count(*) n FROM remote_jobs").get().n, 1);
  assert.throws(() => submitRemoteTask(input({ prompt: "Different work" })), /different task content/);
  assert.throws(() => submitRemoteTask(input({ requestId: "new", projectId: "unapproved" })), /approved/);
});

test("parallel submissions with one ID reserve exactly one run", async () => {
  const f = await setup(); await syncRemoteControlServer();
  const a = await connect(f), b = await connect(f);
  const responses = await Promise.all([a, b].map(c => c.callTool({ name: "relay_submit_task", arguments: input() }).then(parse)));
  assert.equal(responses[0].runId, responses[1].runId);
  assert.equal(responses.filter(r => !r.duplicate).length, 1);
  await settleRemoteTasks(); assert.equal(db().prepare("SELECT count(*) n FROM runs").get().n, 1);
});

test("Stop uses the normal lifecycle; another task is refused while the first is active", async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const f = await setup(async (_body, response) => { await gate; if (!response.destroyed) reply(response, { content: "Too late" }); });
  cleanup.push(() => release());
  submitRemoteTask(input());
  await until(() => f.provider.requests.length > 0);
  assert.throws(() => submitRemoteTask(input({ requestId: "another" })), /Another remote task/);
  const stopped = stopRemoteTask(input().requestId); release(); await settleRemoteTasks();
  assert.equal(remoteTaskStatus(stopped.taskId).status, "stopped");
  assert.equal(remoteTaskStatus(stopped.taskId, true).answer, "");
});

test("model policy isolates concurrent chats, applies bot overrides and rejects auxiliary cloud calls before dispatch", async () => {
  const f = await setup(); process.env.TYPESAFE_ENABLED = "true";
  const profile = remoteControlConfig().profiles[0];
  const policy = resolveRemoteProfile({ ...profile, bots: { coder: { endpoint: "test", model: "worker-local" } } });
  const originalBot = getBot("coder");
  await Promise.all([
    withRemoteModelPolicy(policy, async () => {
      assert.equal(getBot("coder").model, "worker-local"); assert.equal(harnessSettings().typeSafeEnabled, false);
      assert.equal(harnessSettings().reducerModel, "remote-model");
      await assert.rejects(taskModelFetch({ endpoint: "cloud", model: "cloud-model", purpose: "auxiliary" }, "https://api.example.com/v1/chat/completions", { method: "POST" }), /outside/);
      await assert.rejects(taskModelFetch({ endpoint: "test", model: "remote-model", purpose: "chat" }, "https://api.example.com/v1/chat/completions", { method: "POST" }), /outside/);
      await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(getBot("coder").model, "worker-local");
    }),
    Promise.resolve().then(() => { assert.deepEqual(getBot("coder"), originalBot); assert.equal(harnessSettings().typeSafeEnabled, true); }),
  ]);
  assert.equal(f.provider.requests.length, 0);
});

test("approved HTTP model redirects cannot escape to another endpoint", async () => {
  const other = await fakeProvider((_body, response) => reply(response)); cleanup.push(() => other.close());
  const f = await setup((_body, response) => { response.writeHead(307, { location: other.url + "/chat/completions" }); response.end(); });
  const policy = resolveRemoteProfile(remoteControlConfig().profiles[0]);
  await withRemoteModelPolicy(policy, () => assert.rejects(taskModelFetch({ endpoint: "test", model: "remote-model", purpose: "chat" }, f.provider.url + "/chat/completions", { method: "POST", body: "{}" })));
  assert.equal(other.requests.length, 0);
});

test("persisted task policy survives restart and Continue without changing global model defaults", async () => {
  const f = await setup(), policy = resolveRemoteProfile(remoteControlConfig().profiles[0]);
  const conversation = createConversation("Remote continuation", "spark"); pinRemotePolicy(conversation.id, policy);
  const first = beginRun(conversation.id, f.temp.path, "cloud", "unapproved");
  assert.equal(first.run.model, "remote-model"); assert.equal(first.run.endpoint, "test");
  finishRun(first.run.id, "stopped"); first.dispose(); closeDb();
  const next = beginRun(conversation.id, f.temp.path, "cloud", "unapproved", undefined, { resume: true }); entries.push(next);
  assert.equal(next.run.model, "remote-model"); assert.equal(JSON.parse(next.run.bot_snapshot).model, "remote-model");
  const ordinary = beginRun(createConversation("Ordinary").id, f.temp.path, "test", "ordinary-model"); entries.push(ordinary);
  assert.equal(ordinary.run.model, "ordinary-model");
});

test("removing a project revokes access to earlier remote task results", async () => {
  await setup(); submitRemoteTask(input()); await settleRemoteTasks();
  saveRemoteControlConfig({ ...remoteControlPublicConfig(), enabled: false, projects: [] });
  assert.throws(() => remoteTaskStatus(input().requestId), /no longer available/);
});

test("deleting a completed remote chat leaves a request tombstone and never replays its task", async () => {
  const f = await setup(); const accepted = submitRemoteTask(input()); await settleRemoteTasks();
  const count = f.provider.requests.length;
  db().prepare("DELETE FROM conversations WHERE id=?").run(accepted.conversationId);
  const retry = submitRemoteTask(input());
  assert.equal(retry.duplicate, true); assert.equal(retry.status, "deleted");
  assert.equal(f.provider.requests.length, count);
  assert.equal(stopRemoteTask(input().requestId).status, "deleted");
});

test("Grok stdio adapter forwards real MCP discovery using a private credential file", async () => {
  const f = await setup(); await syncRemoteControlServer();
  const tokenFile = join(f.temp.path, "bridge-token.txt"); writeFileSync(tokenFile, f.token, { mode: 0o600 });
  const client = new Client({ name: "stdio-test", version: "1" }); cleanup.push(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["scripts/grok-relay-mcp.mjs"], env: { ...process.env, RELAY_BRIDGE_URL: f.url, RELAY_BRIDGE_TOKEN_FILE: tokenFile } }));
  const result = parse(await client.callTool({ name: "relay_catalog", arguments: {} }));
  assert.equal(result.projects[0].id, "demo");
  assert.equal(JSON.stringify(result).includes(f.token), false);
});

test("owner settings reject cross-origin mutations", async () => {
  await setup(); const before = getSetting("remote.control.v1");
  const response = await POST(new Request("http://localhost/api/remote-control", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ action: "disable", revision: remoteControlConfig().revision }) }));
  assert.equal(response.status, 403); assert.equal(getSetting("remote.control.v1"), before);
});

test("an actual delegated agent uses its task-specific model while the owner retains its own model", async () => {
  let delegated = false;
  const f = await setup((body, response) => {
    if (body.model === "research-local") return reply(response, { content: "Independent assessment returned." });
    if (!delegated) { delegated = true; return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "researcher", title: "Independent assessment", prompt: "Give a short assessment. Do not call tools." }] } }] }); }
    reply(response, { content: "Assessment received and task completed." });
  });
  const current = remoteControlPublicConfig();
  saveRemoteControlConfig({ ...current, profiles: [{ ...current.profiles[0], bots: { researcher: { endpoint: "test", model: "research-local" } } }] });
  submitRemoteTask(input({ prompt: "Consult the researcher, then summarize their assessment. No files or coding." }));
  await settleRemoteTasks();
  const status = remoteTaskStatus(input().requestId, true);
  assert.equal(status.status, "completed", status.error);
  assert.equal(status.answer, "Assessment received and task completed.");
  assert.ok(f.provider.requests.some(r => r.model === "research-local"));
  assert.ok(f.provider.requests.some(r => r.model === "remote-model"));
  assert.equal(db().prepare("SELECT count(*) n FROM delegated_runs").get().n, 1);
});

test("remote Stop cancels an actually running delegated agent too", async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const f = await setup(async (body, response) => {
    if (body.model === "research-local") { await gate; if (!response.destroyed) reply(response, { content: "Late assessment" }); return; }
    reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "researcher", title: "Assessment", prompt: "Give a short assessment without tools." }] } }] });
  });
  cleanup.push(() => release());
  const current = remoteControlPublicConfig();
  saveRemoteControlConfig({ ...current, profiles: [{ ...current.profiles[0], bots: { researcher: { endpoint: "test", model: "research-local" } } }] });
  submitRemoteTask(input({ prompt: "Consult the researcher, then summarize. No coding." }));
  await until(() => f.provider.requests.some(r => r.model === "research-local"));
  stopRemoteTask(input().requestId); release(); await settleRemoteTasks();
  const states = db().prepare("SELECT status FROM runs").all().map(r => r.status);
  assert.equal(states.length, 2); assert.ok(states.every(s => s === "stopped"), states.join(","));
});

test("application shutdown closes remote admission and settles accepted work", async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const f = await setup(async (_body, response) => { await gate; if (!response.destroyed) reply(response); });
  cleanup.push(() => release());
  await syncRemoteControlServer(); submitRemoteTask(input());
  await until(() => f.provider.requests.length > 0);
  const shutting = globalThis.__sparkChatShutdown();
  await until(() => !remoteControlState().listening);
  await assert.rejects(fetch(f.url, { method: "POST", headers: { Authorization: `Bearer ${f.token}` }, body: "{}" }));
  release(); await shutting; await settleRemoteTasks();
  assert.equal(remoteTaskStatus(input().requestId).status, "stopped");
});
