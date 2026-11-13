import { BrowserWindow, session as electronSession } from "electron";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { browserRequestAllowed, carriesSecret, displayUrl, externalEffect, isExternalUrl, redirectRefusal, requestDigest, requestVia, urlScope, withDocumentSandbox } from "./browser-policy.js";
import { ACTIVE_IN_ROOT, CLIPBOARD_REFUSAL, DEEP_ACTIVE, DESCRIBE_ELEMENT, NO_NATIVE_DIALOGS, actionRefusal, browserUserAgent, canvasStats, clipboardShortcut, describeTarget, fingerprint, frameLease, idleClock, keyEvents, pageScript, parseKey } from "./browser-page.js";

/**
 * The agent's built-in browser (docs/BROWSER.md): Chromium mechanics only.
 * Sessions, offscreen windows, the request policy, page scripts in an isolated
 * world, trusted input, console and network buffers and captures. It returns raw,
 * bounded data (lib/integrations/browserTypes.ts); the server validates, decides, formats and
 * logs. No IPC and no preload: the server calls globalThis.__sparkChatBrowser in
 * this same process, as it calls the page renderer and the HTML verifier.
 *
 * The live view (view, frame; lib/integrations/browserView.ts) reads a session without acting
 * on it: its page and console errors, and while a viewer polls, the newest
 * painted frame as a small JPEG in memory (frameLease in browser-page.js).
 *
 * Every session is an offscreen window on its own in-memory partition: no
 * cookies, storage, sign-ins or app session token, all gone when it closes. It
 * is not a network sandbox: see electron/browser-policy.js.
 *
 * The approval boundary is the network, not the element: every request that can
 * change something on an external site (externalEffect) is screened here. One the
 * agent's click, typing or key caused (or that follows it while the user
 * decides) is returned to the server as `held`, and goes only when the server's
 * `decide` says so; in Auto mode the server allows them with the action
 * (`allowRequests`), and they go at once, listed as `sent` when the reply is
 * built, which ends the action. One the page sends while no action runs, a
 * beacon, or one that carries a password is cancelled in both modes. A
 * redirect of such a request is decided at once, never held, and none leaves
 * unless main let that very URL go. A closed session keeps a filter
 * that cancels everything, so a service worker that outlives its window sends
 * nothing more.
 */

const ACTIONS = new Set(["open", "snapshot", "viewport", "click", "fill", "select", "focus", "press", "scroll", "wait", "screenshot", "back", "close",
  "decide"]);
const MAX_SESSIONS = 3, IDLE_CLOSE_MS = 10 * 60 * 1000, IDLE_FRAME_MS = 2000;
const OPEN_MS = 20_000, ACTION_MS = 10_000, CEILING_MS = 30_000;
const CONSOLE_RING = 100, REQUEST_RING = 30, WORLD = 1001;
// Held requests nobody holds the session for and nobody decides are cancelled after this; while the server holds the
// session for the user's decision they wait however long the user takes.
const DECISION_MS = 30_000, MAX_HELD = 20, MAX_SECRETS = 64;
// One input often sends a burst (a PUT and a DELETE, a second POST moments later): after the first held request the
// reply waits until none came for HELD_QUIET_MS, at most HELD_SETTLE_MS, so they are asked about together.
const HELD_QUIET_MS = 200, HELD_SETTLE_MS = 1000;
// After a request main let go for the action (sent at once in Auto mode, approved on decide), however fast its answer
// came: the reply waits for the answers and for the rest of the burst, until none is under way for SENT_QUIET_MS and
// none came for HELD_QUIET_MS (as Ask mode waits for a held burst), at most RESPONSE_WAIT_MS. So `sent` lists a second
// POST 150 ms after the first (BA verification: with a fast first answer it went out during the snapshot, unlisted),
// and the model sees what the page did with them (a cart that updated) instead of a page that has not changed yet.
const SENT_QUIET_MS = 150, RESPONSE_WAIT_MS = 3000;
// Input waits at most this long for a new document's first presented paint (firstPaint); one that paints nothing gets it then.
const PAINT_WAIT_MS = 2000;
// A scroll's next wheel event waits at most this long for the page to move after the one before (scroll).
const WHEEL_WAIT_MS = 300;
const CREDENTIAL = "it carries a password to an external site";
// Not "without an agent action": a page may well send it because of one, later than main waits (docs/BROWSER.md).
const BACKGROUND = "sent while no agent action was running";
const BEACON = "a beacon or report";
const FINAL = "the page kept sending requests after the last decision";
const FOCUS_WORLD = "spark-focus";
const VIEWPORT = Object.freeze({ width: 1280, height: 800 });
// The live view (app/BrowserView.tsx): at most 4 frames a second, 960 px wide JPEG at quality 60, kept only while a
// viewer polled within the last 3 s. An idle page with a viewer runs at 4 fps instead of 1, so an animation still moves.
const FRAME_WIDTH = 960, FRAME_QUALITY = 60, FRAME_INTERVAL_MS = 250, VIEWER_LEASE_MS = 3000, VIEWER_FPS = 4;
// One numbering for every session's frames: a viewer's `after` from an ended session never hides a new one's first frames.
let framesNumbered = 0;
const nextFrame = () => ++framesNumbered;
// Enter on a drop-down select opens its list on Windows and Linux; on macOS it submits the form (Blink's LayoutTheme).
const PAGE_PLATFORM = process.platform === "darwin" ? { selectEnterSubmits: true } : {};

const sessions = new Map(), closedReasons = new Map();
// A closed session's request filters: nothing more leaves its partition. A page's service worker lives in the partition,
// not the window, and runs on for a second or two while the storage clears; with the filters removed, one of its POSTs
// went out unscreened (measured). No partition name is used twice, so these stay for good and hold no session.
const refuseAll = (_details, callback) => callback({ cancel: true });
// False once the app quits or its main window closes: a new offscreen window would keep the app alive.
let accepting = true;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const seconds = ms => Math.round(ms / 100) / 10;
const appOrigin = () => globalThis.__sparkChatHttpSession?.origin;
const sameUrl = (a, b) => { try { const x = new URL(a), y = new URL(b); x.hash = ""; y.hash = ""; return x.href === y.href; } catch { return a === b; } };

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  let onAbort;
  return Promise.race([promise, new Promise((_, reject) => { onAbort = () => reject(signal.reason); signal.addEventListener("abort", onAbort, { once: true }); })])
    .finally(() => signal.removeEventListener("abort", onAbort));
}

const emptyReply = (error, notes = []) => ({ url: "", title: "", ms: 0, navigated: false, ...(error ? { error } : {}), console: [], failed: [], blocked: [], seq: 0, notes });

function budgetFor(request) {
  const base = request.action === "open" ? OPEN_MS : request.action === "wait" ? (request.ms ?? 5000) + 1000 : ACTION_MS;
  return Math.min(CEILING_MS, base, request.timeoutMs ?? base);
}

function validate(request) {
  if (!request || typeof request !== "object") throw new TypeError("A browser request object is required.");
  if (typeof request.session !== "string" || !request.session || request.session.length > 200) throw new TypeError("A browser session key is required.");
  if (!ACTIONS.has(request.action)) throw new TypeError(`Unknown browser action ${String(request.action).slice(0, 20)}.`);
  const text = (name, max, required = false) => {
    const value = request[name];
    if (value === undefined) { if (required) throw new TypeError(`browser ${request.action} needs ${name}.`); return; }
    if (typeof value !== "string" || value.length > max) throw new TypeError(`browser ${name} must be a string of at most ${max} characters.`);
  };
  const integer = (name, min, max) => {
    const value = request[name];
    if (value !== undefined && (!Number.isInteger(value) || value < min || value > max)) throw new TypeError(`browser ${name} must be an integer from ${min} to ${max}.`);
  };
  text("url", 4096, request.action === "open"); text("root", 4096, request.action === "open");
  if (request.action === "open" && !isAbsolute(request.root)) throw new TypeError("browser open needs the absolute workspace root.");
  text("selector", 300);
  const fills = request.action === "fill" || request.action === "select";
  text("ref", 12, (request.action === "click" || request.action === "focus" || fills) && request.selector === undefined);
  text("value", 4000, fills); text("text", 4000);
  text("key", 40, request.action === "press"); text("filter", 200); text("expect", 64);
  if (request.action === "wait" && request.text === undefined && request.selector === undefined && request.ms === undefined)
    throw new TypeError("browser wait needs text, selector or ms.");
  integer("amount", -20000, 20000); integer("ms", 1, 10000); integer("timeoutMs", 1000, CEILING_MS);
  integer("width", 240, 2560); integer("height", 240, 1600);
  if (request.action === "viewport" && (request.width === undefined || request.height === undefined)) throw new TypeError("browser viewport needs width and height in CSS pixels.");
  if (request.phase !== undefined && request.phase !== "inspect") throw new TypeError("browser phase can only be inspect.");
  if (request.blockedOrigins !== undefined && (!Array.isArray(request.blockedOrigins) || request.blockedOrigins.length > 50 || request.blockedOrigins.some(value => typeof value !== "string" || value.length > 300))) {
    throw new TypeError("browser blockedOrigins must be a list of origins.");
  }
  if (request.secret !== undefined && typeof request.secret !== "boolean") throw new TypeError("browser secret must be true or false.");
  if (request.action === "decide" && (!Array.isArray(request.decisions) || request.decisions.length > MAX_HELD * 2
    || request.decisions.some(item => !item || !Number.isInteger(item.id) || typeof item.allow !== "boolean"))) {
    throw new TypeError("browser decide needs decisions: a list of { id, allow }.");
  }
  if (request.final !== undefined && typeof request.final !== "boolean") throw new TypeError("browser final must be true or false.");
  if (request.allowRequests !== undefined && typeof request.allowRequests !== "boolean") throw new TypeError("browser allowRequests must be true or false.");
}

const sameOrigin = (a, b) => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };
/** A redirect hop that stays on the approved site: its origin, or the same host upgraded from http to https (HSTS). */
const staysOn = (approved, hop) => {
  if (sameOrigin(approved, hop)) return true;
  try { const a = new URL(approved), b = new URL(hop); return a.protocol === "http:" && b.protocol === "https:" && a.hostname === b.hostname; } catch { return false; }
};

// What the document sandbox (DOCUMENT_SANDBOX) makes Chromium log: a refused dialog, and its remark on the policy itself.
const REFUSED_MODAL = /^Ignored call to '(alert|confirm|prompt|print)\(\)'\. The document is sandboxed, and the 'allow-modals' keyword is not set\.$/;
const SANDBOX_REMARK = /^An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing\.$/;

class BrowserSession {
  constructor(key) {
    this.key = key;
    // Sequence numbers and refs start again in a new session: the server tells sessions apart by this.
    this.instance = randomUUID();
    this.root = null;
    this.blockedOrigins = [];
    this.console = []; this.failed = []; this.blocked = []; this.seq = 0; this.notes = [];
    this.refNext = 1;
    this.viewport = { ...VIEWPORT };
    // { url } our own open or back is loading: the page's private-network rule does not apply to it. An object, so
    // an open left behind by an abort never clears the one that came after it.
    this.expected = null;
    // The agent's click, key or typing in progress: a new window it opens loads in this page (follow).
    this.gesture = null;
    // The same action as far as requests go (beginActing): a request with an external effect it causes is held for the
    // server's decision; one sent while no action runs is cancelled. Kept after the action as lastActing while its
    // requests wait: what the page sends meanwhile is held with them (waiting), and the decision continues it.
    this.acting = null; this.lastActing = null;
    // Held requests by their own id (pending), approved ones by Chromium's request id for their redirects (approved),
    // the URL main let go with an external effect by request id (cleared; nothing else with one is sent), values that
    // must never reach an external site (secrets), and requests cancelled without asking (cancelled).
    this.pending = new Map(); this.heldNext = 0; this.approved = new Map(); this.cleared = new Map(); this.secrets = new Set();
    // Request ids main let go with an external effect, until Chromium says they completed or failed (responses).
    this.inflight = new Set();
    this.cancelled = []; this.cancelledTotal = 0; this.decisionTimer = null;
    // Request id → URL of its previous hop, so a redirect is judged by where it came from.
    this.hops = new Map();
    // DevTools sessions of frames in other processes by their target (frame) id, for focusInside.
    this.frameSessions = new Map();
    this.denied = new Set();
    this.pageUrl = "about:blank"; this.navUrl = null; this.navigations = 0;
    // Documents the main frame committed, and the one whose first paint input already waited for (firstPaint).
    this.documents = 0; this.paintedDocument = -1;
    this.status = undefined; this.loadError = undefined;
    this.fileScripts = 0; this.fileFetches = 0; this.moduleScripts = 0;
    this.crashed = null; this.guardLost = null; this.closed = false; this.closing = null;
    // DevTools sessions of frames that went away: a guard command that fails for one of them is no alarm.
    this.goneFrames = new Set();
    this.busy = false; this.lastUsed = Date.now(); this.frameTimer = null;
    // The frame rate dropped after the last action (idle); the buffers' sequence number when the current page loaded.
    this.slow = false; this.pageSeq = 0;
    // Closes the session 10 minutes after its last action, unless the server holds it while the user decides.
    this.idleClose = idleClock(IDLE_CLOSE_MS, () => void closeEntry(this, "idle for 10 minutes"));
    // Live-view frames, only while a viewer polls: the paint listener exists only then, and a first frame is asked for at once.
    this.painted = (_event, _dirty, image) => this.frames.paint(image);
    this.frames = frameLease({ encode: image => this.encodeFrame(image), next: nextFrame, intervalMs: FRAME_INTERVAL_MS, leaseMs: VIEWER_LEASE_MS,
      onWatch: () => this.viewing(true), onLapse: () => this.viewing(false) });
    this.ses = electronSession.fromPartition(`spark-browser-${randomUUID()}`, { cache: false });
    this.policy();
    this.window = new BrowserWindow({ show: false, width: VIEWPORT.width, height: VIEWPORT.height, useContentSize: true,
      webPreferences: { session: this.ses, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
        disableDialogs: true, spellcheck: false, focusOnNavigation: false, navigateOnDragDrop: false, autoplayPolicy: "document-user-activation-required",
        // Native pickers and share sheets would appear on the user's desktop even from an offscreen window.
        disableBlinkFeatures: "FileSystemAccessLocal,EyeDropperAPI,WebShare" } });
    this.contents = this.window.webContents;
    this.events();
    // Actions wait until the file chooser is intercepted: a trusted click could otherwise open a native dialog.
    this.queue = this.guard().catch(error => { this.guardLost = String(error?.message ?? error).slice(0, 200); });
  }

  policy() {
    const ses = this.ses;
    ses.setUserAgent(browserUserAgent(ses.getUserAgent(), process.versions.chrome));
    ses.setSpellCheckerEnabled(false);
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
      // openExternal is how mailto:, ms-settings: and other app links would reach the OS.
      this.record("blocked", permission === "openExternal" ? details?.externalURL ?? "" : details?.requestingUrl ?? this.pageUrl, permission === "openExternal" ? "external app" : `permission: ${permission}`);
      callback(false);
    });
    ses.setDevicePermissionHandler(() => false);
    ses.on("select-hid-device", (event, _details, callback) => { event.preventDefault(); callback(); });
    ses.on("select-serial-port", (event, _ports, _contents, callback) => { event.preventDefault(); callback(""); });
    ses.on("select-usb-device", (event, _details, callback) => { event.preventDefault(); callback(); });
    ses.on("will-download", (event, item) => { event.preventDefault(); this.record("blocked", item.getURL(), "download"); });
    ses.webRequest.onBeforeRequest((details, callback) => {
      // A redirect hop: read before allow() records this hop in its place.
      const previous = this.hops.get(details.id);
      if (!this.allow(details)) return callback({ cancel: true });
      if (externalEffect(details)) return previous === undefined ? this.screen(details, callback) : this.redirectHop(details, previous, callback);
      // A GET that would carry a typed password to an external site, in its query, is refused too.
      if (this.secrets.size && isExternalUrl(details.url) && carriesSecret(undefined, details.url, this.secrets)) {
        this.denied.add(details.id); (this.acting ?? this.waiting())?.refused.push(this.refuse(details.method, details.url));
        return callback({ cancel: true });
      }
      callback({});
    });
    // The gate behind screen and redirectHop: a request with an external effect is sent only to the URL main let it go to.
    // Chromium follows a script's redirect while the hop still waits in onBeforeRequest, but it waits here before sending
    // (scripts/browser-hold-probe.mjs: hops answered a setTimeout(0) late mostly reached their server; stopped here, none).
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (!externalEffect(details) || this.cleared.get(details.id) === details.url) return callback({});
      this.denied.add(details.id);
      for (const entry of this.pending.values()) if (entry.requestId === details.id && !entry.gone) entry.gone = "Chromium began to send it before the decision, so it was stopped";
      callback({ cancel: true });
    });
    // Every web document gets the sandbox without allow-modals: Chromium refuses print() and other dialogs in it and in
    // every frame below it, including a frame that starts in its own process before its guard can attach.
    ses.webRequest.onHeadersReceived((details, callback) => {
      if ((details.resourceType !== "mainFrame" && details.resourceType !== "subFrame") || !/^https?:/i.test(details.url)) return callback({});
      let responseHeaders;
      try { responseHeaders = withDocumentSandbox(details.responseHeaders); }
      catch { this.record("blocked", details.url, "invalid response headers"); return callback({ cancel: true }); }
      callback({ responseHeaders });
    });
    ses.webRequest.onErrorOccurred(details => {
      this.hops.delete(details.id); this.approved.delete(details.id); this.cleared.delete(details.id); this.inflight.delete(details.id);
      // A held request the page gave up (its fetch aborted, the frame went away): the decision finds it gone.
      for (const entry of this.pending.values()) if (entry.requestId === details.id && !entry.gone) entry.gone = "the page gave it up while it waited";
      // Our own refusals are already recorded; ERR_ABORTED is a navigation or teardown, not the page's failure.
      if (this.denied.delete(details.id) || this.closed || details.error === "net::ERR_ABORTED") return;
      this.record("failed", details.url, details.error);
    });
    ses.webRequest.onCompleted(details => {
      this.hops.delete(details.id); this.approved.delete(details.id); this.cleared.delete(details.id); this.inflight.delete(details.id);
      if (!this.closed && details.resourceType !== "mainFrame" && details.statusCode >= 400) this.record("failed", details.url, `HTTP ${details.statusCode}`);
    });
  }

  /**
   * The origin a frame speaks for: an external one if the frame or any frame above it is external, else the
   * nearest real origin up the chain. about:blank and srcdoc frames carry their creator's origin; an opaque one
   * (a sandboxed or data: frame, "null") says nothing and counts as the frames above it. Undefined when no frame
   * in the chain has an origin or the chain went away.
   */
  frameRequester(frame) {
    let nearest;
    try {
      for (let current = frame; current; current = current.parent) {
        if (current.isDestroyed()) return undefined;
        const origin = current.origin;
        if (!origin || origin === "null") continue;
        if (isExternalUrl(origin)) return origin;
        nearest ??= origin;
      }
    } catch { return undefined; }
    return nearest;
  }

  /** A requester nothing traces (an opaque document's worker, a frame already gone): external while the page holds any external frame. */
  untraced() {
    try { for (const frame of this.contents.mainFrame.framesInSubtree) if (frame.origin && isExternalUrl(frame.origin)) return frame.origin; }
    catch { /* The page is going away. */ }
    return this.pageUrl;
  }

  /** Who asked, for the private-network rule: a real initiator origin speaks for itself; an opaque or missing one, the frame chain that made the request. */
  requesterOf(initiatorOrigin, frame) {
    if (initiatorOrigin && initiatorOrigin !== "null") return initiatorOrigin;
    if (frame) return this.frameRequester(frame) ?? this.untraced();
    return initiatorOrigin === "null" ? this.untraced() : this.pageUrl;
  }

  allow(details) {
    try {
      const main = details.resourceType === "mainFrame", previous = this.hops.get(details.id);
      const expected = main && previous === undefined && this.expected !== null && sameUrl(details.url, this.expected.url);
      // Who asked: the previous hop of a redirect, else the initiating document, else the frames that made it. For a
      // page navigation the frame is the page itself, not whoever started it: will-navigate judges that one.
      const requester = previous ?? this.requesterOf(details.initiatorOrigin, main ? undefined : details.frame);
      const verdict = browserRequestAllowed({ url: details.url, resourceType: details.resourceType, requester, expected }, { root: this.root ?? "", blockedOrigins: this.blockedOrigins });
      if (!verdict.allowed) {
        this.denied.add(details.id); this.hops.delete(details.id);
        if (this.denied.size > 2000) this.denied.delete(this.denied.values().next().value);
        this.record(verdict.missing ? "failed" : "blocked", details.url, verdict.missing ? "net::ERR_FILE_NOT_FOUND" : verdict.reason);
        return false;
      }
      this.hops.set(details.id, details.url);
      if (this.hops.size > 2000) this.hops.delete(this.hops.keys().next().value);
      if (details.url.startsWith("file:")) { if (details.resourceType === "script") this.fileScripts++; else if (details.resourceType === "xhr") this.fileFetches++; }
      return true;
    } catch {
      this.record("blocked", details.url, "invalid request");
      return false;
    }
  }

  /** A navigation the page started (link, form, script): judged from the page that asked for it. */
  pageNavigation(event, url, resourceType, requester) {
    const verdict = browserRequestAllowed({ url, resourceType, requester }, { root: this.root ?? "", blockedOrigins: this.blockedOrigins });
    if (verdict.allowed) return;
    event.preventDefault();
    this.record(verdict.missing ? "failed" : "blocked", url, verdict.missing ? "net::ERR_FILE_NOT_FOUND" : verdict.reason);
  }

  /**
   * A window the agent's own click, key or typing opened (a link with target=_blank, window.open in a click
   * handler): one page per session, so it loads here, as following a link would, under the same request policy,
   * judged from the page's frames. A plain form post is sent here; one with files is not. Windows a page opens on
   * its own (on load, from a timer) stay refused and are recorded as popups. False when not followed.
   */
  follow({ url, postBody, referrer }) {
    const gesture = this.gesture;
    if (!gesture || gesture.loading || this.closed || !/^(?:https?|file):/i.test(String(url))) return false;
    if (postBody && !postBody.data?.every(item => item.type === "rawData")) return false;
    const verdict = browserRequestAllowed({ url, resourceType: "mainFrame", requester: this.untraced() }, { root: this.root ?? "", blockedOrigins: this.blockedOrigins });
    if (!verdict.allowed) { this.record(verdict.missing ? "failed" : "blocked", url, verdict.missing ? "net::ERR_FILE_NOT_FOUND" : verdict.reason); return true; }
    const options = { ...(referrer?.url ? { httpReferrer: referrer } : {}),
      ...(postBody ? { postData: postBody.data, extraHeaders: `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ""}` } : {}) };
    this.note("the page opened a new window; this browser keeps one page, so it opened here");
    // Loaded after the handler returns its deny; afterInput waits for it like for any navigation.
    gesture.loading = new Promise(resolve => setImmediate(() => {
      if (!this.closed && !this.contents.isDestroyed()) this.contents.loadURL(url, options).catch(() => { /* did-fail-load and the buffers say why. */ });
      resolve();
    }));
    return true;
  }

  /**
   * A request with an external effect (externalEffect), already through the request policy, on its first hop (a
   * redirect is redirectHop's). One that carries a secret is refused. One sent while no agent action runs, and every
   * beacon or report, is cancelled and counted, never asked about. One the agent's action caused, or that the page sends
   * while that action's requests wait for the user, is held: its callback waits in `pending` until `decide`, a later
   * action, the session's end or the decision time (DECISION_MS, which does not run while the server holds the session
   * for the user's answer). A first hop waits safely: Chromium starts nothing before onBeforeRequest answers (a form and
   * a fetch held 661 s went exactly once, scripts/browser-hold-probe.mjs). When the server allowed the action's requests
   * (Auto mode), one it caused goes at once instead, as an approved one would (its redirects within its site too).
   */
  screen(details, callback) {
    // The action a request belongs to is the one running when it was sent, whatever happens while it is screened.
    const acting = this.acting;
    let answered = false;
    const answer = cancel => {
      if (answered) return;
      answered = true;
      if (cancel) this.cancelRequest(details);
      else this.clear(details.id, details.url);
      try { callback(cancel ? { cancel: true } : {}); } catch { /* The request went away meanwhile. */ }
    };
    if (acting) { acting.seen++; acting.lastAt = Date.now(); }
    const work = (async () => {
      try {
        if (this.closed) return answer(true);
        const method = String(details.method).toUpperCase(), via = requestVia(details.resourceType);
        if (await this.carriesSecret(details)) { (acting && !acting.closed ? acting : this.waiting())?.refused.push(this.refuse(method, details.url)); return answer(true); }
        // The action that sent it, or the one whose requests wait for the user's decision: what follows an action is
        // asked about with them, or in the next round, however long the user takes.
        const owner = acting && !acting.closed ? acting : this.waiting();
        if (!owner || via === "beacon" || via === "report") { this.recordCancelled(method, details.url, owner ? BEACON : BACKGROUND); return answer(true); }
        if (owner.refuseNew) { this.recordCancelled(method, details.url, owner.refuseNew); return answer(true); }
        // Closed while its body was read: nothing more leaves (the closed session's filters cancel it anyway).
        if (this.closed) return answer(true);
        if (owner.allow) {
          this.approved.set(details.id, details.url); this.letGo(owner, details.id);
          owner.sentTotal++;
          if (owner.sent.length < MAX_HELD) owner.sent.push({ id: ++this.heldNext, method, url: displayUrl(details.url, this.root ?? undefined), via });
          return answer(false);
        }
        if (this.pending.size >= MAX_HELD) { this.recordCancelled(method, details.url, "too many requests were waiting for a decision"); return answer(true); }
        const entry = { id: ++this.heldNext, requestId: details.id, method, url: details.url, via, answer, at: Date.now(), gone: null, reported: false, digest: this.digestOf(details) };
        this.pending.set(entry.id, entry);
        owner.held.push(entry); owner.notify();
      } catch { answer(true); }
    })();
    if (acting) { acting.screening.add(work); void work.finally(() => acting.screening.delete(work)); }
  }

  /**
   * A redirect hop of a request with an external effect, decided at once: Chromium already follows it while the hop
   * waits (measured), so it is never held. A request the user approved goes on while it stays on the approved origin
   * (or the same host upgraded to https). Every other hop is cancelled now and reported with the action as refused (a
   * loopback POST its own server sends on to an external site, an approved one sent on to another site), never asked.
   */
  redirectHop(details, previous, callback) {
    const method = String(details.method).toUpperCase(), approvedOrigin = this.approved.get(details.id);
    if (!this.closed && approvedOrigin !== undefined && staysOn(approvedOrigin, details.url) && !(this.secrets.size && carriesSecret(undefined, details.url, this.secrets))) {
      this.clear(details.id, details.url);
      return callback({});
    }
    this.approved.delete(details.id);
    const reason = redirectRefusal(details.url), owner = this.acting ?? this.waiting();
    this.record("blocked", details.url, reason);
    if (owner) owner.refused.push({ method, url: displayUrl(details.url, this.root ?? undefined), reason, kind: "redirect", from: displayUrl(previous, this.root ?? undefined) });
    else this.recordCancelled(method, details.url, reason);
    this.cancelRequest(details);
    callback({ cancel: true });
  }

  /** The action whose held requests wait for the server's decision: what the page sends meanwhile belongs to it. */
  waiting() { return this.pending.size && this.lastActing ? this.lastActing : null; }

  /** A request with an external effect main let go for this action: the reply waits for its answer (responses). */
  letGo(acting, id) {
    acting.letGo.push(id); acting.lastAt = Date.now(); this.inflight.add(id);
    if (this.inflight.size > 2000) this.inflight.delete(this.inflight.values().next().value);
  }

  /** Main lets this request go to this URL with its external effect; the onBeforeSendHeaders gate lets nothing else through. */
  clear(id, url) {
    this.cleared.set(id, url);
    if (this.cleared.size > 2000) this.cleared.delete(this.cleared.keys().next().value);
  }

  /** Cancelled with an external effect: never sent, and no error page in place of the page the agent acted on. */
  cancelRequest(details) {
    this.denied.add(details.id); this.cleared.delete(details.id);
    // A cancelled page form would commit an error page in place of the page the agent acted on (measured): the
    // navigation is stopped first, as Esc stops it, so the page and its refs stay. Not while the server's own open
    // or back is under way: a page's form fired at that moment must not abort the agent's navigation.
    if (details.resourceType === "mainFrame" && !this.expected && !this.closed && !this.contents.isDestroyed()) { try { this.contents.stop(); } catch { /* Closed meanwhile. */ } }
  }

  /** What a held request sends, as a digest: the card tells identical requests to one address from different ones. */
  digestOf(details) {
    const parts = (details.uploadData ?? []).map(item => (item?.bytes ? Buffer.from(item.bytes) : Buffer.from(`${item?.blobUUID ?? item?.file ?? ""}`)));
    return requestDigest({ method: details.method, url: details.url, body: Buffer.concat(parts) });
  }

  /** The body (bytes, or a Blob read back from the session) or URL carries a value from `secrets`. */
  async carriesSecret(details) {
    if (!this.secrets.size) return false;
    const parts = [];
    for (const item of details.uploadData ?? []) {
      if (item?.bytes) parts.push(Buffer.from(item.bytes));
      else if (item?.blobUUID) { try { parts.push(await withTimeout(this.ses.getBlobData(item.blobUUID), 1000, "blob")); } catch { /* Unreadable: the rest decides. */ } }
    }
    return carriesSecret(parts.length ? Buffer.concat(parts).subarray(0, 4 * 1024 * 1024) : undefined, details.url, this.secrets);
  }

  /** Values the agent typed into a password or other secret field, or a page's password fields held when it acted. */
  addSecrets(values) {
    for (const value of values ?? []) {
      if (typeof value !== "string" || value.length < 4 || value.length > 500) continue;
      this.secrets.delete(value); this.secrets.add(value);
      if (this.secrets.size > MAX_SECRETS) this.secrets.delete(this.secrets.values().next().value);
    }
  }

  refuse(method, url) {
    this.record("blocked", url, CREDENTIAL);
    return { method: String(method).toUpperCase(), url: displayUrl(url, this.root ?? undefined), reason: CREDENTIAL };
  }

  recordCancelled(method, url, reason) {
    this.cancelledTotal++;
    this.cancelled.push({ seq: ++this.seq, method, url: displayUrl(url, this.root ?? undefined), reason });
    if (this.cancelled.length > REQUEST_RING) this.cancelled.shift();
  }

  /** Every held request still waiting is cancelled, with the reason; one the page already gave up is dropped. */
  cancelPending(reason) {
    clearTimeout(this.decisionTimer); this.decisionTimer = null;
    for (const entry of this.pending.values()) {
      if (!entry.gone) { this.recordCancelled(entry.method, entry.url, reason); entry.answer(true); }
    }
    this.pending.clear(); this.lastActing = null;
  }

  /** Held requests that nobody holds the session for are cancelled after DECISION_MS. */
  armDecision() {
    clearTimeout(this.decisionTimer); this.decisionTimer = null;
    if (!this.pending.size || this.closed || this.busy || this.idleClose.held) return;
    this.decisionTimer = setTimeout(() => { if (!this.busy && !this.idleClose.held) this.cancelPending(`no decision came within ${seconds(DECISION_MS)} s`); }, DECISION_MS);
  }

  /**
   * The agent's click, typing or key starts (or its decision continues it): requests with an external effect it causes
   * are held for the server. `heldOnce` settles with the first one (`firstHeldAt`); `seen` counts requests screened for
   * it; `screened` waits briefly for requests still being checked, which belong to this action too. With `refuseNew`
   * (a final decision) nothing more is held: what the page sends is cancelled with that reason. With `allow` (the
   * server's Auto mode) nothing is held either: what it causes goes at once and is listed in `sent`. `lastAt` is when
   * it last screened or let go a request; `element` the target's facts, for an interrupted action's `acted`.
   */
  beginActing(before, refuseNew, allow, element) {
    let notify;
    const heldOnce = new Promise(resolve => { notify = resolve; });
    const acting = { before, held: [], refused: [], sent: [], sentTotal: 0, letGo: [], allow: allow === true, screening: new Set(), closed: false, seen: 0, lastAt: 0, element, firstHeldAt: undefined, refuseNew, heldOnce,
      notify: () => { acting.firstHeldAt ??= Date.now(); notify(); },
      screened: () => (acting.screening.size ? Promise.race([Promise.allSettled([...acting.screening]), delay(1000)]) : Promise.resolve()) };
    this.acting = acting;
    return acting;
  }

  /**
   * After the first held request, the rest of the burst one input sends (a PUT and a DELETE, a second POST moments
   * later): collected until none came for HELD_QUIET_MS, at most HELD_SETTLE_MS after the first, so they are asked
   * about together. One that comes later still is held with them while the user decides (waiting), never lost.
   */
  async heldBurst(acting) {
    const until = (acting.firstHeldAt ?? Date.now()) + HELD_SETTLE_MS;
    for (let seen = acting.seen; !this.closed && Date.now() < until; seen = acting.seen) {
      await delay(Math.min(HELD_QUIET_MS, Math.max(0, until - Date.now())));
      if (acting.seen === seen && !acting.screening.size) break;
    }
    await acting.screened();
  }

  /**
   * Main let something go for the action: wait for the answers and for the rest of the burst (sent at once too in Auto
   * mode, held in Ask mode, which ends the wait), until none is under way for SENT_QUIET_MS and none came for
   * HELD_QUIET_MS, at most RESPONSE_WAIT_MS; then for what the page does with them (a navigation, the DOM quiet).
   * `lastAt` catches a request whose answer came between two looks.
   */
  async responses(acting) {
    const until = Date.now() + RESPONSE_WAIT_MS;
    let quietFrom = Date.now();
    while (!this.closed && !acting.held.length && Date.now() < until) {
      await delay(25);
      const now = Date.now();
      if (acting.screening.size || acting.letGo.some(id => this.inflight.has(id))) quietFrom = now;
      else if (now - quietFrom >= SENT_QUIET_MS && now - acting.lastAt >= HELD_QUIET_MS) break;
    }
    if (this.closed || acting.held.length) return;
    if (this.loadingMain()) await Promise.race([this.waitLoad(8000), acting.heldOnce]);
    if (!acting.held.length) await Promise.race([this.settle(150, 1000), acting.heldOnce]);
  }

  record(kind, url, reason) {
    const ring = kind === "failed" ? this.failed : this.blocked, shown = displayUrl(url, this.root ?? undefined), last = ring.at(-1);
    // One refusal is often seen twice in a row: on will-navigate and on the request itself.
    if (last && last.url === shown && last.reason === reason && last.seq === this.seq) return;
    ring.push({ seq: ++this.seq, url: shown, reason });
    if (ring.length > REQUEST_RING) ring.shift();
  }

  note(text) { if (this.notes.length < 10 && !this.notes.includes(text)) this.notes.push(text); }

  consoleMessage(details, legacyLevel, legacyMessage, legacyLine, legacySource) {
    const source = String(details?.sourceId ?? legacySource ?? ""), text = String(details?.message ?? legacyMessage ?? "");
    // Electron's own warnings about its renderer are not the page's messages.
    if (source.startsWith("node:electron/") || source.startsWith("electron/") || /^%?c?Electron Security Warning/.test(text)) return;
    // Nor are the document sandbox's traces: a dialog the page asked for is a fact about the page, not its error.
    const modal = REFUSED_MODAL.exec(text);
    if (modal) { this.note(modal[1] === "print" ? "the page called print(); printing does not open here" : `the page called ${modal[1]}(); dialogs do not open here`); return; }
    if (SANDBOX_REMARK.test(text)) return;
    const level = typeof details?.level === "string" ? details.level : ["debug", "info", "warning", "error"][legacyLevel] ?? "info";
    const entry = { seq: ++this.seq, level, text: text.slice(0, 500) };
    if (source) entry.source = displayUrl(source, this.root ?? undefined);
    const line = details?.lineNumber ?? legacyLine;
    if (line) entry.line = line;
    // Chatty logging must not push errors out: the oldest non-error goes first.
    if (this.console.length >= CONSOLE_RING) { const drop = this.console.findIndex(item => item.level !== "error"); this.console.splice(drop === -1 ? 0 : drop, 1); }
    this.console.push(entry);
  }

  events() {
    const wc = this.contents;
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(details => {
      if (!this.follow(details)) this.record("blocked", details.url, "popup");
      return { action: "deny" };
    });
    wc.on("will-attach-webview", event => event.preventDefault());
    wc.on("will-prevent-unload", event => event.preventDefault());
    // Judged from the frame that started it and the frames above it: an external iframe, or an opaque frame inside
    // one, cannot send the page to loopback either. A starter that is already gone counts as untraced.
    wc.on("will-navigate", (event, url) => this.pageNavigation(event, event.url ?? url, "mainFrame", (event.initiator ? this.frameRequester(event.initiator) : undefined) ?? this.untraced()));
    wc.on("will-frame-navigate", event => {
      if (event.isMainFrame) return;
      const requester = (event.initiator ? this.frameRequester(event.initiator) : undefined) ?? (event.frame?.parent ? this.frameRequester(event.frame.parent) : undefined) ?? this.untraced();
      this.pageNavigation(event, event.url, "subFrame", requester);
    });
    wc.on("will-redirect", (event, url) => {
      if (event.isMainFrame === false) return;
      const target = event.url ?? url;
      const verdict = browserRequestAllowed({ url: target, resourceType: "mainFrame", requester: this.navUrl ?? this.pageUrl }, { root: this.root ?? "", blockedOrigins: this.blockedOrigins });
      if (verdict.allowed) { this.navUrl = target; return; }
      event.preventDefault();
      this.record("blocked", target, verdict.reason ?? "redirect");
    });
    // A new document ends the agent's gesture: windows it opens on load are its own popups.
    wc.on("did-start-navigation", event => { if (event.isMainFrame && !event.isSameDocument) { this.navUrl = event.url; this.gesture = null; } });
    wc.on("did-navigate", (_event, url, status) => { this.pageUrl = url; this.status = status || undefined; this.navigations++; this.documents++; this.fileScripts = 0; this.fileFetches = 0; this.moduleScripts = 0; this.pageSeq = this.seq; });
    wc.on("did-navigate-in-page", (_event, url, isMainFrame) => { if (isMainFrame) { this.pageUrl = url; this.navigations++; } });
    wc.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      const reason = /^ERR_/.test(description) ? `net::${description}` : description || `error ${code}`;
      this.loadError = code === -20 ? this.blockedReason(url) ?? `failed to load ${displayUrl(url, this.root ?? undefined)} (${reason})` : `failed to load ${displayUrl(url, this.root ?? undefined)} (${reason})`;
    });
    wc.on("render-process-gone", (_event, details) => { this.crashed = details.reason || "gone"; });
    wc.on("unresponsive", () => this.note("the page stopped responding for a while"));
    wc.on("login", (event, _details, _authInfo, callback) => { event.preventDefault(); callback(); this.note("the site asked for a login; cancelled, this browser has no accounts"); });
    wc.on("select-bluetooth-device", (event, _devices, callback) => { event.preventDefault(); callback(""); });
    wc.on("console-message", (...args) => this.consoleMessage(...args));
    // window.close() from a page on its first entry closes the window; the next action says so.
    this.window.on("closed", () => { if (!this.closed) void closeEntry(this, "the page closed its window"); });
  }

  blockedReason(url) {
    const shown = displayUrl(url, this.root ?? undefined), entry = [...this.blocked].reverse().find(item => item.url === shown);
    return entry ? `blocked: ${entry.url} (${entry.reason})` : undefined;
  }

  guard() {
    return withTimeout((async () => {
      // A renderer must exist before Page commands answer: without a first document they wait forever.
      await this.contents.loadURL("about:blank");
      const tools = this.contents.debugger;
      tools.attach("1.3");
      tools.on("message", (_event, method, params) => {
        // From the page or from any frame in another process.
        if (method === "Page.fileChooserOpened") this.record("blocked", this.pageUrl, "file chooser");
        else if (method === "Target.attachedToTarget") void this.guardFrame(params);
        else if (method === "Target.detachedFromTarget") {
          this.goneFrames.add(params?.sessionId); if (this.goneFrames.size > 500) this.goneFrames.delete(this.goneFrames.values().next().value);
          for (const [frameId, sessionId] of this.frameSessions) if (sessionId === params?.sessionId) this.frameSessions.delete(frameId);
        }
      });
      tools.on("detach", (_event, reason) => { if (!this.closed) this.guardLost = reason || "the page guard detached"; });
      await this.protect();
    })(), 10_000, "the page guard did not start within 10 s");
  }

  devtools(method, params = {}, sessionId) {
    const tools = this.contents.debugger;
    return sessionId ? tools.sendCommand(method, params, sessionId) : tools.sendCommand(method, params);
  }

  /**
   * Where a key really goes when the page script cannot see it (pageAgent's `hidden`): into a closed shadow root or a
   * frame. DevTools sees both (DOM.describeNode with pierce; a frame in another process through its own target), so
   * main follows the focus there from a DevTools isolated world the page cannot tamper with (measured in 2 to 12 ms,
   * through closed roots, a same-origin frame, a same-site frame of another origin and a cross-site one). Returns the
   * focused element's facts without a ref (no snapshot lists it) and, when asked, the secret values of its document,
   * its own included; null when the element the page script found has the focus itself. Throws when it cannot tell.
   */
  async focusInside(secrets) {
    const used = new Set();
    try {
      let sessionId, frameId = (await this.devtools("Page.getFrameTree")).frameTree.frame.id, inside;
      for (let level = 0; level < 8; level++) {
        const { executionContextId } = await this.devtools("Page.createIsolatedWorld", { frameId, worldName: FOCUS_WORLD }, sessionId);
        used.add(sessionId);
        let { result } = await this.devtools("Runtime.evaluate", { expression: DEEP_ACTIVE, contextId: executionContextId, objectGroup: FOCUS_WORLD }, sessionId), node;
        for (let depth = 0; result?.objectId && depth < 8; depth++) {
          ({ node } = await this.devtools("DOM.describeNode", { objectId: result.objectId, depth: 1, pierce: true }, sessionId));
          const root = node.shadowRoots?.find(item => item.shadowRootType === "closed");
          if (!root) break;
          const { object } = await this.devtools("DOM.resolveNode", { backendNodeId: root.backendNodeId, executionContextId, objectGroup: FOCUS_WORLD }, sessionId);
          const next = await this.devtools("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: ACTIVE_IN_ROOT, objectGroup: FOCUS_WORLD }, sessionId);
          if (!next.result?.objectId) break;
          result = next.result; inside ??= "shadow";
        }
        if (!result?.objectId) throw new Error("no focused element");
        // The focus is in a frame: on into that frame's document, in this process or through the frame's own target.
        if (node?.frameId && ["iframe", "frame", "object", "embed"].includes(node.localName)) { frameId = node.frameId; sessionId = this.frameSessions.get(frameId) ?? sessionId; inside = "frame"; continue; }
        if (!inside) return null;
        const described = await this.devtools("Runtime.callFunctionOn", { objectId: result.objectId, functionDeclaration: DESCRIBE_ELEMENT, arguments: [{ value: secrets }], returnByValue: true, objectGroup: FOCUS_WORLD }, sessionId);
        const value = described?.result?.value;
        if (!value?.facts) throw new Error("the focused element could not be described");
        return { facts: { ...value.facts, ref: "", inside }, secrets: value.secrets };
      }
      throw new Error("the focus is nested too deep");
    } finally {
      for (const sessionId of used) void this.devtools("Runtime.releaseObjectGroup", { objectGroup: FOCUS_WORLD }, sessionId).catch(() => { /* The frame went away. */ });
    }
  }

  /**
   * The guards of one DevTools target: the page, or a frame that runs in another process (a cross-site or
   * sandboxed iframe), which the page's own script never reaches. File choosers are intercepted, the main-world
   * guard runs before any page script, passkey and security-key requests go to an empty virtual authenticator
   * (the Windows Security dialog never opens; they fail when they time out), and the frames below get the same.
   */
  async protect(sessionId) {
    // Sent together: DevTools runs one session's commands in order, and a held frame waits for all of them.
    await Promise.all([
      this.devtools("Page.enable", {}, sessionId),
      this.devtools("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId),
      // runImmediately: a frame Chromium could not hold (a sandboxed srcdoc frame in its own process) is already running.
      this.devtools("Page.addScriptToEvaluateOnNewDocument", { source: NO_NATIVE_DIALOGS, ...(sessionId ? { runImmediately: true } : {}) }, sessionId),
      this.devtools("WebAuthn.enable", { enableUI: false }, sessionId),
      this.devtools("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }] }, sessionId),
    ]);
  }

  /** A frame target: held until its guards are in place, then let go. One that cannot get them stays held, so none of its scripts run. */
  async guardFrame({ sessionId, targetInfo, waitingForDebugger } = {}) {
    if (!sessionId || this.closed) return;
    // A frame target's id is its frame's id: focusInside follows the focus into it through this session.
    if (targetInfo?.type === "iframe" && targetInfo.targetId) { this.frameSessions.set(targetInfo.targetId, sessionId); if (this.frameSessions.size > 500) this.frameSessions.delete(this.frameSessions.keys().next().value); }
    try {
      if (targetInfo?.type === "iframe") await this.protect(sessionId);
    } catch {
      if (!this.closed && !this.goneFrames.has(sessionId)) this.note(waitingForDebugger ? "a frame of this page could not be guarded, so it was kept from loading" : "a frame of this page could not be guarded");
      return;
    }
    if (waitingForDebugger) await this.devtools("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => { /* The frame went away meanwhile. */ });
  }

  wake() {
    clearTimeout(this.frameTimer); this.idleClose.busy();
    this.slow = false; this.frameRate(60);
  }

  idle() {
    // An animating page copies frames at its frame rate: 1 fps while nobody acts (setFrameRate throttles rAF, stopPainting
    // does not), 4 while the live view watches.
    this.frameTimer = setTimeout(() => { this.slow = true; this.frameRate(this.frames.watched ? VIEWER_FPS : 1); }, IDLE_FRAME_MS);
    this.idleClose.idle();
  }

  frameRate(fps) { try { if (!this.closed && !this.contents.isDestroyed()) this.contents.setFrameRate(fps); } catch { /* Closed meanwhile. */ } }

  /** A viewer started (or stopped) polling the live view: paints are listened to, and a static page paints its first frame now. */
  viewing(on) {
    if (this.closed || this.contents.isDestroyed()) return;
    try {
      this.contents.removeListener("paint", this.painted);
      if (on) { this.contents.on("paint", this.painted); this.contents.invalidate(); }
    } catch { /* Closed meanwhile. */ }
    if (this.slow) this.frameRate(on ? VIEWER_FPS : 1);
  }

  /** One live-view frame: scaled to 960 px wide and JPEG at quality 60, in main's memory only. */
  encodeFrame(image) {
    if (this.closed || !image || image.isEmpty()) return null;
    const started = performance.now(), size = image.getSize();
    const scaled = size.width > FRAME_WIDTH ? image.resize({ width: FRAME_WIDTH, quality: "good" }) : image;
    const shown = scaled.getSize();
    return { jpeg: scaled.toJPEG(FRAME_QUALITY), width: shown.width, height: shown.height, ms: Math.round((performance.now() - started) * 10) / 10 };
  }

  /** What the live view shows beside the frame: the page, whether it loads or acts, and its console errors since it loaded. */
  viewState() {
    const alive = !this.contents.isDestroyed(), since = this.pageSeq;
    const errors = this.console.filter(entry => entry.level === "error" && entry.seq > since);
    return { active: true, url: alive ? this.contents.getURL() : this.pageUrl, title: alive ? this.contents.getTitle() : "", loading: alive && this.contents.isLoadingMainFrame(),
      busy: this.busy, frameSeq: this.frames.seq, errorCount: errors.length, errors: errors.slice(-5).map(({ text, source, line }) => ({ text, ...(source ? { source } : {}), ...(line ? { line } : {}) })),
      failedCount: this.failed.filter(entry => entry.seq > since).length };
  }

  /**
   * The server waits for the user's decision on a held request: no idle close and no decision time until the returned
   * function lets go, however long the user takes. Held requests nobody decided then wait DECISION_MS more.
   */
  hold() {
    if (this.closed) return () => {};
    const release = this.idleClose.hold();
    clearTimeout(this.decisionTimer); this.decisionTimer = null;
    let released = false;
    return () => { if (released) return; released = true; release(); this.armDecision(); };
  }

  async run(request, signal, started) {
    const previous = this.queue;
    let release, after;
    this.queue = new Promise(resolve => { release = resolve; });
    try {
      // Waiting for the previous action (or the guard) is bounded too: nothing here may hang a tool call.
      try { await withTimeout(abortable(previous, signal), CEILING_MS, "busy"); }
      catch (error) {
        if (signal?.aborted) throw error;
        return this.reply({ error: `the browser session is still busy with an earlier action after ${seconds(CEILING_MS)} s; try again or close it` }, started);
      }
      if (this.closed) return this.reply({ error: `The browser session was closed (${closedReasons.get(this.key) ?? "closed"}); open the page again.` }, started);
      if (this.guardLost) {
        const reason = this.guardLost;
        await closeEntry(this, `its page guard failed: ${reason}`);
        return emptyReply(`The built-in browser could not start safely (${reason}); nothing was opened.`);
      }
      // The server moved on without deciding what is held: it is cancelled before anything else happens (fail closed).
      if (request.action !== "decide" && this.pending.size) this.cancelPending("no decision came before the next action");
      this.busy = true; this.lastUsed = Date.now(); this.wake();
      const budget = budgetFor(request), clock = new AbortController(), timer = setTimeout(() => clock.abort(), budget);
      // Work left behind by an abort or a timeout runs on, but sends no further input to the page.
      const stop = signal ? AbortSignal.any([signal, clock.signal]) : clock.signal;
      const work = this.perform(request, stop);
      work.catch(() => { /* Settled by the race below or abandoned after an abort or a timeout. */ });
      try {
        return this.reply(await abortable(work, stop), started);
      } catch (error) {
        if (signal?.aborted) {
          // Capture dispatch evidence before closeEntry clears the active action. An action that sends the page no input
          // (open, snapshot, scroll, wait) has no active action: reading its element threw, the abort ended as
          // "Cannot read properties of null" and a Stop left the window open (scripts/ui-browser.mjs, 2026-11-12).
          const acted = this.acted(this.acting);
          const receipt = { ...acted, ...(this.acting?.element ? { element: this.acting.element } : {}) };
          // "Send now" (keepSession) ends the step, not the run: a page that still answers keeps its session, its
          // fields and state. Stop closes the window at once, even while the renderer is busy (measured in ms).
          if (signal.reason?.keepSession === true) {
            after = this.interrupted();
            // What the action had already sent or decided goes with the abort, read in the same turn as the finally below
            // ends the action: the server tells the model, which "check its effects" alone would leave to guess.
          } else void closeEntry(this, "stopped");
          if (Object.keys(acted).length) throw Object.assign(new Error(String(signal.reason?.message ?? "Stopped.")), {
            name: "AbortError", ...(signal.reason?.keepSession === true ? { keepSession: true } : {}), acted: receipt,
          });
          throw signal.reason;
        }
        // What the action already sent stays in the reply, whatever ended it: reply() reads it before the finally ends it.
        if (clock.signal.aborted) return await this.timedOut(request, budget, started);
        if (this.crashed) { await closeEntry(this, `page crashed (${this.crashed})`); return this.reply({ error: `page crashed (${this.crashed}); open it again` }, started); }
        if (this.closed) return this.reply({ error: `The browser session was closed (${closedReasons.get(this.key) ?? "closed"}); open the page again.` }, started);
        return this.reply({ error: `${request.action} failed: ${String(error?.message ?? error).slice(0, 300)}` }, started);
      } finally { clearTimeout(timer); }
    } finally {
      // The action is over, whatever work it left behind: a later window is the page's own popup, and a later request
      // with an external effect is the page's own too. What it holds waits for the server's decision.
      this.gesture = null;
      if (this.acting) {
        this.acting.closed = true;
        if (this.acting.held.some(entry => this.pending.has(entry.id))) this.lastActing = this.acting;
        this.acting = null;
      }
      const done = () => { this.busy = false; this.lastUsed = Date.now(); if (!this.closed) this.idle(); this.armDecision(); release(); };
      // The next action waits until an interrupted page has answered or gone.
      if (after) void after.then(done, done); else done();
    }
  }

  /** "Send now": the action is given up; a page that still answers within 500 ms keeps its session, a hung one goes. */
  async interrupted() {
    const answers = await this.answers(500);
    if (!answers && !this.closed) await closeEntry(this, this.crashed ? `page crashed (${this.crashed})` : "the page stopped responding");
  }

  /**
   * Whether the page's renderer answers within `ms`. Electron runs no isolated-world script while the main frame loads
   * (it waits for did-stop-loading), and DevTools holds its commands to the page until a pending navigation commits
   * (measured: Runtime.evaluate timed out in 3 of 3 tries while a form's answer or a slow page was on its way), so a
   * page waiting for a slow answer would look hung. Then the frame itself is asked to evaluate the literal 1 in its main
   * world, which runs none of the page's code: the old document answered in 3 of 3 tries until the new one committed,
   * and a page busy in a loop while it loaded did not.
   */
  async answers(ms) {
    if (this.closed || this.crashed || this.contents.isDestroyed()) return false;
    if (!this.loadingMain()) return this.isolated("ping", {}, ms).then(value => value === 1, () => false);
    const run = this.contents.mainFrame.executeJavaScript("1");
    run.catch(() => { /* Abandoned after the timeout. */ });
    return withTimeout(run, ms, "the page did not answer").then(value => value === 1, () => false);
  }

  async timedOut(request, budget, started) {
    // The answer to a request main let go for this action is still on its way (a slow checkout): the page goes on loading
    // it and keeps its session, so the next snapshot shows the answer. Stopping it would throw that answer away.
    const loading = this.loadingMain(), awaited = loading && Boolean(this.acting?.letGo.some(id => this.inflight.has(id)));
    if (!(await this.answers(500))) {
      // A hung page is closed; the next open starts a fresh session.
      const reason = this.crashed ? `page crashed (${this.crashed})` : "the page stopped responding";
      await closeEntry(this, reason);
      return this.reply({ error: `${request.action} timed out after ${seconds(budget)} s; ${reason}, so its window was closed. Open it again.` }, started);
    }
    if (awaited) return this.reply({ error: `${request.action} timed out after ${seconds(budget)} s while the page waited for the answer to a request it sent; it is still loading, so take a snapshot to see the answer` }, started);
    try { this.contents.stop(); } catch { /* Closed meanwhile. */ }
    return this.reply({ error: `${request.action} timed out after ${seconds(budget)} s${loading ? "; the page did not finish loading, so loading was stopped" : request.action === "open" ? "; the page may still be loading, take a snapshot" : ""}` }, started);
  }

  async isolated(command, args = {}, ms = 5000) {
    if (this.closed || this.crashed || this.contents.isDestroyed()) throw new Error("the page is gone");
    const run = this.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: pageScript(command, { ...args, ...PAGE_PLATFORM, next: this.refNext }) }]);
    run.catch(() => { /* Abandoned after a timeout or a navigation. */ });
    const result = await withTimeout(run, ms, `the page did not answer within ${seconds(ms)} s`);
    if (result && Number.isInteger(result.next)) this.refNext = Math.max(this.refNext, result.next);
    return result;
  }

  /**
   * `stop` ends with the action (an abort or its time limit): no input reaches the page after it. An element named by
   * a CSS selector gets its ref first, so every action below works on refs alone. wait is the exception: its selector
   * names what it waits for, any element that matches and is visible, and nothing may match yet.
   */
  async perform(request, stop) {
    if (request.selector !== undefined && request.action !== "wait") {
      const found = await this.isolated("locate", { selector: request.selector }, 3000);
      if (!found?.ref) return { error: found?.error ?? "the page did not answer for the selector; take a snapshot" };
      request = { ...request, ref: found.ref };
    }
    switch (request.action) {
      case "open": return this.open(request);
      case "snapshot": return this.snapshot(request, { canvases: true });
      case "viewport": return this.resizeViewport(request, stop);
      case "click": return this.click(request, stop);
      case "fill": case "select": return this.fill(request, stop);
      case "focus": return this.focus(request, stop);
      case "press": return this.press(request, stop);
      case "scroll": return this.scroll(request, stop);
      case "wait": return this.wait(request, stop);
      case "screenshot": return this.screenshot();
      case "back": return this.back();
      case "decide": return this.decide(request);
      default: throw new TypeError(`Unknown browser action ${request.action}.`);
    }
  }

  async open(request) {
    this.root = realpathSync(request.root);
    this.blockedOrigins = [...new Set([...(request.blockedOrigins ?? []), appOrigin()].filter(Boolean))];
    // The server checked the target; main checks again before loading anything.
    const verdict = browserRequestAllowed({ url: request.url, resourceType: "mainFrame", expected: true }, { root: this.root, blockedOrigins: this.blockedOrigins });
    if (!verdict.allowed) return { error: verdict.missing ? `${displayUrl(request.url, this.root)} does not exist` : `blocked: ${displayUrl(request.url, this.root)} (${verdict.reason})` };
    this.loadError = undefined;
    const before = this.navigations, since = this.seq;
    const expected = this.expected = { url: request.url };
    try { await this.contents.loadURL(request.url); }
    catch (error) {
      // ERR_ABORTED: a script or refresh replaced this navigation (follow it), or a redirect was refused.
      if (error?.code === "ERR_ABORTED" || error?.errno === -3) await this.waitLoad(OPEN_MS);
      else this.loadError ??= `failed to load ${displayUrl(request.url, this.root)} (${error?.code ? `net::${error.code}` : String(error?.message ?? error).slice(0, 120)})`;
    } finally { if (this.expected === expected) this.expected = null; }
    // Nothing committed: a refused redirect or page says why better than the net error it caused.
    const refusal = this.navigations === before ? this.blocked.find(entry => entry.seq > since) : undefined;
    if (refusal) return { error: `blocked: ${refusal.url} (${refusal.reason})` };
    if (this.loadError) return { error: this.loadError, navigated: this.navigations !== before };
    if (this.navigations === before) return { error: `${displayUrl(request.url, this.root)} did not load` };
    await this.settle(150, 1500);
    return this.snapshot(request, { canvases: true, navigated: true });
  }

  /**
   * Chromium drops trusted input (clicks and keys alike) that reaches a newly committed document before its first paint
   * is presented: measured offscreen in Electron 44, a click sent as a same-origin or cross-site navigation finished
   * loading was lost in 5 of 10 tries, and every one sent once the page's first paint entry existed arrived (15 of 15),
   * 12 to 34 ms after the load. Under load that paint can come after open has returned. So input waits for the page's
   * paint entry, once per document and at most PAINT_WAIT_MS; a document that paints nothing gets its input anyway.
   */
  async firstPaint(stop) {
    const current = this.documents, until = Date.now() + PAINT_WAIT_MS;
    while (this.paintedDocument !== current && !this.closed && !stop?.aborted) {
      let painted = false;
      try { painted = (await this.isolated("painted", {}, 1000))?.painted === true; } catch { /* Between documents: look again. */ }
      if (painted || Date.now() >= until) { if (current === this.documents) this.paintedDocument = current; return; }
      await delay(16);
    }
  }

  async settle(quietMs, capMs) {
    try { await this.isolated("quiet", { quietMs, capMs }, capMs + 1000); } catch { /* A navigation or a busy page: the snapshot that follows decides. */ }
  }

  async waitLoad(ms) {
    if (this.closed || this.contents.isDestroyed() || !this.contents.isLoadingMainFrame()) return;
    const wc = this.contents;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); wc.removeListener("did-stop-loading", done); wc.removeListener("did-fail-load", failed); wc.removeListener("destroyed", done); resolve(); };
      const failed = (_event, _code, _description, _url, isMainFrame) => { if (isMainFrame) done(); };
      const timer = setTimeout(done, ms);
      wc.on("did-stop-loading", done); wc.on("did-fail-load", failed); wc.once("destroyed", done);
    });
  }

  watchNavigation() {
    let settle;
    const started = new Promise(resolve => { settle = resolve; });
    const onStart = event => { if (event.isMainFrame && !event.isSameDocument) settle(true); };
    this.contents.on("did-start-navigation", onStart);
    return { started, dispose: () => { try { this.contents.removeListener("did-start-navigation", onStart); } catch { /* Destroyed. */ } settle(false); } };
  }

  /** The agent's input starts: a new window it opens from now until the action ends loads in this page. */
  beginGesture() { return (this.gesture = { loading: null }); }

  /**
   * After input: the navigation it started (a followed new window too), or the DOM quiet for 150 ms (at most 1 s); after
   * a request main let go, its answers and the rest of its burst (responses); then a fresh snapshot. A request the action
   * caused that waits for the server's decision ends the wait, once the rest of its burst is in (heldBurst): the reply
   * carries them as `held`, without a snapshot (a held page navigation keeps the page loading, and Electron runs no
   * isolated script until it stops). What main did with the requests comes in at reply(), not here.
   */
  async afterInput(before, watch, extra, gesture, acting = this.acting) {
    const held = acting ? acting.heldOnce.then(() => "held") : new Promise(() => {});
    const quiet = this.isolated("quiet", { quietMs: 150, capMs: 1000 }, 1500).then(() => false, () => true);
    const first = await Promise.race([watch.started, quiet, held]);
    watch.dispose();
    if (first !== "held") {
      if (gesture?.loading) await Promise.race([gesture.loading, held]);
      if (!acting?.held.length && (first || gesture?.loading || this.loadingMain())) {
        if ((await Promise.race([this.waitLoad(8000), held])) !== "held") await Promise.race([this.settle(150, 1500), held]);
      }
    }
    // Requests still being screened (a body read back) belong to this action too, and so does the rest of a burst: after
    // anything main let go, even when its answer came before the page went quiet.
    await acting?.screened();
    if (acting && !acting.held.length && acting.letGo.length) await this.responses(acting);
    if (acting?.held.length) await this.heldBurst(acting);
    if (acting?.held.length) return { navigated: this.navigations !== before, ...extra };
    return { ...(await this.snapshot({}, { navigated: this.navigations !== before })), ...extra };
  }

  /**
   * What main already did with the requests of this action: the decisions it carried out, what it let go (`sent`) and
   * what it refused. Every reply that ends the action carries them (reply()), a time limit or a failure too, and so does
   * an interrupt's abort: a model told only "timed out" would act again and send the same order or post a second time.
   */
  acted(acting) {
    if (!acting) return {};
    return { ...(acting.decided ? { decided: acting.decided.slice() } : {}), ...(acting.refused.length ? { refused: acting.refused.slice() } : {}),
      ...(acting.sent.length ? { sent: acting.sent.slice(), ...(acting.sentTotal > acting.sent.length ? { sentMore: acting.sentTotal - acting.sent.length } : {}) } : {}) };
  }

  loadingMain() { return !this.contents.isDestroyed() && this.contents.isLoadingMainFrame(); }

  /**
   * The server's answer for held requests: each one approved goes (its redirects too while they stay on that site),
   * each other one it was shown is cancelled, and one the page gave up meanwhile is reported as gone. One the page sent
   * after the reply the server answers (while the user decided) was never shown: it stays held and this reply carries
   * it, to be asked about next. Then the agent's action goes on: what follows is waited for as after its input, and a
   * request it causes is held again (sent at once with `allowRequests`). A `final` decision shows nothing more: everything not approved is cancelled, and
   * so is whatever the page sends while it runs.
   */
  async decide(request) {
    const answers = new Map(request.decisions.map(item => [item.id, item.allow]));
    const before = this.lastActing?.before ?? this.navigations, decided = [];
    const watch = this.watchNavigation(), gesture = this.beginGesture(), acting = this.beginActing(before, request.final ? FINAL : undefined, request.allowRequests);
    // Carried out at once, before anything can time out: every reply of this decision says what became of each.
    acting.decided = decided;
    for (const entry of [...this.pending.values()]) {
      const shown = entry.reported || answers.has(entry.id);
      if (!shown && !request.final) {
        if (entry.gone) this.pending.delete(entry.id); else acting.held.push(entry);
        continue;
      }
      const allow = answers.get(entry.id) === true;
      this.pending.delete(entry.id);
      if (entry.gone) { decided.push({ id: entry.id, outcome: "gone", reason: entry.gone }); continue; }
      if (allow) { this.approved.set(entry.requestId, entry.url); this.letGo(acting, entry.requestId); }
      else if (!answers.has(entry.id)) this.recordCancelled(entry.method, entry.url, shown ? "no decision came for it" : FINAL);
      entry.answer(!allow);
      decided.push({ id: entry.id, outcome: allow ? "sent" : "cancelled" });
    }
    for (const id of answers.keys()) if (!decided.some(item => item.id === id)) decided.push({ id, outcome: "gone", reason: "it is no longer waiting in this browser session" });
    this.lastActing = null;
    if (acting.held.length) acting.notify();
    return this.afterInput(before, watch, {}, gesture, acting);
  }

  /** Resize only this offscreen session. No user gesture: resize handlers do not gain permission to send writes. */
  async resizeViewport(request, stop) {
    stop?.throwIfAborted();
    await this.isolated("invalidateRefs");
    stop?.throwIfAborted();
    const size = { width: request.width, height: request.height };
    this.window.setContentSize(size.width, size.height);
    // Explicit CSS dimensions avoid OS display-scale rounding (e.g. 1280 becoming 1281 on Windows).
    // Desktop mode changes layout dimensions only: no mobile user agent, touch or account state.
    await this.contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
      width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false,
    });
    this.viewport = size;
    this.contents.invalidate();
    const deadline = Date.now() + 1500;
    for (;;) {
      await abortable(delay(32), stop);
      stop?.throwIfAborted();
      const result = await this.snapshot({});
      if (result.page.viewport.width === size.width && result.page.viewport.height === size.height) return result;
      if (Date.now() >= deadline) return { ...result, error: `Requested viewport ${size.width}x${size.height}, but Chromium reports ${result.page.viewport.width}x${result.page.viewport.height}.` };
    }
  }

  async snapshot(request, { canvases = false, navigated = false } = {}) {
    const args = { filter: request.filter ?? "", maxElements: 200, maxText: 20000 };
    let page;
    try { page = await this.isolated("snapshot", args, 5000); }
    catch (error) {
      // The document changed under the snapshot: wait for the new one and take it.
      if (this.closed || this.crashed) throw error;
      await this.waitLoad(5000);
      page = await this.isolated("snapshot", args, 5000);
    }
    if (!page || !Array.isArray(page.elements)) throw new Error(page?.error ?? "the page returned no snapshot");
    const { canvases: found, title: _title, next: _next, ...snapshot } = page;
    this.moduleScripts = snapshot.moduleScripts ?? 0;
    const result = { page: snapshot, navigated };
    if (canvases && found?.length) result.canvases = await this.canvasFigures(found, snapshot.viewport, true);
    return result;
  }

  /** Two captures 300 ms apart when asked: drawn (not one flat colour) and animating, as figures only. */
  async canvasFigures(list, viewport, twice) {
    const first = await this.contents.capturePage();
    let second;
    if (twice) { await delay(300); second = await this.contents.capturePage(); }
    const size = first.getSize(), a = first.toBitmap(), b = second && second.getSize().width === size.width ? second.toBitmap() : undefined;
    return list.map(canvas => ({ ref: canvas.ref, width: canvas.width, height: canvas.height, ...canvasStats(a, b, size, viewport, canvas.rect) }));
  }

  input(events) { for (const event of events) this.contents.sendInputEvent(event); }

  // click, fill and press refuse in the inspect phase as they do when acting (actionRefusal), so the server never
  // decides about an action that cannot happen. `stop` is checked after every wait: left-behind work sends no input.
  // From the moment the agent's input starts (beginActing), what the page sends with an external effect is held. Input
  // waits for the document's first presented paint (firstPaint), before the target is placed.
  async click(request, stop) {
    if (request.phase !== "inspect") await this.firstPaint(stop);
    const target = await this.isolated("resolve", { ref: request.ref, scroll: true, hitTest: true, secrets: request.phase !== "inspect" }, 3000);
    if (!target?.facts) return { error: target?.error ?? `ref ${request.ref} is not on the current page; take a snapshot` };
    const facts = target.facts, element = { element: facts, fingerprint: fingerprint(facts) }, refusal = actionRefusal("click", facts, target);
    if (request.phase === "inspect") return refusal ? { ...element, error: refusal } : element;
    if (request.expect && request.expect !== element.fingerprint) return { ...element, error: "the element changed after it was checked; nothing was clicked" };
    if (refusal) return { ...element, error: refusal };
    stop?.throwIfAborted();
    this.addSecrets(target.secrets);
    const before = this.navigations, watch = this.watchNavigation(), gesture = this.beginGesture(), { x, y } = target.point;
    this.beginActing(before, undefined, request.allowRequests, facts);
    this.input([{ type: "mouseMove", x, y }, { type: "mouseDown", x, y, button: "left", clickCount: 1 }, { type: "mouseUp", x, y, button: "left", clickCount: 1 }]);
    return this.afterInput(before, watch, element, gesture);
  }

  async fill(request, stop) {
    if (request.phase !== "inspect") await this.firstPaint(stop);
    const target = await this.isolated("resolve", { ref: request.ref, scroll: true, hitTest: false, secrets: request.phase !== "inspect" }, 3000);
    if (!target?.facts) return { error: target?.error ?? `ref ${request.ref} is not on the current page; take a snapshot` };
    const facts = target.facts, element = { element: facts, fingerprint: fingerprint(facts) };
    let key;
    if (request.key) { try { key = parseKey(request.key); } catch (error) { return { ...element, error: error.message }; } }
    const refusal = actionRefusal(request.action, facts, { key, value: request.value });
    if (request.phase === "inspect") return refusal ? { ...element, error: refusal } : element;
    const done = request.action === "select" ? "chosen" : "typed";
    if (request.expect && request.expect !== element.fingerprint) return { ...element, error: `the field changed after it was checked; nothing was ${done}` };
    if (refusal) return { ...element, error: refusal };
    stop?.throwIfAborted();
    // A value typed into a password field (or one the server calls secret) never reaches an external site.
    this.addSecrets(target.secrets);
    if (request.secret || (facts.tag === "input" && facts.type === "password")) this.addSecrets([request.value]);
    // Choosing an option or setting a date fires the page's change handlers in prepareFill: that is the agent's action too.
    const before = this.navigations, watch = this.watchNavigation(), gesture = this.beginGesture();
    this.beginActing(before, undefined, request.allowRequests, facts);
    const prepared = await this.isolated("prepareFill", { ref: request.ref, value: request.value }, 3000);
    if (prepared?.error || (!prepared?.done && !prepared?.focused)) {
      const error = prepared?.error ?? `${describeTarget(facts)} did not take the focus; nothing was typed`;
      // A change handler that sent something (or is being screened) is waited for and listed like any action's.
      if (!this.acting?.seen) { watch.dispose(); return { ...element, error }; }
      return this.afterInput(before, watch, { ...element, error }, gesture);
    }
    stop?.throwIfAborted();
    if (!prepared.done) {
      // insertText replaces the selected value like a paste, without the clipboard; an empty text clears it.
      if (request.value) await this.contents.insertText(request.value);
      else this.input(keyEvents(parseKey("Delete")));
    }
    // An Enter after an abort would send a form nobody is waiting for.
    if (key && !stop?.aborted) this.input(keyEvents(key));
    return this.afterInput(before, watch, element, gesture);
  }

  /** focus: the keyboard focus goes to the element. A page may answer its focus event with a request: screened like any action's. */
  async focus(request, stop) {
    if (request.phase !== "inspect") await this.firstPaint(stop);
    const target = await this.isolated("resolve", { ref: request.ref, scroll: true, hitTest: false, secrets: request.phase !== "inspect" }, 3000);
    if (!target?.facts) return { error: target?.error ?? `ref ${request.ref} is not on the current page; take a snapshot` };
    const facts = target.facts, element = { element: facts, fingerprint: fingerprint(facts) }, refusal = actionRefusal("focus", facts);
    if (request.phase === "inspect") return refusal ? { ...element, error: refusal } : element;
    if (request.expect && request.expect !== element.fingerprint) return { ...element, error: "the element changed after it was checked; nothing was focused" };
    if (refusal) return { ...element, error: refusal };
    stop?.throwIfAborted();
    this.addSecrets(target.secrets);
    const before = this.navigations, watch = this.watchNavigation(), gesture = this.beginGesture();
    this.beginActing(before, undefined, request.allowRequests, facts);
    const focused = await this.isolated("focus", { ref: request.ref }, 3000);
    if (focused?.error || !focused?.focused) {
      const error = focused?.error ?? `${describeTarget(facts)} did not take the keyboard focus; only fields, controls and elements with a tabindex can`;
      if (!this.acting?.seen) { watch.dispose(); return { ...element, error }; }
      return this.afterInput(before, watch, { ...element, error }, gesture);
    }
    return this.afterInput(before, watch, element, gesture);
  }

  async press(request, stop) {
    let key;
    try { key = parseKey(request.key); } catch (error) { return { error: error.message }; }
    if (clipboardShortcut(key)) return { error: CLIPBOARD_REFUSAL };
    if (request.phase !== "inspect") await this.firstPaint(stop);
    const secrets = request.phase !== "inspect", active = await this.isolated("active", { secrets }, 3000);
    let facts = active?.facts ?? { ref: "", tag: "body", role: "document", name: "" }, inside;
    // The key may go further than the page script sees: into a closed shadow root or a frame. DevTools looks; when it
    // cannot tell, the target is opaque, and a character typed there counts as typing a secret (lib/integrations/browserPolicy.ts).
    if (active?.hidden) {
      try { inside = await withTimeout(this.focusInside(secrets), 3000, "DevTools did not say where the focus is"); }
      catch { facts = { ...facts, opaque: active.hidden }; }
      if (inside) facts = inside.facts;
    }
    const element = { element: facts, fingerprint: fingerprint(facts) }, refusal = actionRefusal("press", facts, { key });
    if (request.phase === "inspect") return refusal ? { ...element, error: refusal } : element;
    if (request.expect && request.expect !== element.fingerprint) return { ...element, error: "the focused element changed after it was checked; nothing was pressed" };
    if (refusal) return { ...element, error: refusal };
    stop?.throwIfAborted();
    this.addSecrets(active?.secrets); this.addSecrets(inside?.secrets);
    const before = this.navigations, watch = this.watchNavigation(), gesture = this.beginGesture();
    this.beginActing(before, undefined, request.allowRequests, facts);
    this.input(keyEvents(key));
    return this.afterInput(before, watch, element, gesture);
  }

  async scroll(request, stop) {
    if (request.ref) {
      const moved = await this.isolated("scrollTo", { ref: request.ref }, 3000);
      if (moved?.error) return { error: moved.error };
    }
    if (!request.ref) await this.firstPaint(stop);
    stop?.throwIfAborted();
    const before = this.navigations, watch = this.watchNavigation();
    // A trusted wheel at the centre, so canvas and map wheel handlers see it as the user's. Chromium moves at most
    // one screen per wheel event (measured: one of 1200 px scrolled 800), so a longer scroll is several events, each
    // sent once the one before moved the page: two sent together now and then reached it as one (ui-browser, whose
    // Playwright attaches DevTools to every page, scrolled 800 of 1200 in 3 of its last 6 runs; a bridge probe under
    // Playwright in 1 of 58 tries, never without it).
    if (request.ref) return this.afterInput(before, watch, {});
    const amount = request.amount ?? this.viewport.height, steps = Math.max(1, Math.ceil(Math.abs(amount) / 600)), x = this.viewport.width / 2, y = this.viewport.height / 2;
    const start = await this.scrollMark(x, y);
    for (let index = 0; index < steps; index++) {
      const mark = index === 0 ? start : index < steps - 1 ? await this.scrollMark(x, y) : undefined;
      stop?.throwIfAborted();
      this.input([{ type: "mouseWheel", x, y, deltaX: 0, deltaY: -Math.round(amount / steps + (index === steps - 1 ? amount - Math.round(amount / steps) * steps : 0)), canScroll: true }]);
      if (mark !== undefined && index < steps - 1) await this.wheelArrived(mark, x, y, stop);
    }
    const reply = await this.afterInput(before, watch, {});
    // Whether the wheel moved the page, or what it scrolls under the centre. At the end, or over something that does not
    // scroll, nothing moves, and the tool said "Scrolled" anyway (live run of 2026-11-12: six times in one batch).
    const end = start === null || reply.error || reply.navigated ? null : await this.scrollMark(x, y);
    return end === null ? reply : { ...reply, scrolled: end !== start };
  }

  /** Where the page is scrolled under (x, y) (scrollMark in browser-page.js), or null when it cannot tell. */
  async scrollMark(x, y) {
    try { return (await this.isolated("scrollMark", { x, y }, 500))?.mark ?? null; } catch { return null; }
  }

  /** Until the page moved from `mark` after a wheel, at most WHEEL_WAIT_MS: a page that does not scroll (its end, a map) gets the next one then. */
  async wheelArrived(mark, x, y, stop) {
    const until = Date.now() + WHEEL_WAIT_MS;
    while (mark !== null && Date.now() < until && !this.closed && !stop?.aborted) {
      await delay(16);
      const now = await this.scrollMark(x, y);
      if (now === null || now !== mark) return;
    }
  }

  async wait(request, signal) {
    const limit = request.ms ?? 5000, started = Date.now(), awaited = request.selector ?? request.text;
    if (awaited === undefined) { await abortable(delay(limit), signal); return this.snapshot(request); }
    // What is awaited: an element matching the selector that is visible (a check's wait_for), or text on the page.
    const look = request.selector !== undefined ? ["hasVisible", { selector: request.selector }] : ["hasText", { text: request.text }];
    for (;;) {
      let found = false;
      try {
        const seen = await this.isolated(look[0], look[1], 1000);
        if (seen?.error) return { ...(await this.snapshot(request)), found: false, error: seen.error };
        found = Boolean(seen?.found);
      } catch { /* Between documents: try again. */ }
      if (found) return { ...(await this.snapshot(request)), found: true };
      if (Date.now() - started >= limit) return { ...(await this.snapshot(request)), found: false,
        error: request.selector !== undefined ? `no element matching '${request.selector.slice(0, 80)}' became visible within ${seconds(limit)} s`
          : `'${awaited.slice(0, 80)}' did not appear within ${seconds(limit)} s` };
      await abortable(delay(100), signal);
    }
  }

  async screenshot() {
    const image = await this.contents.capturePage(), size = image.getSize(), bitmap = image.toBitmap();
    let canvases = [];
    try {
      const page = await this.isolated("snapshot", { maxElements: 0, maxText: 0 }, 3000);
      canvases = (page?.canvases ?? []).map(canvas => ({ ref: canvas.ref, width: canvas.width, height: canvas.height, ...canvasStats(bitmap, undefined, size, page.viewport, canvas.rect) }));
    } catch { /* The picture stands on its own. */ }
    const whole = canvasStats(bitmap, undefined, size, size, { x: 0, y: 0, width: size.width, height: size.height });
    return { png: image.toPNG(), width: size.width, height: size.height, blank: Boolean(whole.blank), canvases };
  }

  async back() {
    const history = this.contents.navigationHistory;
    if (!history.canGoBack()) return { error: "there is no earlier page in this browser session" };
    const before = this.navigations, watch = this.watchNavigation(), entry = history.getEntryAtIndex(history.getActiveIndex() - 1)?.url;
    const expected = this.expected = entry ? { url: entry } : null;
    try {
      history.goBack();
      return await this.afterInput(before, watch, {});
    } finally { if (this.expected === expected) this.expected = null; }
  }

  reply(result, started) {
    // What main did with the action's requests is read here, as the reply is built, and nowhere earlier: one sent while
    // the reply waited (the snapshot, a time limit's check) is in it. In Auto mode the action ends in this same turn, so
    // a request the page sends from now on is its own and cancelled (BACKGROUND), never sent and left out of `sent`. Ask
    // mode keeps it open until run() ends: a request held meanwhile waits for the next decision (waiting).
    const acting = this.acting, acted = this.acted(acting);
    if (acting?.allow) acting.closed = true;
    const alive = !this.closed && !this.contents.isDestroyed();
    const reply = { instance: this.instance, url: alive ? this.contents.getURL() : this.pageUrl, title: alive ? this.contents.getTitle() : "", ms: Math.round(performance.now() - started), navigated: Boolean(result.navigated),
      ...(this.status !== undefined ? { status: this.status } : {}), console: this.console.slice(), failed: this.failed.slice(), blocked: this.blocked.slice(),
      cancelled: this.cancelled.slice(), cancelledTotal: this.cancelledTotal, seq: this.seq, notes: this.notes.splice(0) };
    for (const field of ["error", "page", "canvases", "element", "fingerprint", "png", "width", "height", "blank", "found"]) if (result[field] !== undefined) reply[field] = result[field];
    Object.assign(reply, acted);
    // What this action holds for the server's decision, whatever else happened: origin and path only, never a query.
    // Shown to the server now: a decision that leaves one out cancels it.
    const held = (acting?.held ?? []).filter(entry => this.pending.has(entry.id));
    for (const entry of held) entry.reported = true;
    if (held.length) reply.held = held.map(entry => ({ id: entry.id, method: entry.method, url: displayUrl(entry.url, this.root ?? undefined), origin: new URL(entry.url).origin, via: entry.via, digest: entry.digest }));
    // Electron loads what Chrome and Edge refuse from a double-clicked file: say so while it matters.
    if ((this.fileFetches || (this.fileScripts && this.moduleScripts)) && urlScope(reply.url, this.root ?? "") === "workspace") {
      reply.fidelity = { moduleFromFile: Boolean(this.fileScripts && this.moduleScripts), fetchFromFile: this.fileFetches > 0 };
    }
    return reply;
  }

  destroy() {
    if (this.closing) return this.closing;
    this.closed = true;
    // First, in the same turn: from here on no request leaves the partition, a service worker's included.
    try {
      const requests = this.ses.webRequest;
      requests.onBeforeRequest(refuseAll); requests.onBeforeSendHeaders(refuseAll);
      requests.onHeadersReceived(null); requests.onErrorOccurred(null); requests.onCompleted(null);
    } catch { /* Session gone. */ }
    clearTimeout(this.frameTimer); this.idleClose.stop(); this.frames.stop();
    // Nothing held goes out once the session is closing; a decision that comes later finds it gone.
    this.cancelPending("the browser session closed");
    this.secrets.clear();
    // Synchronous, so a closing main window leaves no window behind for window-all-closed.
    try { if (!this.window.isDestroyed()) this.window.destroy(); } catch { /* Already gone. */ }
    this.closing = (async () => {
      try { await this.ses.closeAllConnections(); } catch { /* Session gone. */ }
      try { await this.ses.clearStorageData(); } catch { /* Session gone. */ }
    })();
    return this.closing;
  }
}

function remember(key, reason) {
  closedReasons.set(key, reason);
  if (closedReasons.size > 100) closedReasons.delete(closedReasons.keys().next().value);
}

/** Closes this session, and forgets its key only while the key still names it: a timer or event of an old session never closes a newer one. */
function closeEntry(entry, reason) {
  if (sessions.get(entry.key) === entry) sessions.delete(entry.key);
  if (reason && !sessions.has(entry.key)) remember(entry.key, reason);
  return entry.destroy();
}

function closeSession(key, reason) {
  const entry = sessions.get(key);
  if (entry) return closeEntry(entry, reason);
  if (reason) remember(key, reason);
  return Promise.resolve();
}

/**
 * Synchronous from the lookup in act() to the map entry, so two opens on one new key share one session and no
 * window is ever left outside the map. An evicted session's window goes at once; its partition clears meanwhile.
 */
function createSession(key) {
  while (sessions.size >= MAX_SESSIONS) {
    // Not one that acts or waits for the user's decision, while another can go.
    const all = [...sessions.values()], idle = all.filter(entry => !entry.busy && !entry.idleClose.held);
    const oldest = (idle.length ? idle : all).reduce((a, b) => (a.lastUsed <= b.lastUsed ? a : b));
    void closeEntry(oldest, "closed to make room for another browser session");
  }
  const entry = new BrowserSession(key);
  sessions.set(key, entry);
  closedReasons.delete(key);
  return entry;
}

/** @param {import("../lib/integrations/browserTypes").BrowserRequest} request @param {AbortSignal=} signal */
async function act(request, signal) {
  validate(request);
  if (signal?.aborted) throw signal.reason;
  const started = performance.now(), key = request.session;
  if (request.action === "close") {
    const existed = sessions.has(key);
    await closeSession(key, "closed by the agent");
    return emptyReply(undefined, [existed ? "The browser session is closed." : "No browser session was open."]);
  }
  // No await from here to createSession: the lookup and the new entry happen in one turn.
  let entry = sessions.get(key);
  if (entry && (entry.crashed || entry.guardLost)) {
    const reason = entry.crashed ? `page crashed (${entry.crashed})` : `its page guard failed (${entry.guardLost})`;
    void closeEntry(entry, reason);
    if (request.action !== "open") return emptyReply(`${reason}; open the page again`);
    entry = undefined;
  }
  if (!entry) {
    if (request.action !== "open") {
      const reason = closedReasons.get(key);
      return emptyReply(reason ? `The browser session was closed (${reason}); open the page again.` : "No page is open in this browser session; use open first.");
    }
    if (!accepting) return emptyReply("The app is closing; the built-in browser does not open pages any more.");
    entry = createSession(key);
  }
  return entry.run(request, signal, started);
}

/** Every session goes; windows are destroyed before the first await. */
function closeAll() {
  const entries = [...sessions.values()];
  sessions.clear();
  for (const entry of entries) remember(entry.key, "the app closed its browser sessions");
  return Promise.all(entries.map(entry => entry.destroy())).then(() => undefined);
}

/** Quit, or the main window closed: every session goes and no new one starts, so no offscreen window keeps the app alive. */
function stop() {
  accepting = false;
  return closeAll();
}

/** Keeps the session under this key from its idle close until the returned function is called; nothing to hold gives a no-op. */
function hold(key) {
  const entry = sessions.get(key);
  return entry ? entry.hold() : () => {};
}

/**
 * The live view's facts about the session under this key (lib/integrations/browserView.ts), or why it is gone. Never a
 * frame; the session's clocks stay as they are.
 */
function view(key) {
  const entry = sessions.get(String(key));
  if (entry && !entry.closed) return entry.viewState();
  const reason = closedReasons.get(String(key));
  return { active: false, ...(reason ? { reason } : {}) };
}

/** The newest live-view frame after `after`, or null; each call renews the viewer's lease, without which no frame is kept. */
function frame(key, after) {
  const entry = sessions.get(String(key));
  if (!entry || entry.closed) return null;
  const kept = entry.frames.watch(Number.isSafeInteger(after) && after >= 0 ? after : 0);
  return kept ? { seq: kept.seq, jpeg: kept.jpeg, width: kept.width, height: kept.height, ms: kept.ms } : null;
}

export function installAgentBrowser() {
  const bridge = Object.freeze({ version: 1, act, close: (key, reason) => closeSession(String(key), typeof reason === "string" && reason ? reason.slice(0, 120) : "closed"), closeAll,
    hold: key => hold(String(key)), view, frame });
  globalThis.__sparkChatBrowser = bridge;
  globalThis.__sparkChatStopBrowser = stop;
  return bridge;
}
