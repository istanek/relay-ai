// The approval card in the chat: app/ToolApproval.tsx, drawn by app/page.tsx and laid out by app/relay.css. The app has
// no component harness here, so where the card stands is read at the source, as tests/accessibility.test.mjs reads the
// interface's other rules. scripts/ui-task-allowed-commands.mjs, scripts/ui-coding-orchestration.mjs and
// tests/ui-focused-chat.mjs look at the same in the window.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
/** The selectors of a rule: its text divided at the commas that stand outside brackets. */
const selectorsOf = text => {
  const parts = [];
  let depth = 0, from = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "(") depth++;
    else if (text[index] === ")") depth--;
    else if (text[index] === "," && depth === 0) { parts.push(text.slice(from, index)); from = index + 1; }
  }
  return [...parts, text.slice(from)].map(part => part.trim().replace(/\s+/g, " "));
};
/** Every rule of the app's stylesheets; a rule inside @media or @container counts as itself. */
const rules = readdirSync(new URL("../app/", import.meta.url)).filter(file => file.endsWith(".css")).flatMap(file =>
  [...read(`app/${file}`).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(match => ({ file, selectors: selectorsOf(match[1]), body: match[2].trim() })));
/** What a selector styles: its last compound, without what stands in brackets. */
const subject = selector => {
  let bare = selector;
  while (/\([^()]*\)/.test(bare)) bare = bare.replace(/\([^()]*\)/g, "");
  return bare.split(/[\s>+~]+/).at(-1);
};
/** The value a rule of app/relay.css with exactly this selector gives a property. */
const declared = (selector, property) => rules.filter(rule => rule.file === "relay.css" && rule.selectors.includes(selector))
  .map(rule => new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`).exec(rule.body)?.[1].trim()).find(Boolean) ?? "";

test("an approval card that waits stands between the conversation and the message box and hides neither", () => {
  // The owner's word of 2026-12-19: "Karta schválení zakrývá konverzaci i pole zprávy … tohle bych potreboval opravit."
  // The redesign of 3.3.0 gave a waiting card the whole chat panel: app/relay.css hid every other child of the panel
  // and the message box with ":has(.sp-tool-approval)". Before the redesign the card stood above the message box, the
  // conversation scrolled above it, and the message box queued a message or stopped the task as in any running chat.
  const hidden = rules.filter(rule => /(?:^|;)\s*display:\s*none/.test(rule.body))
    .flatMap(rule => rule.selectors.filter(selector => selector.includes(".sp-tool-approval")));
  assert.ok(hidden.length > 0, "the rules that hide something for a card were not read from the stylesheets");
  // What a waiting card still takes the place of. In a window too narrow for two panes the chat, with its card, is shown
  // and not the Session or task panel that had its place (".sp-panel:not" is the chat without a card there). The
  // start of an empty chat and its list of recent chats are not the conversation.
  const allowed = new Set([".sp-panel:not", ".rs-compact-session", ".sp-review-pane", ".rs-start", ".rs-resume"]);
  for (const selector of hidden) assert.ok(allowed.has(subject(selector)), `a waiting card hides "${selector}"`);

  // The card is drawn where it was: after the conversation, in the block that holds the message box, before the box.
  const page = read("app/page.tsx");
  const order = ['<div className="sp-stream"', '<div className="sp-composer-wrap">', "<ToolApproval key=", '<div className="sp-composer">']
    .map(text => page.indexOf(text));
  assert.ok(order.every(index => index > 0), `not found in app/page.tsx: ${order}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the conversation, then the card, then the message box");

  // So that all three fit, the card has a limit of its own, inside which its details scroll and its answers stay in
  // view, and the conversation keeps a share of the panel that the card cannot take.
  assert.match(declared(".sp-panel .sp-tool-approval", "max-height"), /^min\(\d+dvh, \d+px\)$/, "the card's limit");
  assert.equal(declared(".sp-tool-approval > .rs-decision", "overflow-y"), "auto", "the details scroll inside the card");
  assert.equal(declared(".sp-panel .sp-tool-approval", "overflow"), "hidden auto", "a card left with too little room scrolls as a whole");
  assert.equal(declared(".sp-tool-approval > footer", "position"), "sticky", "and its answers stay at its lower edge");
  assert.match(declared(".sp-panel:has(.sp-tool-approval) > .sp-stream", "min-height"), /^min\(\d+dvh, \d+px\)$/, "the conversation's share");
});
