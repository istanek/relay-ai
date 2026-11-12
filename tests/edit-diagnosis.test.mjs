import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { describeMissingEdit, editWorkspaceFile, writeWorkspaceFile } from "../lib/tools/workspace.ts";
import { tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const temp = () => { const item = tempWorkspace(); cleanups.push(() => item.cleanup()); return item.path; };

const FILE = [
  "function pick(list) {",
  "  const index = randInt(list.length);",
  "  return list[index];",
  "}",
].join("\n");

test("the same text with different indentation is quoted back as the file has it", () => {
  // The observed failure: an agent told only to "read the file again and copy its exact text" re-read
  // a 174 KB file three times in one run and failed identically each time. Nothing said what differed.
  const wrong = "const index = randInt(list.length);\nreturn list[index];";
  const message = describeMissingEdit(wrong, FILE);
  assert.match(message, /same text is at line 2 with different whitespace/);
  assert.match(message, /  const index = randInt\(list\.length\);/, "the file's own text, indentation included");
});

test("a partial match says how far it got and what differs on both sides", () => {
  const wrong = "function pick(list) {\n  const index = randInt(list.size);";
  const message = describeMissingEdit(wrong, FILE);
  assert.match(message, /first 1 line matches at line 1; line 2 differs/);
  assert.match(message, /The file has "  const index = randInt\(list\.length\);"/);
  assert.match(message, /old_text has "  const index = randInt\(list\.size\);"/);
});

test("text that is nowhere in the file says so, instead of asking for another read", () => {
  const message = describeMissingEdit("function shuffle(deck) {\n  return deck;", FILE);
  assert.match(message, /none of it is in the file/);
  assert.match(message, /"function shuffle\(deck\) \{"/);
  assert.match(message, /Check the path/);
});

test("whitespace-only old_text is named for what it is", () => {
  assert.match(describeMissingEdit("   \n\t\n", FILE), /only whitespace/);
});

test("the diagnosis reaches the caller, and an ambiguous match names both lines", () => {
  const root = temp();
  writeWorkspaceFile("pick.js", FILE, root);
  // A single un-indented line can still match as a substring of the indented one, so the failure this
  // diagnoses needs more than one line - which is also when an agent is most likely to lose indentation.
  assert.throws(() => editWorkspaceFile("pick.js", "const index = randInt(list.length);\nreturn list[index];", "return list[0];", root),
    /same text is at line 2 with different whitespace/);

  writeWorkspaceFile("twice.js", "const a = 1;\nconst b = 2;\nconst a = 1;\n", root);
  assert.throws(() => editWorkspaceFile("twice.js", "const a = 1;", "const a = 9;", root),
    /matches more than once, at line 1 and line 3/);

  // An exact match still edits: the diagnosis is for failures, it does not loosen the match itself.
  const done = editWorkspaceFile("pick.js", "  return list[index];", "  return list[0];", root);
  assert.equal(done.replaced, true);
});

test("a long block is quoted up to a bound, so one bad edit cannot flood the context", () => {
  const long = Array.from({ length: 40 }, (_, index) => `    line number ${index} of a long block`).join("\n");
  const message = describeMissingEdit(long.replace(/^ {4}/gm, ""), long);
  assert.match(message, /different whitespace/);
  assert.ok(message.length < 600, `the error stays small: ${message.length} characters`);
  assert.match(message, /…/, "and says it was cut");
});
