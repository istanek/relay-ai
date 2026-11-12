import type { ConnectionSettings } from "../types";

type Connection = ConnectionSettings["endpoints"][number];
export type RemoteConnectionDraft = Pick<Connection, "label" | "baseUrl" | "type" | "model"> & { apiKey?: string };
export const remoteModelServers = {
  ollama: { label: "Ollama", port: 11434, type: "ollama" },
  llama: { label: "llama.cpp", port: 8080, type: "openai" },
  vllm: { label: "vLLM", port: 8000, type: "openai" },
  lmstudio: { label: "LM Studio", port: 1234, type: "openai" },
  custom: { label: "OpenAI-compatible", port: 8000, type: "openai" },
} as const;
export type RemoteModelServer = keyof typeof remoteModelServers;

/** Owned by the settings editor so section switches cannot discard a pending connection. */
export type RemoteConnectionForm = { peerId: string; server: RemoteModelServer; url: string; name: string; key: string };
export const emptyRemoteConnectionForm = (): RemoteConnectionForm => ({ peerId: "", server: "ollama", url: "", name: "", key: "" });
export const hasRemoteConnectionForm = (form: RemoteConnectionForm) => Boolean(form.url.trim() || form.name.trim() || form.key.trim());
export function remoteConnectionFromForm(form: RemoteConnectionForm): RemoteConnectionDraft {
  return { label: form.name.trim() || `${remoteModelServers[form.server].label} - Tailscale`, baseUrl: remoteServerUrl(form.url),
    type: remoteModelServers[form.server].type, model: "", ...(form.key ? { apiKey: form.key } : {}) };
}

/** Stage a new connection without mutating the saved baseline or reusing its credentials. */
export function appendRemoteConnection(connections: ConnectionSettings, draft: RemoteConnectionDraft, reserved: Pick<Connection, "id">[]) {
  if (connections.endpoints.length >= 16) throw new Error("Remove an unused connection before adding another.");
  const duplicate = connections.endpoints.find(endpoint => endpoint.type === draft.type && endpoint.baseUrl.replace(/\/+$/, "") === draft.baseUrl);
  if (duplicate) throw new Error(`This server already exists as ${duplicate.label}. Edit that connection instead.`);
  const endpoint: Connection = { ...draft, id: nextRemoteConnectionId([...connections.endpoints, ...reserved]), keyConfigured: false, contextTokens: null, reasoning: "auto" };
  return { connections: { ...connections, endpoints: [...connections.endpoints, endpoint] }, endpoint };
}

/** Port suggestions, not discovered services. A host is never interpreted as a URL or path. */
export function remoteModelUrl(host: string, server: RemoteModelServer): string {
  const value = host.trim().replace(/\.$/, "");
  if (!value || /[\s/@?#\\]/.test(value)) throw new Error("Choose a device or enter the full server URL below.");
  const authority = value.includes(":") && !value.startsWith("[") ? `[${value}]` : value;
  const url = new URL(`http://${authority}:${remoteModelServers[server].port}/v1`);
  return url.toString();
}

/** Never reuse an existing connection ID: the server uses IDs to look up stored keys. */
export function nextRemoteConnectionId(endpoints: Pick<Connection, "id">[]): string {
  const ids = new Set(endpoints.map(endpoint => endpoint.id.toLowerCase().replace(/[^a-z0-9]/g, "_")));
  let id = "tailscale", index = 2;
  while (ids.has(id)) id = `tailscale_${index++}`;
  return id;
}

/** Client convenience validation; resolveConnectionDraft remains authoritative on save/test. */
export function remoteServerUrl(value: string): string {
  const raw = value.trim();
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Enter a full server URL, including http:// or https://."); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /[\r\n\0#$'"`\\]/.test(raw) || raw.length > 2048) {
    throw new Error("Use an HTTP(S) server URL without credentials, query parameters or fragments.");
  }
  return raw.replace(/\/+$/, "");
}
