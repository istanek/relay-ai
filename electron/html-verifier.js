import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { resolve, relative, isAbsolute, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function inside(file, root) {
  const actual = realpathSync(resolve(root, file));
  const rel = relative(root, actual);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) throw new Error("Verifier file is outside its workspace.");
  if (!statSync(actual).isFile()) throw new Error("Verifier requires a regular file.");
  return actual;
}

/** This checks runtime/load errors and explicit selectors, not task semantics.
 * Never shares the trusted app session, token, storage, permissions or preload.
 * @param {{file:string, root:string, selectors?:string[], timeoutMs?:number}} input
 * @param {AbortSignal=} signal
 */
export async function verifyHtml(input, signal) {
  signal?.throwIfAborted();
  const root = realpathSync(input.root), file = inside(input.file, root);
  if (!/\.html?$/i.test(file) || statSync(file).size > 2 * 1024 * 1024) throw new Error("Verifier requires an HTML file up to 2 MiB.");
  const selectors = input.selectors ?? [];
  if (!Array.isArray(selectors) || selectors.length > 32 || selectors.some(value => typeof value !== "string" || !value || value.length > 300)) throw new Error("Invalid HTML verification selectors.");
  const timeoutMs = Math.max(250, Math.min(15000, Number(input.timeoutMs) || 5000));
  const isolated = session.fromPartition(`spark-verify-${randomUUID()}`, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.on("will-download", event => event.preventDefault());
  const errors = [], selectorResults = [];
  let blockedRequests = 0;
  const target = pathToFileURL(file).href;
  isolated.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      const url = new URL(details.url);
      if (details.resourceType === "mainFrame") allowed = details.url === target;
      else if (details.resourceType !== "subFrame" && url.protocol === "file:") {
        const asset = inside(fileURLToPath(url), root);
        allowed = [".js", ".mjs", ".css", ".json", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".woff", ".woff2", ".ttf"].includes(extname(asset).toLowerCase()) && statSync(asset).size <= 8 * 1024 * 1024;
      } else if (details.resourceType !== "subFrame" && ["data:", "blob:"].includes(url.protocol)) allowed = true;
    } catch { /* Path traversal, symlink escape or malformed URL: deny. */ }
    if (!allowed) blockedRequests++;
    callback({ cancel: !allowed });
  });
  const view = new BrowserWindow({ show: false, width: 1024, height: 768,
    webPreferences: { session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false } });
  const error = value => { if (errors.length < 20) errors.push(String(value).slice(0, 1000)); };
  view.webContents.setWindowOpenHandler(() => { blockedRequests++; return { action: "deny" }; });
  view.webContents.on("will-navigate", (event, url) => { if (url !== target) { event.preventDefault(); blockedRequests++; } });
  view.webContents.on("will-redirect", event => { event.preventDefault(); blockedRequests++; });
  view.webContents.on("will-attach-webview", event => event.preventDefault());
  view.webContents.on("console-message", (details, level, message) => { if (details.level === "error" || details.level === 3 || level === 3) error(details.message || message); });
  view.webContents.on("did-fail-load", (_event, code, description, _url, mainFrame) => { if (mainFrame) error(`HTML load failed (${code}): ${description}`); });
  view.webContents.on("render-process-gone", (_event, details) => error(`HTML renderer stopped: ${details.reason}`));
  let timer, abort;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new Error("HTML verification timed out.")); if (!view.isDestroyed()) view.destroy(); }, timeoutMs);
    abort = () => { reject(signal.reason || new Error("HTML verification cancelled.")); if (!view.isDestroyed()) view.destroy(); };
    signal?.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([(async () => {
      await view.loadURL(target);
      await new Promise(resolveWait => setTimeout(resolveWait, 250));
      // Only application-owned selector evaluation; never run model-supplied JS.
      const values = await view.webContents.executeJavaScript(`(${JSON.stringify(selectors)}).map(selector => { try { return { selector, found: !!document.querySelector(selector) }; } catch { return { selector, found: false, error: "Invalid selector" }; } })`);
      selectorResults.push(...values);
    })(), deadline]);
  } catch (caught) {
    signal?.throwIfAborted();
    error(caught instanceof Error ? caught.message : caught);
  } finally {
    clearTimeout(timer); signal?.removeEventListener("abort", abort);
    if (!view.isDestroyed()) view.destroy();
    isolated.webRequest.onBeforeRequest(null);
    await isolated.closeAllConnections();
    await isolated.clearStorageData();
  }
  return { passed: !errors.length && !blockedRequests && selectorResults.every(item => item.found), errors, selectors: selectorResults, blockedRequests };
}

export function installHtmlVerifier() { globalThis.__sparkChatVerifyHtml = verifyHtml; }
