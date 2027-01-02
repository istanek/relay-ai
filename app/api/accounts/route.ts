import { taskTransaction } from "@/lib/storage/taskSchema";
import { requireSettingsRevision, SettingsConflict } from "@/lib/storage/settingsConcurrency";
import { z } from "zod";
import { bots } from "@/lib/team/bots";
import { db } from "@/lib/storage/db";
import { sameOriginJson } from "@/lib/security/http";
import { googleResponseError } from "@/lib/integrations/googleWorkspaceErrors";
import { GOOGLE_SERVICES, googleProduct, GOOGLE_SERVICE_SCOPES } from "@/lib/integrations/googleWorkspaceTypes";
import {
  cancelGoogleAuthorization, disconnectGoogleAccount, getGoogleAccount, googleAccessRevision, getGoogleWorkspaceSummary, googleApiRequest,
  saveGoogleOAuthClient, startGoogleAuthorization, updateGoogleAccountAccess,
} from "@/lib/integrations/googleWorkspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const service = z.enum(GOOGLE_SERVICES);
const services = z.array(service).max(GOOGLE_SERVICES.length).refine(value => new Set(value).size === value.length);
const identifier = z.string().trim().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/);
const grants = z.array(z.object({ botId: identifier, services }).strict()).max(20)
  .refine(value => new Set(value.map(grant => grant.botId)).size === value.length);
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save-client"), revision: z.string().optional(), clientId: z.string().trim().min(1).max(300), clientSecret: z.string().max(2000).optional(), removeClientSecret: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("connect"), revision: z.string().optional(), services: services.refine(value => value.length > 0), grants, accountId: identifier.optional() }).strict(),
  z.object({ action: z.literal("cancel-authorization") }).strict(),
  z.object({ action: z.literal("update-access"), revision: z.string().optional(), id: identifier, enabledServices: services, grants, calendarIds: z.array(z.string().trim().min(1).max(320)).min(1).max(20).optional() }).strict(),
  z.object({ action: z.literal("disconnect"), id: identifier }).strict(),
  z.object({ action: z.literal("test-connection"), id: identifier }).strict(),
]);

function summary() {
  return { ...getGoogleWorkspaceSummary(), bots: bots().map(({ id, name, avatar, color, tools }) => ({
    id, name, avatar, color, ...(tools && { googleTools: tools.filter(tool => /^(gmail|calendar|drive)_/.test(tool)) }),
  })) };
}

/** Bound the actual stream, including requests without Content-Length. */
async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Expected account settings.");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32768) { await reader.cancel(); throw new Error("Account settings are too large."); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("Expected valid JSON account settings."); }
}

export async function GET() {
  try { return Response.json(summary(), { headers }); }
  catch { return Response.json({ error: "Google account settings could not be loaded." }, { status: 500, headers }); }
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403, headers });
  try {
    const parsed = actionSchema.safeParse(await readBody(request));
    if (!parsed.success) return Response.json({ error: "Invalid account settings. Check the selected services, bots and account." }, { status: 400, headers });
    const body = parsed.data;
    if ("grants" in body) {
      const knownBots = new Set(bots().map(bot => bot.id));
      const selected = body.action === "connect" ? body.services : body.enabledServices;
      if (body.grants.some(grant => !knownBots.has(grant.botId) || grant.services.some(item => !selected.includes(item)))) {
        return Response.json({ error: "Choose existing bots and only the services enabled for this account." }, { status: 400, headers });
      }
    }
    if (!["disconnect", "cancel-authorization", "test-connection"].includes(body.action) && db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get()) {
      return Response.json({ error: "Finish or stop active agents before changing Google account access." }, { status: 409, headers });
    }
    if (["save-client", "connect", "update-access"].includes(body.action)) requireSettingsRevision("revision" in body ? body.revision : undefined, googleAccessRevision());
    if (body.action === "save-client") taskTransaction(db(), () => { requireSettingsRevision(body.revision, googleAccessRevision()); saveGoogleOAuthClient(body); });
    else if (body.action === "connect") {
      const result = await startGoogleAuthorization(body);
      return Response.json({ ...summary(), authorizationUrl: result.authorizationUrl }, { headers });
    } else if (body.action === "cancel-authorization") await cancelGoogleAuthorization();
    else if (body.action === "update-access") taskTransaction(db(), () => { requireSettingsRevision(body.revision, googleAccessRevision()); updateGoogleAccountAccess(body.id, body); });
    else if (body.action === "disconnect") {
      const result = await disconnectGoogleAccount(body.id);
      return Response.json({ ...summary(), ...(result.warning ? { warning: result.warning } : {}) }, { headers });
    } else if (body.action === "test-connection") {
      const account = getGoogleAccount(body.id);
      if (!account) throw new Error("Google account is disconnected.");
      const checks = {
        gmail: "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&fields=resultSizeEstimate",
        drive: "https://www.googleapis.com/drive/v3/files?pageSize=1&fields=kind",
        calendar: "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1&fields=kind",
      };
      const products = [...new Set(account.enabledServices.map(googleProduct))];
      const testResults = await Promise.all(products.map(async service => {
        try {
          const response = await googleApiRequest(account.id, checks[service], { signal: request.signal });
          if (!response.ok) return { service, connected: false, error: await googleResponseError(service, response) };
          await response.body?.cancel();
          const current = getGoogleAccount(account.id);
          if (account.enabledServices.some(item => googleProduct(item) === service && (!current?.enabledServices.includes(item)
            || GOOGLE_SERVICE_SCOPES[item].some(scope => !current.grantedScopes.includes(scope))))) {
            return { service, connected: false, error: "Reconnect to grant the selected permissions." };
          }
          return { service, connected: true };
        } catch { return { service, connected: false, error: "Check failed. Check your connection and reconnect if needed." }; }
      }));
      return Response.json({ ...summary(), testResults }, { headers });
    }
    return Response.json(summary(), { headers });
  } catch (error) {
    // Auth helpers use fixed public messages and never forward Google response bodies.
    return Response.json({ error: error instanceof Error ? error.message : "Google account settings could not be updated." }, { status: error instanceof SettingsConflict ? error.status : 400, headers });
  }
}
