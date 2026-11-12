import { resolveOllamaSearchKey } from "@/lib/models/connections";
import { searchOllama } from "@/lib/tools/search";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected a same-origin JSON request." }, { status: 403 });
  try {
    const draft = await request.json();
    if (draft?.searchProvider !== "ollama") throw new Error("Choose Ollama to test this search connection.");
    const results = await searchOllama("Ollama", 1, request.signal, resolveOllamaSearchKey(draft));
    return Response.json({ provider: "ollama", resultCount: results.length }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Search connection test failed." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
}
