import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { asksForDictation } from "../lib/client/dictationShortcut.ts";

const key = (value, modifiers = {}) => ({ key: value, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });
const chat = { typing: false, composerShown: true, dialogOpen: false };

test("C dictates outside the text box and Ctrl+Shift+M dictates anywhere the composer is on screen", () => {
  assert.equal(asksForDictation(key("c"), chat), true);
  assert.equal(asksForDictation(key("C", { shiftKey: true }), chat), true);
  assert.equal(asksForDictation(key("c"), { ...chat, typing: true }), false, "in the box, c is the letter c");
  assert.equal(asksForDictation(key("M", { ctrlKey: true, shiftKey: true }), { ...chat, typing: true }), true);
  assert.equal(asksForDictation(key("c", { ctrlKey: true }), chat), false, "Ctrl+C is copy");
});

test("neither shortcut opens the microphone behind Settings, Tasks or a dialog, nor swallows the key when disabled", () => {
  // C on a Settings control started a recording with its Recording ring hidden along with the composer, and the words
  // went into a draft nobody could see (audit 2026-10-21).
  for (const place of [{ ...chat, composerShown: false }, { ...chat, dialogOpen: true }, { ...chat, disabled: true }]) {
    assert.equal(asksForDictation(key("c"), place), false, JSON.stringify(place));
    assert.equal(asksForDictation(key("m", { ctrlKey: true, shiftKey: true }), place), false, JSON.stringify(place));
  }
});

test("the dictation button asks where it is before taking the key", () => {
  // app/Dictation.tsx has no component harness here, so this pins its wiring at the source.
  const source = readFileSync(new URL("../app/Dictation.tsx", import.meta.url), "utf8");
  assert.match(source, /asksForDictation\(event, \{ typing, disabled, composerShown: Boolean\(button\.current\?\.getClientRects\(\)\.length\),/);
  assert.match(source, /dialogOpen: Boolean\(document\.querySelector\("dialog\[open\], \[role='dialog'\]"\)\)/);
  assert.doesNotMatch(source, /press F4/, "the comment no longer names the old key");
});
