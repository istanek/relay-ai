import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, finishRun, saveReceipt, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { listAgentMemories, putAgentMemory } from "../lib/memory/agentMemory.ts";
import { learnFromRun } from "../lib/memory/learning.ts";
import { cancelRunLearning, settleRunLearning } from "../lib/memory/runLearning.ts";
import { listLearnedProcedures } from "../lib/memory/learnedProcedures.ts";
import { recallTaskMemory } from "../lib/memory/memoryRecall.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { coveredByProcedure, lessonConfidence, lessonCue, lessonValue, recallText, CUE_LINE, CUE_MAX } from "../lib/memory/lessonShape.ts";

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
  // The run had no acceptance checks, so the model's "high" is kept as "medium".
  assert.equal(method.value, "Agent-derived method lesson (recheck before reuse; confidence medium): "
    + "Run npm run build before reporting a change of the build as done; it takes under a minute.\n"
    + `Applies when: After a build script was changed\nEvidence message: ${source.id}`);
  // A lesson without a cue and without a confidence is written as it always was.
  assert.equal(notes.find(note => note.key.startsWith("learned:build command:")).value,
    `Agent-derived workspace lesson (recheck before reuse): In this workspace the build runs through npm run build.\nEvidence message: ${source.id}`);
  assert.ok(!notes.some(note => note.value.includes("does not say in which situation")));
  const prompt = requests[0].messages[0].content;
  assert.match(prompt, /"cue":"the kind of situation in which it applies","confidence":"high"\|"medium"\|"low"/);
  assert.match(prompt, /A method lesson without a cue is not saved\./);
  assert.match(prompt, /Write a workspace lesson as the fact itself, anchored to this workspace/);
  assert.match(prompt, /belongs in that one procedure and not in a method lesson/);
  assert.match(prompt, /An empty answer is a valid and expected outcome: most runs teach nothing durable\.$/);
});

test("a high confidence stands only for a run whose acceptance checks passed, and a word that is none of the three is left out", async () => {
  const root = setup(), t = task(root, "running"), source = result(t, BUILD);
  saveReceipt(t.run.id, { verification: passedChecks() }); finishRun(t.run.id, "completed"); t.entry.dispose();
  await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "checked", note: "Run npm run build after every change of the build script and read its last line.",
      cue: "After a build script was changed", confidence: " High ", sourceId: source.id, quote: "Build OK" },
    { kind: "method", topic: "unsure", note: "The build may take longer on a cold cache, so wait a minute before calling it stuck.",
      cue: "While waiting for a long build", confidence: "certain", sourceId: source.id, quote: "finished in 41s" },
  ] }));
  assert.equal((await learn(t, root)).saved, 2);
  const notes = listAgentMemories(root, "", "spark");
  assert.match(notes.find(note => note.key.startsWith("learned:checked:")).value, /^Agent-derived method lesson \(recheck before reuse; confidence high\): /);
  assert.match(notes.find(note => note.key.startsWith("learned:unsure:")).value, /^Agent-derived method lesson \(recheck before reuse\): /);
  assert.deepEqual([lessonConfidence("high", false), lessonConfidence("high", true), lessonConfidence("LOW", false), lessonConfidence("medium", true)],
    ["medium", "high", "low", "medium"]);
  assert.deepEqual([lessonConfidence(undefined, true), lessonConfidence(3, true), lessonConfidence("sure", true)], [undefined, undefined, undefined]);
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

test("an observation the app wrote and a failure have neither a cue nor a confidence, and need none", async () => {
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
    cue: "After a build script was changed", confidence: "low" });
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
