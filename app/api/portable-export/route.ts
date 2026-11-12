import { sameOriginJson } from "@/lib/security/http";
import { isPortableFixer } from "@/lib/integrations/portableFixer";
import { validatePortableConnection } from "@/lib/integrations/portableConnection";
import { readConfig, type Endpoint } from "@/lib/models/provider";
import { availablePortableKey as availableKey, createPortableExportProfile, PortableExportBodyTooLarge,
  readPortableExportBody, validPortableExportSelection } from "@/lib/integrations/portableExportConnection";
import { listModels } from "@/lib/models/modelDiscovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const host = globalThis as typeof globalThis & { __sparkPortableExportBusy?: boolean };
const error = (message: string, status: number) => Response.json({ error: message }, { status, headers });

function endpointMetadata(endpoint: Endpoint, defaultModel: string) {
  // Saved configuration can predate validation. Never expose a URL containing credentials or tokens.
  const model = endpoint.model || defaultModel || "";
  const connection = validatePortableConnection({ baseUrl: endpoint.baseUrl, type: endpoint.type,
    label: endpoint.label, model: model || "model" });
  return { id: endpoint.id, label: connection.label || endpoint.id, baseUrl: connection.baseUrl,
    type: connection.type, model: model.trim(), hasKey: availableKey(endpoint) };
}

export async function GET(request?: Request) {
  if (isPortableFixer()) return error("Connection export is available in Relay AI.", 404);
  try {
    const query = request ? new URL(request.url).searchParams : new URLSearchParams();
    if (query.size) {
      const endpointId = query.get("endpointId");
      if (query.size !== 1 || query.getAll("endpointId").length !== 1 || !endpointId || endpointId.length > 128 || /[\u0000-\u001f\u007f]/.test(endpointId)) {
        return error("Choose one saved connection without overriding its settings.", 400);
      }
      const config = readConfig(), matching = config.endpoints.filter(endpoint => endpoint.id === endpointId);
      if (matching.length !== 1 || !availableKey(matching[0])) {
        return error("The saved connection or its API key is unavailable. Check Connections and try again.", 400);
      }
      const endpoint = matching[0];
      let metadata: ReturnType<typeof endpointMetadata>;
      try { metadata = endpointMetadata(endpoint, config.defaultModel); }
      catch { return error("This saved connection has invalid settings. Check Connections and try again.", 400); }
      try {
        // Only the selected, saved endpoint receives its own key. Do not invoke global/LAN discovery.
        const result = await listModels({ ...endpoint, baseUrl: metadata.baseUrl }, 15000);
        const models = new Set<string>(), key = endpoint.apiKey.trim();
        for (const model of result.models) {
          if (typeof model !== "string" || model.length > 300 || !model.trim() || /[\u0000-\u001f\u007f]/.test(model) || model.includes(key)) continue;
          models.add(model.trim());
          if (models.size >= 10_000) break;
        }
        // Only fixed messages derived from known status strings; never echo provider text.
        const failure = result.error === "No answer within 15 seconds." ? "The model server did not answer within 15 seconds. Try refreshing the list."
          : /^Endpoint returned (401|403)\.$/.test(result.error || "") ? "The model server rejected access. Check the saved API key and its permissions."
          : result.error === "Endpoint returned 429." ? "The model server is busy or rate limited. Try again shortly."
          : result.error === "Reachable, but serving no models." ? "The server did not return any available models."
          : "Could not refresh the model list. Check the connection and try again.";
        return Response.json({ endpointId, models: [...models].sort(), error: result.error
          ? failure
          : models.size ? null : "The server did not return any available models." }, { headers });
      } catch {
        // Provider/transport errors may echo authorization data; never reflect their text here.
        return Response.json({ endpointId, models: [], error: "Could not load the model list. Check the saved connection and try again." }, { headers });
      }
    }
    const config = readConfig();
    const connections = config.endpoints.flatMap(endpoint => {
      if (config.endpoints.filter(item => item.id === endpoint.id).length !== 1) return [];
      try { return [endpointMetadata(endpoint, config.defaultModel)]; }
      catch { return []; }
    });
    return Response.json({ connections }, { headers });
  } catch { return error("Could not read saved connections.", 500); }
}

export async function POST(request: Request) {
  if (isPortableFixer()) return error("Connection export is available in Relay AI.", 404);
  if (!sameOriginJson(request)) return error("Connection export requires a same-origin JSON request.", 403);
  let value: unknown;
  try { value = await readPortableExportBody(request); }
  catch (failure) {
    return error(failure instanceof PortableExportBodyTooLarge ? "Connection export request is too large." : "Invalid connection export request.",
      failure instanceof PortableExportBodyTooLarge ? 413 : 400);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return error("Invalid connection export request.", 400);
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 3 || Object.keys(body).some(key => !["endpointId", "model", "password"].includes(key)) ||
    !validPortableExportSelection(body)) {
    return error("Choose a saved connection and model, and enter a valid export password.", 400);
  }
  if (host.__sparkPortableExportBusy) return error("Another connection export is in progress. Try again shortly.", 429);
  // Shared across route bundles, acquired synchronously before crypto's first await.
  host.__sparkPortableExportBusy = true;
  try {
    const profile = await createPortableExportProfile(body);
    return Response.json(profile.vault, { headers: { ...headers,
      "content-disposition": 'attachment; filename="spark-portable-connection.json"' } });
  } catch { return error("Could not export this connection. Check its settings and try again.", 400); }
  finally { host.__sparkPortableExportBusy = false; }
}
