import test from "node:test";
import assert from "node:assert/strict";
import { speakableText, speechChunks } from "../lib/speechChunks.ts";

test("markdown is read as words, not as punctuation", () => {
  const spoken = speakableText([
    "## Heading",
    "",
    "A **bold** claim with `inline code` and a [link](https://example.com/page).",
    "",
    "```bash",
    "rm -rf everything",
    "```",
    "",
    "- first item",
    "- second item",
    "",
    "> quoted line",
    "",
    "![screenshot](shot.png)",
  ].join("\n"));
  assert.match(spoken, /^Heading/);
  assert.match(spoken, /A bold claim with inline code and a link\./);
  assert.doesNotMatch(spoken, /rm -rf/, "A fenced command is not read out loud");
  assert.doesNotMatch(spoken, /[`*#>]|https:|shot\.png/);
  assert.match(spoken, /first item\nsecond item/);
  assert.match(spoken, /quoted line/);
});

test("a fence left open by a stopped run does not leak its contents", () => {
  assert.equal(speakableText("Here it is:\n\n```\nnpm install\nnpm run"), "Here it is:");
});

test("the first piece is short so the first sound comes quickly, and later pieces are longer", () => {
  const sentence = "This sentence stands in for an ordinary line of an answer. ";
  const pieces = speechChunks(sentence.repeat(20));
  assert.ok(pieces.length > 1, "A long answer is read in pieces");
  assert.ok(pieces[0].length <= 160, `the first piece is ${pieces[0].length} characters`);
  assert.ok(pieces[1].length > pieces[0].length, "later pieces are allowed to be longer");
  for (const piece of pieces) assert.ok(piece.length <= 700, "no piece exceeds the hard cap");
  assert.equal(pieces.join(" ").replace(/\s+/g, " ").trim(), sentence.repeat(20).replace(/\s+/g, " ").trim(), "every word is read once");
});

test("pieces break at sentence ends, and a sentence longer than the cap breaks at a comma", () => {
  const pieces = speechChunks("First. Second. Third.");
  assert.deepEqual(pieces, ["First. Second. Third."], "a short answer is one request");
  const long = speechChunks(`${"word ".repeat(200)}, and the rest follows.`);
  assert.ok(long.length > 1);
  assert.ok(long[0].endsWith(",") || long[0].endsWith("word"), `broke at ${JSON.stringify(long[0].slice(-20))}`);
});

test("an answer with nothing to say asks for no audio", () => {
  assert.deepEqual(speechChunks("```\nonly code\n```"), []);
  assert.deepEqual(speechChunks("   \n\n  "), []);
});
