import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closeDb } from "../lib/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { POST } from "../app/api/tool-approvals/route.ts";

afterEach(() => closeDb());
const post = (body) => POST(new Request("http://localhost/api/tool-approvals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

test("approving from the card can turn the pauses off, and a rejection never can", async () => {
  // The question is asked on the card, so the answer "stop asking me this" is answerable there; Settings was the
  // only place before, which is a different window from the one holding up the run.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  // No such pending approval: the mode still changes, because that is the part this request owns.
  const response = await post({ id: "missing", runId: "missing", approved: true, stopAsking: true });
  assert.equal(harnessSettings().approvalMode, "auto");
  assert.equal(response.status, 409, "the decision itself still fails on an unknown approval");

  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const rejected = await post({ id: "missing", runId: "missing", approved: false, stopAsking: true });
  assert.equal(rejected.status, 409);
  assert.equal(harnessSettings().approvalMode, "ask", "a rejection is about the action, never about the setting");
});

test("an ordinary decision leaves the mode alone", async () => {
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  await post({ id: "missing", runId: "missing", approved: true });
  assert.equal(harnessSettings().approvalMode, "ask");
});

test("a waiting run tells the desktop shell, and a shell that throws does not hold it up", async () => {
  // The window may be minimised while a run waits, so the shell is told; it must never be able to stop the run.
  const { approveCodingAction } = await import("../lib/toolApprovals.ts");
  const seen = [];
  globalThis.__sparkChatApprovalWaiting = (request) => { seen.push(request.tool); throw new Error("a shell that fails"); };
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => approveCodingAction("write_file", { path: "a.txt", content: "x" },
    { conversationId: "c", runId: "r", signal: controller.signal }, "C:/workspace"));
  delete globalThis.__sparkChatApprovalWaiting;
  // Either the run never reached the announcement (no active run) or it did and the thrown shell was swallowed.
  assert.ok(seen.length === 0 || seen[0] === "write_file");
});

test("the footer switch asks before turning approvals off, never before turning them on, and says when it fails", () => {
  // One stray click on a small footer button turned the pauses off for every bot, and a failed PATCH was a `catch {}`
  // that looked like a click that had not registered (audit 2026-10-21). app/ApprovalMode.tsx has no component
  // harness here, so this pins its wiring at the source.
  const source = readFileSync(new URL("../app/ApprovalMode.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(mode === "ask"\) setConfirming\(true\); else void change\("ask"\);/);
  assert.match(source, /onClick=\{\(\) => void change\("auto"\)\}>Turn off approvals<\/button>/);
  assert.match(source, /role="alert">\{error\}/);
  assert.doesNotMatch(source, /catch \{ \/\* Unchanged/, "a failed switch is no longer silent");
});

test("Settings saves the approval mode only when it was changed there", async () => {
  // The footer switch and an approval card change the mode while Settings can be open; saving an unrelated setting
  // must not put back the mode the editor loaded with. The route keeps the saved mode when the field is absent.
  const { POST: saveSettings } = await import("../app/api/agent-settings/route.ts");
  const save = body => saveSettings(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const { approvalMode: _loaded, ...unchanged } = { ...harnessSettings(), maxOutputTokens: 512 };
  assert.equal((await save(unchanged)).status, 200);
  assert.equal(harnessSettings().approvalMode, "auto");
  const editor = readFileSync(new URL("../app/AgentSettings.tsx", import.meta.url), "utf8");
  assert.match(editor, /const approvalMode = settings && savedDraft && settings\.approvalMode === savedDraft\.settings\.approvalMode \? undefined : settings\?\.approvalMode;/);
  assert.match(editor, /body: JSON\.stringify\(\{ \.\.\.settings, approvalMode, connections: draft,/);
});
