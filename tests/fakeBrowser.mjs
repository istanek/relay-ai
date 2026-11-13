import { randomUUID } from "node:crypto";
import { actionRefusal, fingerprint, parseKey } from "../electron/browser-page.js";
import { carriesSecret, displayUrl, externalEffect, redirectRefusal, requestDigest } from "../electron/browser-policy.js";

/**
 * A stand-in for the main process's browser bridge (electron/browser-sessions.js,
 * lib/integrations/browserTypes.ts) for node tests: sessions by key, each with its own
 * instance and sequence numbers; pages by URL suffix; inspect returns element
 * facts and main's fingerprint, and main's refusals (actionRefusal) as error, in
 * the inspect phase as when acting; `expect` acts only on an unchanged element,
 * as main does. A hanging action ends on an abort: one whose reason has
 * keepSession keeps the session, any other closes it ("stopped"), as in main.
 * hold keeps a session from main's idle close, which a test runs at once with
 * expireIdle. Pages and effects come from the test.
 *
 * Requests follow main's rules through the same code (externalEffect,
 * carriesSecret, redirectRefusal, requestDigest): an effect's `sends` with an
 * external effect are held while the agent's action runs and come back as `held`
 * without a page; its `later` sends arrive while the server decides and are held
 * with them, to come back in the decision's reply (main's `waiting`); `decide`
 * sends the approved ones (their `then` runs, and what that sends is held again),
 * cancels the rest it was shown and reports one the test gave up as gone; `final`
 * cancels everything. A server's `redirect` sends a request on: to an external
 * site only an approved one, to its approved origin; any other such hop is refused
 * at once. With `allowRequests` (the server's Auto mode) what the action causes
 * is sent at once instead, as if approved, and listed as `sent`. A beacon, a
 * request no action caused (`background`) and one left undecided at the next
 * action are cancelled and counted; one that carries a typed password is
 * refused, in both modes. `sent` lists what reached a "server". An effect or a
 * send's `then` that returns `timeout: true` plays an action that runs past
 * main's time limit while the page waits for an answer: the reply has main's
 * error and no page, and still lists what was sent, refused and decided. One
 * that returns `hang: true` waits on until an abort: "Send now" (keepSession)
 * rejects with main's AbortError whose `acted` says what went, Stop closes the
 * session. The live view's `view` and `frame` answer as main does; a test
 * paints a session's frames itself.
 *
 * An element's `css` is the selector that names it: a request with `selector` acts on the one element that carries it.
 *
 * A page: { title, text, elements, total?, status?, canvases?, facts?: { ref: facts }, covered?: { ref: what covers it },
 *   console?: entries logged on load, passwords?: values in its password fields, background?: sends on load,
 *   focused?: ref of the element keys go to, or focusedFacts: facts of one no snapshot lists (main's `inside`, `opaque`),
 *   effects?: { ref | "key:Enter" | "ref+Enter": (session, request) => ({ navigate?: url, sends?: [send], later?: [send] }) } }
 * A send: { method = "POST", url, via = "form", body?, redirect?: url, then?: session => ({ navigate?, sends?, later?, timeout? }) }
 */
export const el = (ref, role, name, extra = {}) => ({ ref, role, name, tag: extra.tag ?? (role === "link" ? "a" : role === "textbox" ? "input" : role === "canvas" ? "canvas" : "button"),
  inViewport: true, rect: { x: 10, y: 10, width: 120, height: 24 }, ...extra });

const CREDENTIAL = "it carries a password to an external site";
const BACKGROUND = "sent while no agent action was running";
const FINAL = "the page kept sending requests after the last decision";

export function installFakeBrowser({ pages = {}, screenshot, hang = () => false, intercept } = {}) {
  const sessions = new Map(), calls = [], acted = [], closed = [], aborts = [], closedReasons = new Map(), sent = [];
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
    drop(key, "idle for 10 minutes");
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
  const cancel = (session, method, url, reason) => { session.cancelledTotal += 1; record(session, "cancelled", { method, url: displayUrl(url), reason }); };
  /** The action whose held requests wait for the server's decision: what the page sends meanwhile belongs to it. */
  const waiting = session => (session.pending.size && session.lastActing ? session.lastActing : null);
  /** Main's rules for what a page sends: through, held for the server (while `acting` or a waiting action), cancelled, or refused. */
  const send = (session, sends, acting) => {
    for (const item of sends ?? []) {
      const method = String(item.method ?? "POST").toUpperCase(), via = item.via ?? "form", owner = acting ?? waiting(session);
      if (!externalEffect({ method, url: item.url })) { deliver(session, item, acting, method); continue; }
      const secrets = [...session.secrets, ...(session.page?.passwords ?? [])];
      if (carriesSecret(item.body === undefined ? undefined : Buffer.from(item.body), item.url, secrets)) {
        record(session, "blocked", { url: displayUrl(item.url), reason: CREDENTIAL });
        owner?.refused.push({ method, url: displayUrl(item.url), reason: CREDENTIAL });
        continue;
      }
      if (!owner || via === "beacon" || via === "report") { cancel(session, method, item.url, owner ? "a beacon or report" : BACKGROUND); continue; }
      if (owner.refuseNew) { cancel(session, method, item.url, owner.refuseNew); continue; }
      // Auto mode: what the action causes goes at once, as an approved request would.
      if (owner.allow) { owner.sent.push({ id: ++session.heldNext, method, url: displayUrl(item.url), via }); deliver(session, item, owner, method, new URL(item.url).origin); continue; }
      const entry = { id: ++session.heldNext, method, url: displayUrl(item.url), origin: new URL(item.url).origin, via, item, full: item.url, reported: false, digest: requestDigest({ method, url: item.url, body: item.body }) };
      session.pending.set(entry.id, entry); owner.held.push(entry);
    }
  };
  /**
   * The request reaches its server, which may redirect it (307/308, method and body kept): a hop with an external effect
   * goes on only for an approved request, to its approved origin; any other is refused at once, as main does.
   */
  const deliver = (session, item, acting, method, approvedOrigin) => {
    sent.push({ method, url: displayUrl(item.url), body: item.body });
    if (item.redirect) {
      if (externalEffect({ method, url: item.redirect }) && new URL(item.redirect).origin !== approvedOrigin) {
        const reason = redirectRefusal(item.redirect), owner = acting ?? waiting(session);
        record(session, "blocked", { url: displayUrl(item.redirect), reason });
        if (owner) owner.refused.push({ method, url: displayUrl(item.redirect), reason, kind: "redirect", from: displayUrl(item.url) });
        else cancel(session, method, item.redirect, reason);
        return;
      }
      sent.push({ method, url: displayUrl(item.redirect), body: item.body });
    }
    apply(session, item.then?.(session), acting);
  };
  const apply = (session, outcome, acting) => {
    if (outcome?.navigate) load(session, outcome.navigate);
    if (outcome?.sends) send(session, outcome.sends, acting);
    if (outcome?.later) session.later.push(...outcome.later);
    if (outcome?.timeout && acting) acting.timeout = true;
    if (outcome?.hang && acting) acting.hang = true;
    return outcome ?? {};
  };
  /** An action that waits on (an answer that never comes) until an abort: main's answer to it, as in its run(). */
  const hung = (request, signal, acted) => new Promise((_, reject) => {
    const abort = () => {
      const keep = signal.reason?.keepSession === true;
      aborts.push({ action: request.action, keepSession: keep });
      if (!keep) { if (sessions.has(request.session)) drop(request.session, "stopped"); return reject(signal.reason); }
      reject(Object.keys(acted).length ? Object.assign(new Error(signal.reason.message), { name: "AbortError", keepSession: true, acted }) : signal.reason);
    };
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  });
  const actedOf = acting => ({ ...(acting.sent.length ? { sent: acting.sent } : {}), ...(acting.refused.length ? { refused: acting.refused } : {}) });
  const load = (session, url) => {
    const make = find(url);
    if (!make) return false;
    if (session.url && session.url !== "about:blank" && session.url !== url) session.previous = session.url;
    session.url = url; session.pageSeq = session.seq; session.page = typeof make === "function" ? make(session) : structuredClone({ ...make, effects: undefined, background: undefined });
    session.effects = typeof make === "function" ? session.page.effects ?? {} : make.effects ?? {};
    for (const entry of session.page.console ?? []) record(session, "console", entry);
    for (const entry of session.page.failedRequests ?? []) record(session, "failed", entry);
    for (const entry of session.page.blockedRequests ?? []) record(session, "blocked", entry);
    send(session, typeof make === "function" ? session.page.background : make.background, null);
    return true;
  };
  const cancelPending = (session, reason) => {
    for (const entry of session.pending.values()) if (!entry.gone) cancel(session, entry.method, entry.full, reason);
    session.pending.clear(); session.lastActing = null;
  };
  const drop = (key, reason) => {
    const session = sessions.get(key);
    if (session) cancelPending(session, "the browser session closed");
    sessions.delete(key);
    if (reason) closedReasons.set(key, reason);
  };
  const described = entry => ({ id: entry.id, method: entry.method, url: entry.url, origin: entry.origin, via: entry.via, digest: entry.digest });
  const reply = (session, fields = {}) => ({ instance: session?.instance, url: session?.url ?? "", title: session?.page?.title ?? "", ms: 5 + Math.floor(Math.random() * 40), navigated: false,
    ...(session?.page?.status ? { status: session.page.status } : {}), console: [...(session?.console ?? [])], failed: [...(session?.failed ?? [])], blocked: [...(session?.blocked ?? [])],
    cancelled: [...(session?.cancelled ?? [])], cancelledTotal: session?.cancelledTotal ?? 0, seq: session?.seq ?? 0, notes: session ? session.notes.splice(0) : [], ...fields });
  const snapshot = (session, filter) => {
    const page = session.page, needle = filter?.toLowerCase();
    const elements = needle ? page.elements.filter(item => `${item.name} ${item.value ?? ""}`.toLowerCase().includes(needle)) : page.elements;
    const text = needle ? page.text.split("\n").filter(line => line.toLowerCase().includes(needle)).join("\n") : page.text;
    return { viewport: { width: 1280, height: 800 }, scroll: page.scroll ?? { x: 0, y: 0, width: 1280, height: 2400 }, elements, total: needle ? elements.length : page.total ?? elements.length,
      text, textTruncated: Boolean(page.textTruncated), moduleScripts: 0 };
  };
  /** After an action or a decision: what it holds (no page, as in main; shown to the server now) or the page as it is now. */
  const settled = (session, acting, fields, navigated) => {
    const extra = { ...fields, ...(acting.refused.length ? { refused: acting.refused } : {}), ...(acting.sent?.length ? { sent: acting.sent } : {}) };
    // Main's timedOut while the answer to a request it let go still loads: what the action did comes with the error.
    if (acting.timeout) return reply(session, { ...extra, navigated, error: `${acting.action} timed out after 10 s while the page waited for the answer to a request it sent; it is still loading, so take a snapshot to see the answer` });
    const held = acting.held.filter(entry => session.pending.has(entry.id));
    session.lastActing = held.length ? acting : null;
    for (const entry of held) entry.reported = true;
    if (held.length) return reply(session, { ...extra, navigated, held: held.map(described) });
    return reply(session, { ...extra, navigated, page: snapshot(session) });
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
        if (!keep && sessions.has(request.session)) drop(request.session, "stopped");
        reject(signal.reason);
      }, { once: true }));
    }
    signal?.throwIfAborted();
    let session = sessions.get(request.session);
    const custom = intercept?.(request, session, (fields = {}) => reply(session, fields));
    if (custom) return custom;
    if (request.action === "close") { const existed = sessions.has(request.session); drop(request.session); closed.push(request.session); return reply(undefined, { notes: [existed ? "The browser session is closed." : "No browser session was open."] }); }
    if (!session) {
      const reason = closedReasons.get(request.session);
      if (request.action !== "open") return reply(undefined, { error: reason ? `The browser session was closed (${reason}); open the page again.` : "No page is open in this browser session; use open first." });
      closedReasons.delete(request.session);
      session = { instance: randomUUID(), seq: 0, console: [], failed: [], blocked: [], cancelled: [], cancelledTotal: 0, notes: [], url: "about:blank", page: null, holds: 0, pending: new Map(), heldNext: 0,
        secrets: new Set(), later: [], lastActing: null };
      sessions.set(request.session, session);
    }
    // What the page sent while the server decided arrives now, held with what waits (main's `waiting`)...
    send(session, session.later.splice(0), null);
    // ...and when the server moved on without deciding, main cancels what is held first.
    if (request.action !== "decide" && session.pending.size) cancelPending(session, "no decision came before the next action");
    // An element named by a CSS selector gets its ref first, as in main: exactly one element of the page carries it (`css`).
    if (request.selector !== undefined && request.action !== "wait") {
      const found = (session.page?.elements ?? []).filter(item => item.css === request.selector);
      if (found.length !== 1) return reply(session, { error: found.length ? `selector ${request.selector} matches ${found.length} elements; it must match exactly one`
        : `selector ${request.selector} matches no element on the current page; take a snapshot, or wait if it appears later` });
      request = { ...request, ref: found[0].ref };
    }
    switch (request.action) {
      case "open": {
        if (!load(session, request.url)) return reply(session, { error: `failed to load ${request.url.replace(/[?#].*$/, "")} (net::ERR_FILE_NOT_FOUND)` });
        return reply(session, { navigated: true, page: snapshot(session), ...(session.page.canvases ? { canvases: session.page.canvases } : {}) });
      }
      case "snapshot": return reply(session, { page: snapshot(session, request.filter), ...(session.page.canvases ? { canvases: session.page.canvases } : {}) });
      case "click": case "fill": case "select": case "focus": case "press": {
        const target = request.action === "press" ? (session.page.focusedFacts ?? (session.page.focused ? facts(session, session.page.focused) : { ref: "", tag: "body", role: "document", name: session.page.title })) : facts(session, request.ref);
        if (!target) return reply(session, { error: `ref ${request.ref} is not on the current page; take a snapshot` });
        const element = { element: target, fingerprint: fingerprint(target) };
        const refusal = actionRefusal(request.action, target, { covered: session.page.covered?.[target.ref], key: request.key ? parseKey(request.key) : undefined, value: request.value });
        if (request.phase === "inspect") return reply(session, refusal ? { ...element, error: refusal } : element);
        const thing = request.action === "click" || request.action === "focus" ? "element" : request.action === "press" ? "focused element" : "field";
        const done = { click: "clicked", fill: "typed", select: "chosen", focus: "focused", press: "pressed" }[request.action];
        if (request.expect && request.expect !== element.fingerprint) return reply(session, { ...element, error: `the ${thing} changed after it was checked; nothing was ${done}` });
        if (refusal) return reply(session, { ...element, error: refusal });
        // A list takes one of its options, by value or label, as main's page script chooses it.
        const options = request.action === "select" ? session.page.elements.find(item => item.ref === request.ref)?.options : undefined;
        if (options && !options.includes(request.value)) return reply(session, { ...element, error: `no option '${request.value}' in ${request.ref}; options: ${options.join(", ")}` });
        acted.push(structuredClone(request));
        if (request.action === "focus") session.page.focused = request.ref;
        // A value typed into a password field, or one the server calls secret, never reaches an external site.
        if (request.action === "fill" && request.value && (request.secret || target.type === "password")) session.secrets.add(request.value);
        const acting = { action: request.action, held: [], refused: [], sent: [], allow: request.allowRequests === true }, before = session.url;
        const effect = session.effects[request.action === "press" ? `key:${request.key}` : request.action === "fill" && request.key ? `${request.ref}+${request.key}` : request.ref];
        apply(session, effect?.(session, request), acting);
        if (acting.hang) { const done = actedOf(acting); return hung(request, signal, Object.keys(done).length ? { ...done, element: target } : {}); }
        return settled(session, acting, element, session.url !== before);
      }
      case "decide": {
        const answers = new Map(request.decisions.map(item => [item.id, item.allow])), acting = { action: "decide", held: [], refused: [], sent: [], allow: request.allowRequests === true, ...(request.final ? { refuseNew: FINAL } : {}) }, decided = [], before = session.url;
        for (const entry of [...session.pending.values()]) {
          // Sent after the reply the server answers: never shown, so it stays held and this reply carries it.
          const shown = entry.reported || answers.has(entry.id);
          if (!shown && !request.final) { if (entry.gone) session.pending.delete(entry.id); else acting.held.push(entry); continue; }
          session.pending.delete(entry.id);
          if (entry.gone) { decided.push({ id: entry.id, outcome: "gone", reason: entry.gone }); continue; }
          if (answers.get(entry.id) === true) {
            decided.push({ id: entry.id, outcome: "sent" });
            deliver(session, entry.item, acting, entry.method, entry.origin);
          } else {
            if (!answers.has(entry.id)) cancel(session, entry.method, entry.full, shown ? "no decision came for it" : FINAL);
            decided.push({ id: entry.id, outcome: "cancelled" });
          }
        }
        for (const id of answers.keys()) if (!decided.some(item => item.id === id)) decided.push({ id, outcome: "gone", reason: "it is no longer waiting in this browser session" });
        session.lastActing = null;
        if (acting.hang) return hung(request, signal, { decided, ...actedOf(acting) });
        return settled(session, acting, { decided }, session.url !== before);
      }
      case "scroll": {
        const effect = session.effects.scroll, before = JSON.stringify(session.page.scroll ?? null);
        effect?.(session, request);
        // As the bridge (electron/browser-sessions.js scroll): a scroll by an amount says whether the wheel moved anything.
        return reply(session, { page: snapshot(session), ...(request.ref ? {} : { scrolled: JSON.stringify(session.page.scroll ?? null) !== before }) });
      }
      case "wait": {
        const within = `within ${((request.ms ?? 5000) / 1000).toFixed(1).replace(/\.0$/, "")} s`;
        // A selector waits for any element of the page that carries it (`css`), as main waits for one that is visible.
        if (request.selector !== undefined) {
          const found = (session.page.elements ?? []).some(item => item.css === request.selector);
          return reply(session, { page: snapshot(session), found, ...(found ? {} : { error: `no element matching '${request.selector.slice(0, 80)}' became visible ${within}` }) });
        }
        const found = request.text === undefined || session.page.text.toLowerCase().includes(request.text.toLowerCase());
        return reply(session, { page: snapshot(session), ...(request.text !== undefined ? { found } : {}), ...(found ? {} : { error: `'${request.text.slice(0, 80)}' did not appear ${within}` }) });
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
  // The live view, as main answers it: a session's page and its console errors since it loaded; frames a test paints,
  // kept only while watched (main's lease is frameLease in electron/browser-page.js, tested on its own).
  const watches = [];
  const view = key => {
    const session = sessions.get(key);
    if (!session) return { active: false, ...(closedReasons.has(key) ? { reason: closedReasons.get(key) } : {}) };
    const since = session.pageSeq ?? 0, errors = session.console.filter(entry => entry.level === "error" && entry.seq > since);
    return { active: true, url: session.url, title: session.page?.title ?? "", loading: false, busy: false, frameSeq: session.frame?.seq ?? 0, errorCount: errors.length,
      errors: errors.slice(-5).map(({ text, source, line }) => ({ text, ...(source ? { source } : {}), ...(line ? { line } : {}) })), failedCount: session.failed.filter(entry => entry.seq > since).length };
  };
  const frame = (key, after) => {
    watches.push({ key, after });
    const kept = sessions.get(key)?.frame;
    return kept && kept.seq > after ? kept : null;
  };
  let painted = 0;
  const bridge = Object.freeze({ version: 1, act, close: async (key, reason) => { closed.push(key); drop(key, sessions.has(key) ? reason ?? "closed" : undefined); }, closeAll: async () => { for (const key of [...sessions.keys()]) drop(key); }, hold, view, frame });
  globalThis.__sparkChatBrowser = bridge;
  return { bridge, sessions, calls, acted, closed, aborts, record, expireIdle, sent, watches,
    /** The page under this key painted a frame (a JPEG the test made); frames are numbered across sessions, as in main. */
    paint: (key, jpeg) => { const session = sessions.get(key); if (session) session.frame = { seq: ++painted, jpeg, width: 960, height: 600 }; },
    /** Calls that act on the page, not the inspections before them. */
    actions: () => calls.filter(call => call.phase !== "inspect"),
    /** Holds on the session under this key that were not let go yet. */
    held: key => sessions.get(key)?.holds ?? 0,
    /** Requests waiting in the session under this key for the server's decision. */
    pending: key => [...(sessions.get(key)?.pending.values() ?? [])].map(described),
    /** The page gives up everything it holds (its fetch aborted): a later decision finds it gone. */
    giveUp: key => { for (const entry of sessions.get(key)?.pending.values() ?? []) entry.gone = "the page gave it up while it waited"; },
    /** The page sends these by itself, while no agent action runs. */
    background: (key, sends) => send(sessions.get(key), sends, null),
    uninstall() { if (globalThis.__sparkChatBrowser === bridge) delete globalThis.__sparkChatBrowser; } };
}
