import { isIP } from "node:net";

type Connection = { id: string; type: string; baseUrl: string; extraUrls?: string[] };

/** The agent cannot name a new recipient. Only process configuration can opt into a
 * particular saved single-address connection. On a private LAN pin its exact URL too. */
export function hasSceneReviewer(env = process.env) {
  return Boolean(env.RELAY_SCENE_REVIEW_CONNECTION || env.RELAY_SCENE_REVIEW_MODEL || env.RELAY_SCENE_REVIEW_URL);
}

export function sceneReviewer<T extends Connection>(endpoints: T[], env = process.env) {
  if (!hasSceneReviewer(env)) return;
  const id = env.RELAY_SCENE_REVIEW_CONNECTION?.trim();
  const model = env.RELAY_SCENE_REVIEW_MODEL?.trim();
  const endpoint = endpoints.find(entry => entry.id === id);
  if (!id || !model || !endpoint || endpoint.extraUrls?.length || !["openai", "ollama"].includes(endpoint.type)
    || /(?:^|[-:])cloud(?:$|[-:])/i.test(model)) throw new Error("No saved single-address local visual reviewer.");
  const url = new URL(endpoint.baseUrl);
  const host = url.hostname;
  const loopback = host === "localhost" || host === "[::1]" || (isIP(host) === 4 && host.startsWith("127."));
  const privateIp = isIP(host) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
  const pin = env.RELAY_SCENE_REVIEW_URL?.trim().replace(/\/$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (!loopback && (!privateIp || !pin)) || (pin && pin !== endpoint.baseUrl.replace(/\/$/, ""))) {
    throw new Error("The visual review address is not approved.");
  }
  return { endpoint, model, verified: env.RELAY_SCENE_REVIEW_VISION_VERIFIED === "1" };
}
