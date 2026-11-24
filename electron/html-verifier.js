import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { displayUrl, inside, subresourceAllowed } from "./browser-policy.js";
import { assessBrowserAssertions, browserProbeSource } from "./html-verifier-probe.js";
import { browserCheckTimeoutMs, comparableBeforeSteps, MAX_ASSERTIONS_PER_LOAD, normalizeBrowserAssertion, normalizeBrowserSteps, PAGE_ASSERTIONS,
  PAGE_BUDGET_MS, PRESS_KEY_EVENTS, usesPageControls } from "./browser-acceptance-contract.js";

const MAX_LISTED = 10, MAX_EXTERNAL = 20;
const sleep = ms => new Promise(resolveWait => setTimeout(resolveWait, ms));

/** This checks runtime/load errors and explicit selectors, not task semantics.
 * Never shares the trusted app session, token, storage, permissions or preload.
 * Public GET subresources (a CDN script, a web font) load and are listed in
 * externalRequests, so the check needs the network for such pages. Every reason
 * a page fails is a line in errors: console errors, blocked and failed requests,
 * missing selectors.
 * @param {{file:string, root:string, selectors?:string[], assertions?:Array<{assertion:string,selector:string,minCount?:number,animated?:boolean,expected?:string}>, steps?:Array<{action:string,selector?:string,value?:string,width?:number,height?:number,key?:string}>, timeoutMs?:number}} input
 * @param {AbortSignal=} signal
 */
export async function verifyHtml(input, signal) {
  signal?.throwIfAborted();
  const root = realpathSync(input.root), file = inside(input.file, root);
  if (!/\.html?$/i.test(file) || statSync(file).size > 2 * 1024 * 1024) throw new Error("Verifier requires an HTML file up to 2 MiB.");
  const selectors = input.selectors ?? [];
  if (!Array.isArray(selectors) || selectors.length > 32 || selectors.some(value => typeof value !== "string" || !value || value.length > 300)) throw new Error("Invalid HTML verification selectors.");
  if (input.assertions !== undefined && (!Array.isArray(input.assertions) || input.assertions.length > MAX_ASSERTIONS_PER_LOAD))
    throw new Error("Invalid browser acceptance assertions.");
  const assertions = (input.assertions ?? []).map(normalizeBrowserAssertion), steps = normalizeBrowserSteps(input.steps);
  const timeoutMs = Math.max(250, Math.min(PAGE_BUDGET_MS, Number(input.timeoutMs) || browserCheckTimeoutMs(steps)));
  const isolated = session.fromPartition(`spark-verify-${randomUUID()}`, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.on("will-download", event => event.preventDefault());
  const errors = [], failed = [], blocked = [], selectorResults = [], external = new Set(), denied = new Set();
  let assertionResults = [], completedSteps = 0;
  // Per assertion: true at every look so far. It starts as "is it compared at all" and can only turn false.
  let heldBefore = assertions.map(assertion => comparableBeforeSteps(assertion, steps));
  const animated = assertions.some(assertion => assertion.animated);
  const blockedOrigins = globalThis.__sparkChatHttpSession?.origin ? [globalThis.__sparkChatHttpSession.origin] : [];
  let blockedRequests = 0, finished = false, initializing = assertions.length > 0 || steps.length > 0;
  const target = pathToFileURL(file).href;
  const block = (url, reason) => { blockedRequests++; if (blocked.length < MAX_LISTED) blocked.push(`blocked: ${displayUrl(url, root)} (${reason})`); };
  const fail = (url, reason) => { if (!finished && failed.length < MAX_LISTED) failed.push(`failed to load ${displayUrl(url, root)} (${reason})`); };
  isolated.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      if (details.resourceType === "mainFrame") { allowed = details.url === target || initializing && details.url === "about:blank"; if (!allowed) block(details.url, "navigation"); }
      else {
        const verdict = subresourceAllowed(details, { root, blockedOrigins });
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
  isolated.webRequest.onCompleted(details => { if (details.resourceType !== "mainFrame" && details.statusCode >= 400) fail(details.url, `HTTP ${details.statusCode}`); });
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
      if (assertions.length || steps.length) {
        phase = "browser observation setup";
        // Initialize the renderer before sending CDP commands. An uninitialized
        // hidden webContents can otherwise wait indefinitely for Page.enable.
        await view.loadURL("about:blank");
        initializing = false;
        view.webContents.debugger.attach("1.3");
        await view.webContents.debugger.sendCommand("Page.enable");
        await view.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: browserProbeSource(probe, assertions) });
      }
      phase = "page load";
      await view.loadURL(target);
      await sleep(250);
      const observe = (armAnimation = false, list = assertions) => view.webContents.executeJavaScript(`window[${JSON.stringify(probe)}](${JSON.stringify(list)},${armAnimation})`);
      // A step made an assertion true when it was false at some look before a step that uses the page's controls: on
      // the fresh page, or between two steps. "End, Reset, read the default" is true on the fresh page and false before
      // the Reset click, and that click is what the check is about (live run of 2026-11-20, finding 1). An assertion
      // true at every such look says nothing about what the steps did. Only those still true are looked at again.
      const look = async () => {
        const watched = assertions.filter((_, index) => heldBefore[index]);
        if (!watched.length) return;
        const seen = await observe(false, watched);
        const held = assessBrowserAssertions(watched, seen, seen).map(result => result.passed);
        let next = 0;
        heldBefore = heldBefore.map(still => still && held[next++]);
      };
      for (const [index, step] of steps.entries()) {
        signal?.throwIfAborted();
        // After the last step that uses the page's controls nothing is looked at: what a reload or a wait changes
        // from there on is not the page answering a control.
        if (usesPageControls(steps.slice(index))) {
          phase = index ? `observation before step ${index + 1}` : "observation before the steps";
          await look();
        }
        phase = `setup ${completedSteps + 1}: ${step.action}`;
        await carryOut(step, { view, probe, target, phase, signal });
        await sleep(100);
        completedSteps++;
      }
      // Only application-owned selector evaluation; never run model-supplied JS.
      const values = await view.webContents.executeJavaScript(`(${JSON.stringify(selectors)}).map(selector => { try { return { selector, found: !!document.querySelector(selector) }; } catch { return { selector, found: false, error: "Invalid selector" }; } })`);
      selectorResults.push(...values);
      if (assertions.length) {
        phase = "browser observations";
        const first = await observe(animated);
        if (animated) await sleep(750);
        const last = animated ? await observe() : first;
        assertionResults = assessBrowserAssertions(assertions, first, last);
        // Bounded settling for actual UI updates/transitions after input. Never
        // inject state or turn failed actions into a passing assertion.
        for (let attempt = 0; !animated && assertionResults.some(result => !result.passed) && attempt < 20; attempt++) {
          await sleep(50); signal?.throwIfAborted();
          assertionResults = assessBrowserAssertions(assertions, first, await observe());
        }
      }
    })(), deadline]);
  } catch (caught) {
    error(caught instanceof Error ? caught.message : caught);
  } finally {
    // Requests the teardown aborts are not the page's failures.
    finished = true;
    clearTimeout(timer); signal?.removeEventListener("abort", abort);
    if (!view.isDestroyed()) view.destroy();
    isolated.webRequest.onBeforeRequest(null);
    isolated.webRequest.onErrorOccurred(null);
    isolated.webRequest.onCompleted(null);
    await isolated.closeAllConnections();
    await isolated.clearStorageData();
  }
  const pageErrors = [...errors, ...failed, ...blocked];
  // Return cancellation only after the owned renderer and session have really
  // settled. A teardown exception still rejects and carries no settlement claim.
  if (signal?.aborted) {
    if (!view.isDestroyed()) throw new Error("Cancelled HTML verifier teardown was not confirmed.");
    return { passed: false, pagePassed: false, cancelled: true,
      terminationProof: { kind: "isolated-browser", viewDestroyed: true, connectionsClosed: true, storageCleared: true },
      errors: [...pageErrors, "HTML verification stopped before completion."], selectors: selectorResults,
      assertions: assertionResults, blockedRequests, externalRequests: [...external], completedSteps };
  }
  const missing = selectorResults.filter(item => !item.found).map(item => `${item.error ? "invalid selector" : "selector not found"}: ${item.selector}`);
  // Page-level assertions are judged from what the session recorded, not from the DOM.
  assertionResults = assertionResults.map(result => {
    if (!PAGE_ASSERTIONS.includes(result.assertion.assertion)) return result;
    const problems = result.assertion.assertion === "no_console_errors" ? [...errors, ...failed] : [...external].map(url => `external request: ${url}`);
    return { ...result, passed: !problems.length, detail: problems.length ? problems.slice(0, 5).join("; ") : `no ${result.assertion.assertion === "no_console_errors" ? "console errors" : "external requests"}` };
  }).map((result, index) => (result.passed && heldBefore[index] ? { ...result, heldBeforeSteps: true } : result));
  const reasons = [...pageErrors, ...missing];
  const pagePassed = !reasons.length;
  if (assertionResults.length !== assertions.length) reasons.push("Browser assertion observations were incomplete");
  for (const assertion of assertionResults) if (!assertion.passed) reasons.push(`${assertion.assertion.assertion} (${assertion.assertion.selector}): ${assertion.detail}`);
  return { passed: !reasons.length, pagePassed, pageErrors, errors: reasons, selectors: selectorResults, assertions: assertionResults, blockedRequests, externalRequests: [...external], completedSteps };
}

/**
 * Carries out one step of a check in the verifier's hidden renderer: the verifier's own reload, viewport and waits,
 * and input sent through the debugger, which never leaves that renderer. `phase` names the step in an error.
 */
async function carryOut(step, { view, probe, target, phase, signal }) {
  if (step.action === "reload") await view.loadURL(target);
  else if (step.action === "viewport") {
    await view.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
      width: step.width, height: step.height, deviceScaleFactor: 1, mobile: false,
    });
  } else if (step.action === "press") {
    // Input stays inside this hidden renderer: only the keys of PRESS_KEY_EVENTS pass validation.
    const { key, code, keyCode, text, shift } = PRESS_KEY_EVENTS[step.key];
    const event = { key, code, windowsVirtualKeyCode: keyCode, modifiers: shift ? 8 : 0 };
    await view.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { ...event, type: "keyDown", ...(text ? { text } : {}) });
    signal?.throwIfAborted();
    await view.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  } else if (step.action === "wait") {
    await sleep(step.ms);
  } else if (step.action === "wait_for") {
    // Poll the app-owned probe until the selector has a visible match; content that appears over time.
    const until = Date.now() + step.ms;
    const seen = () => view.webContents.executeJavaScript(`window[${JSON.stringify(probe)}].visibleMatch(${JSON.stringify(step.selector)})`);
    while (!(await seen())) {
      if (Date.now() >= until) throw new Error(`${phase}: nothing matching ${step.selector} became visible within ${step.ms} ms`);
      await sleep(100);
      signal?.throwIfAborted();
    }
  } else if (step.action === "select") {
    // Choose an option the way a visitor would; the probe sets the native value and fires input/change.
    const chosen = await view.webContents.executeJavaScript(`window[${JSON.stringify(probe)}].selectOption(${JSON.stringify(step.selector)},${JSON.stringify(step.value)})`);
    if (chosen?.error) throw new Error(`${phase}: ${chosen.error}`);
  } else {
    const locate = prepare => view.webContents.executeJavaScript(`window[${JSON.stringify(probe)}].target(${JSON.stringify(step.selector)},${prepare},${step.action === "fill"},${step.action === "focus"})`);
    let targetPoint = await locate(true);
    for (let attempt = 0; targetPoint.error && attempt < 10; attempt++) {
      await sleep(50);
      signal?.throwIfAborted(); targetPoint = await locate(false);
    }
    if (targetPoint.error) throw new Error(`${phase}: ${targetPoint.error}`);
    signal?.throwIfAborted();
    const send = (method, params) => view.webContents.debugger.sendCommand(method, params);
    if (step.action === "fill") {
      // A slider, a date or a colour has no typed form: the probe sets its value and fires input and change, as for select.
      const done = targetPoint.set
        ? await view.webContents.executeJavaScript(`window[${JSON.stringify(probe)}].setValue(${JSON.stringify(step.selector)},${JSON.stringify(step.value)})`)
        : await send("Input.insertText", { text: step.value });
      if (done?.error) throw new Error(`${phase}: ${done.error}`);
    } else if (step.action === "click") {
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: targetPoint.x, y: targetPoint.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: targetPoint.x, y: targetPoint.y, button: "left", clickCount: 1 });
    }
  }
}

export function installHtmlVerifier() { globalThis.__sparkChatVerifyHtml = verifyHtml; }
