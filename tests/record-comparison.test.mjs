import test from "node:test";
import assert from "node:assert/strict";
import { claimsDelivery } from "../lib/harness/completion.ts";
import { directInputs } from "../lib/harness/deliveryRequirements.ts";
import { comparisonCommand } from "../lib/harness/inputUse.ts";
import { requestedOutputs } from "../lib/harness/requestedOutputs.ts";

test("input lists and output duties survive an independent example reference", () => {
  const request = "Read a.sql, b.sql and details.md. Create query.sql with one SELECT. No explanation or markdown. "
    + "Check the result against the provided example.";
  assert.deepEqual(directInputs(request), ["a.sql", "b.sql", "details.md"]);
  assert.deepEqual(requestedOutputs([request]), ["query.sql"]);
  for (const other of ["Example: Create query.sql.", "Create x.sql or y.sql.", "Create x.sql. If input is absent, skip it."]) {
    assert.deepEqual(requestedOutputs([other]), []);
  }
  assert.equal(directInputs("Read ../secret.sql."), undefined);
  assert.equal(directInputs("Read x.sql or y.sql."), undefined);
});

// The owner retired task-specific solvers. Comparisons now bind the actual sources
// and destination of an authorized check without interpreting any business rule.
test("a comparison command must name the exact destination and every source", () => {
  const sources = new Set(["raw/left.dat", "right file.txt"]);
  const matches = text => comparisonCommand(text, "answer.out", sources);
  assert.ok(matches('node check.mjs ./raw/left.dat "right file.txt" answer.out'));
  for (const command of [
    'node check.mjs left.dat "right file.txt" answer.out',
    'node check.mjs raw/left.dat answer.out',
    'node check.mjs raw/left.dat "right file.txt" answer.out.bak',
    'node check.mjs raw/left.dat "right file.txt" sub/answer.out',
    'echo raw/left.dat "right file.txt" answer.out',
    'cat raw/left.dat "right file.txt" answer.out',
    'true raw/left.dat "right file.txt" answer.out',
    'exit 0 raw/left.dat "right file.txt" answer.out',
    'node check.mjs raw/left.dat "right file.txt" ; echo answer.out',
  ]) assert.equal(matches(command), false, command);
});

test("a named destination counts for a direct action and stays optional for conditional work", () => {
  assert.deepEqual(requestedOutputs(["Write the repaired configuration to out.json as valid JSON."]), ["out.json"]);
  assert.deepEqual(requestedOutputs(["Read manifest.txt and follow its instructions to restore the original as out.txt."]), ["out.txt"]);
  for (const other of ["If possible, save the file to out.json.", "Explain how to save the report to out.md.",
    "Do not write the report to out.md.", "Write the report to out.txt or other.txt."]) {
    assert.deepEqual(requestedOutputs([other]), []);
  }
});

test("only affirmative delivery claims are withdrawn on a failed delivery", () => {
  for (const text of ["Finished.", "I wrote the requested file.", "The file has been created and verified."]) {
    assert.equal(claimsDelivery(text), true);
  }
  for (const text of ["The check failed. The report is unfinished.", "I could not create it.", "The report has not been saved."]) {
    assert.equal(claimsDelivery(text), false);
  }
});
