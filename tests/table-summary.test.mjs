import test from "node:test";
import assert from "node:assert/strict";
import { asksForComparison, requestedOutputs } from "../lib/harness/requestedOutputs.ts";
import { deliveryRequirements } from "../lib/harness/deliveryRequirements.ts";
import { evidenceGuidance } from "../lib/prompt/runContext.ts";

// A request for comparison now creates the same evidence obligations across file types.
// No input statistics, business rules or expected rows are sent to the model.
test("comparison guidance follows the user's sources and destinations across formats", () => {
  for (const suffix of ["csv", "tsv", "json", "txt", "log", "xml"]) {
    const prompt = "Read in." + suffix + ". Save out." + suffix + ". Reconcile the result with the original input.";
    const outputs = requestedOutputs([prompt]);
    assert.deepEqual(outputs, ["out." + suffix]);
    assert.deepEqual(deliveryRequirements([prompt], outputs).inputs, ["in." + suffix]);
    const hint = evidenceGuidance([prompt], new Set(), new Set(["read_file", "set_task_contract"]), false);
    assert.ok(hint.includes("in." + suffix) && hint.includes("out." + suffix));
    assert.match(hint, /original inputs before writing/);
    assert.doesNotMatch(hint, /groupedSums|lastRowPerKey|focus\.kept/);
  }
});

test("comparison obligations tolerate paraphrases and exclude examples, choices and prohibitions", () => {
  for (const text of ["Verify both files against the inputs.", "Check it against the original source.",
    "Please reconcile the result with the source.", "Cross-check the output against the provided inputs."]) {
    assert.equal(asksForComparison(text), true, text);
  }
  for (const text of ["Do not verify against the source.", "If possible, verify against the source.",
    "Verify it against the source if possible.", "Example: compare results with inputs.", "~~~\nCheck it against the input.\n~~~"]) {
    assert.equal(asksForComparison(text, true), false, text);
  }
  assert.equal(asksForComparison("Verify the result."), false);
  assert.equal(asksForComparison("Verify the result.", true), true);
});
