// What the contract tools answer when part or all of a call is refused, and what each role is told it can write
// (audit 2026-11-11, A12). Tool-level: the pure contract rules are in harness-contract.test.mjs.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, getAgentState } from "../lib/storage/db.ts";
import { executeTool } from "../lib/tools/tools.ts";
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

test("a call in the shape of add and replace, copied from an earlier run, is told the one list it takes", async () => {
  const { context } = setup();
  await executeTool("set_task_contract", { objective: "Keep the notes", requirements }, context);
  for (const old of ["add", "replace"])
    await assert.rejects(executeTool("revise_checks", { [old]: [{ requirement: "r1", kind: "file_exists", target: "notes.md" }] }, context),
      new RegExp(`revise_checks\\.${old} is unknown\\. Allowed: checks, projectChecks, reviews\\.`));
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
