import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { closeDb, createConversation, addMessage, addAttachment, listMessages, finishRun, getJudgment, saveContract } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { harnessSettings } from "../lib/harnessSettings.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { connectionSettings, connectionConfigValues } from "../lib/connections.ts";
import { reviewAnswer, reviewVerdict } from "../lib/typesafe.ts";
import { reviewEvidence } from "../lib/reviewEvidence.ts";
import { searchX } from "../lib/xSearch.ts";
import { validateEvidenceReceipt } from "../lib/evidenceReducer.ts";
import { sameOriginJson } from "../lib/http.ts";
import { GET as getSettings, POST as saveSettings } from "../app/api/agent-settings/route.ts";
import { POST as testConnection } from "../app/api/agent-settings/test/route.ts";
import { GET as getModels } from "../app/api/models/route.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

const originalEnv = { ...process.env };
const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const root = tempWorkspace(); cleanups.push(() => root.cleanup());
  process.env.SPARK_CHAT_CONFIG_FILE = join(root.path, "config.env");
  return root.path;
}
const request = body => new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function server(handler) { const fake = await fakeProvider(handler, { metadata: true }); cleanups.push(() => fake.close()); return fake; }
function activeTask(root) {
  const conv = createConversation("Review");
  const entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Create and check report.txt", { runId: entry.run.id });
  addMessage(conv.id, "tool", JSON.stringify({ path: "report.txt", verified: true }), { runId: entry.run.id, name: "write_file" });
  return { conv, run: entry.run };
}
const noulResponse = (body, values = {}) => ({ model: "jev-test-version", answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "noul", noul: values[id] ?? (id === "unsupported_completion" ? 0.02 : 0.98) }])), usage: { input_tokens: 100, output_tokens: 5 } });

test("same-origin settings requests accept Next's normalized URL but reject foreign origins", () => {
  const local = new Request("http://localhost:3210/api/agent-settings", { method: "POST", headers: { host: "127.0.0.1:3210", origin: "http://127.0.0.1:3210", "content-type": "application/json" } });
  assert.equal(sameOriginJson(local), true);
  const foreign = new Request(local, { headers: { host: "127.0.0.1:3210", origin: "https://unrelated.example", "content-type": "application/json" } });
  assert.equal(sameOriginJson(foreign), false);
});

test("settings preserve hidden credentials, replace and remove them without leaking responses", async () => {
  setup(); process.env.LLM_TEST_KEY = "old-model-secret";
  writeFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "# Keep this configuration\nUNRELATED=keep-me\nLLM_TEST_KEY=old-model-secret\n");
  const payload = await (await getSettings()).json();
  assert.equal(payload.connections.endpoints[0].keyConfigured, true);
  assert.ok(!JSON.stringify(payload).includes("old-model-secret"));
  payload.connections.endpoints[0].label = "Renamed model";
  payload.connections.endpoints[0].model = "xai/xai/grok-4.6";
  const saved = await saveSettings(request({ ...payload.settings, connections: payload.connections, typeSafeApiKey: "new-jev-secret", typeSafeEnabled: true }));
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal(resolveEndpoint("test").apiKey, "old-model-secret");
  assert.equal(process.env.TYPESAFE_API_KEY, "new-jev-secret");
  assert.ok(readFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "utf8").includes("UNRELATED=keep-me"));
  const result = await saved.json(); assert.ok(!JSON.stringify(result).includes("new-jev-secret"));
  result.connections.endpoints[0].apiKey = "replacement-model-secret";
  assert.equal((await saveSettings(request({ ...result.settings, connections: result.connections }))).status, 200);
  result.connections.endpoints[0].apiKey = ""; result.connections.endpoints[0].removeKey = true;
  assert.equal((await saveSettings(request({ ...result.settings, typeSafeEnabled: false, removeTypeSafeKey: true, connections: result.connections }))).status, 200);
  assert.equal(resolveEndpoint("test").apiKey, "not-needed");
  const disk = readFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "utf8");
  assert.match(disk, /TYPESAFE_API_KEY=\n/); assert.ok(!disk.includes("replacement-model-secret"));
});

test("invalid connection drafts cannot alter credentials, smuggle env lines or move a saved key to another host", async () => {
  setup(); process.env.LLM_TEST_KEY = "saved-secret";
  const draft = connectionSettings(); draft.endpoints[0].baseUrl = "https://different.example/v1";
  assert.throws(() => connectionConfigValues(draft), /address changed/);
  draft.endpoints[0].removeKey = true; draft.endpoints[0].label = "good\nTYPESAFE_API_KEY=bad";
  const response = await saveSettings(request({ ...harnessSettings(), connections: draft, typeSafeApiKey: "should-not-be-stored" }));
  assert.equal(response.status, 400); assert.equal(process.env.TYPESAFE_API_KEY, undefined);
  assert.equal(resolveEndpoint("test").apiKey, "saved-secret");
  const crossSite = new Request("http://localhost/api/agent-settings", { method: "POST", headers: { origin: "https://unrelated.example", "content-type": "application/json" }, body: "{}" });
  assert.equal((await saveSettings(crossSite)).status, 403);
});

test("settings edits reject active runs and require a key before enabling Jev", async () => {
  const root = setup();
  assert.equal((await saveSettings(request({ ...harnessSettings(), typeSafeEnabled: true }))).status, 400);
  const invalidWindow = await saveSettings(request({ ...harnessSettings(), maxOutputTokens: 128, contextTokens: 4096 }));
  assert.equal(invalidWindow.status, 400); assert.match((await invalidWindow.json()).error, /current tools/);
  activeTask(root);
  assert.equal((await saveSettings(request(harnessSettings()))).status, 409);
});

test("connection tests use the supplied key server-side and manual NVIDIA model IDs stay selectable", async () => {
  setup();
  const fake = await server((_body, response, _count, req) => { assert.equal(req.headers.authorization, "Bearer entered-secret"); response.end(JSON.stringify({ data: [{ id: "model-a" }] })); });
  const draft = { ...connectionSettings().endpoints[0], baseUrl: fake.url, apiKey: "entered-secret" };
  const result = await (await testConnection(request(draft))).json();
  assert.deepEqual(result.models, ["model-a"]);
  process.env.LLM_TEST_MODEL = "xai/xai/grok-4.6";
  process.env.LLM_TEST_URL = fake.url; process.env.LLM_TEST_KEY = "entered-secret";
  const models = await (await getModels()).json(); assert.ok(models.endpoints[0].models.includes("xai/xai/grok-4.6"));
});

test("Jev sends one batch of typed judgments, redacts known keys and caches exact repeated inputs", async () => {
  const root = setup(); const { conv, run } = activeTask(root);
  const fake = await server((body, response, _count, req) => { assert.equal(req.url, "/v1/systemone"); assert.equal(req.headers.authorization, "Bearer test-jev-secret"); response.end(JSON.stringify(noulResponse(body))); });
  process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  saveContract(conv.id, { objective: "Create report", scope: [], constraints: [], acceptance: ["Report exists"], checks: [], decisions: [], risks: [], runId: run.id, proposedBy: "agent" });
  const answer = "Created report.txt. test-jev-secret";
  const result = await reviewAnswer(conv.id, run.id, answer);
  assert.equal(result.status, "supported"); assert.equal(result.model, "jev-test-version");
  assert.equal(Object.keys(fake.requests[0].questions).length, 3);
  assert.equal(fake.requests[0].questions.criterion_1.type, "noul");
  assert.ok(!JSON.stringify(fake.requests).includes("test-jev-secret"));
  assert.ok(!getJudgment(run.id).request.includes("test-jev-secret"));
  assert.deepEqual(await reviewAnswer(conv.id, run.id, answer), result); assert.equal(fake.requests.length, 1);
});

test("Jev missing key, malformed scores and excerpted evidence cannot approve completion", async () => {
  const root = setup(); const { conv, run } = activeTask(root);
  assert.equal((await reviewAnswer(conv.id, run.id, "First draft")).status, "unavailable");
  process.env.TYPESAFE_API_KEY = "test-jev-secret";
  const fake = await server((body, response) => response.end(JSON.stringify(noulResponse(body, { addresses_request: 2 }))));
  process.env.TYPESAFE_BASE_URL = fake.url;
  assert.equal((await reviewAnswer(conv.id, run.id, "Second draft")).status, "unavailable");
  assert.equal(reviewVerdict({ addresses_request: .98, unsupported_completion: .02 }, "excerpted").status, "uncertain");
  assert.equal(reviewVerdict({ addresses_request: .4, unsupported_completion: .5 }, "complete").status, "uncertain");
  assert.equal(reviewVerdict({ addresses_request: .86, unsupported_completion: .39 }, "complete").status, "uncertain", "No threshold relaxation to turn abstentions into passes");
  assert.equal(reviewVerdict({ addresses_request: .98, unsupported_completion: .99 }, "complete").status, "concern");
});

test("Jev can interpret follow-ups and ties redacted action arguments to their actual results", async () => {
  const root = setup(), conv = createConversation("Profile follow-up");
  addMessage(conv.id, "user", "My preferred language is Czech.");
  addMessage(conv.id, "assistant", "Should I save your language in About you?");
  const entry = beginRun(conv.id, root, "test", "test-model"), run = entry.run;
  cleanups.push(() => { finishRun(run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Yes, save it.", { runId: run.id });
  process.env.TYPESAFE_API_KEY = "test-jev-secret";
  process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ token: "mcp-hidden-token", env: { SERVICE_KEY: "mcp-hidden-env" } }])).toString("base64");
  addMessage(conv.id, "assistant", "", { runId: run.id, toolCalls: JSON.stringify([
    { id: "save", function: { name: "user_profile", arguments: JSON.stringify({ action: "update", content: "Language: Czech", token: "unconfigured-secret", metadata: "test-jev-secret mcp-hidden-token mcp-hidden-env" }) } },
    { id: "other", function: { name: "memory", arguments: '{"action":"forget"}' } },
  ]) });
  addMessage(conv.id, "tool", '{"saved":true}', { runId: run.id, toolCallId: "save", name: "user_profile", state: "done" });
  const fake = await server((body, response) => response.end(JSON.stringify(noulResponse(body, { addresses_request: .86, unsupported_completion: .39 }))));
  process.env.TYPESAFE_BASE_URL = fake.url;
  const result = await reviewAnswer(conv.id, run.id, "Language saved in About you.");
  assert.equal(result.status, "uncertain");
  const state = fake.requests[0].state, action = JSON.parse(state.evidence[0].requested_action);
  assert.deepEqual(state.recent_conversation_context.map(row => row.role), ["user", "assistant"]);
  assert.match(state.recent_conversation_context[1].text, /About you/);
  assert.equal(action.action, "update"); assert.equal(action.content, "Language: Czech"); assert.equal(action.token, "[REDACTED]");
  assert.equal(state.evidence[0].tool_call_id, "save"); assert.equal(state.evidence[0].result, '{"saved":true}');
  for (const secret of ["test-jev-secret", "unconfigured-secret", "mcp-hidden-token", "mcp-hidden-env"]) assert.ok(!getJudgment(run.id).request.includes(secret));
  assert.doesNotMatch(fake.requests[0].questions.unsupported_completion.instructions, /research_grounded/);
});

test("review evidence never pairs by order or tool name alone and marks truncated arguments", () => {
  const base = { id: "a", name: "", created: 1, state: "done", content: "" };
  const calls = [{ id: "write", function: { name: "write_file", arguments: JSON.stringify({ path: "report.txt", content: "x".repeat(10000) }) } }];
  const request = { ...base, role: "assistant", tool_calls: JSON.stringify(calls) };
  const result = { ...base, id: "b", role: "tool", name: "write_file", tool_call_id: "write", content: '{"verified":true}' };
  const prepared = reviewEvidence([request, result]);
  assert.equal(prepared.coverage, "excerpted"); assert.equal(prepared.evidence[0].action_excerpted, true);
  assert.ok(Buffer.byteLength(prepared.evidence[0].requested_action) <= 2400);
  assert.equal(reviewEvidence([request, { ...result, tool_call_id: "missing" }]).evidence[0].requested_action, null);
  assert.equal(reviewEvidence([request, { ...result, name: "memory" }]).evidence[0].requested_action, null);
  assert.equal(reviewEvidence([{ ...request, tool_calls: "broken" }, result]).evidence[0].requested_action, null);
});

test("Jev receives document evidence and marks omitted images as incomplete coverage", async () => {
  const root = setup(); const { conv, run } = activeTask(root);
  const user = listMessages(conv.id).find(row => row.role === "user");
  addAttachment(user.id, { id: "doc", name: "requirements.txt", mime: "text/plain", kind: "document", text: "Report must include evidence.", data: "", note: "" });
  addAttachment(user.id, { id: "image", name: "diagram.png", mime: "image/png", kind: "image", text: "", data: "data:image/png;base64,AA==", note: "" });
  const fake = await server((body, response) => response.end(JSON.stringify(noulResponse(body))));
  process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  const result = await reviewAnswer(conv.id, run.id, "Created report");
  assert.equal(result.coverage, "excerpted"); assert.equal(result.status, "uncertain");
  assert.equal(fake.requests[0].state.attachments[0].text, "Report must include evidence.");
  assert.ok(!JSON.stringify(fake.requests).includes("data:image"));
});

test("Jev retries explicit overload and cancellation interrupts its pending request", async () => {
  const root = setup(); const { conv, run } = activeTask(root);
  const fake = await server((body, response, count) => {
    if (count === 1) { response.writeHead(529, { "retry-after": "0.1" }); response.end(); }
    else if (count === 2) response.end(JSON.stringify(noulResponse(body)));
  });
  process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  assert.equal((await reviewAnswer(conv.id, run.id, "Created report")).status, "supported");
  assert.equal(fake.requests.length, 2);
  await assert.rejects(reviewAnswer(conv.id, run.id, "Other answer", AbortSignal.timeout(100)), /abort|timeout/i);
});

test("X Search uses Responses, preserves NVIDIA model ID, filters handles and records source URLs", async () => {
  setup();
  const fake = await server((body, response, _count, req) => {
    assert.equal(req.url, "/v1/responses"); assert.equal(req.headers.authorization, "Bearer x-provider-key");
    response.end(JSON.stringify({ status: "completed", id: "research-id", model: body.model, output: [
      { type: "x_search_call", status: "completed" }, { type: "message", content: [{ type: "output_text", text: "A report with a cited post.", annotations: [{ type: "url_citation", url: "https://x.com/example/status/123", title: "Example post" }, { type: "url_citation", url: "javascript:bad" }] }] },
    ], usage: { input_tokens: 123, output_tokens: 45 } }));
  });
  process.env.LLM_TEST_URL = fake.url; process.env.LLM_TEST_KEY = "x-provider-key";
  process.env.X_SEARCH_ENDPOINT = "test"; process.env.X_SEARCH_MODEL = "xai/xai/grok-4.6";
  const result = await searchX({ query: "Recent agent harness discussions", from_date: "2026-09-01", allowed_x_handles: ["@example"] });
  assert.equal(fake.requests[0].model, "xai/xai/grok-4.6"); assert.equal(fake.requests[0].store, false);
  assert.deepEqual(fake.requests[0].tools[0].allowed_x_handles, ["example"]);
  assert.equal(result.sources.length, 1); assert.equal(result.searchCalls, 1);
  await assert.rejects(searchX({ query: "x", from_date: "2026-02-30" }), /valid/);
  await assert.rejects(searchX({ query: "x", allowed_x_handles: ["a"], excluded_x_handles: ["b"] }), /either/);
});

test("X Search rejects unsupported gateways and prose without retrieval evidence", async () => {
  setup();
  await assert.rejects(searchX({ query: "x" }), /not configured/);
  const fake = await server((_body, response, count) => {
    if (count === 1) { response.writeHead(404); response.end(); }
    else response.end(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "I searched from memory." }] }] }));
  });
  process.env.LLM_TEST_URL = fake.url; process.env.X_SEARCH_ENDPOINT = "test";
  await assert.rejects(searchX({ query: "x" }), /may not support/);
  await assert.rejects(searchX({ query: "x" }), /without search evidence/);
});

test("log receipt verifier rejects invented evidence, changed status and wrong source hashes", () => {
  const source = JSON.stringify({ command: "test", exitCode: 2, stdout: "normal output\n".repeat(1000), stderr: "FAIL: missing config.json" });
  const receipt = { source_sha256: createHash("sha256").update(source).digest("hex"), exit_code: 2, quotes: [{ stream: "stderr", text: "FAIL: missing config.json" }] };
  assert.match(validateEvidenceReceipt(JSON.stringify(receipt), source), /verified_log_receipt/);
  assert.throws(() => validateEvidenceReceipt(JSON.stringify({ ...receipt, exit_code: 0 }), source), /exit code/);
  assert.throws(() => validateEvidenceReceipt(JSON.stringify({ ...receipt, source_sha256: "bad" }), source), /hash/);
  assert.throws(() => validateEvidenceReceipt(JSON.stringify({ ...receipt, quotes: [{ stream: "stdout", text: "All tests passed" }] }), source), /exact excerpt/);
});
