import { getRun } from "@/lib/db";
import { receiptReviewSummary } from "@/lib/reviewPresentation";
import { maskKnownSecrets } from "@/lib/secretValues";
import { jevUsageForRun } from "@/lib/jevUsage";
import { recoverWorkspaceWriters } from "@/lib/toolOperations";
import { runWithCurrentOperations } from "@/lib/runOperationView";
import { taskReportForRun } from "@/lib/taskReport";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const run = getRun(id);
  if (!run) return Response.json({ error: "No such run." }, { status: 404 });
  if (!run.receipt) return Response.json({ error: "This run has no completed record yet." }, { status: 409 });
  recoverWorkspaceWriters();
  const receipt = JSON.parse(runWithCurrentOperations(run).receipt!);
  // The badge Run details shows beside the status: an exported completed run Jev could not verify says "Jev: not verified".
  const review = receiptReviewSummary(receipt);
  // Include terminal errors even for older saved receipts that predate this field. A downloaded receipt leaves the
  // app, so a key that reached a command line or an error text is removed by value (lib/secretValues.ts).
  return new Response(maskKnownSecrets(JSON.stringify({ run: { id: run.id, started: run.started, ended: run.ended,
    status: run.status, ...(review ? { review: { label: review.label, detail: review.detail } } : {}), error: run.error, endpoint: run.endpoint, model: run.model },
    receipt: { ...receipt, jevUsage: jevUsageForRun(id), taskHistory: taskReportForRun(id), ...(run.error ? { error: run.error } : {}) } }, null, 2)), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="run-${id.replace(/[^A-Za-z0-9_-]/g, "")}.json"` },
  });
}
