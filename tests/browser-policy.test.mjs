import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeTarget, blockedOriginsFor, scopeOf, classifyAction, decide } from "../lib/browserPolicy.ts";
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
const blockedOrigins = blockedOriginsFor([{ baseUrl: "http://127.0.0.1:8080/v1" }, { baseUrl: "https://inference-api.nvidia.com/v1" }, { baseUrl: "http://192.168.1.235:11434/v1" }, { baseUrl: "not a url" }], APP);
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

test("blocked origins are the app and model servers on this machine or the LAN", () => {
  assert.deepEqual(blockedOrigins, [APP, "http://127.0.0.1:8080", "http://192.168.1.235:11434"]);
  assert.deepEqual(blockedOriginsFor([], null), []);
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
    [{ action: "click", element: { ref: "e3", tag: "a", role: "link", name: "Section", href: "https://shop.example.com/products/42#specs" } }, "read"],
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
