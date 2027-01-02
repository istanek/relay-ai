import { settingsDigest, requireSettingsRevision } from "../storage/settingsConcurrency";
import { taskTransaction } from "../storage/taskSchema";
import { googleLabels, googlePrerequisites, googleProduct } from "./googleWorkspaceTypes";
import { driveMetadataUrl, driveReceipt, driveRecordKey, driveUpload, type DriveChange } from "./googleDriveWrite";
import { assertOperationMayCommit, settledOperationFailure } from "../tools/operationEffects";
import { googleReceipt, recheckTarget, type GoogleChange } from "./googleChanges";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { db, dbPath, getSetting, setSetting } from "../storage/db";
import { deleteGoogleCredential, googleSecureStorageAvailable, hasGoogleCredential, readGoogleCredential, writeGoogleCredential } from "./googleCredentialStore";
import { GOOGLE_SERVICE_SCOPES, type GoogleAccount, type GoogleAccountAccess, type GoogleAuthorizationRequest, type GoogleAuthorizationStatus, type GoogleGrant, type GoogleService, type GoogleWorkspaceSummary } from "./googleWorkspaceTypes";

const SETTINGS_KEY = "google_workspace.v1";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
const AUTH_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const SERVICES = Object.keys(GOOGLE_SERVICE_SCOPES);

type Settings = { clientId: string; accounts: GoogleAccount[] };
type Credentials = { accessToken: string; refreshToken: string; expiresAt: number };
type Flow = {
  public: GoogleAuthorizationStatus;
  state: string;
  verifier: string;
  clientId: string;
  clientSecret: string;
  accountId?: string;
  accessRevision: string;
  services: GoogleService[];
  grants: GoogleGrant[];
  server: Server;
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
};
type Runtime = {
  flow?: Flow;
  authorization: GoogleAuthorizationStatus | null;
  generations: Map<string, number>;
  refreshes: Map<string, Promise<Credentials>>;
  requests: Map<string, Set<AbortController>>;
  revoking: boolean;
};
const host = globalThis as unknown as {
  __sparkChatGoogleRuntimes?: Map<string, Runtime>;
  __sparkChatOpenGoogleAuthorization?: (url: string) => Promise<void>;
  __sparkChatStopGoogle?: () => Promise<void>;
};

function runtime(): Runtime {
  const runtimes = host.__sparkChatGoogleRuntimes ??= new Map();
  const key = dbPath();
  let value = runtimes.get(key);
  if (!value) {
    value = { authorization: null, generations: new Map(), refreshes: new Map(), requests: new Map(), revoking: false };
    runtimes.set(key, value);
  }
  host.__sparkChatStopGoogle = async () => {
    for (const state of runtimes.values()) {
      if (state.flow) finishFlow(state, state.flow, "cancelled");
      for (const controllers of state.requests.values()) for (const controller of controllers) controller.abort();
    }
  };
  return value;
}

function settings(): Settings {
  const raw = getSetting(SETTINGS_KEY);
  if (!raw) return { clientId: "", accounts: [] };
  try {
    const value = JSON.parse(raw) as Settings;
    if (typeof value.clientId !== "string" || !Array.isArray(value.accounts)) throw new Error();
    return value;
  } catch { throw new Error("Google Workspace settings could not be read."); }
}

function saveSettings(value: Settings): void { setSetting(SETTINGS_KEY, JSON.stringify(value)); }

function services(value: unknown): GoogleService[] {
  if (!Array.isArray(value) || value.some(item => !SERVICES.includes(item))) throw new Error("Choose valid Google Workspace services.");
  if (value.includes("driveWrite") && !value.includes("drive")) throw new Error("Drive write access requires Drive & Docs access.");
  for (const service of value) {
    if (googlePrerequisites(service).some(item => !value.includes(item))) {
      throw new Error("Enable the required " + googleLabels[googleProduct(service)] + " access first.");
    }
  }
  return [...new Set(value)] as GoogleService[];
}

function grants(value: unknown): GoogleGrant[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error("Choose valid agent access for Google Workspace.");
  const ids = new Set<string>();
  return value.map(item => {
    if (!item || typeof item.botId !== "string" || !item.botId.trim() || item.botId.length > 200 || ids.has(item.botId)) throw new Error("Choose valid agent access for Google Workspace.");
    ids.add(item.botId);
    return { botId: item.botId, services: services(item.services) };
  });
}

function calendarIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 100 || value.some(id => typeof id !== "string" || !id.trim() || id.length > 1024 || /[\u0000-\u001f]/.test(id))) throw new Error("Choose at least one valid calendar.");
  return [...new Set(value)] as string[];
}

function scopeGranted(account: GoogleAccount, service: GoogleService): boolean {
  return GOOGLE_SERVICE_SCOPES[service].every(scope => account.grantedScopes.includes(scope));
}

/** Access changes invalidate editors; ordinary token refresh/status timestamps do not. */
export function googleAccessRevision(): string {
  const value = settings();
  return settingsDigest({ clientId: value.clientId, clientCredential: getSetting(`${SETTINGS_KEY}.credential.client`),
    accounts: value.accounts.map(({ id, subject, grantedScopes, enabledServices, grants, calendarIds }) => ({ id, subject, grantedScopes, enabledServices, grants, calendarIds })) });
}

export function getGoogleWorkspaceSummary(): GoogleWorkspaceSummary {
  const value = settings();
  return {
    revision: googleAccessRevision(),
    configuration: { clientId: value.clientId, clientSecretConfigured: hasGoogleCredential("client"), secureStorageAvailable: googleSecureStorageAvailable() },
    accounts: value.accounts,
    authorization: runtime().authorization ? { ...runtime().authorization! } : null,
  };
}

export function getGoogleAccount(id: string): GoogleAccount | null { return settings().accounts.find(account => account.id === id) ?? null; }

export function saveGoogleOAuthClient(input: { clientId: string; clientSecret?: string; removeClientSecret?: boolean }): GoogleWorkspaceSummary {
  if (!input || typeof input.clientId !== "string" || !/^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/.test(input.clientId.trim())) throw new Error("Enter a Google OAuth client ID for a Desktop app.");
  if (input.clientSecret !== undefined && (typeof input.clientSecret !== "string" || input.clientSecret.length > 4096)) throw new Error("Enter a valid OAuth client secret.");
  const value = settings(), state = runtime(), clientId = input.clientId.trim();
  if (state.flow || state.revoking) throw new Error("Finish or cancel the current Google account operation first.");
  if (value.accounts.length && (clientId !== value.clientId || input.clientSecret?.trim() || input.removeClientSecret)) throw new Error("Disconnect the Google account before changing OAuth client credentials.");
  taskTransaction(db(), () => {
    if (input.clientSecret?.trim()) writeGoogleCredential("client", { secret: input.clientSecret.trim() });
    else if (input.removeClientSecret || clientId !== value.clientId) deleteGoogleCredential("client");
    saveSettings({ ...value, clientId });
  });
  return getGoogleWorkspaceSummary();
}

export function updateGoogleAccountAccess(id: string, input: GoogleAccountAccess): GoogleAccount {
  const value = settings(), account = value.accounts.find(item => item.id === id);
  if (!account) throw new Error("Google account is disconnected.");
  if (runtime().flow) throw new Error("Finish or cancel Google sign-in before changing account access.");
  const enabled = services(input?.enabledServices), selectedGrants = grants(input?.grants);
  if (enabled.some(service => !scopeGranted(account, service))) throw new Error("Reconnect Google to grant the additional services first.");
  if (selectedGrants.some(grant => grant.services.some(service => !enabled.includes(service)))) throw new Error("Agent access must use enabled services.");
  const updated = { ...account, enabledServices: enabled, grants: selectedGrants, calendarIds: input.calendarIds === undefined ? account.calendarIds : calendarIds(input.calendarIds), updatedAt: Date.now() };
  value.accounts = value.accounts.map(item => item.id === id ? updated : item);
  saveSettings(value);
  // Stop requests started under the previous grant configuration.
  for (const controller of runtime().requests.get(id) ?? []) controller.abort();
  return updated;
}

function finishFlow(state: Runtime, flow: Flow, status: GoogleAuthorizationStatus["status"], error?: string): void {
  clearTimeout(flow.timer);
  flow.abort.abort();
  flow.server.close();
  flow.server.closeAllConnections();
  if (state.flow !== flow) return;
  flow.public = { id: flow.public.id, status, ...(error ? { error } : {}) };
  state.authorization = flow.public;
  state.flow = undefined;
}

export async function cancelGoogleAuthorization(): Promise<void> {
  const state = runtime();
  if (state.flow) finishFlow(state, state.flow, "cancelled");
}

async function jsonResponse(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Google returned an invalid authentication response.");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65_536) throw new Error();
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw new Error("Google returned an invalid authentication response.");
  } finally { reader.releaseLock(); }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch { throw new Error("Google returned an invalid authentication response."); }
}

async function tokenRequest(body: URLSearchParams, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(TOKEN_ENDPOINT, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(signal ? [signal] : [])]) });
  } catch { throw new Error("Google sign-in could not be reached. Check your connection and try again."); }
  const data = await jsonResponse(response);
  if (!response.ok) {
    if (data.error === "invalid_grant") throw new Error("Google authorization expired or was revoked. Reconnect your account.");
    if (data.error === "invalid_client") throw new Error("Google rejected the OAuth client. Check the Desktop client ID and secret.");
    throw new Error("Google did not complete authorization. Check the OAuth configuration and try again.");
  }
  return data;
}

function tokens(data: Record<string, unknown>, existingRefresh = ""): Credentials {
  if (typeof data.access_token !== "string" || !data.access_token || data.access_token.length > 8192 || typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer" || typeof data.expires_in !== "number" || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw new Error("Google returned an invalid authentication response.");
  const refreshToken = typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : existingRefresh;
  if (!refreshToken || refreshToken.length > 8192) throw new Error("Google did not provide offline access. Reconnect and approve account access.");
  return { accessToken: data.access_token, refreshToken, expiresAt: Date.now() + Math.min(data.expires_in, 86400) * 1000 };
}

function grantedScopes(data: Record<string, unknown>): string[] {
  if (typeof data.scope !== "string" || !data.scope.trim() || data.scope.length > 16384) throw new Error("Google did not confirm the permissions granted. Reconnect your account.");
  return [...new Set(data.scope.trim().split(/\s+/))];
}

function activeFlow(state: Runtime, flow: Flow): void {
  if (state.flow !== flow || flow.abort.signal.aborted) throw new Error("Google sign-in was cancelled or expired.");
}

async function exchangeCode(state: Runtime, flow: Flow, code: string, redirectUri: string): Promise<void> {
  const body = new URLSearchParams({ client_id: flow.clientId, code, code_verifier: flow.verifier, redirect_uri: redirectUri, grant_type: "authorization_code" });
  if (flow.clientSecret) body.set("client_secret", flow.clientSecret);
  const data = await tokenRequest(body, flow.abort.signal);
  activeFlow(state, flow);
  const scopes = grantedScopes(data);
  if (typeof data.access_token !== "string") throw new Error("Google returned an invalid authentication response.");
  let identity: Record<string, unknown>;
  try {
    const response = await fetch(USERINFO_ENDPOINT, { headers: { authorization: `Bearer ${data.access_token}` }, redirect: "error", signal: AbortSignal.any([flow.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
    if (!response.ok) throw new Error();
    identity = await jsonResponse(response);
  } catch { throw new Error("Google account identity could not be verified. Reconnect and allow email identity access."); }
  activeFlow(state, flow);
  if (typeof identity.sub !== "string" || !identity.sub || identity.sub.length > 255 || typeof identity.email !== "string" || !identity.email || identity.email.length > 320 || identity.email_verified !== true) throw new Error("Google account identity could not be verified.");
  const value = settings(), previous = flow.accountId ? value.accounts.find(account => account.id === flow.accountId) : undefined;
  if (flow.accountId && (!previous || previous.subject !== identity.sub)) throw new Error("Sign in with the same Google account. Disconnect it first to connect a different account.");
  if (!flow.accountId && value.accounts.length) throw new Error("Disconnect the current Google account before connecting another.");
  const id = previous?.id ?? randomUUID();
  const oldCredentials = previous ? readGoogleCredential<Credentials>(id) : null;
  const credentials = tokens(data, oldCredentials?.refreshToken);
  const enabled = flow.services.filter(service => GOOGLE_SERVICE_SCOPES[service].every(scope => scopes.includes(scope)));
  const account: GoogleAccount = {
    id, subject: identity.sub, email: identity.email, grantedScopes: scopes, enabledServices: enabled,
    grants: flow.grants.map(grant => ({ botId: grant.botId, services: grant.services.filter(service => enabled.includes(service)) })),
    calendarIds: previous?.calendarIds ?? ["primary"], status: "connected", connectedAt: previous?.connectedAt ?? Date.now(), updatedAt: Date.now(),
  };
  activeFlow(state, flow);
  // Synchronous encrypted writes and metadata commit cannot race a disconnect.
  taskTransaction(db(), () => {
    requireSettingsRevision(flow.accessRevision, googleAccessRevision());
    writeGoogleCredential(id, credentials);
    saveSettings({ ...value, accounts: [account] });
  });
  state.generations.set(id, (state.generations.get(id) ?? 0) + 1);
  for (const controller of state.requests.get(id) ?? []) controller.abort();
}

export async function startGoogleAuthorization(input: GoogleAuthorizationRequest): Promise<{ id: string; authorizationUrl: string; status: "pending" }> {
  if (!googleSecureStorageAvailable() || !host.__sparkChatOpenGoogleAuthorization) throw new Error("Open the desktop app with OS secure storage available to connect Google Workspace.");
  const value = settings(), state = runtime();
  if (!value.clientId) throw new Error("Configure a Google OAuth Desktop client first.");
  if (state.revoking) throw new Error("Wait for the Google account disconnect to finish.");
  if (state.flow) throw new Error("Finish or cancel the current Google sign-in first.");
  const selectedServices = services(input?.services), selectedGrants = grants(input?.grants);
  if (!selectedServices.length) throw new Error("Choose at least one Google Workspace service.");
  if (selectedGrants.some(grant => grant.services.some(service => !selectedServices.includes(service)))) throw new Error("Agent access must use the selected services.");
  const previous = input.accountId ? value.accounts.find(account => account.id === input.accountId) : undefined;
  if (input.accountId && !previous) throw new Error("Google account is disconnected.");
  if (!input.accountId && value.accounts.length) throw new Error("Disconnect the current Google account before connecting another.");
  const clientSecret = readGoogleCredential<{ secret: string }>("client")?.secret ?? "";
  const flow: Flow = {
    public: { id: randomUUID(), status: "pending" }, state: randomBytes(32).toString("base64url"), verifier: randomBytes(48).toString("base64url"),
    accessRevision: googleAccessRevision(), clientId: value.clientId, clientSecret, accountId: input.accountId, services: selectedServices, grants: selectedGrants, server: createServer(), abort: new AbortController(),
  };
  state.flow = flow;
  state.authorization = flow.public;
  flow.server.requestTimeout = 10_000;
  flow.server.headersTimeout = 10_000;
  flow.server.maxHeadersCount = 30;
  let redirectUri = "";
  flow.server.on("request", (request, response) => {
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    let url: URL;
    try { url = new URL(request.url ?? "", redirectUri); } catch { response.writeHead(400); response.end("Invalid sign-in response."); return; }
    const supplied = url.searchParams.get("state") ?? "";
    const validState = Buffer.byteLength(supplied) === Buffer.byteLength(flow.state) && timingSafeEqual(Buffer.from(supplied), Buffer.from(flow.state));
    if (request.method !== "GET" || request.headers.host !== new URL(redirectUri).host || url.pathname !== "/oauth2callback" || !validState || url.searchParams.getAll("state").length !== 1 || state.flow !== flow || flow.public.status !== "pending") {
      response.writeHead(400); response.end("Invalid or expired sign-in response."); return;
    }
    if (url.searchParams.has("error")) {
      response.end("Google sign-in was not completed. Return to Spark.");
      const denied = url.searchParams.get("error") === "access_denied";
      finishFlow(state, flow, denied ? "cancelled" : "error", denied ? undefined : "Google declined account access. Check the OAuth configuration or contact your Workspace administrator.");
      return;
    }
    const code = url.searchParams.get("code");
    if (!code || code.length > 8192 || url.searchParams.getAll("code").length !== 1) { response.writeHead(400); response.end("Missing authorization code."); return; }
    flow.public.status = "exchanging";
    response.end("Google sign-in received. Return to Spark to check the connection.");
    // The one-use callback is closed before exchanging any credentials.
    flow.server.close();
    flow.server.closeIdleConnections();
    void exchangeCode(state, flow, code, redirectUri).then(() => finishFlow(state, flow, "connected"), error => {
      if (state.flow === flow) finishFlow(state, flow, "error", error instanceof Error ? error.message : "Google sign-in could not be completed.");
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      flow.server.once("error", reject);
      flow.server.listen(0, "127.0.0.1", () => { flow.server.removeListener("error", reject); resolve(); });
    });
    activeFlow(state, flow);
    const address = flow.server.address();
    if (!address || typeof address === "string") throw new Error();
    redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
    flow.timer = setTimeout(() => finishFlow(state, flow, "expired", "Google sign-in expired. Try connecting again."), AUTH_TIMEOUT_MS);
    flow.timer.unref();
    flow.server.on("error", () => finishFlow(state, flow, "error", "Google sign-in callback is unavailable. Try again."));
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({ client_id: value.clientId, redirect_uri: redirectUri, response_type: "code", scope: [...new Set(["openid", "email", ...selectedServices.flatMap(service => [...GOOGLE_SERVICE_SCOPES[service]])])].join(" "), state: flow.state, code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"), code_challenge_method: "S256", access_type: "offline", prompt: "consent", ...(previous ? { login_hint: previous.email } : {}) }).toString();
    await host.__sparkChatOpenGoogleAuthorization(url.toString());
    activeFlow(state, flow);
    return { id: flow.public.id, authorizationUrl: url.toString(), status: "pending" };
  } catch {
    finishFlow(state, flow, "error", "Google sign-in could not open. Try again in the desktop app.");
    throw new Error("Google sign-in could not open. Try again in the desktop app.");
  }
}

function generation(state: Runtime, id: string): number { return state.generations.get(id) ?? 0; }

function ensureCurrent(state: Runtime, id: string, expected: number): GoogleAccount {
  const account = getGoogleAccount(id);
  if (!account || generation(state, id) !== expected) throw new Error("Google account changed or was disconnected. Try again.");
  return account;
}

function requireReconnect(id: string): void {
  const value = settings();
  value.accounts = value.accounts.map(account => account.id === id ? { ...account, status: "needs_reauth", updatedAt: Date.now() } : account);
  saveSettings(value);
}

async function accessCredentials(id: string, force = false, rejectedToken?: string): Promise<Credentials> {
  const state = runtime(), account = getGoogleAccount(id), expected = generation(state, id);
  if (!account || account.status !== "connected") throw new Error("Google account requires reconnection.");
  const credentials = readGoogleCredential<Credentials>(id);
  if (!credentials) { requireReconnect(id); throw new Error("Google account requires reconnection."); }
  if (credentials.expiresAt > Date.now() + 60_000 && (!force || credentials.accessToken !== rejectedToken)) return credentials;
  const pending = state.refreshes.get(id);
  if (pending) return pending;
  const refresh = (async () => {
    const value = settings(), secret = readGoogleCredential<{ secret: string }>("client")?.secret;
    const body = new URLSearchParams({ client_id: value.clientId, refresh_token: credentials.refreshToken, grant_type: "refresh_token" });
    if (secret) body.set("client_secret", secret);
    let data: Record<string, unknown>;
    try { data = await tokenRequest(body); }
    catch (error) {
      if (generation(state, id) === expected && getGoogleAccount(id) && error instanceof Error && error.message.includes("revoked")) requireReconnect(id);
      throw error;
    }
    const current = ensureCurrent(state, id, expected), refreshed = tokens(data, credentials.refreshToken);
    // RFC 6749 §5.1: omitted scope means identical scope to the original grant.
    const scopes = data.scope === undefined ? current.grantedScopes : grantedScopes(data);
    const enabled = current.enabledServices.filter(service => GOOGLE_SERVICE_SCOPES[service].every(scope => scopes.includes(scope)));
    const newValue = settings();
    newValue.accounts = newValue.accounts.map(item => item.id === id ? { ...current, grantedScopes: scopes, enabledServices: enabled, grants: current.grants.map(grant => ({ ...grant, services: grant.services.filter(service => enabled.includes(service)) })), updatedAt: Date.now() } : item);
    writeGoogleCredential(id, refreshed);
    saveSettings(newValue);
    return refreshed;
  })();
  state.refreshes.set(id, refresh);
  try { return await refresh; }
  finally { if (state.refreshes.get(id) === refresh) state.refreshes.delete(id); }
}

/** Only the narrow, read-only Google API surfaces used by built-in tools. */
function apiService(url: URL): GoogleService {
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Google API URL is not allowed.");
  if ([...url.searchParams.keys()].some(key => ["access_token", "oauth_token", "$method", "method", "callback"].includes(key.toLowerCase()))) throw new Error("Google API URL is not allowed.");
  if (/\/(send|modify|trash|untrash|batchDelete|batchModify)$/.test(url.pathname)) throw new Error("Google API URL is not allowed.");
  if (["gmail.googleapis.com", "www.googleapis.com"].includes(url.hostname) && /^\/gmail\/v1\/users\/me\/(messages|threads)(\/[A-Za-z0-9_-]+)?$/.test(url.pathname)) return "gmail";
  // users.messages.attachments.get, the one read gmail_read_attachment adds.
  if (["gmail.googleapis.com", "www.googleapis.com"].includes(url.hostname) && /^\/gmail\/v1\/users\/me\/messages\/[A-Za-z0-9_-]+\/attachments\/[A-Za-z0-9_-]+$/.test(url.pathname)) return "gmail";
  if (["www.googleapis.com", "drive.googleapis.com"].includes(url.hostname) && /^\/drive\/v3\/files(\/[A-Za-z0-9_-]+(\/export)?)?$/.test(url.pathname)) return "drive";
  if (["www.googleapis.com", "calendar.googleapis.com"].includes(url.hostname) && (/^\/calendar\/v3\/users\/me\/calendarList$/.test(url.pathname) || /^\/calendar\/v3\/calendars\/[^/]+\/events$/.test(url.pathname))) return "calendar";
  throw new Error("Google API URL is not allowed.");
}

export async function googleApiRequest(accountId: string, input: string, init: RequestInit = {}): Promise<Response> {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error("Google API URL is not allowed."); }
  const service = apiService(url);
  if ((init.method ?? "GET").toUpperCase() !== "GET" || init.body != null) throw new Error("Google Workspace currently supports read-only requests.");
  return authorizedRequest(accountId, service, url, init);
}

async function authorizedRequest(accountId: string, service: GoogleService, url: URL, init: RequestInit, validate?: () => void) {
  const state = runtime(), expected = generation(state, accountId), controller = new AbortController();
  const controllers = state.requests.get(accountId) ?? new Set<AbortController>();
  state.requests.set(accountId, controllers);
  controllers.add(controller);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(init.signal ? [init.signal] : [])]);
  let bodyOwnsCleanup = false;
  const cleanup = () => {
    controllers.delete(controller);
    if (!controllers.size && state.requests.get(accountId) === controllers) state.requests.delete(accountId);
    signal.removeEventListener("abort", cleanup);
  };
  signal.addEventListener("abort", cleanup, { once: true });
  const check = () => {
    signal.throwIfAborted();
    validate?.();
    const account = ensureCurrent(state, accountId, expected);
    if (account.status !== "connected" || !account.enabledServices.includes(service) || !scopeGranted(account, service)) throw new Error("Google service is unavailable. Check the account permissions or reconnect.");
    if (googleProduct(service) === "calendar" && url.pathname.includes("/calendars/")) {
      let selected: string;
      try { selected = decodeURIComponent(url.pathname.split("/calendars/")[1].split("/")[0]); } catch { throw new Error("Calendar is not allowed."); }
      if (!account.calendarIds.includes(selected)) throw new Error("This calendar is not enabled for the Google account.");
    }
  };
  try {
    check();
    let credentials = await accessCredentials(accountId);
    check();
    const change = service !== googleProduct(service);
    if (change && !validate) throw new Error("Google changes require a validated operation.");
    const headers = new Headers(init.headers);
    const send = () => fetch(url, { method: change ? init.method : "GET",
      ...(change && { body: init.body }), redirect: "error", signal,
      headers: { authorization: `Bearer ${credentials.accessToken}`, accept: headers.get("accept") ?? "application/json",
        ...(change && headers.has("content-type") && { "content-type": headers.get("content-type")! }),
        ...(change && headers.has("if-match") && { "if-match": headers.get("if-match")! }) } });
    let response = await send();
    check();
    if (response.status === 401 && !change) {
      await response.body?.cancel();
      credentials = await accessCredentials(accountId, true, credentials.accessToken);
      check();
      response = await send();
      check();
      if (response.status === 401) requireReconnect(accountId);
    }
    if (!response.body) return response;
    // Fetch resolves at headers. Keep disconnect/cancellation wired until the
    // caller actually consumes or cancels the body, including streamed exports.
    const reader = response.body.getReader();
    const stream = new ReadableStream<Uint8Array>({
      async pull(target) {
        try {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) { cleanup(); reader.releaseLock(); target.close(); }
          else target.enqueue(value);
        } catch {
          cleanup();
          await reader.cancel().catch(() => {});
          target.error(new Error(signal.aborted ? "Google request was cancelled or timed out." : "Google response could not be read."));
        }
      },
      async cancel() { cleanup(); await reader.cancel().catch(() => {}); },
    });
    bodyOwnsCleanup = true;
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    if (error instanceof Error && /^(Google |This calendar|Calendar is)/.test(error.message)) throw error;
    throw new Error(signal.aborted ? "Google request was cancelled or timed out." : "Google request failed. Check your connection and try again.");
  } finally {
    if (!bodyOwnsCleanup) cleanup();
  }
}

async function driveResponse(response: Response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Drive did not confirm the request. Check the file and permissions.");
  }
  try { return await jsonResponse(response); }
  catch { throw new Error("Drive returned invalid file metadata."); }
}

/** A write never follows redirects or retries, even after an uncertain connection failure. */
export async function commitDriveChange(change: DriveChange, validate: () => void, signal?: AbortSignal) {
  const { accountId, subject, target, parent } = change;
  const verify = () => {
    assertOperationMayCommit(signal);
    validate();
    if (getGoogleAccount(accountId)?.subject !== subject) throw new Error("Google account changed.");
    for (const item of [target, parent]) {
      if (item && item !== change.extended && getSetting(driveRecordKey(subject, item.id)) !== JSON.stringify(item)) {
        throw new Error("Drive item changed.");
      }
    }
  };
  let dispatch = false;
  try {
    verify();
    const previous = target ?? parent;
    if (previous) {
      const metadata = await googleApiRequest(accountId, driveMetadataUrl(previous.id), { signal });
      driveReceipt(await driveResponse(metadata), change, previous);
      verify();
    }
    const { url, method, mime, body } = driveUpload(change);
    dispatch = true;
    const response = await authorizedRequest(accountId, change.service, new URL(url), { method, headers: { "content-type": mime }, body, signal }, verify);
    if (response.status === 401) requireReconnect(accountId);
    const file = driveReceipt(await driveResponse(response), change);
    verify();
    if (change.target !== change.extended || !change.target) setSetting(driveRecordKey(subject, file.id), JSON.stringify(file));
    return { ...file, link: "https://drive.google.com/open?id=" + file.id };
  } catch (error) {
    if (!dispatch) throw settledOperationFailure(error, "not_dispatched", false);
    const unknown = new Error("Google Drive write was not confirmed. Check Drive and your connection. Do not retry automatically.");
    throw settledOperationFailure(unknown, "dispatched_unknown", false);
  }
}

export async function googleMetadata(accountId: string, url: string, validate: () => void, signal?: AbortSignal) {
  validate();
  const parsed = new URL(url);
  const event = /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events\/[\w-]+\?fields=[\w,()]+$/.test(url);
  const response = await authorizedRequest(accountId, event ? "calendar" : apiService(parsed), parsed, { signal }, validate);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Cannot verify this Google item. Check the ID and permissions.");
  }
  const data = await jsonResponse(response);
  validate();
  return data;
}

function changeDestination(change: GoogleChange) {
  const { url, service, method } = change;
  const mail = "https://gmail.googleapis.com/gmail/v1/users/me/";
  if (service === "gmailWrite" && method === "POST" && (url === mail + "drafts" || url === mail + "messages/send")) return new URL(url);
  if (service === "gmailDelete" && method === "POST" && /^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/[\w-]+\/trash$/.test(url)) {
    return new URL(url);
  }
  if ((service === "driveDelete" || service === "driveEdit") && method === "PATCH" && /^[\w-]+$/.test(change.expectedId ?? "")
    && url === driveMetadataUrl(change.expectedId!)) return new URL(url);
  if (service === "driveEdit" && method === "POST" && /^https:\/\/docs\.googleapis\.com\/v1\/documents\/[\w-]+:batchUpdate$/.test(url)) {
    return new URL(url);
  }
  const events = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  if (service === "calendarWrite" && method === "POST" && url === events + "?sendUpdates=all") return new URL(url);
  if (((service === "calendarDelete" && method === "DELETE") || (service === "calendarWrite" && method === "PATCH"))
    && change.etag && /^[\w-]+$/.test(change.expectedId ?? "") && url === events + "/" + change.expectedId + "?sendUpdates=all") return new URL(url);
  throw new Error("Google change destination is not allowed.");
}

export async function commitGoogleChange(change: GoogleChange, validate: () => void, signal?: AbortSignal) {
  const { accountId, subject, service, method, body, etag } = change;
  const verify = () => {
    assertOperationMayCommit(signal);
    validate();
    if (getGoogleAccount(accountId)?.subject !== subject) throw new Error("Google account changed.");
  };
  let dispatch = false;
  try {
    verify();
    const destination = changeDestination(change);
    await recheckTarget(change, url => googleMetadata(accountId, url, verify, signal));
    verify();
    const headers = { ...(body && { "content-type": "application/json" }), ...(etag && { "if-match": etag }) };
    dispatch = true;
    const response = await authorizedRequest(accountId, service, destination, { method, body, headers, signal }, verify);
    if (response.status === 401) requireReconnect(accountId);
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 412) {
        dispatch = false;
        throw new Error("The event changed before approval. Review the current event first.");
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        dispatch = false;
        throw new Error("Google declined the change. Check the selected item, API and permissions. Do not retry automatically.");
      }
      throw new Error();
    }
    if (method === "DELETE") await response.body?.cancel();
    const data = method === "DELETE" ? {} : await jsonResponse(response);
    verify();
    return googleReceipt(change, data);
  } catch (error) {
    if (!dispatch) throw settledOperationFailure(error, "not_dispatched", false);
    const unknown = new Error("Google did not confirm the change. Check the account. Do not retry automatically.");
    throw settledOperationFailure(unknown, "dispatched_unknown", false);
  }
}

export async function disconnectGoogleAccount(id: string): Promise<{ revoked: boolean; warning?: string }> {
  const value = settings(), state = runtime(), account = value.accounts.find(item => item.id === id);
  if (!account) return { revoked: true };
  let credentials: Credentials | null = null;
  try { credentials = readGoogleCredential<Credentials>(id); } catch { /* Always permit local removal. */ }
  if (state.flow) finishFlow(state, state.flow, "cancelled");
  state.generations.set(id, generation(state, id) + 1);
  for (const controller of state.requests.get(id) ?? []) controller.abort();
  value.accounts = value.accounts.filter(item => item.id !== id);
  saveSettings(value);
  deleteGoogleCredential(id);
  state.revoking = true;
  try {
    if (!credentials?.refreshToken) throw new Error();
    const response = await fetch(REVOKE_ENDPOINT, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: credentials.refreshToken }), redirect: "error", signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    if (!response.ok) throw new Error();
    return { revoked: true };
  } catch { return { revoked: false, warning: "Account removed locally. Google revocation could not be confirmed; remove Spark access in your Google account permissions if needed." }; }
  finally { state.revoking = false; }
}
