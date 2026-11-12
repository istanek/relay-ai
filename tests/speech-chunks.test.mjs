import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SPOKEN, SpeechSourceChangedError, StreamingSpeechChunks, nextSpeechRequest, speakableText, speechChunks } from "../lib/integrations/speechChunks.ts";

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

test("streamed sentences begin before the answer ends, without repeating snapshots or incomplete tails", () => {
  const stream = new StreamingSpeechChunks();
  assert.deepEqual(stream.update("First sen"), []);
  assert.deepEqual(stream.update("First sentence."), ["First sentence."]);
  assert.deepEqual(stream.update("First sentence. Second"), []);
  assert.deepEqual(stream.update("First sentence. Second sentence. Unfinished"), ["Second sentence."]);
  assert.deepEqual(stream.update("First sentence. Second sentence. Unfinished"), []);
  assert.deepEqual(stream.update("First sentence. Second sentence. Unfinished", { done: true }), ["Unfinished"]);
  assert.deepEqual(stream.update("First sentence. Second sentence. Unfinished", { done: true }), []);
});

test("streaming holds incomplete links and drops fenced code, including tokens splitting markup", () => {
  const stream = new StreamingSpeechChunks();
  assert.deepEqual(stream.update("Read this.\n\n``"), ["Read this."]);
  assert.deepEqual(stream.update("Read this.\n\n```sh\nsecret code. More code."), []);
  assert.deepEqual(stream.update("Read this.\n\n```sh\nsecret code. More code.\n```\nSee [the docs."), []);
  const prefix = "Read this.\n\n```sh\nsecret code. More code.\n```\nSee [the docs.](https://example.com/path";
  assert.deepEqual(stream.update(prefix), []);
  assert.deepEqual(stream.update(prefix + "). The end."), ["See the docs..", "The end."]);
  assert.deepEqual(stream.update(prefix + "). The end.", { done: true }), []);
  assert.deepEqual(new StreamingSpeechChunks().update("Useful tail [incomplete](https://example.com", { done: true }), ["Useful tail"]);
});

test("streamed Markdown is stable even with one-character tokens", () => {
  const text = "**Ready.**\n\n~~~js\nignored words.\n~~~\nA [useful link](https://example.com). And a final tail";
  const stream = new StreamingSpeechChunks();
  const chunks = [];
  for (let index = 1; index <= text.length; index += 1) chunks.push(...stream.update(text.slice(0, index)));
  chunks.push(...stream.update(text, { done: true }));
  assert.deepEqual(chunks, ["Ready.", "A useful link.", "And a final tail"]);
});

test("streamed images, nested URL parentheses and longer closing fences never leak markup", () => {
  const text = "Start.\n\n```js\nignored.\n````\nLook ![invisible image](https://example.com/a_(b)). Read [this](https://example.com/a_(b)).";
  const stream = new StreamingSpeechChunks(), chunks = [];
  for (let index = 1; index <= text.length; index += 1) chunks.push(...stream.update(text.slice(0, index)));
  chunks.push(...stream.update(text, { done: true }));
  assert.deepEqual(chunks, ["Start.", "Look .", "Read this."]);
  assert.doesNotMatch(speakableText(text), /ignored|https:|invisible/);
});

test("source replacement invalidates a reading and streaming retains the total character ceiling", () => {
  const stream = new StreamingSpeechChunks();
  stream.update("Original sentence. Obsolete tail");
  assert.throws(() => stream.update("Revised sentence."), SpeechSourceChangedError);
  const long = new StreamingSpeechChunks();
  const sentence = "Many useful words. ";
  let text = "";
  while (text.length < MAX_SPOKEN - 100) { text += sentence; long.update(text); }
  assert.throws(() => long.update(text + "extra words ".repeat(100), { done: true }), /too long/);
});

test("a Czech ordinal date and Czech abbreviations do not end a sentence, even split across tokens", () => {
  // Each of these used to be a sentence end: "Schůzka je 21." was read, then a pause, then "října 2026 v Praze, tj."
  // as a request of its own (audit 2026-10-21).
  const text = "Schůzka je 21. října 2026 v Praze, tj. v sídle firmy Alfa s.r.o. a dále např. v pobočce č. 5. Další věta je tady.";
  assert.deepEqual(speechChunks(text), [text], "a short answer is still one request");
  const stream = new StreamingSpeechChunks(), chunks = [];
  for (let index = 1; index <= text.length; index += 1) chunks.push(...stream.update(text.slice(0, index)));
  chunks.push(...stream.update(text, { done: true }));
  assert.deepEqual(chunks, ["Schůzka je 21. října 2026 v Praze, tj. v sídle firmy Alfa s.r.o. a dále např. v pobočce č. 5.", "Další věta je tady."]);
});

test("a number or 'atd.' at the end of the stream waits for the next word, and a capital after it ends the sentence", () => {
  const stream = new StreamingSpeechChunks();
  assert.deepEqual(stream.update("Výsledek je 42."), [], "'42.' may be an ordinal: the next word decides");
  assert.deepEqual(stream.update("Výsledek je 42. Pak"), ["Výsledek je 42."]);
  assert.deepEqual(stream.update("Výsledek je 42. Pak jablka, hrušky atd."), []);
  assert.deepEqual(stream.update("Výsledek je 42. Pak jablka, hrušky atd. a další"), [], "a lowercase word continues the sentence");
  assert.deepEqual(stream.update("Výsledek je 42. Pak jablka, hrušky atd. a další.", { done: true }), ["Pak jablka, hrušky atd. a další."]);
  // An ordinary sentence end is not held back: a round that ends before a tool call is read straight away.
  assert.deepEqual(new StreamingSpeechChunks().update("Podívám se do souborů."), ["Podívám se do souborů."]);
});

test("queued sentences go out as one request after the first, never past the later piece size", () => {
  const queue = ["První.", "Druhá.", "Třetí."];
  assert.equal(nextSpeechRequest(queue, true), "První.", "the first request stays one sentence");
  assert.equal(nextSpeechRequest(queue), "Druhá. Třetí.");
  assert.deepEqual(queue, []);
  const long = ["x".repeat(300), "y".repeat(100), "z".repeat(100)];
  assert.equal(nextSpeechRequest(long), `${"x".repeat(300)} ${"y".repeat(100)}`);
  assert.deepEqual(long, ["z".repeat(100)]);
  assert.equal(nextSpeechRequest([]), undefined);
});
