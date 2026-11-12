import test from "node:test";
import assert from "node:assert/strict";
import { codingFollowUpAction, explicitCodingAction } from "../lib/team/codingRequest.ts";

test("local coding action evidence separates explanation from new edits without choosing another owner", () => {
  for (const question of ["Can I email the HTML file by itself?", "Explain how to add a button.", "How do I change the color?", "What does this script do?", "Thanks", "Co znamená ten HTML soubor?", "Jak můžu změnit barvu?"])
    assert.equal(codingFollowUpAction(question), false, question);
  for (const request of ["Change the calculator background to blue.", "Can you add a dark mode?", "Make it blue", "Build a calculator app", "Uprav to na japonský minimalismus", "Můžeš přidat tlačítko?", "Explain the bug and fix it"])
    assert.equal(codingFollowUpAction(request), true, request);
  assert.equal(explicitCodingAction("Build a calculator app"), true);
  assert.equal(explicitCodingAction("Write a poem"), false);
});
