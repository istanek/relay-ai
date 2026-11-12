import { getRun } from "@/lib/storage/db";
import { runMemoryActivity } from "@/lib/memory/memoryRecall";
import { pendingRunLearning } from "@/lib/memory/runLearning";
import { maskKnownSecrets } from "@/lib/security/secretValues";
import { getBot } from "@/lib/team/bots";
import { runFamilyIds } from "@/lib/agent/runFamily";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!getRun(id)) return Response.json({ error: "No such run." }, { status: 404 });
  const runs = runFamilyIds(id);
  const botName = (id: string) => { try { return getBot(id).name; } catch { return id; } };
  const activity = runs.flatMap(runId => runMemoryActivity(runId).map(item => ({ ...item, botName: botName(item.botId),
    learning: item.learning?.status === "pending" && !pendingRunLearning(runId) ? { ...item.learning, status: "interrupted" } : item.learning })));
  return new Response(maskKnownSecrets(JSON.stringify({ activity, pending: runs.some(runId => pendingRunLearning(runId)) })),
    { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
