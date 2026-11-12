import { networkInterfaces } from "node:os";
import { getSetting, setSetting } from "../storage/db";
import type { Endpoint } from "./provider";
import type { EndpointModels } from "../types";

export const discoveryEnabled = () => process.env.OLLAMA_LAN_DISCOVERY !== "false";
const privateIp = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const number = (ip: string) => ip.split(".").reduce((n, part) => (n * 256 + Number(part)) >>> 0, 0);

/** Bound discovery to at most two connected private /24 neighborhoods, respecting narrower masks. */
export function discoveryTargets(interfaces = networkInterfaces()): string[] {
  const targets = new Set(["127.0.0.1"]);
  const neighborhoods = new Set<string>();
  for (const entries of Object.values(interfaces)) for (const entry of entries ?? []) {
    if (entry.internal || entry.family !== "IPv4" || !privateIp(entry.address)) continue;
    const prefix = entry.address.split(".").slice(0, 3).join(".");
    if (neighborhoods.has(prefix) || neighborhoods.size >= 2) continue;
    neighborhoods.add(prefix);
    const mask = number(entry.netmask), subnet = (number(entry.address) & mask) >>> 0;
    const broadcast = (subnet | ~mask) >>> 0;
    for (let host = 1; host < 255; host++) {
      const ip = `${prefix}.${host}`, n = number(ip);
      if (((n & mask) >>> 0) === subnet && n !== subnet && n !== broadcast) targets.add(ip);
    }
  }
  return [...targets];
}

function endpointFor(ip: string): Endpoint {
  return { id: `lan_ollama_${ip.replaceAll(".", "_")}`, label: ip === "127.0.0.1" ? "Ollama · this computer" : `Ollama · ${ip}`,
    baseUrl: `http://${ip}:11434/v1`, type: "ollama", apiKey: "" };
}

/** Only previously discovered addresses can be selected. Never copy another provider's key. */
export function discoveredEndpoint(id: string): Endpoint | undefined {
  if (!discoveryEnabled()) return;
  const match = /^lan_ollama_(\d{1,3})_(\d{1,3})_(\d{1,3})_(\d{1,3})$/.exec(id);
  if (!match) return;
  const ip = match.slice(1).join(".");
  if (!discoveryTargets().includes(ip)) return;
  try {
    const saved = JSON.parse(getSetting("ollama.discovered") || "[]") as string[];
    if (saved.includes(ip)) return endpointFor(ip);
  } catch { /* A fresh scan repairs malformed cached data. */ }
}

const shared = globalThis as typeof globalThis & { sparkOllamaDiscovery?: { time: number; results: EndpointModels[]; pending?: Promise<EndpointModels[]> } };
export async function discoverOllama(force = false): Promise<EndpointModels[]> {
  if (!discoveryEnabled()) return [];
  const state = shared.sparkOllamaDiscovery ??= { time: 0, results: [] };
  if (state.pending) return state.pending;
  if (!force && Date.now() - state.time < 60000) return state.results;
  state.pending = (async () => {
    const targets = discoveryTargets(), results: EndpointModels[] = [], found: string[] = [];
    let cursor = 0;
    const deadline = AbortSignal.timeout(6500);
    await Promise.all(Array.from({ length: 32 }, async () => {
      while (cursor < targets.length && !deadline.aborted) {
        const ip = targets[cursor++], endpoint = endpointFor(ip);
        try {
          const response = await fetch(`${endpoint.baseUrl.replace(/\/v1$/, "")}/api/tags`, {
            signal: AbortSignal.any([deadline, AbortSignal.timeout(450)]), redirect: "error",
          });
          if (!response.ok) continue;
          // Limit a discovery response before parsing untrusted network data.
          const reader = response.body?.getReader(); if (!reader) continue;
          let raw = "", bytes = 0; const decoder = new TextDecoder();
          try { for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength;
            if (bytes > 1024 * 1024) throw new Error("Model list too large"); raw += decoder.decode(part.value, { stream: true }); } }
          finally { await reader.cancel().catch(() => {}); }
          const data = JSON.parse(raw + decoder.decode());
          if (!Array.isArray(data.models)) continue;
          const models = data.models.filter((item: { name?: unknown }) => typeof item?.name === "string").map((item: { name: string }) => item.name).slice(0, 500);
          const { apiKey: _key, ...safe } = endpoint;
          results.push({ ...safe, models, error: null }); found.push(ip);
        } catch { /* An offline host, firewall or a different service is not an Ollama result. */ }
      }
    }));
    // Keep known IDs for in-progress runs and saved selections, including briefly offline servers.
    let previous: string[] = [];
    try { previous = JSON.parse(getSetting("ollama.discovered") || "[]"); } catch { /* empty */ }
    setSetting("ollama.discovered", JSON.stringify([...new Set([...previous.filter(ip => targets.includes(ip)), ...found])].slice(0, 509)));
    state.results = results.sort((a, b) => a.baseUrl.localeCompare(b.baseUrl, undefined, { numeric: true }));
    state.time = Date.now(); return state.results;
  })().finally(() => { state.pending = undefined; });
  return state.pending;
}
