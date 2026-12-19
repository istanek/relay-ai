import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Keyboard, screen reader and tooltip rules for the interface. The app has no component harness here, so these pin
 * the wiring at the source; each one is a regression the 2026-10-21 audit found after it had been fixed once.
 */
const app = fileURLToPath(new URL("../app/", import.meta.url));
const read = path => readFileSync(join(app, path), "utf8");
const sources = (dir = app) => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? sources(join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [join(dir, entry.name)] : []);

test("no tooltips anywhere in the interface", () => {
  // The owner asked for none, app-wide, and commit 1813322 removed all 61; fifteen had come back. Whatever a tooltip
  // said that mattered belongs on the page, where it can be read without hovering.
  const found = sources().flatMap(file => [...readFileSync(file, "utf8").matchAll(/\stitle=[{"]/g)].map(() => file.slice(app.length)));
  assert.deepEqual(found, []);
});

test("the page's own dialogs take focus, keep it, close on Escape and give it back", () => {
  // "Delete chat" left focus on the sidebar behind the overlay, Tab walked out of it and Escape did nothing; C even
  // started dictation behind it. app/useDialogFocus.ts does the four things; every page dialog has to use it.
  const hook = read("useDialogFocus.ts");
  for (const part of [/\[data-autofocus\]/, /event\.key === "Escape"/, /event\.key !== "Tab"/, /previous\.focus\(\)/]) assert.match(hook, part);
  for (const file of ["page.tsx", "WorkingFolder.tsx", "DeleteConversationRecovery.tsx"]) {
    const dialogs = [...read(file).matchAll(/<div [^>]*className="sp-modal" role="dialog"[^>]*>/g)].map(match => match[0]);
    assert.ok(dialogs.length > 0, file);
    for (const dialog of dialogs) assert.match(dialog, /ref=\{\w+\} tabIndex=\{-1\}/, `${file}: ${dialog}`);
  }
  assert.equal([...read("page.tsx").matchAll(/useDialogFocus\(/g)].length, 2, "Delete model, Delete chat");
  assert.equal([...read("WorkingFolder.tsx").matchAll(/useDialogFocus\(/g)].length, 1, "Working folder, which has its own module");
});

test("the task editor answers Escape itself, and the browser may not close its dialog under it", () => {
  // The redesign made the editor a native <dialog> and refused its cancel. A browser lets a page refuse a cancel only
  // once, so a second Escape closed the dialog while the editor stayed mounted: the draft was out of reach and New task
  // did nothing (review of the 3.3.0 merge, 2026-12-19). Escape is taken at the key, wherever the focus is, and
  // closedby="none" leaves the closing to the editor.
  const editor = read("TaskEditor.tsx");
  assert.match(editor, /<dialog ref=\{modal\.dialog\}[^>]* closedby="none"/);
  assert.match(editor, /event\.key !== "Escape" [^;]*return;\s*event\.preventDefault\(\);\s*if \(!event\.repeat\) cancel\(\);/);
  assert.match(editor, /window\.addEventListener\("keydown", escape\);/);
  // An Escape that only cancels an input method's composition is not a wish to leave. Windows and Linux report it with
  // the key "Process"; macOS keeps the key "Escape" and says so with isComposing or keyCode 229, and each such press
  // raised "Discard unsaved changes?". The listener leaves it alone: it returns before it prevents the default.
  assert.match(editor, /event\.key !== "Escape" \|\| event\.isComposing \|\| event\.keyCode === 229 \|\|[^;]*return;\s*event\.preventDefault\(\);/);
});

test("Fixer's settings answer Escape themselves, and the browser may not close their dialog under them", () => {
  // The same wiring and the same fault as the task editor's. The redesign gave these settings a "Discard changes?"
  // question behind a cancel that is always refused, so the second Escape closed the dialog while the settings stayed
  // mounted: the draft was out of reach and the Settings button opened nothing until Fixer was started again. Two
  // presses during a save or a folder choice did the same. Escape is taken at the key, an input method keeps its own,
  // and closedby="none" leaves the closing to the settings.
  const settings = read("portable/PortableSettings.tsx");
  assert.match(settings, /<dialog ref=\{dialog\}[^>]* closedby="none"/);
  const skipped = /event\.key !== "Escape" \|\| event\.isComposing \|\| event\.keyCode === 229 \|\|[^;]*return;/.source;
  assert.match(settings, new RegExp(skipped + /\s*event\.preventDefault\(\);\s*if \(!event\.repeat\) answer\(\);/.source));
  assert.match(settings, /window\.addEventListener\("keydown", escape\);/);
  // What the key does is what the dialog's cancel did: Keep editing while the question shows, else Cancel.
  assert.match(settings, /const escape = \(\) => \{ if \(discard\) setDiscard\(null\); else close\(\); \};\s*useDialogEscape\(dialog, escape\);/);
});

test("an approval card announces itself, and replies carry their own language", () => {
  assert.match(read("ToolApproval.tsx"), /<header role="alert"><strong>\{title\}<\/strong>/);
  assert.match(read("portable/PortableApproval.tsx"), /className="pf-approval-heading" role="alert"/);
  // <html lang="en"> is right for the English interface; a Czech reply inside it was read with English pronunciation.
  const responses = read("TurnResponses.tsx");
  const replies = [...responses.matchAll(/<div className=\{?[`"]sp-reply[^>]*>/g)].map(match => match[0]);
  assert.equal(replies.length, 5, "Every answer surface, including the previous version in a Jev revision, has a language attribute.");
  for (const reply of replies) assert.match(reply, /lang=\{replyLanguage\(part\.content\)\}/);
  assert.match(read("page.tsx"), /<p className="sp-said" lang=\{replyLanguage\(turn\.question\)\}>/);
  assert.match(read("portable/page.tsx"), /className="pf-markdown" lang=\{detectLanguage\(/);
});

test("screen-sharing focus outlines follow the theme's accent instead of a fixed light violet", () => {
  // #b6a0ff on the light theme's white is hard to see on exactly the controls under active test.
  assert.doesNotMatch(read("screenShare.css"), /outline: 2px solid #/);
});
