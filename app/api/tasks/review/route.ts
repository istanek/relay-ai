import { sameOriginJson } from "@/lib/security/http";
import { reviewTask, TaskReviewError } from "@/lib/team/taskReview";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Review requires a same-origin JSON request." }, { status: 403 });
  try {
    const raw = await request.text();
    if (raw.length > 40000) throw new TaskReviewError("Task details are too long.");
    let body;
    try { body = JSON.parse(raw); } catch { throw new TaskReviewError("Expected task details as JSON."); }
    return Response.json({ review: await reviewTask(body, request.signal) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof TaskReviewError ? error.message : "Could not review this task. Your instructions are unchanged." }, { status: error instanceof TaskReviewError ? error.status : 500 });
  }
}
