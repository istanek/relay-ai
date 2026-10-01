import { harnessSettings, saveHarnessSettings } from "@/lib/harnessSettings";
import { envKey, resolveEndpoint, type Endpoint } from "@/lib/provider";
import { legacyWindow, localServerConnection } from "@/lib/localModelConnection";
import { clearModelContextCache } from "@/lib/modelContext";
import { log } from "@/lib/log";
import type { HarnessSettings } from "@/lib/types";
import { typeSafeKeyConfigured, saveConfigValues, validateApiKey } from "@/lib/credentials";
import { connectionSettings, connectionConfigValues } from "@/lib/connections";
import { db } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";
import { tools } from "@/lib/tools";
import { systemPrompt } from "@/lib/prompts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() { return Response.json({ settings: harnessSettings(), connections: connectionSettings(), typeSafeKeyConfigured: typeSafeKeyConfigured() }, { headers: { "cache-control": "no-store" } }); }
export async function POST(request: Request) {
  try {
    if (!sameOriginJson(request)) return Response.json({ error: "Settings require a same-origin JSON request." }, { status: 403 });
    const body = await request.json();
    if (db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get()) return Response.json({ error: "Stop active runs before changing agent settings." }, { status: 409 });
    const ranges = { maxRounds: [0, 100], maxRunSeconds: [10, 7200], contextTokens: [4096, 1000000], maxOutputTokens: [128, 65536] } as const;
    for (const [key, [min, max]] of Object.entries(ranges)) {
      if (!Number.isInteger(body[key]) || body[key] < min || body[key] > max) throw new Error(`${key} must be from ${min} to ${max}.`);
    }
    // Without the desktop-only browser schema (about 480 tokens): the floor is the same in every build, and a 16,384-token
    // local window keeps its short reply instead of being refused by the round-up below. Runs budget the tools they send.
    const floorTools = tools.filter(tool => tool.function.name !== "browser");
    const reservedInput = Math.ceil((Buffer.byteLength(JSON.stringify(floorTools)) + Buffer.byteLength(systemPrompt("[workspace]"))) / 3) + 2048;
    const minimumContext = Math.ceil((body.maxOutputTokens + reservedInput) / 1000) * 1000;
    if (body.contextTokens < minimumContext) throw new Error(`Use at least ${minimumContext.toLocaleString("en-US")} context tokens for this output limit and the current tools, or lower the output limit.`);
    const reducerEndpoint = String(body.reducerEndpoint ?? "");
    const reducerModel = String(body.reducerModel ?? "");
    if (Boolean(reducerEndpoint) !== Boolean(reducerModel)) throw new Error("Select both a summarizer endpoint and model, or disable it.");
    const values = body.connections === undefined ? {} : connectionConfigValues(body.connections);
    // The local server window only needs the tools and a short reply: the response limit shrinks with the window.
    const toolMinimum = Math.ceil((reservedInput + 1024) / 1000) * 1000, local = body.connections ? localServerConnection(body.connections.endpoints as Endpoint[]) : undefined;
    const small = body.connections?.endpoints.find((endpoint: { id: string; contextTokens?: number }) => endpoint.contextTokens && endpoint.contextTokens < (endpoint.id === local?.id ? toolMinimum : minimumContext));
    if (small) throw new Error(small.id === local?.id ? `The local server window needs at least ${toolMinimum.toLocaleString("en-US")} tokens for the agent's tools and a short reply.`
      : `Each connection needs at least ${minimumContext.toLocaleString("en-US")} context tokens with the current output limit, or an empty override.`);
    if (reducerEndpoint) {
      if (body.connections !== undefined && !body.connections.endpoints.some((endpoint: { id: string }) => endpoint.id === reducerEndpoint)) throw new Error("The summarizer connection was removed. Select another one or disable summaries.");
      if (body.connections === undefined) resolveEndpoint(reducerEndpoint);
    }
    if (reducerModel.length > 512) throw new Error("The model name is too long.");
    const typeSafeEnabled = body.typeSafeEnabled === true;
    const approvalMode = body.approvalMode ?? harnessSettings().approvalMode;
    if (!["auto", "ask"].includes(approvalMode)) throw new Error("Choose Auto approval or Ask for approval.");
    const typeSafeModel = String(body.typeSafeModel || "jev-1.13.0").trim();
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(typeSafeModel)) throw new Error("Invalid TypeSafe model name.");
    const newKey = body.typeSafeApiKey === undefined ? "" : validateApiKey(body.typeSafeApiKey);
    if (newKey && body.removeTypeSafeKey === true) throw new Error("Choose either replacing or removing the TypeSafe key.");
    if (typeSafeEnabled && (body.removeTypeSafeKey === true || (!newKey && !typeSafeKeyConfigured()))) throw new Error("Enter the TypeSafe API key before enabling Jev, or turn its review off.");
    if (body.saveAttachments !== undefined && typeof body.saveAttachments !== "boolean") throw new Error("Choose whether to save chat attachments into the workspace.");
    // An older client that does not send the switch keeps the saved choice.
    const saveAttachments = body.saveAttachments ?? harnessSettings().saveAttachments;
    const settings: HarnessSettings = { maxRounds: body.maxRounds, maxRunSeconds: body.maxRunSeconds, contextTokens: body.contextTokens,
      maxOutputTokens: body.maxOutputTokens, reducerEndpoint, reducerModel, typeSafeEnabled, typeSafeModel, approvalMode, saveAttachments };
    if (newKey || body.removeTypeSafeKey === true) values.TYPESAFE_API_KEY = newKey;
    const legacy = values.LLAMA_MAX_CTX === "" ? legacyWindow() : null;
    if (Object.keys(values).length) saveConfigValues(values);
    // The local connection's field showed LLAMA_MAX_CTX and now holds the window itself. Only this key's own value is logged.
    if (legacy !== null) log("info", "config.llama_max_ctx_removed", { previous: legacy, window: local ? Number(values[envKey(local.id, "CONTEXT_TOKENS")]) || null : null });
    // A connection's URL, key or type may have changed what its models report.
    if (body.connections !== undefined) clearModelContextCache();
    saveHarnessSettings(settings);
    return Response.json({ settings, connections: connectionSettings(), typeSafeKeyConfigured: typeSafeKeyConfigured() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
