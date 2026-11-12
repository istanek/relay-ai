import test from "node:test";
import assert from "node:assert/strict";
import { researchSentences } from "../lib/review/researchSentences.ts";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

function sentences(text) {
  const ranges = researchSentences(text);
  assert.equal(ranges[0].start, 0);
  assert.equal(ranges.at(-1).end, text.length);
  for (let index = 1; index < ranges.length; index += 1) assert.equal(ranges[index].start, ranges[index - 1].end);
  assert.equal(ranges.map(range => text.slice(range.start, range.end)).join(""), text, "Offsets must preserve the exact original text.");
  return ranges.map(range => text.slice(range.start, range.end).trim());
}

test("mixed Czech opening and straight closing quotes no longer absorb later research sentences", () => {
  const parts = [
    'Dokumentace uvádí „Windows ARM používá CPU".',
    "Vydání v2.4.1 přidává GPU podporu.",
    "Rozsah rozdílu není vysvětlen.",
    "Vyžaduje to ověření na zařízení.",
  ];
  assert.deepEqual(sentences(parts.join(" ")), parts);
});

test("straight and curly double-quote variants preserve the complete quoted material", () => {
  for (const [open, close] of [["„", '"'], ["„", "“"], ["„", "”"], ["“", '"'], ['"', "”"], ['"', "“"], ["«", "»"]]) {
    const first = `The guide states ${open}CPU is supported. GPU is experimental.${close}`;
    assert.deepEqual(sentences(`${first} The release includes an installer.`), [first, "The release includes an installer."], `${open} … ${close}`);
  }
});

test("nested quotations stay with their outer attribution when the outer closing style is mixed", () => {
  const first = 'Dokumentace uvádí „Režim "fast mode" je experimentální. Není součástí instalátoru."';
  assert.deepEqual(sentences(`${first} Další vydání to mění.`), [first, "Další vydání to mění."]);
});

test("a lowercase speech attribution remains attached after a mixed closing quote", () => {
  const first = '„GPU není podporováno." uvádí dokumentace.';
  assert.deepEqual(sentences(`${first} Vydání přidává podporu.`), [first, "Vydání přidává podporu."]);
  const english = '“GPU is unsupported." she said.';
  assert.deepEqual(sentences(`${english} The release differs.`), [english, "The release differs."]);
});

test("a named speech attribution remains attached after quoted sentence punctuation", () => {
  for (const first of ['“GPU is experimental." Alice said.', '„GPU je experimentální." Microsoft uvedl.', '“CPU is supported.” The guide states.']) {
    assert.deepEqual(sentences(`${first} The release differs.`), [first, "The release differs."]);
  }
});

test("comma attribution after quoted punctuation remains one complete sentence", () => {
  const first = 'The guide states „CPU is supported.", but it does not discuss GPU support.';
  assert.deepEqual(sentences(`${first} The release adds GPU support.`), [first, "The release adds GPU support."]);
});

test("sentence-final Markdown emphasis stays with its sentence", () => {
  for (const [open, close] of [["**", "**"], ["_", "_"], ["~~", "~~"], ["**_", "_**"]]) {
    const first = `${open}CPU is supported.${close}`;
    assert.deepEqual(sentences(`${first} GPU is experimental.`), [first, "GPU is experimental."], `${open} … ${close}`);
  }
});

test("mixed quote endings and adjacent Markdown emphasis preserve complete spans", () => {
  for (const first of ['**Dokumentace uvádí „Pouze CPU."**', 'Dokumentace uvádí „**Pouze CPU.**"', '**„Pouze CPU".**']) {
    assert.deepEqual(sentences(`${first} GPU je experimentální.`), [first, "GPU je experimentální."]);
  }
  assert.deepEqual(sentences('„CPU is supported." **GPU is experimental.**'), ['„CPU is supported."', '**GPU is experimental.**']);
});

test("asterisks without a Markdown opener do not turn filename globs into sentence endings", () => {
  const first = "The pattern assets.* matches several files.";
  assert.deepEqual(sentences(`${first} The output is unchanged.`), [first, "The output is unchanged."]);
});

test("previously closed emphasis cannot license a later glob as a sentence-ending delimiter", () => {
  for (const first of [
    "**A** uses assets.* to match every file.",
    "*A* uses assets.* to match every file.",
    "~~Earlier~~ notes say match assets.~~ for the suffix.",
    "__Earlier__ notes say match assets.__ for the suffix.",
  ]) assert.deepEqual(sentences(`${first} Another sentence.`), [first, "Another sentence."]);
});

test("emphasis requires the exact unmatched delimiter run instead of a prefix of another run", () => {
  for (const first of [
    "**The pattern assets.* matches every file.**",
    "***The pattern assets.** matches every file.***",
    "__The pattern assets._ matches every file.__",
  ]) assert.deepEqual(sentences(`${first} Another sentence.`), [first, "Another sentence."]);
  assert.deepEqual(sentences("**A** and *new statement.* Another sentence."), ["**A** and *new statement.*", "Another sentence."]);
});

test("version numbers, Czech numeric and written dates, initials and abbreviations retain their boundaries", () => {
  const first = "Dr. Smith popsal např. verzi v2.4.1 dne 23. 9. 2026 jako preview.";
  const second = "12. října 2026 vydali opravu.";
  assert.deepEqual(sentences(`${first} ${second} GPU je experimentální.`), [first, second, "GPU je experimentální."]);
});

test("quoted parentheses cannot corrupt the surrounding bracket depth", () => {
  const first = 'The guide (which says „CPU (preview) only") documents the build.';
  assert.deepEqual(sentences(`${first} The installer differs.`), [first, "The installer differs."]);
});

test("unclosed quotations conservatively retain the remaining text together", () => {
  const text = 'The guide states „This is a preview. GPU support is not established. Another sentence follows.';
  assert.deepEqual(sentences(text), [text]);
});

test("span offsets remain exact across Unicode surrogate pairs, multiple spaces and newlines", () => {
  const text = '🧪 Dokumentace uvádí „CPU."**  \nGPU je experimentální.\tVerze v2.4.1 je preview.';
  assert.deepEqual(sentences(text), ['🧪 Dokumentace uvádí „CPU."**  \nGPU je experimentální.', "Verze v2.4.1 je preview."],
    "An unmatched emphasis marker must not be consumed as a sentence closer.");
});

test("citation preparation keeps inline code protected while splitting mixed-quote prose", () => {
  const url = "https://example.com/guide";
  const first = 'Dokumentace uvádí „GPU je preview".';
  const second = 'Příkaz `echo "not a sentence. still code"` zapisuje `C:\\models\\v2.4.1\\config.json`.';
  const third = "Výsledek zůstává nejistý.";
  const paragraph = `${first} ${second} ${third}`;
  const result = prepareResearchChecks(`${paragraph} [Source](${url})`, [{
    id: "guide", tool: "fetch_page", state: "done", requested_action: JSON.stringify({ url }), action_excerpted: false,
    result: JSON.stringify({ url, title: "Guide", text: paragraph }), excerpted: false,
  }]);
  assert.deepEqual(result.checks.map(check => check.claim), [first,
    'Příkaz echo "not a sentence. still code" zapisuje C:\\models\\v2.4.1\\config.json.', third]);
  assert.equal(result.unlinkedClaims, 0);
  assert.equal(result.omittedClaims, 0);
  for (const check of result.checks) assert.equal(check.sources[0].url, url);
});
