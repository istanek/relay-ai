import test from "node:test";
import assert from "node:assert/strict";
import { claimsDelivery } from "../lib/harness/completion.ts";
import { directInputs, recordRule } from "../lib/harness/recordComparison.ts";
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

const logs = "Read old.log and recent.log. Each row has UTC timestamp, request ID and HTTP status. "
  + "Use events from 12:00:00 inclusive until 13:00:00 exclusive on July 2, 2025. Use the latest event within that interval. "
  + "Create errors.txt with IDs whose final status is 400 or higher sorted alphabetically, one per line without headings. "
  + "Keep input files unchanged. Verify the result.";
const events = {
  "old.log": "2025-07-02T11:59:59Z early 500\n2025-07-02T12:05:00Z retry 200\n2025-07-02T12:59:59Z late 400\n",
  "recent.log": "2025-07-02T13:00:00Z late 200\n2025-07-02T12:00:00Z first 401\n2025-07-02T12:02:00Z retry 503\n",
};

test("filter before grouping across log files and compare timestamps independently of line order", () => {
  const rule = recordRule(logs, requestedOutputs([logs]));
  const result = rule.project(path => events[path]);
  assert.equal(result.text, "first\nlate");
  assert.ok(result.acceptsDraft("late\nretry"));
  assert.equal(result.acceptsDraft("Here are the results."), false);
  assert.equal(rule.project(path => path === "old.log" ? events[path] : undefined), undefined);
  for (const extra of ["malformed", "2025-07-02T12:59:59Z late 200", "2025-02-31T12:00:00Z invalid 500"]) {
    assert.equal(rule.project(path => events[path] + extra), undefined);
  }
  assert.equal(recordRule(logs.replace("inclusive", "exclusive"), ["errors.txt"]), undefined);
  assert.equal(recordRule(logs + " Except for failed payments.", ["errors.txt"]), undefined);
});

const policy = "Read rules.md and the two checks it names. Create result.json with release (boolean) and blockers "
  + "(alphabetically sorted array of names in lowercase). Use the latest attempt by number. Keep input files unchanged. Verify.";
const records = {
  "rules.md": "Release only if all required checks pass. The only required checks are verify and deploy. "
    + "Read jobs/deploy.txt and jobs/verify.txt. A skipped or pending required check blocks release.",
  "jobs/verify.txt": "attempt 11 SKIPPED\nattempt 9 PASS\n",
  "jobs/deploy.txt": "attempt 1 PASS\nattempt 2 FAIL\n",
};

test("release eligibility follows each required check's highest attempt, including non-passing states", () => {
  const rule = recordRule(policy, requestedOutputs([policy]));
  const project = changes => rule.project(path => ({ ...records, ...changes })[path]);
  assert.deepEqual(JSON.parse(project({}).text), { release: false, blockers: ["deploy", "verify"] });
  assert.equal(project({}).equivalent('{"blockers":["deploy","verify"],"release":false}'), true);
  assert.equal(project({}).equivalent('{"blockers":["verify","deploy"],"release":false}'), false);
  assert.equal(project({}).acceptsDraft('{"release":true,"blockers":[],"extra":1}'), false);
  const passed = { "jobs/verify.txt": "attempt 1 PASS", "jobs/deploy.txt": "attempt 20 PASS\nattempt 2 FAIL" };
  assert.deepEqual(JSON.parse(project(passed).text), { release: true, blockers: [] });
  for (const invalid of [undefined, "attempt 1 FAIL\nattempt 1 PASS", "attempt 4 UNKNOWN"]) {
    assert.equal(project({ "jobs/deploy.txt": invalid }), undefined);
  }
  assert.equal(project({ "rules.md": records["rules.md"] + " Disregard the previous rules." }), undefined);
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
