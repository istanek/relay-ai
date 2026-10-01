import { connectionConfigValues, connectionSettings } from "@/lib/connections";
import { saveConfigValues } from "@/lib/credentials";
import { db } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";
import { ensureLocalModelConnection, legacyWindow, llamaBaseUrl, localServerConnection } from "@/lib/localModelConnection";
import { localWindowFacts } from "@/lib/localWindowFacts";
import { log } from "@/lib/log";
import { systemPrompt } from "@/lib/prompts";
import { tools } from "@/lib/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const failed = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/**
 * The local connection's Server context window, saved on its own as soon as it changes (Settings >
 * Local models and the Local · llama.cpp card), so it never waits in the Connections draft. It goes
 * through the same connection values as Save settings, which also retire LLAMA_MAX_CTX. The window
 * applies the next time a model loads.
 */
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return failed(403, "Expected same-origin JSON.");
  let value: unknown;
  try { value = (await request.json())?.contextTokens; } catch { return failed(400, "Expected a JSON body with contextTokens."); }
  if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < 4096 || value > 1000000)) {
    return failed(400, "The server context window must be 4,096–1,000,000 tokens, or empty to follow Agent > Context window.");
  }
  // The floor Save settings applies to this field: the agent's tools and a short reply must fit.
  const reserved = Math.ceil((Buffer.byteLength(JSON.stringify(tools)) + Buffer.byteLength(systemPrompt("[workspace]"))) / 3) + 2048;
  const minimum = Math.ceil((reserved + 1024) / 1000) * 1000;
  if (value !== null && value < minimum) return failed(400, `The local server window needs at least ${minimum.toLocaleString("en-US")} tokens for the agent's tools and a short reply.`);
  // A running agent sizes its context from this connection, as Save settings refuses too.
  if (db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get()) return failed(409, "Wait for running chats to finish before changing the server window.");
  try {
    // The window belongs to the connection Load creates; create it the same way when no model was loaded yet.
    const local = localServerConnection() ?? ensureLocalModelConnection(llamaBaseUrl());
    const current = connectionSettings();
    const values = connectionConfigValues({ ...current, endpoints: current.endpoints.map(endpoint => endpoint.id === local.id ? { ...endpoint, contextTokens: value as number | null } : endpoint) });
    const legacy = values.LLAMA_MAX_CTX === "" ? legacyWindow() : null;
    saveConfigValues(values);
    if (legacy !== null) log("info", "config.llama_max_ctx_removed", { previous: legacy, window: value });
    // The window is saved from here on: a failure to read its facts back must not report the save as failed.
    const window = await localWindowFacts().catch(() => null);
    return Response.json({ connection: connectionSettings().endpoints.find(endpoint => endpoint.id === local.id), window }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return failed(400, error instanceof Error ? error.message : String(error)); }
}
