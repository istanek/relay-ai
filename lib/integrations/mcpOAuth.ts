import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { isIP } from "node:net";
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { getSetting, setSetting } from "../storage/db";
import type { SecureStorage } from "../security/secretStore";

/**
 * OAuth 2.1 sign-in for remote MCP servers (the MCP authorization spec): the server's protected-resource metadata
 * (RFC 9728) names its authorization server, whose metadata (RFC 8414) must offer PKCE with S256; Relay registers
 * itself there as a public client (RFC 7591), sends the user's browser to the sign-in page, and receives the code on a
 * one-use loopback listener, as Google sign-in does (lib/integrations/googleWorkspace.ts). The SDK's auth() runs those steps;
 * this module supplies what it keeps and refuses what it must not do.
 *
 * The client registration, tokens and discovered endpoints of a server are one record, encrypted with the operating
 * system's key store through the same bridge as the app's saved keys (lib/security/secretStore.ts) and bound to the exact MCP
 * URL it was made for. Without that store (next dev, a start without it) there is no sign-in: a refresh token is not
 * left as plain text. Tokens never leave this process; Settings sees "signed in" and nothing else.
 *
 * A connection (lib/integrations/mcpServers.ts) only ever refreshes. It never registers a client and never opens a browser: when a
 * refresh token stops working, or the server turns away the tokens it issued, the server shows as needing sign-in again
 * and the user chooses Sign in.
 */

type Saved = { url: string; redirectUri: string; client?: OAuthClientInformationMixed; tokens?: OAuthTokens; discovery?: OAuthDiscoveryState; signedInAt?: number; refusedAt?: number };
export type McpAuthorizationStatus = { status: "pending" | "exchanging" | "connected" | "cancelled" | "expired" | "error"; error?: string };
type Flow = {
  serverId: string; redirectUri: string; state: string; record: Saved;
  verifier?: string; authorizationUrl?: URL; resourceMetadataUrl?: URL; scope?: string;
  server: Server; abort: AbortController; timer?: ReturnType<typeof setTimeout>; onAuthorized: () => Promise<void> | void;
};
type Runtime = { flow?: Flow; results: Map<string, McpAuthorizationStatus>; refreshes: Map<string, Promise<void>> };
const host = globalThis as typeof globalThis & {
  __sparkChatSecureStorage?: SecureStorage; __sparkChatOpenMcpAuthorization?: (url: string) => Promise<void>; __sparkChatMcpOAuth?: Runtime;
};
const runtime = (): Runtime => host.__sparkChatMcpOAuth ??= { results: new Map(), refreshes: new Map() };

const KEY = (id: string) => `mcp_oauth.v1.${id}`;
const AUTH_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const CALLBACK = "/callback";
const NO_STORE = "Sign-in needs the desktop app with the operating system's key store available: the tokens are kept only encrypted.";

class SignInError extends Error {}

function store(): SecureStorage | null {
  const secure = host.__sparkChatSecureStorage;
  try { return secure?.isAvailable() === true ? secure : null; } catch { return null; }
}
function read(id: string, url: string): Saved | null {
  const raw = getSetting(KEY(id)), secure = store();
  if (!raw || !secure) return null;
  try {
    const value = JSON.parse(secure.decrypt(raw)) as Saved;
    // Bound to the address it was made for: an edited URL is another server until it is signed in to.
    return value && typeof value === "object" && value.url === url && typeof value.redirectUri === "string" ? value : null;
  } catch { return null; }
}
function write(id: string, value: Saved): void {
  const secure = store();
  if (!secure) throw new SignInError(NO_STORE);
  let encrypted: string;
  try { encrypted = secure.encrypt(JSON.stringify(value)); } catch { throw new SignInError("The operating system's key store did not save the sign-in."); }
  if (!encrypted) throw new SignInError("The operating system's key store did not save the sign-in.");
  setSetting(KEY(id), encrypted);
}
function update(id: string, url: string, change: (value: Saved) => Saved): void {
  const current = read(id, url);
  if (current) write(id, change(current));
}

function loopback(url: URL): boolean {
  const name = url.hostname.replace(/^\[|\]$/g, "");
  return name === "localhost" || (isIP(name) === 4 && name.startsWith("127.")) || (isIP(name) === 6 && name === "::1");
}
/** HTTPS, or plain HTTP to this machine for a server that is itself on this machine; never credentials in the URL. */
function allowed(value: unknown, serverUrl: string): boolean {
  let url: URL;
  try { url = new URL(String(value)); } catch { return false; }
  if (url.username || url.password) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && loopback(url) && loopback(new URL(serverUrl)));
}

/**
 * Called by auth() with what discovery found, before any client is registered or browser opened. MCP clients must
 * refuse an authorization server that does not advertise PKCE (MCP authorization spec, 2025-11-25).
 */
function checkDiscovery(serverUrl: string, state: OAuthDiscoveryState): void {
  const metadata = state.authorizationServerMetadata;
  if (!metadata) throw new SignInError("This server does not publish OAuth sign-in metadata, so Relay cannot sign in to it. Use a bearer token if the server offers one.");
  if (!metadata.code_challenge_methods_supported?.includes("S256")) throw new SignInError("This server's sign-in does not offer PKCE (S256), which Relay requires. Use a bearer token if the server offers one.");
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint, revocationEndpoint(state)]) {
    if (endpoint !== undefined && !allowed(endpoint, serverUrl)) throw new SignInError("This server's sign-in endpoints are not HTTPS addresses, so Relay will not send credentials to them.");
  }
}

/** RFC 7009's endpoint: in OAuth metadata (RFC 8414), not in the SDK's OpenID Connect type. */
function revocationEndpoint(state: OAuthDiscoveryState | undefined): string | undefined {
  const value = (state?.authorizationServerMetadata as { revocation_endpoint?: unknown } | undefined)?.revocation_endpoint;
  return typeof value === "string" ? value : undefined;
}

function clientMetadata(redirectUri: string): OAuthClientMetadata {
  // A public client: a desktop app cannot keep a secret (RFC 8252), so PKCE is what protects the code.
  return { client_name: "Relay AI", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
}

/**
 * fetch for a server's OAuth and MCP requests: no redirects, as for MCP traffic without OAuth. Requests to other
 * addresses (metadata, registration, tokens) get a timeout; the MCP endpoint's own keep the transport's timing, since a
 * tool call can stream for minutes. Refreshes of one server run one at a time, and one that queued behind another takes
 * the tokens that one obtained: with a rotating refresh token, two requests that both met an expired token would
 * otherwise spend the same refresh token twice and lose the sign-in.
 */
function oauthFetch(id: string, url: string, signal?: AbortSignal): typeof fetch {
  const endpoint = new URL(url).href;
  const send = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const short = new URL(input instanceof Request ? input.url : String(input)).href !== endpoint;
    const signals = [...(short ? [AbortSignal.timeout(REQUEST_TIMEOUT_MS)] : []), ...(signal ? [signal] : []), ...(init?.signal ? [init.signal] : [])];
    return fetch(input, { ...init, redirect: "error", ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) });
  };
  return async (input, init) => {
    const body = init?.body instanceof URLSearchParams ? init.body : null;
    if (body?.get("grant_type") !== "refresh_token") return send(input, init);
    const state = runtime(), ahead = state.refreshes.get(id) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>(resolve => { release = resolve; }), mine = ahead.then(() => done);
    state.refreshes.set(id, mine);
    await ahead;
    try {
      const used = body.get("refresh_token") ?? "", current = read(id, url)?.tokens;
      if (current?.refresh_token && current.refresh_token !== used) return Response.json(current);
      const response = await send(input, init);
      // Saved before the next refresh in line reads them; the SDK saves the same tokens again when it has checked them.
      if (response.ok) {
        try {
          const tokens = await response.clone().json() as OAuthTokens;
          if (typeof tokens?.access_token === "string" && typeof tokens.token_type === "string") update(id, url, value => ({ ...value, tokens: { refresh_token: used, ...tokens } }));
        } catch { /* The SDK reports a malformed answer. */ }
      }
      return response;
    } finally {
      release();
      if (state.refreshes.get(id) === mine) state.refreshes.delete(id);
    }
  };
}

/** Whether the server at this address has a saved sign-in with tokens it has not refused. */
export function mcpOAuthSignedIn(id: string, url: string): boolean { const saved = read(id, url); return Boolean(saved?.tokens?.access_token) && !saved?.refusedAt; }
/**
 * Whether the saved sign-in still holds a refresh token. After a connection was turned away, that means the refresh
 * itself did not complete (no answer, a server error): the SDK forgets the tokens of one the server refused.
 */
export function mcpOAuthRefreshable(id: string, url: string): boolean { return Boolean(read(id, url)?.tokens?.refresh_token); }
/**
 * The server turned the saved sign-in away even after a refresh, or with none to try: only a new sign-in helps, so it no
 * longer counts as signed in and Settings offers Sign in. Its tokens stay, unsent (a connection needs a sign-in first),
 * so that removing the server can still ask for their revocation; the next sign-in replaces them.
 */
export function refuseMcpSignIn(id: string, url: string): void { update(id, url, value => ({ ...value, refusedAt: Date.now() })); }
export function mcpOAuthAuthorization(id: string): McpAuthorizationStatus | null {
  const value = runtime().results.get(id);
  return value ? { ...value } : null;
}
/** Token and client-secret values of signed-in servers, so an error message can never carry one. */
export function mcpOAuthSecrets(servers: { id: string; url: string }[]): string[] {
  return servers.flatMap(server => {
    const saved = read(server.id, server.url);
    return [saved?.tokens?.access_token, saved?.tokens?.refresh_token, saved?.client && "client_secret" in saved.client ? saved.client.client_secret : undefined]
      .filter((value): value is string => typeof value === "string" && value.length >= 4);
  });
}

/** For a connection: tokens and refresh only. No registration (no saveClientInformation) and no browser. */
export function mcpOAuthProvider(id: string, url: string): OAuthClientProvider {
  return {
    // Never undefined: the SDK reads a missing redirect URL as a machine-to-machine client and asks for its own token.
    get redirectUrl() { return read(id, url)?.redirectUri ?? `http://127.0.0.1${CALLBACK}`; },
    get clientMetadata() { return clientMetadata(read(id, url)?.redirectUri ?? `http://127.0.0.1${CALLBACK}`); },
    clientInformation: () => read(id, url)?.client,
    tokens: () => read(id, url)?.tokens,
    saveTokens: tokens => update(id, url, value => ({ ...value, tokens })),
    redirectToAuthorization: () => { /* The caller reports that sign-in is needed; only the user starts one. */ },
    saveCodeVerifier: () => {},
    codeVerifier: () => { throw new SignInError("No sign-in is in progress."); },
    // Tokens belong to the client that obtained them, so forgetting the client forgets them too.
    invalidateCredentials: scope => update(id, url, value => ({ ...value,
      ...(scope === "all" || scope === "client" ? { client: undefined, tokens: undefined } : scope === "tokens" ? { tokens: undefined } : {}),
      ...(scope === "all" || scope === "discovery" ? { discovery: undefined } : {}) })),
    discoveryState: () => read(id, url)?.discovery,
    saveDiscoveryState: state => { checkDiscovery(url, state); update(id, url, value => ({ ...value, discovery: state })); },
  };
}
export const mcpOAuthFetch = (id: string, url: string) => oauthFetch(id, url);

function finish(state: Runtime, flow: Flow, status: McpAuthorizationStatus["status"], error?: string): void {
  clearTimeout(flow.timer);
  flow.abort.abort();
  flow.server.close();
  flow.server.closeAllConnections();
  if (state.flow !== flow) return;
  state.flow = undefined;
  state.results.set(flow.serverId, { status, ...(error ? { error } : {}) });
}
function active(state: Runtime, flow: Flow): void {
  if (state.flow !== flow || flow.abort.signal.aborted) throw new SignInError("Sign-in was cancelled or expired.");
}
function message(error: unknown): string {
  if (error instanceof SignInError) return error.message;
  const text = error instanceof Error ? error.message : String(error);
  if (/dynamic client registration/i.test(text)) return "This server's sign-in does not let apps register themselves (dynamic client registration), so Relay cannot sign in to it yet. Use a bearer token if the server offers one.";
  if (error instanceof TypeError || /fetch failed|timed? ?out|abort/i.test(text)) return "The server's sign-in could not be reached. Check the address and your connection, then try again.";
  return `Sign-in failed: ${text.replace(/[\r\n]+/g, " ").slice(0, 300)}`;
}

/** What the server says when asked without credentials: where its metadata is and which scope it wants (RFC 9728 §5.1). */
async function challenge(serverUrl: string, transport: "http" | "sse", signal: AbortSignal): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  const response = await fetch(serverUrl, transport === "sse"
    ? { headers: { accept: "text/event-stream" }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) }
    : { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Relay AI", version: "0.1.0" } } }) });
  await response.body?.cancel().catch(() => {});
  if (response.status !== 401) return {};
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
  return { ...(resourceMetadataUrl && allowed(resourceMetadataUrl, serverUrl) ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
}

async function listen(server: Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error) => reject(error);
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => { server.removeListener("error", failed); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new SignInError("The sign-in callback could not start.");
  return address.port;
}

/**
 * Starts sign-in for one remote server and opens its sign-in page in the system browser. One sign-in runs at a time;
 * starting another cancels the previous. The saved sign-in, if any, stays in use until the new one completes.
 */
export async function startMcpAuthorization(server: { id: string; name: string; url: string; transport: string }, onAuthorized: () => Promise<void> | void): Promise<{ authorizationUrl: string; status: "pending" }> {
  if (!store() || !host.__sparkChatOpenMcpAuthorization) throw new Error(NO_STORE);
  if (server.transport !== "http" && server.transport !== "sse") throw new Error("OAuth sign-in applies to remote (Streamable HTTP or SSE) servers.");
  if (!allowed(server.url, server.url)) throw new Error("OAuth sign-in needs an HTTPS server address (plain HTTP only for a server on this computer).");
  const state = runtime();
  if (state.flow) finish(state, state.flow, "cancelled");
  const previous = read(server.id, server.url);
  const flow: Flow = { serverId: server.id, redirectUri: "", state: randomBytes(32).toString("base64url"),
    // Discovery is fresh for every sign-in; the client registration is reused when the callback port is the same.
    record: { url: server.url, redirectUri: previous?.redirectUri ?? "", client: previous?.client },
    server: createServer(), abort: new AbortController(), onAuthorized };
  state.flow = flow;
  state.results.set(server.id, { status: "pending" });
  flow.server.requestTimeout = 10_000;
  flow.server.headersTimeout = 10_000;
  flow.server.maxHeadersCount = 30;
  const provider: OAuthClientProvider = {
    get redirectUrl() { return flow.redirectUri; },
    get clientMetadata() { return clientMetadata(flow.redirectUri); },
    state: () => flow.state,
    clientInformation: () => flow.record.redirectUri === flow.redirectUri ? flow.record.client : undefined,
    saveClientInformation: client => { flow.record = { ...flow.record, client, redirectUri: flow.redirectUri }; },
    // A fresh authorization every time the user chooses Sign in, never a silent refresh of the old one.
    tokens: () => undefined,
    saveTokens: tokens => { active(state, flow); flow.record = { ...flow.record, tokens, signedInAt: Date.now() }; write(server.id, flow.record); },
    redirectToAuthorization: url => { flow.authorizationUrl = url; },
    saveCodeVerifier: verifier => { flow.verifier = verifier; },
    codeVerifier: () => { if (!flow.verifier) throw new SignInError("Sign-in was not started."); return flow.verifier; },
    invalidateCredentials: scope => { if (scope === "all" || scope === "client") flow.record = { ...flow.record, client: undefined }; if (scope === "all" || scope === "discovery") flow.record = { ...flow.record, discovery: undefined }; },
    discoveryState: () => flow.record.discovery,
    saveDiscoveryState: discovered => { checkDiscovery(server.url, discovered); flow.record = { ...flow.record, discovery: discovered }; },
  };
  const fetchFn = oauthFetch(server.id, server.url, flow.abort.signal);
  flow.server.on("request", (request, response) => {
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    let url: URL;
    try { url = new URL(request.url ?? "", flow.redirectUri); } catch { response.writeHead(400); response.end("Invalid sign-in response."); return; }
    const supplied = url.searchParams.get("state") ?? "";
    const validState = Buffer.byteLength(supplied) === Buffer.byteLength(flow.state) && timingSafeEqual(Buffer.from(supplied), Buffer.from(flow.state));
    if (request.method !== "GET" || request.headers.host !== new URL(flow.redirectUri).host || url.pathname !== CALLBACK || !validState || url.searchParams.getAll("state").length !== 1
      || state.flow !== flow || state.results.get(server.id)?.status !== "pending") {
      response.writeHead(400); response.end("Invalid or expired sign-in response."); return;
    }
    // RFC 9207: a response that names an issuer must name the one this sign-in went to.
    const issuer = url.searchParams.get("iss"), expected = flow.record.discovery?.authorizationServerMetadata?.issuer;
    if (issuer !== null && expected && issuer !== expected) {
      response.writeHead(400); response.end("Sign-in response came from another server.");
      finish(state, flow, "error", "The sign-in response came from a different authorization server than the one asked. Try again."); return;
    }
    if (url.searchParams.has("error")) {
      response.end(`${server.name} sign-in was not completed. Return to Relay.`);
      const code = url.searchParams.get("error") ?? "";
      finish(state, flow, code === "access_denied" ? "cancelled" : "error", code === "access_denied" ? undefined : `The server declined sign-in${/^[a-z_]{1,64}$/.test(code) ? ` (${code})` : ""}.`);
      return;
    }
    const code = url.searchParams.get("code");
    if (!code || code.length > 8192 || url.searchParams.getAll("code").length !== 1) { response.writeHead(400); response.end("Missing authorization code."); return; }
    state.results.set(server.id, { status: "exchanging" });
    response.end(`${server.name} sign-in received. Return to Relay.`);
    // The one-use callback closes before the code is exchanged.
    flow.server.close();
    flow.server.closeIdleConnections();
    void (async () => {
      const result = await auth(provider, { serverUrl: server.url, authorizationCode: code, resourceMetadataUrl: flow.resourceMetadataUrl, scope: flow.scope, fetchFn });
      if (result !== "AUTHORIZED") throw new SignInError("The server did not issue tokens.");
      active(state, flow);
      await flow.onAuthorized();
    })().then(() => finish(state, flow, "connected"), error => { if (state.flow === flow) finish(state, flow, "error", message(error)); });
  });
  try {
    const port = Number(previous?.redirectUri ? new URL(previous.redirectUri).port : 0);
    // The last port first: a registration names its redirect URI, and many servers match it exactly.
    let bound: number;
    try { bound = await listen(flow.server, port); } catch { if (!port) throw new SignInError("The sign-in callback could not start."); bound = await listen(flow.server, 0); }
    flow.redirectUri = `http://127.0.0.1:${bound}${CALLBACK}`;
    active(state, flow);
    flow.timer = setTimeout(() => finish(state, flow, "expired", "Sign-in expired. Choose Sign in to try again."), AUTH_TIMEOUT_MS);
    flow.timer.unref();
    flow.server.on("error", () => finish(state, flow, "error", "The sign-in callback stopped. Try again."));
    Object.assign(flow, await challenge(server.url, server.transport, flow.abort.signal));
    active(state, flow);
    const result = await auth(provider, { serverUrl: server.url, resourceMetadataUrl: flow.resourceMetadataUrl, scope: flow.scope, fetchFn });
    active(state, flow);
    const authorizationUrl = flow.authorizationUrl;
    if (result !== "REDIRECT" || !authorizationUrl) throw new SignInError("The server did not start a sign-in.");
    if (!allowed(authorizationUrl, server.url)) throw new SignInError("This server's sign-in page is not an HTTPS address, so Relay will not open it.");
    await host.__sparkChatOpenMcpAuthorization(authorizationUrl.toString());
    active(state, flow);
    return { authorizationUrl: authorizationUrl.toString(), status: "pending" };
  } catch (error) {
    const text = message(error);
    if (state.flow === flow) finish(state, flow, "error", text);
    throw new Error(text);
  }
}

export function cancelMcpAuthorization(id?: string): void {
  const state = runtime();
  if (state.flow && (!id || state.flow.serverId === id)) finish(state, state.flow, "cancelled");
}

/**
 * Forgets a server's sign-in on this device, then asks its authorization server to revoke the refresh token
 * (RFC 7009) when it offers that. Removal never waits on, or depends on, the remote answer.
 */
export async function signOutMcp(id: string, url: string): Promise<{ revoked: boolean }> {
  cancelMcpAuthorization(id);
  const saved = read(id, url);
  setSetting(KEY(id), "");
  runtime().results.delete(id);
  const endpoint = revocationEndpoint(saved?.discovery), token = saved?.tokens?.refresh_token ?? saved?.tokens?.access_token;
  if (!endpoint || !token || !saved?.client || !allowed(endpoint, url)) return { revoked: false };
  try {
    const body = new URLSearchParams({ token, token_type_hint: saved.tokens?.refresh_token ? "refresh_token" : "access_token", client_id: saved.client.client_id });
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, redirect: "error", signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel().catch(() => {});
    return { revoked: response.ok };
  } catch { return { revoked: false }; }
}
