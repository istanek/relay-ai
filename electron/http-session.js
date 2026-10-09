import { randomBytes, randomUUID } from "node:crypto";
import { session } from "electron";
import { appPermissionAllowed } from "./app-permissions.js";

export const SESSION_HEADER = "x-spark-desktop-session";
export function createDesktopHttpSession(origin) {
  const url = new URL(origin);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) throw new Error("Invalid desktop server origin.");
  const value = Object.freeze({ origin: url.origin, token: randomBytes(32).toString("hex") });
  // Server and native shell share this process. No secret in env/config/preload.
  globalThis.__sparkChatHttpSession = value;
  return value;
}

export function trustedAppSession(http) {
  const isolated = session.fromPartition(`spark-app-${randomUUID()}`);
  const clients = new Set();
  // The rule itself is in electron/app-permissions.js, which imports nothing and is tested on its own.
  const allowed = (contents, permission, origin, details) =>
    appPermissionAllowed({ known: clients.has(contents?.id), permission, origin, appOrigin: http.origin, details });
  isolated.setPermissionCheckHandler((contents, permission, origin, details) => allowed(contents, permission, origin, details));
  isolated.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowed(contents, permission, details.requestingUrl ? new URL(details.requestingUrl).origin : "", details)));
  isolated.on("will-download", (event, item, contents) => {
    // Explicit bot/receipt exports use same-app blob URLs. A hidden reader or
    // arbitrary remote page never gains a download capability from this session.
    if (!clients.has(contents?.id) || new URL(item.getURL()).origin !== http.origin) event.preventDefault();
  });
  isolated.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    // The request always continues: an error here (a frame torn down while the app quits) must neither stall it nor
    // become an uncaught main-process exception. Without the header the server simply refuses the request.
    try {
      for (const name of Object.keys(headers)) if (name.toLowerCase() === SESSION_HEADER) delete headers[name];
      const target = new URL(details.url);
      const current = details.frame?.url;
      const initiator = details.initiatorOrigin;
      // Browser-started initial navigation has no initiator. Other requests must
      // come from the allowed app frame, not an external iframe/redirect target.
      const frameAllowed = details.resourceType === "mainFrame"
        ? !initiator || initiator === http.origin
        : initiator === http.origin || (!initiator && current && new URL(current).origin === http.origin);
      if (clients.has(details.webContentsId) && target.origin === http.origin && frameAllowed) headers[SESSION_HEADER] = http.token;
    } finally { callback({ requestHeaders: headers }); }
  });
  return { session: isolated, register(contents) { clients.add(contents.id); contents.once("destroyed", () => clients.delete(contents.id)); } };
}

export function protectAppNavigation(contents, origin, openExternal) {
  const same = value => { try { return new URL(value).origin === origin; } catch { return false; } };
  const external = value => { try { const url = new URL(value); if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) void openExternal(value); } catch { /* Invalid link. */ } };
  contents.on("will-navigate", (event, value) => { if (!same(value)) { event.preventDefault(); external(value); } });
  contents.on("will-redirect", (event, value) => { if (!same(value)) event.preventDefault(); });
  contents.on("will-attach-webview", event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => { external(url); return { action: "deny" }; });
}
