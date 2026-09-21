import { changeLocalModel, loadLocalModel, localServerState, stopLocalServer } from "@/lib/localModels";
import { listOfflineModels } from "@/lib/offlineModels";
import { db } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";

function busy() { return db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get(); }

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Loading a 17 GB model off a cold cache is minutes, not seconds.
export const maxDuration = 900;

export async function GET() {
  return Response.json({ models: listOfflineModels(), server: await localServerState() });
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  if (busy()) return Response.json({ error: "Wait for background agents to finish before reloading a local model." }, { status: 409 });
  let file = "";
  try {
    file = String((await request.json())?.file ?? "").trim();
  } catch {
    return Response.json({ error: "Expected a JSON body with a file." }, { status: 400 });
  }
  if (!file) return Response.json({ error: "A model file is required." }, { status: 400 });

  try {
    const snapshot = listOfflineModels().find(model => model.file === file && model.format === "safetensors");
    if (snapshot) return Response.json({ error: snapshot.reason }, { status: 409 });
    const server = await changeLocalModel(() => loadLocalModel(file));
    return Response.json({ models: listOfflineModels(), server });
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
    const result = await changeLocalModel(() => stopLocalServer());
    return Response.json({ ...result, models: listOfflineModels(), server: await localServerState() });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409 }); }
}
