import { settingsStep } from "@/lib/storage/settingsRevision";
import { cancelDownload, checkModelDownload, checkModelImageSupport, discardDownload, prepareModelImageSupport, ModelFitWarning, hubManifest, librarySettings, listDownloads,
  resumeDownload, saveLibrarySettings, searchHubModels, startModelDownload } from "@/lib/models/modelLibrary";
import { changeLocalModel, importLocalModel, listLocalModels } from "@/lib/models/localModels";
import { deleteOfflineModel, setExternalModelVisible } from "@/lib/models/offlineModels";
import { sameOriginJson } from "@/lib/security/http";
import { decisionModelInUse } from "@/lib/review/jevLocalServer";
import { cancelRuntimeSetup, runtimeUpdateStatus, startRuntimeSetup, startRuntimeUpdate } from "@/lib/models/nativeRuntime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const q = new URL(request.url).searchParams;
    if (q.has("repo")) return Response.json(await hubManifest(q.get("repo")!, "main", request.signal));
    if (q.has("search")) return Response.json({ models: await searchHubModels(q.get("search")!, q.get("format") === "safetensors" ? "safetensors" : "gguf", q.get("author") || "", request.signal) });
    // Which llama.cpp build is installed and whether a newer one exists. Cached upstream and never installs anything.
    if (q.has("runtime")) return Response.json(await runtimeUpdateStatus(request.signal, q.get("fresh") === "1"), { headers: { "cache-control": "no-store" } });
    return Response.json({ settings: librarySettings(), downloads: listDownloads(), externalModels: listLocalModels({ includeHiddenExternal: true }).filter(model => model.external) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    if (body.action === "delete-model") {
      // Also while that model's server is being stopped: its process has the file open until it has ended.
      if (decisionModelInUse(String(body.file || ""))) throw new Error("Stop the decision model before deleting its files.");
      return Response.json(await changeLocalModel(() => deleteOfflineModel(String(body.file || ""))));
    }
    if (body.action === "hide-model" || body.action === "show-model") return Response.json(await changeLocalModel(() => setExternalModelVisible(String(body.file || ""), body.action === "show-model")));
    if (body.action === "install-runtime") return Response.json({ native: startRuntimeSetup() });
    if (body.action === "cancel-runtime") return Response.json({ native: cancelRuntimeSetup() });
    // Deliberate: a newer llama.cpp build can change how a model behaves, so nothing updates on its own.
    if (body.action === "update-runtime") return Response.json({ native: startRuntimeUpdate() });
    // The library's token is a saved secret: the step keeps the settings editor's draft savable (settingsStep).
    if (body.action === "settings") {
      const saved = await settingsStep(() => saveLibrarySettings(body));
      return Response.json({ settings: saved.value, settingsStep: saved.settingsStep });
    }
    if (body.action === "check-fit") return Response.json({ assessment: await checkModelDownload(String(body.repo || ""), String(body.revision || ""), body.format, body.file, request.signal, body.refresh === true) }, { headers: { "cache-control": "no-store" } });
    if (body.action === "check-image-support") return Response.json({ assessment: await checkModelImageSupport(String(body.file || ""), request.signal) }, { headers: { "cache-control": "no-store" } });
    if (body.action === "prepare-image-support") return Response.json({ job: await changeLocalModel(() => prepareModelImageSupport(String(body.file || ""), { acknowledgeRisk: body.acknowledgeRisk === true })) });
    if (body.action === "download") return Response.json({ job: await startModelDownload(String(body.repo || ""), String(body.revision || ""), body.format, body.file, { runtime: String(body.runtime || "llama"), autoSetup: body.autoSetup !== false, acknowledgeRisk: body.acknowledgeRisk === true }) });
    if (body.action === "cancel") return Response.json(cancelDownload(String(body.id || "")));
    if (body.action === "pause") return Response.json(cancelDownload(String(body.id || ""), { pause: true }));
    if (body.action === "resume") return Response.json({ job: await resumeDownload(String(body.id || "")) });
    if (body.action === "discard") return Response.json(await discardDownload(String(body.id || "")));
    if (body.action === "import") return Response.json({ job: await importLocalModel(String(body.file || "")) });
    throw new Error("Unknown model library action.");
  } catch (error) { return Response.json({ error: (error as Error).message, ...(error instanceof ModelFitWarning ? { assessment: error.assessment } : {}) }, { status: error instanceof ModelFitWarning ? 409 : 400 }); }
}
