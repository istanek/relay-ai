import { pendingApprovals, decideApproval } from "@/lib/toolApprovals";
import { sameOriginJson } from "@/lib/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const conversationId = new URL(request.url).searchParams.get("conversationId");
  return Response.json({ approvals: conversationId ? pendingApprovals(conversationId) : [] }, { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Approval requires a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    if (typeof body.id !== "string" || typeof body.runId !== "string" || typeof body.approved !== "boolean") throw new Error("Invalid approval decision.");
    decideApproval(body.id, body.runId, body.approved);
    return Response.json({ ok: true });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 }); }
}
