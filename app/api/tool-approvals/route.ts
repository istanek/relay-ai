import { pendingApprovals, decideApproval } from "@/lib/toolApprovals";
import { harnessSettings, saveHarnessSettings } from "@/lib/harnessSettings";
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
    // Approving from the card can also turn the pauses off, which is where the question is actually being asked.
    // Only together with an approval: a rejection is about this action, never about the setting.
    if (body.stopAsking === true) {
      if (body.approved !== true) throw new Error("Turning the pauses off applies to an approval, not to a rejection.");
      saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
    }
    decideApproval(body.id, body.runId, body.approved);
    return Response.json({ ok: true, approvalMode: harnessSettings().approvalMode });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 }); }
}
