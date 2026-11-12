import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeTarget, blockedOriginsFor, scopeOf, classifyAction, decide, decideRequest, requestLabel, requestReason, sendsWithoutAsking } from "../lib/integrations/browserPolicy.ts";
import { tempWorkspace } from "./helpers.mjs";

const temp = tempWorkspace();
after(() => temp.cleanup());
const root = join(temp.path, "workspace"), outside = join(temp.path, "outside");
mkdirSync(join(root, "sub"), { recursive: true }); mkdirSync(outside);
for (const file of ["index.html", "sub/page.html", "shader-planet.html"]) writeFileSync(join(root, file), "<!doctype html>");
writeFileSync(join(outside, "secret.html"), "<p>outside</p>");
writeFileSync(join(root, "huge.html"), ""); truncateSync(join(root, "huge.html"), 65 * 1024 * 1024);
symlinkSync(outside, join(root, "link"), "junction");
const real = realpathSync(root);
const APP = "http://127.0.0.1:4321";
const blockedOrigins = blockedOriginsFor([{ baseUrl: "http://127.0.0.1:8080/v1", apiKey: "not-needed" }, { baseUrl: "https://inference-api.nvidia.com/v1", apiKey: "nvapi-test-key" }, { baseUrl: "http://192.168.1.235:11434/v1" }, { baseUrl: "not a url" }], APP);
const open = input => normalizeTarget(input, { root, blockedOrigins });

test("normalizeTarget accepts workspace files and web URLs and says which rules apply", () => {
  const index = pathToFileURL(join(real, "index.html")).href;
  assert.deepEqual(open("index.html"), { url: index, scope: "workspace", display: "index.html", path: join(real, "index.html") });
  assert.equal(open("sub/page.html").display, "sub/page.html");
  assert.equal(open("./sub/../index.html").url, index);
  assert.equal(open(join(root, "index.html")).url, index, "an absolute path inside the workspace");
  assert.equal(open(pathToFileURL(join(root, "index.html")).href).url, index);
  assert.deepEqual(open("index.html#planet"), { url: `${index}#planet`, scope: "workspace", display: "index.html", path: join(real, "index.html") });
  assert.equal(open(`${pathToFileURL(join(root, "index.html")).href}?debug=1`).url, `${index}?debug=1`);
  assert.deepEqual(open(" https://example.com/docs?page=2 "), { url: "https://example.com/docs?page=2", scope: "external", display: "https://example.com/docs" });
  assert.deepEqual(open("http://localhost:5173/"), { url: "http://localhost:5173/", scope: "loopback", display: "http://localhost:5173/" });
  assert.equal(open("localhost:5173").url, "http://localhost:5173/");
  assert.equal(open("127.0.0.1:8081/app").scope, "loopback");
  assert.equal(open("http://[::1]:3000/").scope, "loopback");
  assert.equal(open("http://192.168.1.5/").scope, "external", "a LAN address is external");
  assert.equal(open("http://127.0.0.1:8081/").scope, "loopback", "another loopback port is the user's own server");
});

test("normalizeTarget refuses escapes, other schemes, credentials, the app and model servers", () => {
  const refused = {
    "../outside/secret.html": /outside the workspace; copy it into the workspace or change the workspace/,
    [join(outside, "secret.html")]: /outside the workspace/,
    [pathToFileURL(join(outside, "secret.html")).href]: /outside the workspace/,
    "link/secret.html": /outside the workspace/,
    "\\\\server\\share\\index.html": /UNC and device paths are not allowed/,
    "file://server/share/index.html": /UNC paths \(file:\/\/server\/share\) cannot be opened/,
    [`${join(root, "index.html")}:stream`]: /Alternate data streams are not allowed/,
    "javascript:alert(1)": /Only workspace files/, "data:text/html,<p>x</p>": /Only workspace files/, "about:blank": /Only workspace files/,
    "chrome://settings": /Only workspace files/, "view-source:https://example.com": /Only workspace files/, "devtools://devtools/bundled/inspector.html": /Only workspace files/,
    "ftp://example.com/x.html": /Only workspace files/, "mailto:someone@example.com": /Only workspace files/,
    "https://user:pass@example.com/": /user name or password/, "http://user@localhost:5173/": /user name or password/,
    [`${APP}/api/conversations`]: /this app's own server or a model server/, "http://localhost:4321/": /this app's own server/,
    "http://localhost:8080/v1/models": /model server/, "http://[::1]:8080/": /model server/, "http://192.168.1.235:11434/api/tags": /model server/,
    "missing.html": /missing\.html does not exist in the workspace\.$/,
    "example.com": /does not exist in the workspace\. For a website use a full URL such as https:\/\/example\.com\./,
    "sub": /sub is not a regular file/,
    "huge.html": /larger than 64 MiB/,
    "": /browser open needs url/,
  };
  for (const [input, message] of Object.entries(refused)) assert.throws(() => open(input), message, input);
  if (process.platform === "win32") assert.throws(() => open("nul.html"), /device names/);
  assert.equal(open("https://inference-api.nvidia.com/").scope, "external", "cloud model APIs need keys the browser does not have");
});

test("blocked origins are the app and every model connection except a cloud API", () => {
  assert.deepEqual(blockedOrigins, [APP, "http://127.0.0.1:8080", "http://192.168.1.235:11434"]);
  assert.deepEqual(blockedOriginsFor([], null), []);
  // LAN servers named by host name, a keyless https server and plain http are not cloud APIs, whatever the address.
  const named = blockedOriginsFor([
    { baseUrl: "http://dgx-spark:11434/v1", apiKey: "not-needed" }, { baseUrl: "http://gpu.local:8080/v1" }, { baseUrl: "https://gpu.local:8443/v1", apiKey: "secret-key-123" },
    { baseUrl: "https://llm.lab.internal/v1", apiKey: "secret-key-123" }, { baseUrl: "https://models.example.com/v1" }, { baseUrl: "http://models.example.com:8000/v1", apiKey: "secret-key-123" },
    { baseUrl: "https://openrouter.ai/api/v1", apiKey: "secret-key-123" }, { baseUrl: "ftp://files.example.com/" },
  ]);
  assert.deepEqual(named, ["http://dgx-spark:11434", "http://gpu.local:8080", "https://gpu.local:8443", "https://llm.lab.internal", "https://models.example.com", "http://models.example.com:8000"]);
  const lan = { root, blockedOrigins: named };
  for (const url of ["http://dgx-spark:11434/api/tags", "http://DGX-Spark.:11434/api/generate", "http://gpu.local:8080/props"]) assert.throws(() => normalizeTarget(url, lan), /model server/, url);
  assert.equal(normalizeTarget("https://openrouter.ai/models", lan).scope, "external", "a cloud API's website stays reachable");
  assert.equal(scopeOf(pathToFileURL(join(root, "index.html")).href, root), "workspace");
  assert.equal(scopeOf(pathToFileURL(join(outside, "secret.html")).href, root), "blocked");
  assert.equal(scopeOf("http://localhost:5173/", root), "loopback");
  assert.equal(scopeOf("https://shop.example.com/", root), "external");
});

test("model servers the app knows without a connection are blocked too: the local llama-server, Ollama here and on the LAN", () => {
  // No connection at all: the app may still start llama-server on its port, and discovery found Ollama servers.
  const known = blockedOriginsFor([], APP, ["http://127.0.0.1:8093/v1", "http://127.0.0.1:11434", "http://192.168.7.20:11434/v1", "not a url", "ftp://x/"]);
  assert.deepEqual(known, [APP, "http://127.0.0.1:8093", "http://127.0.0.1:11434", "http://192.168.7.20:11434"]);
  const local = { root, blockedOrigins: known };
  for (const url of ["http://127.0.0.1:11434/api/generate", "http://localhost:11434/api/tags", "http://[::1]:11434/", "http://localhost:8093/props", "http://192.168.7.20:11434/api/chat"]) {
    assert.throws(() => normalizeTarget(url, local), /model server/, url);
  }
  assert.equal(normalizeTarget("http://127.0.0.1:5173/", local).scope, "loopback", "the user's own dev server stays reachable");
});

const button = (name, extra = {}) => ({ ref: "e1", tag: "button", role: "button", name, ...extra });
const field = (extra = {}) => ({ ref: "e2", tag: "input", role: "textbox", name: "Name", type: "text", editable: true, ...extra });
const form = (method, hasPassword = false) => ({ method, action: "https://shop.example.com/submit", hasPassword });
const PAGE = "https://shop.example.com/products/42";
const kind = (input) => classifyAction({ pageUrl: PAGE, ...input }).class;

test("classifyAction: reads, input, interaction, submission, credentials and blocked actions", () => {
  for (const action of ["open", "snapshot", "viewport", "scroll", "wait", "screenshot", "back", "close"]) assert.equal(kind({ action }), "read", action);
  const cases = [
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Pricing", href: "https://shop.example.com/pricing" } }, "read"],
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Plans", href: "https://shop.example.com/pricing#plans" } }, "read"],
    // A link to a spot on this same page, or one the page calls a button, is a script's handle: a control.
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Section", href: "https://shop.example.com/products/42#specs" } }, "interact"],
    [{ action: "click", element: { ref: "e3", tag: "a", role: "button", name: "More", href: "https://shop.example.com/products/43" } }, "interact"],
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Buy now", href: "https://shop.example.com/products/42#" } }, "submit"],
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Delete", href: "javascript:void(0)" } }, "submit"],
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Invoice", href: "https://shop.example.com/invoice.pdf", download: true } }, "blocked"],
    [{ action: "click", element: field({ type: "file", role: "button", editable: false }) }, "blocked"],
    [{ action: "click", element: button("Next") }, "interact"],
    [{ action: "click", element: field() }, "input"],
    [{ action: "click", element: button("Search", { submits: true, form: form("get") }) }, "read"],
    [{ action: "click", element: button("Continue", { submits: true, form: form("post") }) }, "submit"],
    // A login form is a submit for the card; a password in what it sends is refused at the network.
    [{ action: "click", element: button("Log in", { submits: true, form: form("post", true) }) }, "submit"],
    [{ action: "click", element: button("Continue", { submits: true, form: form("get", true) }) }, "submit"],
    [{ action: "click", element: button("Next"), pageUrl: "https://shop.example.com/checkout/step-2" }, "submit"],
    [{ action: "click", element: button("Next"), pageUrl: "https://shop.example.com/cart" }, "submit"],
    [{ action: "click", element: button("Next"), pageUrl: "https://example.com/account/close-account" }, "submit"],
    [{ action: "click", element: button("Next"), pageUrl: "https://example.com/cartoons" }, "interact"],
    [{ action: "click", element: button("", { title: "Delete this photo" }) }, "submit"],
    [{ action: "click", element: { ref: "e4", tag: "input", role: "button", name: "", type: "submit", value: "Odeslat" } }, "submit"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
});

test("classifyAction weighs a link's name like a button's: a GET link may delete, unsubscribe or place an order", () => {
  const link = (name, href, extra = {}) => ({ action: "click", pageUrl: "https://shop.example.com/orders", element: { ref: "e9", tag: "a", role: "link", name, href, ...extra } });
  const cases = [
    [link("Delete order", "https://shop.example.com/orders/7", { fieldName: "delete" }), "submit"],
    [link("Place order", "https://shop.example.com/place-order"), "submit"],
    [link("Unsubscribe", "https://news.example.com/unsubscribe"), "submit"],
    [link("Odhlásit odběr a smazat účet", "https://news.example.com/account"), "submit"],
    [link("Confirm purchase", "https://shop.example.com/orders#confirm", { role: "button" }), "submit"],
    [link("Order details", "https://shop.example.com/orders/7"), "submit"],
    [link("Orders", "https://shop.example.com/orders/archive"), "read"],
    [link("Top", "https://shop.example.com/orders#top"), "interact"],
    [link("Help", "https://shop.example.com/help"), "read"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
  assert.match(classifyAction(link("Unsubscribe", "https://news.example.com/unsubscribe")).reason, /'Unsubscribe' suggests/);
  // Enter on a consequential link follows it like a click; Space only scrolls.
  assert.equal(kind({ action: "press", key: "Enter", pageUrl: "https://shop.example.com/orders", element: link("Delete order", "https://shop.example.com/orders/7").element }), "submit");
  assert.equal(kind({ action: "press", key: "Space", pageUrl: "https://shop.example.com/orders", element: link("Delete order", "https://shop.example.com/orders/7").element }), "read");
  // A colour input's picker is never shown, however it is activated; type sets its value instead.
  const colour = { ref: "e10", tag: "input", role: "color input", name: "Accent", type: "color", value: "#3366ff" };
  for (const input of [{ action: "click", element: colour }, { action: "press", key: "Enter", element: colour }, { action: "press", key: " ", element: colour }, { action: "fill", key: "Enter", element: colour }]) {
    assert.equal(kind(input), "blocked", JSON.stringify(input));
  }
  assert.equal(kind({ action: "fill", element: colour }), "input");
  assert.match(classifyAction({ action: "click", element: colour }).reason, /opens a colour picker, which the built-in browser does not show; use fill/);
});

test("classifyAction knows consequential verbs in English and Czech, and leaves ordinary controls alone", () => {
  const consequential = ["Buy now", "Purchase", "Place order", "Pay now", "Checkout", "Check out", "Send", "Post comment", "Publish", "Submit", "Delete", "Remove item", "Confirm",
    "Transfer", "Subscribe", "Unsubscribe", "Book now", "Reserve a table", "Donate", "Apply", "Upload", "Share", "Invite friends", "Sign up", "Register", "Accept all", "I agree", "Save changes",
    "Koupit", "Kup teď", "Objednat", "Závazně objednat", "Zaplatit kartou", "Odeslat", "Odešli zprávu", "Publikovat", "Smazat účet", "Smaž", "Odstranit", "Potvrdit", "Převést peníze",
    "Přihlásit se", "Registrovat", "Rezervovat", "Sdílet", "Uložit", "Uložte"];
  for (const name of consequential) assert.equal(kind({ action: "click", element: button(name) }), "submit", name);
  const ordinary = ["Next", "Show more", "Play", "Pause", "Menu", "Close", "Postpone", "Reorder list", "Payment options", "Bookmarks", "Sender info", "Další", "Zobrazit více", "Zavřít", "Úložiště"];
  for (const name of ordinary) assert.equal(kind({ action: "click", element: button(name) }), "interact", name);
});

// Owner decision 2026-11-12: the tool takes the steps of a browser check, so the policy knows select and focus.
test("select is classed as the fill it was, and focus as a read: neither allows more than before", () => {
  const list = { ref: "e5", tag: "select", role: "combobox", name: "Size" };
  const chosen = classifyAction({ action: "select", element: list });
  assert.deepEqual(chosen, { class: "input", reason: "it chooses an option" });
  assert.deepEqual(chosen, classifyAction({ action: "fill", element: list }), "the same answer under either name");
  assert.equal(kind({ action: "select", key: "Enter", element: { ...list, submits: true, form: form("post") } }), "submit", "a key after it is weighed as after fill");
  assert.equal(kind({ action: "select", element: field({ type: "password", name: "Password" }) }), "credential", "a secret field stays one whatever the action");
  assert.equal(kind({ action: "select", element: field({ type: "file", editable: false }) }), "blocked");
  const focused = classifyAction({ action: "focus", element: field({ type: "password", name: "Password" }) });
  assert.deepEqual(focused, { class: "read", reason: "it moves the keyboard focus" });
  // Before this change an action the policy did not know fell to the same class: focus gains no permission by its case.
  assert.equal(classifyAction({ action: "snapshot" }).class, focused.class);
  for (const scope of ["workspace", "loopback", "external"]) assert.equal(decide(scope, focused.class).verdict, "allow", scope);
  assert.equal(decide("external", kind({ action: "select", element: field({ type: "password", name: "Password" }) })).verdict, "refuse");
});

test("classifyAction treats typed secrets, form keys and clipboard shortcuts by what they reach", () => {
  const cases = [
    [{ action: "fill", element: field() }, "input"],
    [{ action: "fill", element: { ref: "e5", tag: "select", role: "combobox", name: "Size" } }, "input"],
    [{ action: "fill", element: field({ type: "password", name: "Password" }) }, "credential"],
    [{ action: "fill", element: field({ autocomplete: "cc-number", name: "Number" }) }, "credential"],
    [{ action: "fill", element: field({ autocomplete: "one-time-code", name: "Code" }) }, "credential"],
    [{ action: "fill", element: field({ autocomplete: "section-pay current-password", name: "Secret" }) }, "credential"],
    [{ action: "fill", element: field({ fieldName: "cardNumber", name: "Number" }) }, "credential"],
    [{ action: "fill", element: field({ fieldName: "user_pin", name: "Code" }) }, "credential"],
    [{ action: "fill", element: field({ label: "CVV", name: "CVV" }) }, "credential"],
    [{ action: "fill", element: field({ label: "IBAN", name: "IBAN" }) }, "credential"],
    [{ action: "fill", element: field({ label: "Rodné číslo", name: "Rodné číslo" }) }, "credential"],
    [{ action: "fill", element: field({ label: "Číslo karty", name: "Číslo karty" }) }, "credential"],
    [{ action: "fill", element: field({ label: "Heslo", name: "Heslo" }) }, "credential"],
    [{ action: "fill", element: field({ fieldName: "cc", name: "Cc" }) }, "input"],
    [{ action: "fill", element: field({ label: "Spinner speed", name: "Spinner speed" }) }, "input"],
    [{ action: "fill", element: field({ name: "Shipping address" }) }, "input"],
    [{ action: "fill", element: field({ type: "file", editable: false }) }, "blocked"],
    [{ action: "fill", key: "Enter", element: field({ submits: true, form: form("get") }) }, "input"],
    [{ action: "fill", key: "Enter", element: field({ submits: true, form: form("post") }) }, "submit"],
    [{ action: "fill", key: "Enter", element: field({ name: "Email", submits: true, form: form("post", true) }) }, "submit"],
    [{ action: "press", key: "Tab" }, "read"], [{ action: "press", key: "Escape" }, "read"], [{ action: "press", key: "ArrowDown" }, "read"],
    [{ action: "press", key: "Control+A", element: field() }, "read"], [{ action: "press", key: "Shift+Tab" }, "read"],
    [{ action: "press", key: "Control+C", element: field() }, "blocked"], [{ action: "press", key: "control + v", element: field() }, "blocked"],
    [{ action: "press", key: "Meta+X" }, "blocked"], [{ action: "press", key: "Shift+Insert" }, "blocked"], [{ action: "press", key: "Ctrl+Insert" }, "blocked"],
    [{ action: "press", key: "Enter" }, "interact"],
    [{ action: "press", key: "Enter", element: { ref: "", tag: "body", role: "document", name: "" } }, "interact"],
    [{ action: "press", key: "Enter", element: field() }, "interact"],
    [{ action: "press", key: "Enter", element: field({ tag: "textarea", submits: false, form: form("post") }) }, "interact"],
    [{ action: "press", key: "Enter", element: field({ submits: true, form: form("get") }) }, "read"],
    [{ action: "press", key: "Enter", element: field({ submits: true, form: form("post") }) }, "submit"],
    [{ action: "press", key: "Space", element: field({ submits: true, form: form("post") }) }, "input"],
    [{ action: "press", key: "Enter", element: button("Delete") }, "submit"],
    [{ action: "press", key: " ", element: button("Next") }, "interact"],
    [{ action: "press", key: "Enter", element: { ref: "e3", tag: "a", role: "link", name: "Docs", href: "https://example.com/docs" } }, "read"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
  assert.match(classifyAction({ action: "click", element: button("Place order") }).reason, /'Place order' suggests a purchase/);
});

test("classifyAction treats keys typed one by one like type: a secret field is refused key by key", () => {
  const password = field({ name: "Password", type: "password", form: form("post", true), submits: true });
  const card = field({ name: "Card number", autocomplete: "cc-number" });
  const select = { ref: "e5", tag: "select", role: "combobox", name: "Size" };
  const cases = [
    [{ action: "press", key: "h", element: password }, "credential"], [{ action: "press", key: "Shift+H", element: password }, "credential"],
    [{ action: "press", key: "4", element: card }, "credential"], [{ action: "press", key: "Space", element: password }, "credential"],
    [{ action: "press", key: "Backspace", element: password }, "credential"], [{ action: "press", key: "Delete", element: card }, "credential"],
    [{ action: "press", key: "ž", element: field({ label: "PIN", name: "PIN" }) }, "credential"],
    [{ action: "press", key: "a", element: field() }, "input"], [{ action: "press", key: "Shift+A", element: field() }, "input"], [{ action: "press", key: "Backspace", element: field() }, "input"],
    [{ action: "press", key: "l", element: select }, "input"],
    // Keys that type nothing stay what they were; a typed key outside a field reaches the page's shortcuts.
    [{ action: "press", key: "Control+A", element: password }, "read"], [{ action: "press", key: "Tab", element: password }, "read"], [{ action: "press", key: "ArrowLeft", element: card }, "read"],
    [{ action: "press", key: "Control+Backspace", element: password }, "read"],
    [{ action: "press", key: "j" }, "interact"], [{ action: "press", key: "#", element: { ref: "", tag: "body", role: "document", name: "" } }, "interact"],
    [{ action: "press", key: "k", element: button("Play") }, "interact"], [{ action: "press", key: "Delete", element: button("Item") }, "interact"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
  assert.match(classifyAction({ action: "press", key: "h", element: password }).reason, /password, card, PIN or other secret field/);
  // Refused on an external site, in both modes, before anything reaches the page; the user's own pages take dummy logins.
  assert.equal(decide("external", kind({ action: "press", key: "h", element: password })).verdict, "refuse");
  assert.equal(decide("workspace", kind({ action: "press", key: "h", element: password })).verdict, "allow");
});

test("keys are classed by the field main finds behind a closed shadow root or a frame; where it cannot look, a typed character counts as a secret", () => {
  // Facts as main reports them: the focused field inside (`inside`, no ref), or the host or frame it could not enter (`opaque`).
  const insidePassword = { ref: "", tag: "input", role: "textbox", name: "Widget password", type: "password", editable: true, inside: "shadow" };
  const insideSearch = { ref: "", tag: "input", role: "searchbox", name: "Search", type: "search", editable: true, inside: "frame" };
  const frame = { ref: "e3", tag: "iframe", role: "clickable", name: "", opaque: "frame" }, host = { ref: "e4", tag: "pw-widget", role: "clickable", name: "", opaque: "shadow" };
  const cases = [
    [{ action: "press", key: "h", element: insidePassword }, "credential"], [{ action: "press", key: "Backspace", element: insidePassword }, "credential"],
    [{ action: "press", key: "h", element: insideSearch }, "input"],
    [{ action: "press", key: "h", element: frame }, "credential"], [{ action: "press", key: "Shift+9", element: host }, "credential"], [{ action: "press", key: "ž", element: host }, "credential"],
    // Keys that type no character stay what they were: Space, erasing, moving, Enter (what Enter sends is held at the network).
    [{ action: "press", key: "Space", element: frame }, "interact"], [{ action: "press", key: "Backspace", element: host }, "interact"], [{ action: "press", key: "Tab", element: frame }, "read"],
    [{ action: "press", key: "Enter", element: host }, "interact"], [{ action: "press", key: "Control+A", element: frame }, "read"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
  assert.equal(classifyAction({ action: "press", key: "h", element: frame }).reason, "it types into a frame the browser cannot look into, which may hold a password or card field");
  assert.equal(classifyAction({ action: "press", key: "h", element: host }).reason, "it types into a closed component the browser cannot look into, which may hold a password or card field");
  // Refused on an external site before the key is pressed; the user's own pages take it (main keeps what it finds there secret).
  for (const element of [insidePassword, frame, host]) {
    assert.equal(decide("external", kind({ action: "press", key: "h", element })).verdict, "refuse", JSON.stringify(element));
    assert.equal(decide("loopback", kind({ action: "press", key: "h", element })).verdict, "allow", JSON.stringify(element));
  }
});

test("a click into a text field only focuses it, whatever its name, form or page", () => {
  for (const element of [field({ submits: true, form: form("post") }), field({ name: "Order number", submits: true, form: form("post") }), field({ type: "password", name: "Password", submits: true, form: form("post", true) }),
    field({ tag: "textarea", type: undefined, name: "Send a message" })]) {
    assert.equal(kind({ action: "click", element }), "input", JSON.stringify(element));
  }
  assert.equal(kind({ action: "click", element: field(), pageUrl: "https://shop.example.com/checkout" }), "input");
  // Its submit button still sends the form.
  assert.equal(kind({ action: "click", element: button("Continue", { submits: true, form: form("post") }) }), "submit");
});

test("a control the page makes editable is still a control: only a text field takes a click as input", () => {
  // Facts as main reports them. Measured in Electron 44: each of these controls activates on a trusted click, the
  // buttons on Enter and Space too, and a click on an editable span inside a submit button sends its form.
  const ce = { editable: true, editingHost: true };
  const order = button("Place order", { type: "submit", submits: true, form: form("post"), ...ce });
  const login = button("Log in", { type: "submit", submits: true, form: form("post", true), ...ce });
  const submitInput = { ref: "e4", tag: "input", role: "button", name: "Place order", type: "submit", submits: true, form: form("post"), ...ce };
  const buy = { ref: "e5", tag: "div", role: "button", name: "Buy now", ...ce };
  const inButton = { ref: "e6", tag: "span", role: "textbox", name: "Place order", ...ce, inControl: true, submits: true, form: form("post") };
  // designMode makes every element editable and none of them an editing host.
  const designed = { ref: "e7", tag: "button", role: "button", name: "Continue", type: "submit", editable: true, submits: true, form: form("post") };
  const designedDiv = { ref: "e8", tag: "div", role: "textbox", name: "Place order", editable: true };
  const editor = { ref: "e9", tag: "div", role: "textbox", name: "Send the invoice to Bob", ...ce, submits: false, form: form("post") };
  const cases = [
    [{ action: "click", element: order }, "submit"], [{ action: "press", key: "Enter", element: order }, "submit"], [{ action: "press", key: "Space", element: order }, "submit"],
    [{ action: "fill", key: "Enter", element: order }, "submit"], [{ action: "fill", element: order }, "input"],
    [{ action: "click", element: login }, "submit"], [{ action: "press", key: " ", element: login }, "submit"],
    [{ action: "click", element: submitInput }, "submit"],
    [{ action: "click", element: buy }, "submit"], [{ action: "press", key: "Space", element: buy }, "submit"], [{ action: "press", key: "Enter", element: buy }, "submit"],
    [{ action: "click", element: { ...buy, name: "Show more" } }, "interact"],
    [{ action: "click", element: inButton }, "submit"], [{ action: "press", key: "Space", element: inButton }, "submit"],
    [{ action: "click", element: { ...inButton, form: form("post", true) } }, "submit"],
    [{ action: "click", element: { ref: "e10", tag: "span", role: "textbox", name: "Go there", ...ce, inControl: true } }, "interact"],
    [{ action: "click", element: designed }, "submit"], [{ action: "click", element: { ...designed, name: "Next", type: "button", submits: false, form: undefined } }, "interact"],
    [{ action: "click", element: designedDiv }, "submit"], [{ action: "click", element: { ...designedDiv, name: "Show more" } }, "interact"],
    [{ action: "click", element: { ref: "e11", tag: "a", role: "link", name: "Pricing", href: "https://shop.example.com/pricing", ...ce } }, "read"],
    [{ action: "click", element: { ref: "e12", tag: "summary", role: "button", name: "More", ...ce } }, "interact"],
    [{ action: "click", element: { ref: "e13", tag: "div", role: "tab", name: "Reviews", ...ce } }, "interact"],
    [{ action: "click", element: { ...order, type: "button", submits: false, form: undefined, name: "Next" }, pageUrl: "https://shop.example.com/checkout" }, "submit"],
    // A real editor: a click or a typed key is input whatever it says, on any page; Enter may send a chat message.
    [{ action: "click", element: editor }, "input"], [{ action: "click", element: editor, pageUrl: "https://shop.example.com/checkout" }, "input"],
    [{ action: "press", key: "a", element: editor }, "input"], [{ action: "press", key: "Space", element: editor }, "input"],
    [{ action: "press", key: "Enter", element: editor }, "interact"], [{ action: "fill", element: editor }, "input"],
    [{ action: "click", element: { ...editor, role: "searchbox", name: "Search" } }, "input"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
  // The classes word the approval card; they decide nothing more than secret typing: a click on any of these runs, and
  // what it sends to an external site is held at the network and asked about (tests/approvals-browser.test.mjs).
  for (const element of [order, login, submitInput, buy, inButton, designed, designedDiv, editor]) assert.equal(decide("external", kind({ action: "click", element })).verdict, "allow", element.name);
});

test("keys are classified as main presses them: a carriage return or line feed is Enter", () => {
  // Facts as main reported them for a shop's quantity field (measured: "\r", "Shift+\r" and "3" with key "\r" posted the order).
  const post = field({ name: "Quantity", fieldName: "quantity", value: "1", submits: true, form: form("post") });
  for (const key of ["\r", "Shift+\r", "\n", "\r\n", "Return", "NumpadEnter"]) {
    assert.equal(kind({ action: "press", key, element: post }), "submit", JSON.stringify(key));
    assert.equal(kind({ action: "fill", key, element: post }), "submit", `type with ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: field({ submits: true, form: form("get") }) }), "read", `GET ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: button("Place order", { type: "submit", submits: true, form: form("post") }) }), "submit", `button ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: field({ tag: "textarea", type: undefined, submits: false, form: form("post") }) }), "interact", `textarea ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: field({ name: "Email", submits: true, form: form("post", true) }) }), "submit", `login ${JSON.stringify(key)}`);
  }
  // A tab character is Tab; a key main does not press is refused, never read as nothing.
  assert.equal(kind({ action: "press", key: "\t", element: post }), "read");
  for (const key of ["\u001b", "\u00a0", "\u200b", "Hyper+Enter", "Foo"]) {
    assert.equal(kind({ action: "press", key, element: post }), "blocked", JSON.stringify(key));
    assert.equal(kind({ action: "fill", key, element: post }), "blocked", `type with ${JSON.stringify(key)}`);
    assert.equal(decide("external", kind({ action: "press", key, element: post })).verdict, "refuse", `blocked ${JSON.stringify(key)}`);
  }
  // A no-break space is no key, so it does not type into a password field either.
  assert.equal(kind({ action: "press", key: "\u00a0", element: field({ type: "password", name: "Password" }) }), "blocked");
  // Enter itself is never refused or asked about before it is pressed: what it sends is held at the network.
  for (const key of ["\r", "Shift+\r", "\n"]) assert.equal(decide("external", kind({ action: "press", key, element: post })).verdict, "allow", JSON.stringify(key));
});

test("Enter in any field submits its form implicitly, through the button main names; a click or Space on it sends nothing", () => {
  // Facts as main reports them now: Chromium submits on Enter from every input that is not a button and from a list box,
  // through the form's first enabled submit button (measured for each type), whose formmethod and formaction apply.
  const sends = (extra, method = "post", hasPassword = false) => ({ ref: "e7", name: "Field", submits: true, form: form(method, hasPassword), ...extra });
  const fields = {
    checkbox: sends({ tag: "input", role: "checkbox", type: "checkbox", name: "Gift wrap", checked: false }),
    radio: sends({ tag: "input", role: "radio", type: "radio", name: "Fast delivery" }),
    date: sends({ tag: "input", role: "date input", type: "date", name: "Delivery day", value: "2026-10-02" }),
    time: sends({ tag: "input", role: "date input", type: "time", name: "Time" }),
    range: sends({ tag: "input", role: "slider", type: "range", name: "Quantity", value: "1" }),
    listbox: sends({ tag: "select", role: "listbox", name: "Extras" }),
    number: sends({ tag: "input", role: "spinbutton", type: "number", name: "Count", editable: true }),
  };
  for (const [name, element] of Object.entries(fields)) {
    assert.equal(kind({ action: "press", key: "Enter", element }), "submit", `${name} Enter`);
    assert.equal(kind({ action: "press", key: "Enter", element: { ...element, form: form("get") } }), "read", `${name} GET`);
    assert.equal(kind({ action: "press", key: "Enter", element: { ...element, form: form("post", true) } }), "submit", `${name} login`);
  }
  for (const name of ["date", "time", "range", "listbox"]) assert.equal(kind({ action: "fill", key: "Enter", element: fields[name] }), "submit", `type into ${name} with Enter`);
  // A click toggles, sets or focuses: the form is not sent, so it is a control (input for a text field), not a submit.
  for (const name of ["checkbox", "radio", "date", "range"]) {
    assert.equal(kind({ action: "click", element: fields[name] }), "interact", `click ${name}`);
    assert.equal(kind({ action: "press", key: "Space", element: fields[name] }), "interact", `Space ${name}`);
  }
  assert.equal(kind({ action: "click", element: fields.number }), "input");
  // Enter that sends nothing (no enabled submit button, or a drop-down select on Windows) is what it was: a control's key.
  assert.equal(kind({ action: "press", key: "Enter", element: { ...fields.checkbox, submits: false } }), "interact");
  assert.equal(kind({ action: "press", key: "Enter", element: { ref: "e8", tag: "select", role: "combobox", name: "Size", submits: false, form: form("post") } }), "interact");
});

test("Enter in a text field is worded by what its form's default button sends, not by the form's own method and target", () => {
  // Measured: an external GET search form whose button has formmethod=post formaction=/order posted the order on Enter;
  // main reports that submission for the field, so the card says submit. The request itself is what is held.
  const search = field({ name: "Search", fieldName: "q", submits: true, form: { method: "post", action: "https://shop.example.com/order", hasPassword: false } });
  assert.equal(kind({ action: "fill", key: "Enter", element: search }), "submit");
  assert.equal(kind({ action: "press", key: "Enter", element: search }), "submit");
  assert.equal(kind({ action: "fill", key: "Enter", element: { ...search, form: { ...search.form, method: "get" } } }), "input");
});

test("decide: before typing or a key, only a secret on an external site and a blocked action are refused; everything else runs", () => {
  const classes = ["read", "input", "interact", "submit", "credential", "blocked"];
  const expected = {
    workspace: { read: "allow", input: "allow", interact: "allow", submit: "allow", credential: "allow", blocked: "refuse" },
    loopback: { read: "allow", input: "allow", interact: "allow", submit: "allow", credential: "allow", blocked: "refuse" },
    external: { read: "allow", input: "allow", interact: "allow", submit: "allow", credential: "refuse", blocked: "refuse" },
  };
  for (const scope of ["workspace", "loopback", "external"]) for (const cls of classes) assert.equal(decide(scope, cls).verdict, expected[scope][cls], `${scope} ${cls}`);
  assert.match(decide("external", "credential").reason, /login and payment on external sites are out of scope; this browser has no accounts/);
  assert.match(decide("external", "blocked").reason, /out of scope for the built-in browser/);
});

test("decide fails closed: only the user's own pages and websites run, and nothing unknown runs", () => {
  // scopeOf names a file outside the workspace, or one that is gone, "blocked".
  for (const scope of ["blocked", undefined, null, "", "file", "External"]) for (const cls of ["read", "input", "interact", "submit", "credential"]) {
    assert.equal(decide(scope, cls).verdict, "refuse", `${scope} ${cls}`);
  }
  assert.match(decide("blocked", "submit").reason, /not a workspace file, a local server or a website/);
  for (const scope of ["workspace", "loopback", "external"]) for (const cls of ["bogus", undefined, "toString", "__proto__"]) assert.equal(decide(scope, cls).verdict, "refuse", `${scope} ${cls}`);
});

test("decideRequest: Auto mode lets a request the agent's action caused go unasked; Ask mode asks every time; a declined one is refused in both", () => {
  // The owner's decision of 2026-10-01: in Auto mode the browser does not ask, with or without a run to ask in.
  assert.deepEqual(decideRequest({ mode: "auto", canAsk: true, declined: false }), { verdict: "allow" });
  assert.deepEqual(decideRequest({ mode: "auto", canAsk: false, declined: false }), { verdict: "allow" });
  assert.deepEqual(decideRequest({ mode: "ask", canAsk: true, declined: false }), { verdict: "ask" });
  for (const mode of ["auto", "ask"]) assert.deepEqual(decideRequest({ mode, canAsk: true, declined: true }), { verdict: "refuse", declined: true, reason: "the user declined it earlier in this run" }, mode);
  assert.deepEqual(decideRequest({ mode: "ask", canAsk: false, declined: false }), { verdict: "refuse", reason: "it needs the user's approval, which is only possible during an agent run" });
  // Fails closed: only Auto mode sends unasked; anything else asks.
  for (const mode of ["", "Auto", "unknown", undefined]) { assert.equal(sendsWithoutAsking(mode), false, String(mode)); assert.equal(decideRequest({ mode, canAsk: true, declined: false }).verdict, "ask", String(mode)); }
  assert.equal(sendsWithoutAsking("auto"), true);
  assert.equal(requestLabel({ method: "POST", url: "https://shop.example.com/order" }), "POST https://shop.example.com/order");
});

test("requestReason says who sends what where, and what the element's name suggests", () => {
  const held = (via, method = "POST") => ({ method, origin: "https://shop.example.com", via });
  assert.equal(requestReason({ request: held("form"), element: button("Place order"), pageScope: "external" }),
    "The page submits a form (POST) to shop.example.com, an external site. 'Place order' suggests a purchase, message, deletion or another lasting effect.");
  assert.equal(requestReason({ request: held("frame"), element: button("Next"), pageScope: "external" }), "The page submits a form (POST) in a frame to shop.example.com, an external site.");
  assert.equal(requestReason({ request: held("script", "PUT"), element: button("Next"), pageScope: "external" }), "The page sends a PUT request from its script to shop.example.com, an external site.");
  assert.equal(requestReason({ request: held("form"), element: button("Odeslat"), pageScope: "workspace" }),
    "Your own page submits a form (POST) to shop.example.com, an external site. 'Odeslat' suggests a purchase, message, deletion or another lasting effect.");
  assert.equal(requestReason({ request: held("script"), pageScope: "loopback" }), "Your own page sends a POST request from its script to shop.example.com, an external site.");
  // One answer for several requests to one address: the reason counts them, as the card does.
  assert.equal(requestReason({ request: held("script"), pageScope: "external", count: 2 }), "The page sends 2 POST requests from its script to shop.example.com, an external site.");
  assert.equal(requestReason({ request: held("frame"), pageScope: "external", count: 3 }), "The page submits 3 forms (POST) in a frame to shop.example.com, an external site.");
});
