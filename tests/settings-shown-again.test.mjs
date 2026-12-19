import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { followRead } from "../lib/client/settingsDraft.ts";

/**
 * The redesign of 3.3.0 keeps a visited section of Settings mounted behind the others, so that what was typed into it
 * stays. On main a section was mounted again each time it was opened and read its data then; kept mounted, Google
 * Workspace, Voice, Obsidian and parts of Local models read once for as long as Settings stayed open (owner,
 * 2026-12-19: "if it is a problem, feel free to put it back"). They read again each time they are shown, and a read
 * leaves what the user changed and has not saved.
 */
const source = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a read on return fills what nobody changed and leaves what the user changed", () => {
  // A text field: the Google client ID.
  assert.equal(followRead("", "", "one.apps.googleusercontent.com"), "one.apps.googleusercontent.com", "the first read fills the empty field");
  assert.equal(followRead("one", "one", "two"), "two", "an untouched field takes what is saved now");
  assert.equal(followRead("typed", "one", "one"), "typed", "a typed value stays when nothing else changed");
  assert.equal(followRead("typed", "one", "two"), "typed", "and when what is saved changed under it");
  assert.equal(followRead("", "one", "one"), "", "an emptied field stays empty: emptying it can be the change about to be saved");
  // A choice: the speech model picked in Voice, against the one installed.
  assert.equal(followRead("base", "base", "small"), "small");
  assert.equal(followRead("large-v3-turbo", "base", "base"), "large-v3-turbo", "a model picked and not installed stays picked");
  // The voice provider the select of Voice shows, against the one saved. A select nobody moved takes the provider
  // saved now: left on the one saved before, it was an unsaved change nobody made, and Save settings wrote it back.
  assert.equal(followRead("windows", "windows", "openai"), "openai", "a provider select nobody moved follows the provider saved now");
  assert.equal(followRead("elevenlabs", "windows", "openai"), "elevenlabs", "one the user moved stays where they put it");
  // A whole form, compared by value: Obsidian's folder and its switch.
  const saved = { vault: "C:\\Notes", automaticBackup: false }, found = { vault: "C:\\Notes", automaticBackup: true };
  assert.deepEqual(followRead({ ...saved }, saved, found), found, "a form nobody changed takes what is saved now, though it is another object");
  const typed = { vault: "D:\\Vault", automaticBackup: false };
  assert.equal(followRead(typed, saved, found), typed, "a form with a typed folder stays whole");
  assert.notDeepEqual(followRead(typed, saved, found), found, "and is still an unsaved change against what was found");
});

/**
 * app/useReadWhenShown.ts under the project's React. The harness renders no element, so the root's container needs
 * no DOM: the three things React asks of it and of `window` while committing are given below.
 */
test("a section reads each time it is shown, a read is ended by leaving and by a save, and only a failed read's message is taken down", async () => {
  globalThis.window ??= { HTMLIFrameElement: class {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { createRoot } = await import("react-dom/client");
  const { useReadWhenShown } = await import("../app/useReadWhenShown.ts");
  const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: null,
    addEventListener() {}, removeEventListener() {} };
  const reads = [], page = {};
  const read = signal => new Promise((resolve, reject) => { reads.push({ signal, resolve, reject }); });
  function Section({ active }) {
    const [error, setError] = React.useState("");
    Object.assign(page, { error, setError, saved: useReadWhenShown(active, read, setError) });
    return null;
  }
  const root = createRoot(container);
  const show = active => React.act(async () => { root.render(React.createElement(Section, { active })); });
  const then = work => React.act(async () => { await work(); });

  await show(true);
  assert.equal(reads.length, 1, "shown: one read");
  await then(() => reads[0].resolve());
  await show(false);
  assert.equal(reads.length, 1, "hidden, the section does not read");
  await show(true); await show(true);
  assert.equal(reads.length, 2, "shown again it reads again, once");

  await show(false);
  assert.equal(reads[1].signal.aborted, true, "leaving the section ends the read under way");
  await then(() => reads[1].reject(new Error("late")));
  assert.equal(page.error, "", "and what it answers after that is not shown");

  await show(true);
  await then(() => reads[2].reject(new Error("Could not be loaded.")));
  assert.equal(page.error, "Could not be loaded.", "a read that fails says so");
  await show(false);
  assert.equal(page.error, "Could not be loaded.");
  await show(true);
  assert.equal(reads.length, 4, "the failed read is made again on return");
  assert.equal(page.error, "", "and its message is taken down when the next read starts");
  await then(() => reads[3].resolve());

  // Save all saves a hidden section and, when that fails, shows the section so that the reason is read.
  await show(false);
  await then(() => page.setError("Finish or stop active agents before changing Google account access."));
  await show(true);
  assert.equal(page.error, "Finish or stop active agents before changing Google account access.", "the message of a save stays when the read starts");
  await then(() => reads[4].resolve());
  assert.equal(page.error, "Finish or stop active agents before changing Google account access.", "and when it answers");

  await show(false); await show(true);
  await then(() => reads[5].reject(new Error("Could not be loaded.")));
  await then(() => page.setError("Choose an existing folder."));
  await show(false); await show(true);
  assert.equal(page.error, "Choose an existing folder.", "a save's message that replaced a failed read's is not taken down either");

  assert.equal(reads.at(-1).signal.aborted, false);
  await then(() => page.saved());
  assert.equal(reads.at(-1).signal.aborted, true, "a save of the section's own ends the read under way");

  await show(false); await show(true);
  await React.act(async () => { root.unmount(); });
  assert.equal(reads.at(-1).signal.aborted, true, "closing Settings ends it too");
  assert.equal(reads.length, 8);
});

test("Google Workspace reads its accounts each time it is shown, and the read leaves a typed client ID and a save's message", () => {
  const accounts = source("app/AccountsSettings.tsx");
  assert.match(accounts, /const readShown = useCallback\(\(signal: AbortSignal\) => refresh\(signal, true\), \[refresh\]\);\s*useReadWhenShown\(active, readShown, setError\);/);
  assert.doesNotMatch(accounts, /if \(!active \|\| loaded\) return;/, "not only until a read has succeeded");
  // Every read that is applied, the sign-in poll's too, moves the client ID field by the rule.
  assert.match(accounts, /setData\(value\); setClient\(field => \(\{ text: followRead\(field\.text, field\.saved, saved\), saved \}\)\);/);
  // The saved value the field is compared with moves with the field's own save as well: a client ID saved here is not
  // a typed one afterwards, so one saved elsewhere later is followed and is no unsaved change of this section.
  assert.match(accounts, /if \(body\.action === "save-client"\) setClient\(\{ text: result\.configuration\.clientId, saved: result\.configuration\.clientId \}\);/);
  assert.match(accounts, /if \(signal\.aborted \|\| version !== mutationVersion\.current\) return;/, "a read asked before a save answered is dropped");
  assert.match(accounts, /if \(!keepMessage\) setError\(""\);/, "the read on return does not take down a message when it answers");
  // An access selection survives a read because the card keeps it against what is saved (app/AccountsSettings.tsx AccountCard).
  assert.match(accounts, /setAccess\(current => \{ if \(JSON\.stringify\(current\) !== previous\) return current;/);
});

test("Voice reads each time it is shown, keeps the model picked and a voice being edited, and a save ends the read", () => {
  const voice = source("app/SpeechSettings.tsx");
  assert.match(voice, /const readVisit = useCallback\(\(signal: AbortSignal\) => read\(signal, true\), \[read\]\);\s*const endVisitRead = useReadWhenShown\(active, readVisit, setError\);/);
  assert.doesNotMatch(voice, /if \(!active \|\| !unread\) return;/, "not only until a read has succeeded");
  // After the first read, a read of a visit moves the picked speech model and the voice draft only while nobody changed them.
  assert.match(voice, /setChosen\(current => followRead\(current, installed, next\.installed\?\.model \?\? "base"\)\);/);
  // The voice nobody is editing is filled for the provider the rule gives: the saved one, or the one the user moved the select to.
  assert.match(voice, /const installed = before\.status\.installed\?\.model \?\? "base", provider = before\.status\.voice\.provider;/);
  assert.match(voice, /if \(!before\.voiceEdited\) setDraft\(current => current && providerVoice\(next, followRead\(current\.provider, provider, next\.voice\.provider\)\)\);/);
  assert.doesNotMatch(voice, /providerVoice\(next, current\.provider\)/, "not for whatever the select shows: the saved provider can change elsewhere");
  assert.match(voice, /useLayoutEffect\(\(\) => \{ shown\.current = \{ status, voiceEdited \}; \}\);/, "what the page shows is known to a read that answers later");
  // The poll of an install still shows each of its answers as they are.
  assert.match(voice, /if \(next\.installed\?\.model\) setChosen\(next\.installed\.model\);\s*setDraft\(current => current \?\? next\.voice\);/);
  // Both ways the section saves end a read of the visit that is still under way: its answer is older than the save.
  assert.match(voice, /if \(!response\.ok\) throw new Error\(next\.error \|\| "That did not work\."\);\s*endVisitRead\(\); setStatus\(next\);/);
  assert.match(voice, /reportSettingsStep\(next\);\s*endVisitRead\(\); setStatus\(next\); setDraft\(next\.voice\);/);
});

test("Obsidian reads each time it is shown, fills only a form nobody changed, and a save ends the read", () => {
  const obsidian = source("app/ObsidianSettings.tsx");
  assert.match(obsidian, /const endRead = useReadWhenShown\(active, read, setError\);/);
  assert.doesNotMatch(obsidian, /if \(!active \|\| loaded\) return;/, "not only until a read has succeeded");
  // The form and the saved values it was filled from change together, by the rule, when a read answers.
  assert.match(obsidian, /setForm\(current => \(\{ shown: current\.saved \? followRead\(current\.shown, current\.saved, found\) : found, saved: found \}\)\);/);
  // The line that changes by itself, with every finished task, is set by every read.
  assert.match(obsidian, /setBackupStatus\(data\.backupStatus\); setCanBrowse\(data\.canBrowse\);\s*\}, \[\]\);/);
  assert.match(obsidian, /endRead\(\); setForm\(\{ shown: saved, saved \}\);/, "a save ends a read asked before it");
  assert.match(obsidian, /Boolean\(form\.saved && JSON\.stringify\(form\.shown\) !== JSON\.stringify\(form\.saved\)\)/, "the unsaved change is the form against what is saved");
});

test("Local models reads the measured speed and the engine line each time it is shown, and the startup preference until a read succeeded", () => {
  const page = source("app/LocalModelsPage.tsx"), library = source("app/ModelLibrary.tsx");
  // The window facts already did (14c70d37); they are what the three below follow.
  assert.match(page, /\}, \[serverKey, factsRevision, active\]\);/);
  // The speed is measured from runs, which go on while Settings is open. It is kept with its model, so the line stays
  // while the same model's speed is read again and is not shown for another model.
  assert.match(page, /if \(!active \|\| !servingModel\) return;/);
  assert.match(page, /setMeasured\(\{ model: servingModel, speed: data\.speed \?\? null \}\)/);
  assert.match(page, /\}, \[servingModel, active\]\);\s*const speed = measured && measured\.model === servingModel \? measured\.speed : undefined;/);
  // Only its own switch changes the startup preference: read until one read has succeeded, and no further.
  assert.match(page, /const startupUnread = autoRestore === null;\s*useEffect\(\(\) => \{\s*if \(!active \|\| !startupUnread\) return;/);
  assert.match(page, /\}, \[active, startupUnread\]\);/);
  assert.match(page, /useEffect\(\(\) => \(\) => startupRequest\.current\?\.abort\(\), \[\]\);/, "a save of the switch is not ended by a look at another section");
  // The engine line is told when the section is shown, and only the read Check again asked for goes to GitHub at once.
  assert.match(page, /<ModelLibrary view=\{current\} shown=\{active\} /);
  assert.match(library, /<EngineBuild busy=\{disabled \|\| busy \|\| active\} phase=\{install\?\.phase\} shown=\{shown\}/);
  assert.match(library, /useEffect\(\(\) => \{\s*if \(!shown\) return;\s*const controller = new AbortController\(\);/);
  assert.match(library, /runtime=1\$\{asked > answered\.current \? "&fresh=1" : ""\}/);
  assert.match(library, /if \(!controller\.signal\.aborted\) \{ answered\.current = asked; setChecking\(false\); \}/);
  assert.match(library, /\}, \[phase, asked, shown\]\);/);
  // Left as the redesign has them: the recommendations read when Get models first opens, when the window changes and
  // on their own Refresh button, and a read empties the list while it runs. A plain read is not all from caches: the
  // Hugging Face manifests are (five minutes, lib/models/modelRecommendations.ts), but the hardware is probed again
  // after 15 seconds and free memory and free disk are read each time (lib/models/modelHardware.ts), and the fit is
  // worked out from them. So on main a return showed "RAM available", "disk free" and each model's fit as they were
  // then; here they are as old as the last of those three reads. Review download checks the fit and the disk again
  // (app/ModelFitCheck.tsx) before anything downloads.
  assert.match(source("app/ModelRecommendations.tsx"), /\}, \[refresh, windowEpoch\]\);/);
});
