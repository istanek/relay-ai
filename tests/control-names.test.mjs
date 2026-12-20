import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A sentence of the interface, or one a tool hands a model, sends somebody to a control by its name: a tab, a button,
 * a menu. The redesign of 3.3.0 renamed and moved controls, and sentences went on naming them as they had been
 * ("+3 more in Code & files" beside a tab named Files). The app has no component harness here, so these read the
 * sentence and the control at the source, as tests/settings-section-names.test.mjs does for the sections of Settings.
 */
const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const sources = dir => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? sources(`${dir}/${entry.name}`) : /\.(?:tsx?|js|mjs|cjs)$/.test(entry.name) ? [`${dir}/${entry.name}`] : []);
// What a file says, as it is shown: JSX text writes & and > as entities and breaks a sentence over lines.
const said = path => read(path).replaceAll("&amp;", "&").replaceAll("&gt;", ">").replaceAll("&apos;", "'").replace(/\s+/g, " ");
// The files that say a rule's words anywhere in the app. The generated guide is not read as source: it holds the guide
// and the notes of a release as escaped Markdown, where a line break is the two characters \n and a path may break over
// two lines. The living guide is read as it is shown, and the notes of a release, which name what that release had, are
// not read: as tests/settings-section-names.test.mjs reads that file.
const GUIDE = "lib/client/featureGuide.ts";
const { FEATURE_GUIDE } = await import(`../${GUIDE}`);
const saying = rule => [...["lib", "app", "electron"].flatMap(sources).filter(path => path !== GUIDE).map(path => ({ path, text: said(path) })),
  { path: `${GUIDE}, FEATURE_GUIDE`, text: FEATURE_GUIDE.replaceAll("**", "").replace(/\s+/g, " ") }]
  .filter(({ text }) => rule.test(text)).map(({ path }) => path);
/** The tabs of the task panel by id, as app/TaskPanel.tsx names them. */
const taskTabs = () => Object.fromEntries([...read("app/TaskPanel.tsx").matchAll(/\{ id: "(\w+)", name: "([^"]+)" \}/g)].map(match => [match[1], match[2]]));
/** The menu beside the message box and its Chrome entry, as app/SourceMenu.tsx names them. */
const chromeEntry = () => [/<SourcePopover label="([^"]+)"/, /<button type="button" aria-label="([^"]+)" onClick=\{\(\) => open\("chrome"\)\}>/]
  .map(part => part.exec(read("app/SourceMenu.tsx"))?.[1]);
/** The same menu's entry that shares a window or a monitor. */
const shareEntry = () => /<button type="button" aria-label="([^"]+)" onClick=\{\(\) => open\("live"\)\}/.exec(read("app/SourceMenu.tsx"))?.[1];

test("the Session panel sends to a tab the task panel has", () => {
  const tabs = taskTabs();
  assert.deepEqual(Object.keys(tabs), ["team", "browser", "code"], "the tabs were not read from app/TaskPanel.tsx");
  // The files of a task beyond the twelve the panel lists are in the tab that shows files. The line stands under the
  // panel's own heading "Files", so it says that it means the tab.
  assert.equal(/\+\{more\} more in the ([^<]+) tab</.exec(said("app/SessionPanel.tsx"))?.[1], tabs.code);
});

test("Settings names the switch over unattended work by the buttons the Tasks panel has", () => {
  // Settings > Agent > Advanced settings, under the hourly limit: where the brakes themselves are.
  const sentence = /([A-Z][a-z ]+) and ([A-Z][a-z ]+) are in the Tasks panel\./.exec(said("app/UnattendedWorkSettings.tsx"));
  assert.ok(sentence, "the sentence was not found in app/UnattendedWorkSettings.tsx");
  const bar = read("app/AutonomyBar.tsx");
  for (const name of sentence.slice(1)) assert.ok(bar.includes(`>${name}</button>`), `app/AutonomyBar.tsx has no button "${name}"`);
  assert.match(read("app/TasksPanel.tsx"), /<h1>Tasks<\/h1>[\s\S]*<AutonomyBar /, "the bar stands in the Tasks panel");
});

test("an approval card says where an allowed command is removed as the Tasks panel has it", () => {
  // The commands a task may run without waiting are listed among the task's details, and a button of its row opens those.
  const row = read("app/TasksPanel.tsx");
  const opens = /aria-expanded=\{expanded\}[^>]*>\s*\{expanded \? "\w+" : "(\w+)"\}<\/button>/.exec(row)?.[1];
  assert.ok(opens, "the button that opens a task's details was not found in app/TasksPanel.tsx");
  const details = row.indexOf('{expanded && <div className="sp-task-details">');
  assert.ok(details > 0 && row.indexOf("<TaskAllowedCommands ") > details, "the allowed commands are among the details that button opens");
  // Both cards that allow a command say it: the schedule card, and "Approve and allow for this task".
  const places = [...said("app/ToolApproval.tsx").matchAll(/remove (?:it|an allowed command) (under [^.<]+)\./g)].map(match => match[1]);
  assert.deepEqual(places, [`under ${opens} on the task in Tasks`, `under ${opens} on the task in Tasks`]);
  // The user is sent to the same place twice more, from a card: by the refusal it shows when the task's list is full,
  // and by the reason it gives when an allowed command waits while the list is on hold. The hold is lifted where the
  // commands are removed.
  assert.ok(said("lib/tools/toolApprovals.ts").includes(`allowed commands; remove one under ${opens} on the task in Tasks.`), "the full list");
  assert.ok(said("lib/tools/untrustedContent.ts").includes(`then lift the hold under ${opens} on the task in Tasks.`), "the hold");
  assert.ok(read("app/TaskAllowedCommands.tsx").includes(">Lift the hold</button>"), "the button that lifts the hold stands among the commands");
});

test("the head's Google sentence names the controls of the account's card", () => {
  // Settings > Google Workspace shows a card for each account: the disclosure that gives a bot its services, and the
  // buttons that save that choice and sign in again. The prompt head tells a model to send its user there by those
  // names; tests/settings-section-names.test.mjs reads the section, and nothing else read the card.
  const card = read("app/AccountsSettings.tsx");
  const access = /<summary>([A-Z][a-z]+ [a-z]+) <span>\{value\.grants\.length/.exec(card)?.[1];
  const save = /onClick=\{\(\) => void saveAccess\(\)\}>([^<]+)<\/button>/.exec(card)?.[1];
  const reconnect = /onClick=\{\(\) => void connect\(access, account\.id, draftRevision\.current\)\}>([^<]+)<\/button>/.exec(card)?.[1];
  assert.ok(access && save && reconnect, `the card's controls were not read from app/AccountsSettings.tsx: ${[access, save, reconnect]}`);
  const sentence = `direct the user to Settings > Google Workspace > ${access}: select the service for this bot and click ${save}. `
    + `${reconnect} only if consent or sign-in needs renewal.`;
  assert.ok(said("lib/integrations/googleWorkspacePolicy.ts").includes(sentence), sentence);
});

test("a decision model that needs a newer engine is sent to the view that updates it", () => {
  // Local models has three views beside each other (app/LocalModelsPage.tsx). The engine line and Update the engine are
  // in the last, Advanced; the message went on saying "Get models > Advanced", a place the redesign of 3.3.0 took apart.
  const views = Object.fromEntries([...read("app/LocalModelsPage.tsx").matchAll(/\["(installed|get|advanced)", "([^"]+)"\]/g)].map(match => [match[1], match[2]]));
  assert.deepEqual(Object.keys(views), ["installed", "get", "advanced"], "the views were not read from app/LocalModelsPage.tsx");
  const library = read("app/ModelLibrary.tsx"), runtime = library.indexOf('<h3 id="sp-lm-runtime-title">Runtime</h3>');
  assert.ok(library.includes(">Update the engine</button>"), "the button that updates the engine");
  // The library draws its views as panels; the last panel opened before the Runtime block is the one that holds it.
  const panel = [...library.slice(0, runtime).matchAll(/<section className="sp-lm-panel"[^>]*hidden=\{view !== "(\w+)"\}/g)].at(-1)?.[1];
  assert.equal(panel, "advanced", "the Runtime block stands in the Advanced view");
  const sentence = `Update the engine in Local models > ${views.advanced}, then run the model again.`;
  assert.ok(said("lib/review/jevLocalServer.ts").includes(sentence), sentence);
  assert.deepEqual(saying(new RegExp(`${views.get} (?:>|→|›) ${views.advanced}`)), [], "no text sends through Get models to Advanced");
});

test("a sentence that asks for Chrome to be paired again names the way to it", async () => {
  // Chrome is an entry of the menu beside the message box, and Pair Chrome browser a button of the dialog the entry opens.
  const way = chromeEntry();
  assert.ok(way.every(Boolean), `the menu and its Chrome entry were not read from app/SourceMenu.tsx: ${way}`);
  assert.ok(read("app/ScreenShare.tsx").includes('"Pair Chrome browser"'), "the button of the Chrome dialog");
  const path = [...way, "Pair Chrome browser"].join(" > ");
  // What a model is told when a page could not be read because the pairing is gone, and the banner the page shows then.
  const { chromeReadFailure, chromeEndBanner } = await import("../lib/integrations/chromeReadEnd.ts");
  for (const [reason, code] of [["not_paired"], ["pairing_unknown"], ["no_contact"], ["sharing_ended", "credential_forgotten"]]) {
    assert.ok(chromeReadFailure(reason, code).includes(path), `${reason}: ${chromeReadFailure(reason, code)}`);
  }
  assert.ok(chromeEndBanner("credential_forgotten").includes(path), chromeEndBanner("credential_forgotten"));
  // Nothing names the button without the menu, as texts did while Chrome was a button of its own beside the message box.
  const bare = new RegExp(`(?<!${way[0]} (?:>|→|›) )${way[1]} (?:>|→|›) Pair Chrome browser`);
  assert.deepEqual(saying(bare), []);
});

test("what the page itself says about Chrome and screen sharing names the menu that holds them", () => {
  // The error line of the message box, shown with no dialog open: a page request that finds no pairing, one Chrome never
  // answered, a pairing code that expired, a pairing that ended, and a shared window that stopped supplying images.
  const [menu, chrome] = chromeEntry(), share = shareEntry(), page = said("app/ScreenShare.tsx");
  assert.ok(menu && chrome && share, `the menu and its entries were not read from app/SourceMenu.tsx: ${[menu, chrome, share]}`);
  for (const sentence of [
    `"Open ${menu} > ${chrome} and choose Pair Chrome browser once.`,
    `: open ${menu} > ${chrome} in Relay and pair the browser again."`,
    `Choose ${menu} > ${chrome} > Pair Chrome browser to get a new code."`,
    `Choose ${menu} > ${chrome} > Pair Chrome browser to try again."`,
    `then choose ${menu} > ${share} again.`,
  ]) assert.ok(page.includes(sentence), sentence);
  // "and choose Pair Chrome browser" follows the menu in the first of them.
  assert.doesNotMatch(page, /\bopen Chrome (?:and choose|in Relay)|(?<!and )\bchoose (?:Pair Chrome browser|Share screen)\b/i, "none names an entry or its button without the menu");
});

test("an error that sends back to the folder's files names the tab that shows them", () => {
  // The files of the working folder were a dialog headed "Workspace"; they are the folder view of the files tab now.
  const { code } = taskTabs();
  assert.ok(code, "the tabs were not read from app/TaskPanel.tsx");
  const places = ["app/api/artifacts/route.ts", "app/api/workspace/route.ts", "app/CodeReview.tsx"].flatMap(path =>
    [...said(path).matchAll(/(?:Reopen (?:the file|this file|it) from|Review its current contents in) (\w+)/g)].map(match => `${path}: ${match[1]}`));
  assert.deepEqual(places, ["app/api/artifacts/route.ts", "app/api/artifacts/route.ts", "app/api/artifacts/route.ts", "app/api/workspace/route.ts",
    "app/CodeReview.tsx"].map(path => `${path}: ${code}`));
});

test("a model that has no screen to look at is told the menu that shares one", () => {
  // view_shared_screen with nothing shared in the chat: Chrome and Share screen are two entries of one menu.
  const [menu, chrome] = chromeEntry(), share = shareEntry();
  assert.ok(menu && chrome && share, `the menu and its entries were not read from app/SourceMenu.tsx: ${[menu, chrome, share]}`);
  const sentence = `Ask the user to open ${menu} > ${chrome} for browser pairing, or ${menu} > ${share} for another app or monitor;`;
  assert.ok(said("lib/integrations/sharedScreen.ts").includes(sentence), sentence);
  // "More options" held Share screen in an earlier interface; no control has that name.
  assert.deepEqual(saying(/\bMore options\b/), []);
});
