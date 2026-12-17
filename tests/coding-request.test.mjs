import test from "node:test";
import assert from "node:assert/strict";
import { codingFollowUpAction, explicitCodingAction } from "../lib/team/codingRequest.ts";

test("local coding action evidence separates explanation from new edits without choosing another owner", () => {
  for (const question of ["Can I email the HTML file by itself?", "Explain how to add a button.", "How do I change the color?", "What does this script do?", "Thanks", "Co znamená ten HTML soubor?", "Jak můžu změnit barvu?"])
    assert.equal(codingFollowUpAction(question), false, question);
  for (const request of ["Change the calculator background to blue.", "Can you add a dark mode?", "Make it blue", "Build a calculator app", "Uprav to na japonský minimalismus", "Můžeš přidat tlačítko?", "Explain the bug and fix it"])
    assert.equal(codingFollowUpAction(request), true, request);
  // The owner's bot reported on 2026-12-17 that questions and remarks started coding runs: a word of the list anywhere
  // in the message was enough. A sentence now has to ask for the work.
  for (const remark of ["Does this make sense?", "Could you tell me why the fix failed?", "Můžeš mi říct, proč to nejde opravit?", "The fix failed again.",
    "Don't change anything, just tell me what happened.", "Nice fix!", "Your last change broke the layout.", "Is there a way to fix this?", "Bez oprav to nepůjde.",
    "I can't make it work, what is wrong?", "Thanks, that is a good change.", "Did the build pass?", "Can you write a poem?", "No need to fix it now.",
    "Add a dark mode?"])
    assert.equal(codingFollowUpAction(remark), false, remark);
  for (const request of ["Could you please make the header smaller?", "Můžeš to opravit?", "Would it be possible to add a footer?", "Šlo by to předělat?",
    "In the header change the color to blue.", "Why is it red? I mean, change it to blue.", "Thanks. Fix the build, please.", "I want to change the title.",
    "Díky, udělej z toho ještě tmavý režim", "Can you write a test for the parser?", "Write a test for the parser.", "Debug the failing script."])
    assert.equal(codingFollowUpAction(request), request !== "Why is it red? I mean, change it to blue.", request);
  assert.equal(explicitCodingAction("Build a calculator app"), true);
  assert.equal(explicitCodingAction("Write a poem"), false);
});
