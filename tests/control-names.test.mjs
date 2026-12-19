import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * A sentence of the interface, or one a tool hands a model, sends somebody to a control by its name: a tab, a button,
 * a menu. The redesign of 3.3.0 renamed and moved controls, and sentences went on naming them as they had been
 * ("+3 more in Code & files" beside a tab named Files). The app has no component harness here, so these read the
 * sentence and the control at the source, as tests/settings-section-names.test.mjs does for the sections of Settings.
 */
const read = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
// What a file says, as it is shown: JSX text writes & and > as entities and breaks a sentence over lines.
const said = path => read(path).replaceAll("&amp;", "&").replaceAll("&gt;", ">").replaceAll("&apos;", "'").replace(/\s+/g, " ");

test("the Session panel sends to a tab the task panel has", () => {
  const tabs = Object.fromEntries([...read("app/TaskPanel.tsx").matchAll(/\{ id: "(\w+)", name: "([^"]+)" \}/g)].map(match => [match[1], match[2]]));
  assert.deepEqual(Object.keys(tabs), ["team", "browser", "code"], "the tabs were not read from app/TaskPanel.tsx");
  // The files of a task beyond the twelve the panel lists are in the tab that shows files.
  assert.equal(/\+\{more\} more in ([^<]+)</.exec(said("app/SessionPanel.tsx"))?.[1], tabs.code);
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
});
