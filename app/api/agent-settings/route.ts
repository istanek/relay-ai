import { harnessSettings, saveHarnessSettings } from "@/lib/harnessSettings";
import { resolveEndpoint } from "@/lib/provider";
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
    const reservedInput = Math.ceil((Buffer.byteLength(JSON.stringify(tools)) + Buffer.byteLength(systemPrompt(new Date(), "[workspace]"))) / 3) + 2048;
    const minimumContext = Math.ceil((body.maxOutputTokens + reservedInput) / 1000) * 1000;
    if (body.contextTokens < minimumContext) throw new Error(`Use at least ${minimumContext.toLocaleString("en-US")} context tokens for this output limit and the current tools, or lower the output limit.`);
    const reducerEndpoint = String(body.reducerEndpoint ?? "");
    const reducerModel = String(body.reducerModel ?? "");
    if (Boolean(reducerEndpoint) !== Boolean(reducerModel)) throw new Error("Select both a summarizer endpoint and model, or disable it.");
    const values = body.connections === undefined ? {} : connectionConfigValues(body.connections);
    if (body.connections?.endpoints.some((endpoint: { contextTokens?: number }) => endpoint.contextTokens && endpoint.contextTokens < minimumContext)) throw new Error(`Each connection needs at least ${minimumContext.toLocaleString("en-US")} context tokens with the current output limit, or an empty override.`);
    if (reducerEndpoint) {
      if (body.connections !== undefined && !body.connections.endpoints.some((endpoint: { id: string }) => endpoint.id === reducerEndpoint)) throw new Error("The summarizer connection was removed. Select another one or disable summaries.");
      if (body.connections === undefined) resolveEndpoint(reducerEndpoint);
    }
    if (reducerModel.length > 512) throw new Error("The model name is too long.");
    const typeSafeEnabled = body.typeSafeEnabled === true;
    const approvalMode = body.approvalMode ?? harnessSettings().approvalMode;
    if (!["auto", "ask"].includes(approvalMode)) throw new Error("Choose Auto approval or Ask for approval.");
    const typeSafeModel = String(body.typeSafeModel || "jev-latest").trim();
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(typeSafeModel)) throw new Error("Invalid TypeSafe model name.");
    const newKey = body.typeSafeApiKey === undefined ? "" : validateApiKey(body.typeSafeApiKey);
    if (newKey && body.removeTypeSafeKey === true) throw new Error("Choose either replacing or removing the TypeSafe key.");
    if (typeSafeEnabled && (body.removeTypeSafeKey === true || (!newKey && !typeSafeKeyConfigured()))) throw new Error("Enter the TypeSafe API key before enabling Jev, or turn its review off.");
    const settings: HarnessSettings = { maxRounds: body.maxRounds, maxRunSeconds: body.maxRunSeconds, contextTokens: body.contextTokens,
      maxOutputTokens: body.maxOutputTokens, reducerEndpoint, reducerModel, typeSafeEnabled, typeSafeModel, approvalMode };
    if (newKey || body.removeTypeSafeKey === true) values.TYPESAFE_API_KEY = newKey;
    if (Object.keys(values).length) saveConfigValues(values);
    saveHarnessSettings(settings);
    return Response.json({ settings, connections: connectionSettings(), typeSafeKeyConfigured: typeSafeKeyConfigured() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
