import { sameOriginJson } from "@/lib/security/http";
import { workspaceRoot } from "@/lib/tools/workspace";
import { deleteProjectKnowledge, listProjectKnowledge, ProjectKnowledgeError, projectKnowledgeWorkspace, saveProjectKnowledge, shareProjectKnowledge } from "@/lib/memory/projectKnowledge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const workspace = (value: unknown) => projectKnowledgeWorkspace(value === undefined || value === null ? workspaceRoot() : value);
function failure(error: unknown) {
  if (error instanceof ProjectKnowledgeError) return Response.json({ error: error.message, code: error.code }, { status: error.code === "conflict" ? 409 : 400, headers });
  return Response.json({ error: "Project knowledge could not be updated. Refresh and try again.", code: "invalid" }, { status: 400, headers });
}
export async function GET(request: Request) {
  try {
    const root = workspace(new URL(request.url).searchParams.get("workspace"));
    return Response.json({ workspace: root, notes: listProjectKnowledge(root) }, { headers });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON.", code: "forbidden" }, { status: 403, headers });
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProjectKnowledgeError("Expected a project knowledge action.");
    const root = workspace(body.workspace);
    if (body.action === "save") return Response.json({ note: saveProjectKnowledge(root, body) }, { headers });
    if (body.action === "share-note") return Response.json({ note: shareProjectKnowledge(root, body) }, { headers });
    if (body.action === "delete") return Response.json(deleteProjectKnowledge(root, body.id, body.expectedRevision), { headers });
    throw new ProjectKnowledgeError("Unknown project knowledge action.");
  } catch (error) { return failure(error); }
}
