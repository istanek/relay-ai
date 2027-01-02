import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb, getSetting, setSetting } from "../lib/storage/db.ts";
import { deleteGoogleCredential, readGoogleCredential, writeGoogleCredential } from "../lib/integrations/googleCredentialStore.ts";
import { cancelGoogleAuthorization, disconnectGoogleAccount, getGoogleAccount, getGoogleWorkspaceSummary, googleApiRequest, saveGoogleOAuthClient, startGoogleAuthorization, updateGoogleAccountAccess } from "../lib/integrations/googleWorkspace.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";

const originalFetch = globalThis.fetch;
const originalDb = process.env.SPARK_CHAT_DB;
const clientId = "test-client.apps.googleusercontent.com";
const gmailScopes = ["openid", "email", ...GOOGLE_SERVICE_SCOPES.gmail];
let opened;

function setup() {
  process.env.SPARK_CHAT_DB = ":memory:";
  const secrets = new Map();
  globalThis.__sparkChatGoogleSecureStorage = {
    isAvailable: () => true,
    encrypt(value) { const id = `encrypted:${randomUUID()}`; secrets.set(id, value); return id; },
    decrypt(id) { if (!secrets.has(id)) throw new Error("vault-private-error"); return secrets.get(id); },
  };
  globalThis.__sparkChatOpenGoogleAuthorization = async value => { opened = new URL(value); };
  saveGoogleOAuthClient({ clientId, clientSecret: "private-client-secret" });
}

function seedAccount({ scopes = gmailScopes, enabled = ["gmail"], expiresAt = Date.now() + 3_600_000 } = {}) {
  const account = { id: "account-1", subject: "subject-1", email: "person@example.test", grantedScopes: scopes, enabledServices: enabled, grants: [{ botId: "bot-1", services: enabled }], calendarIds: ["primary"], status: "connected", connectedAt: Date.now(), updatedAt: Date.now() };
  setSetting("google_workspace.v1", JSON.stringify({ clientId, accounts: [account] }));
  writeGoogleCredential(account.id, { accessToken: "private-access-token", refreshToken: "private-refresh-token", expiresAt });
  return account;
}

function mockGoogle(handler) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return originalFetch(input, init);
    return handler(url, init);
  };
}

function json(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }

async function callback({ state, code = "private-code", error } = {}) {
  const url = new URL(opened.searchParams.get("redirect_uri"));
  url.searchParams.set("state", state ?? opened.searchParams.get("state"));
  if (error) url.searchParams.set("error", error); else url.searchParams.set("code", code);
  return originalFetch(url);
}

async function waitForStatus(expected) {
  for (let i = 0; i < 100; i++) {
    const status = getGoogleWorkspaceSummary().authorization?.status;
    if (status === expected) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(getGoogleWorkspaceSummary().authorization?.status, expected);
}

afterEach(async () => {
  await cancelGoogleAuthorization();
  await globalThis.__sparkChatStopGoogle?.();
  globalThis.fetch = originalFetch;
  for (const key of ["__sparkChatGoogleSecureStorage", "__sparkChatOpenGoogleAuthorization", "__sparkChatGoogleRuntimes", "__sparkChatStopGoogle"]) delete globalThis[key];
  closeDb();
  if (originalDb === undefined) delete process.env.SPARK_CHAT_DB; else process.env.SPARK_CHAT_DB = originalDb;
  opened = undefined;
});

test("Google credentials are encrypted and public summaries never return secrets", () => {
  setup(); seedAccount();
  assert.equal(readGoogleCredential("client").secret, "private-client-secret");
  assert.match(getSetting("google_workspace.v1.credential.client"), /^encrypted:/);
  const summary = JSON.stringify(getGoogleWorkspaceSummary());
  assert.ok(!summary.includes("private-"));
  delete globalThis.__sparkChatGoogleSecureStorage;
  assert.equal(getGoogleWorkspaceSummary().configuration.secureStorageAvailable, false);
  assert.equal(getGoogleAccount("account-1").email, "person@example.test");
  assert.throws(() => readGoogleCredential("client"), /desktop app/);
  assert.throws(() => writeGoogleCredential("other", "secret"), /desktop app/);
  deleteGoogleCredential("account-1");
  assert.equal(getSetting("google_workspace.v1.credential.account-1"), "");
});

test("explicit bot access persists after reopening storage; enabled services alone never grant a bot", () => {
  const workspace = tempWorkspace();
  try {
    setup(); closeDb(); process.env.SPARK_CHAT_DB = join(workspace.path, "google-access.db");
    seedAccount({ scopes: Object.values(GOOGLE_SERVICE_SCOPES).flat(), enabled: ["gmail", "drive", "calendar"] });
    const enabledServices = ["gmail", "drive", "calendar"];
    updateGoogleAccountAccess("account-1", { enabledServices, grants: [] });
    closeDb();
    assert.deepEqual(getGoogleWorkspaceSummary().accounts[0].grants, []);
    const selected = [{ botId: "spark", services: ["gmail"] }, { botId: "researcher", services: ["drive"] }];
    updateGoogleAccountAccess("account-1", { enabledServices, grants: selected });
    closeDb();
    assert.deepEqual(getGoogleWorkspaceSummary().accounts[0].grants, selected);
    assert.deepEqual(getGoogleWorkspaceSummary().accounts[0].enabledServices, enabledServices);
  } finally { closeDb(); workspace.cleanup(); }
});

test("OAuth requires the desktop vault and client changes cannot replace a connected identity", async () => {
  setup(); seedAccount();
  assert.throws(() => saveGoogleOAuthClient({ clientId: "different.apps.googleusercontent.com" }), /Disconnect/);
  delete globalThis.__sparkChatGoogleSecureStorage;
  await assert.rejects(startGoogleAuthorization({ services: ["gmail"], grants: [] }), /desktop app/);
});

test("OAuth uses PKCE, validates state, stores actual partial scopes and verifies identity", async () => {
  setup();
  let tokenCalls = 0;
  mockGoogle(async (url, init) => {
    assert.equal(init.redirect, "error");
    if (url.pathname === "/token") {
      tokenCalls++;
      const body = new URLSearchParams(init.body);
      assert.equal(body.get("client_secret"), "private-client-secret");
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.equal(createHash("sha256").update(body.get("code_verifier")).digest("base64url"), opened.searchParams.get("code_challenge"));
      return json({ access_token: "fresh-private-access", refresh_token: "fresh-private-refresh", token_type: "Bearer", expires_in: 3600, scope: gmailScopes.join(" ") });
    }
    assert.equal(url.href, "https://openidconnect.googleapis.com/v1/userinfo");
    assert.equal(init.headers.authorization, "Bearer fresh-private-access");
    return json({ sub: "subject-1", email: "person@example.test", email_verified: true });
  });
  const started = await startGoogleAuthorization({ services: ["gmail", "drive"], grants: [{ botId: "bot-1", services: ["gmail", "drive"] }] });
  assert.equal(started.status, "pending");
  assert.equal(opened.origin, "https://accounts.google.com");
  assert.equal(opened.searchParams.get("code_challenge_method"), "S256");
  assert.equal(opened.searchParams.get("access_type"), "offline");
  assert.equal((await callback({ state: "invalid" })).status, 400);
  assert.equal(tokenCalls, 0);
  assert.equal(getGoogleWorkspaceSummary().authorization.status, "pending");
  assert.equal((await callback()).status, 200);
  await waitForStatus("connected");
  const account = getGoogleWorkspaceSummary().accounts[0];
  assert.deepEqual(account.grantedScopes, gmailScopes);
  assert.deepEqual(account.enabledServices, ["gmail"]);
  assert.deepEqual(account.grants, [{ botId: "bot-1", services: ["gmail"] }]);
  assert.deepEqual(account.calendarIds, ["primary"]);
  assert.equal(tokenCalls, 1);
  assert.ok(!getSetting("google_workspace.v1.credential." + account.id).includes("fresh-private"));
});

test("Drive writes request only drive.file in addition to Drive read, and partial consent never grants writing", async () => {
  setup();
  await startGoogleAuthorization({ services: ["drive"], grants: [] });
  const oldScopes = opened.searchParams.get("scope").split(" ");
  assert.ok(!oldScopes.includes("https://www.googleapis.com/auth/drive.file"));
  await cancelGoogleAuthorization();
  await assert.rejects(startGoogleAuthorization({ services: ["driveWrite"], grants: [] }), /requires Drive/);
  const services = ["drive", "driveWrite"];
  mockGoogle(async url => url.pathname === "/token"
    ? json({ access_token: "mock-access", refresh_token: "mock-refresh", token_type: "Bearer", expires_in: 3600, scope: oldScopes.join(" ") })
    : json({ sub: "subject-1", email: "person@example.test", email_verified: true }));
  await startGoogleAuthorization({ services, grants: [{ botId: "spark", services }] });
  assert.deepEqual(opened.searchParams.get("scope").split(" "), [...oldScopes, "https://www.googleapis.com/auth/drive.file"]);
  await callback();
  await waitForStatus("connected");
  const [account] = getGoogleWorkspaceSummary().accounts;
  assert.deepEqual(account.enabledServices, ["drive"]);
  assert.deepEqual(account.grants[0].services, ["drive"]);
  assert.throws(() => updateGoogleAccountAccess(account.id, { enabledServices: services, grants: [] }), /Reconnect/);
});

test("OAuth cancellation invalidates a pending token exchange and cannot create credentials", async () => {
  setup();
  let resolveToken;
  mockGoogle(async () => new Promise(resolve => { resolveToken = resolve; }));
  await startGoogleAuthorization({ services: ["gmail"], grants: [] });
  await callback();
  await waitForStatus("exchanging");
  await cancelGoogleAuthorization();
  resolveToken(json({ access_token: "late-private", refresh_token: "late-private-refresh", token_type: "Bearer", expires_in: 3600, scope: gmailScopes.join(" ") }));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(getGoogleWorkspaceSummary().authorization.status, "cancelled");
  assert.deepEqual(getGoogleWorkspaceSummary().accounts, []);
  await assert.rejects(originalFetch(opened.searchParams.get("redirect_uri")));
});

test("OAuth consent denial is cleanly cancelled and callback cannot replay", async () => {
  setup(); let calls = 0;
  mockGoogle(async () => { calls++; throw new Error("must-not-call"); });
  await startGoogleAuthorization({ services: ["gmail"], grants: [] });
  await callback({ error: "access_denied" });
  assert.equal(getGoogleWorkspaceSummary().authorization.status, "cancelled");
  assert.equal(calls, 0);
  await assert.rejects(callback());
});

test("Reauthentication rejects a different Google subject without transferring account access", async () => {
  setup(); seedAccount();
  mockGoogle(async url => url.pathname === "/token"
    ? json({ access_token: "other-access", refresh_token: "other-refresh", token_type: "Bearer", expires_in: 3600, scope: gmailScopes.join(" ") })
    : json({ sub: "subject-other", email: "other@example.test", email_verified: true }));
  await startGoogleAuthorization({ services: ["gmail"], grants: [{ botId: "bot-1", services: ["gmail"] }], accountId: "account-1" });
  await callback(); await waitForStatus("error");
  assert.match(getGoogleWorkspaceSummary().authorization.error, /same Google account/);
  assert.equal(getGoogleAccount("account-1").subject, "subject-1");
  assert.equal(readGoogleCredential("account-1").refreshToken, "private-refresh-token");
});

test("Parallel Google reads serialize refresh and attach credentials only to allowlisted GET URLs", async () => {
  setup(); seedAccount({ expiresAt: 0 }); let refreshes = 0, reads = 0;
  mockGoogle(async (url, init) => {
    if (url.pathname === "/token") {
      refreshes++;
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(new URLSearchParams(init.body).get("refresh_token"), "private-refresh-token");
      return json({ access_token: "renewed-token", token_type: "Bearer", expires_in: 3600, scope: gmailScopes.join(" ") });
    }
    reads++; assert.equal(init.headers.authorization, "Bearer renewed-token"); assert.equal(init.redirect, "error");
    return json({ messages: [] });
  });
  const url = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
  await Promise.all([googleApiRequest("account-1", url), googleApiRequest("account-1", url)]);
  assert.equal(refreshes, 1); assert.equal(reads, 2);
  for (const denied of ["https://attacker.test/gmail/v1/users/me/messages", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", "http://gmail.googleapis.com/gmail/v1/users/me/messages", "https://www.googleapis.com/drive/v3/files?access_token=bad", "https://gmail.googleapis.com/gmail/v1/users/me/messages?callback=evil"]) await assert.rejects(googleApiRequest("account-1", denied), /not allowed/);
  await assert.rejects(googleApiRequest("account-1", url, { method: "POST" }), /read-only/);
  assert.equal(reads, 2);
});

test("Gmail attachment reads are allowlisted as the one attachments.get GET, nothing around it", async () => {
  setup(); seedAccount(); const paths = [];
  mockGoogle(async url => { paths.push(url.pathname); return json({ size: 4, data: "dGVzdA" }); });
  const response = await googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments/ANGjdJ-long_id");
  assert.deepEqual(await response.json(), { size: 4, data: "dGVzdA" });
  for (const denied of ["https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments", "https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments/a1/delete", "https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/attachments/a1", "https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments/a%2F1"]) await assert.rejects(googleApiRequest("account-1", denied), /not allowed/);
  assert.deepEqual(paths, ["/gmail/v1/users/me/messages/m1/attachments/ANGjdJ-long_id"]);
});

test("Disconnect wins a refresh race, clears encrypted credentials and prevents resurrection", async () => {
  setup(); seedAccount({ expiresAt: 0 }); let finishRefresh;
  mockGoogle(async url => {
    if (url.pathname === "/token") return new Promise(resolve => { finishRefresh = resolve; });
    if (url.pathname === "/revoke") return new Response(null, { status: 200 });
    throw new Error("must-not-read");
  });
  const pending = googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages");
  const rejection = assert.rejects(pending, /disconnected|cancelled/);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(await disconnectGoogleAccount("account-1"), { revoked: true });
  finishRefresh(json({ access_token: "late-token", token_type: "Bearer", expires_in: 3600, scope: gmailScopes.join(" ") }));
  await rejection;
  assert.equal(getGoogleAccount("account-1"), null);
  assert.equal(readGoogleCredential("account-1"), null);
});

test("Revoked refresh tokens mark reconnect; remote failures cannot echo secrets", async () => {
  setup(); seedAccount({ expiresAt: 0 });
  mockGoogle(async () => json({ error: "invalid_grant", error_description: "private-refresh-token" }, 400));
  await assert.rejects(googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages"), error => /Reconnect/.test(error.message) && !error.message.includes("private-refresh"));
  assert.equal(getGoogleAccount("account-1").status, "needs_reauth");
  mockGoogle(async () => { throw new Error("private-refresh-token"); });
  const result = await disconnectGoogleAccount("account-1");
  assert.equal(result.revoked, false); assert.ok(!result.warning.includes("private-refresh"));
  assert.equal(getGoogleAccount("account-1"), null);
});

test("Google service grants and selected calendars are checked again for every call", async () => {
  setup(); seedAccount({ scopes: ["openid", "email", ...GOOGLE_SERVICE_SCOPES.calendar], enabled: ["calendar"] });
  let calls = 0;
  mockGoogle(async () => { calls++; return json({ items: [] }); });
  await googleApiRequest("account-1", "https://www.googleapis.com/calendar/v3/calendars/primary/events");
  await assert.rejects(googleApiRequest("account-1", "https://www.googleapis.com/calendar/v3/calendars/other%40example.test/events"), /not enabled/);
  assert.throws(() => updateGoogleAccountAccess("account-1", { enabledServices: ["gmail"], grants: [] }), /Reconnect/);
  updateGoogleAccountAccess("account-1", { enabledServices: [], grants: [], calendarIds: ["primary"] });
  await assert.rejects(googleApiRequest("account-1", "https://www.googleapis.com/calendar/v3/calendars/primary/events"), /unavailable/);
  assert.equal(calls, 1);
});

test("Google retries an expired bearer once and marks repeated unauthorized responses for reconnection", async () => {
  setup(); seedAccount(); let reads = 0, refreshes = 0;
  mockGoogle(async url => {
    if (url.pathname === "/token") { refreshes++; return json({ access_token: "renewed", token_type: "Bearer", expires_in: 3600, scope: gmailScopes.join(" ") }); }
    reads++; return json({ error: { code: 401 } }, 401);
  });
  const response = await googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages");
  assert.equal(response.status, 401); assert.equal(reads, 2); assert.equal(refreshes, 1);
  assert.equal(getGoogleAccount("account-1").status, "needs_reauth");
});

test("Refresh may omit unchanged scopes without dropping existing service grants", async () => {
  setup(); seedAccount({ expiresAt: 0 });
  mockGoogle(async url => url.pathname === "/token"
    ? json({ access_token: "renewed", token_type: "Bearer", expires_in: 3600 })
    : json({ messages: [] }));
  const response = await googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages");
  assert.deepEqual(await response.json(), { messages: [] });
  assert.deepEqual(getGoogleAccount("account-1").grantedScopes, gmailScopes);
  assert.deepEqual(getGoogleAccount("account-1").enabledServices, ["gmail"]);
});

test("A refreshed token with reduced scopes removes service and bot access before any API read", async () => {
  setup(); seedAccount({ expiresAt: 0 }); let reads = 0;
  mockGoogle(async url => {
    if (url.pathname === "/token") return json({ access_token: "reduced", token_type: "Bearer", expires_in: 3600, scope: "openid email" });
    reads++; return json({ messages: [] });
  });
  await assert.rejects(googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages"), /unavailable/);
  assert.equal(reads, 0);
  assert.deepEqual(getGoogleAccount("account-1").enabledServices, []);
  assert.deepEqual(getGoogleAccount("account-1").grants, [{ botId: "bot-1", services: [] }]);
});

test("Disconnect cancels a Google response still streaming after headers", async () => {
  setup(); seedAccount(); let upstreamSignal;
  mockGoogle(async (url, init) => {
    if (url.pathname === "/revoke") return new Response(null, { status: 200 });
    upstreamSignal = init.signal;
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"messages":['));
      init.signal.addEventListener("abort", () => controller.error(new Error("private-upstream-error")), { once: true });
    } }), { headers: { "content-type": "application/json" } });
  });
  const response = await googleApiRequest("account-1", "https://gmail.googleapis.com/gmail/v1/users/me/messages");
  const pending = assert.rejects(response.text(), error => /cancelled/.test(error.message) && !error.message.includes("private-upstream"));
  await disconnectGoogleAccount("account-1");
  await pending;
  assert.equal(upstreamSignal.aborted, true);
});

test("Oversized authentication responses are stopped before identity lookup or credential writes", async () => {
  setup(); let cancelled = false, chunks = 0;
  mockGoogle(async url => {
    assert.equal(url.pathname, "/token");
    return new Response(new ReadableStream({
      pull(controller) { chunks++; controller.enqueue(new Uint8Array(32_768)); },
      cancel() { cancelled = true; },
    }));
  });
  await startGoogleAuthorization({ services: ["gmail"], grants: [] });
  await callback(); await waitForStatus("error");
  assert.match(getGoogleWorkspaceSummary().authorization.error, /invalid authentication response/);
  assert.equal(cancelled, true); assert.ok(chunks <= 5);
  assert.deepEqual(getGoogleWorkspaceSummary().accounts, []);
});

test("OAuth expiry closes its loopback listener and rejects late callbacks", async () => {
  setup();
  await startGoogleAuthorization({ services: ["gmail"], grants: [] });
  const state = globalThis.__sparkChatGoogleRuntimes.get(":memory:");
  // Exercise the actual expiry callback without leaving a five-minute test.
  state.flow.timer._onTimeout();
  assert.equal(getGoogleWorkspaceSummary().authorization.status, "expired");
  await assert.rejects(callback());
});
