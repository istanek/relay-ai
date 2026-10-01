import type { Endpoint } from "./provider";

export function providerHeaders(endpoint: Endpoint): Record<string, string> {
  return endpoint.type === "anthropic"
    ? { "x-api-key": endpoint.apiKey, "anthropic-version": "2023-06-01" }
    : { authorization: `Bearer ${endpoint.apiKey}` };
}

export function isOllamaEndpoint(endpoint: Pick<Endpoint, "type" | "baseUrl">): boolean {
  return endpoint.type === "ollama" || new URL(endpoint.baseUrl).hostname.toLowerCase() === "ollama.com";
}

/** Known hosted APIs do not accept the local servers' thinking extensions. */
export function hostedProtocol(endpoint: Pick<Endpoint, "baseUrl">): "openai" | "xai" | "openrouter" | null {
  const host = new URL(endpoint.baseUrl).hostname.toLowerCase();
  if (host === "api.openai.com") return "openai";
  if (host === "api.x.ai") return "xai";
  if (host === "openrouter.ai") return "openrouter";
  return null;
}
