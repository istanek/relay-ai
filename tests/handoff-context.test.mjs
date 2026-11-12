import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, finishRun, listAttachments, saveContract, savePlan } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { handoffContext } from "../lib/team/handoffContext.ts";

test("handoff keeps the original objective, durable artifact references and unfinished work without inventing verification", () => {
  const previous = { ...process.env }, temp = tempWorkspace();
  try {
    useProvider("http://127.0.0.1:1/v1");
    const conversation = createConversation("Handoff fixture");
    const earlier = beginRun(conversation.id, temp.path, "test", "fixture");
    const image = addMessage(conversation.id, "tool", JSON.stringify({ path: "images/hero.png", sha256: "a".repeat(64), verified: true }),
      { runId: earlier.run.id, name: "generate_image", detail: "Created images/hero.png" });
    finishRun(earlier.run.id, "completed"); earlier.dispose();
    const foreign = beginRun(conversation.id, join(temp.path, "other-workspace"), "test", "fixture");
    addMessage(conversation.id, "tool", JSON.stringify({ path: "other.html", sha256: "b".repeat(64), verified: true }), { runId: foreign.run.id, name: "write_file" });
    finishRun(foreign.run.id, "completed"); foreign.dispose();
    const current = beginRun(conversation.id, temp.path, "test", "fixture");
    try {
      const user = addMessage(conversation.id, "user", "Build a website using the existing render.", { runId: current.run.id });
      addAttachment(user.id, { id: "reference", name: "reference.png", mime: "image/png", kind: "image", data: "data:image/png;base64,PRIVATE-PIXELS", text: "", note: "" });
      savePlan(conversation.id, [{ step: "Generate the image", status: "completed" }, { step: "Build the website", status: "in_progress" }, { step: "Check the website", status: "pending" }]);
      saveContract(conversation.id, { objective: "Agent interpretation", acceptance: ["Website uses the supplied render"], checks: [], scope: [], constraints: [], decisions: [], risks: [], proposedBy: "agent", runId: current.run.id });
      addMessage(conversation.id, "tool", JSON.stringify({ error: "Fixture edit failed" }), { runId: current.run.id, name: "edit_file", state: "error", detail: "Fixture edit failed" });
      addMessage(conversation.id, "tool", JSON.stringify({ path: "../outside.txt", sha256: "c".repeat(64), verified: true }), { runId: current.run.id, name: "write_file" });
      const packet = handoffContext(conversation.id, current.run.id, temp.path);
      assert.equal(packet.objective.request, user.content);
      assert.equal(packet.objective.messageId, user.id);
      assert.equal(packet.objective.interpretation, "Agent interpretation");
      assert.deepEqual(packet.artifact.map(item => item.path), ["images/hero.png"]);
      assert.equal(packet.artifact[0].messageId, image.id);
      assert.equal(packet.artifact[0].recordedSha256, "a".repeat(64));
      assert.equal(packet.attachments[0].attachmentId, listAttachments([user.id])[0].id);
      assert.ok(!JSON.stringify(packet).includes("PRIVATE-PIXELS"));
      assert.deepEqual(packet.nextAction.pendingSteps, ["Build the website", "Check the website"]);
      assert.equal(packet.status.task, "in_progress"); assert.equal(packet.status.verification, null);
      assert.equal(packet.blockers.assessed, false); assert.equal(packet.blockers.recentToolFailures.length, 1);
      assert.match(packet.source.note, /No blocker assessment or fresh filesystem check/);
    } finally { finishRun(current.run.id, "stopped"); current.dispose(); }
  } finally {
    closeDb(); temp.cleanup();
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]; Object.assign(process.env, previous);
  }
});
