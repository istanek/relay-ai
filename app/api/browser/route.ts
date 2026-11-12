import { browserViewStatus, endBrowserView, idParam } from "@/lib/integrations/browserView";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The live view of a conversation's browser session (lib/integrations/browserView.ts): its page, line and errors; POST ends it. */
const NO_STORE = { "cache-control": "no-store" };
const invalid = (error: string) => Response.json({ error }, { status: 400, headers: NO_STORE });

/** `?conversationId=` and optionally `&runId=`: then only that run's session. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams, conversationId = idParam(params.get("conversationId")), runId = params.has("runId") ? idParam(params.get("runId")) : undefined;
  if (!conversationId || runId === null) return invalid("A conversation id (and optionally a run id) is required.");
  return Response.json(browserViewStatus(conversationId, runId), { headers: NO_STORE });
}

/** `{ conversationId, runId?, action: "close" }`: End browser session. */
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Ending the browser session requires a same-origin JSON request." }, { status: 403, headers: NO_STORE });
  let body: { conversationId?: unknown; runId?: unknown; action?: unknown } | null;
  try { body = await request.json(); } catch { return invalid("Expected a JSON body."); }
  const conversationId = idParam(body?.conversationId), runId = body?.runId === undefined ? undefined : idParam(body.runId);
  if (!conversationId || runId === null || body?.action !== "close") return invalid("Send { conversationId, runId?, action: \"close\" }.");
  return Response.json(await endBrowserView(conversationId, runId), { headers: NO_STORE });
}
