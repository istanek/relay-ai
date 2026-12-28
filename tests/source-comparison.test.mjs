import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareSources } from "../lib/review/sourceComparison.ts";

const digest = text => createHash("sha256").update(text).digest("hex");
const response = files => async () => JSON.stringify({ files });
const signal = new AbortController().signal;
const compare = (reference, actual, layout, path = "profile.json", read = () => actual) =>
  compareSources({}, "source snapshot", new Map([[path, digest(actual)]]), response([{ path, content: reference, layout }]), signal, read);

test("only the blind review can opt into layout flexibility, with exact text as the default", async () => {
  const pretty = '{\n  "title": "North  Star"\n}', compact = '{"title":"North  Star"}';
  assert.equal(await compare(pretty, compact), "disagreed");
  assert.equal(await compare(pretty, compact, "text"), "disagreed");
  assert.equal(await compare(pretty, compact, "json"), "equivalent");
  assert.equal(await compare(pretty, compact, "json", "quote.md"), "unavailable");
  assert.equal(await compare(pretty, compact, "ignore"), "unavailable");
  assert.equal(await compare(pretty, compact, "json", "profile.json", () => pretty), "unavailable", "a changed delivery needs new verification");
  assert.equal(await compare(pretty, pretty, "json", "profile.json", () => assert.fail("no second read needed")), "agreed");
});

test("JSON spacing never hides a changed token, extra key, missing value, different order or invalid syntax", async () => {
  for (const [left, right] of [
    ['{ "v": "a b" }', '{"v":"ab"}'],
    [String.raw`{"v":"a\" b"}`, String.raw`{"v":"a\"b"}`],
    ['{"n":9007199254740992}', '{"n":9007199254740993}'],
    ['{"n":42}', '{"n":0,"n":42}'],
    ['{"v":true}', '{"v":"true"}'],
    ['["first","last"]', '["last","first"]'],
    ['[1,2,3]', '[1,2]'],
  ]) assert.equal(await compare(left, right, "json"), "disagreed");
  assert.equal(await compare("[12]", "[1 2]", "json"), "unavailable");
  assert.equal(await compare("[1 2]", "[12]", "json"), "unavailable");
});

test("line comparison preserves indentation, blank lines, order and all non-terminator text", async () => {
  const expected = "alpha\n beta\ngamma";
  assert.equal(await compare(expected, "alpha\r\n beta\r\ngamma\r\n", "lines", "note.txt"), "equivalent");
  assert.equal(await compare(expected, "alpha\r\n beta\r\ngamma", "text", "note.txt"), "disagreed");
  for (const actual of ["alpha\nbeta\ngamma", "alpha\n beta\ngamma\n\n", "alpha\n beta", "alpha\n beta\nextra", "alpha\ngamma\n beta"]) {
    assert.equal(await compare(expected, actual, "lines", "note.txt"), "disagreed");
  }
});

test("layout agreement on one output cannot cover another or allow a second derivation", async () => {
  const scope = {}, source = "Only original information", files = new Map([["a.txt", "a\r\nb"], ["b.txt", "wrong"]]);
  const delivered = () => new Map([...files].map(([name, text]) => [name, digest(text)]));
  let attempts = 0;
  const reviewer = async (_, input) => {
    assert.equal(input, source);
    attempts++;
    return response([{path:"a.txt",content:"a\nb",layout:"lines"},{path:"b.txt",content:"right"}])();
  };
  const check = () => compareSources(scope, source, delivered(), reviewer, signal, path => files.get(path));
  assert.equal(await check(), "disagreed");
  files.set("b.txt", "right");
  assert.equal(await check(), "equivalent");
  files.set("c.txt", "new");
  assert.equal(await check(), "unavailable");
  assert.equal(attempts, 1);
});
