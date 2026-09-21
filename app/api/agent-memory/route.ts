import { agentDocument, agentHome, exportAgentMemories, forgetAgentMemory, listAgentMemories, putAgentMemory, saveAgentDocument, searchSessions, type AgentDocument } from "@/lib/agentMemory";
import { db } from "@/lib/db";
import { learningEnabled, setLearningEnabled } from "@/lib/learning";
import { sameOriginJson } from "@/lib/http";
import { workspaceRoot } from "@/lib/workspace";
import { isAbsolute, resolve } from "node:path";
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
    const query = new URL(request.url).searchParams, root = workspace(query.get("workspace"));
    if (query.has("search")) return Response.json(searchSessions({ query: query.get("search") || undefined, conversationId: query.get("conversation") || undefined, page: Number(query.get("page")) || 1,
      messageId: query.get("message") || undefined, offset: Number(query.get("offset")) || 0 }), { headers });
    const documents = [agentDocument("SOUL.md"), agentDocument("USER.md")];
    exportAgentMemories();
    const journal = db().prepare("SELECT j.run_id, j.created, j.content, r.conversation_id, r.status FROM agent_journal j JOIN runs r ON r.id = j.run_id WHERE lower(j.workspace) = lower(?) ORDER BY j.created DESC LIMIT 20").all(root);
    return Response.json({ home: agentHome(), workspace: root, documents, memories: listAgentMemories(root), journal, automaticLearning: learningEnabled() }, { headers });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json(), root = workspace(body.workspace);
    if (body.action === "learning") { if (typeof body.enabled !== "boolean") throw new Error("Expected enabled flag."); setLearningEnabled(body.enabled); return Response.json({ automaticLearning: learningEnabled() }, { headers }); }
    if (body.action === "document") {
      if (!["SOUL.md", "USER.md"].includes(body.name)) throw new Error("Unknown document.");
      return Response.json({ document: saveAgentDocument(body.name as AgentDocument, body.content, body.sha256) }, { headers });
    }
    if (body.action === "remember") {
      if (!["global", "workspace"].includes(body.scope)) throw new Error("Choose a memory scope.");
      return Response.json({ note: putAgentMemory(body, root) }, { headers });
    }
    if (body.action === "forget") return Response.json(forgetAgentMemory(String(body.id || ""), root, Number(body.expectedUpdated)), { headers });
    throw new Error("Unknown memory action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
}
