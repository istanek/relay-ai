import { connectionConfigValues, connectionSettings } from "@/lib/models/connections";
import { saveConfigValues } from "@/lib/security/credentials";
import { db } from "@/lib/storage/db";
import { sameOriginJson } from "@/lib/security/http";
import { ensureLocalModelConnection, legacyRequested, llamaBaseUrl, localServerConnection } from "@/lib/models/localModelConnection";
import { localWindowFacts } from "@/lib/models/localWindowFacts";
import { minimumLocalWindow } from "@/lib/models/localWindowMinimum";
import { log } from "@/lib/platform/log";
import { readConfig } from "@/lib/models/provider";
import { isSecretName } from "@/lib/security/secretStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const failed = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** The facts behind Settings > Local models' window control, and whether the Local · llama.cpp connection exists yet: the first change adds it. */
export async function GET() {
  return Response.json({ window: await localWindowFacts(), connection: Boolean(localServerConnection()) }, { headers: { "cache-control": "no-store" } });
}

/**
 * The local connection's Server context window, saved on its own as soon as it changes (Settings >
 * Local models and the Local · llama.cpp card), so it never waits in the Connections draft. It goes
 * through the same connection values as Save settings, which also keep LLAMA_MAX_CTX a copy of the
 * window for older versions of the app. The window applies the next time a model loads.
 */
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return failed(403, "Expected same-origin JSON.");
  let value: unknown;
  try { value = (await request.json())?.contextTokens; } catch { return failed(400, "Expected a JSON body with contextTokens."); }
  if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < 4096 || value > 1000000)) {
    return failed(400, "The server context window must be 4,096–1,000,000 tokens, or empty to follow Agent > Context window.");
  }
  // The floor Save settings applies to this field: the agent's tools and a short reply must fit.
  const minimum = minimumLocalWindow();
  if (value !== null && value < minimum) return failed(400, `The local server window needs at least ${minimum.toLocaleString("en-US")} tokens for the agent's tools and a short reply.`);
  // A running agent sizes its context from this connection, as Save settings refuses too.
  if (db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get()) return failed(409, "Wait for running chats to finish before changing the server window.");
  let local = localServerConnection();
  if (!local) {
    // The window belongs to the connection Load creates; before the first Load it is added the same way.
    // Its errors speak of a loaded model, which this change is not.
    try { local = ensureLocalModelConnection(llamaBaseUrl()); } catch {
      return failed(409, readConfig().endpoints.length >= 16
        ? "The server context window is kept on the Local · llama.cpp connection, and Connections already has 16 entries. Remove an unused connection, then change the window again."
        : `The Local · llama.cpp connection that keeps this window could not be added. Add an OpenAI-compatible connection for ${llamaBaseUrl()} in Settings > Connections, or load a model first.`);
    }
  }
  const id = local.id;
  try {
    const current = connectionSettings();
    const values = connectionConfigValues({ ...current, endpoints: current.endpoints.map(endpoint => endpoint.id === id ? { ...endpoint, contextTokens: value as number | null } : endpoint) });
    // The window changes no key, so its save leaves every key as it is saved (lib/security/secretStore.ts): no blank, which could
    // remove a key this start could not open, and no unchanged key, which would re-encrypt the store for nothing and
    // refuse the window while another program holds that store. Only a key that moves under a new name, when the
    // single-endpoint form becomes a connection list, is written, as Save settings does.
    for (const name of Object.keys(values)) if (isSecretName(name) && (!values[name] || values[name] === (process.env[name] ?? "").trim())) delete values[name];
    const previous = legacyRequested(), mirrored = values.LLAMA_MAX_CTX;
    saveConfigValues(values);
    // As Save settings logs it: only this key's own value, when the copy changes.
    if (mirrored !== undefined && mirrored !== String(previous ?? "")) log("info", "config.llama_max_ctx_mirrored", { previous, window: Number(mirrored) || null });
    // The window is saved from here on: a failure to read its facts back must not report the save as failed, and a slow
    // hardware reading must not keep the answer past the control's timeout (it reads the facts again when they are missing).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const window = await Promise.race([localWindowFacts().catch(() => null), new Promise<null>(resolve => { timer = setTimeout(resolve, 5000, null); })]);
    clearTimeout(timer);
    return Response.json({ connection: connectionSettings().endpoints.find(endpoint => endpoint.id === id), window }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return failed(400, error instanceof Error ? error.message : String(error)); }
}
