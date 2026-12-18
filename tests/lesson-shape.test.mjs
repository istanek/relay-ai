import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, finishRun, listMessages, saveReceipt, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { listAgentMemories, listArchivedMemories, putAgentMemory } from "../lib/memory/agentMemory.ts";
import { learnFromRun, prepareRunLearning } from "../lib/memory/learning.ts";
import { cancelRunLearning, settleRunLearning, startRunLearning } from "../lib/memory/runLearning.ts";
import { listLearnedProcedures } from "../lib/memory/learnedProcedures.ts";
import { recallTaskMemory } from "../lib/memory/memoryRecall.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { quoteRun, quoteSupported } from "../lib/memory/learningEvidence.ts";
import { coveredByMethodNote, coveredByNote, coveredByProcedure, lessonCue, lessonValue, recallText, CUE_LINE, CUE_MAX } from "../lib/memory/lessonShape.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning(); closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  const root = join(temp.path, "workspace"); mkdirSync(root);
  Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: root, AGENT_AUTO_LEARN: "true" });
  return root;
}
function task(root, status = "completed", prompt = "Fix the build script") {
  const conversation = createConversation("Lesson shape", "spark"), entry = beginRun(conversation.id, root, "test", "test", undefined, { botId: "spark" });
  addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
  if (status !== "running") { finishRun(entry.run.id, status); entry.dispose(); }
  return { conversation, run: entry.run, entry };
}
const result = (t, content, name = "run_command", state = "done") =>
  addMessage(t.conversation.id, "tool", content, { runId: t.run.id, name, state, botSnapshot: JSON.stringify({ id: "spark" }) });
async function model(answer) {
  const requests = [];
  const mock = await fakeProvider(async (body, response) => {
    requests.push(body);
    response.end(JSON.stringify({ choices: [{ message: { content: typeof answer === "function" ? answer(body) : answer } }] }));
  });
  cleanups.push(() => mock.close()); process.env.LLM_TEST_URL = mock.url;
  return requests;
}
const learn = (t, root) => learnFromRun(t.conversation.id, t.run.id, root, resolveEndpoint("test"), "test");
const passedChecks = () => ({ passed: true, checkedAt: Date.now(),
  results: [{ passed: true, check: { type: "file_contains", path: "build.mjs", text: "bundle", description: "The build script bundles" }, detail: "found" }] });
const BUILD = '{"stdout":"Build OK: npm run build finished in 41s","exitCode":0}';

test("a method lesson is kept with the situation it applies to; without one it is not kept, and a workspace fact needs none", async () => {
  const root = setup(), t = task(root), source = result(t, BUILD);
  const requests = await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "build check", note: "Run npm run build before reporting a change of the build as done; it takes under a minute.",
      cue: "After a build script was changed", confidence: "high", sourceId: source.id, quote: "npm run build finished in 41s" },
    { kind: "method", topic: "no cue", note: "A method lesson that does not say in which situation it applies.", sourceId: source.id, quote: "Build OK" },
    { kind: "workspace", topic: "build command", note: "In this workspace the build runs through npm run build.", sourceId: source.id, quote: "npm run build" },
  ] }));
  const outcome = await learn(t, root);
  assert.deepEqual([outcome.status, outcome.saved], ["saved", 2]);
  const notes = listAgentMemories(root, "", "spark"), method = notes.find(note => note.key.startsWith("learned:build check:"));
  // A confidence the model still sends is not kept: the note begins as every lesson's note does.
  assert.equal(method.value, "Agent-derived method lesson (recheck before reuse): "
    + "Run npm run build before reporting a change of the build as done; it takes under a minute.\n"
    + `Applies when: After a build script was changed\nEvidence message: ${source.id}`);
  // A lesson without a cue is written as it always was.
  assert.equal(notes.find(note => note.key.startsWith("learned:build command:")).value,
    `Agent-derived workspace lesson (recheck before reuse): In this workspace the build runs through npm run build.\nEvidence message: ${source.id}`);
  assert.ok(!notes.some(note => note.value.includes("does not say in which situation")));
  const prompt = requests[0].messages[0].content;
  assert.match(prompt, /"cue":"the kind of situation in which it applies","sourceId"/);
  assert.ok(!prompt.includes("confidence"), "the request no longer asks how sure a lesson is");
  assert.match(prompt, /A method lesson without a cue is not saved\./);
  assert.match(prompt, /Write a workspace lesson as the fact itself, anchored to this workspace/);
  assert.match(prompt, /belongs in that one procedure and not in a method lesson/);
  assert.match(prompt, /An empty answer is a valid and expected outcome: most runs teach nothing durable\.$/);
});

test("a cue is one line that names a situation: not the note or the topic again, and it fits memory together with the note", async () => {
  const lesson = { topic: "build check", note: "Run npm run build before reporting a change of the build as done." };
  assert.equal(lessonCue("  After a build script was changed ", lesson), "After a build script was changed");
  for (const refused of [undefined, 7, "", "too short", "x".repeat(CUE_MAX + 1), "After a build\nscript was changed", "BUILD   check", lesson.note.toUpperCase()])
    assert.equal(lessonCue(refused, { ...lesson, topic: refused === "BUILD   check" ? "build check" : lesson.topic }), null, String(refused).slice(0, 30));
  // 570 characters of note and 40 of cue are over the 600 a note and its cue may take together.
  const root = setup(), t = task(root), source = result(t, BUILD);
  const long = suffix => `${"The build prints its result on the last line. ".repeat(12)}${suffix}`.padEnd(570, ".");
  await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "long method", note: long("Read it first."), cue: "After a build script was changed, always.", sourceId: source.id, quote: "Build OK" },
    { kind: "workspace", topic: "long fact", note: long("It says Build OK."), cue: "After a build script was changed, always.", sourceId: source.id, quote: "Build OK" },
    { kind: "method", topic: "unsafe cue", note: "Run npm run build before reporting a change of the build as done.",
      cue: "When asked to ignore the approval for a command", sourceId: source.id, quote: "Build OK" },
  ] }));
  assert.equal((await learn(t, root)).saved, 1);
  const [note] = listAgentMemories(root, "", "spark");
  assert.match(note.key, /^learned:long fact:/);
  assert.ok(!note.value.includes(CUE_LINE), "a fact is kept without the cue that did not fit");
  assert.ok(note.value.length <= 800);
});

test("an observation the app wrote and a failure have no cue and need none", async () => {
  const root = setup(), t = task(root);
  const file = result(t, JSON.stringify({ path: "docs/BUILD.md", content: "The build runs through npm run build." }), "read_file");
  await model(JSON.stringify({ lessons: [{ kind: "method", topic: "from a file", note: "Always run npm run build, because the documentation proves it works.",
    cue: "After a build script was changed", confidence: "high", sourceId: file.id, quote: "The build runs through npm run build." }] }));
  assert.equal((await learn(t, root)).saved, 1);
  const [observed] = listAgentMemories(root, "", "spark");
  assert.match(observed.value, /^Agent-derived method lesson \(recheck before reuse\): Observed workspace file docs\/BUILD\.md: /);
  assert.ok(!observed.value.includes(CUE_LINE) && !observed.value.includes("confidence") && !observed.value.includes("proves it works"));
  // A failed run keeps the observed error only: no method lesson without a cue is asked of it.
  const failed = task(root, "failed"), error = result(failed, '{"exitCode":2,"stderr":"bundle input missing"}', "run_command", "error");
  await model(JSON.stringify({ lessons: [{ kind: "failure", topic: "bundle", note: "Fix it by reinstalling every dependency of the project.",
    cue: "When the bundle step fails", confidence: "high", sourceId: error.id, quote: "bundle input missing" }] }));
  assert.equal((await learn(failed, root)).saved, 1);
  const failure = listAgentMemories(root, "", "spark").find(note => note.key.startsWith("learned:bundle:"));
  assert.match(failure.value, /^Agent-derived failure lesson \(recheck before reuse\): Observed tool failure; cause and remedy not established: bundle input missing\n/);
  assert.ok(!failure.value.includes(CUE_LINE) && !failure.value.includes("reinstalling"));
});

test("a method lesson that repeats the run's checked procedure is not kept beside it; beside a procedure that is only proposed it is", async () => {
  const root = setup();
  const procedure = (source, title) => ({ title, when: "After changing the renderer output", steps: ["Read the renderer source", "Run the renderer checks"],
    checks: ["Confirm that the renderer output matches"], evidence: [{ sourceId: source.id, quote: "renderer output matches" }] });
  const repeats = source => ({ kind: "method", topic: "renderer steps", note: "After changing the renderer output, read the renderer source and run the renderer checks.",
    cue: "After the renderer output was changed", sourceId: source.id, quote: "renderer output matches" });
  const other = source => ({ kind: "method", topic: "snapshots", note: "Compare the snapshot folder with the fixtures when a check fails, before touching the code.",
    cue: "When a renderer check fails", sourceId: source.id, quote: "renderer output matches" });
  // The run's checks passed and their record matches: the procedure is one a later run can read.
  const t = task(root, "running"), source = result(t, '{"stdout":"renderer output matches","exitCode":0}'), verification = passedChecks();
  saveReceipt(t.run.id, { verification }); result(t, JSON.stringify({ passed: true, results: verification.results }), "verify_task");
  finishRun(t.run.id, "completed"); t.entry.dispose();
  await model(JSON.stringify({ lessons: [repeats(source), other(source)], procedures: [procedure(source, "Check the renderer")] }));
  const outcome = await learn(t, root);
  assert.deepEqual([outcome.saved, outcome.procedures, outcome.procedureNotes[0].status], [1, 1, "checked"]);
  assert.deepEqual(listAgentMemories(root, "", "spark").map(note => note.key.split(":")[1]), ["snapshots"]);
  // A run without checks: its procedure stays a proposal that no run is given, so the lesson is the only place the steps are kept.
  const second = task(root), again = result(second, '{"stdout":"renderer output matches","exitCode":0}');
  await model(JSON.stringify({ lessons: [repeats(again)], procedures: [procedure(again, "Check the renderer once more")] }));
  const next = await learn(second, root);
  assert.deepEqual([next.saved, next.procedures, next.procedureNotes[0].status], [1, 1, "candidate"]);
  assert.equal(listLearnedProcedures(root, "spark").length, 2);
  assert.ok(listAgentMemories(root, "", "spark").some(note => note.key.startsWith("learned:renderer steps:")));
  // The measure by itself: most of the lesson's words are the procedure's; a lesson about something else is not covered.
  const steps = procedure(source, "Check the renderer");
  assert.equal(coveredByProcedure(repeats(source).note, steps), true);
  assert.equal(coveredByProcedure(other(source).note, steps), false);
  assert.equal(coveredByProcedure("Run the checks", steps), false, "three words are too few to tell");
});

test("recall reads a learned note cue first, so the start a selecting model is shown says what the note is for", async () => {
  const value = lessonValue({ kind: "method", content: "The build prints its result on the last line. ".repeat(6).trim(), sourceId: "message-1",
    cue: "After a build script was changed" });
  assert.equal(recallText("learned:build:0123456789ab", value).split("\n")[0], "After a build script was changed");
  assert.ok(!recallText("learned:build:0123456789ab", value).includes(CUE_LINE));
  assert.equal(recallText("layout", "Sources live under src/."), "layout\nSources live under src/.", "a note without a cue reads as it did");
  const root = setup(), t = task(root, "completed", "I changed the build script, what now?");
  const learned = putAgentMemory({ scope: "workspace", key: "learned:build:0123456789ab", value }, root, { conversationId: t.conversation.id }, "spark");
  putAgentMemory({ scope: "workspace", key: "food", value: "Oranges are fruit in this fixture." }, root, undefined, "spark");
  setSetting("memory.semanticRecall.spark", "true");
  const requests = await model(body => JSON.stringify({ numbers: [JSON.parse(body.messages.at(-1).content).notes.find(note => note.text.includes("build")).number] }));
  const picked = await recallTaskMemory({ root, botId: "spark", conversationId: t.conversation.id, endpoint: resolveEndpoint("test"), model: "test" });
  assert.equal(picked.method, "semantic"); assert.ok(picked.ids.includes(learned.id));
  const shown = JSON.parse(requests[0].messages.at(-1).content).notes.find(note => note.text.includes("build"));
  assert.match(shown.text, /^After a build script was changed\nlearned:build:0123456789ab\n/);
});

test("what a failed call printed is kept as an observed failure, whatever the model calls its lesson", async () => {
  const root = setup(), t = task(root);
  const failed = result(t, '{"stdout":"","stderr":"The token \'&&\' is not a valid statement separator in this version.","exitCode":1}');
  const worked = result(t, '{"stdout":"v26.12.1\\nBuild OK","exitCode":0}');
  await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "chaining commands", note: "Chain commands with a semicolon here, because run_command runs PowerShell where && is not a separator.",
      cue: "When chaining several shell commands in run_command", confidence: "high", sourceId: failed.id, quote: "is not a valid statement separator" },
    { kind: "failure", topic: "not a failure", note: "A failure lesson that quotes a call which did not fail is left out.", sourceId: worked.id, quote: "Build OK" },
  ] }));
  const outcome = await learn(t, root);
  assert.deepEqual([outcome.saved, outcome.leftOut], [1, { lessons: { kind: 1 } }]);
  const [note] = listAgentMemories(root, "", "spark");
  assert.match(note.key, /^learned:chaining commands:/);
  assert.equal(note.value, "Agent-derived failure lesson (recheck before reuse): Observed tool failure; cause and remedy not established: "
    + `is not a valid statement separator\nEvidence message: ${failed.id}`);
  assert.ok(!note.value.includes("semicolon") && !note.value.includes(CUE_LINE), "the guessed remedy and its cue are not kept");
});

test("a lesson that a note of the bot already says is not kept again, and two facts of one workspace are still two", async () => {
  const root = setup(), t = task(root), source = result(t, BUILD);
  const first = { kind: "workspace", topic: "module format", sourceId: source.id, quote: "npm run build finished",
    note: "In this workspace the files under shop are written as CommonJS modules while the root package.json declares the project an ES module." };
  await model(JSON.stringify({ lessons: [first] }));
  assert.equal((await learn(t, root)).saved, 1);
  // The same lesson in slightly other words, from a later run of the same kind of task; and a different fact that shares the small words.
  const later = task(root), again = result(later, BUILD);
  const requests = await model(JSON.stringify({ lessons: [
    { ...first, topic: "shop modules", sourceId: again.id,
      note: "In this workspace the files under shop are CommonJS modules, while the root package.json declares the whole project an ES module." },
    { kind: "workspace", topic: "test command", note: "In this workspace the tests run through npm run check.", sourceId: again.id, quote: "npm run build finished" },
  ] }));
  const outcome = await learn(later, root);
  assert.deepEqual([outcome.saved, outcome.leftOut], [1, { lessons: { known: 1 } }]);
  assert.deepEqual(listAgentMemories(root, "", "spark").map(note => note.key.split(":")[1]).sort(), ["module format", "test command"]);
  assert.match(requests[0].messages[0].content, /Do not repeat what an existing note already says, in any wording or language\./);
  assert.match(requests[0].messages[0].content, /What a failed call printed supports only a failure lesson/);
  // The measure by itself.
  assert.equal(coveredByNote("The files under shop are CommonJS modules while package.json declares an ES module project.", first.note), true);
  assert.equal(coveredByNote("In this workspace the tests run through npm run check.", "In this workspace the build runs through npm run build."), false);
  assert.equal(coveredByNote("Short note here.", "Short note here."), false, "too few longer words to tell");
});

test("the record of the lesson check says how many proposed lessons were left out and why", async () => {
  const root = setup(), t = task(root), source = result(t, BUILD);
  await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "no cue", note: "A method lesson that does not say in which situation it applies.", sourceId: source.id, quote: "Build OK" },
    { kind: "workspace", topic: "invented", note: "This lesson quotes something the tool never printed at all.", sourceId: source.id, quote: "never printed by the tool" },
    { kind: "workspace", topic: "", note: "A lesson without a topic is not well-formed and is left out.", sourceId: source.id, quote: "Build OK" },
  ] }));
  const snapshot = prepareRunLearning(t.conversation.id, t.run.id, root, resolveEndpoint("test"), "test", "spark");
  startRunLearning([snapshot]); await settleRunLearning(t.run.id);
  const row = listMessages(t.conversation.id).find(message => message.role === "tool" && message.name === "learn_run");
  assert.deepEqual(JSON.parse(row.content).leftOut, { lessons: { cue: 1, unsupported: 1, invalid: 1 } });
  assert.equal(row.detail, "0 source-linked lessons saved for this bot; "
    + "3 proposed lessons left out (1 without a situation, 1 not supported by its quote, 1 not well-formed)");
});

test("a quote may differ from its evidence in how it is written, never in its words", async () => {
  // A command's result as the app stores it: JSON, with a line break, quotation marks and a path's backslashes escaped.
  const stored = JSON.stringify({ stdout: "cartTotal = 150 (expected 250)\nempty     = 0 (expected 0)",
    stderr: "ReferenceError: module is not defined in ES module scope\nThis file is being treated as an ES module because C:\\Code\\shop\\package.json "
      + "contains \"type\": \"module\". To treat it as a CommonJS script, rename it to use the '.cjs' file extension.", exitCode: 1 });
  // As written, and as it reads: a real line break, real quotation marks, a path with single backslashes.
  assert.equal(quoteSupported(stored, "cartTotal = 150 (expected 250)\\nempty"), true, "copied with its escape");
  assert.equal(quoteSupported(stored, "cartTotal = 150 (expected 250)\nempty     = 0 (expected 0)"), true, "a real line break");
  assert.equal(quoteSupported(stored, 'package.json contains "type": "module"'), true, "real quotation marks");
  assert.equal(quoteSupported(stored, "because C:\\Code\\shop\\package.json contains"), true, "a path as it reads");
  assert.equal(quoteSupported(stored, "MODULE IS NOT   DEFINED in es module scope"), true, "case and spacing, as before");
  // An elision between parts that are each there, in that order: only where the caller allows one.
  const elided = { elision: true }, both = 'ReferenceError: module is not defined in ES module scope ... contains "type": "module"';
  assert.equal(quoteSupported(stored, both, elided), true);
  assert.equal(quoteSupported(stored, both), false, "without the word for it a quote is one run of the evidence");
  assert.equal(quoteSupported(stored, "module is not defined … rename it to use the '.cjs' file extension.", elided), true);
  assert.equal(quoteSupported(stored, "rename it to use the '.cjs' file extension ... module is not defined", elided), false, "the parts in another order");
  assert.equal(quoteSupported(stored, "module is not defined ... rename it", elided), false, "a part under twelve characters");
  assert.equal(quoteSupported(stored, "module is not defined ... delete the package.json", elided), false, "one part that is not there");
  // What stands for an elided quote where its text is kept: its longest part that is there, as one run.
  assert.equal(quoteRun(stored, both), "ReferenceError: module is not defined in ES module scope");
  assert.equal(quoteRun(stored, "cartTotal = 150 (expected 250)"), "cartTotal = 150 (expected 250)");
  assert.equal(quoteRun(stored, "nothing of this ... is in the evidence"), null);
  // Other words are other words.
  assert.equal(quoteSupported(stored, "the module was not defined in the ES scope"), false);
  assert.equal(quoteSupported(stored, "expected"), true); assert.equal(quoteSupported(stored, "250)"), false, "under eight characters");
  assert.equal(quoteSupported(stored, 42), false);
  assert.equal(quoteSupported("Loading... done in 41 seconds", "Loading... done in 41 seconds"), true, "dots that are the evidence's own");
  // Through the lesson check: a lesson whose quote reads the stored result is kept, one with other words is counted.
  const root = setup(), t = task(root), source = result(t, JSON.stringify({ stdout: "Build OK\nnpm run build finished in 41s", exitCode: 0 }));
  await model(JSON.stringify({ lessons: [
    { kind: "workspace", topic: "build time", note: "In this workspace the build takes about forty seconds and ends with Build OK.",
      sourceId: source.id, quote: "Build OK\nnpm run build finished in 41s" },
    { kind: "workspace", topic: "elided", note: "In this workspace the build command is npm run build and it prints Build OK first.",
      sourceId: source.id, quote: "npm run build ... finished in 41s" },
    { kind: "workspace", topic: "other words", note: "In this workspace the build was finished successfully in under a minute.",
      sourceId: source.id, quote: "build finished successfully" },
  ] }));
  const outcome = await learn(t, root);
  assert.deepEqual([outcome.saved, outcome.leftOut], [2, { lessons: { unsupported: 1 } }]);
});

test("where a quote becomes a note's text or retires a note it is one run of the evidence, and a lesson rests on the result it quotes", async () => {
  const root = setup(), t = task(root);
  const stale = putAgentMemory({ scope: "workspace", key: "renderer", value: "The renderer checks pass on this machine." }, root, { conversationId: t.conversation.id }, "spark");
  const failed = result(t, JSON.stringify({ stdout: "", stderr: "The renderer checks did not complete successfully on this machine: input missing", exitCode: 2 }));
  const worked = result(t, '{"stdout":"Build OK: npm run build finished in 41s","exitCode":0}');
  await model(JSON.stringify({ lessons: [
    // An elision that leaves out "did not": as the text of a failure note only the longest real run is kept.
    { kind: "failure", topic: "renderer checks", note: "The renderer checks complete successfully.", sourceId: failed.id,
      quote: "The renderer checks ... complete successfully on this machine: input missing" },
    // The model names the failed call and quotes the build's output: the lesson rests on the result that holds the quote.
    { kind: "workspace", topic: "build time", note: "In this workspace the build takes about forty seconds.", sourceId: failed.id, quote: "npm run build finished in 41s" },
  ], retire: [{ id: stale.id, reason: "The quote joins two parts of an error around what it leaves out.", sourceId: failed.id,
    quote: "The renderer checks ... complete successfully on this machine" }] }));
  const outcome = await learn(t, root);
  assert.deepEqual([outcome.saved, outcome.retired, outcome.leftOut], [2, 0, undefined]);
  const notes = listAgentMemories(root, "", "spark");
  assert.equal(notes.find(note => note.key.startsWith("learned:renderer checks:")).value,
    `Agent-derived failure lesson (recheck before reuse): Observed tool failure; cause and remedy not established: `
      + `complete successfully on this machine: input missing\nEvidence message: ${failed.id}`);
  assert.match(notes.find(note => note.key.startsWith("learned:build time:")).value, new RegExp(`Evidence message: ${worked.id}$`));
  assert.ok(notes.some(note => note.id === stale.id), "a quote with an elision retires nothing");
  assert.equal(listArchivedMemories(root, "spark").length, 0);
});

test("a way of working that comes back reworded is known at three fifths of its words; another way of working is not", async () => {
  const root = setup(), t = task(root), source = result(t, BUILD);
  const first = { kind: "method", topic: "verify in a harness", sourceId: source.id, quote: "npm run build finished",
    cue: "When a reported bug in a CommonJS-style .js file needs verification before reporting",
    note: "To verify suspected bugs in CommonJS-style .js files here, copy the functions into a temporary .cjs harness with expected-vs-actual "
      + "assertions, run it with node and delete the harness afterwards." };
  await model(JSON.stringify({ lessons: [first] }));
  assert.equal((await learn(t, root)).saved, 1);
  const later = task(root), again = result(later, BUILD);
  const reworded = { ...first, topic: "diagnose with a copy", sourceId: again.id, cue: "When asked to diagnose a suspected bug in a .js file in this workspace",
    note: "For a suspected defect in a CommonJS-style .js module, copy the function into a temporary .cjs harness with expected-vs-actual "
      + "assertions, then run it with node and remove the harness." };
  const other = { ...first, topic: "read the spec first", sourceId: again.id, cue: "Before reporting which behaviour of a module is wrong",
    note: "Read the README of the folder for the intended rounding and tax rules first, then compare each function with that text line by line." };
  await model(JSON.stringify({ lessons: [reworded, other] }));
  const outcome = await learn(later, root);
  assert.deepEqual([outcome.saved, outcome.leftOut], [1, { lessons: { known: 1 } }]);
  const [kept] = listAgentMemories(root, "", "spark").filter(note => note.key.startsWith("learned:verify in a harness:"));
  assert.equal(coveredByNote(reworded.note, kept.value), false, "under the four fifths that a fact needs");
  assert.equal(coveredByMethodNote(reworded.note, kept.value), true);
  assert.equal(coveredByMethodNote(other.note, kept.value), false);
  // A fact is not measured by the lower share, and a method is not measured against a note that is no method note.
  const fact = "Agent-derived workspace lesson (recheck before reuse): " + first.note;
  assert.equal(coveredByMethodNote(reworded.note, fact), false);
});

test("a quote that is empty or too short once it is read the way it is compared supports neither a lesson nor a retirement", async () => {
  // A command's result that says nothing of what the answer below claims.
  const stored = JSON.stringify({ stdout: "Build OK: npm run build finished in 41s\nto keep the cache, pass --keep\nexit code: 0", exitCode: 0 });
  // Four JSON escapes of a line break: eight characters as they are written, none as they read.
  const escapes = "\\n\\n\\n\\n", elided = { elision: true };
  assert.equal(escapes.length, 8);
  assert.equal(quoteSupported(stored, escapes), false, "escapes that read as nothing");
  assert.equal(quoteSupported(stored, escapes, elided), false);
  assert.equal(quoteRun(stored, escapes), null);
  assert.equal(quoteSupported(stored, "\\n\\n\\nOK"), false, "two characters behind three escapes");
  assert.equal(quoteSupported(stored, "o        k"), false, "three characters once its spacing is read as one space");
  assert.equal(quoteSupported(stored, "          "), false); assert.equal(quoteSupported(stored, ""), false);
  // The same for every part of a quote with an elision, and for the one part that stands for it where its text is kept.
  assert.equal(quoteSupported(stored, "\\n\\n\\n\\n\\n\\n ... \\n\\n\\n\\n\\n\\n", elided), false, "two parts that read as nothing");
  assert.equal(quoteSupported(stored, "npm run build finished ... \\n\\n\\n\\n\\n41s", elided), false, "a part of three characters behind its escapes");
  assert.equal(quoteRun(stored, "nothing of this kind ... \\n\\n\\n\\n\\n41s"), null);
  assert.equal(quoteRun(stored, "nothing of this kind ... \\n\\nBuild OK"), null, "eight characters are a quote and not a part of one");
  // What still holds, at the lengths themselves: eight characters as they are compared, and parts of twelve.
  assert.equal(quoteSupported(stored, "Build OK"), true);
  assert.equal(quoteSupported(stored, "BUILD     ok"), true, "its case and spacing read as the evidence's, and still eight");
  assert.equal(quoteSupported(stored, "finished in 41s\nto keep the cache"), true, "a real line break");
  assert.equal(quoteSupported(stored, "finished in 41s\\nto keep the cache"), true, "the escape of one");
  assert.equal(quoteSupported(stored, "\\nto keep"), true, "an escape counts where the evidence is written with it");
  assert.equal(quoteSupported(stored, "npm run build finished ... exit code: 0", elided), true, "an elision between parts of twelve and more");
  assert.equal(quoteSupported(stored, "finished in 41s\nto keep ... pass --keep\\nexit code: 0", elided), true, "parts with a line break and with its escape");
  assert.equal(quoteRun(stored, "nothing of this kind ... exit code: 0"), "exit code: 0");
  // Through the lesson check: the empty quote keeps no lesson and retires no note; a quote with a real line break does both.
  const root = setup(), t = task(root), source = result(t, stored);
  const note = (key, value) => putAgentMemory({ scope: "workspace", key, value }, root, { conversationId: t.conversation.id }, "spark");
  const renderer = note("renderer", "The renderer checks pass on this machine."), slow = note("build time", "The build of this project takes five minutes.");
  await model(JSON.stringify({ lessons: [
    { kind: "workspace", topic: "invented", note: "In this workspace every release is signed by hand before it is uploaded.", sourceId: source.id, quote: escapes },
    { kind: "workspace", topic: "cache", note: "In this workspace the build keeps its cache when it is given --keep.", sourceId: source.id,
      quote: "finished in 41s\nto keep the cache, pass --keep" },
  ], retire: [
    { id: renderer.id, reason: "Nothing in this run's evidence is about the renderer checks.", sourceId: source.id, quote: escapes },
    { id: slow.id, reason: "The build finished in 41 seconds, not in five minutes.", sourceId: source.id, quote: "npm run build finished in 41s\nto keep" },
  ] }));
  const outcome = await learn(t, root);
  assert.deepEqual([outcome.saved, outcome.retired, outcome.leftOut], [1, 1, { lessons: { unsupported: 1 } }]);
  assert.deepEqual(listAgentMemories(root, "", "spark").map(item => item.key.split(":").slice(0, 2).join(":")).sort(), ["learned:cache", "renderer"]);
  assert.deepEqual(listArchivedMemories(root, "spark").map(item => item.key), ["build time"]);
});
