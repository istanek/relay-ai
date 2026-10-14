import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generated, guideForApp, GUIDE_MODULE, GUIDE_SOURCE, notesSource } from "../scripts/bundle-feature-guide.mjs";
import { FEATURE_GUIDE, RELEASE_NOTES } from "../lib/featureGuide.ts";

test("the guide and the release notes in the app are the ones in the repository", () => {
  // docs/ is kept out of the installer by the release audit, so both are bundled as source. Two copies
  // drift: this fails until scripts/bundle-feature-guide.mjs has been re-run after an edit.
  assert.equal(readFileSync(GUIDE_MODULE, "utf8"), generated(readFileSync(GUIDE_SOURCE, "utf8"), readFileSync(notesSource(), "utf8")),
    "docs/FEATURES.md or this version's release notes changed: run `node scripts/bundle-feature-guide.mjs`");
});

test("About carries this version's own notes, so an update can say what changed", () => {
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  assert.ok(notesSource().endsWith(`RELEASE-${version}.md`), "the notes follow the version in package.json");
  assert.ok(RELEASE_NOTES.startsWith(`# Relay AI ${version}\n`), "and they use the current name and version");
  assert.doesNotMatch(RELEASE_NOTES, /\]\((?!https?:\/\/)[^)]+\)/, "no bundled link points at a repository file");
});

test("links that would go nowhere in the app become plain text, and web links survive", () => {
  assert.equal(guideForApp("read the [README](../README.md) first"), "read the README first");
  assert.equal(guideForApp("see [the handoff](TECHNICAL-HANDOFF.md)"), "see the handoff");
  assert.equal(guideForApp("the [release](https://example.com/releases/v1) page"), "the [release](https://example.com/releases/v1) page");
  assert.doesNotMatch(FEATURE_GUIDE, /\]\((?!https?:\/\/)[^)]+\)/, "no bundled link points at a repository file");
});

test("the bundled guide carries the parts a user is looking for", () => {
  for (const heading of ["## The team", "## Approvals: what it asks before doing", "## Known limits"]) {
    assert.ok(FEATURE_GUIDE.includes(heading), heading);
  }
  // The limits are the reason this is worth shipping rather than summarising in a sentence.
  assert.match(FEATURE_GUIDE, /installers are not signed/);
});
