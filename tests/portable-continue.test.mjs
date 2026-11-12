import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONTINUE_PROMPT, continuePrompt, runNotice } from "../lib/review/reviewPresentation.ts";
import { APPROVAL_NOTES, STAGE_LABELS } from "../lib/tools/toolMetadata.ts";

/**
 * Fixer on a USB stick is used by people who are not developers. A stopped or limited run said "Run budget exhausted"
 * and offered nothing to do next, and its approval card asked them to allow `run_command` (audit 2026-10-21).
 */
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("Continue sends what Relay AI sends: the reviewer's points when it held the run back, the usual sentence otherwise", () => {
  assert.equal(continuePrompt({ status: "stopped", error: "", receipt: "" }), CONTINUE_PROMPT);
  assert.equal(continuePrompt({ status: "budget_exhausted", error: "", receipt: "{not json" }), CONTINUE_PROMPT, "an unreadable receipt continues as usual");
  const held = { status: "needs_review", error: "", receipt: JSON.stringify({ semanticReview: { status: "concern", model: "jev", probabilities: {}, coverage: "complete",
    detail: "The answer claims the driver was installed; no install appears in the evidence.", inputHash: "x", ms: 1, usage: null } }) };
  assert.match(continuePrompt(held), /no install appears in the evidence/);
  assert.equal(runNotice({ status: "stopped", error: "", receipt: "" })?.title, "Stopped");
  // Relay AI's own Continue uses the same sentence, from the same place: lib/agent/continuePrompt.ts, which
  // lib/review/reviewPresentation.ts re-exports for Fixer.
  assert.match(read("app/page.tsx"), /import \{ CONTINUE_PROMPT, isContinuePrompt \} from "@\/lib\/agent\/continuePrompt";/);
  assert.doesNotMatch(read("app/page.tsx"), /const CONTINUE_PROMPT = /);
  assert.match(read("lib/review/reviewPresentation.ts"), /import \{ CONTINUE_PROMPT, REVIEW_CONTINUE_LEAD \} from "\.\.\/agent\/continuePrompt";[\s\S]*export \{ CONTINUE_PROMPT \};/);
  assert.doesNotMatch(read("lib/review/reviewPresentation.ts"), /const CONTINUE_PROMPT = /);
});

test("a finished Fixer run says what happened and offers Continue on the latest turn, as the same task", () => {
  // app/portable/page.tsx has no component harness here, so this pins its wiring at the source.
  const page = read("app/portable/page.tsx");
  assert.match(page, /const notice = turn\.done \? runNotice\(turn\.run, turn\.error, "Connection & access"\) : null;/);
  assert.match(page, /onClick=\{\(\) => onContinue\(continuePrompt\(turn\.run\)\)\}/);
  // Integration review 2026-10-21: not where Continue would meet the same failure, the app's own connection dialog, and
  // Continue's sentence shown as a marker rather than as the user's message.
  assert.match(page, /\{onContinue && notice\?\.canContinue !== false && <button/);
  assert.match(page, /runNotice\(turn\.run, turn\.error, "Connection & access"\)/);
  assert.match(page, /isContinuePrompt\(turn\.question\)\s*\? <div className="pf-user pf-continued">/);
  assert.match(page, /onContinue=\{turn\.id === view\.turns\.at\(-1\)\?\.id && !busy && config\.configured && !deletingActive \? prompt => void send\(undefined, prompt\) : undefined\}/);
  assert.match(page, /keepCurrentBot: true, \.\.\.\(resume \? \{ resume: true \} : \{\}\)/, "Continue resumes the task rather than starting another");
  assert.match(page, /if \(!resume\) setComposers\(current => \(\{ \.\.\.current, \[composerKey\]: consumeSentDraft\(/, "and leaves the draft alone");
  assert.doesNotMatch(page, /<p className="pf-note">Run \{turn\.run\.status/);
});

test("Fixer's approval card names the action in words and says what allowing it does", () => {
  for (const tool of ["run_command", "control_shared_window", "ensure_runtime", "write_file", "edit_file"]) {
    assert.ok(STAGE_LABELS[tool], tool);
    assert.ok(APPROVAL_NOTES[tool], tool);
  }
  const card = read("app/portable/PortableApproval.tsx");
  assert.match(card, /<p><strong>\{STAGE_LABELS\[approval\.tool\] \|\| "An action by the assistant"\}<\/strong>/);
  assert.match(card, /APPROVAL_NOTES\[approval\.tool\] \?\? /);
  assert.doesNotMatch(card, /<p><code>\{approval\.tool\}<\/code>/, "the tool id is no longer the headline");
});
