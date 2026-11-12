import { browserViewFrame, idParam } from "@/lib/integrations/browserView";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The live view's newest frame above `after` as a JPEG, or 204 when there is none yet (lib/integrations/browserView.ts); with
 * `runId`, only that run's session. Asking renews the viewer's 3 s lease in main; frames are never stored, so every
 * response is no-store.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams, conversationId = idParam(params.get("conversationId")), runId = params.has("runId") ? idParam(params.get("runId")) : undefined;
  if (!conversationId || runId === null) return Response.json({ error: "A conversation id (and optionally a run id) is required." }, { status: 400, headers: { "cache-control": "no-store" } });
  const after = Number(params.get("after") ?? 0), frame = browserViewFrame(conversationId, Number.isSafeInteger(after) && after >= 0 ? after : 0, runId);
  if (!frame) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return new Response(new Uint8Array(frame.jpeg), { headers: { "content-type": "image/jpeg", "cache-control": "no-store", "x-spark-frame-seq": String(frame.seq),
    "x-spark-frame-size": `${frame.width}x${frame.height}` } });
}
