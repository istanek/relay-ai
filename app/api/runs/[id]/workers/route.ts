import { getRun, listMessages } from "@/lib/storage/db";
import { delegatedRuns, workerResult } from "@/lib/team/delegation";
import { codingChildren } from "@/lib/team/codingOrchestrationState";
import { workerResponsePresentation } from "@/lib/team/workerResponsePresentation";
import { codingDispatchMessage } from "@/lib/team/codingTranscript";
import { splitHandle } from "@/lib/prompt/observations";
import { attemptActivities } from "@/lib/agent/attemptActivity";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parent = getRun(id);
  if (!parent) return Response.json({ error: "No such run." }, { status: 404 });
  const coding = new Set(codingChildren(id).map(run => run.id));
  const parentMessages = coding.size ? listMessages(parent.conversation_id).map(message => message.role === "tool" && message.name === "dispatch_coding_worker"
    ? { ...message, content: splitHandle(message.content).content } : message) : [];
  return Response.json({ activity: attemptActivities([id]).get(id), workers: delegatedRuns(id).map(run => {
    const messages = coding.has(run.id) ? listMessages(run.conversation_id) : null;
    return { ...run, answer: workerResult(run.id).slice(0, 20000), ...(messages ? {
      coding: true, parentMessageId: codingDispatchMessage(parentMessages, id, run), liveAnswer: messages.filter(row => row.run_id === run.id && row.role === "assistant" && ["active", "done"].includes(row.state))
        .map(row => row.content).filter(Boolean).join("\n\n").slice(0, 20000),
      ...workerResponsePresentation(messages, run.id),
    } : {}) };
  }) }, { headers: { "cache-control": "no-store" } });
}
