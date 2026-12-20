// The window that reports a failed start runs no script. Its two links are addresses, and the shell acts when the page
// is about to go to one. Which address means which action is asked here. That a click raises will-navigate at all
// needs Electron: with links to about:blank it did not, and Try again and Copy details only blanked the window.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { failureAction, failureLinks } from "../electron/start-failure.js";

test("each link of the start-failure window means its own action, and no other address means one", () => {
  assert.deepEqual(Object.keys(failureLinks), ["retry", "copy"]);
  assert.ok(Object.isFrozen(failureLinks));
  assert.equal(failureAction(failureLinks.retry), "retry");
  assert.equal(failureAction(failureLinks.copy), "copy");
  for (const other of [
    // The addresses the links had: Electron raises no will-navigate for them, and they mean nothing now.
    "about:blank?retry", "about:blank?copy", "about:blank",
    // The window's scheme with anything but the two addresses as written.
    "relay-failure:other", "relay-failure:", "relay-failure:retry?again", "relay-failure:retry#copy", "relay-failure://retry", "relay-failure:retry/",
    "relay-failure:Retry", " relay-failure:retry", "relay-failure:retrycopy",
    // An action's name inside an address of another kind.
    "https://example.invalid/retry", "http://127.0.0.1:3210/relay-failure:retry", "https://relay-failure/retry", "file:///C:/retry",
    "data:text/html,relay-failure:copy", "javascript:void 0", "retry", "copy", "",
    // Not an address at all.
    undefined, null, 0, {}, [failureLinks.retry], { toString: () => failureLinks.copy },
  ]) assert.equal(failureAction(other), null, JSON.stringify(other) ?? String(other));
});

test("a link's address is one whose click raises will-navigate, written as Electron reports it", () => {
  // Measured in a window of Electron 44.4.1 with this page and this listener: a link to about:blank raises did-navigate
  // only and the page is gone; a fragment raises nothing on a data: page; an address in a scheme that nothing serves
  // raises will-navigate and, prevented, leaves the page as it was.
  const [retry, copy] = [new URL(failureLinks.retry), new URL(failureLinks.copy)];
  for (const url of [retry, copy]) {
    assert.equal(url.protocol, "relay-failure:", "the window's own scheme: not about:, not a page on a server, not a file");
    assert.equal(url.search + url.hash, "", url.href);
  }
  // The listener compares the address as a whole, so each is written the way a parsed address is written back.
  assert.equal(retry.href, failureLinks.retry);
  assert.equal(copy.href, failureLinks.copy);
  assert.notEqual(failureLinks.retry, failureLinks.copy);
});

test("the start-failure window offers those two addresses, prevents every navigation and runs no script", () => {
  // The window itself needs Electron, so this reads the source, as launch-environment.test.mjs does for the restart.
  const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8");
  const start = main.indexOf("function showFailure(error) {"), shown = main.slice(start, main.indexOf("\n}\n", start));
  assert.ok(start >= 0 && shown.length > 0, "main.js shows a failed start");
  const links = [...shown.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(match => [match[1], match[2]]);
  // The page is a template in the source, so an address is read as the expression that fills it in.
  assert.deepEqual(links, [["${failureLinks.retry}", "Try again"], ["${failureLinks.copy}", "Copy details"]], "each link has the address of its action");
  assert.equal(shown.match(/href=/g)?.length, 2, "and the page has no other link");
  assert.match(shown, /webContents\.on\("will-navigate", event => \{\s*event\.preventDefault\(\);/, "every navigation is prevented, before anything is asked");
  assert.match(shown, /const action = failureAction\(event\.url\);\s*if \(action === "retry"\) \{/, "the listener asks the rule what the address means");
  assert.match(shown, /\} else if \(action === "copy"\) \{\s*void clipboard\.writeText\(/);
  assert.doesNotMatch(shown, /about:blank/, "no link to an address that raises no will-navigate");
  assert.match(shown, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/, "the policy allows no script");
  assert.doesNotMatch(shown, /<script/i);
});
