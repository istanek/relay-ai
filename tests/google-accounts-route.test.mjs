import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeDb, createConversation, db, insertRun, setSetting } from "../lib/storage/db.ts";
import { GET, POST } from "../app/api/accounts/route.ts";
import { cancelGoogleAuthorization } from "../lib/integrations/googleWorkspace.ts";
import { writeGoogleCredential } from "../lib/integrations/googleCredentialStore.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";

const initial = { ...process.env }, originalFetch = globalThis.fetch;
const clientId = "12345-desktop.apps.googleusercontent.com";
const secret = "private-route-secret-must-not-leak";
afterEach(async () => {
  await cancelGoogleAuthorization(); closeDb(); globalThis.fetch = originalFetch;
  delete globalThis.__sparkChatGoogleRuntimes; delete globalThis.__sparkChatGoogleSecureStorage; delete globalThis.__sparkChatOpenGoogleAuthorization;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  process.env.SPARK_CHAT_DB = ":memory:";
  const encrypted = new Map();
  globalThis.__sparkChatGoogleSecureStorage = { isAvailable: () => true,
    encrypt(value) { const id = `cipher-${randomUUID()}`; encrypted.set(id, value); return id; },
    decrypt(value) { return encrypted.get(value); } };
  globalThis.__sparkChatOpenGoogleAuthorization = async () => {};
  return encrypted;
}
const request = body => new Request("http://localhost/api/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const post = async body => POST(request({ ...(["save-client", "connect", "update-access"].includes(body.action) ? { revision: (await (await GET()).json()).revision } : {}), ...body }));
function fixture() {
  const account = { id: "fixture-account", subject: "subject-fixture", email: "fixture@example.com", grantedScopes: Object.values(GOOGLE_SERVICE_SCOPES).flat(), enabledServices: ["gmail", "drive", "calendar"], grants: [{ botId: "spark", services: ["gmail"] }], calendarIds: ["primary"], status: "connected", connectedAt: 1, updatedAt: 1 };
  setSetting("google_workspace.v1", JSON.stringify({ clientId, accounts: [account] }));
  writeGoogleCredential(account.id, { accessToken: "private-access-token", refreshToken: "private-refresh-token", expiresAt: Date.now() + 3600_000 });
  return account;
}

test("Workspace services require explicit account and bot grants, dependent reads and safe tests even with every permission", async () => {
  setup();
  const { id } = fixture();
  const all = Object.keys(GOOGLE_SERVICE_SCOPES);
  const save = (enabledServices, services) => post({ action: "update-access", id, enabledServices, grants: [{ botId: "spark", services }] });
  assert.equal((await save(["gmailWrite"], [])).status, 400);
  assert.equal((await save(all, ["calendarDelete"])).status, 400);
  assert.equal((await save(all, ["drive", "driveEdit"])).status, 400);
  assert.equal((await save(["gmail", "gmailWrite"], ["gmail", "gmailDelete"])).status, 400);
  const saved = await save(all, all);
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).accounts[0].grants[0].services, all);
  const calls = [];
  globalThis.fetch = async (input, init) => { calls.push([init.method, init.body]); return Response.json({}); };
  const checked = await post({ action: "test-connection", id });
  assert.equal(checked.status, 200);
  assert.deepEqual((await checked.json()).testResults.map(row => row.connected), [true, true, true]);
  assert.deepEqual(calls, Array(3).fill(["GET", undefined]));
});

test("accounts route protects origin, bounds input and never echoes malformed secrets", async () => {
  setup();
  const foreign = await POST(new Request(request({ action: "save-client", clientId, clientSecret: secret }), { headers: { "content-type": "application/json", origin: "https://foreign.example" } }));
  assert.equal(foreign.status, 403); assert.equal(foreign.headers.get("cache-control"), "no-store");
  const malformed = await POST(new Request("http://localhost/api/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: `{ "clientSecret": "${secret}` }));
  assert.equal(malformed.status, 400); assert.ok(!(await malformed.text()).includes(secret));
  const oversized = await post({ action: "save-client", clientId, clientSecret: "a".repeat(32768) });
  assert.equal(oversized.status, 400); assert.match((await oversized.json()).error, /too large/);
  const invalid = await post({ action: "save-client", clientId, clientSecret: secret, unexpected: true });
  assert.equal(invalid.status, 400); assert.ok(!(await invalid.text()).includes(secret));
});

test("OAuth client secrets are write-only and the public summary contains only bot identities", async () => {
  setup();
  const saved = await post({ action: "save-client", clientId, clientSecret: secret });
  assert.equal(saved.status, 200); const value = await saved.json();
  assert.equal(value.configuration.clientSecretConfigured, true); assert.equal(value.configuration.clientId, clientId);
  assert.ok(!JSON.stringify(value).includes(secret)); assert.ok(!JSON.stringify(db().prepare("SELECT * FROM settings").all()).includes(secret));
  const result = await GET(); assert.equal(result.headers.get("cache-control"), "no-store");
  const summary = await result.json(); assert.equal(summary.bots[0].id, "spark"); assert.equal(summary.bots[0].instructions, undefined);
});

test("account grants reject unknown bots, duplicate services and disabled-service escalation", async () => {
  setup(); const account = fixture();
  for (const patch of [
    { enabledServices: ["gmail"], grants: [{ botId: "missing", services: ["gmail"] }] },
    { enabledServices: ["gmail"], grants: [{ botId: "spark", services: ["drive"] }] },
    { enabledServices: ["gmail", "gmail"], grants: [] },
    { enabledServices: ["gmail"], grants: [{ botId: "spark", services: ["gmail"] }, { botId: "spark", services: [] }] },
  ]) assert.equal((await post({ action: "update-access", id: account.id, ...patch })).status, 400);
  const result = await post({ action: "update-access", id: account.id, enabledServices: ["gmail"], grants: [{ botId: "researcher", services: ["gmail"] }] });
  assert.equal(result.status, 200); assert.deepEqual((await result.json()).accounts[0].grants, [{ botId: "researcher", services: ["gmail"] }]);
});

test("active runs block access mutations while disconnect remains immediate even when remote revocation fails", async () => {
  setup(); const account = fixture();
  const conversation = createConversation("Account isolation");
  insertRun({ id: "running-fixture", conversation_id: conversation.id, workspace: "", endpoint: "test", model: "test", status: "running", started: Date.now(), ended: null, error: "", stats: "" });
  for (const body of [
    { action: "save-client", clientId },
    { action: "connect", services: ["gmail"], grants: [] },
    { action: "update-access", id: account.id, enabledServices: [], grants: [] },
  ]) assert.equal((await post(body)).status, 409);
  assert.equal((await post({ action: "cancel-authorization" })).status, 200);
  globalThis.fetch = async () => { throw new Error(secret); };
  const disconnected = await post({ action: "disconnect", id: account.id });
  assert.equal(disconnected.status, 200); const data = await disconnected.json();
  assert.equal(data.accounts.length, 0); assert.match(data.warning, /removed locally/); assert.ok(!JSON.stringify(data).includes(secret));
  assert.equal(db().prepare("SELECT value FROM settings WHERE key=?").get(`google_workspace.v1.credential.${account.id}`).value, "");
});

test("connection checks read only minimal service metadata and expose no response content or tokens", async () => {
  setup(); const account = fixture(); const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    assert.equal(init.method || "GET", "GET"); assert.equal(new Headers(init.headers).get("authorization"), "Bearer private-access-token");
    return new Response(secret, { status: String(url).includes("/drive/") ? 403 : 200 });
  };
  const result = await post({ action: "test-connection", id: account.id }); assert.equal(result.status, 200);
  const data = await result.json(); assert.equal(calls.length, 3);
  assert.deepEqual(data.testResults.map(item => item.connected), [true, false, true]);
  assert.ok(calls.every(call => new URL(call.url).searchParams.has("fields")));
  assert.ok(!JSON.stringify(data).includes(secret)); assert.ok(!JSON.stringify(data).includes("private-access-token"));
});
