// The chat header after the activity overview was removed (the owner's decision, 2026-12-11): for the open chat the
// overview repeated what the Team view and the session panel say. Pinned at the source, as the other interface rules
// are (tests/accessibility.test.mjs): the app has no component harness here.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

test("the header has no activity overview, and nothing of it is left behind", () => {
  assert.equal(existsSync(fileURLToPath(new URL("../app/TeamActivity.tsx", import.meta.url))), false);
  const page = read("app/page.tsx");
  assert.doesNotMatch(page, /TeamActivity\b(?!View)/);
  for (const style of ["app/focusedChat.css", "app/interface.css", "app/spark.css"]) {
    assert.doesNotMatch(read(style), /\.sp-activity-(trigger|popover|row|summary|other|indicator)\b/, style);
  }
  const helpers = read("lib/client/teamActivity.ts");
  for (const gone of ["unreadActivity", "readActivityState", "activityToken", "taskActivitySummary"]) assert.ok(!helpers.includes(gone), gone);
  // The state colours stay: the bot menu shows each bot's state with them.
  assert.match(read("app/focusedChat.css"), /\.sp-activity-attention \{/);
  assert.match(read("app/BotMenu.tsx"), /sp-activity-attention/);
});

test("an action of a teammate that waits for approval has its card in the task's own chat", () => {
  // What the overview said that mattered most: that the task waits for the user. The card says it where the user is.
  const card = read("app/ToolApproval.tsx");
  assert.match(card, /data\.approvals\.find\(item => item\.runId === runId \|\| item\.parentRunId === runId\)/);
  assert.match(read("app/page.tsx"), /\{running && activeId && runId && <ToolApproval key=/);
});
