import { randomUUID } from "node:crypto";
import { actionRefusal, fingerprint, parseKey } from "../electron/browser-page.js";

/**
 * A stand-in for the main process's browser bridge (electron/browser-sessions.js,
 * lib/browserTypes.ts) for node tests: sessions by key, each with its own
 * instance and sequence numbers; pages by URL suffix; inspect returns element
 * facts and main's fingerprint, and main's refusals (actionRefusal) as error, in
 * the inspect phase as when acting; `expect` acts only on an unchanged element,
 * as main does. A hanging action ends on an abort: one whose reason has
 * keepSession keeps the session, any other closes it ("stopped"), as in main.
 * hold keeps a session from main's idle close, which a test runs at once with
 * expireIdle. Pages and effects come from the test.
 *
 * A page: { title, text, elements, total?, status?, canvases?, facts?: { ref: facts }, covered?: { ref: what covers it },
 *   console?: entries logged on load, effects?: { ref | "key:Enter": (session, request) => ({ navigate?: url }) } }
 */
export const el = (ref, role, name, extra = {}) => ({ ref, role, name, tag: extra.tag ?? (role === "link" ? "a" : role === "textbox" ? "input" : role === "canvas" ? "canvas" : "button"),
  inViewport: true, rect: { x: 10, y: 10, width: 120, height: 24 }, ...extra });

export function installFakeBrowser({ pages = {}, screenshot, hang = () => false, intercept } = {}) {
  const sessions = new Map(), calls = [], acted = [], closed = [], aborts = [], closedReasons = new Map();
  // Holds count per session object, as in main: letting go of a closed session's hold never touches a newer one.
  const hold = key => {
    const session = sessions.get(key);
    if (!session) return () => {};
    session.holds += 1;
    let released = false;
    return () => { if (released) return; released = true; session.holds -= 1; };
  };
  /** Main's idle close as if its 10 minutes had passed now: the session goes unless it is held. True when it went. */
  const expireIdle = key => {
    const session = sessions.get(key);
    if (!session || session.holds > 0) return false;
    sessions.delete(key); closedReasons.set(key, "idle for 10 minutes");
    return true;
  };
  // The longest matching key: a full URL before a bare file name that ends it. File URLs are percent-encoded.
  const find = url => {
    let bare = url.replace(/[?#].*$/s, "").toLowerCase();
    try { bare = decodeURIComponent(bare); } catch { /* Not encoded. */ }
    const matches = Object.entries(pages).filter(([key]) => bare === key.toLowerCase() || bare.endsWith(`/${key.toLowerCase()}`));
    return matches.sort((a, b) => b[0].length - a[0].length)[0]?.[1];
  };
  const record = (session, kind, entry) => { session.seq += 1; session[kind].push({ seq: session.seq, ...entry }); };
  const load = (session, url) => {
    const make = find(url);
    if (!make) return false;
    if (session.url && session.url !== "about:blank" && session.url !== url) session.previous = session.url;
    session.url = url; session.page = typeof make === "function" ? make(session) : structuredClone({ ...make, effects: undefined });
    session.effects = typeof make === "function" ? session.page.effects ?? {} : make.effects ?? {};
    for (const entry of session.page.console ?? []) record(session, "console", entry);
    for (const entry of session.page.failedRequests ?? []) record(session, "failed", entry);
    for (const entry of session.page.blockedRequests ?? []) record(session, "blocked", entry);
    return true;
  };
  const reply = (session, fields = {}) => ({ instance: session?.instance, url: session?.url ?? "", title: session?.page?.title ?? "", ms: 5 + Math.floor(Math.random() * 40), navigated: false,
    ...(session?.page?.status ? { status: session.page.status } : {}), console: [...(session?.console ?? [])], failed: [...(session?.failed ?? [])], blocked: [...(session?.blocked ?? [])],
    seq: session?.seq ?? 0, notes: session ? session.notes.splice(0) : [], ...fields });
  const snapshot = (session, filter) => {
    const page = session.page, needle = filter?.toLowerCase();
    const elements = needle ? page.elements.filter(item => `${item.name} ${item.value ?? ""}`.toLowerCase().includes(needle)) : page.elements;
    const text = needle ? page.text.split("\n").filter(line => line.toLowerCase().includes(needle)).join("\n") : page.text;
    return { viewport: { width: 1280, height: 800 }, scroll: page.scroll ?? { x: 0, y: 0, width: 1280, height: 2400 }, elements, total: needle ? elements.length : page.total ?? elements.length,
      text, textTruncated: Boolean(page.textTruncated), moduleScripts: 0 };
  };
  // Text-like fields are editable, as main's factsOf says (an input without a type is text).
  const TEXT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number"]);
  const facts = (session, ref) => {
    const element = session.page.elements.find(item => item.ref === ref);
    if (!element) return undefined;
    const editable = element.tag === "textarea" || (element.tag === "input" && TEXT_TYPES.has(element.type ?? "text"));
    return { ref, tag: element.tag, role: element.role, name: element.name, ...(element.type ? { type: element.type } : {}), ...(editable ? { editable: true } : {}),
      ...(element.disabled ? { disabled: true } : {}), ...(session.page.facts?.[ref] ?? {}) };
  };
  async function act(request, signal) {
    calls.push(structuredClone(request));
    if (hang(request)) {
      return new Promise((_, reject) => signal?.addEventListener("abort", () => {
        const keep = signal.reason?.keepSession === true;
        aborts.push({ action: request.action, keepSession: keep });
        if (!keep && sessions.delete(request.session)) closedReasons.set(request.session, "stopped");
        reject(signal.reason);
      }, { once: true }));
    }
    signal?.throwIfAborted();
    let session = sessions.get(request.session);
    const custom = intercept?.(request, session, (fields = {}) => reply(session, fields));
    if (custom) return custom;
    if (request.action === "close") { const existed = sessions.delete(request.session); closed.push(request.session); return reply(undefined, { notes: [existed ? "The browser session is closed." : "No browser session was open."] }); }
    if (!session) {
      const reason = closedReasons.get(request.session);
      if (request.action !== "open") return reply(undefined, { error: reason ? `The browser session was closed (${reason}); open the page again.` : "No page is open in this browser session; use open first." });
      closedReasons.delete(request.session);
      session = { instance: randomUUID(), seq: 0, console: [], failed: [], blocked: [], notes: [], url: "about:blank", page: null, holds: 0 };
      sessions.set(request.session, session);
    }
    switch (request.action) {
      case "open": {
        if (!load(session, request.url)) return reply(session, { error: `failed to load ${request.url.replace(/[?#].*$/, "")} (net::ERR_FILE_NOT_FOUND)` });
        return reply(session, { navigated: true, page: snapshot(session), ...(session.page.canvases ? { canvases: session.page.canvases } : {}) });
      }
      case "snapshot": return reply(session, { page: snapshot(session, request.filter), ...(session.page.canvases ? { canvases: session.page.canvases } : {}) });
      case "click": case "type": case "press": {
        const target = request.action === "press" ? (session.page.focused ? facts(session, session.page.focused) : { ref: "", tag: "body", role: "document", name: session.page.title }) : facts(session, request.ref);
        if (!target) return reply(session, { error: `ref ${request.ref} is not on the current page; take a snapshot` });
        const element = { element: target, fingerprint: fingerprint(target) };
        const refusal = actionRefusal(request.action, target, { covered: session.page.covered?.[target.ref], key: request.key ? parseKey(request.key) : undefined, text: request.text });
        if (request.phase === "inspect") return reply(session, refusal ? { ...element, error: refusal } : element);
        if (request.expect && request.expect !== element.fingerprint) return reply(session, { ...element, error: "the element changed after approval; nothing was clicked" });
        if (refusal) return reply(session, { ...element, error: refusal });
        acted.push(structuredClone(request));
        const effect = session.effects[request.action === "press" ? `key:${request.key}` : request.action === "type" && request.key ? `${request.ref}+${request.key}` : request.ref];
        const outcome = effect?.(session, request) ?? {};
        if (outcome.navigate) { load(session, outcome.navigate); return reply(session, { ...element, navigated: true, page: snapshot(session) }); }
        return reply(session, { ...element, page: snapshot(session) });
      }
      case "scroll": {
        const effect = session.effects.scroll;
        effect?.(session, request);
        return reply(session, { page: snapshot(session) });
      }
      case "wait": {
        const found = request.text === undefined || session.page.text.toLowerCase().includes(request.text.toLowerCase());
        return reply(session, { page: snapshot(session), ...(request.text !== undefined ? { found } : {}), ...(found ? {} : { error: `'${request.text.slice(0, 80)}' did not appear within ${((request.ms ?? 5000) / 1000).toFixed(1).replace(/\.0$/, "")} s` }) });
      }
      case "screenshot": {
        const shot = typeof screenshot === "function" ? screenshot(session) : screenshot;
        if (!shot) return reply(session, { error: "screenshot failed: no picture" });
        return reply(session, { png: shot.png, width: shot.width ?? 1280, height: shot.height ?? 800, blank: Boolean(shot.blank), canvases: shot.canvases ?? [] });
      }
      case "back": {
        if (!session.previous) return reply(session, { error: "there is no earlier page in this browser session" });
        load(session, session.previous);
        return reply(session, { navigated: true, page: snapshot(session) });
      }
      default: throw new TypeError(`Unknown browser action ${request.action}.`);
    }
  }
  const bridge = Object.freeze({ version: 1, act, close: async key => { closed.push(key); sessions.delete(key); }, closeAll: async () => { sessions.clear(); }, hold });
  globalThis.__sparkChatBrowser = bridge;
  return { bridge, sessions, calls, acted, closed, aborts, record, expireIdle,
    /** Calls that act on the page, not the inspections before them. */
    actions: () => calls.filter(call => call.phase !== "inspect"),
    /** Holds on the session under this key that were not let go yet. */
    held: key => sessions.get(key)?.holds ?? 0,
    uninstall() { if (globalThis.__sparkChatBrowser === bridge) delete globalThis.__sparkChatBrowser; } };
}
