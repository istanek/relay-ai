import test from "node:test";
import assert from "node:assert/strict";
import { tools } from "../lib/tools/tools.ts";
import { RESTRICTIVE, REGISTERED_NAMES, toolSpec } from "../lib/tools/toolRegistry.ts";
import { asCodingWorker, asSpecialist, asWorker, workerToolAllowed } from "../lib/team/workerPolicy.ts";
import { codingCoordinatorToolAllowed } from "../lib/team/codingCapabilities.ts";
import { computerToolAllowed } from "../lib/security/computerAccessPolicy.ts";
import { canStopAskingForApproval } from "../lib/tools/toolApprovalPolicy.ts";

const access = { commands: "ask", readFolders: [] };

test("a name with no entry gets the most restrictive answer from every rule that reads the registry", () => {
  for (const name of ["new_tool", "__proto__", "constructor", ""]) {
    assert.equal(toolSpec(name), RESTRICTIVE, name);
    assert.equal(codingCoordinatorToolAllowed(name), false, `${name}: coordinator`);
    assert.equal(canStopAskingForApproval({ tool: name }), false, `${name}: stop asking`);
    assert.equal(computerToolAllowed(name, access), false, `${name}: computer access`);
    assert.equal(asCodingWorker(() => workerToolAllowed(name)), false, `${name}: coding worker`);
    assert.equal(asWorker(() => workerToolAllowed(name)), false, `${name}: consultant`);
    assert.equal(asSpecialist(["a.txt"], () => workerToolAllowed(name)), false, `${name}: specialist`);
    const spec = toolSpec(name);
    assert.equal(spec.asksFirst, true, `${name}: Ask mode asks`);
    assert.equal(spec.runsCode, true, `${name}: counts as running code`);
    assert.equal(spec.outsideText, "always", `${name}: its result counts as outside text`);
    assert.equal(spec.rewindSafe, false, `${name}: a turn that called it is not taken back`);
    assert.equal(spec.execution.effect, "unknown", `${name}: handled like a write`);
  }
});

test("a property an entry leaves out is its most restrictive value", () => {
  // handoff_to_bot says nothing about the coordinator, worker roles or computer access.
  const handoff = toolSpec("handoff_to_bot");
  assert.equal(handoff.coordinator, false);
  assert.deepEqual(handoff.workers, []);
  assert.equal(handoff.computer, "refused");
  // A step the run records itself says only its label, its icon and what its text is.
  const lessons = toolSpec("learn_run");
  assert.equal(lessons.group, null);
  assert.equal(lessons.asksFirst, true);
  assert.equal(lessons.rewindSafe, false);
});

test("every catalog tool has an entry, and every entry and its role list is frozen", () => {
  const catalog = tools.map(tool => tool.function.name);
  for (const name of catalog) assert.ok(REGISTERED_NAMES.includes(name), name);
  for (const name of REGISTERED_NAMES) {
    const spec = toolSpec(name);
    assert.ok(Object.isFrozen(spec) && Object.isFrozen(spec.workers) && Object.isFrozen(spec.execution), name);
    assert.equal(spec.group === null, !catalog.includes(name), `${name}: only a catalog tool has a group`);
  }
});
