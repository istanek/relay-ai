import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { displayUrl, inside, servedVerificationUrl, servedSubresourceAllowed, subresourceAllowed } from "./browser-policy.js";
import { assessBrowserAssertions, browserProbeSource } from "./html-verifier-probe.js";
import { browserFlowSource, executeBrowserFlow, validateBrowserFlow } from "./browser-flow.js";

const MAX_LISTED = 10, MAX_EXTERNAL = 20;

/** This checks runtime/load errors and explicit selectors, not task semantics.
 * Never shares the trusted app session, token, storage, permissions or preload.
 * Public GET subresources (a CDN script, a web font) load and are listed in
 * externalRequests, so the check needs the network for such pages. Every reason
 * a page fails is a line in errors: console errors, blocked and failed requests,
 * missing selectors.
 * A served URL checks the actual HTTP app, with only same-origin GET resources;
 * a file preview cannot establish that the app's server serves those resources.
 * @param {{file?:string, url?:string, blockedOrigins?:string[], root:string, selectors?:string[], assertions?:import('../lib/browserAcceptance').BrowserAssertion[], timeoutMs?:number}} input
 * @param {AbortSignal=} signal
 */
export async function verifyHtml(input, signal) {
  signal?.throwIfAborted();
  const root = realpathSync(input.root), served = input.url !== undefined;
  if (served === (input.file !== undefined)) throw new Error("Verifier requires exactly one file or served URL target.");
  if (served && (!Array.isArray(input.blockedOrigins) || input.blockedOrigins.some(value => typeof value !== "string"))) throw new Error("Server verification requires the current app/model origin policy.");
  const blockedOrigins = [...(input.blockedOrigins ?? []), ...(globalThis.__sparkChatHttpSession?.origin ? [globalThis.__sparkChatHttpSession.origin] : [])];
  const file = served ? null : inside(input.file, root);
  if (file && (!/\.html?$/i.test(file) || statSync(file).size > 2 * 1024 * 1024)) throw new Error("Verifier requires an HTML file up to 2 MiB.");
  const target = served ? servedVerificationUrl(input.url, blockedOrigins) : pathToFileURL(file).href;
  const selectors = input.selectors ?? [];
  if (!Array.isArray(selectors) || selectors.length > 32 || selectors.some(value => typeof value !== "string" || !value || value.length > 300)) throw new Error("Invalid HTML verification selectors.");
  const assertions = input.assertions ?? [];
  const flow = Array.isArray(assertions) ? assertions.find(value => value?.assertion === "flow") : undefined;
  if (flow) {
    if (!served || assertions.length !== 1 || selectors.length || [flow.selector, flow.minCount, flow.animated].some(value => value !== undefined)) throw new Error("A browser flow requires its own served-URL verification session.");
    validateBrowserFlow(flow.steps);
  }
  if (!Array.isArray(assertions) || assertions.length > 8 || assertions.some(value => !value || value.assertion !== "flow" && (!["visible", "images_loaded", "webgl_rendered"].includes(value.assertion)
    || typeof value.selector !== "string" || !value.selector.trim() || value.selector.length > 300
    || value.minCount !== undefined && (!Number.isInteger(value.minCount) || value.minCount < 1 || value.minCount > 32)
    || value.steps !== undefined || value.animated !== undefined && (typeof value.animated !== "boolean" || value.assertion !== "webgl_rendered")))) throw new Error("Invalid browser acceptance assertion.");
  const timeoutMs = Math.max(250, Math.min(15000, Number(input.timeoutMs) || 5000));
  const isolated = session.fromPartition(`spark-verify-${randomUUID()}`, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.on("will-download", event => event.preventDefault());
  const errors = [], failed = [], blocked = [], selectorResults = [], external = new Set(), denied = new Set();
  let assertionResults = [];
  let blockedRequests = 0, finished = false, initializing = assertions.length > 0;
  const block = (url, reason) => { blockedRequests++; if (blocked.length < MAX_LISTED) blocked.push(`blocked: ${displayUrl(url, root)} (${reason})`); };
  const fail = (url, reason) => { if (!finished && failed.length < MAX_LISTED) failed.push(`failed to load ${displayUrl(url, root)} (${reason})`); };
  isolated.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      if (details.resourceType === "mainFrame") { allowed = (details.url === target && (!served || details.method === "GET")) || initializing && details.url === "about:blank"; if (!allowed) block(details.url, "navigation or non-GET request"); }
      else {
        const verdict = served ? servedSubresourceAllowed(details, { target, blockedOrigins }) : subresourceAllowed(details, { root, blockedOrigins });
        allowed = verdict.allowed;
        if (verdict.external && external.size < MAX_EXTERNAL) external.add(displayUrl(details.url));
        if (!allowed) { if (verdict.missing) fail(details.url, "file not found"); else block(details.url, verdict.reason); }
      }
    } catch { block(details.url, "invalid request"); /* Path traversal, symlink escape or malformed URL: deny. */ }
    if (!allowed) denied.add(details.id);
    callback({ cancel: !allowed });
  });
  // A CDN that is down or unreachable, or answers 404: the page may show no error of its own.
  isolated.webRequest.onErrorOccurred(details => { if (!denied.has(details.id) && details.error !== "net::ERR_ABORTED") fail(details.url, details.error); });
  isolated.webRequest.onCompleted(details => { if (details.statusCode >= 400) fail(details.url, `HTTP ${details.statusCode}`); });
  if (served) isolated.webRequest.onHeadersReceived((details, callback) => {
    const redirect = details.statusCode >= 300 && details.statusCode < 400 && details.statusCode !== 304;
    if (redirect) { block(details.url, "redirect"); denied.add(details.id); }
    callback({ cancel: redirect });
  });
  const view = new BrowserWindow({ show: false, width: 1024, height: 768,
    webPreferences: { session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false, offscreen: true } });
  // The verifier never shows a desktop window. Offscreen painting keeps genuine
  // requestAnimationFrame callbacks running while its BrowserWindow is hidden.
  view.webContents.setFrameRate(30);
  const error = value => { if (!finished && errors.length < 20) errors.push(String(value).slice(0, 1000)); };
  view.webContents.setWindowOpenHandler(({ url }) => { block(url, "popup"); return { action: "deny" }; });
  view.webContents.on("will-navigate", (event, url) => { const to = event.url ?? url; if (to !== target) { event.preventDefault(); block(to, "navigation"); } });
  view.webContents.on("will-redirect", (event, url) => { event.preventDefault(); block(event.url ?? url, "redirect"); });
  view.webContents.on("will-attach-webview", event => event.preventDefault());
  view.webContents.on("console-message", (details, level, message, line, sourceId) => {
    if (details.level !== "error" && details.level !== 3 && level !== 3) return;
    const source = details.sourceId ?? sourceId, at = details.lineNumber ?? line;
    error(`${details.message ?? message}${source ? ` (${displayUrl(source, root)}${at ? `:${at}` : ""})` : ""}`);
  });
  view.webContents.on("did-fail-load", (_event, code, description, _url, mainFrame) => { if (mainFrame) error(`HTML load failed (${code}): ${description}`); });
  view.webContents.on("render-process-gone", (_event, details) => error(`HTML renderer stopped: ${details.reason}`));
  let timer, abort, phase = "initialization";
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new Error(`HTML verification timed out (${phase}).`)); if (!view.isDestroyed()) view.destroy(); }, timeoutMs);
    abort = () => { reject(signal.reason || new Error("HTML verification cancelled.")); if (!view.isDestroyed()) view.destroy(); };
    signal?.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([(async () => {
      const probe = `__relayVerify_${randomUUID().replaceAll("-", "")}`;
      if (assertions.length) {
        phase = "browser observation setup";
        // Initialize the renderer before sending CDP commands. An uninitialized
        // hidden webContents can otherwise wait indefinitely for Page.enable.
        await view.loadURL("about:blank");
        initializing = false;
        view.webContents.debugger.attach("1.3");
        await view.webContents.debugger.sendCommand("Page.enable");
        await view.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: flow ? browserFlowSource(probe) : browserProbeSource(probe, assertions) });
      }
      phase = "page load";
      await view.loadURL(target);
      await new Promise(resolveWait => setTimeout(resolveWait, 250));
      // Only application-owned selector evaluation; never run model-supplied JS.
      const values = await view.webContents.executeJavaScript(`(${JSON.stringify(selectors)}).map(selector => { try { return { selector, found: !!document.querySelector(selector) }; } catch { return { selector, found: false, error: "Invalid selector" }; } })`);
      selectorResults.push(...values);
      if (flow) {
        phase = "browser flow";
        assertionResults = [{ assertion: flow, ...await executeBrowserFlow(view, target, probe, flow.steps, signal) }];
      } else if (assertions.length) {
        phase = "browser observations";
        const observe = (armAnimation = false) => view.webContents.executeJavaScript(`window[${JSON.stringify(probe)}](${JSON.stringify(assertions)},${armAnimation})`);
        const first = await observe(assertions.some(assertion => assertion.animated));
        if (assertions.some(assertion => assertion.animated)) await new Promise(resolveWait => setTimeout(resolveWait, 750));
        const last = assertions.some(assertion => assertion.animated) ? await observe() : first;
        assertionResults = assessBrowserAssertions(assertions, first, last);
      }
    })(), deadline]);
  } catch (caught) {
    signal?.throwIfAborted();
    error(caught instanceof Error ? caught.message : caught);
  } finally {
    // Requests the teardown aborts are not the page's failures.
    finished = true;
    clearTimeout(timer); signal?.removeEventListener("abort", abort);
    if (!view.isDestroyed()) view.destroy();
    isolated.webRequest.onBeforeRequest(null);
    isolated.webRequest.onErrorOccurred(null);
    isolated.webRequest.onCompleted(null);
    isolated.webRequest.onHeadersReceived(null);
    await isolated.closeAllConnections();
    await isolated.clearStorageData();
  }
  const missing = selectorResults.filter(item => !item.found).map(item => `${item.error ? "invalid selector" : "selector not found"}: ${item.selector}`);
  const reasons = [...errors, ...failed, ...blocked, ...missing];
  const pagePassed = !reasons.length;
  if (assertionResults.length !== assertions.length) reasons.push("Browser assertion observations were incomplete");
  for (const assertion of assertionResults) if (!assertion.passed) reasons.push(`${assertion.assertion.assertion}${assertion.assertion.selector ? ` (${assertion.assertion.selector})` : ""}: ${assertion.detail}`);
  return { passed: !reasons.length, pagePassed, errors: reasons, coverage: served ? "served-url" : "file-preview", target: displayUrl(target, root), selectors: selectorResults, assertions: assertionResults, blockedRequests, externalRequests: [...external] };
}

export function installHtmlVerifier() { globalThis.__sparkChatVerifyHtml = verifyHtml; }
