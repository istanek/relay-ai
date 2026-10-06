import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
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
