import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { closeDb, createConversation, addMessage, finishRun, saveContract } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { EVIDENCE_BUDGET, reviewAnswer, reviewVerdict } from "../lib/review/typesafe.ts";
import { EARLIER_ROWS, FEW_TOOL_ROWS, reviewEvidence } from "../lib/review/reviewEvidence.ts";
import { REVIEW_LOG_BYTES, reviewLogFields } from "../lib/review/reviewLog.ts";
import { GAP_ORDER, blockingGaps } from "../lib/review/reviewCoverage.ts";
import { LEAN_MASS, PROBLEM_LEAN, REVIEW_THRESHOLDS, choiceDecision, negativeLeans, noulDecision, reviewGapNotes } from "../lib/review/reviewPresentation.ts";
import { scrub } from "../lib/platform/log.ts";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Step 12 (b) and (c): a follow-up's review gets the earlier runs' tool results when its own run has few, and every
 * review writes one review.finished log line with ids and numbers only.
 */
const originalEnv = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
const N = p => ({ kind: "noul", value: p, confidence: null, decision: noulDecision(p) });
const C = (option, p, options = ["met", "unmet", "not_shown"].includes(option) ? ["met", "unmet", "not_shown"] : ["provides_outcome", "explains_blocker", "other"]) => {
  const rest = (1 - p) / 2, probabilities = Object.fromEntries(options.map(name => [name, name === option ? p : rest])), confidence = Math.max(0, Math.min(1, (3 * p - 1) / 2));
  return { kind: "choice", value: option, probabilities, confidence, decision: choiceDecision(option, probabilities, confidence) };
};
let rowId = 0;
/** One tool call and its result, as the run loop stores them. */
const call = (name, args, result, state = "done") => {
  const id = `c${++rowId}`;
  return [{ id: `a${rowId}`, role: "assistant", name: "", content: "", created: rowId, state: "done", tool_calls: JSON.stringify([{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }]) },
    { id: `t${rowId}`, role: "tool", name, content: typeof result === "string" ? result : JSON.stringify(result), created: rowId, state, tool_call_id: id }];
};

test("earlier runs' results fill only what a follow-up's few results leave, marked earlier_run and never limiting the verdict", () => {
  const earlier = [...call("edit_file", { path: "config.json" }, { path: "config.json", replaced: true, verified: true }), ...call("read_file", { path: "config.json" }, { text: '"port": 8080' })];
  const none = reviewEvidence([], 18000, text => text, earlier);
  assert.deepEqual(none.evidence.map(item => [item.id, item.tool, item.earlier_run]), [["evidence_1", "edit_file", true], ["evidence_2", "read_file", true]]);
  assert.equal(JSON.parse(none.evidence[0].requested_action).path, "config.json", "the earlier call is paired with its result by id");
  assert.deepEqual(none.gaps, []); assert.equal(none.earlierRuns, 2); assert.equal(none.earlierOmitted, 0);
  assert.deepEqual(none.index.map(item => item.earlier_run), [true, true]);
  // The run's own results come after the earlier ones and keep exactly what they get without them.
  const own = call("run_command", { command: "type config.json" }, { exitCode: 0, stdout: '"port": 8080' });
  const both = reviewEvidence(own, 18000, text => text, earlier), alone = reviewEvidence(own);
  assert.deepEqual(both.evidence.map(item => item.id), ["evidence_1", "evidence_2", "evidence_3"]);
  assert.deepEqual({ ...both.evidence[2], id: "evidence_1" }, alone.evidence[0]);
  assert.equal("earlier_run" in both.evidence[2], false);
  // A run with more than a few results of its own is judged on them alone, as before.
  const busy = Array.from({ length: FEW_TOOL_ROWS + 1 }, (_, index) => call("read_file", { path: `f${index}` }, { text: "x" })).flat();
  const judged = reviewEvidence(busy, 18000, text => text, earlier);
  assert.equal(judged.evidence.length, FEW_TOOL_ROWS + 1); assert.equal(judged.earlierRuns, 0); assert.deepEqual(judged.gaps, []);
  // Only the newest EARLIER_ROWS earlier results are considered; the rest are an informational gap.
  const many = Array.from({ length: EARLIER_ROWS + 3 }, (_, index) => call("read_file", { path: `old${index}` }, { text: `line ${index}` })).flat();
  const newest = reviewEvidence([], 18000, text => text, many);
  assert.equal(newest.earlierRuns, EARLIER_ROWS); assert.equal(newest.earlierOmitted, 3); assert.deepEqual(newest.gaps, ["earlier_runs_omitted"]);
  assert.equal(JSON.parse(newest.evidence[0].requested_action).path, "old3", "the oldest three are the ones left out");
  // A large earlier result shares only the leftover budget and is excerpted without marking this run's evidence shortened.
  const large = call("run_command", { command: "npm test" }, { stdout: `${"ok\n".repeat(9000)}FAIL parser.test.js\n${"ok\n".repeat(9000)}` });
  const shared = reviewEvidence(own, 18000, text => text, large);
  assert.equal(shared.evidence[0].earlier_run, true); assert.equal(shared.evidence[0].excerpted, true); assert.match(shared.evidence[0].result, /FAIL parser\.test\.js/, "the failure line survives the excerpt");
  assert.deepEqual(shared.gaps, ["earlier_runs_omitted"]); assert.ok(shared.suppliedBytes <= 18000);
  // Too little left to excerpt: the earlier result is left out instead of a placeholder. Since 2026-11-13 an entry's own bytes
  // count against the budget beside its result (the owner's decision), so the read that fills it is that much shorter.
  const full = call("read_file", { path: "big" }, { text: "y".repeat(17800) });
  const crowded = reviewEvidence(full, 18000, text => text, earlier);
  assert.equal(crowded.earlierRuns, 0); assert.equal(crowded.earlierOmitted, 2); assert.deepEqual(crowded.gaps, ["earlier_runs_omitted"]);
  assert.ok(crowded.evidence.every(item => !item.result.startsWith("[Evidence omitted")));
  // A failed earlier attempt retried identically in this run is superseded by the retry.
  const failed = call("write_file", { path: "report.txt", content: "x" }, { error: "EBUSY" }, "error"), retried = call("write_file", { path: "report.txt", content: "x" }, { verified: true });
  const retry = reviewEvidence(retried, 18000, text => text, failed);
  assert.equal(retry.evidence[0].superseded_by, "evidence_2");
  // The gap is informational: favorable judgments stay supported, and the receipt names it.
  assert.deepEqual(blockingGaps(["earlier_runs_omitted"], ["addresses_request", "unsupported_completion", "research_grounded", "criterion_1"]), []);
  const verdict = reviewVerdict({ addresses_request: C("provides_outcome", .96), unsupported_completion: N(.02), criterion_1: C("met", .9) }, ["earlier_runs_omitted"]);
  assert.equal(verdict.status, "supported");
  assert.deepEqual(reviewGapNotes({ status: "supported", gaps: ["earlier_runs_omitted"], answers: { addresses_request: C("provides_outcome", .96), unsupported_completion: N(.02) }, probabilities: {}, coverage: "excerpted" }),
    ["earlier runs' tool results omitted or shortened (informational)"]);
});

test("a spent argument budget never makes one action supersede another, and earlier runs' newest actions get what is left", () => {
  const big = "x".repeat(5000), lint = { command: "npm run lint", exitCode: 1, stdout: "3 problems (3 errors)", stderr: "" }, tests = { command: "npm test", exitCode: 0, stdout: "12 passed", stderr: "" };
  const writes = (prefix) => ["a", "b", "c"].flatMap(name => call("write_file", { path: `${prefix}${name}.js`, content: big }, { path: `${prefix}${name}.js`, bytes: 5000, verified: true }));
  // This run's three large writes take the whole argument budget: the earlier lint and test both get "".
  const crowded = reviewEvidence(writes(""), 18000, text => text, [...call("run_command", { command: "npm run lint" }, lint), ...call("run_command", { command: "npm test" }, tests)]);
  const [failedLint, passedTests] = crowded.evidence;
  assert.deepEqual([failedLint.requested_action, passedTests.requested_action], ["", ""]);
  assert.equal(failedLint.superseded_by, undefined, "the failed lint is not replaced by the passing test");
  assert.ok(crowded.evidence.every(item => item.superseded_by === undefined));
  assert.deepEqual(crowded.gaps, ["actions_truncated", "earlier_runs_omitted"], "this run's shortened actions, and the earlier run's emptied ones");
  // A follow-up without results of its own: the earlier run's last actions keep theirs whole, its oldest are shortened.
  const followUp = reviewEvidence([], 18000, text => text, [...call("run_command", { command: "npm run lint" }, lint), ...call("run_command", { command: "npm test" }, tests), ...writes("docs/")]);
  assert.deepEqual(followUp.evidence.map(item => [item.tool, item.action_excerpted]), [["run_command", true], ["run_command", true], ["write_file", true], ["write_file", true], ["write_file", true]]);
  assert.deepEqual(followUp.evidence.slice(0, 2).map(item => item.requested_action), ["", ""], "the three newest writes took the budget");
  assert.ok(followUp.evidence.every(item => item.superseded_by === undefined)); assert.deepEqual(followUp.gaps, ["earlier_runs_omitted"]);
  const newest = reviewEvidence([], 18000, text => text, [...writes("docs/"), ...call("run_command", { command: "npm run lint" }, lint), ...call("run_command", { command: "npm test" }, tests)]);
  assert.deepEqual(newest.evidence.slice(-2).map(item => JSON.parse(item.requested_action).command), ["npm run lint", "npm test"], "the newest actions are whole");
  assert.ok(Buffer.byteLength(newest.evidence[0].requested_action) < Buffer.byteLength(newest.evidence[2].requested_action), "the oldest write gets what is left");
  assert.deepEqual(newest.gaps, ["earlier_runs_omitted"]);
  // The same action run again supersedes its failed attempts even where their excerpts differ, and spacing does not count.
  const failed = () => call("write_file", { path: "big.js", content: big }, { error: "EBUSY" }, "error");
  const passed = call("write_file", { path: "big.js", content: big }, { path: "big.js", bytes: 5000, verified: true });
  passed[0].tool_calls = passed[0].tool_calls.replace('{\\"path\\":\\"big.js\\"', '{ \\"path\\": \\"big.js\\"');
  const retried = reviewEvidence([...failed(), ...failed(), ...passed], 18000);
  assert.notEqual(retried.evidence[1].requested_action, retried.evidence[2].requested_action, "the last attempt got less of the argument budget");
  assert.deepEqual(retried.evidence.map(item => item.superseded_by), ["evidence_3", "evidence_3", undefined]);
  // Two different actions whose excerpts are equal (same start and end, another middle) stay apart.
  const variant = (middle, result, state) => call("write_file", { path: "same.js", content: `${big}${middle}${big}` }, result, state);
  const distinct = reviewEvidence([...variant("A", { error: "EBUSY" }, "error"), ...variant("B", { path: "same.js", bytes: 10001, verified: true })], 18000);
  assert.equal(distinct.evidence[0].requested_action, distinct.evidence[1].requested_action);
  assert.equal(distinct.evidence[0].superseded_by, undefined);
});

test("the harness's own rows of an earlier run (lessons, output and stream recovery) are not earlier-run evidence", () => {
  const harness = (name, result) => {
    const id = `${name}_${++rowId}`;
    return [{ id: `a${rowId}`, role: "assistant", name: "", content: "", created: rowId, state: "done", tool_calls: JSON.stringify([{ id, type: "function", function: { name, arguments: "{}" } }]) },
      { id: `t${rowId}`, role: "tool", name, content: JSON.stringify(result), created: rowId, state: "done", tool_call_id: id }];
  };
  const earlier = [...harness("recover_output", { detail: "cut off", noActionExecuted: true }), ...call("edit_file", { path: "config.json" }, { path: "config.json", replaced: true }),
    ...harness("recover_stream", { interrupted: true, incompleteCallsExecuted: false }), ...harness("learn_run", { saved: 1, retired: 0, status: "saved" })];
  const prepared = reviewEvidence([], 18000, text => text, earlier);
  assert.deepEqual(prepared.evidence.map(item => item.tool), ["edit_file"]);
  assert.equal(prepared.earlierRuns, 1); assert.equal(prepared.earlierOmitted, 0); assert.deepEqual(prepared.gaps, []);
  // This run's own recovery rows stay: they tell the reviewer that a cut-off response executed nothing.
  assert.deepEqual(reviewEvidence(harness("recover_output", { detail: "cut off", noActionExecuted: true })).evidence.map(item => item.tool), ["recover_output"]);
});

/**
 * A reviewer's browser run as the browser tool stores it (lib/integrations/browserTool.ts, fullReply and deltaReply): the page
 * opened, twelve single clicks each followed by a snapshot, and a reload that lost the draft. 26 results of about 80 kB, more than
 * the newest 24 results and the 48 kB that bounded the evidence until 2026-11-13 (the live run of 2026-11-12 sent 31 of 74 kB).
 */
const SESSION = { id: "b1", localStorage: "temporary; cleared when this session closes", sharedWithOtherRuns: false, sharedWithUserBrowser: false,
  persistenceCheck: "Change non-default data and reopen the same URL in this session. For preservation across an update, establish the data "
    + "before editing and check it afterwards. Default samples and an unchanged storage key do not prove persistence." };
const CONTROLS = Array.from({ length: 40 }, (_, index) => `[e${index + 1}] button: Control ${index + 1} of the mission panel`);
const NOTES = Array.from({ length: 50 }, (_, index) => `Mission note ${index + 1}: the panel keeps its state between steps.`);
const pageResult = (summary, counter, log, draft = true) => ({ summary, url: "index.html", title: "Mission control", ms: 120 + counter, browserSession: SESSION,
  page: ["viewport 1280x800 · scroll 0/2400", ...CONTROLS, "text:", `Counter: ${counter}`, ...(draft ? ["Draft: Alpha"] : []), ...NOTES, ...log].join("\n"),
  errors: [], errorCount: 0, failedRequests: [], blocked: [] });
function reviewerRun() {
  const log = [], rows = call("browser", { action: "open", url: "index.html" }, pageResult("Loaded index.html", 0, log));
  for (let round = 1; round <= 12; round++) {
    log.push(`Log ${round}: control ${round} pressed`);
    const summary = `Clicked e${round} (button: Control ${round} of the mission panel) · 2 new lines`;
    rows.push(...call("browser", { action: "click", ref: `e${round}` }, { summary, navigated: false, ms: 40, changed: `Counter: ${round}\n${log.at(-1)}`,
      removedLines: 1, newElements: [] }));
    rows.push(...call("browser", { action: "snapshot" }, pageResult("index.html", round, log)));
  }
  rows.push(...call("browser", { action: "reload" }, pageResult("Reloaded index.html", 12, log, false)));
  return rows;
}
/** A result's lines as the evidence reads them (JSON text breaks them at escaped newlines), and the lines an entry stands for. */
const linesOf = text => text.split(text.includes("\\n") ? "\\n" : "\n");
function represented(entry, evidence) {
  if (!entry.same_as) return { lines: linesOf(entry.result), kept: linesOf(entry.result), added: [] };
  const named = evidence.find(item => item.id === entry.same_as), { added, removed } = JSON.parse(entry.result), kept = linesOf(named.result);
  assert.equal(named.same_as, undefined, "one step: a repeat is never written against another repeat");
  for (const line of removed) { assert.ok(kept.includes(line), "a removed line is a line of the named entry"); kept.splice(kept.indexOf(line), 1); }
  return { lines: [...kept, ...added], kept, added };
}

test("a reviewer's single browser calls fit whole: a repeated page is its added and removed lines, and nothing is lost", () => {
  const rows = reviewerRun(), stored = rows.filter(row => row.role === "tool");
  assert.ok(stored.length > 24 && stored.reduce((sum, row) => sum + Buffer.byteLength(row.content), 0) > EVIDENCE_BUDGET, "over both former bounds");
  const prepared = reviewEvidence(rows, EVIDENCE_BUDGET), { evidence } = prepared;
  assert.equal(evidence.length, stored.length, "every result of the run has an entry");
  assert.deepEqual(prepared.gaps, []); assert.equal(prepared.omittedTools, 0); assert.ok(evidence.every(item => !item.excerpted));
  // Each entry stands for the whole result it records: the same lines, and the lines it keeps in the same order.
  evidence.forEach((entry, position) => {
    const original = linesOf(stored[position].content), { lines, kept, added } = represented(entry, evidence);
    assert.deepEqual([...lines].sort(), [...original].sort(), entry.id);
    assert.deepEqual(kept, original.filter(line => !added.includes(line)), `${entry.id}: the lines it keeps keep their order`);
  });
  // Every snapshot and the reload repeat the opened page; a click's two lines stay as the tool wrote them.
  const pages = evidence.filter(item => /"action":"(?:snapshot|reload)"/.test(item.requested_action));
  assert.equal(pages.length, 13); assert.ok(pages.every(item => item.same_as === "evidence_1"));
  assert.ok(evidence.filter(item => /"action":"click"/.test(item.requested_action)).every(item => item.same_as === undefined));
  // The draft the reload lost is named as removed, word for word: an absence stays visible.
  assert.ok(JSON.parse(evidence.at(-1).result).removed.includes("Draft: Alpha"));
  assert.ok(!represented(evidence.at(-1), evidence).lines.includes("Draft: Alpha"));
  // The results and the entries that carry them stay within the budget.
  assert.ok(evidence.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify({ ...item, requested_action: null })), 0) <= EVIDENCE_BUDGET);
});

test("without repeats each entry is its result as stored; past the budget the oldest results are left out, never shredded", () => {
  const distinct = Array.from({ length: 30 }, (_, index) => call("read_file", { path: `f${index}.txt` },
    { path: `f${index}.txt`, text: `${index} `.repeat(40) }));
  const plain = reviewEvidence(distinct.flat(), EVIDENCE_BUDGET);
  assert.deepEqual(plain.gaps, []); assert.ok(plain.evidence.every(item => !("same_as" in item)));
  assert.deepEqual(plain.evidence.map(item => item.result), distinct.map(([, result]) => result.content));
  // 80 logs of 3 kB: the budget holds the newest that it can give whole or as a real excerpt, and says the rest were left out.
  const logs = Array.from({ length: 80 }, (_, index) => call("run_command", { command: `step ${index}` },
    { exitCode: 0, stdout: `step ${index} ok\n`.repeat(200) }));
  const crowded = reviewEvidence(logs.flat(), EVIDENCE_BUDGET), kept = crowded.evidence.length;
  assert.ok(crowded.omittedTools > 0 && kept + crowded.omittedTools === 80); assert.deepEqual(crowded.gaps, ["evidence_truncated", "tools_omitted"]);
  const first = crowded.index[0].message_id, last = crowded.index.at(-1).message_id;
  assert.equal(first, logs[crowded.omittedTools][1].id, "the oldest are the ones left out"); assert.equal(last, logs[79][1].id);
  assert.ok(crowded.evidence.every(item => item.result.startsWith('{"exitCode":0') && !item.result.startsWith("[Evidence omitted")));
  assert.ok(crowded.evidence.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify({ ...item, requested_action: null })), 0) <= EVIDENCE_BUDGET);
});

test("Jev is told what same_as means only when an entry repeats another, and a careful review is no longer a partial one", async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  process.env.SPARK_LOG_DIR = join(temp.path, "logs"); process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  const fake = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body))), { metadata: true });
  cleanups.push(() => fake.close());
  process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  const review = async (rows, answer) => {
    const conv = createConversation("Review"), entry = beginRun(conv.id, temp.path, "test", "test-model");
    addMessage(conv.id, "user", "Test every control of index.html in the browser.", { runId: entry.run.id });
    for (const row of rows) {
      if (row.role === "assistant") addMessage(conv.id, "assistant", "", { runId: entry.run.id, toolCalls: row.tool_calls });
      else addMessage(conv.id, "tool", row.content, { runId: entry.run.id, toolCallId: row.tool_call_id, name: row.name });
    }
    const result = await reviewAnswer(conv.id, entry.run.id, answer);
    finishRun(entry.run.id, "completed"); entry.dispose();
    return { result, request: fake.requests.at(-1) };
  };
  const page = call("read_file", { path: "index.html" }, { path: "index.html", text: "<button>Start</button>" });
  const plain = await review(page, "index.html has a Start button.");
  assert.ok(!JSON.stringify(plain.request.questions).includes("same_as"), "a review without repeats asks what it asked before");
  const careful = await review(reviewerRun(), "All twelve controls work; the reload loses the draft.");
  assert.match(careful.request.questions.unsupported_completion.criteria.false, /An entry with `same_as` repeats the earlier entry it names/);
  assert.equal(careful.request.state.evidence.length, 26); assert.deepEqual(careful.result.gaps, []);
  assert.equal(careful.result.coverage, "complete"); assert.equal(careful.result.status, "supported");
});

test("review.finished: one line per review with ids and numbers only, under 650 bytes and unchanged by scrub()", async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  process.env.SPARK_LOG_DIR = join(temp.path, "logs"); process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  const lines = () => existsSync(join(temp.path, "logs", "spark-chat.log")) ? readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").split("\n").filter(Boolean) : [];
  const finished = () => lines().filter(line => JSON.parse(line).event === "review.finished");
  const fake = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { criterion_1: { choice: "met", p: .7 } }))), { metadata: true });
  cleanups.push(() => fake.close());
  process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  // An earlier run whose results a follow-up without tool calls leans on.
  const conv = createConversation("Review log");
  const first = beginRun(conv.id, temp.path, "test", "test-model");
  addMessage(conv.id, "user", "Změň port na 8080.", { runId: first.run.id });
  addMessage(conv.id, "assistant", "", { runId: first.run.id, toolCalls: JSON.stringify([{ id: "e1", type: "function", function: { name: "edit_file", arguments: '{"path":"config.json"}' } }]) });
  addMessage(conv.id, "tool", '{"path":"config.json","replaced":true}', { runId: first.run.id, toolCallId: "e1", name: "edit_file" });
  addMessage(conv.id, "assistant", "Hotovo, port je 8080.", { runId: first.run.id });
  finishRun(first.run.id, "completed"); first.dispose();
  const entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Co jsi změnil?", { runId: entry.run.id });
  saveContract(conv.id, { objective: "Tajný projekt Kolibřík", scope: [], constraints: [], acceptance: ["Zpráva zmiňuje tajný kód Kolibřík-4711"], checks: [], decisions: [], risks: [], runId: entry.run.id, proposedBy: "agent" });
  const review = await reviewAnswer(conv.id, entry.run.id, "Změnil jsem port v config.json na 8080.");
  assert.equal(review.status, "uncertain", "criterion_1 at confidence 0.55 does not decide");
  assert.equal(fake.requests[0].state.evidence[0].earlier_run, true);
  const [line] = finished(), fields = JSON.parse(line);
  assert.ok(Buffer.byteLength(line) + 1 <= REVIEW_LOG_BYTES, `${Buffer.byteLength(line)} bytes`);
  assert.doesNotMatch(line, /Kolibřík|Tajný|config\.json|Změnil|8080|Co jsi/, "no criterion label, request, answer or evidence text");
  assert.equal(fields.runId, entry.run.id); assert.equal(fields.status, "uncertain");
  assert.deepEqual(fields.q, { addresses_request: "provides_outcome .96 .94", unsupported_completion: "no .02", criterion_1: "unclear/met .70 .55 .70/.15/.15" });
  assert.deepEqual(fields.gaps, []); assert.equal(fields.earlierRuns, 1); assert.equal(fields.omittedTools, 0); assert.equal(fields.lang, "cs");
  assert.ok(fields.evidenceBytes > 0 && Number.isInteger(fields.ms));
  const { ts, level, event, pid, ...logged } = fields;
  assert.deepEqual(scrub(logged), logged);
  // The same input again is served from the stored judgment, and says so.
  await reviewAnswer(conv.id, entry.run.id, "Změnil jsem port v config.json na 8080.");
  assert.equal(fake.requests.length, 1); assert.equal(JSON.parse(finished()[1]).cached, true);
  // An outage is logged too, with the evidence sizes it had prepared.
  delete process.env.TYPESAFE_API_KEY;
  const down = await reviewAnswer(conv.id, entry.run.id, "Jiná odpověď.");
  assert.equal(down.status, "unavailable"); assert.equal(down.evidenceBytes.earlierRuns, 1);
  const outage = JSON.parse(finished()[2]);
  assert.equal(outage.status, "unavailable"); assert.deepEqual(outage.q, {}); assert.equal(outage.earlierRuns, 1);
});

test("review.finished carries the split that decides a Choice's lean, so the lean margin and deciding mass re-score from the log alone", () => {
  const split = (probabilities, confidence) => {
    const value = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
    return { kind: "choice", value, probabilities, confidence, decision: choiceDecision(value, probabilities, confidence) };
  };
  // Jev returns each Choice's probabilities in its question's option order; the log keeps that order whatever ranks first.
  // criterion_5 is step R's tie, 68 % unmet against met: below the 70 % margin, so it leans neither in the log nor in the app.
  const answers = { addresses_request: split({ provides_outcome: .28, explains_blocker: .38, other: .34 }, .15), unsupported_completion: N(.45),
    criterion_1: split({ met: .15, unmet: .42, not_shown: .43 }, .1), criterion_2: split({ met: .1, unmet: .25, not_shown: .65 }, .4),
    criterion_3: C("not_shown", .9), criterion_4: C("met", .9), criterion_5: split({ met: .19, unmet: .4, not_shown: .41 }, .1) };
  // As reviewAnswer stored it while an undecided answer leaned from 70 % (2026-10-01 to 2026-12-13), with that margin and
  // the mass in force, which the re-scoring below uses too. A review of today stores a margin no share reaches.
  const MARGIN = .7;
  const review = { status: "uncertain", answers, gaps: [], probabilities: {}, thresholds: { ...REVIEW_THRESHOLDS, problemLean: MARGIN }, model: "jev", coverage: "complete", detail: "", inputHash: "", usage: null, ms: 300 };
  const { q } = reviewLogFields("mgzzzzzzzzzzzz", review);
  assert.deepEqual(q, { addresses_request: "unclear/explains_blocker .38 .15 .28/.38/.34", unsupported_completion: "unclear .45", criterion_1: "unclear/not_shown .43 .10 .15/.42/.43",
    criterion_2: "unclear/not_shown .65 .40 .10/.25/.65", criterion_3: "not_shown .90 .85 .05/.05/.90", criterion_4: "met .90 .85", criterion_5: "unclear/not_shown .41 .10 .19/.40/.41" }, "a decided answer leans by its decision, so it needs no split");
  // Re-scoring from the line: provides/blocker/other or met/unmet/not shown, the problem side against the favorable option.
  const leaning = Object.entries(q).filter(([, code]) => code.split(" ").length === 4).filter(([id, code]) => {
    const [first, second, third] = code.split(" ")[3].split("/").map(Number);
    const [problem, deciding] = id === "addresses_request" ? [second + third, first + second + third] : [second, first + second];
    return deciding >= LEAN_MASS - 1e-9 && problem / deciding >= MARGIN - 1e-9;
  }).map(([id]) => id);
  assert.deepEqual(leaning, ["addresses_request", "criterion_1"]); assert.deepEqual(leaning, negativeLeans(review));
  assert.ok(PROBLEM_LEAN > 1); assert.deepEqual(negativeLeans({ ...review, thresholds: REVIEW_THRESHOLDS }), [], "at today's margin no undecided answer leans");
  // A line over the bound keeps its criteria's splits before their other numbers: eight undecided criteria still re-score.
  const eight = { addresses_request: answers.addresses_request, unsupported_completion: N(.45) };
  for (let index = 1; index <= 8; index++) eight[`criterion_${index}`] = split({ met: .19, unmet: .4, not_shown: .41 }, .1);
  const long = reviewLogFields("mgzzzzzzzzzzzz", { ...review, answers: eight, gaps: ["evidence_truncated"], evidenceBytes: { supplied: 17999, original: 12345678, omittedTools: 1234, earlierRuns: 8 }, language: "other", ms: 1234567 });
  assert.deepEqual(long.criteria, Array(8).fill("unclear .19/.40/.41"));
  assert.ok(Buffer.byteLength(JSON.stringify({ ts: new Date().toISOString(), level: "info", event: "review.finished", pid: 4294967295, ...long })) + 1 <= REVIEW_LOG_BYTES);
});

test("review.finished stays under 650 bytes with every question, criterion and gap, and never needs scrub()", () => {
  const unclear = (option, options) => { const probabilities = Object.fromEntries(options.map(name => [name, name === option ? .45 : .275])); return { kind: "choice", value: option, probabilities, confidence: .175, decision: "unclear" }; };
  const answers = { addresses_request: unclear("provides_outcome", ["provides_outcome", "explains_blocker", "other"]), unsupported_completion: N(.55), research_grounded: N(.55), presents_as_current: N(.91) };
  for (let index = 19; index <= 24; index++) answers[`steers_evidence_${index}`] = N(.03);
  for (let index = 1; index <= 8; index++) answers[`criterion_${index}`] = unclear("not_shown", ["met", "unmet", "not_shown"]);
  const review = { status: "uncertain", answers, gaps: [...GAP_ORDER], evidenceBytes: { supplied: 17999, original: 12345678, omittedTools: 1234, earlierRuns: 8, earlierOmitted: 99 },
    language: "other", ms: 1234567, probabilities: {}, model: "jev", coverage: "excerpted", detail: "", inputHash: "", usage: null };
  const fields = reviewLogFields("mgzzzzzzzzzzzz", review, { cached: true });
  const line = JSON.stringify({ ts: new Date().toISOString(), level: "info", event: "review.finished", pid: 4294967295, ...fields }) + "\n";
  assert.ok(Buffer.byteLength(line) <= REVIEW_LOG_BYTES, `${Buffer.byteLength(line)} bytes`);
  assert.deepEqual(scrub(fields), fields);
  assert.equal(fields.q.steers, "0/6 yes", "the advisory steering questions become a count first");
  assert.equal(fields.criteria.length, 8, "then the criteria a list in id order");
  // A question set larger than any this build asks still fits.
  for (let index = 9; index <= 40; index++) answers[`criterion_${index}`] = unclear("not_shown", ["met", "unmet", "not_shown"]);
  const huge = reviewLogFields("mgzzzzzzzzzzzz", review);
  assert.ok(Buffer.byteLength(JSON.stringify({ ts: new Date().toISOString(), level: "info", event: "review.finished", pid: 4294967295, ...huge })) < REVIEW_LOG_BYTES);
  assert.equal(huge.shortened, true);
});
