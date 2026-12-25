import { changeLocalModel, loadingWaitsForAgents, loadLocalModel, localModelAutoRestore, localServerState, saveLocalModelAutoRestore,
  stopLocalServer } from "@/lib/models/localModels";
import { listOfflineModels } from "@/lib/models/offlineModels";
import { decisionServerState, startDecisionServer, stopDecisionServer } from "@/lib/review/jevLocalServer";
import { db } from "@/lib/storage/db";
import { sameOriginJson } from "@/lib/security/http";
import { ensureLocalModelConnection } from "@/lib/models/localModelConnection";
import { connectionSettings } from "@/lib/models/connections";
import { localWindowFacts } from "@/lib/models/localWindowFacts";
import { usesVllm, vllmSettings } from "@/lib/models/vllmSettings";
import { loadVllm, vllmOfflineModels, updateVllmSettings } from "@/lib/models/vllmRuntime";

function busy() { return db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get(); }

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Loading a 17 GB model off a cold cache is minutes, not seconds.
export const maxDuration = 900;

export async function GET(request?: Request) {
  if (usesVllm()) {
    const server = await localServerState();
    const connection = connectionSettings().endpoints.find(item => item.type === "openai" && item.baseUrl.replace(/\/+$/, "") === server.baseUrl);
    return Response.json({ server, connection, models: vllmOfflineModels(), autoRestore: vllmSettings().autoRestore }, { headers: { "cache-control": "no-store" } });
  }
  // The decision model the app runs for Jev (lib/review/jevLocalServer.ts): its row in Local models asks by itself.
  if (request && new URL(request.url).searchParams.get("decision") === "1") {
    return Response.json({ decision: decisionServerState() }, { headers: { "cache-control": "no-store" } });
  }
  // This preference does not need model enumeration or a potentially slow local server probe.
  if (request && new URL(request.url).searchParams.get("preferences") === "1") return Response.json({ autoRestore: localModelAutoRestore() }, { headers: { "cache-control": "no-store" } });
  // Settings > Connections: what sets and limits the local server window. Reads no server.
  if (request && new URL(request.url).searchParams.get("window") === "1") return Response.json({ window: await localWindowFacts() }, { headers: { "cache-control": "no-store" } });
  const server = await localServerState();
  const normalize = (url: string) => url.replace("localhost", "127.0.0.1").replace(/\/+$/, "");
  const connection = connectionSettings().endpoints.find(item => item.type === "openai" && normalize(item.baseUrl) === normalize(server.baseUrl));
  const statusOnly = request && new URL(request.url).searchParams.get("status") === "1";
  return Response.json({ ...(!statusOnly ? { models: listOfflineModels() } : {}), server, connection, autoRestore: localModelAutoRestore() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  let input;
  try {
    input = await request.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid body");
  } catch {
    return Response.json({ error: "Expected a JSON object." }, { status: 400 });
  }
  if (input.action === "startup") {
    if (Object.keys(input).some(key => !["action", "autoRestore"].includes(key))) return Response.json({ error: "Unknown startup preference." }, { status: 400 });
    try { return Response.json({ autoRestore: usesVllm() ? updateVllmSettings({ ...vllmSettings(), autoRestore: input.autoRestore }).autoRestore : saveLocalModelAutoRestore(input.autoRestore) }); }
    catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
  }
  // A decision model runs beside the chat model in a process of its own, so neither action waits for running agents.
  if (input.action === "decision_start" || input.action === "decision_stop") {
    if (Object.keys(input).some(key => !["action", "file"].includes(key))) return Response.json({ error: "Unknown decision model field." }, { status: 400 });
    try {
      if (input.action === "decision_stop") await stopDecisionServer();
      else await startDecisionServer(typeof input.file === "string" && input.file.trim() ? input.file.trim() : undefined);
      return Response.json({ decision: decisionServerState(true) });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error), decision: decisionServerState(true) }, { status: 409 });
    }
  }
  if (input.action !== undefined) return Response.json({ error: "Unknown local model action." }, { status: 400 });
  if (loadingWaitsForAgents()) return Response.json({ error: "Wait for background agents to finish before reloading a local model." }, { status: 409 });
  const file = String(input.file ?? "").trim();
  if (!file) return Response.json({ error: "A model file is required." }, { status: 400 });

  if (usesVllm()) {
    try {
      const server = await loadVllm(file);
      const connection = connectionSettings().endpoints.find(item => item.type === "openai" && item.baseUrl.replace(/\/+$/, "") === server.baseUrl);
      return Response.json({ server, connection, models: vllmOfflineModels(), ...(server.error ? { error: server.error } : {}) }, { status: server.error ? 409 : 200 });
    } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409 }); }
  }

  try {
    const snapshot = listOfflineModels().find(model => model.file === file && model.format === "safetensors");
    if (snapshot) return Response.json({ error: snapshot.reason }, { status: 409 });
    const result = await changeLocalModel(async () => {
      const server = await loadLocalModel(file);
      if (!server.error && server.running && server.model) {
        const endpoint = ensureLocalModelConnection(server.baseUrl);
        const connection = connectionSettings().endpoints.find(item => item.id === endpoint.id);
        return { server, connection };
      }
      return { server };
    }, loadingWaitsForAgents());
    return Response.json({ models: listOfflineModels(), ...result, ...(result.server.error ? { error: result.server.error } : {}) }, { status: result.server.error ? 409 : 200 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 409 },
    );
  }
}

export async function DELETE() {
  if (busy()) return Response.json({ error: "Wait for background agents to finish before stopping a local model." }, { status: 409 });
  try {
    // Stop must also cancel an in-flight Load or startup restore.
    const result = await stopLocalServer();
    return Response.json({ ...result, models: usesVllm() ? vllmOfflineModels() : listOfflineModels(), server: await localServerState() });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409 }); }
}
