import { readConfig } from "@/lib/models/provider";
import { listModels } from "@/lib/models/modelDiscovery";
import { discoverOllama } from "@/lib/models/ollamaDiscovery";
import { savedModelChoice } from "@/lib/models/modelChoice";
import { localServerConnection } from "@/lib/models/localModelConnection";
import { menuThinking } from "@/lib/models/modelContext";
import { connectionUrls } from "@/lib/models/modelAvailability";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request?: Request) {
  const { endpoints, defaultModel, enableThinking } = readConfig();
  const localServer = localServerConnection(endpoints)?.id;
  // LLM_ENABLE_THINKING=false makes Auto mean Off everywhere; the model menu says so.
  const legacy = enableThinking ? {} : { thinkingOff: true };
  const [listed, discovered] = await Promise.all([Promise.all(endpoints.map(async endpoint => {
    const result = await listModels(endpoint);
    if (endpoint.model && !result.models.includes(endpoint.model)) result.models.unshift(endpoint.model);
    // The model menu's Reasoning control names the connection's choice, offers On/Off for the app's llama-server (Off to
    // High where it caps thinking) and says what the selected model really gets, from what the server reports about its thinking.
    const thinking = result.models.length ? await menuThinking(endpoint, result.models) : undefined;
    return { ...result, ...(endpoint.reasoning ? { reasoning: endpoint.reasoning } : {}), ...(endpoint.id === localServer ? { localServer: true } : {}), ...legacy, ...(thinking ? { thinking } : {}) };
  })), discoverOllama(Boolean(request && new URL(request.url).searchParams.get("refresh") === "1"))]);
  const origin = (url: string) => new URL(url.replace("localhost", "127.0.0.1")).origin;
  const network = discovered.filter(item => !endpoints.some(endpoint => connectionUrls(endpoint).some(url => origin(url) === origin(item.baseUrl)))).map(item => ({ ...item, ...legacy }));
  const local = (item: typeof listed[number]) => item.type === "openai" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(item.baseUrl).hostname);
  return Response.json({ endpoints: [...listed.filter(local), ...listed.filter(item => !local(item) && item.type === "ollama" && new URL(item.baseUrl).protocol === "http:"), ...network,
    ...listed.filter(item => !local(item) && !(item.type === "ollama" && new URL(item.baseUrl).protocol === "http:"))], defaultModel, savedChoice: savedModelChoice() }, { headers: { "cache-control": "no-store" } });
}
