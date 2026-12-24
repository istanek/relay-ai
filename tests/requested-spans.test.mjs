// What the user wrote in backticks and the task contract does not say word for word (lib/harness/requestedSpans.ts).
// Terminal-Bench, 2026-12-23 (cancel-async-tasks, finding 3 of docs/reports/TERMINAL-BENCH-2026-12-23.md): the request
// asked for `async run_tasks(...)`, the contract said `run_tasks(...) -> None`, and every check of the plain function passed.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { defineContract } from "../lib/harness/contract.ts";
import { codeSpans, unquotedSpans } from "../lib/harness/requestedSpans.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const SIGNATURE = "async run_tasks(tasks: list[Callable[[], Awaitable[None]]], max_concurrent: int) -> None";
const REQUEST = `Create a Python function called \`${SIGNATURE}\` in a file called \`/app/run.py\` that runs the tasks concurrently.`;
const contract = (requirement, checks = [], objective = "Run the tasks") => defineContract({ objective,
  requirements: [{ requirement, kind: "artifact", checks }] }, null, { runId: "", frozen: false, policy: { allowCommands: true } }).contract;

test("the code spans of a request are its inline ones: no fenced block, no single character, each once", () => {
  assert.deepEqual(codeSpans("Use `a.txt`, then `b.txt`, then `a.txt` again."), ["a.txt", "b.txt"]);
  assert.deepEqual(codeSpans("Call ``f(`x`)`` and `two\n  lines`."), ["f(`x`)", "two lines"]);
  assert.deepEqual(codeSpans("Before `one`\n```py\nprint(`not this`)\n```\nafter `two`\n~~~\n`nor this`\n~~~"), ["one", "two"]);
  assert.deepEqual(codeSpans("An open block\n```\n`example`"), [], "a block that is never closed runs to the end");
  assert.deepEqual(codeSpans(`The letter \`x\`, nothing in \` \`, a long one \`${"y".repeat(301)}\`, and an open \` one`), []);
  assert.deepEqual(codeSpans("No code at all, it's 5 o'clock."), []);
});

test("a signature without its first word is named; one quoted whole, in a requirement or in a check, is not", () => {
  const lost = contract("run.py defines run_tasks(tasks: list[Callable[[], Awaitable[None]]], max_concurrent: int) -> None");
  assert.deepEqual(unquotedSpans([REQUEST], lost, "/app"), [SIGNATURE]);
  assert.deepEqual(unquotedSpans([REQUEST], contract(`run.py defines ${SIGNATURE}`), "/app"), []);
  assert.deepEqual(unquotedSpans([REQUEST], contract("run.py has the function", [{ kind: "file_contains", target: "run.py", expected: SIGNATURE }]), "/app"), []);
});

test("spacing and slashes do not count as a difference, letters do, and a path may be written from the workspace", () => {
  const names = (span, text, root) => unquotedSpans([`Write \`${span}\`.`], contract(text), root);
  assert.deepEqual(names("run  --all\n now", "The command is run --all now"), []);
  assert.deepEqual(names("C:\\work\\out\\a.txt", "C:/work/out/a.txt exists"), []);
  assert.deepEqual(names("C:\\work\\out\\a.txt", "out/a.txt exists", "c:\\work"), []);
  assert.deepEqual(names("/app/povray-2.2", "The archives are in povray-2.2", "/app"), []);
  assert.deepEqual(names("/app/povray-2.2", "The archives are extracted", "/app"), ["/app/povray-2.2"]);
  assert.deepEqual(names("/application/x.txt", "lication/x.txt", "/app"), ["/application/x.txt"], "a folder that only begins alike is another one");
  assert.deepEqual(names("Total", "The total is shown"), ["Total"]);
});

/** A run whose user message is `text`, and the contract tool in it. */
function run(text) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Spans");
  const start = message => {
    const entry = beginRun(conversation.id, temp.path, "test", "test");
    cleanups.push(() => { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
    addMessage(conversation.id, "user", message, { runId: entry.run.id });
    const context = { runId: entry.run.id, conversationId: conversation.id, workspace: temp.path };
    return (name, args) => executeTool(name, args, context).then(outcome => outcome.result);
  };
  return { call: start(text), start, conversation };
}
const define = (requirement, more = {}) => ({ objective: "Run the tasks", requirements: [{ requirement, kind: "artifact",
  checks: [{ kind: "file_exists", target: "run.py" }], ...more }] });

test("the contract tool names the lost words once, saves the contract all the same, and is silent when they are there", async () => {
  const { call } = run(`Write \`${SIGNATURE}\` in \`run.py\`.`);
  const lost = await call("set_task_contract", define("run.py defines run_tasks(tasks, max_concurrent) -> None"));
  assert.equal(lost.saved, true, "a hint, not a refusal");
  assert.ok(lost.note.startsWith("Saved. Run verify_task once the work is ready; it runs every active check. The user's request says "), lost.note);
  assert.ok(lost.note.includes(`\`${SIGNATURE}\`, which the contract does not contain word for word`), lost.note);
  assert.match(lost.note, /call set_task_contract again with it as written/);
  const again = await call("set_task_contract", define("run.py defines the function run_tasks"));
  assert.equal(again.saved, true); assert.doesNotMatch(again.note, /word for word/, "the agent has been told and decided");
  const whole = await call("set_task_contract", define(`run.py defines ${SIGNATURE}`));
  assert.equal(whole.note, "Saved. Run verify_task once the work is ready; it runs every active check.");
});

test("once work has started the hint asks for a check, because the requirements stay as they are", async () => {
  const { call } = run(`Write \`${SIGNATURE}\` in \`run.py\`.`);
  await call("write_file", { path: "run.py", content: "def run_tasks(tasks, max_concurrent): pass\n" });
  const late = await call("set_task_contract", define("run.py defines run_tasks"));
  assert.equal(late.saved, true); assert.match(late.note, /add a check with revise_checks that proves it as written/);
  assert.doesNotMatch(late.note, /call set_task_contract again/);
});

test("only the words of this task count, and a request without code spans gets the answer it always had", async () => {
  const first = run("Write `first-task-only.txt`.");
  await first.call("set_task_contract", define("first-task-only.txt is there"));
  cleanups.pop()();
  const next = first.start("Now write run.py, please.");
  const result = await next("set_task_contract", define("run.py is there"));
  assert.equal(result.note, "Saved. Run verify_task once the work is ready; it runs every active check.");
});

test("many lost spans are counted after the first eight", async () => {
  const { call } = run(Array.from({ length: 11 }, (_, index) => `\`part-${index}.txt\``).join(" "));
  const { note } = await call("set_task_contract", define("The parts are there"));
  assert.match(note, /`part-7\.txt` and 3 more, which/); assert.doesNotMatch(note, /part-8/);
});
