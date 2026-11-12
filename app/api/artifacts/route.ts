import { getRun } from "@/lib/storage/db";
import { workspaceRoot } from "@/lib/tools/workspace";
import { openableArtifactPath, readImageArtifact, readPdfArtifact } from "@/lib/tools/artifacts";
import { sameOriginJson } from "@/lib/security/http";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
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
    const file = q.get("file") || "", root = rootFor(q.get("runId"), q.get("root"));
    if (/\.pdf$/i.test(file)) {
      const pdf = readPdfArtifact(file, root);
      if (q.has("sha256") && q.get("sha256") !== pdf.sha256) throw new Error("This PDF changed since it was reviewed. Reopen it from Workspace before downloading it.");
      if (q.get("info") === "1") return Response.json({ name: pdf.name, bytes: pdf.bytes.length, sha256: pdf.sha256 }, { headers: { "cache-control": "no-store" } });
      const filename = encodeURIComponent(pdf.name).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
      return new Response(new Uint8Array(pdf.bytes), { headers: { "content-type": pdf.mime, "content-disposition": `attachment; filename="document.pdf"; filename*=UTF-8''${filename}`, "content-length": String(pdf.bytes.length), "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "x-artifact-sha256": pdf.sha256 } });
    }
    const image = readImageArtifact(file, root);
    return new Response(new Uint8Array(image.bytes), { headers: { "content-type": image.mime, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "x-artifact-sha256": image.sha256 } });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    const path = openableArtifactPath(String(body.file || ""), rootFor(body.runId || null, body.root || null));
    if (body.sha256 !== undefined) {
      if (typeof body.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(body.sha256)) throw new Error("Invalid recorded file hash.");
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(/* turbopackIgnore: true */ path)) hash.update(chunk);
      if (hash.digest("hex") !== body.sha256.toLowerCase()) throw new Error("This file changed since this run. Review its current contents in Workspace before opening it.");
    }
    const open = (globalThis as { __sparkChatOpenFile?: (path: string) => Promise<string> }).__sparkChatOpenFile;
    if (!open) throw new Error("Opening a file requires the Spark desktop app.");
    const error = await open(path);
    if (error) throw new Error(error);
    return Response.json({ opened: true });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
