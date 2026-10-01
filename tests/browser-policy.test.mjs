import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeTarget, blockedOriginsFor, scopeOf, classifyAction, decide, submittedForm, actionScope } from "../lib/browserPolicy.ts";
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

const button = (name, extra = {}) => ({ ref: "e1", tag: "button", role: "button", name, ...extra });
const field = (extra = {}) => ({ ref: "e2", tag: "input", role: "textbox", name: "Name", type: "text", editable: true, ...extra });
const form = (method, hasPassword = false) => ({ method, action: "https://shop.example.com/submit", hasPassword });
const PAGE = "https://shop.example.com/products/42";
const kind = (input) => classifyAction({ pageUrl: PAGE, ...input }).class;

test("classifyAction: reads, input, interaction, submission, credentials and blocked actions", () => {
  for (const action of ["open", "snapshot", "scroll", "wait", "screenshot", "back", "close"]) assert.equal(kind({ action }), "read", action);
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
    [{ action: "click", element: button("Log in", { submits: true, form: form("post", true) }) }, "credential"],
    [{ action: "click", element: button("Continue", { submits: true, form: form("get", true) }) }, "credential"],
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
  for (const input of [{ action: "click", element: colour }, { action: "press", key: "Enter", element: colour }, { action: "press", key: " ", element: colour }, { action: "type", key: "Enter", element: colour }]) {
    assert.equal(kind(input), "blocked", JSON.stringify(input));
  }
  assert.equal(kind({ action: "type", element: colour }), "input");
  assert.match(classifyAction({ action: "click", element: colour }).reason, /opens a colour picker, which the built-in browser does not show; use type/);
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

test("classifyAction treats typed secrets, form keys and clipboard shortcuts by what they reach", () => {
  const cases = [
    [{ action: "type", element: field() }, "input"],
    [{ action: "type", element: { ref: "e5", tag: "select", role: "combobox", name: "Size" } }, "input"],
    [{ action: "type", element: field({ type: "password", name: "Password" }) }, "credential"],
    [{ action: "type", element: field({ autocomplete: "cc-number", name: "Number" }) }, "credential"],
    [{ action: "type", element: field({ autocomplete: "one-time-code", name: "Code" }) }, "credential"],
    [{ action: "type", element: field({ autocomplete: "section-pay current-password", name: "Secret" }) }, "credential"],
    [{ action: "type", element: field({ fieldName: "cardNumber", name: "Number" }) }, "credential"],
    [{ action: "type", element: field({ fieldName: "user_pin", name: "Code" }) }, "credential"],
    [{ action: "type", element: field({ label: "CVV", name: "CVV" }) }, "credential"],
    [{ action: "type", element: field({ label: "IBAN", name: "IBAN" }) }, "credential"],
    [{ action: "type", element: field({ label: "Rodné číslo", name: "Rodné číslo" }) }, "credential"],
    [{ action: "type", element: field({ label: "Číslo karty", name: "Číslo karty" }) }, "credential"],
    [{ action: "type", element: field({ label: "Heslo", name: "Heslo" }) }, "credential"],
    [{ action: "type", element: field({ fieldName: "cc", name: "Cc" }) }, "input"],
    [{ action: "type", element: field({ label: "Spinner speed", name: "Spinner speed" }) }, "input"],
    [{ action: "type", element: field({ name: "Shipping address" }) }, "input"],
    [{ action: "type", element: field({ type: "file", editable: false }) }, "blocked"],
    [{ action: "type", key: "Enter", element: field({ submits: true, form: form("get") }) }, "input"],
    [{ action: "type", key: "Enter", element: field({ submits: true, form: form("post") }) }, "submit"],
    [{ action: "type", key: "Enter", element: field({ name: "Email", submits: true, form: form("post", true) }) }, "credential"],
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
  // Refused in both modes on an external site, before anything reaches the page.
  for (const mode of ["auto", "ask"]) assert.equal(decide(mode, "external", kind({ action: "press", key: "h", element: password })).verdict, "refuse", mode);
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
    [{ action: "type", key: "Enter", element: order }, "submit"], [{ action: "type", element: order }, "input"],
    [{ action: "click", element: login }, "credential"], [{ action: "press", key: " ", element: login }, "credential"],
    [{ action: "click", element: submitInput }, "submit"],
    [{ action: "click", element: buy }, "submit"], [{ action: "press", key: "Space", element: buy }, "submit"], [{ action: "press", key: "Enter", element: buy }, "submit"],
    [{ action: "click", element: { ...buy, name: "Show more" } }, "interact"],
    [{ action: "click", element: inButton }, "submit"], [{ action: "press", key: "Space", element: inButton }, "submit"],
    [{ action: "click", element: { ...inButton, form: form("post", true) } }, "credential"],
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
    [{ action: "press", key: "Enter", element: editor }, "interact"], [{ action: "type", element: editor }, "input"],
    [{ action: "click", element: { ...editor, role: "searchbox", name: "Search" } }, "input"],
  ];
  for (const [input, expected] of cases) assert.equal(kind(input), expected, JSON.stringify(input));
  // On an external site, in both modes: a POST submit asks every time, a login is refused, the editor runs.
  for (const mode of ["auto", "ask"]) {
    for (const element of [order, submitInput, buy, inButton, designed, designedDiv]) assert.equal(decide(mode, "external", kind({ action: "click", element })).verdict, "ask", `${mode} ${element.name}`);
    assert.equal(decide(mode, "external", kind({ action: "click", element: login })).verdict, "refuse", mode);
    assert.equal(decide(mode, "external", kind({ action: "click", element: editor })).verdict, "allow", mode);
  }
  // The form they send: on a click, Enter or Space, and after typing with Enter; not a click into the editor or plain typing.
  for (const input of [{ action: "click", element: order }, { action: "press", key: "Space", element: order }, { action: "type", key: "Enter", element: order }, { action: "click", element: inButton }]) {
    assert.equal(submittedForm(input)?.method, "post", JSON.stringify(input));
  }
  for (const input of [{ action: "type", element: order }, { action: "click", element: editor }, { action: "press", key: "Enter", element: editor }]) assert.equal(submittedForm(input), undefined, JSON.stringify(input));
  // The user's own page sending one to an external site is decided as on that site.
  const page = pathToFileURL(join(root, "index.html")).href, external = { method: "post", action: "https://forms.example.com/submit", hasPassword: false };
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "click", element: { ...order, form: external } }), { scope: "external", origin: "https://forms.example.com", sentTo: "forms.example.com" });
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "click", element: { ...inButton, form: external } }), { scope: "external", origin: "https://forms.example.com", sentTo: "forms.example.com" });
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "click", element: { ...editor, form: external } }), { scope: "workspace", origin: "" });
});

test("submittedForm and actionScope: a form the user's own page sends to an external site is decided as on that site", () => {
  const page = pathToFileURL(join(root, "index.html")).href, external = "https://forms.example.com/submit?form=contact";
  const send = (action = external, extra = {}) => button("Send", { submits: true, form: { method: "post", action, hasPassword: false }, ...extra });
  const text = (action = external) => field({ submits: true, form: { method: "post", action, hasPassword: false } });
  const scope = input => actionScope({ root, pageUrl: page, ...input });
  // Which actions send the form: a click, Enter or Space on its button; Enter in its field. Not a click into the field, a typed key or Enter in a textarea.
  assert.equal(submittedForm({ action: "click", element: send() })?.action, external);
  assert.equal(submittedForm({ action: "press", key: "Enter", element: send() })?.action, external);
  assert.equal(submittedForm({ action: "press", key: "Space", element: send() })?.action, external);
  assert.equal(submittedForm({ action: "type", key: "Enter", element: text() })?.action, external);
  assert.equal(submittedForm({ action: "press", key: "Enter", element: text() })?.action, external);
  for (const input of [{ action: "click", element: text() }, { action: "type", element: text() }, { action: "type", key: "Tab", element: text() }, { action: "press", key: "a", element: text() },
    { action: "press", key: "Enter", element: field({ tag: "textarea", submits: true, form: form("post") }) }, { action: "click", element: button("Next") }, { action: "click", element: send(external, { submits: false }) }]) {
    assert.equal(submittedForm(input), undefined, JSON.stringify(input));
  }
  assert.deepEqual(scope({ action: "click", element: send() }), { scope: "external", origin: "https://forms.example.com", sentTo: "forms.example.com" });
  assert.deepEqual(scope({ action: "type", key: "Enter", element: text() }), { scope: "external", origin: "https://forms.example.com", sentTo: "forms.example.com" });
  assert.deepEqual(actionScope({ root, pageUrl: "http://localhost:5173/contact", action: "click", element: send("http://192.168.1.20/submit") }), { scope: "external", origin: "http://192.168.1.20", sentTo: "192.168.1.20" }, "a LAN address is external");
  // The user's own targets, a script action, an action that sends nothing, and an external page keep the page's scope.
  assert.deepEqual(scope({ action: "click", element: send("http://127.0.0.1:5173/save") }), { scope: "workspace", origin: "" });
  assert.deepEqual(scope({ action: "click", element: send("javascript:void(0)") }), { scope: "workspace", origin: "" });
  assert.deepEqual(scope({ action: "click", element: text() }), { scope: "workspace", origin: "" });
  assert.deepEqual(actionScope({ root, pageUrl: "https://shop.example.com/cart", action: "click", element: send("https://pay.example.net/") }), { scope: "external", origin: "https://shop.example.com" });
  assert.deepEqual(actionScope({ root, pageUrl: pathToFileURL(join(outside, "secret.html")).href, action: "click", element: send() }), { scope: "blocked", origin: "" }, "a page outside the workspace stays refused");
});

test("keys are classified as main presses them: a carriage return or line feed is Enter", () => {
  // Facts as main reported them for a shop's quantity field (measured: "\r", "Shift+\r" and "3" with key "\r" posted the order).
  const post = field({ name: "Quantity", fieldName: "quantity", value: "1", submits: true, form: form("post") });
  for (const key of ["\r", "Shift+\r", "\n", "\r\n", "Return", "NumpadEnter"]) {
    assert.equal(kind({ action: "press", key, element: post }), "submit", JSON.stringify(key));
    assert.equal(kind({ action: "type", key, element: post }), "submit", `type with ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: field({ submits: true, form: form("get") }) }), "read", `GET ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: button("Place order", { type: "submit", submits: true, form: form("post") }) }), "submit", `button ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: field({ tag: "textarea", type: undefined, submits: false, form: form("post") }) }), "interact", `textarea ${JSON.stringify(key)}`);
    assert.equal(kind({ action: "press", key, element: field({ name: "Email", submits: true, form: form("post", true) }) }), "credential", `login ${JSON.stringify(key)}`);
    assert.equal(submittedForm({ action: "press", key, element: post })?.method, "post", JSON.stringify(key));
  }
  // A tab character is Tab; a key main does not press is refused, never read as nothing.
  assert.equal(kind({ action: "press", key: "\t", element: post }), "read");
  for (const key of ["\u001b", " ", "​", "Hyper+Enter", "Foo"]) {
    assert.equal(kind({ action: "press", key, element: post }), "blocked", JSON.stringify(key));
    assert.equal(kind({ action: "type", key, element: post }), "blocked", `type with ${JSON.stringify(key)}`);
  }
  // A no-break space is no key, so it does not type into a password field either.
  assert.equal(kind({ action: "press", key: " ", element: field({ type: "password", name: "Password" }) }), "blocked");
  for (const mode of ["auto", "ask"]) {
    for (const key of ["\r", "Shift+\r", "\n"]) assert.equal(decide(mode, "external", kind({ action: "press", key, element: post })).verdict, "ask", `${mode} ${JSON.stringify(key)}`);
  }
  // The user's own page sending its form to an external site with "\r" is decided as on that site.
  const page = pathToFileURL(join(root, "index.html")).href, external = { method: "post", action: "https://forms.example.com/submit", hasPassword: false };
  for (const key of ["\r", "Shift+\r", "\n"]) {
    assert.deepEqual(actionScope({ root, pageUrl: page, action: "press", key, element: { ...post, form: external } }), { scope: "external", origin: "https://forms.example.com", sentTo: "forms.example.com" }, JSON.stringify(key));
  }
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "type", key: "\r", element: { ...post, form: external } }).scope, "external");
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
    assert.equal(kind({ action: "press", key: "Enter", element: { ...element, form: form("post", true) } }), "credential", `${name} login`);
    assert.equal(submittedForm({ action: "press", key: "Enter", element })?.method, "post", `${name} sends`);
    for (const input of [{ action: "click", element }, { action: "press", key: "Space", element }, { action: "press", key: "Tab", element }]) assert.equal(submittedForm(input), undefined, `${name} ${JSON.stringify(input)}`);
    for (const mode of ["auto", "ask"]) assert.equal(decide(mode, "external", kind({ action: "press", key: "Enter", element })).verdict, "ask", `${mode} ${name}`);
  }
  for (const name of ["date", "time", "range", "listbox"]) assert.equal(kind({ action: "type", key: "Enter", element: fields[name] }), "submit", `type into ${name} with Enter`);
  // A click toggles, sets or focuses: the form is not sent, so it is a control (input for a text field), not a submit.
  for (const name of ["checkbox", "radio", "date", "range"]) {
    assert.equal(kind({ action: "click", element: fields[name] }), "interact", `click ${name}`);
    assert.equal(kind({ action: "press", key: "Space", element: fields[name] }), "interact", `Space ${name}`);
  }
  assert.equal(kind({ action: "click", element: fields.number }), "input");
  // Enter that sends nothing (no enabled submit button, or a drop-down select on Windows) is what it was: a control's key.
  assert.equal(kind({ action: "press", key: "Enter", element: { ...fields.checkbox, submits: false } }), "interact");
  assert.equal(kind({ action: "press", key: "Enter", element: { ref: "e8", tag: "select", role: "combobox", name: "Size", submits: false, form: form("post") } }), "interact");
  // The user's own page whose field Enter sends to an external site is decided as on that site.
  const page = pathToFileURL(join(root, "index.html")).href, external = { method: "post", action: "https://forms.example.com/submit", hasPassword: false };
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "press", key: "Enter", element: { ...fields.checkbox, form: external } }), { scope: "external", origin: "https://forms.example.com", sentTo: "forms.example.com" });
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "type", key: "Enter", element: { ...fields.date, form: external } }).scope, "external");
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "click", element: { ...fields.checkbox, form: external } }), { scope: "workspace", origin: "" });
});

test("Enter in a text field is decided by what its form's default button sends, not by the form's own method and target", () => {
  // Measured: an external GET search form whose button has formmethod=post formaction=/order posted the order on Enter;
  // main now reports that submission for the field.
  const search = field({ name: "Search", fieldName: "q", submits: true, form: { method: "post", action: "https://shop.example.com/order", hasPassword: false } });
  assert.equal(kind({ action: "type", key: "Enter", element: search }), "submit");
  assert.equal(kind({ action: "press", key: "Enter", element: search }), "submit");
  for (const mode of ["auto", "ask"]) assert.equal(decide(mode, "external", kind({ action: "type", key: "Enter", element: search })).verdict, "ask", mode);
  // A workspace draft that saves to its own server, whose default button's formaction is an external site.
  const page = pathToFileURL(join(root, "index.html")).href;
  const draft = field({ name: "Message", submits: true, form: { method: "post", action: "http://forms.example.com:8080/collect", hasPassword: false } });
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "type", key: "Enter", element: draft }), { scope: "external", origin: "http://forms.example.com:8080", sentTo: "forms.example.com:8080" });
  assert.deepEqual(actionScope({ root, pageUrl: page, action: "type", key: "Enter", element: { ...draft, form: { ...draft.form, action: "http://127.0.0.1:5173/save" } } }), { scope: "workspace", origin: "" });
});

test("decide pins the approval matrix of mode, scope and action class", () => {
  const classes = ["read", "input", "interact", "submit", "credential", "blocked"];
  const expected = {
    workspace: { read: "allow", input: "allow", interact: "allow", submit: "allow", credential: "allow", blocked: "refuse" },
    loopback: { read: "allow", input: "allow", interact: "allow", submit: "allow", credential: "allow", blocked: "refuse" },
    external: {
      auto: { read: "allow", input: "allow", interact: "allow", submit: "ask", credential: "refuse", blocked: "refuse" },
      ask: { read: "allow", input: "allow", interact: "ask", submit: "ask", credential: "refuse", blocked: "refuse" },
    },
  };
  for (const mode of ["auto", "ask"]) for (const scope of ["workspace", "loopback", "external"]) for (const cls of classes) {
    const want = scope === "external" ? expected.external[mode][cls] : expected[scope][cls];
    assert.equal(decide(mode, scope, cls).verdict, want, `${mode} ${scope} ${cls}`);
  }
  assert.deepEqual(decide("ask", "external", "interact"), { verdict: "ask", perOrigin: true, reason: "clicking controls on an external site asks once per site in Ask mode" });
  assert.equal(decide("auto", "external", "submit").perOrigin, false, "a submission asks every time");
  assert.equal(decide("ask", "external", "submit", { origin: "https://shop.example.com", approvedOrigins: new Set(["https://shop.example.com"]) }).verdict, "ask");
  assert.deepEqual(decide("ask", "external", "interact", { origin: "https://shop.example.com", approvedOrigins: new Set(["https://shop.example.com"]) }), { verdict: "allow" });
  assert.equal(decide("ask", "external", "interact", { origin: "https://other.example.com", approvedOrigins: new Set(["https://shop.example.com"]) }).verdict, "ask");
  assert.match(decide("auto", "external", "credential").reason, /login and payment on external sites are out of scope; this browser has no accounts/);
  // Without a run nobody can answer: an action that would ask is refused.
  assert.equal(decide("auto", "external", "submit", { canAsk: false }).verdict, "refuse");
  assert.equal(decide("ask", "external", "interact", { canAsk: false }).verdict, "refuse");
  assert.equal(decide("auto", "external", "interact", { canAsk: false }).verdict, "allow");
  assert.equal(decide("ask", "workspace", "submit", { canAsk: false }).verdict, "allow");
});

test("decide fails closed: only the user's own pages run everything, and nothing unknown runs", () => {
  // scopeOf names a file outside the workspace, or one that is gone, "blocked".
  for (const scope of ["blocked", undefined, null, "", "file", "External"]) for (const cls of ["read", "input", "interact", "submit", "credential"]) for (const mode of ["auto", "ask"]) {
    assert.equal(decide(mode, scope, cls).verdict, "refuse", `${mode} ${scope} ${cls}`);
  }
  assert.match(decide("auto", "blocked", "submit").reason, /not a workspace file, a local server or a website/);
  for (const scope of ["workspace", "loopback", "external"]) for (const cls of ["bogus", undefined, "toString", "__proto__"]) assert.equal(decide("auto", scope, cls).verdict, "refuse", `${scope} ${cls}`);
  // An unknown mode is Ask, the stricter one.
  assert.equal(decide("yolo", "external", "interact").verdict, "ask");
  assert.equal(decide(undefined, "external", "submit").verdict, "ask");
});
