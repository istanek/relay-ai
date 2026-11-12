import { statSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseKey } from "../../electron/browser-page.js";
import { displayUrl, hostKind, inside, matchesBlockedOrigin, PathPolicyError, urlScope } from "../../electron/browser-policy.js";
import type { BrowserAction, BrowserScope, ElementFacts, HeldRequest } from "./browserTypes";

/**
 * The built-in browser's server-side policy (docs/BROWSER.md): which targets
 * may be opened, which model servers stay out of reach, what an action on a
 * page amounts to, and what is decided when. Pure over its inputs except for
 * the file checks of normalizeTarget. Host classification and file containment
 * are the same code main enforces (electron/browser-policy.js), so the two
 * cannot disagree.
 *
 * The approval boundary is the network: main screens every request the agent's
 * action causes that can change something on an external site, and
 * decideRequest says what happens to it: in Auto mode it goes, in Ask mode the
 * user is asked (the owner's decision of 2026-10-01: a browser that asks in
 * Auto mode makes no sense). The action classes below are a heuristic over the
 * element (they cannot see the page's JavaScript handlers), so they only word
 * the approval and refuse typing a secret on an external site before anything
 * is typed, in both modes. The safety anchor is still the empty, account-less
 * session; a Jev judgment may only escalate, never authorize (spec B11).
 */

export type ActionClass = "read" | "input" | "interact" | "submit" | "credential" | "blocked";
export type Classification = { class: ActionClass; reason: string };
export type BrowserTarget = { url: string; scope: BrowserScope; display: string; path?: string };
export type Decision = { verdict: "allow" } | { verdict: "refuse"; reason: string };
export type RequestDecision = { verdict: "allow" } | { verdict: "ask" } | { verdict: "refuse"; reason: string; declined?: boolean };

const MAX_FILE = 64 * 1024 * 1024;
const DRIVE_OR_UNC = /^[a-zA-Z]:[\\/]|^[\\/]{2}/;
// localhost:5173 and 127.0.0.1:8080 without a scheme mean a local server, not a file or a scheme.
const LOCAL_SERVER = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i;
const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const UNSUPPORTED = "Only workspace files (a path such as index.html, or a file:// URL inside the workspace) and http(s) URLs can be opened.";

function fileTarget(candidate: string, root: string, shown: string, suffix = ""): BrowserTarget {
  let real: string;
  try { real = inside(candidate, root); }
  catch (error) {
    const code = error instanceof PathPolicyError ? error.code : "";
    if (code === "outside") throw new Error(`${shown} is outside the workspace; copy it into the workspace or change the workspace.`);
    if (code === "missing") throw new Error(`${shown} does not exist in the workspace.${/^[\w-]+(\.[\w-]+)+(\/|$)/.test(shown) && !/\.html?$/i.test(shown) ? ` For a website use a full URL such as https://${shown}.` : ""}`);
    if (code === "not-file") throw new Error(`${shown} is not a regular file; open an HTML file such as index.html.`);
    if (code === "invalid") throw new Error(`${shown}: ${(error as Error).message}`);
    throw error;
  }
  if (statSync(real).size > MAX_FILE) throw new Error(`${shown} is larger than 64 MiB.`);
  const base = relative(inside(".", root, { directory: true }), real).split(sep).join("/");
  return { url: pathToFileURL(real).href + suffix, scope: "workspace", display: base, path: real };
}

/** A relative path may carry ?query or #hash for the page: split them off when the whole string is not a file. */
function pathTarget(raw: string, root: string): BrowserTarget {
  const cut = raw.search(/[?#]/);
  if (cut > 0) {
    try { return fileTarget(raw, root, raw); }
    catch { return fileTarget(raw.slice(0, cut), root, raw.slice(0, cut), raw.slice(cut)); }
  }
  return fileTarget(raw, root, raw);
}

/**
 * Resolve the url argument of browser open. A path or file:// URL must be a
 * regular file of at most 64 MiB inside the workspace, after junctions and
 * symlinks; http(s) passes, except URLs with credentials and the blocked
 * origins (the app, model servers). Throws a model-facing Error otherwise.
 */
export function normalizeTarget(input: string, { root, blockedOrigins = [] }: { root: string; blockedOrigins?: readonly string[] }): BrowserTarget {
  let raw = String(input ?? "").trim();
  if (!raw) throw new Error("browser open needs url: a workspace path such as index.html, a file:// URL or an http(s) URL.");
  if (LOCAL_SERVER.test(raw)) raw = `http://${raw}`;
  const scheme = DRIVE_OR_UNC.test(raw) ? undefined : SCHEME.exec(raw)?.[1]?.toLowerCase();
  if (!scheme) return pathTarget(raw, root);
  if (scheme === "file") {
    let url: URL;
    try { url = new URL(raw); } catch { throw new Error(`${raw.slice(0, 200)} is not a valid file URL.`); }
    if (url.host) throw new Error("UNC paths (file://server/share) cannot be opened; copy the file into the workspace.");
    let path: string;
    try { path = fileURLToPath(url); } catch { throw new Error(`${raw.slice(0, 200)} is not a valid file URL.`); }
    return fileTarget(path, root, path, url.search + url.hash);
  }
  if (scheme !== "http" && scheme !== "https") throw new Error(UNSUPPORTED);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`${raw.slice(0, 200)} is not a valid URL.`); }
  if (!url.hostname) throw new Error(`${raw.slice(0, 200)} has no host.`);
  if (url.username || url.password) throw new Error("URLs with a user name or password are refused; this browser has no accounts.");
  if (matchesBlockedOrigin(url, [...blockedOrigins])) throw new Error(`${displayUrl(url.href)} is this app's own server or a model server; the browser does not open it.`);
  return { url: url.href, scope: hostKind(url) === "loopback" ? "loopback" : "external", display: displayUrl(url.href) };
}

// Host names that only mean something on a LAN: a single label (dgx-spark), mDNS (.local) and private suffixes.
const LAN_NAME = /^[^.:[\]]+\.?$|\.(?:local|lan|home|home\.arpa|internal|intranet|corp|localdomain)\.?$/i;
const hasKey = (key?: string) => Boolean(key && key !== "not-needed");

/**
 * Origins the browser never loads: the app itself, every model connection
 * except a cloud API, and the model servers the app knows without a connection
 * (`known`: the local llama-server's port, Ollama's on this computer and the LAN
 * ones discovery found). A cloud API is https on a public host name with an API
 * key: the browser has no key, and the origin may also be a website
 * (openrouter.ai). Anything else is taken for a server on this machine or the
 * LAN whose API answers without a key (Ollama, llama-server, vLLM), whether
 * named by address (192.168.1.5), by name (dgx-spark, gpu.local) or reached over
 * plain http. A loopback entry covers every loopback name on its port.
 */
export function blockedOriginsFor(endpoints: readonly { baseUrl: string; apiKey?: string }[], appOrigin?: string | null, known: readonly string[] = []): string[] {
  const origins = new Set<string>();
  for (const origin of [appOrigin, ...known]) {
    if (!origin) continue;
    try { const url = new URL(origin); if (url.protocol === "http:" || url.protocol === "https:") origins.add(url.origin); } catch { /* Not a URL: nothing to block. */ }
  }
  for (const endpoint of endpoints) {
    let url: URL;
    try { url = new URL(endpoint.baseUrl); } catch { continue; }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const cloud = url.protocol === "https:" && hostKind(url) === "public" && !LAN_NAME.test(url.hostname) && hasKey(endpoint.apiKey);
    if (!cloud) origins.add(url.origin);
  }
  return [...origins];
}

/** The rules a page falls under, from its main-frame URL; "blocked" is a file outside the workspace. */
export function scopeOf(url: string, root: string): BrowserScope | "blocked" {
  return urlScope(url, root);
}

const RANK: Record<ActionClass, number> = { read: 0, input: 1, interact: 2, submit: 3, credential: 4, blocked: 5 };
const stronger = (a: Classification, b: Classification) => RANK[b.class] > RANK[a.class] ? b : a;
const plain = (text?: string) => (text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** camelCase and separators become words, so cardNumber, card_number and cc-number read as "card number". */
const words = (text?: string) => plain((text ?? "").replace(/([a-z])([A-Z])/g, "$1 $2")).replace(/[^a-z0-9]+/g, " ").trim();

// A purchase, message, publication, deletion, booking or account change. Czech after diacritics are removed.
const CONSEQUENTIAL = new RegExp(String.raw`\b(?:buy|purchase|order|pay|checkout|check out|send|post|publish|submit|delete|remove|confirm|transfer|subscribe|unsubscribe|book|reserve|donate|apply|upload|share|invite|sign up|signup|register|accept|agree|save changes|` +
  String.raw`koupit|kup|kupte|objedn\w*|zaplat\w*|odesl\w*|odesli\w*|publik\w*|smaz\w*|vymaz\w*|odstran\w*|potvrd\w*|preve(?:st|d)\w*|prihlas\w*|registr\w*|rezerv\w*|sdil\w*|uloz|ulozit|ulozte)\b`);
// Checkout, cart, payment, billing and account-deletion pages: any click there may complete something.
const SENSITIVE_PAGE = /(?:^|[/_.-])(?:checkout|carts?|baskets?|payments?|billing|delete|close-account)(?:$|[/_.-])/;
const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z-]+)(?:\s|$)/;
// Not a bare "cc": that is also the carbon-copy field of a mail form.
const SECRET_WORDS = /\b(?:password|passwd|passcode|pwd|pin|cvv|cvc|csc|iban|otp|card|cardnumber|creditcard|debitcard|ccnumber|cc (?:number|num|exp\w*|csc|cvc|cvv|name)|heslo|karta|karty|kartu|karte|rodne cislo)\b/;
const ENTER = new Set(["enter", "return", "numpadenter"]), SPACE = new Set(["space", "spacebar"]), ERASE = new Set(["backspace", "delete", "del"]);
const COPY_MODIFIERS = new Set(["control", "ctrl", "meta", "cmd", "command", "super"]);
// Input types that take typed text, as main's pageAgent reads them; an input without a type is text.
const TEXT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number"]);
// Controls a click, Enter or Space activates even when the page makes them editable (contenteditable on them or around
// them, designMode): measured in Electron 44. pageAgent's CONTROL selector names the same controls.
const CONTROL_TAGS = new Set(["a", "area", "button", "summary", "label", "select", "option"]);
const CONTROL_ROLES = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "checkbox", "radio", "switch", "treeitem", "slider"]);
// Inputs that Enter or Space activates like a button, as pageAgent's BUTTON_INPUTS.
const BUTTON_INPUTS = new Set(["submit", "image", "button", "reset", "color", "file"]);

/**
 * The key as main presses it: parsed by main's own parseKey, so a carriage return or line feed is Enter here too.
 * Modifiers and name in lower case ("control", "enter", "a"); undefined for a key main refuses to press.
 */
function keyParts(key?: string): { modifiers: string[]; name: string } | undefined {
  if (key === undefined) return undefined;
  try { const { name, modifiers } = parseKey(key); return { modifiers, name: name.toLowerCase() }; }
  catch { return undefined; }
}

/**
 * A form field that Enter submits its form from, implicitly, rather than activating it: any input that is not a
 * button (text, checkbox, radio, date, range...) and a select. Main reports whether it does (submits) and what it
 * then sends (form: the method and action of the button Chromium clicks for it). A click or Space on one sends nothing.
 */
function enterField(element: ElementFacts): boolean {
  return element.tag === "select" || (element.tag === "input" && !BUTTON_INPUTS.has(element.type ?? "text"));
}

/** A click on it, or Enter or Space as a click, sends its form: a submit button or anything inside one, not a field. */
const clickSubmits = (element: ElementFacts) => Boolean(element.submits) && !enterField(element);

function consequentialName(element: ElementFacts): string | undefined {
  return [element.name, element.value, element.title].find(text => text && CONSEQUENTIAL.test(words(text)));
}

function secretField(element: ElementFacts): boolean {
  if (element.type === "password") return true;
  if (element.autocomplete && SECRET_AUTOCOMPLETE.test(element.autocomplete.toLowerCase())) return true;
  return [element.fieldName, element.label, element.name, element.placeholder].some(text => text && SECRET_WORDS.test(words(text)));
}

/**
 * A text field, where a click only places the caret and a character key types: a text input, a textarea, or an
 * editing host (contenteditable on the element itself) that is no control and sits in none. Not a control the page
 * made editable: a contenteditable button, input or role=button, a control in an editable region or a designMode
 * page, or an editable span inside a submit button still activates on a click, Enter or Space (measured), so it goes
 * through the submit, credential, name and page rules like any control.
 */
function textField(element: ElementFacts): boolean {
  if (!element.editable) return false;
  if (element.tag === "textarea") return true;
  if (element.tag === "input") return TEXT_TYPES.has(element.type ?? "text");
  return Boolean(element.editingHost) && !element.inControl && !element.submits && !element.href && !CONTROL_TAGS.has(element.tag) && !CONTROL_ROLES.has(element.role);
}

function onSensitivePage(pageUrl?: string): boolean {
  try { return Boolean(pageUrl) && SENSITIVE_PAGE.test(new URL(pageUrl!).pathname.toLowerCase()); } catch { return false; }
}

/**
 * A link that leads to another document. Not one the page calls a button, not
 * href="#" or javascript:, and not a link to a spot on this same page: the
 * page's scripts handle those, so they count as controls.
 */
function followsLink(element: ElementFacts, pageUrl?: string): boolean {
  if (element.tag !== "a" || !element.href || element.role === "button") return false;
  try {
    const url = new URL(element.href);
    if (url.protocol === "javascript:" || (url.hash === "" && element.href.endsWith("#"))) return false;
    if (url.hash && pageUrl) { const page = new URL(pageUrl); page.hash = ""; url.hash = ""; if (page.href === url.href) return false; }
    return true;
  } catch { return false; }
}

function clickClass(element: ElementFacts, pageUrl?: string): Classification {
  if (element.tag === "input" && element.type === "file") return { class: "blocked", reason: "it opens a file chooser; uploads are out of scope" };
  if (element.tag === "input" && element.type === "color") return { class: "blocked", reason: "it opens a colour picker, which the built-in browser does not show; use fill with a value such as #3366ff" };
  if (element.download) return { class: "blocked", reason: "it downloads a file; downloads are out of scope" };
  // A click into a text field only focuses it, whatever its name or form: typing is classed by fill, Enter by the key.
  if (textField(element)) return { class: "input", reason: "it focuses a text field" };
  // A field's form goes only with Enter (keyClass): a click on a checkbox, a date or a range sends nothing. A login form
  // is a submit like any other here: what it sends is decided at the network, and a password in it is refused there.
  const submits = clickSubmits(element);
  if (submits && element.form?.hasPassword) return { class: "submit", reason: "it submits a form with a password field (a login or sign-up)" };
  if (submits && element.form?.method === "post") return { class: "submit", reason: "it submits a form (POST)" };
  // Links too: a GET link may delete, unsubscribe or place an order, and its script may post.
  const named = consequentialName(element);
  if (named) return { class: "submit", reason: `'${named.slice(0, 60)}' suggests a purchase, message, deletion or another lasting effect` };
  if (onSensitivePage(pageUrl)) return { class: "submit", reason: "this is a checkout, cart, payment, billing or account-deletion page" };
  if (followsLink(element, pageUrl)) return { class: "read", reason: "it follows a link" };
  if (submits) return { class: "read", reason: element.form?.method === "dialog" ? "it closes a dialog form" : "it submits a GET form, like a search" };
  return { class: "interact", reason: "it clicks a control whose effect the page decides" };
}

function keyClass(key: string | undefined, element: ElementFacts | undefined, pageUrl?: string): Classification {
  const parts = keyParts(key);
  // Main refuses such a key too: nothing is pressed.
  if (!parts) return { class: "blocked", reason: "it is not a key this browser presses" };
  const { modifiers, name } = parts;
  if ((modifiers.some(item => COPY_MODIFIERS.has(item)) && ["c", "x", "v", "insert"].includes(name)) || (modifiers.includes("shift") && ["insert", "delete"].includes(name))) {
    return { class: "blocked", reason: "clipboard shortcuts would use this computer's clipboard" };
  }
  const enter = ENTER.has(name), space = SPACE.has(name);
  const onPage = !element || element.tag === "body" || element.tag === "html";
  // A character, Space, Backspace or Delete (Shift alone still types) writes into the focused field, one key at a
  // time what type writes at once, so it is classed the same way: a secret field is refused, any field is input.
  const writes = !modifiers.some(item => item !== "shift") && (space || ERASE.has(name) || [...name].length === 1);
  // A character typed where main could not see the field (in a frame or a closed component DevTools could not look into)
  // may be part of a password: it counts as typing a secret. Main looks inside whenever it can (ElementFacts.inside).
  if (writes && [...name].length === 1 && element?.opaque) {
    return { class: "credential", reason: `it types into ${element.opaque === "frame" ? "a frame" : "a closed component"} the browser cannot look into, which may hold a password or card field` };
  }
  if (writes && !onPage && secretField(element!)) return { class: "credential", reason: "it types into a password, card, PIN or other secret field" };
  if (writes && !onPage && (textField(element!) || element!.tag === "select")) return { class: "input", reason: space ? "it types a space" : "it types into a field" };
  if (!enter && !space) return writes ? { class: "interact", reason: "a key typed outside a field may trigger the page's keyboard shortcuts" } : { class: "read", reason: "it moves focus, scrolls or edits text" };
  if (onPage) return { class: "interact", reason: "Enter or Space on the page may trigger its handlers" };
  // Enter in a field submits its form implicitly when main says so, sending what main reports: from a text input, a
  // checkbox, a radio button, a date, a range or a list box alike. Enter or Space on a control activates it like a
  // click, an editable one too.
  if (textField(element!) || (enter && enterField(element!) && element!.submits)) {
    if (element!.tag === "textarea" || !element!.form || !element!.submits) return { class: "interact", reason: "Enter outside a form may trigger the page's handlers, for example send a chat message" };
    if (element!.form.hasPassword) return { class: "submit", reason: "Enter submits a form with a password field (a login or sign-up)" };
    if (element!.form.method === "post") return { class: "submit", reason: "Enter submits a form (POST)" };
    return { class: "read", reason: "Enter submits a GET form, like a search" };
  }
  if (space && followsLink(element!, pageUrl)) return { class: "read", reason: "Space scrolls; it does not follow a link" };
  return clickClass(element!, pageUrl);
}

/**
 * read: open, snapshot, scroll, wait, screenshot, back, close; following a link
 * to another document; Enter in a GET form. input: clicking into a text field
 * (textField: a control the page made editable is still a control), typing into
 * an ordinary field (with fill, or key by key with press), choosing an option
 * (select); moving the keyboard focus to an element (focus) is a read, as Tab is.
 * interact: clicking a control (including a link to a spot on the same page or
 * one the page calls a button); Enter or Space outside a POST form; a key typed
 * outside a field. submit: a POST form (clicked anywhere inside its submit
 * button, or Enter in any field it submits from: a text input, a checkbox, a
 * date, a list box...), a consequential name on a
 * control or a link (English and Czech verbs), any click on a checkout, cart,
 * payment, billing or account-deletion page, a form with a password field.
 * credential: typing a password, card number, one-time code or similar, by fill
 * or key by key (in a closed shadow root or a frame too, as main finds the
 * focused field there; a character typed where main could not look counts as
 * one). blocked: file and colour inputs, downloads, clipboard
 * shortcuts, a key main does not press. Keys are read as main reads them
 * (parseKey): a carriage return or line feed is Enter. These classes word the
 * approval card and refuse secret typing on external sites (decide); they never
 * decide whether a request leaves (decideRequest).
 */
export function classifyAction({ action, element, key, pageUrl }: { action: BrowserAction; element?: ElementFacts; key?: string; pageUrl?: string }): Classification {
  switch (action) {
    case "click":
      return element ? clickClass(element, pageUrl) : { class: "interact", reason: "it clicks an element the page describes" };
    // select chooses an option where fill puts in a value: the same field rules hold for both.
    case "fill": case "select": {
      if (element?.tag === "input" && element.type === "file") return { class: "blocked", reason: "it is a file input; uploads are out of scope" };
      if (element && secretField(element)) return { class: "credential", reason: "it types into a password, card, PIN or other secret field" };
      const typed: Classification = { class: "input", reason: element?.tag === "select" ? "it chooses an option" : "it types into a field" };
      return key ? stronger(typed, keyClass(key, element, pageUrl)) : typed;
    }
    case "press":
      return keyClass(key, element, pageUrl);
    // Focus alone types nothing and activates nothing, like a Tab that lands on the element.
    case "focus":
      return { class: "read", reason: "it moves the keyboard focus" };
    default:
      return { class: "read", reason: "it reads or navigates without acting on the page" };
  }
}

/**
 * Before typing or a key press: what must never happen there, the same in Auto and Ask mode. A blocked action is
 * refused everywhere, and writing a password, card number, PIN or other secret (classifyAction's credential: fill
 * such a field, or a key that types into one) is refused on an external site before anything is typed. Everything
 * else runs: whether what the page then sends may leave is decided per request (decideRequest). On the user's own
 * pages (workspace files, loopback servers) secrets may be typed, for dummy logins; main then keeps a typed one from
 * reaching an external site. It fails closed: any other scope (scopeOf's "blocked" for a file outside the workspace,
 * or a missing one) and any unknown class are refused.
 */
export function decide(scope: BrowserScope | "blocked", action: ActionClass): Decision {
  if (action === "blocked") return { verdict: "refuse", reason: "this action is out of scope for the built-in browser" };
  if (!Object.hasOwn(RANK, action)) return { verdict: "refuse", reason: "the action could not be classified" };
  if (scope === "workspace" || scope === "loopback") return { verdict: "allow" };
  if (scope !== "external") return { verdict: "refuse", reason: "the page is not a workspace file, a local server or a website; open it again" };
  if (action === "credential") return { verdict: "refuse", reason: "login and payment on external sites are out of scope; this browser has no accounts" };
  return { verdict: "allow" };
}

/** Auto mode lets the requests an agent action causes go without asking; any other mode asks (fails closed). */
export const sendsWithoutAsking = (mode: string) => mode === "auto";

/**
 * A request the agent's action caused that can change something on an external site. In Auto mode it goes without a
 * question (main sends it at once when the server allows the action's requests, lib/integrations/browserTool.ts). In Ask mode it
 * asks the user every time: the network cannot tell a "Next" button's POST from a purchase, so every such request
 * counts as a submit, whatever the element looked like. A request the user declined in this run (same method, origin
 * and path, from the same control) is cancelled again without asking, in either mode; in Ask mode without a run
 * nobody can answer, so it is cancelled. In both modes requests the page sends on its own, beacons and ones that carry
 * a password never reach this: main cancels or refuses them, and the private-network, app and model-server blocks,
 * downloads and the other refusals stay.
 */
export function decideRequest({ mode, canAsk, declined }: { mode: string; canAsk: boolean; declined: boolean }): RequestDecision {
  if (declined) return { verdict: "refuse", declined: true, reason: "the user declined it earlier in this run" };
  if (sendsWithoutAsking(mode)) return { verdict: "allow" };
  if (!canAsk) return { verdict: "refuse", reason: "it needs the user's approval, which is only possible during an agent run" };
  return { verdict: "ask" };
}

/** A held request as the user and the model read it, and the key a decline is remembered by: method, origin and path. */
export const requestLabel = (request: Pick<HeldRequest, "method" | "url">) => `${request.method} ${request.url}`;

/**
 * Why a held request pauses, for the card: who sends what to which external site, and what the element's name
 * suggests (English and Czech consequential verbs), e.g. "The page submits a form (POST) to shop.example.com, an
 * external site. 'Place order' suggests a purchase, message, deletion or another lasting effect."
 */
export function requestReason({ request, element, pageScope, count = 1 }: { request: Pick<HeldRequest, "method" | "origin" | "via">; element?: ElementFacts; pageScope: BrowserScope | "blocked" | "none"; count?: number }): string {
  let host = request.origin;
  try { host = new URL(request.origin).host || request.origin; } catch { /* Shown as given. */ }
  const who = pageScope === "workspace" || pageScope === "loopback" ? "Your own page" : "The page";
  // One answer covers every request of the batch to that address (lib/integrations/browserTool.ts): the reason counts them too.
  const forms = count > 1 ? `${count} forms` : "a form";
  const sends = request.via === "form" ? `submits ${forms} (${request.method})` : request.via === "frame" ? `submits ${forms} (${request.method}) in a frame`
    : count > 1 ? `sends ${count} ${request.method} requests from its script` : `sends a ${request.method} request from its script`;
  const named = element ? consequentialName(element) : undefined;
  return `${who} ${sends} to ${host}, an external site.${named ? ` '${named.replace(/\s+/g, " ").trim().slice(0, 60)}' suggests a purchase, message, deletion or another lasting effect.` : ""}`;
}
