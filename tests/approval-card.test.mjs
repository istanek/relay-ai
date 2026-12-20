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
  // start of an empty chat, its three start suggestions and its list of recent chats are not the conversation.
  const allowed = new Set([".sp-panel:not", ".rs-compact-session", ".sp-review-pane", ".rs-start", ".sp-start-suggestions", ".rs-resume"]);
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

test("beside a waiting card the plan and the task line give way to the card, but keep a line where the window has the height", () => {
  // The plan and the "Task: …" line stand between the conversation and the card. They give way before the card does,
  // and without a limit they were left, in a window of the usual height beside a card at its limit, as two strips with
  // a few pixels of cut text: the plan at its padding and border, the task line at its padding. Where the window has
  // the height each keeps its first line and scrolls; in a lower window they still give way to nothing, because there
  // the card needs every pixel for its answers.
  const relay = read("app/relay.css"), base = read("app/interface.css");
  assert.equal(declared(".sp-panel:has(.sp-tool-approval) > :is(.sp-agent-plan, .sp-context-note)", "flex-shrink"), "99", "they give way first");
  const floors = new RegExp(String.raw`@media \(min-height: (\d+)px\) \{\s*`
    + String.raw`\.sp-panel:has\(\.sp-tool-approval\) > \.sp-agent-plan \{ min-height: calc\(([\d.]+)em \+ (\d+)px\); \}\s*`
    + String.raw`\.sp-panel:has\(\.sp-tool-approval\) > \.sp-context-note \{ min-height: calc\(([\d.]+)em \+ (\d+)px\); \}\s*\}`).exec(relay);
  assert.ok(floors, "the limits of the plan and the task line beside a card were not found in app/relay.css");
  // A line is the shell's line height; around it the plan has its padding and the border that ends the conversation
  // above it, the task line its padding. A limit under that cuts the line, one over it takes height from the card.
  const line = /^\.sp-shell \{[^}]*line-height: ([\d.]+);/m.exec(relay)?.[1];
  const plan = /^\.sp-agent-plan \{[^}]*border-top: (\d+)px [^}]*padding: (\d+)px 0;/m.exec(base);
  const note = /^\.sp-context-note \{[^}]*padding: (\d+)px 0;/m.exec(base);
  assert.ok(line && plan && note, "the line height, the plan's or the task line's padding was not read from the stylesheets");
  assert.deepEqual([floors[2], Number(floors[3])], [line, Number(plan[1]) + 2 * Number(plan[2])], "the plan keeps one line");
  assert.deepEqual([floors[4], Number(floors[5])], [line, 2 * Number(note[1])], "the task line keeps one line");
  // Lower than the window in which the message box and the card's header are made smaller, the limits would be wrong.
  assert.ok(Number(floors[1]) > 620, "the limits hold only where the window has the height");
});

test("Approve and allow for this task is a button of the card beside what it does, and no easier to press", () => {
  // The owner's word of 2026-12-19: "„Approve and allow for this task“ je schované v rozbalení. tohle bych potreboval
  // opravit." The redesign of 3.3.0 had put the answer and its explanation into a closed disclosure, "Allow this command
  // for future runs of this task…", inside the card's scrolling details. Before the redesign it was a button of the
  // card's footer with the explanation above it.
  const card = read("app/ToolApproval.tsx");
  const answer = "Approve and allow for this task</button>";
  assert.equal(card.split(answer).length - 1, 1, "the card has the answer once");
  // Nothing has to be opened first: neither the answer nor what it does is inside a disclosure.
  const disclosures = card.match(/<details[\s\S]*?<\/details>/g) ?? [];
  assert.ok(disclosures.length >= 3, "the card's disclosures were not read from app/ToolApproval.tsx");
  for (const disclosure of disclosures) assert.ok(!disclosure.includes(answer) && !disclosure.includes("allowNote("), disclosure.slice(0, 80));
  // Whenever the card has the answer (canAllow), the two stand together in one named group: what the answer does, which
  // files it stays bound to and what it cannot promise (allowNote), then the button, which the note also describes to a
  // screen reader.
  const group = /\{canAllow && <div className="rs-allow-task" role="group" aria-label="Allow this command for future runs of this task">\s*<p id=\{allowId\}>\{allowNote\(request\)\}<\/p>\s*<button type="button"([\s\S]*?)>Approve and allow for this task<\/button>\s*<\/div>\}/.exec(card);
  assert.ok(group, "the group with the note and the button was not found in app/ToolApproval.tsx");
  // The button does what it did: the same decision, held while a decision is being saved.
  assert.equal(group[1], " aria-describedby={allowId} disabled={busy} onClick={() => void decide(true, false, true)}");
  // The group stands outside the details that scroll, so the button is on the card without scrolling them, and before
  // the footer with the one-time answers: the divisions opened from the details' region to the group are all closed.
  const region = card.indexOf('<div className="rs-decision"'), footer = card.indexOf("<footer>");
  assert.ok(region > 0 && region < group.index && group.index < footer, "the details, then the group, then the footer");
  const between = card.slice(region, group.index);
  assert.equal(between.match(/<div\b/g).length, between.match(/<\/div>/g).length, "the scrolling details are closed before the group");
  // No answer became easier to press by accident: the card's main button is still Approve once alone, and nothing on
  // the card takes the focus by itself.
  assert.equal(card.split('className="sp-approve-once"').length - 1, 1);
  assert.match(card, /<button type="button" className="sp-approve-once"[^\n]*: "Approve once"\}<\/button><\/footer>/);
  assert.doesNotMatch(card, /autoFocus|\.focus\(/);
  // In the stylesheets the group's button gets the size of the footer's buttons and nothing of the main button's colour.
  const styled = rules.filter(rule => rule.selectors.some(selector => selector.includes(".rs-allow-task")));
  assert.ok(styled.length > 0, "the group has no rule in the stylesheets");
  for (const rule of styled) assert.doesNotMatch(rule.body, /--sp-accent|--sp-on-accent/, rule.selectors.join(", "));
  assert.ok(rules.some(rule => rule.selectors.includes(".sp-tool-approval > .rs-allow-task") && /(?:^|;)\s*border-top:/.test(rule.body)),
    "the group is a part of the card of its own, like the footer");
  // The sentence names the task and the files the allowance stays bound to. A name with no place to break wraps inside
  // it, as it did while the sentence stood in the details, which wrap so; a text that scrolls would otherwise scroll
  // sideways as well.
  assert.equal(declared(".sp-tool-approval > .rs-decision", "overflow-wrap"), "anywhere", "the details wrap a long name");
  assert.equal(declared(".rs-allow-task p", "overflow-wrap"), "anywhere", "and so does the sentence outside them");
});

test("the sentence beside Approve and allow for this task keeps its height while the card's details can still give way", () => {
  // A card with more to show than its limit holds is short of some height, and its parts share what is missing by
  // flex-shrink times their own height. With the details at 99 the row of the sentence still lost its share, a fraction
  // of a pixel, whenever a card was at its limit; the sentence scrolls when it is lower than its text, so that fraction
  // drew it a scrollbar (and made it a stop for the Tab key). Chromium rounds a part's share to 1/64 px. The row's share
  // is at most its own height divided by the details' factor, so with a row of up to 256 px a factor above 256 * 128
  // leaves it under half of 1/64 px, which is none. Under the details' own limit the row does give way: then the
  // sentence scrolls because it has to.
  const flex = declared(".sp-tool-approval > .rs-decision", "flex").split(" ");
  assert.equal(flex.length, 3, "the details' flex was not read from app/relay.css");
  assert.ok(Number(flex[1]) > 256 * 128, `the details give way ${flex[1]} times as readily as the row of the sentence`);
  assert.match(declared(".sp-tool-approval > .rs-decision", "min-height"), /^\d+px$/, "the details' own limit");
  // The row and the header keep the factor every part has unless told otherwise, 1: no rule gives them another.
  const told = rules.filter(rule => rule.selectors.some(selector => /\.rs-allow-task$|\.sp-tool-approval > header$/.test(selector)))
    .filter(rule => /(?:^|;)\s*flex(?:-shrink)?:/.test(rule.body));
  assert.deepEqual(told.map(rule => `${rule.file}: ${rule.selectors.join(", ")}`), []);
});
