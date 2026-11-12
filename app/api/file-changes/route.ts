import { FileChangeConflict, getFileChange, listFileChanges, undoFileChange } from "@/lib/tools/fileChanges";
import { getRun } from "@/lib/storage/db";
import { sameOriginJson } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams, id = query.get("id");
    if (id) {
      const change = getFileChange(id);
      return change ? Response.json({ change }, { headers }) : Response.json({ error: "No such file change." }, { status: 404, headers });
    }
    const runId = query.get("runId");
    if (!runId || !getRun(runId)) return Response.json({ error: "No such run." }, { status: 404, headers });
    return Response.json({ ...listFileChanges(runId, query.has("path") ? query.get("path")! : undefined), coverage: "Recorded write_file and edit_file actions only; shell, external edits and binary changes are not text Undo." }, { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Cannot read file changes." }, { status: 400, headers }); }
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403, headers });
  try {
    const body = await request.json();
    if (body?.action !== "undo" || typeof body.id !== "string" || !(body.expectedAfterHash === null || typeof body.expectedAfterHash === "string" && /^[a-f0-9]{64}$/.test(body.expectedAfterHash))) {
      return Response.json({ error: "Choose a recorded change and its saved SHA-256 before using Undo." }, { status: 400, headers });
    }
    if (!getFileChange(body.id)) return Response.json({ error: "No such file change." }, { status: 404, headers });
    return Response.json({ change: undoFileChange(body.id, body.expectedAfterHash) }, { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Cannot undo this file change." }, { status: error instanceof FileChangeConflict ? 409 : 400, headers }); }
}
