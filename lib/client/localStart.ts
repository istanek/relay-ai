import type { EndpointModels } from "../types";

/** What the app's own model server says of itself, as the page polls it (app/api/local-models?status=1). */
export type LocalServerStatus = { baseUrl: string; running: boolean; loading: string | null; restoring?: boolean };

/** One spelling of a server's address, to compare a connection with the app's own server. */
export const serverAddress = (url: string) => url.replace("localhost", "127.0.0.1").replace(/\/+$/, "");
const onThisComputer = (url: string) => /^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::|\/|$)/.test(serverAddress(url));

/** The server is starting a model: one it reads now, or the last one, at the app's start, before its file is opened. */
export const localModelStarting = (server?: LocalServerStatus | null) =>
  Boolean(server && (server.loading || (server.restoring && !server.running)));

/**
 * A model has just become ready. The page reads the list of models before it stops saying that the model loads: the
 * empty chat would otherwise call the connection unavailable until that list arrives.
 */
export const localModelStarted = (before: LocalServerStatus | null, now: LocalServerStatus) =>
  localModelStarting(before) && now.running && !localModelStarting(now);

/**
 * Why a connection to this computer does not answer yet, for the empty chat: "loading" while the app's own server
 * starts a model, "checking" while its state has not been read, null when there is nothing to wait for.
 */
export function localStart({ endpoints, selected, server }: {
  endpoints: EndpointModels[] | null; selected?: EndpointModels; server: LocalServerStatus | null;
}): "loading" | "checking" | null {
  if (!endpoints) return null;
  if (!server) return selected?.error && onThisComputer(selected.baseUrl) ? "checking" : null;
  if (!localModelStarting(server)) return null;
  // Nothing chosen and nothing else to choose: the model that is starting is what this chat waits for.
  const waits = selected ? serverAddress(selected.baseUrl) === serverAddress(server.baseUrl) : !endpoints.some(endpoint => endpoint.models.length);
  return waits ? "loading" : null;
}
