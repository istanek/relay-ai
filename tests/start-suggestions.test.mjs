import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { START_SUGGESTIONS, suggestsStart } from "../lib/client/startSuggestions.ts";

/**
 * An empty chat suggests a start: Explore a topic, Build something, Work with a file. Each writes the opening words of
 * a request into the message box and sends nothing (2.0.0). The redesign of 3.3.0 replaced the empty chat by a greeting
 * with the recent work and, without a usable model, what is missing, and the suggestions went with the old greeting.
 * The owner had them brought back beside what the redesign shows there (2026-12-19).
 */
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the three start suggestions write the opening words they wrote before the redesign", () => {
  // As 0e29acb:app/page.tsx:1711 had them, each with the space, or the colon and space, the request goes on after.
  assert.deepEqual(START_SUGGESTIONS, [
    { label: "Explore a topic", draft: "Help me research " },
    { label: "Build something", draft: "Help me build " },
    { label: "Work with a file", draft: "Help me work with this file: " },
  ]);
});

test("a chat suggests a start while it has no turn, is not being read and its message box is empty", () => {
  const turn = { id: "turn-1" }, file = { id: "file-1" };
  assert.equal(suggestsStart([], false, "", []), true, "a new chat");
  assert.equal(suggestsStart([], false, "  \n", []), true, "spaces alone are no draft");
  assert.equal(suggestsStart([turn], false, "", []), false, "a chat with a turn");
  // Opening a chat clears the old turns before the new ones arrive: that gap is not an empty chat (audit 2026-10-21).
  assert.equal(suggestsStart([], true, "", []), false, "a chat whose messages are being read");
  assert.equal(suggestsStart([], false, "Help me research ", []), false, "the box holds what a suggestion wrote");
  assert.equal(suggestsStart([], false, "x", []), false, "the user typed");
  assert.equal(suggestsStart([], false, "", [file]), false, "a file waits in the box");
});

test("the page draws the suggestions under the message box, with the greeting above it and the recent work below", () => {
  // app/page.tsx has no component harness here, so its wiring is pinned at the source.
  const page = read("app/page.tsx");
  const drawn = "{suggestsStart(visibleTurns, loadingChat, draft, pending) && <StartSuggestions disabled={routingBusy} onPick={setDraft} input={inputRef} />}";
  assert.equal(page.split(drawn).length - 1, 1, "drawn once, by the rule, filling the draft of the box that is on screen");
  // The rule is given what the greeting and the recent work are drawn by: the visible turns and the page's loadingChat.
  assert.match(page, /const draft = composers\[composerKey\]\?\.text \?\? "";\s*const pending = composers\[composerKey\]\?\.attachments \?\? NO_ATTACHMENTS;/);
  assert.match(page, /<textarea ref=\{inputRef\} className="sp-input"/, "the cursor goes to the message box");
  // Their place: inside the message box's group, after the box and its hint, before the recent work. The greeting
  // and the model setup of the redesign stay above the box.
  const parts = ['<div className="sp-composer-wrap">', "<ChatStart ", '<div className="sp-composer">', '<div className="sp-composer-meta">', drawn,
    "<ResumeWork "];
  const order = parts.map(part => page.indexOf(part));
  assert.ok(order.every(at => at > 0), "every part of an empty chat is on the page");
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // They are held while a request is being routed, as before. The page's conversationLoading, which held them too,
  // cannot be true where they are drawn: a chat is read only by its id, and such a chat without turns is loadingChat.
  assert.match(page, /const routingBusy = routingChecking \|\| routingProposal !== null;/);
});

test("a suggestion is a button that fills the box and puts the cursor there, named for a screen reader, without a tooltip", () => {
  const component = read("app/StartSuggestions.tsx");
  assert.match(component, /<div className="sp-start-suggestions" role="group" aria-label="Start a conversation">/);
  assert.match(component, /START_SUGGESTIONS\.map\(\(\{ label, draft \}\) => <button key=\{label\} type="button" disabled=\{disabled\}/);
  assert.match(component, /onClick=\{\(\) => \{ onPick\(draft\); input\.current\?\.focus\(\); \}\}>\{label\}<\/button>\)/);
  assert.doesNotMatch(component, /\btitle=/, "the interface has no tooltips");
  // One row that wraps where the window is narrow; a finger gets the 44 px the other controls have.
  const sheet = read("app/focusedChat.css");
  assert.match(sheet, /\n\.sp-start-suggestions \{ display: flex;[^}]* flex-wrap: wrap;[^}]*\}/);
  assert.match(sheet, /@media\(pointer:coarse\) \{[^}]*\.sp-start-suggestions button[^}]*\{ min-height: 44px; \}/);
  assert.match(read("app/layout.tsx"), /import "\.\/focusedChat\.css";/);
});
