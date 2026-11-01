import { getSetting } from "./db";
import { httpSession } from "./httpPerimeter";
import { llamaBaseUrl } from "./localServerAddress";
import { ownServerGeneration } from "./localServerProcess";
import { readConfig } from "./provider";
import { blockedOriginsFor } from "./browserPolicy";

type Discovery = { sparkOllamaDiscovery?: { results?: { baseUrl?: string }[] } };
/** Model servers outside configured connections: our running llama-server,
 * local Ollama, and saved/latest LAN discovery. Loopback aliases share a port. */
export function knownModelServers(): string[] {
  // The observer does not initialize the model loader or import its tool catalog.
  // With no owned server or configured connection, this port may host a dev app.
  const known = [...(ownServerGeneration() !== undefined ? [llamaBaseUrl()] : []), "http://127.0.0.1:11434"];
  try {
    const saved: unknown = JSON.parse(getSetting("ollama.discovered") || "[]");
    if (Array.isArray(saved)) for (const ip of saved) if (typeof ip === "string" && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) known.push(`http://${ip}:11434`);
  } catch { /* Malformed: the latest scan below still counts. */ }
  for (const result of (globalThis as typeof globalThis & Discovery).sparkOllamaDiscovery?.results ?? []) if (typeof result?.baseUrl === "string") known.push(result.baseUrl);
  return known;
}

/** The agent browser and served-page verifier must use the same exclusions. */
export const browserBlockedOrigins = () => blockedOriginsFor(readConfig().endpoints, httpSession()?.origin, knownModelServers());
