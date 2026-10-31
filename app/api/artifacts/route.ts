import { getRun } from "@/lib/db";
import { workspaceRoot } from "@/lib/workspace";
import { openableArtifactPath, readImageArtifact } from "@/lib/artifacts";
import { sameOriginJson } from "@/lib/http";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { extname } from "node:path";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function rootFor(runId: string | null, expected: string | null) {
  const run = runId ? getRun(runId) : null;
  if (runId && !run) throw new Error("No such run.");
  const root = run?.workspace ?? workspaceRoot();
  if (expected && expected !== root) throw new Error("Workspace changed. Reopen the file from Workspace.");
  return root;
}
export async function GET(request: Request) {
  try {
    const q = new URL(request.url).searchParams;
    const image = readImageArtifact(q.get("file") || "", rootFor(q.get("runId"), q.get("root")));
    return new Response(new Uint8Array(image.bytes), { headers: { "content-type": image.mime, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "x-artifact-sha256": image.sha256 } });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    const root = rootFor(body.runId || null, body.root || null);
    const path = openableArtifactPath(String(body.file || ""), root);
    if (body.sha256 !== undefined) {
      if (typeof body.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(body.sha256)) throw new Error("Invalid recorded file hash.");
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(/* turbopackIgnore: true */ path)) hash.update(chunk);
      if (hash.digest("hex") !== body.sha256.toLowerCase()) throw new Error("This file changed since this run. Review its current contents in Workspace before opening it.");
    }
    if ([".html", ".htm"].includes(extname(path).toLowerCase())) {
      const openHtml = (globalThis as { __sparkChatOpenHtml?: (path: string, root: string) => Promise<{ url: string; preview: string }> }).__sparkChatOpenHtml;
      if (!openHtml) throw new Error("Opening a website preview requires the Relay AI desktop app.");
      return Response.json({ opened: true, ...await openHtml(path, root) });
    }
    const open = (globalThis as { __sparkChatOpenFile?: (path: string) => Promise<string> }).__sparkChatOpenFile;
    if (!open) throw new Error("Opening a file requires the Spark desktop app.");
    const error = await open(path);
    if (error) throw new Error(error);
    return Response.json({ opened: true });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
