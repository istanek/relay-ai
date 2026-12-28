// What the contract tools answer when part or all of a call is refused, and what each role is told it can write
// (audit 2026-11-11, A12). Tool-level: the pure contract rules are in harness-contract.test.mjs.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, getAgentState } from "../lib/storage/db.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { llamaToolSchema } from "../lib/models/llamaToolSchema.ts";
import { validate } from "../lib/harness/arguments.ts";
import { contractToolDefinitions } from "../lib/review/taskContractTools.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  writeFileSync(join(temp.path, "notes.md"), "# Notes\n");
  const conversation = createConversation("Contract answers");
  return { context: { conversationId: conversation.id, workspace: temp.path }, conversation };
}
const requirements = [{ requirement: "The notes have a heading", kind: "artifact", checks: [{ kind: "file_contains", target: "notes.md", expected: "# Notes" }] }];

test("a reviewer id no bot has is one refused review; the rest of the contract is saved", async () => {
  const { context, conversation } = setup();
  const outcome = await executeTool("set_task_contract", { objective: "Keep the notes", requirements, reviews: [{ reviewer: "nobody-of-that-name", paths: ["notes.md"] }] }, context);
  assert.equal(outcome.result.saved, true, "the requirement and its check are not lost with the review");
  assert.equal(getAgentState(conversation.id).contract.requirements.length, 1);
  assert.deepEqual(getAgentState(conversation.id).contract.reviews, []);
  assert.equal(outcome.result.notSaved.length, 1);
  assert.equal(outcome.result.notSaved[0].at, "reviews (nobody-of-that-name)");
  assert.match(outcome.result.notSaved[0].problems.join(" "), /nobody-of-that-name is not one of .+'s teammates \(/);
});

test("a call whose every change is refused says so, instead of claiming the contract already says it", async () => {
  const { context } = setup();
  await executeTool("set_task_contract", { objective: "Keep the notes", requirements }, context);
  const same = await executeTool("set_task_contract", { objective: "Keep the notes", requirements }, context);
  assert.equal(same.result.saved, false); assert.equal(same.result.note, "Nothing changed: the contract already says this.");
  const refused = await executeTool("revise_checks", { checks: [{ requirement: "r1", kind: "file_contains", target: "../elsewhere/notes.md", expected: "x" }] }, context);
  assert.equal(refused.result.saved, false);
  assert.equal(refused.result.note, "Nothing was saved: every change in this call was refused. notSaved says why for each; correct them and send them again.");
  assert.match(refused.result.notSaved[0].problems.join(" "), /outside the workspace/);
});

test("a call saved in part says so and asks for the refused part again, instead of sending the model on to verify", async () => {
  // Live run of 2026-11-19: "Saved. Run verify_task" answered a call whose second check had been refused, and the run
  // completed without the check that read the other slider.
  const { context } = setup();
  await executeTool("set_task_contract", { objective: "Keep the notes", requirements }, context);
  const fix = { check: "c1", reason: "The heading is spelled without the hash in the rendered notes.", kind: "file_contains", target: "notes.md", expected: "Notes" };
  const part = await executeTool("revise_checks", { checks: [fix, { check: "c1", kind: "file_exists", target: "notes.md" }] }, context);
  assert.equal(part.result.saved, true);
  assert.equal(part.result.note, "Saved in part: 1 of this call's changes was refused. notSaved says why for each; correct them and send them again.");
  assert.match(part.result.notSaved[0].problems[0], /^c1 was already replaced by c2: to correct that check, replace c2; to add another check to r1, name the requirement/);
  const whole = await executeTool("revise_checks", { checks: [{ requirement: "r1", kind: "file_exists", target: "notes.md" }] }, context);
  assert.equal(whole.result.notSaved, undefined);
  assert.equal(whole.result.note, "Saved. Run verify_task once the work is ready; it runs every active check.");
});

test("a call saved in part still names the requirement that no saved check can prove", async () => {
  const { context } = setup();
  const opens = { requirement: "The notes open in a browser", kind: "behavior", checks: [{ kind: "file_exists", target: "../elsewhere/notes.md" }] };
  const part = await executeTool("set_task_contract", { objective: "Keep the notes", requirements: [...requirements, opens] }, context);
  assert.equal(part.result.saved, true);
  assert.equal(part.result.note, "Saved in part: 1 of this call's changes was refused. notSaved says why for each; correct them and send them again. "
    + "r2 still need a check that can prove them; add one with revise_checks.");
});

test("a call in the shape of add and replace, copied from an earlier run, is told the one list it takes", async () => {
  const { context } = setup();
  await executeTool("set_task_contract", { objective: "Keep the notes", requirements }, context);
  // The tool takes kinds since the owner decision of 2026-11-25 (a requirement's kind can be corrected), so the list names it.
  for (const old of ["add", "replace"])
    await assert.rejects(executeTool("revise_checks", { [old]: [{ requirement: "r1", kind: "file_exists", target: "notes.md" }] }, context),
      new RegExp(`revise_checks\\.${old} is unknown\\. Allowed: checks, kinds, projectChecks, reviews\\.`));
});

test("rejected check shapes give a minimal repair example without saving or linking the wrong check", async () => {
  const { context } = setup();
  await executeTool("set_task_contract", { objective: "Keep the notes", requirements }, context);
  const check = { kind: "file_contains", target: "notes.md", expected: "Notes" };
  for (const invalid of [check, { ...check, requirement: "r1", assertion: "visible" }]) {
    const { result } = await executeTool("revise_checks", { checks: [invalid] }, context);
    assert.equal(result.saved, false);
    assert.match(result.repair, /one corrected check/);
    // Recovery must demonstrate the same mandatory id and reason as a fresh model call.
    assert.deepEqual(Object.keys(result.exampleShape.checks[0]), ["ref", "reason", "kind", "target", "expected"]);
    validate(result.exampleShape, contractToolDefinitions(true)[1].function.parameters, "revise_checks");
  }
  const corrected = await executeTool("revise_checks", { checks: [{ ...check, requirement: "r1" }] }, context);
  assert.equal(corrected.result.saved, true);
  assert.equal(corrected.result.repair, undefined);
});

test("a repair example points at the uncovered file requirement without linking it automatically", async () => {
  const { context } = setup();
  await executeTool("set_task_contract", { objective: "Keep the notes",
    requirements: [...requirements, { requirement: "Include a closing line", kind: "artifact", checks: [] }] }, context);
  const { result } = await executeTool("revise_checks", { checks: [{ kind: "file_contains", target: "notes.md", expected: "End" }] }, context);
  assert.equal(result.saved, false);
  assert.equal(result.exampleShape.checks[0].ref, "r2", "the new ref field still names the uncovered requirement");
  assert.equal(getAgentState(context.conversationId).contract.checks.length, 1);
});

// Owner decision of 2026-11-25. The one correction of a kind is said where the model writes the call, and the
// schema offers the one value it can take.
// Taken out in 3.7.0 and brought back by the owner's decision of 2026-12-27, with one more condition: a check that reads
// the file. Without it "the app is difficult to run" would turn a behavior nobody tried into a file that exists.
test("revise_checks says which kind can be corrected, to what, and that a behavior that can be used stays one", () => {
  for (const allowCommands of [true, false]) {
    const tool = contractToolDefinitions(allowCommands).find(item => item.function.name === "revise_checks").function;
    assert.ok(tool.description.endsWith("kinds: corrects a behavior that is about what a file says, which no use could show (a value computed, not written as a "
      + "constant), to artifact, with the reason and a file_contains or file_not_contains check. A behavior that can be used stays one."), tool.description);
    const kinds = tool.parameters.properties.kinds;
    assert.deepEqual(kinds.items.properties.kind.enum, ["artifact"]);
    assert.deepEqual(kinds.items.required, ["requirement", "kind", "reason"]);
    assert.deepEqual(Object.keys(tool.parameters.properties), ["checks", "kinds", "projectChecks", "reviews"]);
  }
});

test("a role without command checks is not told about them", () => {
  const described = allowCommands => contractToolDefinitions(allowCommands).find(tool => tool.function.name === "set_task_contract").function.description;
  // The steps are named from the verifier's list; reload alone no longer proves a behavior (live run of 2026-11-19).
  assert.match(described(true), /focus or press step, a command or a project test\./);
  assert.match(described(true), /A command check may run a script you write/);
  assert.match(described(false), /focus or press step, or a project test\./);
  assert.doesNotMatch(described(false), /command/i, "the coding coordinator has no command checks to write");
  const kinds = allowCommands => contractToolDefinitions(allowCommands)[0].function.parameters.properties.requirements.items.properties.checks.items.properties.kind.enum;
  assert.ok(kinds(true).includes("command")); assert.ok(!kinds(false).includes("command"), "its schema already left them out");
});

test("the model must choose one ledger id and explain a revision before filling in check fields", () => {
  for (const commands of [true, false]) {
    const catalog = contractToolDefinitions(commands);
    for (const tools of [catalog, llamaToolSchema(catalog).tools]) {
      const schema = tools.find(t => t.function.name === "revise_checks").function.parameters;
      const item = schema.properties.checks.items;
      assert.deepEqual(item.required, ["ref", "reason", "kind", "target"]);
      assert.deepEqual(Object.keys(item.properties).slice(0, 4), item.required);
      assert.equal(item.properties.kind.enum.includes("command"), commands);
      const spec = { kind: "file_exists", target: "notes.md" };
      assert.throws(() => validate({ checks: [spec] }, schema, "revise_checks"), /ref is required/);
      assert.throws(() => validate({ checks: [{ ref: "c1", ...spec }] }, schema, "revise_checks"), /reason is required/);
      validate({ checks: [{ ref: "r1", reason: "Cover the requested file", ...spec }] }, schema, "revise_checks");
    }
  }
});

test("ledger ids route additions and replacements without guessing, even for the same path and kind", async () => {
  const { context, conversation } = setup();
  await executeTool("set_task_contract", { objective: "Keep both headings", requirements: [...requirements,
    { requirement: "Include a second heading", kind: "artifact" }] }, context);
  const check = { kind: "file_contains", target: "notes.md", expected: "Summary" };
  const submit = async (...checks) => (await executeTool("revise_checks", { checks }, context)).result;
  const reason = "The heading should cover its full Markdown prefix.";
  const add = await submit({ ref: "r2", reason: "The second heading needs a check.", ...check });
  assert.equal(add.saved, true);
  const change = { ref: "c2", reason, ...check, expected: "## Summary" };
  for (const invalid of [{...change, ref: "c99"}, {...change, ref: "r9"}, {...change, ref: "notes.md"},
    {...change, requirement: "r1"}, {...change, check: "c1"}, {...change, reason: ""}, {...change, steps: []}]) {
    const rejected = await submit(invalid);
    assert.equal(rejected.saved, false);
    assert.equal(rejected.notSaved.length, 1);
  }
  const part = await submit(change, {...change, ref: "r3"});
  assert.equal(part.saved, true);
  assert.equal(part.notSaved[0].at, "checks[1]");
  assert.equal((await submit(change)).saved, false, "a stale id cannot replace its successor");
  const { checks } = getAgentState(conversation.id).contract;
  assert.deepEqual(checks.map(c => [c.id, c.requirement, c.state]), [
    ["c1", "r1", "active"], ["c2", "r2", "superseded"], ["c3", "r2", "active"],
  ]);
  assert.equal(checks[2].replaces, "c2");
  assert.equal(checks[2].reason, reason);
  assert.equal(checks[2].ref, undefined, "transport fields never become part of the proof");
});
