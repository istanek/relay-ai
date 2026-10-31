import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { inside } from "./browser-policy.js";

const MIME = new Map(Object.entries({
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".wasm": "application/wasm", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
}));
const MAX_BYTES = 32 * 1024 * 1024;

/** Explicit HTML opens get a separate, bounded static origin so browser modules work.
 * It never executes a project server, exposes the app session, or serves the whole workspace.
 * A directory keeps its origin/storage for this app session; task completion does not close it. */
export function createArtifactPreviewHost(openExternal) {
  const previews = new Map();
  let stopped = false;
  const close = preview => new Promise(resolve => { preview.server.close(resolve); preview.server.closeAllConnections(); });
  async function start(root) {
    if (previews.size >= 8) throw new Error("Eight website previews are already open. Restart Relay AI to close them before opening another folder.");
    const prefix = `/${randomBytes(24).toString("hex")}/`;
    let origin = "";
    const server = createServer(async (request, response) => {
      response.setHeader("cache-control", "no-store");
      response.setHeader("x-content-type-options", "nosniff");
      response.setHeader("referrer-policy", "no-referrer");
      response.setHeader("cross-origin-resource-policy", "same-origin");
      const reject = (status, message) => { response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }); response.end(message); };
      try {
        if (!origin || request.headers.host !== new URL(origin).host || request.headers.origin && request.headers.origin !== origin
          || request.headers["sec-fetch-site"] === "cross-site") return reject(403, "This preview is private to its local browser origin.");
        if (!["GET", "HEAD"].includes(request.method)) return reject(405, "Static preview supports GET and HEAD only. Start the project's server to use backend features.");
        const url = new URL(request.url, origin);
        if (!url.pathname.startsWith(prefix)) return reject(404, "Static preview resource not found. Backend routes require the project's server.");
        const path = decodeURIComponent(url.pathname.slice(prefix.length));
        if (!path || path.split(/[\\/]/).some(part => !part || part.startsWith(".")) || /[\\\0]/.test(path)) return reject(404, "Preview resource not found.");
        const mime = MIME.get(extname(path).toLowerCase());
        if (!mime) return reject(404, "This file type is not available in a website preview.");
        const file = inside(path, root), info = await stat(file);
        if (info.size > MAX_BYTES) return reject(413, "Preview resource exceeds 32 MiB.");
        const bytes = request.method === "HEAD" ? null : await readFile(file);
        if (bytes && bytes.length > MAX_BYTES) return reject(413, "Preview resource exceeds 32 MiB.");
        response.writeHead(200, { "content-type": mime, "content-length": String(bytes?.length ?? info.size) }); response.end(bytes);
      } catch { if (!response.headersSent) reject(404, "Preview resource not found."); else response.destroy(); }
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    server.unref();
    origin = `http://127.0.0.1:${server.address().port}`;
    const preview = { server, origin, prefix };
    if (stopped) { await close(preview); throw new Error("The app is closing."); }
    return preview;
  }
  return {
    async open(file, workspace) {
      if (stopped) throw new Error("The app is closing.");
      const target = inside(file, workspace);
      if (!/\.html?$/i.test(target)) throw new Error("Website previews require an HTML file.");
      const root = dirname(target);
      let pending = previews.get(root);
      if (!pending) { pending = start(root); previews.set(root, pending); pending.catch(() => { if (previews.get(root) === pending) previews.delete(root); }); }
      const preview = await pending;
      const url = `${preview.origin}${preview.prefix}${encodeURIComponent(basename(target))}`;
      await openExternal(url);
      return { url, preview: "static" };
    },
    async shutdown() { stopped = true; const current = [...previews.values()]; previews.clear(); await Promise.allSettled(current.map(async pending => close(await pending))); },
  };
}
