/**
 * What a model server's /props said it is. A llama.cpp router (llama-server started with several models, the llama.cpp
 * port of NVIDIA PAIR) answers `"role":"router"`: each of its models runs in a server of its own behind the one port,
 * on this machine or on another. Its models therefore do not share one slot (lib/models/inferenceAdmission.ts), its
 * /props carries no chat template or window, which /props?model=<ID> has (lib/models/modelContext.ts), and it serves
 * only the models it lists (lib/models/modelAvailability.ts).
 */
const shared = globalThis as typeof globalThis & { relayModelRouters?: Set<string> };
// On globalThis: a run's discovery and the model menu's route are separate server chunks of one process.
const routers = shared.relayModelRouters ??= new Set<string>();

/** A model server named by one of the three loopback names; they are one host. */
export const loopbackName = (hostname: string): boolean => /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(hostname);

/** One model server by protocol, host and port, every loopback name as one host. No path, query or credentials are kept. */
export function serverId(input: string | URL): string {
  const url = new URL(input);
  const host = loopbackName(url.hostname) ? "loopback" : url.hostname.toLowerCase();
  return `${url.protocol}//${host}:${url.port || (url.protocol === "https:" ? "443" : "80")}`;
}

export const isRouterProps = (props: unknown): boolean => (props as { role?: unknown } | null)?.role === "router";

/**
 * Records what the server at `baseUrl` answered to /props for certain: its JSON, or null from a server that has no
 * /props. An answer that did not come (a timeout, a 5xx) is not recorded, so the server stays what it last said it was.
 */
export function noteServerProps(baseUrl: string, props: unknown): void {
  let id: string;
  try { id = serverId(baseUrl); } catch { return; }
  if (isRouterProps(props)) routers.add(id); else routers.delete(id);
}

/** Whether the server at this address last said it is a llama.cpp router; false before its /props was read. */
export function isModelRouter(input: string | URL): boolean {
  try { return routers.has(serverId(input)); } catch { return false; }
}
