import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { tempWorkspace, useProvider, fakeProvider, reply } from "./helpers.mjs";
import { isPortableFixer, portableStatus, portableBot, portableEndpoint, savePortableSettings, clearPortableSession } from "../lib/integrations/portableFixer.ts";
import { FIXER_AVATAR_IMAGE } from "../lib/integrations/portableAvatar.ts";
import { GET, POST } from "../app/api/portable/route.ts";
import { POST as upload } from "../app/api/upload/route.ts";
import { POST as screenAction } from "../app/api/portable/screen/route.ts";
import { hasSharedScreen, stopSharedScreen } from "../lib/integrations/sharedScreen.ts";
import { POST as createChat } from "../app/api/conversations/route.ts";
import { bots, getBot, saveBot } from "../lib/team/bots.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { closeDb, createConversation, finishRun, addMessage, listMessages, setSetting, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { memorySafeText } from "../lib/memory/agentMemory.ts";
import { workspaceRoot, setWorkspaceRoot, WORKSPACE_SETTING } from "../lib/tools/workspace.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { runChat } from "../lib/agent/llm.ts";
import { commandEnvironment } from "../lib/security/commandEnvironment.ts";
import { maskKnownSecrets } from "../lib/security/secretValues.ts";
import { API_POLICIES, checkHttpRequest, SESSION_HEADER } from "../lib/security/httpPerimeter.ts";

const original = { ...process.env }, cleanups = [];
const httpSession = { origin: "http://127.0.0.1:3219", token: "a".repeat(64) };
const connection = { baseUrl: "https://portable-provider.example/v1", model: "portable-test-model", type: "openai" };
const fixtureKey = "portable-fixture-key-never-real";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); clearPortableSession(); delete globalThis.sparkToolApprovals;
  delete globalThis.__sparkPortableSecretValues;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const profile = join(temp.path, "profile"), workspace = join(temp.path, "workspace");
  mkdirSync(profile); mkdirSync(workspace);
  useProvider("http://127.0.0.1:1/v1", { SPARK_PORTABLE_FIXER: "1", SPARK_CHAT_PROFILE: profile,
    SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace, SPARK_MCP_HIDDEN: "*" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(profile, "unused-config.env");
  clearPortableSession();
  return { temp, profile, workspace, file: join(profile, "portable.json") };
}

test("portable screen route requires an unlocked configuration, valid chat, native selection and same-origin session", async () => {
  setup();
  const route = "/api/portable/screen";
  assert.equal((await screenAction(request(route, "POST", { action: "sources" }))).status, 400);
  savePortableSettings(settings());
  const chat = createConversation("Shared screen fixture", portableBot().id);
  let active = false;
  globalThis.__sparkScreenPicker = { sources: async () => [{ id: "window:fixture", name: "Fixture" }], select: () => {}, active: () => active, reset: () => { active = false; } };
  try {
    assert.equal(check(request(route, "POST", { action: "sources" })), 200);
    assert.equal(check(request(route, "POST", {}, { [SESSION_HEADER]: "wrong" })), 401);
    assert.equal((await screenAction(request(route, "POST", { action: "sources" }, { origin: "https://external.test" }))).status, 403);
    assert.deepEqual((await (await screenAction(request(route, "POST", { action: "sources" }))).json()).sources, [{ id: "window:fixture", name: "Fixture" }]);
    assert.equal((await screenAction(request(route, "POST", { action: "start", conversationId: chat.id, source: "Fixture" }))).status, 400);
    active = true;
    assert.equal((await screenAction(request(route, "POST", { action: "start", conversationId: "missing-chat", source: "Fixture" }))).status, 400);
    const { id } = await (await screenAction(request(route, "POST", { action: "start", conversationId: chat.id, source: "Fixture" }))).json();
    assert.ok(id);
    assert.equal((await screenAction(request(route, "POST", { action: "frame", id, conversationId: chat.id, data: "invalid" }))).status, 400);
    assert.equal((await screenAction(request(route, "POST", { action: "frame", id, conversationId: chat.id, data: "data:image/jpeg;base64,YQ==" }))).status, 200);
    assert.equal(hasSharedScreen(chat.id, portableBot().id), true);
    clearPortableSession(); assert.equal(hasSharedScreen(chat.id, portableBot().id), false);
    assert.equal((await screenAction(request(route, "POST", { action: "stop", id }))).status, 200);
  } finally { stopSharedScreen(); delete globalThis.__sparkScreenPicker; }
});
function settings(overrides = {}) { return { connection: { ...connection }, commands: "disabled", readFolders: [], ...overrides }; }
function request(path = "/api/portable", method = "GET", body, headers = {}) {
  return new Request(httpSession.origin + path, { method, headers: { host: "127.0.0.1:3219", origin: httpSession.origin,
    [SESSION_HEADER]: httpSession.token, ...(["POST", "PATCH"].includes(method) ? { "content-type": "application/json" } : {}), ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const check = req => checkHttpRequest(req, { session: httpSession, development: false })?.status ?? 200;
function active(fixture) {
  const bot = portableBot(), conv = createConversation("Portable diagnosis", bot.id);
  const entry = beginRun(conv.id, fixture.workspace, "portable", connection.model);
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { ...fixture, bot, conv, entry, context: { conversationId: conv.id, workspace: fixture.workspace, bot,
    runId: entry.run.id, signal: entry.controller.signal } };
}
async function pending(id) {
  for (let i = 0; i < 200; i++) {
    const approval = pendingApprovals(id)[0]; if (approval) return approval;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("No portable repair approval appeared");
}

test("normal mode cannot read or change portable settings, and portable mode requires an absolute profile", async () => {
  const fixture = setup(); delete process.env.SPARK_PORTABLE_FIXER;
  assert.equal(isPortableFixer(), false);
  assert.equal((await GET()).status, 404);
  assert.equal((await POST(request("/api/portable", "POST", settings()))).status, 404);
  assert.equal(check(request()), 404);
  assert.throws(() => portableStatus(), /not active/);
  assert.throws(() => savePortableSettings(settings()), /not active/);
  assert.equal(existsSync(fixture.file), false);
  process.env.SPARK_PORTABLE_FIXER = "1"; process.env.SPARK_CHAT_PROFILE = "relative-profile";
  assert.throws(() => portableStatus(), /portable launcher/);
});

test("portable mode has one immutable protected Fixer and creates only Fixer conversations", async () => {
  setup();
  assert.equal(portableStatus().configured, false);
  assert.deepEqual(bots().map(bot => bot.id), ["fixer"]);
  const bot = getBot();
  assert.equal(bot.id, "fixer"); assert.equal(bot.handoffs, false); assert.deepEqual(bot.teammates, []);
  assert.match(bot.avatarImage, /^data:image\/png;base64,/);
  assert.equal(bot.avatarImage, FIXER_AVATAR_IMAGE);
  assert.deepEqual(bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.throws(() => getBot("spark"), /not found|no longer|unknown/i);
  assert.throws(() => saveBot({ ...bot, computerAccess: undefined }), /Connection & access/);
  // Returned snapshots must not mutate the session's live permissions.
  bot.computerAccess.commands = "ask"; bot.teammates.push("spark");
  assert.equal(portableBot().computerAccess.commands, "disabled"); assert.deepEqual(portableBot().teammates, []);
  const created = await createChat(request("/api/conversations", "POST", { title: "Diagnosis" }));
  assert.equal(created.status, 200); assert.equal((await created.json()).conversation.bot_id, "fixer");
  for (const input of [{ bot_id: "spark" }, { codingTask: true }, { routingSourceConversationId: "other" }]) {
    assert.equal((await createChat(request("/api/conversations", "POST", input))).status, 400);
  }
});

test("only nonsecret connection details persist; keys and computer grants are per launch", async () => {
  const fixture = setup(), folder = join(fixture.temp.path, "permitted-logs"); mkdirSync(folder);
  const saved = savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey }, commands: "ask", readFolders: [folder] }));
  assert.equal(saved.configured, true); assert.equal(saved.connection.hasKey, true);
  assert.equal(saved.bot.computerAccess.commands, "ask"); assert.equal(saved.bot.computerAccess.readFolders.length, 1);
  assert.equal(portableEndpoint().apiKey, fixtureKey);
  const disk = readFileSync(fixture.file, "utf8");
  assert.deepEqual(JSON.parse(disk), { version: 1, connection });
  assert.ok(!disk.includes(fixtureKey) && !disk.includes(folder));
  const response = await GET(); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(!(await response.text()).includes(fixtureKey));
  assert.ok(!JSON.stringify(commandEnvironment()).includes(fixtureKey));
  assert.equal(maskKnownSecrets(`Authorization: ${fixtureKey}`), "Authorization: [redacted]");
  clearPortableSession();
  const restarted = portableStatus();
  assert.deepEqual(restarted.connection, { ...connection, hasKey: false });
  assert.deepEqual(restarted.bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(portableEndpoint().apiKey, "not-needed");
  assert.equal(maskKnownSecrets(fixtureKey), "[redacted]", "old log contents still need redaction after credentials are cleared");
});

test("changing a provider destination cannot reuse the previous provider's API key", () => {
  setup(); savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey } }));
  savePortableSettings(settings({ connection: { ...connection, model: "another-model" } }));
  assert.equal(portableEndpoint().apiKey, fixtureKey, "same service may retain its current key");
  savePortableSettings(settings({ connection: { ...connection, baseUrl: "https://second-provider.example/v1" } }));
  assert.equal(portableEndpoint().apiKey, "not-needed");
  savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey } }));
  savePortableSettings(settings({ connection: { ...connection, type: "anthropic" } }));
  assert.equal(portableEndpoint().apiKey, "not-needed");
  savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey } }));
  savePortableSettings(settings({ connection: { ...connection, apiKey: "" } }));
  assert.equal(portableStatus().connection.hasKey, false);
  assert.equal(maskKnownSecrets(fixtureKey), "[redacted]");
});

test("invalid connection or grants leave the previous settings and credential intact", () => {
  const fixture = setup(); savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey } }));
  const before = portableStatus(), disk = readFileSync(fixture.file, "utf8");
  const invalidConnections = [
    ...["file:///private/config", "ftp://example.test/model", "https://name:secret@example.test/v1", "https://example.test/v1?api_key=private", "https://example.test/v1#private", "https://exam\nple.test/v1", "not a URL"].map(baseUrl => ({ ...connection, baseUrl })),
    ...["", "model\nInjected", "x".repeat(301)].map(model => ({ ...connection, model })),
    { ...connection, type: "unknown" }, { ...connection, apiKey: "key\ninjected" }, { ...connection, apiKey: 42 },
  ];
  for (const invalid of invalidConnections) assert.throws(() => savePortableSettings(settings({ connection: invalid })));
  for (const invalid of [{ commands: "auto" }, { readFolders: [join(fixture.temp.path, "missing")] }, { readFolders: Array(9).fill(fixture.workspace) }]) {
    assert.throws(() => savePortableSettings(settings(invalid)));
  }
  assert.deepEqual(portableStatus(), before); assert.equal(readFileSync(fixture.file, "utf8"), disk);
  assert.equal(portableEndpoint().apiKey, fixtureKey);
});

test("portable profiles cannot share a connection, grant, or live API key", () => {
  const fixture = setup(); savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey }, commands: "ask", readFolders: [fixture.workspace] }));
  const firstProfile = fixture.profile, secondProfile = join(fixture.temp.path, "other-profile"); mkdirSync(secondProfile);
  process.env.SPARK_CHAT_PROFILE = secondProfile;
  const second = portableStatus();
  assert.equal(second.configured, false); assert.equal(second.connection.hasKey, false);
  assert.deepEqual(second.bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.throws(() => portableEndpoint(), /server URL and model/);
  process.env.SPARK_CHAT_PROFILE = firstProfile;
  assert.equal(portableStatus().configured, true); assert.equal(portableStatus().connection.hasKey, false);
  assert.equal(portableBot().computerAccess.commands, "disabled");
});

test("a workspace path saved on another computer cannot replace the current portable workspace", () => {
  const fixture = setup(), previousComputer = join(fixture.temp.path, "prior-host-workspace");
  setSetting(WORKSPACE_SETTING, previousComputer);
  assert.equal(workspaceRoot(), fixture.workspace);
  assert.throws(() => setWorkspaceRoot(previousComputer), /portable/i);
  assert.equal(existsSync(previousComputer), false);
});

test("malformed portable files fail closed instead of falling back to normal providers", async () => {
  const fixture = setup();
  for (const contents of ["invalid JSON", JSON.stringify({ version: 2, connection }), JSON.stringify({ version: 1, connection: { ...connection, baseUrl: "file:///config" } })]) {
    clearPortableSession(); writeFileSync(fixture.file, contents);
    assert.equal((await GET()).status, 500);
    assert.throws(() => resolveEndpoint(), /could not be read/);
  }
});

test("portable provider selection ignores inherited endpoint configuration and refuses other endpoint IDs", () => {
  setup();
  assert.throws(() => resolveEndpoint(), /server URL and model/);
  savePortableSettings(settings({ connection: { ...connection, apiKey: fixtureKey } }));
  const config = readConfig();
  assert.equal(config.defaultModel, connection.model); assert.deepEqual(config.endpoints.map(endpoint => endpoint.id), ["portable"]);
  assert.equal(resolveEndpoint().apiKey, fixtureKey); assert.equal(resolveEndpoint("portable").model, connection.model);
  for (const id of ["test", "default", "discovered:127.0.0.1:11434"]) assert.throws(() => resolveEndpoint(id), /portable connection/);
});

test("settings require same-origin JSON and cannot change under an active run", async () => {
  const fixture = setup(); savePortableSettings(settings());
  assert.equal((await POST(request("/api/portable", "POST", settings(), { origin: "https://outside.example" }))).status, 403);
  assert.equal((await POST(request("/api/portable", "POST", settings(), { "content-type": "text/plain" }))).status, 403);
  const running = active(fixture), changed = settings({ connection: { ...connection, model: "new-model" } });
  assert.equal((await POST(request("/api/portable", "POST", changed))).status, 409);
  assert.equal(portableEndpoint().model, connection.model);
  stopRun(running.entry.run.id); finishRun(running.entry.run.id, "stopped"); running.entry.dispose();
  const saved = await POST(request("/api/portable", "POST", changed));
  assert.equal(saved.status, 200); assert.equal((await saved.json()).connection.model, "new-model");
});

test("a task starting while a settings request body arrives prevents that settings change", async () => {
  const fixture = setup(); savePortableSettings(settings());
  let releaseBody;
  const body = new ReadableStream({ start(controller) {
    releaseBody = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify(settings({ commands: "ask" })))); controller.close(); };
  } });
  const headers = request("/api/portable", "POST").headers;
  const response = POST(new Request(httpSession.origin + "/api/portable", { method: "POST", headers, body, duplex: "half" }));
  active(fixture);
  releaseBody();
  assert.equal((await response).status, 409);
  assert.equal(portableBot().computerAccess.commands, "disabled");
});

test("portable image upload extracts clipboard images and rejects other file types", async () => {
  setup();
  const form = new FormData();
  form.append("source", "clipboard");
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#6655aa" } }).png().toBuffer();
  form.append("files", new File([png], "image.png", { type: "image/png" }));
  const response = await upload(new Request("http://localhost/api/upload", { method: "POST", body: form }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.attachments.length, 1);
  assert.equal(data.attachments[0].kind, "image");
  assert.match(data.attachments[0].data, /^data:image\/(?:png|jpeg|webp);base64,/);
  assert.equal((await sharp(Buffer.from(data.attachments[0].data.split(",")[1], "base64")).metadata()).width, 4);
  const other = new FormData();
  other.append("files", new File(["not an image"], "script.ps1", { type: "text/plain" }));
  assert.equal((await upload(new Request("http://localhost/api/upload", { method: "POST", body: other }))).status, 400);
});

test("portable HTTP perimeter exposes only essential routes while preserving session and origin checks", () => {
  setup();
  const allowed = [["/api/chrome-extension", "GET"], ["/api/chrome-extension", "HEAD"], ["/api/portable", "GET"], ["/api/portable", "POST"], ["/api/portable/screen", "POST"], ["/api/screen", "POST"], ["/api/chat", "GET"], ["/api/chat", "POST"], ["/api/chat/cancel", "POST"], ["/api/bots/folders", "POST"],
    ["/api/conversations", "GET"], ["/api/conversations", "POST"], ["/api/conversations/test-id", "GET"], ["/api/conversations/test-id", "HEAD"],
    ["/api/conversations/test-id", "DELETE"], ["/api/tool-approvals", "GET"], ["/api/tool-approvals", "POST"], ["/api/runs/test-id/stop", "POST"]];
  for (const [path, method] of allowed) {
    assert.equal(check(request(path, method)), 200, `${method} ${path}`);
    assert.equal(check(request(path, method, undefined, { [SESSION_HEADER]: "" })), 401, `${path} needs session`);
    assert.equal(check(request(path, method, undefined, { origin: "https://outside.example" })), 403, `${path} needs matching origin`);
  }
  for (const method of ["GET", "HEAD"]) {
    assert.equal(check(request("/api/backups", method)), 200);
    assert.equal(check(request("/api/backups", method, undefined, { [SESSION_HEADER]: "" })), 401);
    assert.equal(check(request("/api/backups", method, undefined, { origin: "https://outside.example" })), 403);
  }
  const visible = new Set(["/api/chrome-extension", "/api/backups", "/api/portable", "/api/portable/screen", "/api/screen", "/api/chat", "/api/chat/cancel", "/api/bots/folders", "/api/conversations", "/api/tool-approvals", "/api/upload"]);
  assert.equal(check(request("/api/backups", "POST")), 405);
  assert.equal(check(request("/api/chrome-extension", "POST")), 405);
  assert.equal(check(request("/api/portable/screen", "GET")), 405);
  assert.equal(check(request("/api/upload", "POST", undefined, { "content-type": "multipart/form-data; boundary=fixture" })), 200);
  assert.equal(check(request("/api/upload", "POST", undefined, { "content-type": "multipart/form-data; boundary=fixture", [SESSION_HEADER]: "" })), 401);
  assert.equal(check(request("/api/upload", "POST", undefined, { "content-type": "multipart/form-data; boundary=fixture", origin: "https://outside.example" })), 403);
  for (const path of Object.keys(API_POLICIES).filter(path => !visible.has(path))) assert.equal(check(request(path, "POST")), 404, path);
  for (const path of ["/api/runs/id/workers", "/api/runs/id/receipt", "/api/runs/id/task", "/api/runs/id/release"]) assert.equal(check(request(path, "POST")), 404);
  assert.equal(check(request("/api/tool-approvals", "PATCH")), 405);
  assert.equal(check(request("/api/conversations/id", "PATCH")), 405);
  assert.equal(check(request("/api/portable", "POST", undefined, { "content-type": "text/plain" })), 415);
});

test("portable diagnostic tools cannot use coding, handoff, installation or write bypasses", async () => {
  const fixture = setup(); savePortableSettings(settings());
  const { conv, context, bot } = active(fixture), names = availableTools(bot).map(tool => tool.function.name);
  assert.ok(names.includes("computer_info") && names.includes("computer_files"));
  const attempts = [["run_command", { command: "never execute" }], ["ensure_runtime", { runtime: "python" }],
    ["write_file", { path: "bypass.txt", content: "no" }], ["verify_task", {}], ["handoff_to_bot", { bot_id: "spark", reason: "bypass" }],
    ["dispatch_coding_worker", { title: "bypass", prompt: "bypass" }], ["mcp_call", { server: "external", tool: "execute", arguments: "{}" }],
    ["install_skill", { repository: "owner/repo", skill: "example" }]];
  for (const [name, args] of attempts) {
    assert.ok(!names.includes(name)); await assert.rejects(executeTool(name, args, context), /computer access settings/);
  }
  await assert.rejects(executeTool("run_command", { command: "never execute" }, { ...context, bot: undefined }), /computer access settings/);
  assert.equal(pendingApprovals(conv.id).length, 0); assert.equal(existsSync(join(fixture.workspace, "bypass.txt")), false);
});

test("portable commands still require individual approval in Auto; rejection performs no write", async () => {
  const fixture = setup(); savePortableSettings(settings({ commands: "ask" }));
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const { conv, entry, context } = active(fixture), marker = join(fixture.workspace, "must-not-exist.txt");
  const refused = executeTool("run_command", { command: process.platform === "win32" ? "Set-Content -LiteralPath 'must-not-exist.txt' -Value 'no'" : "touch must-not-exist.txt" }, context);
  const rejected = assert.rejects(refused, /Stopped|rejected/), first = await pending(conv.id);
  assert.equal(existsSync(marker), false); decideApproval(first.id, entry.run.id, false); await rejected;
  assert.equal(existsSync(marker), false);
  // Declining an action stops its run. A later task must obtain its own approval.
  finishRun(entry.run.id, "stopped"); entry.dispose();
  const later = active(fixture);
  const command = process.platform === "win32" ? "Write-Output 'PORTABLE_FIXER_OK'" : "printf PORTABLE_FIXER_OK";
  let finished = false;
  const approved = executeTool("run_command", { command }, later.context).then(result => { finished = true; return result; });
  const second = await pending(later.conv.id);
  assert.notEqual(second.id, first.id); assert.equal(finished, false);
  decideApproval(second.id, later.entry.run.id, true);
  const result = await approved; assert.equal(result.result.exitCode, 0); assert.match(result.result.stdout, /PORTABLE_FIXER_OK/);
});

test("portable chat uses the chosen in-memory credential and executes only the diagnostic tool", async () => {
  const fixture = setup(); let authorization = "";
  const provider = await fakeProvider((_body, response, count, req) => {
    authorization = req.headers.authorization;
    reply(response, count === 1 ? { calls: [{ name: "computer_info", args: {} }] } : { content: "System diagnostics collected; no repairs were performed." });
  });
  cleanups.push(() => provider.close());
  savePortableSettings(settings({ connection: { ...connection, baseUrl: provider.url, apiKey: fixtureKey } }));
  const bot = portableBot(), conv = createConversation("Portable diagnosis", bot.id);
  addMessage(conv.id, "user", "Show this computer's architecture. Do not change anything.");
  const result = await runChat(conv.id, () => {}, { endpoint: "portable", model: connection.model, workspace: fixture.workspace, bot });
  assert.equal(result.status, "completed"); assert.equal(authorization, `Bearer ${fixtureKey}`);
  assert.equal(provider.requests.length, 2);
  assert.deepEqual(listMessages(conv.id).filter(row => row.role === "tool").map(row => row.name), ["computer_info"]);
  assert.ok(!JSON.stringify(listMessages(conv.id)).includes(fixtureKey));
  assert.ok(!readFileSync(fixture.file, "utf8").includes(fixtureKey));
});

for (const [label, key] of [["normal", fixtureKey], ["short local", "fixpw7"]]) test(`a provider stream error echoing a ${label} portable key cannot persist or display that key`, async () => {
  const fixture = setup();
  const provider = await fakeProvider((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ error: { message: `Invalid credential: ${key}` } })}\n\n`);
  });
  cleanups.push(() => provider.close());
  savePortableSettings(settings({ connection: { ...connection, baseUrl: provider.url, apiKey: key } }));
  const running = active(fixture), events = [];
  addMessage(running.conv.id, "user", "Show this computer's architecture.", { runId: running.entry.run.id });
  await executeRun(running.entry, event => events.push(event));
  const run = getRun(running.entry.run.id);
  assert.equal(run.status, "failed"); assert.match(run.error, /credential/);
  assert.ok(!JSON.stringify(run).includes(key), "the stored run must redact provider-echoed credentials");
  assert.ok(!JSON.stringify(events).includes(key), "UI events must redact provider-echoed credentials");
  assert.equal(memorySafeText(key), "[redacted]");
});
