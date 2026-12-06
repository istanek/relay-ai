import { timingSafeEqual } from "node:crypto";

export const SESSION_HEADER = "x-spark-desktop-session";
export type HttpSession = { origin: string; token: string };
const shared = globalThis as typeof globalThis & { __sparkChatHttpSession?: HttpSession };

/** Main sets this in memory before importing Next. Never publish it to page JS. */
export function httpSession(): HttpSession | null {
  if (shared.__sparkChatHttpSession) return shared.__sparkChatHttpSession;
  // Standalone automation/server use is an explicit authenticated mode, not a
  // production bypass. Both values must be supplied by that server's launcher.
  const token = process.env.SPARK_HTTP_TOKEN, origin = process.env.SPARK_HTTP_ORIGIN;
  if (!token || !origin || !/^[a-f0-9]{64}$/i.test(token)) return null;
  try { return { token, origin: localOrigin(origin) }; } catch { return null; }
}

export function localOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Expected an exact loopback HTTP origin.");
  return url.origin;
}

type Policy = { methods: readonly string[]; body?: "json" | "multipart" | "none" };
const READ: Policy = { methods: ["GET", "HEAD"] };
const JSON_POST: Policy = { methods: ["POST"], body: "json" };
const READ_POST: Policy = { methods: ["GET", "HEAD", "POST"], body: "json" };
/** Every new API must explicitly choose its methods/body policy. OAuth callback
 * is a separate one-use loopback listener in googleWorkspace.ts, not an exception
 * to this app origin's authentication. */
export const API_POLICIES: Record<string, Policy> = {
  "/api/chrome-extension": READ,
  "/api/portable/screen": JSON_POST,
  "/api/screen": JSON_POST,
  "/api/portable": READ_POST,
  "/api/portable-export": READ_POST,
  "/api/portable-app-export": READ_POST,
  "/api/accounts": READ_POST, "/api/agent-memory": READ_POST,
  "/api/project-knowledge": READ_POST,
  // Listing the daily copies, taking one, and putting one back: the restore replaces the live database, so it is
  // a POST the user makes from Settings > Diagnostics and never a GET anything could follow into.
  "/api/backups": READ_POST,
  "/api/file-changes": READ_POST,
  "/api/coding-orchestration": READ_POST,
  "/api/agent-settings": READ_POST, "/api/agent-settings/test": JSON_POST,
  "/api/agent-settings/test-search": JSON_POST, "/api/artifacts": READ_POST,
  "/api/bots": READ_POST, "/api/bots/icon": READ_POST,
  "/api/bots/folders": JSON_POST,
  "/api/bots/suggest": JSON_POST, "/api/bots/transfer": READ_POST,
  // The agent browser's live view: its status and End browser session; frames are read-only (lib/integrations/browserView.ts).
  "/api/browser": READ_POST, "/api/browser/frame": READ,
  "/api/capabilities": READ, "/api/chat": READ_POST, "/api/chat/queue": READ_POST, "/api/chat/cancel": JSON_POST,
  "/api/conversations": READ_POST, "/api/development-runtime": READ, "/api/diagnostics": READ,
  "/api/integrations": READ_POST,
  "/api/local-models": { methods: ["GET", "HEAD", "POST", "DELETE"], body: "json" },
  "/api/local-models/window": READ_POST, "/api/local-models/speed": READ,
  "/api/local-models/vllm": READ_POST, "/api/local-models/vllm/engine": READ_POST,
  "/api/desktop-window": READ_POST,
  "/api/model-choice": JSON_POST, "/api/model-library": READ_POST,
  "/api/model-recommendations": READ, "/api/models": READ,
  "/api/tailscale": READ,
  "/api/obsidian": READ_POST,
  // Setting up the speech runtime, and the recording itself. The recording is multipart for the same reason an
  // attachment is: it is a file, and this is the one body shape the perimeter lets a file through in.
  "/api/speech": READ_POST, "/api/speech/transcribe": { methods: ["POST"], body: "multipart" },
  "/api/speech/speak": JSON_POST,
  "/api/tasks": READ_POST,
  "/api/tasks/review": JSON_POST,
  // PATCH is the approval mode, switched from the composer either way (app/ApprovalMode.tsx).
  "/api/tool-approvals": { methods: ["GET", "HEAD", "POST", "PATCH"], body: "json" },
  "/api/ui-preferences": { methods: ["GET", "HEAD", "PATCH"], body: "json" },
  "/api/upload": { methods: ["POST"], body: "multipart" },
  "/api/workspace": { methods: ["GET", "HEAD", "POST", "PATCH"], body: "json" },
};
export function apiPolicy(path: string): Policy | undefined {
  if (API_POLICIES[path]) return API_POLICIES[path];
  if (/^\/api\/conversations\/[a-zA-Z0-9_-]+$/.test(path)) return { methods: ["GET", "HEAD", "PATCH", "DELETE"], body: "json" };
  // A deletion held back for Undo, and Undo (lib/storage/heldDeletions.ts); the chat is named in the path, forget in the query.
  if (/^\/api\/conversations\/[a-zA-Z0-9_-]+\/hold$/.test(path)) return { methods: ["POST", "DELETE"], body: "none" };
  if (/^\/api\/runs\/[a-zA-Z0-9_-]+\/(receipt|workers|task|activity|memory|workspace-blockers)$/.test(path)) return READ;
  // Stop, and the user's release of a workspace an unconfirmed action reserved (lib/tools/toolOperations.ts). Both act on
  // the run named in the path and carry nothing else.
  if (/^\/api\/runs\/[a-zA-Z0-9_-]+\/(stop|release)$/.test(path)) return { methods: ["POST"], body: "none" };
}

/** Portable mode exposes only the single protected assistant's UI operations. */
function portablePolicy(path: string): Policy | undefined {
  if (path === "/api/chrome-extension") return READ;
  // Fixer observes deletion cleanup; backup creation and restore stay unavailable.
  if (path === "/api/backups") return READ;
  if (path === "/api/portable/screen") return JSON_POST;
  if (path === "/api/screen") return JSON_POST;
  if (path === "/api/upload") return API_POLICIES["/api/upload"];
  if (["/api/portable", "/api/conversations", "/api/tool-approvals"].includes(path)) return READ_POST;
  if (path === "/api/chat") return READ_POST;
  if (path === "/api/chat/cancel") return JSON_POST;
  if (path === "/api/bots/folders") return JSON_POST;
  if (/^\/api\/conversations\/[a-zA-Z0-9_-]+$/.test(path)) return { methods: ["GET", "HEAD", "DELETE"], body: "none" };
  if (/^\/api\/conversations\/[a-zA-Z0-9_-]+\/hold$/.test(path)) return { methods: ["POST", "DELETE"], body: "none" };
  if (/^\/api\/runs\/[a-zA-Z0-9_-]+\/stop$/.test(path)) return { methods: ["POST"], body: "none" };
}

const denied = (status: number, message: string) => Response.json({ error: message }, {
  status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
});
function sameSecret(actual: string | null, expected: string): boolean {
  if (!actual || !/^[a-f0-9]{64}$/i.test(actual) || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

/** Returns a rejection, or null when the central boundary permits dispatch. */
export function checkHttpRequest(request: Request, options: { session?: HttpSession | null; development?: boolean } = {}): Response | null {
  const session = options.session === undefined ? httpSession() : options.session;
  const development = options.development ?? process.env.NODE_ENV === "development";
  let url: URL, expected: URL;
  try {
    url = new URL(request.url);
    // Production has no unauthenticated fallback, including standalone builds.
    if (!session && !development) return denied(503, "Start this server through the desktop app or configure its authenticated loopback session.");
    expected = new URL(session ? localOrigin(session.origin) : localOrigin(url.origin));
  } catch { return denied(403, "Invalid application origin."); }
  if (request.headers.get("host")?.toLowerCase() !== expected.host.toLowerCase()) return denied(403, "Invalid application host.");
  // Do not trust forwarded host/protocol from clients talking directly to loopback.
  if (request.headers.has("forwarded")) return denied(403, "Forwarded requests are not accepted.");
  const origin = request.headers.get("origin");
  if (origin && origin !== expected.origin) return denied(403, "Cross-origin requests are not accepted.");
  if (request.headers.get("sec-fetch-site") === "cross-site") return denied(403, "Cross-site requests are not accepted.");
  if (session && !sameSecret(request.headers.get(SESSION_HEADER), session.token)) return denied(401, "This request is not from the application session.");
  const method = request.method.toUpperCase();
  // Dev has no secret so all mutations require a browser-origin proof as well
  // as a non-simple body format. Native dev clients must supply the exact Origin.
  if (!session && !["GET", "HEAD"].includes(method) && origin !== expected.origin) return denied(403, "Development writes require the exact application Origin.");
  if (!url.pathname.startsWith("/api/")) return ["GET", "HEAD"].includes(method) ? null : denied(405, "Method not allowed.");
  const portable = process.env.SPARK_PORTABLE_FIXER === "1";
  const policy = portable ? portablePolicy(url.pathname) : url.pathname === "/api/portable" ? undefined : apiPolicy(url.pathname);
  if (!policy) return denied(404, "No such application endpoint.");
  if (!policy.methods.includes(method)) return denied(405, "Method not allowed.");
  if (["GET", "HEAD"].includes(method)) return null;
  const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  // Existing Stop/DELETE intentionally have empty bodies. They still require
  // session authorization; a submitted body must satisfy the declared policy.
  if (policy.body === "none" || method === "DELETE") {
    if (request.headers.get("content-length") && request.headers.get("content-length") !== "0") return denied(415, "This action does not accept a request body.");
    return null;
  }
  if (policy.body === "multipart" ? type !== "multipart/form-data" : type !== "application/json") return denied(415, "Unsupported request content type.");
  return null;
}

export function responseSecurityHeaders(development = process.env.NODE_ENV === "development"): Record<string, string> {
  return {
    "x-content-type-options": "nosniff", "x-frame-options": "DENY",
    "referrer-policy": "no-referrer", "cross-origin-opener-policy": "same-origin",
    // media-src: a spoken answer comes back as bytes and is played from a blob URL, which default-src would refuse.
    "content-security-policy": `default-src 'self'; script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'${development ? " ws: wss:" : ""}; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  };
}
