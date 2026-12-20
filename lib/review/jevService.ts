/**
 * The service that answers Jev's questions: TypeSafe, or a decision model on this computer. The local one is a
 * llama-server that serves the same /v1/systemone request and answer as TypeSafe (llama.cpp's decision models, for
 * example NVIDIA Nemotron 3.5 Decision). Jev itself does not change with the service: the
 * questions, thresholds, answer parsing and routing in lib/review/typesafe.ts are the same for both, so a review reads
 * the same whichever service gave it.
 *
 * A local service gets no key and no pinned model version: the server serves the one model it loaded, and the answer
 * names it. It must be on this computer. When it does not answer and a TypeSafe key is set, TypeSafe answers instead
 * (typeSafeFallback).
 *
 * The callers pass the harness settings in: this module imports nothing, so it stays out of the import cycle that
 * runs through the settings and the database.
 */
type JevSettings = { jevService: "typesafe" | "local"; jevLocalUrl: string; typeSafeModel: string };
type JevChoice = Omit<JevSettings, "typeSafeModel">;

export type JevService = {
  kind: JevSettings["jevService"];
  /** Why Jev cannot be asked, or null when it can. */
  missing: "api_key_missing" | "local_service_missing" | null;
  /** The model version each request pins and each answer is checked against; none for a local server. */
  model?: string;
  /** What a review records as its model when no answer named one. */
  label: string;
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const TYPESAFE_URL = "https://api.typesafe.ai/v1";
export const LOCAL_LABEL = "local decision model";
/** What a failure calls the local service, in a review's detail and in the log; reviewSummary knows a timeout by it. */
export const LOCAL_JEV = "Jev's service on this computer";
const NOT_LOCAL = "Jev's local service must be an http address on this computer (127.0.0.1 or localhost).";

/**
 * `managed`: a decision model is installed that the app runs itself (lib/review/jevManaged.ts), which stands for an
 * address that was left empty.
 */
export function jevService(settings: JevSettings, managed = false): JevService {
  const key = Boolean(process.env.TYPESAFE_API_KEY?.trim());
  // A local service without an address can still be answered for by TypeSafe (typeSafeFallback).
  if (settings.jevService === "local") {
    return { kind: "local", missing: settings.jevLocalUrl.trim() || managed || key ? null : "local_service_missing", label: LOCAL_LABEL };
  }
  return { kind: "typesafe", missing: key ? null : "api_key_missing", model: settings.typeSafeModel, label: settings.typeSafeModel };
}

/** Where a request goes and with which headers. Throws why it cannot be sent; TypeSafe's messages are the ones Jev always gave. */
export function jevRequestTarget(settings: JevSettings): { endpoint: URL; headers: Record<string, string> } {
  if (settings.jevService === "local") {
    const base = settings.jevLocalUrl.trim();
    if (!base) throw new Error("Jev's local service is not set.");
    const endpoint = new URL(`${base.replace(/\/$/, "")}/systemone`);
    if (!["http:", "https:"].includes(endpoint.protocol) || !LOOPBACK.has(endpoint.hostname)) throw new Error(NOT_LOCAL);
    return { endpoint, headers: { "content-type": "application/json" } };
  }
  const key = process.env.TYPESAFE_API_KEY?.trim();
  if (!key) throw new Error("TypeSafe API key is not configured.");
  const endpoint = new URL(`${(process.env.TYPESAFE_BASE_URL || TYPESAFE_URL).replace(/\/$/, "")}/systemone`);
  if (endpoint.protocol !== "https:" && !LOOPBACK.has(endpoint.hostname)) throw new Error("TypeSafe requires HTTPS outside localhost.");
  return { endpoint, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } };
}

/**
 * TypeSafe in place of a local service that did not answer, when its key is set; null otherwise. The owner chose this
 * on 2026-12-16: a task keeps its review when the server on this computer is down, at the price of the request going
 * to TypeSafe, masked as every request is.
 */
export function typeSafeFallback(settings: JevSettings): { endpoint: URL; headers: Record<string, string> } | null {
  if (settings.jevService !== "local" || !process.env.TYPESAFE_API_KEY?.trim()) return null;
  try { return jevRequestTarget({ ...settings, jevService: "typesafe" }); } catch { return null; }
}

/**
 * The two fields as the settings form sends them; a field an older client leaves out keeps what is saved. The local
 * address is blank, or http on this computer without credentials, a query or a fragment in it.
 */
export function jevServiceSettings(body: { jevService?: unknown; jevLocalUrl?: unknown }, saved: JevChoice): JevChoice {
  const kind = body.jevService ?? saved.jevService;
  if (kind !== "typesafe" && kind !== "local") throw new Error("Choose which service answers Jev.");
  if (body.jevLocalUrl === undefined) return { jevService: kind, jevLocalUrl: saved.jevLocalUrl };
  const text = typeof body.jevLocalUrl === "string" ? body.jevLocalUrl.trim() : "";
  if (!text) return { jevService: kind, jevLocalUrl: "" };
  let url: URL;
  try { url = new URL(text); } catch { throw new Error("Enter the address of Jev's local service as a URL, for example http://127.0.0.1:8091/v1."); }
  const credentials = url.username || url.password || url.search || url.hash;
  if (!["http:", "https:"].includes(url.protocol) || !LOOPBACK.has(url.hostname) || credentials) throw new Error(NOT_LOCAL);
  return { jevService: kind, jevLocalUrl: text.replace(/\/$/, "") };
}
