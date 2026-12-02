import { resolveConnectionDraft } from "@/lib/models/connections";
import { listModels } from "@/lib/models/modelDiscovery";
import { clearModelListings, missingModels, parseListedModels } from "@/lib/models/modelAvailability";
import { bots } from "@/lib/team/bots";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Wanted = { name: string; model: string };
const isWanted = (item: unknown): item is Wanted => typeof (item as Wanted)?.name === "string" && typeof (item as Wanted)?.model === "string";
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    const endpoint = resolveConnectionDraft(body);
    // The window each listed model reports, from the same answer the names come from: one request to each address.
    const contexts: Record<string, number> = {};
    const result = await listModels(endpoint, undefined, list => {
      for (const item of parseListedModels(list)) if (item.context) contexts[item.id] ??= item.context;
    });
    // The test asks the server again, so what a run and Continue remember of this connection is forgotten with it.
    clearModelListings();
    // Models the connection's users depend on: the default model the editor names, and the bots set to this connection.
    const named = Array.isArray(body?.wanted) ? body.wanted.filter(isWanted) : [];
    const users = bots().filter(bot => bot.endpoint === endpoint.id && bot.model).map(bot => ({ name: `bot ${bot.name}`, model: bot.model! }));
    const missing = missingModels(result.models, [...named, ...users], endpoint.model);
    // skipped: addresses of a connection with several that listed nothing while another one did.
    const answer = { models: result.models, error: result.error, missing, contexts: result.error ? {} : contexts, skipped: result.skipped ?? [] };
    return Response.json(answer, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Connection test failed." }, { status: 400 }); }
}
