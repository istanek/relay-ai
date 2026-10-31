import { createHash } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Request policy shared by the HTML verifier (html-verifier.js) and the agent
 * browser (browser-sessions.js), and host classification the server reuses
 * (lib/browserPolicy.ts). Plain JS without an electron import, so node tests
 * load it directly (tests/browser-electron-policy.test.mjs).
 *
 * This is a policy over URLs and paths, not a network sandbox: a public host
 * name that resolves to 127.0.0.1 (DNS rebinding) passes as public, and pages
 * on the user's own machine may reach other loopback services. docs/BROWSER.md
 * and docs/HTTP-PERIMETER.md say so. Requests that can change something on an
 * external site are recognised here (externalEffect); main holds them until the
 * server decides, or sends them at once when the server allows them (Auto mode).
 */

const WINDOWS = process.platform === "win32";
const MIB = 1024 * 1024;
// Reserved Windows device names, with or without an extension (nul.txt is still NUL).
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/** A path policy failure; code is outside, missing, invalid or not-file. */
export class PathPolicyError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

function pathProblem(path) {
  // \\server\share, \\?\C:\ and \\.\device: never a workspace file.
  if (/^[\\/]{2}/.test(path)) return "UNC and device paths are not allowed.";
  const body = WINDOWS ? path.replace(/^[a-zA-Z]:/, "") : path;
  // a.html:stream names an NTFS alternate data stream, not the file.
  if (body.includes(":")) return "Alternate data streams are not allowed.";
  if (WINDOWS && body.split(/[\\/]/).some(part => DEVICE.test(part.replace(/[. ]+$/, "").split(".")[0]))) return "Windows device names are not allowed.";
  return null;
}

const within = (path, base) => {
  const rel = relative(base, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

/** Lexical and real-path containment. Returns { path, size, directory } for an existing entry. */
function locate(file, root, directory) {
  const problem = pathProblem(String(file));
  if (problem) throw new PathPolicyError(problem, "invalid");
  const base = realpathSync(root), target = resolve(base, String(file));
  if (!within(target, base)) throw new PathPolicyError("The file is outside its workspace.", "outside");
  let actual;
  try { actual = realpathSync(target); }
  catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes(error?.code)) throw error;
    // Missing: report "not found" only when the nearest existing folder is really inside too.
    let parent = dirname(target);
    while (parent !== dirname(parent)) { try { lstatSync(parent); break; } catch { parent = dirname(parent); } }
    const existing = realpathSync(parent);
    throw within(existing, base) ? new PathPolicyError("The file does not exist.", "missing") : new PathPolicyError("The file is outside its workspace.", "outside");
  }
  // A junction or symlink inside the root that points out of it.
  if (!within(actual, base)) throw new PathPolicyError("The file is outside its workspace.", "outside");
  const info = statSync(actual);
  if (!info.isFile() && !(directory && info.isDirectory())) throw new PathPolicyError(directory ? "Expected a file or folder." : "Expected a regular file.", "not-file");
  return { path: actual, size: info.size, directory: info.isDirectory() };
}

/**
 * The real path of `file` (relative to `root`, or absolute) when it is a
 * regular file inside the root, or a folder with { directory: true }. Rejects
 * `..`, junction and symlink escapes, UNC and device paths, NTFS streams.
 * @param {string} file @param {string} root @param {{directory?: boolean}=} options
 * @returns {string}
 */
export function inside(file, root, { directory = false } = {}) {
  return locate(file, root, directory).path;
}

function ipv4Kind([a, b]) {
  if (a === 127 || a === 0) return "loopback";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return "private";
  return "public";
}

function ipv6Kind(host) {
  const [head, tail] = host.split("::");
  const front = head ? head.split(":") : [], back = tail === undefined ? null : tail ? tail.split(":") : [];
  const words = back === null ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  const parts = words.map(word => parseInt(word, 16));
  if (parts.length !== 8 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 0xffff)) return "public";
  const zeros = count => parts.slice(0, count).every(part => part === 0);
  if (zeros(7) && parts[7] <= 1) return "loopback"; // :: and ::1
  const embedded = () => [parts[6] >> 8, parts[6] & 255, parts[7] >> 8, parts[7] & 255];
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) carry an IPv4 target.
  if ((zeros(5) && parts[5] === 0xffff) || zeros(6) || (parts[0] === 0x64 && parts[1] === 0xff9b && parts.slice(2, 6).every(part => part === 0))) return ipv4Kind(embedded());
  if ((parts[0] & 0xfe00) === 0xfc00 || (parts[0] & 0xffc0) === 0xfe80 || (parts[0] & 0xffc0) === 0xfec0) return "private";
  return "public";
}

/**
 * loopback: 127/8, 0/8, ::1, ::, localhost and *.localhost. private: 10/8,
 * 172.16/12, 192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10 (and IPv4
 * inside IPv6). Everything else, including every other host name, is public.
 * @param {string | URL} value a URL
 * @returns {"loopback" | "private" | "public"}
 */
export function hostKind(value) {
  let host;
  try { host = (value instanceof URL ? value : new URL(String(value))).hostname.toLowerCase(); } catch { return "public"; }
  host = host.replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return "loopback";
  if (host.startsWith("[") && host.endsWith("]")) return ipv6Kind(host.slice(1, -1));
  // The URL parser already turned 2130706433, 0x7f.1 and 127.1 into dotted quads.
  const quad = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (quad) return ipv4Kind(quad.slice(1).map(Number));
  return "public";
}

const DEFAULT_PORTS = { "http:": "80", "https:": "443", "ws:": "80", "wss:": "443" };
const portOf = url => url.port || DEFAULT_PORTS[url.protocol] || "";
const bareHost = url => url.hostname.toLowerCase().replace(/\.$/, "");

/**
 * The app's own origin and the model servers are off limits. An entry covers its
 * host and port in every web scheme (ws:// to the same server too) and with or
 * without a trailing dot; a loopback entry covers every loopback name for its
 * port (127.0.0.1, localhost, [::1]). Host names are not resolved, so a LAN
 * server's IP address does not match an entry that names it.
 * @param {string | URL} value @param {string[]=} blockedOrigins
 */
export function matchesBlockedOrigin(value, blockedOrigins = []) {
  let target;
  try { target = value instanceof URL ? value : new URL(String(value)); } catch { return false; }
  if (!Object.hasOwn(DEFAULT_PORTS, target.protocol)) return false;
  const loopback = hostKind(target) === "loopback";
  for (const origin of blockedOrigins) {
    let blocked;
    try { blocked = new URL(origin); } catch { continue; }
    if (portOf(blocked) !== portOf(target)) continue;
    if (bareHost(blocked) === bareHost(target) || (loopback && hostKind(blocked) === "loopback")) return true;
  }
  return false;
}

/**
 * The CSP the agent browser adds to every web document (docs/BROWSER.md): a
 * sandbox with every allowance except allow-modals. Policies only add up, so
 * this takes nothing else from the page; Chromium then refuses print(),
 * alert(), confirm() and prompt() in the document and in every frame below it,
 * whatever process the frame runs in and however early its scripts start.
 */
export const DOCUMENT_SANDBOX = "sandbox allow-downloads allow-forms allow-orientation-lock allow-pointer-lock allow-popups allow-popups-to-escape-sandbox allow-presentation allow-same-origin allow-scripts allow-storage-access-by-user-activation allow-top-navigation allow-top-navigation-by-user-activation allow-top-navigation-to-custom-protocols";

/**
 * Response headers (webRequest.onHeadersReceived) with DOCUMENT_SANDBOX added to
 * the page's own Content-Security-Policy, whatever case its name has.
 * @param {Record<string, string[] | string>=} headers
 * @returns {Record<string, string[]>}
 */
export function withDocumentSandbox(headers = {}) {
  const result = {};
  for (const [name, value] of Object.entries(headers)) result[name] = Array.isArray(value) ? [...value] : [String(value)];
  const name = Object.keys(result).find(key => key.toLowerCase() === "content-security-policy") ?? "Content-Security-Policy";
  result[name] = [...(result[name] ?? []), DOCUMENT_SANDBOX];
  return result;
}

/** True for http(s)/ws(s) URLs and origins on a host other than loopback: the "external" scope. */
export function isExternalUrl(value) {
  let url;
  try { url = value instanceof URL ? value : new URL(String(value)); } catch { return false; }
  if (url.protocol === "blob:") { try { url = new URL(url.pathname); } catch { return false; } }
  return Object.hasOwn(DEFAULT_PORTS, url.protocol) && hostKind(url) !== "loopback";
}

/**
 * A URL as it may appear in replies and errors: origin and path for the web
 * (never a query string, which can carry tokens), a workspace-relative path
 * for files inside `root`.
 * @param {string} value @param {string=} root
 */
export function displayUrl(value, root) {
  let url;
  try { url = new URL(String(value)); } catch { return String(value).replace(/[?#].*$/s, "").slice(0, 200); }
  if (url.protocol === "file:") {
    let path;
    try { path = fileURLToPath(url); } catch { return `file://${url.host}${url.pathname}`.slice(0, 200); }
    if (root) {
      const rel = relative(root, path);
      if (rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) return rel.split(sep).join("/").slice(0, 200);
    }
    return path.slice(0, 200);
  }
  if (Object.hasOwn(DEFAULT_PORTS, url.protocol)) return `${url.origin}${url.pathname}`.slice(0, 200);
  if (url.protocol === "data:") return `data:${url.pathname.split(/[;,]/)[0]}`.slice(0, 80);
  if (url.protocol === "blob:") { try { return `blob:${new URL(url.pathname).origin}`; } catch { return "blob:"; } }
  return `${url.protocol}${url.host ? `//${url.host}` : ""}${url.pathname}`.slice(0, 80);
}

const ALLOW = Object.freeze({ allowed: true });
const deny = reason => ({ allowed: false, reason });

function fileDecision(url, root, { directory, limit, types }) {
  // file://server/share/x is a UNC path; Chromium already folds file://localhost/ to file:///.
  if (url.host) return deny("UNC path");
  let path;
  try { path = fileURLToPath(url); } catch { return deny("invalid file URL"); }
  let found;
  try { found = locate(path, root, directory); }
  catch (error) {
    if (error?.code === "missing") return { allowed: false, reason: "not found", missing: true };
    return deny(error?.code === "invalid" ? "invalid path" : error?.code === "not-file" ? "not a regular file" : "outside workspace");
  }
  if (found.directory) return ALLOW;
  if (types && !types.has(extname(found.path).toLowerCase())) return deny(`file type ${extname(found.path).toLowerCase() || "without extension"}`);
  if (found.size > limit) return deny(`larger than ${limit / MIB} MiB`);
  return ALLOW;
}

// Static assets a generated page loads from its own folder: code, styles, data,
// images, fonts, media, 3D models and textures, WebAssembly.
const VERIFIER_FILE_TYPES = new Set([".js", ".mjs", ".cjs", ".css", ".json", ".map", ".txt", ".csv", ".xml",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".ico", ".bmp",
  ".woff", ".woff2", ".ttf", ".otf",
  ".mp3", ".wav", ".ogg", ".m4a", ".mp4", ".webm",
  ".wasm", ".glb", ".gltf", ".bin", ".obj", ".mtl", ".hdr", ".ktx2"]);
const VERIFIER_FILE_LIMIT = 8 * MIB;
const NOT_A_FETCH = { webSocket: "websocket", object: "plugin object", ping: "ping", cspReport: "CSP report" };

/** Explicit served-page acceptance is confined to one loopback origin, without
 * credentials or redirects. The caller supplies the current app/model denylist.
 * @param {string} value @param {string[]=} blockedOrigins @returns {string}
 */
export function servedVerificationUrl(value, blockedOrigins = []) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Browser server checks require an explicit loopback http(s) URL."); }
  if (!/^https?:$/.test(url.protocol) || hostKind(url) !== "loopback") throw new Error("Browser server checks require an explicit loopback http(s) URL.");
  if (url.username || url.password || url.search || url.hash) throw new Error("Browser server checks cannot include credentials, a query or a fragment.");
  if (matchesBlockedOrigin(url, blockedOrigins)) throw new Error("Browser server checks cannot access the app or a model server.");
  return url.href;
}

/** Served-page checks cannot read workspace files or contact another origin.
 * @param {{url:string, resourceType:string, method?:string}} details
 * @param {{target:string, blockedOrigins:string[]}} context
 * @returns {{allowed:boolean, reason?:string}}
 */
export function servedSubresourceAllowed(details, { target, blockedOrigins }) {
  if (["mainFrame", "subFrame"].includes(details.resourceType)) return deny("navigation or frame");
  if (Object.hasOwn(NOT_A_FETCH, details.resourceType)) return deny(NOT_A_FETCH[details.resourceType]);
  if (String(details.method || "GET").toUpperCase() !== "GET") return deny("only GET requests are allowed");
  let url, origin;
  try { url = new URL(details.url); origin = new URL(servedVerificationUrl(target, blockedOrigins)).origin; } catch { return deny("invalid or blocked URL"); }
  if (url.protocol === "data:") return ALLOW;
  if (url.protocol === "blob:") return url.origin === origin ? ALLOW : deny("different origin");
  if (!/^https?:$/.test(url.protocol)) return deny("only same-origin HTTP assets are allowed");
  if (url.username || url.password || matchesBlockedOrigin(url, blockedOrigins)) return deny("credentials, app or model server");
  return url.origin === origin ? ALLOW : deny("different origin");
}

/**
 * The HTML verifier's rule for everything except its own main frame: files
 * inside the root, data: and blob:, and GET subresources (scripts, styles,
 * fonts, images, media, fetch) from public hosts, e.g. a CDN. Blocked: frames,
 * navigation, other methods, WebSockets, loopback and private hosts, the app.
 * `external` marks an allowed public request; `missing` a file that is not there.
 * @param {{url: string, resourceType: string, method?: string}} details
 * @param {{root: string, blockedOrigins?: string[]}} context
 * @returns {{allowed: boolean, reason?: string, external?: boolean, missing?: boolean}}
 */
export function subresourceAllowed(details, { root, blockedOrigins = [] }) {
  if (details.resourceType === "mainFrame") return deny("navigation");
  if (details.resourceType === "subFrame") return deny("frame");
  let url;
  try { url = new URL(details.url); } catch { return deny("invalid URL"); }
  switch (url.protocol) {
    case "data:": case "blob:": return ALLOW;
    case "file:": return fileDecision(url, root, { directory: false, limit: VERIFIER_FILE_LIMIT, types: VERIFIER_FILE_TYPES });
    case "ws:": case "wss:": return deny("websocket");
    case "http:": case "https:": {
      if (url.username || url.password) return deny("credentials in URL");
      if (matchesBlockedOrigin(url, blockedOrigins)) return deny("app or model server");
      if (hostKind(url) !== "public") return deny("private network");
      const method = String(details.method || "GET").toUpperCase();
      if (method !== "GET") return deny(`${method} request`);
      if (Object.hasOwn(NOT_A_FETCH, details.resourceType)) return deny(NOT_A_FETCH[details.resourceType]);
      return { allowed: true, external: true };
    }
    default: return deny(`${url.protocol.slice(0, -1) || "unknown"} URL`);
  }
}

const BROWSER_FILE_LIMIT = 64 * MIB;

/**
 * The agent browser's rule (docs/BROWSER.md): files only inside the root (a
 * folder only as the page itself), http(s) and ws(s) anywhere except the app and
 * model servers, and nothing on loopback or private addresses when the request
 * comes from an external page or redirect hop ("private-network"; a LAN page may
 * still load from its own host). data: only below the page, blob: and
 * about:blank anywhere. The server's own open and back are `expected`.
 * @param {{url: string, resourceType: string, requester?: string, expected?: boolean}} details
 * @param {{root: string, blockedOrigins?: string[]}} context
 * @returns {{allowed: boolean, reason?: string, missing?: boolean}}
 */
export function browserRequestAllowed(details, { root, blockedOrigins = [] }) {
  const main = details.resourceType === "mainFrame";
  let url;
  try { url = new URL(details.url); } catch { return deny("invalid URL"); }
  switch (url.protocol) {
    case "about:": return ["blank", "srcdoc"].includes(url.pathname) ? ALLOW : deny("about: page");
    case "data:": return main ? deny("data: page") : ALLOW;
    case "blob:": return ALLOW;
    case "file:": return fileDecision(url, root, { directory: main, limit: BROWSER_FILE_LIMIT });
    case "http:": case "https:": case "ws:": case "wss:": {
      if (url.username || url.password) return deny("credentials in URL");
      if (matchesBlockedOrigin(url, blockedOrigins)) return deny("app or model server");
      if (!details.expected && details.requester && isExternalUrl(details.requester) && hostKind(url) !== "public") {
        let sameHost = false;
        try { sameHost = new URL(details.requester).hostname === url.hostname; } catch { /* Not a URL: not the same host. */ }
        if (!sameHost) return deny("private-network");
      }
      return ALLOW;
    }
    default: return deny(`${url.protocol.slice(0, -1) || "unknown"} URL`);
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * A request that can have an effect outside this machine (docs/BROWSER.md): a method other than GET, HEAD or OPTIONS
 * to an external host, whatever sends it (a form, a frame, fetch, XHR, a beacon). The agent browser screens every such
 * request: one the agent's action caused goes at once in Auto mode (the server passes allowRequests; the reply lists it
 * in `sent`) and is held for the server's decide in Ask mode; the rest are cancelled or refused in both. Loopback
 * servers and workspace files are the user's own.
 * @param {{ method?: string, url: string }} details
 */
export function externalEffect({ method, url }) {
  // A blob: or data: URL goes to no server, whatever page made it.
  return !SAFE_METHODS.has(String(method ?? "GET").toUpperCase()) && /^(?:https?|wss?):/i.test(String(url)) && isExternalUrl(url);
}

/**
 * Why a redirect hop of a request with an external effect was not followed: main decides a hop at once and lets only an
 * approved request go on, and only to the origin the user approved (browser-sessions.js redirectHop).
 * @param {string} url where the server redirected it
 */
export function redirectRefusal(url) {
  let origin = String(url);
  try { origin = new URL(origin).origin; } catch { /* Shown as given. */ }
  return `the server redirected it to ${origin}; a redirect that carries it on to an external site is not followed`;
}

/**
 * A short digest of what a held request sends (method, full URL, body), so the approval card can tell identical requests
 * to one address from different ones without showing a query string or a body.
 * @param {{ method?: string, url: string, body?: Buffer | Uint8Array | string }} request
 */
export function requestDigest({ method, url, body }) {
  const hash = createHash("sha256").update(`${String(method ?? "GET").toUpperCase()}\n${String(url)}\n`);
  if (body !== undefined) hash.update(typeof body === "string" ? body : Buffer.from(body));
  return hash.digest("hex").slice(0, 16);
}

/**
 * How a held request was sent, from its resource type: a form or navigation of the page (form), of a frame (frame), a
 * page script's fetch or XHR (script), a beacon (navigator.sendBeacon, <a ping>), a browser report, or other.
 * Measured in Electron 44: fetch, XHR and fetch with keepalive are xhr; sendBeacon is ping.
 * @param {string} resourceType
 * @returns {"form" | "frame" | "script" | "beacon" | "report" | "other"}
 */
export function requestVia(resourceType) {
  switch (resourceType) {
    case "mainFrame": return "form";
    case "subFrame": return "frame";
    case "xhr": return "script";
    case "ping": return "beacon";
    case "cspReport": return "report";
    default: return "other";
  }
}

const MIN_SECRET = 4;
const BASE64 = value => Buffer.from(value, "utf8").toString("base64");
/** The ways a value appears in a body or URL: as typed, form-encoded, URI-encoded, inside JSON, in base64. */
function secretForms(secret) {
  const forms = new Set([secret, new URLSearchParams({ v: secret }).toString().slice(2), encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1), BASE64(secret)]);
  return [...forms].filter(form => form.length >= MIN_SECRET);
}

/**
 * Whether a request carries a secret: a value the agent typed into a password field, or one a page's password field
 * held, found in the body (as UTF-8 or Latin-1) or in the URL, in any of secretForms. Values shorter than 4
 * characters are ignored: they would match by chance. A body the browser does not expose (a stream) is not seen.
 * @param {Buffer | Uint8Array | undefined} body @param {string} url @param {Iterable<string>} secrets
 */
export function carriesSecret(body, url, secrets) {
  const texts = [String(url ?? "")];
  if (body?.length) {
    const bytes = Buffer.from(body);
    texts.push(bytes.toString("utf8"), bytes.toString("latin1"));
  }
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < MIN_SECRET) continue;
    for (const form of secretForms(secret)) if (texts.some(text => text.includes(form))) return true;
  }
  return false;
}

/**
 * Which rules apply to a page: workspace (a file inside the root), loopback,
 * external (everything else, private LAN addresses included), or blocked (a
 * file outside the root).
 * @param {string} value @param {string} root
 * @returns {"workspace" | "loopback" | "external" | "blocked"}
 */
export function urlScope(value, root) {
  let url;
  try { url = new URL(String(value)); } catch { return "external"; }
  if (url.protocol === "file:") return fileDecision(url, root, { directory: true, limit: Infinity }).allowed ? "workspace" : "blocked";
  if (url.protocol === "blob:") { try { return urlScope(new URL(url.pathname).origin, root); } catch { return "external"; } }
  if (Object.hasOwn(DEFAULT_PORTS, url.protocol)) return hostKind(url) === "loopback" ? "loopback" : "external";
  return "external";
}
