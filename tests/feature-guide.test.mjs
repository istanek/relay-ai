import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generated, guideForApp, GUIDE_MODULE, GUIDE_SOURCE, lf, notesSource } from "../scripts/bundle-feature-guide.mjs";
import { FEATURE_GUIDE, RELEASE_NOTES } from "../lib/client/featureGuide.ts";

test("the guide and the release notes in the app are the ones in the repository", () => {
  // docs/ is kept out of the installer by the release audit, so both are bundled as source. Two copies
  // drift: this fails until scripts/bundle-feature-guide.mjs has been re-run after an edit.
  // The module's own line endings are the checkout's too (CRLF under core.autocrlf), so they are not a drift.
  assert.equal(lf(readFileSync(GUIDE_MODULE, "utf8")), generated(readFileSync(GUIDE_SOURCE, "utf8"), readFileSync(notesSource(), "utf8")),
    "docs/FEATURES.md or this version's release notes changed: run `node scripts/bundle-feature-guide.mjs`");
});

test("the bundle is the same whichever line endings the checkout gave the documents", () => {
  // A clean clone of v2.1.0 failed the test above on unchanged code: the bundle had been made from a CRLF
  // FEATURES.md and LF notes, and every other checkout differed in one of the two (audit 2026-10-21, item 2).
  const markdown = "# Guide\n\nSee [the notes](RELEASE.md).\n";
  const notes = "# Relay AI 9.9.9\n\n- one\n";
  const crlf = text => text.replace(/\n/g, "\r\n");
  const expected = generated(markdown, notes);
  for (const [guide, release] of [[crlf(markdown), notes], [markdown, crlf(notes)], [crlf(markdown), crlf(notes)]]) {
    assert.equal(generated(guide, release), expected);
  }
  assert.doesNotMatch(expected, /\\r/, "no carriage return reaches the bundled strings");
  assert.doesNotMatch(FEATURE_GUIDE + RELEASE_NOTES, /\r/, "the committed bundle was made from normalised text");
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

test("the controls the guide sends you to exist", () => {
  // The guide is Settings → About and what a bot reads when asked "how do I…". It sent people to "Settings → Agent →
  // Coding approvals", "Share Chrome tab", "Connect current tab", "Use pairing code" and a chat menu, none of which
  // existed - most confusing in the Chrome flow, which was still changing (audit 2026-10-21).
  for (const stale of ["Coding approvals", "Share Chrome tab", "Connect current tab", "Use pairing code", "chat menu", "switching back to Ask is in settings", "Manual connection remains available"]) {
    assert.ok(!FEATURE_GUIDE.includes(stale), stale);
  }
  const source = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), guide = FEATURE_GUIDE.replace(/\s+/g, " ");
  assert.ok(guide.includes("**Settings → Agent → Approvals**"));
  assert.match(source("app/AgentSettings.tsx"), /<span>Approvals<\/span><select aria-label="Approvals"/);
  assert.match(source("app/ApprovalMode.tsx"), />Approvals: \{mode === "auto" \? "auto" : "ask"\}</);
  for (const label of ["Pair Chrome browser", "Pair another browser"]) {
    assert.ok(guide.includes(`**${label}**`) || guide.includes(`→ ${label}**`), label);
    assert.ok(source("app/ScreenShare.tsx").includes(`"${label}"`), label);
  }
  for (const label of ["Pair browser", "Forget pairing", "Connect the active tab when I ask Relay to read a page"]) {
    assert.ok(guide.includes(`**${label}**`), label);
    assert.ok(source("extensions/relay-tab/popup.html").includes(label), label);
  }
  // Chat options now hold export at all widths, with the destination visible.
  assert.ok(guide.includes("**Chat options → Export chat to Obsidian**"));
  assert.ok(source("app/ChatStart.tsx").includes('label="Export chat to Obsidian"'));
  for (const label of ["Change approvals for all agents…", "Switch to Auto…", "Approve and enable Auto for all"]) {
    assert.ok(guide.includes(`**${label}**`), label);
    assert.ok(source("app/ToolApproval.tsx").includes(label), label);
  }
  assert.ok(guide.includes("**Approvals: auto** inside the message box to switch back to Ask"));
});

test("the bundled guide carries the parts a user is looking for", () => {
  for (const heading of ["## The team", "## Approvals: what it asks before doing", "## Known limits"]) {
    assert.ok(FEATURE_GUIDE.includes(heading), heading);
  }
  // The limits are the reason this is worth shipping rather than summarising in a sentence.
  assert.match(FEATURE_GUIDE, /installers are not signed/);
});
