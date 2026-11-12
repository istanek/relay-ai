import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ATTACHMENT_ACCEPT, TEXT_EXTENSIONS } from "../lib/prompt/attachmentTypes.ts";
import { extract } from "../lib/prompt/extract.ts";

/** Every extension the picker offers, without the leading dot. */
const offered = new Set(ATTACHMENT_ACCEPT.split(",").filter(entry => entry.startsWith(".")).map(entry => entry.slice(1)));

test("the file picker offers everything the reader can read", async () => {
  // Reported: clicking + in the composer showed only a handful of types, and attaching a web page or a source file
  // meant switching the dialog to "All files" first. The reader took .html, .ts, .py, .css, .toml and nine more all
  // along; the two lists had simply drifted.
  for (const extension of TEXT_EXTENSIONS) assert.ok(offered.has(extension), `.${extension} is readable but not offered`);
  for (const extension of ["pdf", "docx"]) assert.ok(offered.has(extension), `.${extension} is readable but not offered`);
  // And the wildcards, so a file the dialog cannot classify by name is still offered when the system knows its type.
  assert.ok(ATTACHMENT_ACCEPT.includes("image/*"));
  assert.ok(ATTACHMENT_ACCEPT.includes("text/*"));
});

test("a type the picker offers is one the reader actually accepts", async () => {
  // The guarantee has to hold in the other direction too, or the dialog would offer files that fail on upload.
  for (const extension of offered) {
    if (extension === "pdf" || extension === "docx") continue; // Binary formats with their own readers; covered elsewhere.
    const [attachment] = await extract(`sample.${extension}`, "", Buffer.from("hello", "utf8"));
    assert.equal(attachment.kind, "document", `.${extension} is offered but not read as a document`);
    assert.equal(attachment.text, "hello");
  }
});

test("the reader's list is the shared one, not a copy", () => {
  // A second literal list in lib/prompt/extract.ts is how this drifted the first time.
  const source = readFileSync(new URL("../lib/prompt/extract.ts", import.meta.url), "utf8");
  assert.match(source, /ATTACHMENT_TEXT_EXTENSIONS/, "extract.ts reads the shared list");
  assert.doesNotMatch(source, /"txt",\s*"md",\s*"markdown"/, "and does not keep its own copy of it");
});
