import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Errors, tool results and notes send somebody to a place in Settings by its name, and a model repeats what a tool
 * told it. The names are the sections app/SettingsNavigation.tsx lists. The redesign of 3.3.0 split "Accounts and MCP"
 * into "Google Workspace" and "MCP servers" and "Jev, X & search" into "Search" and "Answer checks", and renamed
 * "Bots & tasks transfer" to "Import & export"; the texts under lib/ went on naming sections that were gone. Nothing
 * ties a sentence to the navigation but these, which read both at the source.
 */
const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const sources = dir => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? sources(`${dir}/${entry.name}`) : /\.(?:tsx?|js|mjs|cjs)$/.test(entry.name) ? [`${dir}/${entry.name}`] : []);
const labels = [...read("app/SettingsNavigation.tsx").matchAll(/\["[a-z]+", "([^"]+)", "[^"]*"\]/g)].map(match => match[1]);
// Not read:
// - RELEASE_NOTES of the generated lib/client/featureGuide.ts: the notes of a release name the sections that release
//   had (those of 3.2.0 say "Settings → Jev, X & search"). The living guide beside them is read, below;
// - lib/integrations/googleWorkspacePolicy.ts still says "Accounts and MCP" in two errors and in the prompt head's
//   Google sentence. It is a security-sensitive module (AGENTS.md rule 3) and its wording waits for the owner's word:
//   take it out of this list when it follows.
const GUIDE = "lib/client/featureGuide.ts", unread = [GUIDE, "lib/integrations/googleWorkspacePolicy.ts"];
// What the app says, without its comments: a comment may name a control instead ("Settings → Sign in"). JSX text
// writes > and & as entities.
const said = path => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<![:"'`\\])\/\/.*$/gm, "")
  .replaceAll("&gt;", ">").replaceAll("&amp;", "&");
// FEATURE_GUIDE is what Settings > About shows and what a bot reads when asked how to do something. It is read as it is
// shown and not as source: the file holds it as one line of escaped Markdown, where a path is bold and may break over
// two lines, and where the first "//" of an example would end the line for `said`.
const { FEATURE_GUIDE } = await import(`../${GUIDE}`);
const texts = [...["lib", "app", "electron"].flatMap(sources).filter(path => !unread.includes(path)).map(path => ({ path, text: said(path) })),
  { path: `${GUIDE}, FEATURE_GUIDE`, text: FEATURE_GUIDE.replaceAll("**", "").replace(/\s+/g, " ") }];

test("a text that sends somebody to a section of Settings names a section Settings has", () => {
  assert.ok(labels.length > 10 && labels.includes("Connections"), `the sections were not read from app/SettingsNavigation.tsx: ${labels.join(", ")}`);
  // "System Settings > Privacy & Security" is the operating system's, and so is "Settings > Apps > Installed apps",
  // where the guide says Windows lists an exported Fixer.
  const mentions = texts.flatMap(({ path, text }) => [...text.matchAll(/(?<!System )\bSettings (?:>|→|›) (?!Apps > Installed apps)(.{0,40})/g)]
    .map(([whole, place]) => ({ where: `${path}: ${whole}`, place })));
  assert.ok(mentions.length > 20, `only ${mentions.length} texts were found, so the search no longer reads them`);
  const unknown = mentions.filter(({ place }) => !labels.some(label => place.startsWith(label) && !/[a-z]/i.test(place[label.length] ?? "")));
  assert.deepEqual(unknown.map(({ where }) => where), []);
});

test("no text names a section by the name it had before the redesign", () => {
  const retired = ["Accounts and MCP", "Jev, X & search", "Bots & tasks transfer"].filter(name => !labels.includes(name));
  // The navigation itself may keep an old name among a section's search words, so that typing it still finds the section.
  const found = texts.filter(({ path }) => path !== "app/SettingsNavigation.tsx")
    .flatMap(({ path, text }) => retired.filter(name => text.includes(name)).map(name => `${path}: ${name}`));
  assert.deepEqual(found, []);
});
