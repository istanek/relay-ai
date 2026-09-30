import { readConfig } from "@/lib/provider";
import { listModels } from "@/lib/modelDiscovery";
import { discoverOllama } from "@/lib/ollamaDiscovery";
import { savedModelChoice } from "@/lib/modelChoice";
import { localServerConnection } from "@/lib/localModelConnection";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request?: Request) {
  const { endpoints, defaultModel } = readConfig();
  const localServer = localServerConnection(endpoints)?.id;
  const [listed, discovered] = await Promise.all([Promise.all(endpoints.map(async endpoint => {
    const result = await listModels(endpoint);
    if (endpoint.model && !result.models.includes(endpoint.model)) result.models.unshift(endpoint.model);
    // The model menu's Reasoning control names the connection's choice and offers On/Off for the app's llama-server.
    return { ...result, ...(endpoint.reasoning ? { reasoning: endpoint.reasoning } : {}), ...(endpoint.id === localServer ? { localServer: true } : {}) };
  })), discoverOllama(Boolean(request && new URL(request.url).searchParams.get("refresh") === "1"))]);
  const origin = (url: string) => new URL(url.replace("localhost", "127.0.0.1")).origin;
  const network = discovered.filter(item => !endpoints.some(endpoint => origin(endpoint.baseUrl) === origin(item.baseUrl)));
  const local = (item: typeof listed[number]) => item.type === "openai" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(item.baseUrl).hostname);
  return Response.json({ endpoints: [...listed.filter(local), ...listed.filter(item => !local(item) && item.type === "ollama" && new URL(item.baseUrl).protocol === "http:"), ...network,
    ...listed.filter(item => !local(item) && !(item.type === "ollama" && new URL(item.baseUrl).protocol === "http:"))], defaultModel, savedChoice: savedModelChoice() }, { headers: { "cache-control": "no-store" } });
}
