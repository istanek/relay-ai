import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb, createConversation, finishRun, getSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { mcpOAuthFetch } from "../lib/integrations/mcpOAuth.ts";
import { cancelMcpSignIn, disconnectMcp, listMcpTools, mcpRequirements, mcpServers, publicMcpServers, removeMcpServer, saveMcpServer, signOutMcpServer, startMcpSignIn } from "../lib/integrations/mcpServers.ts";
import { registerMcpFromAgent } from "../lib/integrations/mcpSetup.ts";

/**
 * A remote MCP server with its own authorization server, both on 127.0.0.1: protected-resource metadata (RFC 9728),
 * authorization-server metadata (RFC 8414), dynamic registration (RFC 7591), an /authorize the test drives as the
 * browser would, PKCE-checked code exchange, rotating refresh tokens and revocation (RFC 7009).
 */
const initial = { ...process.env }, cleanups = [];
let opened = [];
afterEach(async () => {
  cancelMcpSignIn(); await disconnectMcp(); closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpOpening", "sparkMcpErrors", "sparkMcpGenerations", "sparkMcpControllers", "__sparkChatSecureStorage", "__sparkChatOpenMcpAuthorization", "__sparkChatMcpOAuth"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
  opened = [];
});

function setup({ vault = true } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", SPARK_MCP_HIDDEN: "*" });
  const secrets = new Map();
  if (vault) globalThis.__sparkChatSecureStorage = {
    isAvailable: () => true,
    encrypt(value) { const id = `encrypted:${randomUUID()}`; secrets.set(id, value); return id; },
    decrypt(id) { if (!secrets.has(id)) throw new Error("vault-private-error"); return secrets.get(id); },
  };
  globalThis.__sparkChatOpenMcpAuthorization = async url => { opened.push(new URL(url)); };
  return temp.path;
}

const metadata = base => ({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, revocation_endpoint: `${base}/revoke`,
  response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });

async function mockServer({ metadata: describe = metadata } = {}) {
  // refuse: the MCP endpoint turns every token away while the authorization server keeps issuing them.
  // tokenDown: the token endpoint answers with a server error, as during an outage.
  const state = { registrations: [], codes: new Map(), access: new Set(), refresh: new Set(), tokenRequests: [], revocations: [], mcp: [], methods: [], authorizations: [], refuse: false, tokenDown: false, counter: 0 };
  let base = "";
  const server = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8"), url = new URL(request.url, base);
    const json = (value, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
    if (url.pathname !== "/mcp") state.authorizations.push(request.headers.authorization ?? null);
    if (url.pathname === "/mcp") {
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
      state.mcp.push(token ?? null);
      if (!token || !state.access.has(token) || state.refuse) { response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="tools:read"` }); response.end(); return; }
      if (request.method !== "POST") { response.writeHead(405); response.end(); return; }
      const message = JSON.parse(body);
      state.methods.push(message.method);
      if (message.id === undefined) { response.writeHead(202); response.end(); return; }
      return json({ jsonrpc: "2.0", id: message.id, result: message.method === "initialize" ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "oauth-fixture", version: "1" } }
        : message.method === "tools/list" ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] } : {} });
    }
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["tools:read"] });
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(describe(base));
    if (url.pathname === "/register") { const client = { ...JSON.parse(body), client_id: `client-${++state.counter}` }; state.registrations.push(client); return json(client, 201); }
    if (url.pathname === "/authorize") {
      const code = `code-${++state.counter}`; state.codes.set(code, Object.fromEntries(url.searchParams));
      const target = new URL(url.searchParams.get("redirect_uri"));
      target.searchParams.set("code", code); target.searchParams.set("state", url.searchParams.get("state")); target.searchParams.set("iss", base);
      response.writeHead(302, { location: target.toString() }); response.end(); return;
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body); state.tokenRequests.push(Object.fromEntries(form));
      if (state.tokenDown) { response.writeHead(503); response.end(); return; }
      if (form.get("grant_type") === "authorization_code") {
        const issued = state.codes.get(form.get("code")); state.codes.delete(form.get("code"));
        const verified = issued && createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === issued.code_challenge;
        if (!verified || form.get("redirect_uri") !== issued.redirect_uri || form.get("client_id") !== issued.client_id) return json({ error: "invalid_grant" }, 400);
      } else if (form.get("grant_type") === "refresh_token") {
        if (!state.refresh.delete(form.get("refresh_token"))) return json({ error: "invalid_grant" }, 400);
      } else return json({ error: "unsupported_grant_type" }, 400);
      const n = ++state.counter, tokens = { access_token: `access-${n}`, token_type: "Bearer", expires_in: 3600, refresh_token: `refresh-${n}`, scope: "tools:read" };
      state.access.add(tokens.access_token); state.refresh.add(tokens.refresh_token);
      return json(tokens);
    }
    if (url.pathname === "/revoke") { state.revocations.push(Object.fromEntries(new URLSearchParams(body))); response.writeHead(200); response.end(); return; }
    response.writeHead(404); response.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  cleanups.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { base, state, url: `${base}/mcp` };
}

const remote = url => ({ id: "remote", name: "Remote", enabled: true, transport: "http", url, args: [], authentication: "oauth" });
const status = () => publicMcpServers().find(server => server.id === "remote");
async function waitFor(expected) {
  for (let i = 0; i < 200; i++) { if (status().authorization?.status === expected) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(status().authorization?.status, expected, status().authorization?.error);
}
/** The user's browser: the authorization server answers with a redirect to the loopback callback, which is followed. */
async function browse(authorizationUrl, change = target => target) {
  const response = await fetch(authorizationUrl, { redirect: "manual" });
  return fetch(change(new URL(response.headers.get("location"))));
}
async function signIn(mock) {
  if (!mcpServers().some(server => server.id === "remote")) await saveMcpServer(remote(mock.url), true);
  const started = await startMcpSignIn("remote");
  const callback = await browse(started.authorizationUrl);
  assert.equal(callback.status, 200); await callback.text();
  await waitFor("connected");
  return started;
}

test("OAuth sign-in discovers, registers, uses PKCE on a loopback callback, keeps tokens encrypted and connects", async () => {
  setup(); const mock = await mockServer();
  await saveMcpServer(remote(mock.url), true);
  assert.equal(status().status, "needs_oauth"); assert.equal(status().oauth, true); assert.equal(status().oauthSignedIn, false);
  await assert.rejects(listMcpTools("remote"), /Remote needs you to sign in: Settings → Accounts and MCP → MCP servers → Remote → Sign in/);
  assert.equal(mock.state.mcp.length, 0, "no connection is attempted before sign-in");

  const started = await startMcpSignIn("remote"), authorize = new URL(started.authorizationUrl);
  assert.equal(opened.length, 1); assert.equal(opened[0].href, started.authorizationUrl);
  assert.equal(authorize.origin + authorize.pathname, `${mock.base}/authorize`);
  const redirect = new URL(authorize.searchParams.get("redirect_uri"));
  assert.equal(redirect.hostname, "127.0.0.1"); assert.equal(redirect.pathname, "/callback");
  assert.equal(authorize.searchParams.get("response_type"), "code"); assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.match(authorize.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/); assert.ok(authorize.searchParams.get("state").length >= 32);
  // The scope the server asked for in its 401 challenge, and the MCP endpoint as the resource (RFC 8707).
  assert.equal(authorize.searchParams.get("scope"), "tools:read"); assert.equal(authorize.searchParams.get("resource"), mock.url);
  assert.equal(mock.state.registrations.length, 1);
  assert.deepEqual(mock.state.registrations[0].redirect_uris, [redirect.href]); assert.equal(mock.state.registrations[0].token_endpoint_auth_method, "none");
  assert.equal(authorize.searchParams.get("client_id"), mock.state.registrations[0].client_id);
  assert.equal(status().authorization.status, "pending"); assert.equal(status().oauthSignedIn, false);

  const callback = await browse(started.authorizationUrl);
  assert.equal(callback.status, 200); assert.match(await callback.text(), /sign-in received/);
  await waitFor("connected");
  assert.equal(mock.state.tokenRequests[0].grant_type, "authorization_code"); assert.equal(mock.state.tokenRequests[0].resource, mock.url);
  assert.equal(status().oauthSignedIn, true); assert.equal(status().oauth, false); assert.equal(status().status, "disconnected");
  assert.match(getSetting("mcp_oauth.v1.remote"), /^encrypted:/);
  assert.doesNotMatch(JSON.stringify([publicMcpServers(), mcpServers(), process.env.SPARK_MCP_SERVERS]), /access-|refresh-|code-/);

  const tools = await listMcpTools("remote");
  assert.deepEqual(tools.map(tool => tool.name), ["echo"]); assert.equal(status().status, "connected");
  assert.equal(mock.state.mcp.at(-1), "access-3", "MCP requests carry the access token the exchange returned");
});

test("A connection refreshes on 401 once, even for concurrent requests, and a refused refresh asks the user to sign in again", async () => {
  setup(); const mock = await mockServer(); await signIn(mock);
  await listMcpTools("remote"); await disconnectMcp();
  mock.state.access.clear();
  await listMcpTools("remote");
  const refreshes = () => mock.state.tokenRequests.filter(request => request.grant_type === "refresh_token");
  assert.equal(refreshes().length, 1); assert.equal(refreshes()[0].refresh_token, "refresh-3");
  assert.equal(mock.state.mcp.at(-1), "access-4");

  // Two requests that met the same expired token: the refresh token is spent once, and both get the new tokens.
  const fetchFn = mcpOAuthFetch("remote", mock.url), request = () => fetchFn(`${mock.base}/token`, { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "refresh-4", client_id: "client-1" }) });
  const answers = await Promise.all([request(), request()]).then(responses => Promise.all(responses.map(response => response.json())));
  assert.equal(refreshes().length, 2); assert.equal(answers[0].access_token, "access-5"); assert.equal(answers[1].access_token, "access-5");

  // The authorization server revokes everything: no browser opens, no client registers, and Settings asks for a sign-in.
  await disconnectMcp(); mock.state.access.clear(); mock.state.refresh.clear();
  const registrations = mock.state.registrations.length;
  await assert.rejects(listMcpTools("remote"), /Remote did not accept the saved sign-in\. Sign in again: Settings → Accounts and MCP → MCP servers → Remote → Sign in/);
  assert.equal(opened.length, 1); assert.equal(mock.state.registrations.length, registrations);
  assert.equal(status().status, "needs_oauth"); assert.equal(status().oauthSignedIn, false); assert.equal(status().authorization, null);
});

test("A sign-in the server turns away even after a refresh asks for Sign in; a refresh that got no answer keeps it", async () => {
  setup(); const mock = await mockServer(); await signIn(mock);
  // The authorization server is down: the saved sign-in may work on the next try, so it stays and the message says so.
  mock.state.access.clear(); mock.state.tokenDown = true;
  await assert.rejects(listMcpTools("remote"), /Remote could not renew the saved sign-in: its sign-in server did not answer\. Try again later/);
  assert.equal(status().status, "error"); assert.equal(status().oauthSignedIn, true);
  mock.state.tokenDown = false;
  assert.deepEqual((await listMcpTools("remote")).map(tool => tool.name), ["echo"]);

  // The server turns away even the tokens a refresh just issued, here on a session already open: the message says Sign
  // in again, and Settings offers Sign in (not only Sign out) because the sign-in no longer counts.
  mock.state.refuse = true;
  await assert.rejects(listMcpTools("remote"), /Remote did not accept the saved sign-in\. Sign in again: Settings → Accounts and MCP → MCP servers → Remote → Sign in/);
  assert.equal(status().status, "needs_oauth"); assert.equal(status().oauthSignedIn, false); assert.equal(status().oauth, true);
  const requests = mock.state.mcp.length;
  await assert.rejects(listMcpTools("remote"), /Remote needs you to sign in/); assert.equal(mock.state.mcp.length, requests, "a refused sign-in is not sent again");

  // A new sign-in replaces it; the same refusal on connecting ends the same way.
  mock.state.refuse = false; await signIn(mock);
  assert.equal(status().oauthSignedIn, true); assert.deepEqual((await listMcpTools("remote")).map(tool => tool.name), ["echo"]);
  await disconnectMcp(); mock.state.refuse = true;
  await assert.rejects(listMcpTools("remote"), /Remote did not accept the saved sign-in\. Sign in again/);
  assert.equal(status().status, "needs_oauth"); assert.equal(status().oauthSignedIn, false);
  // Its tokens were kept unsent so that removal can still ask for their revocation.
  await removeMcpServer("remote");
  assert.equal(mock.state.revocations.length, 1); assert.equal(getSetting("mcp_oauth.v1.remote"), "");
});

test("A bearer token saved before switching to OAuth is never sent, to the server or to its authorization server", async () => {
  setup(); const mock = await mockServer();
  await saveMcpServer({ ...remote(mock.url), authentication: "bearer", token: "stale-bearer-token" }, true);
  await saveMcpServer(remote(mock.url));
  assert.equal(status().tokenConfigured, true, "switching to OAuth keeps the saved token, as any edit does");
  await signIn(mock);
  assert.deepEqual((await listMcpTools("remote")).map(tool => tool.name), ["echo"]);
  assert.equal(mock.state.mcp.at(-1), "access-3");
  // An expired access token: this time the connection itself refreshes at the authorization server.
  await disconnectMcp(); mock.state.access.clear();
  assert.deepEqual((await listMcpTools("remote")).map(tool => tool.name), ["echo"]);
  assert.equal(mock.state.mcp.at(-1), "access-4"); assert.equal(mock.state.tokenRequests.at(-1).grant_type, "refresh_token");
  assert.ok(!mock.state.mcp.includes("stale-bearer-token"));
  assert.ok(!mock.state.authorizations.some(value => value?.includes("stale-bearer-token")), "nothing at the authorization server sees the bearer token");
});

test("A sign-in that completes while an agent runs keeps the session the agent uses until no agent runs", async () => {
  const workspace = setup(), mock = await mockServer(); await signIn(mock);
  await listMcpTools("remote"); assert.equal(status().status, "connected");
  const initializations = () => mock.state.methods.filter(method => method === "initialize").length;
  // Settings starts the sign-in with no agent running; the user approves it in the browser after one started.
  const started = await startMcpSignIn("remote");
  const run = beginRun(createConversation("Agent at work").id, workspace, "test", "test-model");
  // Only the timer: the database is this test's own and already closed by then.
  cleanups.push(() => run.dispose());
  const callback = await browse(started.authorizationUrl);
  assert.equal(callback.status, 200); await callback.text();
  await waitFor("connected");
  assert.equal(status().status, "connected", "the running agent's session stays open");
  const before = initializations();
  await listMcpTools("remote");
  assert.equal(initializations(), before, "the agent keeps its session"); assert.equal(mock.state.mcp.at(-1), "access-5", "with the new sign-in's tokens");
  finishRun(run.run.id, "completed");
  await listMcpTools("remote");
  assert.equal(initializations(), before + 1, "replaced by the first connection with no agent running");
});

test("Sign-in refuses servers without PKCE, HTTPS endpoints or dynamic registration before any browser opens", async () => {
  setup();
  for (const [change, expected] of [
    [value => ({ ...value, code_challenge_methods_supported: undefined }), /does not offer PKCE \(S256\)/],
    [value => ({ ...value, code_challenge_methods_supported: ["plain"] }), /does not offer PKCE \(S256\)/],
    [value => ({ ...value, token_endpoint: "http://192.0.2.10/token" }), /not HTTPS addresses/],
    [value => ({ ...value, registration_endpoint: undefined }), /does not let apps register themselves/],
  ]) {
    const mock = await mockServer({ metadata: base => change(metadata(base)) });
    await saveMcpServer(remote(mock.url));
    await assert.rejects(startMcpSignIn("remote"), expected);
    assert.equal(opened.length, 0); assert.equal(mock.state.registrations.length, 0);
    assert.equal(status().authorization.status, "error"); assert.match(status().authorization.error, expected);
  }
  // A remote address over plain HTTP is refused before any request.
  await saveMcpServer(remote("http://example.invalid/mcp"));
  await assert.rejects(startMcpSignIn("remote"), /needs an HTTPS server address/);
  await saveMcpServer({ ...remote("https://example.invalid/mcp"), authentication: "bearer" });
  await assert.rejects(startMcpSignIn("remote"), /not set to OAuth sign-in/);
});

test("Sign-in needs the encrypted store; the callback rejects a forged state, another issuer and a declined consent", async () => {
  setup({ vault: false }); const plain = await mockServer();
  await saveMcpServer(remote(plain.url), true);
  await assert.rejects(startMcpSignIn("remote"), /operating system's key store/); assert.equal(plain.state.registrations.length, 0);
  closeDb();

  setup(); const mock = await mockServer();
  await saveMcpServer(remote(mock.url), true);
  let started = await startMcpSignIn("remote");
  const forged = await browse(started.authorizationUrl, target => { target.searchParams.set("state", "forged"); return target; });
  assert.equal(forged.status, 400); await forged.text(); assert.equal(status().authorization.status, "pending");
  const mixed = await browse(started.authorizationUrl, target => { target.searchParams.set("iss", "https://attacker.example"); return target; });
  assert.equal(mixed.status, 400); await mixed.text();
  assert.equal(status().authorization.status, "error"); assert.match(status().authorization.error, /different authorization server/);
  assert.equal(mock.state.tokenRequests.length, 0, "no code is exchanged from a mixed-up response");

  started = await startMcpSignIn("remote");
  const denied = await browse(started.authorizationUrl, target => { const url = new URL(target.origin + target.pathname); url.searchParams.set("state", target.searchParams.get("state")); url.searchParams.set("error", "access_denied"); return url; });
  assert.equal(denied.status, 200); await denied.text();
  assert.equal(status().authorization.status, "cancelled"); assert.equal(status().oauthSignedIn, false);
});

test("Signing in again keeps the current sign-in until it completes and reuses the client registered for that callback", async () => {
  setup(); const mock = await mockServer(); const first = await signIn(mock);
  const again = await startMcpSignIn("remote");
  const redirect = value => new URL(value).searchParams.get("redirect_uri"), client = value => new URL(value).searchParams.get("client_id");
  assert.equal(redirect(again.authorizationUrl), redirect(first.authorizationUrl)); assert.equal(client(again.authorizationUrl), client(first.authorizationUrl));
  assert.equal(mock.state.registrations.length, 1, "no second registration for the same callback port");
  assert.equal(status().oauthSignedIn, true, "the saved sign-in stays in use while the new one is pending");
  assert.deepEqual((await listMcpTools("remote")).map(tool => tool.name), ["echo"]);
  cancelMcpSignIn("remote");
  assert.equal(status().authorization.status, "cancelled"); assert.equal(status().oauthSignedIn, true);
});

test("Editing the address, signing out or removing the server forgets the sign-in and asks the server to revoke it", async () => {
  setup(); const mock = await mockServer(); await signIn(mock);
  assert.equal(mcpRequirements(mcpServers()[0]).oauth, false);
  await saveMcpServer({ ...remote(`${mock.base}/other`), name: "Remote" });
  assert.equal(getSetting("mcp_oauth.v1.remote"), ""); assert.equal(status().status, "needs_oauth");
  assert.deepEqual(mock.state.revocations, [{ token: "refresh-3", token_type_hint: "refresh_token", client_id: "client-1" }]);

  await saveMcpServer(remote(mock.url)); await signIn(mock);
  const result = await signOutMcpServer("remote");
  assert.equal(result.revoked, true); assert.equal(status().oauthSignedIn, false); assert.equal(mock.state.revocations.length, 2);

  await signIn(mock); await removeMcpServer("remote");
  assert.equal(getSetting("mcp_oauth.v1.remote"), ""); assert.equal(mock.state.revocations.length, 3);
});

test("An agent registering an OAuth server is told the user signs in from Settings, not in chat", async () => {
  setup(); const mock = await mockServer();
  const result = await registerMcpFromAgent({ id: "remote", name: "Remote", transport: "http", url: mock.url, authentication: "oauth" }, process.cwd());
  assert.equal(result.connected, false); assert.equal(result.server.status, "needs_oauth");
  assert.match(result.next, /choose Sign in at Settings → Accounts and MCP → MCP servers → Remote/); assert.match(result.next, /Do not ask for tokens/);
  assert.equal(mock.state.mcp.length, 0); assert.equal(opened.length, 0);
});
