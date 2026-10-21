import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { hostKind } from "./browser-policy.js";

/**
 * Chromium is already in here, so a page that plain HTTP cannot read - one that
 * only exists after its JavaScript runs, or one behind a bot wall - can be
 * loaded properly and handed back as markup (fetch_page's fallback, lib/search.ts).
 *
 * The page is whatever a model asked for, so it gets what the HTML verifier and
 * the agent browser get, not Electron's defaults: until 2026-10-21 this window had
 * no permission, pop-up, navigation or download handler, and Electron's default
 * is to allow. Any page that answered 403 could ask for the microphone or camera,
 * notifications or an external app (mailto:, ms-settings:), open windows and Save
 * dialogs, for the 1-21 s it was open, with no approval.
 *
 * Offscreen and sandboxed, no node integration, its own empty in-memory session,
 * cleared afterwards, so nothing it sets can touch the user's real browser or
 * persist between calls. Every permission and device is refused, downloads and
 * pop-ups are dropped, navigation stays on http(s), and no request reaches a
 * loopback or private address - the page itself, a redirect, a frame or a
 * script's fetch. A frame or page whose host name resolves there is refused too;
 * like electron/browser-policy.js this is a policy, not a network sandbox, and
 * the server checks the address it asks for before it calls this (lib/pageFetch.ts).
 *
 * Takes Electron's classes rather than importing them, so a node test can play
 * the window (tests/page-renderer.test.mjs).
 * @param {{ BrowserWindow: any, session: any }} electron
 * @param {{ resolve?: (host: string) => Promise<{ address: string }[]> }} [options]
 */
export function createPageRenderer({ BrowserWindow, session }, { resolve = host => lookup(host, { all: true }) } = {}) {
  return async (url, timeoutMs = 20000, signal) => {
    signal?.throwIfAborted();
    // A throwaway partition: no cookies, cache or storage carried in or out.
    const isolated = session.fromPartition(`spark-render-${randomUUID()}`, { cache: false });
    isolated.setPermissionCheckHandler(() => false);
    // openExternal is how mailto:, ms-settings: and other app links would reach the OS.
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.on("select-hid-device", (event, _details, callback) => { event.preventDefault(); callback(); });
    isolated.on("select-serial-port", (event, _ports, _contents, callback) => { event.preventDefault(); callback(""); });
    isolated.on("select-usb-device", (event, _details, callback) => { event.preventDefault(); callback(); });
    isolated.on("will-download", event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const answer = cancel => { try { callback({ cancel }); } catch { /* The window is already gone. */ } };
      const verdict = renderRequestAllowed(details);
      if (verdict !== "resolve") return answer(!verdict);
      // A document from a host name: where it points is only known after a lookup.
      resolve(new URL(details.url).hostname).then(addresses => answer(!addresses.length || addresses.some(item => !publicIp(item.address))), () => answer(true));
    });
    const view = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true,
        allowRunningInsecureContent: false, images: false, disableDialogs: true, spellcheck: false,
        autoplayPolicy: "document-user-activation-required",
      },
    });
    const contents = view.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, target) => { if (!webUrl(event.url ?? target)) event.preventDefault(); });
    contents.on("will-redirect", (event, target) => { if (!webUrl(event.url ?? target)) event.preventDefault(); });
    contents.on("will-attach-webview", event => event.preventDefault());

    const abort = () => { if (!view.isDestroyed()) view.destroy(); };
    signal?.addEventListener("abort", abort, { once: true });
    let timer;
    try {
      const loaded = view.loadURL(url);
      const timeout = new Promise((_, reject) =>
        timer = setTimeout(() => reject(new Error(`Rendering ${url} timed out.`)), timeoutMs),
      );
      await Promise.race([loaded, timeout]);

      // Give client-side rendering a moment to put something on the page.
      await Promise.race([
        new Promise((resolveWait) => setTimeout(resolveWait, 1200)),
        timeout.catch(() => undefined),
      ]);

      const html = await contents.executeJavaScript(
        "document.documentElement.outerHTML",
        true,
      );
      return { html, url: contents.getURL() || url };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (!view.isDestroyed()) view.destroy();
      isolated.webRequest.onBeforeRequest(null);
      await isolated.closeAllConnections().catch(() => undefined);
      await isolated.clearStorageData().catch(() => undefined);
    }
  };
}

const webUrl = value => { try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; } };
const publicIp = address => hostKind(`http://${isIP(address) === 6 ? `[${address}]` : address}/`) === "public";

/**
 * One request of the rendered page: true to send, false to cancel, "resolve" for a document (page or frame) on a
 * host name, which is sent only when every address it resolves to is public.
 * @param {{ url: string, resourceType?: string }} details
 * @returns {boolean | "resolve"}
 */
export function renderRequestAllowed(details) {
  let url;
  try { url = new URL(details.url); } catch { return false; }
  if (url.protocol === "data:" || url.protocol === "blob:") return details.resourceType !== "mainFrame";
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) || url.username || url.password) return false;
  if (hostKind(url) !== "public") return false;
  const document = details.resourceType === "mainFrame" || details.resourceType === "subFrame";
  return document && !isIP(url.hostname.replace(/^\[|\]$/g, "")) ? "resolve" : true;
}
