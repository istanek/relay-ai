import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { getSetting, setSetting } from "./db";
import { getBot } from "./bots";
import { resolveEndpoint } from "./provider";
import type { RemoteModelPolicy, RemoteModelTarget } from "./remoteModelPolicy";
import { isPortableFixer } from "./portableFixer";

export type RemoteProfile = { id: string; name: string; localOnly: boolean; endpoint: string; model: string; bots: Record<string, { endpoint: string; model: string }> };
export type RemoteProject = { id: string; name: string; workspace: string; botId: string; profiles: string[] };
export type RemoteControlConfig = { revision: string; enabled: boolean; port: number; publicUrl: string; tokenHash: string; profiles: RemoteProfile[]; projects: RemoteProject[] };
const KEY = "remote.control.v1";
const empty = (): RemoteControlConfig => ({ revision: "initial", enabled: false, port: 8788, publicUrl: "", tokenHash: "", profiles: [], projects: [] });
export function remoteControlConfig(): RemoteControlConfig {
  if (isPortableFixer()) return empty();
  const raw = getSetting(KEY);
  return raw ? JSON.parse(raw) : empty();
}
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
function text(value: unknown, label: string, max = 300): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`Enter a valid ${label}.`);
  return value.trim();
}
function id(value: unknown) { const result = text(value, "ID", 64); if (!idPattern.test(result)) throw new Error("Use letters, digits, hyphens and underscores in IDs."); return result; }
const object = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Expected an object."); return v as Record<string, unknown>; };
/** Literal self-hosted addresses only; no hostname classification or automatic DNS trust. */
export function selfHostedAddress(host: string): boolean {
  if (["127.0.0.1", "localhost", "[::1]"].includes(host)) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return parts[0] === 10 || parts[0] === 192 && parts[1] === 168 || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31
    || parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}
function target(value: unknown, localOnly: boolean): RemoteModelTarget {
  const v = object(value), endpoint = resolveEndpoint(text(v.endpoint, "connection", 100));
  const model = text(v.model, "model"), url = new URL(endpoint.baseUrl);
  if (localOnly && /(?:[:\/-]cloud|:hosted)$/i.test(model)) throw new Error("A cloud-hosted model cannot be used in a local-only profile.");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || localOnly && !selfHostedAddress(url.hostname)) throw new Error("Local-only profiles require a loopback or private-IP model connection.");
  return { endpoint: endpoint.id, model, origin: url.origin };
}
export function resolveRemoteProfile(profile: RemoteProfile): RemoteModelPolicy {
  return { localOnly: profile.localOnly, primary: target(profile, profile.localOnly),
    bots: Object.fromEntries(Object.entries(profile.bots).map(([botId, choice]) => { getBot(botId); return [botId, target(choice, profile.localOnly)]; })) };
}
export function remoteControlPublicConfig() {
  const { tokenHash, ...config } = remoteControlConfig();
  return { ...config, tokenConfigured: Boolean(tokenHash) };
}
export function saveRemoteControlConfig(input: unknown) {
  if (isPortableFixer()) throw new Error("Remote control is not available in Portable Fixer.");
  const value = object(input), prior = remoteControlConfig();
  if (value.revision !== prior.revision) throw new Error("Remote settings changed. Reload before saving.");
  if (typeof value.enabled !== "boolean" || !Number.isInteger(value.port) || Number(value.port) < 1024 || Number(value.port) > 65535) throw new Error("Choose a port from 1024 to 65535 and whether remote control is enabled.");
  const publicUrl = value.publicUrl === "" ? "" : text(value.publicUrl, "public MCP URL", 2048);
  if (publicUrl) {
    const url = new URL(publicUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/mcp") throw new Error("Use an HTTPS address ending in /mcp without credentials or a query.");
  }
  if (!Array.isArray(value.profiles) || value.profiles.length > 12 || !Array.isArray(value.projects) || value.projects.length > 12) throw new Error("Choose at most 12 profiles and 12 projects.");
  const profiles: RemoteProfile[] = value.profiles.map(raw => {
    const p = object(raw); if (typeof p.localOnly !== "boolean") throw new Error("Choose the model policy.");
    const overrides = object(p.bots ?? {});
    if (Object.keys(overrides).length > 20) throw new Error("Too many bot overrides.");
    const profile: RemoteProfile = { id: id(p.id), name: text(p.name, "profile name", 80), localOnly: p.localOnly, endpoint: text(p.endpoint, "connection", 100), model: text(p.model, "model"),
      bots: Object.fromEntries(Object.entries(overrides).map(([botId, rawTarget]) => { getBot(botId); const t = object(rawTarget); return [botId, { endpoint: text(t.endpoint, "connection", 100), model: text(t.model, "model") }]; })) };
    resolveRemoteProfile(profile); return profile;
  });
  if (new Set(profiles.map(p => p.id)).size !== profiles.length) throw new Error("Profile IDs must be unique.");
  const projects: RemoteProject[] = value.projects.map(raw => {
    const p = object(raw), workspace = text(p.workspace, "workspace", 4096), botId = text(p.botId, "bot", 100);
    if (!isAbsolute(workspace) || !statSync(workspace).isDirectory()) throw new Error("Choose an existing absolute project folder.");
    if (getBot(botId).computerAccess) throw new Error("Protected computer-assistance bots cannot receive remote projects.");
    if (!Array.isArray(p.profiles) || !p.profiles.length || p.profiles.some(v => typeof v !== "string" || !profiles.some(profile => profile.id === v))) throw new Error("Choose approved profiles for each project.");
    return { id: id(p.id), name: text(p.name, "project name", 80), workspace: realpathSync(workspace), botId, profiles: [...new Set(p.profiles)] as string[] };
  });
  if (new Set(projects.map(p => p.id)).size !== projects.length) throw new Error("Project IDs must be unique.");
  const next: RemoteControlConfig = { revision: randomBytes(16).toString("hex"), enabled: value.enabled, port: Number(value.port), publicUrl, tokenHash: prior.tokenHash, profiles, projects };
  if (next.enabled && (!next.tokenHash || !projects.length || !profiles.length)) throw new Error("Create an access token and approve a project and model profile before enabling remote control.");
  setSetting(KEY, JSON.stringify(next)); return remoteControlPublicConfig();
}
export function rotateRemoteToken(revision: unknown): string {
  const config = remoteControlConfig();
  if (revision !== config.revision || isPortableFixer()) throw new Error("Remote settings changed. Reload before creating a token.");
  const token = randomBytes(32).toString("hex");
  setSetting(KEY, JSON.stringify({ ...config, revision: randomBytes(16).toString("hex"), tokenHash: createHash("sha256").update(token).digest("hex") }));
  return token;
}
export function remoteTokenAccepted(header: string | undefined): boolean {
  const config = remoteControlConfig(), token = header?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  if (!config.enabled || !token || !/^[0-9a-f]{64}$/.test(config.tokenHash)) return false;
  return timingSafeEqual(Buffer.from(config.tokenHash, "hex"), createHash("sha256").update(token).digest());
}
