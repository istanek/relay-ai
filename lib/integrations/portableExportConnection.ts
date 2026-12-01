import { encryptPortableConnection, validatePortableConnection } from "./portableConnection";
import { envKey, readConfig, type Endpoint } from "../models/provider";
import { routedEndpoint } from "../models/modelAvailability";
import { isSecretMarker, savedKeyUnopened } from "../security/secretStore";

/** Shared by the connection-file download and the complete desktop export. */
export function availablePortableKey(endpoint: Endpoint) {
  const value = endpoint.apiKey?.trim();
  const unopened = savedKeyUnopened(envKey(endpoint.id, "KEY")) ||
    (endpoint.id === "default" && !process.env.LLM_ENDPOINTS?.trim() && savedKeyUnopened("LLM_API_KEY"));
  return !unopened && typeof value === "string" && Boolean(value) && value.length <= 8192 &&
    value !== "not-needed" && !isSecretMarker(value) && !value.startsWith("saved-encrypted:") &&
    !/^\[redacted\]$/i.test(value) && !/[\u0000-\u001f\u007f]/.test(endpoint.apiKey);
}

export type PortableExportSelection = { endpointId: string; model: string; password: string };
export function validPortableExportSelection(body: Record<string, unknown>): body is Record<string, unknown> & PortableExportSelection {
  return typeof body.endpointId === "string" && Boolean(body.endpointId) && body.endpointId.length <= 128 && !/[\u0000-\u001f\u007f]/.test(body.endpointId) &&
    typeof body.model === "string" && Boolean(body.model.trim()) && body.model.length <= 300 && !/[\u0000-\u001f\u007f]/.test(body.model) &&
    typeof body.password === "string" && Buffer.byteLength(body.password, "utf8") >= 10 &&
    Buffer.byteLength(body.password, "utf8") <= 1024 && !body.password.includes("\0");
}

/** Returns only allowlisted public metadata and ciphertext. No profile, grants or other connections. */
export async function createPortableExportProfile(selection: PortableExportSelection) {
  const endpoints = readConfig().endpoints.filter(endpoint => endpoint.id === selection.endpointId);
  if (endpoints.length !== 1 || !availablePortableKey(endpoints[0])) throw new Error("Saved connection unavailable.");
  // A portable connection has one address: of a connection with several, the one that lists the chosen model.
  const endpoint = await routedEndpoint(endpoints[0], selection.model.trim());
  const connection = validatePortableConnection({ baseUrl: endpoint.baseUrl, type: endpoint.type,
    label: endpoint.label, model: selection.model.trim() });
  const vault = await encryptPortableConnection({ ...connection, apiKey: endpoint.apiKey }, selection.password);
  return { version: 1 as const, connection, vault };
}

const MAX_BODY_BYTES = 24 * 1024;
export class PortableExportBodyTooLarge extends Error {}
export async function readPortableExportBody(request: Request): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > MAX_BODY_BYTES) throw new PortableExportBodyTooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) throw new PortableExportBodyTooLarge();
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}
