// A delegated teammate that may run commands (owner's sign-off, 2026-12-10). Until then only the owner of a task and
// a coding worker could: a teammate asked to check something could read it and reason about it, and the owner ran the
// tests itself. The owner now decides per task, with `commands: true` on a task of delegate_tasks.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { asCodingWorker, asCommandWorker, asSpecialist, asWorker, COMMAND_WORKER_NOTE, executionPolicy, executionRole, isCodingWorker, isWorker,
  runsCommands, WORKER_INSTRUCTION, workerInstruction, workerToolAllowed, workerToolRefusal } from "../lib/team/workerPolicy.ts";
import { closeDb } from "../lib/storage/db.ts";

afterEach(() => closeDb());

test("a consultation that may run commands gains run_command and nothing else", () => {
  assert.equal(runsCommands(), false, "an owner is not a worker");
  asWorker(() => {
    assert.deepEqual([workerToolAllowed("run_command"), workerToolAllowed("read_file"), runsCommands()], [false, true, false]);
    assert.match(workerToolRefusal(), /^Delegated workers may only read and search/);
    assert.equal(workerInstruction(), WORKER_INSTRUCTION);
  });
  asCommandWorker(() => {
    assert.deepEqual([executionRole(), isWorker(), isCodingWorker(), runsCommands()], ["consultation", true, false, true],
      "it is a consultation in every other respect");
    assert.deepEqual([executionPolicy().mayDelegate, executionPolicy().verifiesArtifacts], [false, false]);
    assert.equal(workerToolAllowed("run_command"), true);
    for (const kept of ["read_file", "list_files", "search_files", "browser", "update_plan"]) assert.equal(workerToolAllowed(kept), true, kept);
    for (const refused of ["write_file", "edit_file", "ensure_runtime", "verify_task", "delegate_tasks", "memory", "mcp_call", "schedule_task"]) {
      assert.equal(workerToolAllowed(refused), false, refused);
    }
    assert.match(workerToolRefusal(), /^This delegated worker may read, search, use the browser and run commands to test or check\./);
    assert.equal(workerInstruction(), WORKER_INSTRUCTION + COMMAND_WORKER_NOTE);
    assert.match(COMMAND_WORKER_NOTE, /That replaces what is said above about not running commands\./);
  });
  asSpecialist(["notes.txt"], () => assert.deepEqual([runsCommands(), workerToolAllowed("run_command")], [false, false]));
  asCodingWorker(() => assert.deepEqual([runsCommands(), workerToolAllowed("run_command")], [false, true], "a coding worker runs commands as before"));
});
