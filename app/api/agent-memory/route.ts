import { agentDocument, agentHome, exportAgentMemories, forgetAgentMemory, listAgentJournal, listAgentMemories, memoryBotId, putAgentMemory, saveAgentDocument, searchSessions, type AgentDocument } from "@/lib/memory/agentMemory";
import { discardArchivedMemory, listArchivedMemories, restoreAgentMemory } from "@/lib/memory/agentMemory";
import { learningEnabled, setLearningEnabled } from "@/lib/memory/learning";
import { sameOriginJson } from "@/lib/security/http";
import { workspaceRoot } from "@/lib/tools/workspace";
import { isAbsolute, resolve } from "node:path";
import { listLearnedProcedures, reviseLearnedProcedure } from "@/lib/memory/learnedProcedures";
import { semanticRecallEnabled } from "@/lib/memory/memoryRecall";
import { setSetting } from "@/lib/storage/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
function workspace(value: unknown) {
  if (value === undefined || value === null || value === "") return workspaceRoot();
  if (typeof value !== "string" || !isAbsolute(value) || value.length > 2048) throw new Error("Expected an absolute workspace folder.");
  return resolve(value);
}
export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams, root = workspace(query.get("workspace")), botId = memoryBotId(query.get("botId") || "spark");
    if (query.has("search")) return Response.json(searchSessions({ botId, query: query.get("search") || undefined, conversationId: query.get("conversation") || undefined, page: Number(query.get("page")) || 1,
      messageId: query.get("message") || undefined, offset: Number(query.get("offset")) || 0 }), { headers });
    const documents = [agentDocument("SOUL.md"), agentDocument("USER.md")];
    exportAgentMemories(botId);
    const journal = listAgentJournal(botId);
    return Response.json({ home: agentHome(), botId, workspace: root, documents, memories: listAgentMemories(root, "", botId), journal,
      archived: listArchivedMemories(root, botId),
      automaticLearning: learningEnabled(botId), semanticRecall: semanticRecallEnabled(botId), procedures: listLearnedProcedures(root, botId) }, { headers });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json(), root = workspace(body.workspace), botId = memoryBotId(body.botId || "spark");
    if (body.action === "learning") { if (typeof body.enabled !== "boolean") throw new Error("Expected enabled flag."); setLearningEnabled(body.enabled, botId); return Response.json({ automaticLearning: learningEnabled(botId) }, { headers }); }
    if (body.action === "semantic-recall") { if (typeof body.enabled !== "boolean") throw new Error("Expected enabled flag."); setSetting(`memory.semanticRecall.${botId}`, String(body.enabled)); return Response.json({ semanticRecall: body.enabled }, { headers }); }
    if (body.action === "procedure") {
      if (!["archive", "restore"].includes(body.operation)) throw new Error("Choose archive or restore.");
      return Response.json({ procedure: reviseLearnedProcedure(String(body.id), root, botId, Number(body.expectedRevision), body.operation) }, { headers });
    }
    if (body.action === "document") {
      if (!["SOUL.md", "USER.md"].includes(body.name)) throw new Error("Unknown document.");
      return Response.json({ document: saveAgentDocument(body.name as AgentDocument, body.content, body.sha256) }, { headers });
    }
    if (body.action === "remember") {
      if (!["global", "workspace"].includes(body.scope)) throw new Error("Choose a memory scope.");
      return Response.json({ note: putAgentMemory(body, root, undefined, botId) }, { headers });
    }
    if (body.action === "forget") return Response.json(forgetAgentMemory(String(body.id || ""), root, Number(body.expectedUpdated), botId), { headers });
    // A note the app's upkeep set aside (lib/memory/memoryUpkeep.ts): put it back as it was, or delete it for good.
    if (body.action === "restore-note") return Response.json({ note: restoreAgentMemory(String(body.id || ""), root, botId) }, { headers });
    if (body.action === "discard-note") return Response.json(discardArchivedMemory(String(body.id || ""), root, botId), { headers });
    throw new Error("Unknown memory action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
}
