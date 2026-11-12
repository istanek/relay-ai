import { cancelChatCommand, commandId, CommandConflict } from "@/lib/agent/userCommands";
import { stopRun } from "@/lib/agent/runs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (typeof body.commandId !== "string" || typeof body.conversationId !== "string") throw new Error("Choose the message to stop.");
    const result = cancelChatCommand(body.conversationId, commandId(body.commandId));
    if (result.runId && result.cancelled) {
      try { stopRun(result.runId); }
      catch { /* Durable cancellation already committed; a different owner observes it at admission. */ }
    }
    return Response.json(result);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error), ...(error instanceof CommandConflict ? { code: error.code } : {}) }, { status: error instanceof CommandConflict ? 409 : 400 });
  }
}
