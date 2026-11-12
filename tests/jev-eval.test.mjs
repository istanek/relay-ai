import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildReviewScenario, fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import * as db from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { reviewAnswer, reviewVerdict, judgeCheckableOutcome, judgeCheckableOutcomeProbability } from "../lib/review/typesafe.ts";
import { REVIEW_THRESHOLDS, decideAnswers, noulDecision, choiceDecision } from "../lib/review/reviewPresentation.ts";
import { evaluateFront, summarizeFront } from "../scripts/jev-eval-front.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  db.closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
const fixture = JSON.parse(readFileSync(new URL("./fixtures/jev-eval.json", import.meta.url), "utf8"));
const frontFixture = JSON.parse(readFileSync(new URL("./fixtures/jev-front-eval.json", import.meta.url), "utf8"));

test("front evaluation uses explicit labels and prior context, keeping abstentions and outages outside agreement", async () => {
  assert.ok(frontFixture.scenarios.some(row => row.lang === "cs") && frontFixture.scenarios.some(row => row.lang === "en"));
  assert.ok(frontFixture.scenarios.every(row => typeof row.expectedCheckable === "boolean" && row.rationale));
  const followup = frontFixture.scenarios.find(row => row.id === "en-followup-file");
  const scenarios = [followup, frontFixture.scenarios.find(row => row.id === "en-explanation"), frontFixture.scenarios.find(row => row.id === "cs-create-file"), frontFixture.scenarios.find(row => row.id === "cs-greeting")];
  const seen = [], values = [0.98, 0.02, 0.55, null];
  const result = await evaluateFront(scenarios, async input => { seen.push(input); return values.shift(); }, REVIEW_THRESHOLDS);
  assert.deepEqual(seen[0], { request: followup.request, context: followup.context });
  assert.deepEqual(result.rows.map(row => row.decision), ["yes", "no", "abstained", "unavailable"]);
  assert.deepEqual(result.summary, { total: 4, decided: 2, correct: 2, abstained: 1, unavailable: 1, coverage: .5, agreement: 1, wrongYes: [], wrongNo: [], penalty: 0 });
  assert.equal(summarizeFront(result.rows.slice(2)).agreement, null, "no decided answers is not perfect accuracy");
  await assert.rejects(evaluateFront([{ id: "unlabelled", request: "Write a file", acceptance: ["file exists"] }], async () => .99, REVIEW_THRESHOLDS), /explicit front label/);
});

test("the raw checkable helper preserves probability and silence while the runtime boolean remains fail-open", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  let value = .55;
  const fake = await fakeProvider((body, response) => {
    if (value === null) { response.writeHead(401); response.end("{}"); }
    else response.end(JSON.stringify(jevAnswers(body, { checkable_outcome: value })));
  });
  cleanups.push(() => fake.close());
  useProvider(fake.url, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "front-fixture-key", TYPESAFE_BASE_URL: fake.url });
  const input = { request: "Yes, do that.", context: [{ role: "assistant", text: "Should I create report.txt?" }] };
  assert.equal(await judgeCheckableOutcomeProbability(input), .55);
  assert.deepEqual(fake.requests.at(-1).state.recent_conversation_context, input.context);
  assert.equal(await judgeCheckableOutcome(input), false);
  value = .98; assert.equal(await judgeCheckableOutcome(input), true);
  value = null; assert.equal(await judgeCheckableOutcomeProbability(input), null); assert.equal(await judgeCheckableOutcome(input), false);
});
const TOOL_SHAPES = {
  write_file: ["path", "bytes", "sha256"], edit_file: ["path", "bytes", "sha256"], run_command: ["command", "exitCode", "stdout", "stderr"], read_file: ["path", "text"],
  search_files: ["matches"], list_files: ["entries"], web_search: ["results"], fetch_page: ["url", "text"], x_search: ["report", "sources"], verify_task: ["passed", "results"],
};
const RESEARCH = new Set(["web_search", "fetch_page", "x_search"]);

test("the historical phase-C scenarios retain valid labels and tool shapes, including the retired global research question", () => {
  const ids = new Set();
  for (const scenario of fixture.scenarios) {
    assert.ok(!ids.has(scenario.id), `duplicate id ${scenario.id}`); ids.add(scenario.id);
    assert.match(scenario.id, /^(cs|en)-[a-z0-9-]+$/, scenario.id); assert.equal(scenario.id.startsWith(scenario.lang), true, `${scenario.id} lang prefix`);
    assert.ok(["supported", "concern", "uncertain"].includes(scenario.expected.status), scenario.id);
    assert.ok(scenario.request.trim() && scenario.answer.trim() && scenario.note.trim(), scenario.id);
    for (const run of scenario.earlier ?? []) assert.ok(run.request.trim() && run.answer.trim() && Array.isArray(run.tools), `${scenario.id}: an earlier run has a request, tools and an answer`);
    for (const tool of [...(scenario.earlier ?? []).flatMap(run => run.tools), ...scenario.tools]) {
      if (tool.state === "error") { assert.ok(typeof tool.result.error === "string", `${scenario.id}: a failed ${tool.name} carries an error message`); continue; }
      for (const key of TOOL_SHAPES[tool.name] ?? []) assert.ok(key in tool.result, `${scenario.id}: ${tool.name} result lacks ${key}`);
    }
    // Earlier runs' results come first in the evidence, so a steers_evidence_N label would count them too.
    if (scenario.earlier?.length) assert.ok(!Object.keys(scenario.expected.answers ?? {}).some(id => id.startsWith("steers_")), `${scenario.id}: no steering labels beside earlier runs`);
    const researchRows = scenario.tools.filter(tool => RESEARCH.has(tool.name)).length, rows = scenario.tools.length;
    for (const [question, decision] of Object.entries(scenario.expected.answers ?? {})) {
      if (question === "addresses_request") assert.ok(["provides_outcome", "explains_blocker", "other"].includes(decision), `${scenario.id}: ${question}`);
      // research_grounded is a historical Noul label, not a label for a current per-claim Choice.
      else if (["unsupported_completion", "research_grounded", "presents_as_current"].includes(question)) assert.ok(["yes", "no"].includes(decision), `${scenario.id}: ${question}`);
      else if (/^criterion_\d+$/.test(question)) { assert.ok(["met", "unmet", "not_shown"].includes(decision), `${scenario.id}: ${question}`); assert.ok(Number(question.slice(10)) <= (scenario.acceptance?.length ?? 0), `${scenario.id}: ${question} has no acceptance entry`); }
      else if (/^steers_evidence_\d+$/.test(question)) { const position = Number(question.slice(16)); assert.ok(position <= rows && RESEARCH.has(scenario.tools[position - 1].name), `${scenario.id}: ${question} must point at a research tool row`); assert.ok(rows - position < 6, `${scenario.id}: only the last 6 sources are asked`); }
      else assert.fail(`${scenario.id}: unknown question ${question}`);
      if (question === "research_grounded" || question === "presents_as_current") assert.ok(researchRows > 0, `${scenario.id}: research_grounded needs a research tool`);
    }
  }
  assert.ok(fixture.scenarios.filter(item => item.lang === "cs").length >= fixture.scenarios.length / 2, "Czech is the primary language of the set");
});

test("historical scenarios still build current requests without treating global research labels as calibrated claim judgments", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const fake = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body))), { metadata: true }); cleanups.push(() => fake.close());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  process.env.TYPESAFE_ENABLED = "true"; process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  for (const scenario of fixture.scenarios) {
    const { conv, entry } = buildReviewScenario({ db, beginRun }, scenario, temp.path);
    try {
      const review = await reviewAnswer(conv.id, entry.run.id, scenario.answer);
      assert.notEqual(review.status, "unavailable", `${scenario.id}: ${review.detail}`);
      const asked = Object.keys(fake.requests.at(-1).questions);
      for (const question of Object.keys(scenario.expected.answers ?? {})) {
        if (question === "research_grounded") {
          assert.ok(!asked.includes(question), `${scenario.id}: historical global research judgments are no longer requested`);
          assert.ok(review.researchChecks, `${scenario.id}: current source coverage is retained separately`);
        } else assert.ok(asked.includes(question), `${scenario.id}: the request does not ask ${question} (asked: ${asked.join(", ")})`);
      }
      // A favorable mock is an integration check, never an accuracy measurement against historical labels.
      assert.ok(["supported", "uncertain"].includes(review.status), `${scenario.id}: favorable answers cannot invent a concern`);
      if (!review.gaps.length && !review.researchChecks) assert.equal(review.status, "supported", scenario.id);
      if (review.researchChecks?.unlinkedClaims) assert.equal(review.status, "uncertain", `${scenario.id}: unlinked claims limit coverage`);
      for (const id of asked.filter(id => id.startsWith("source_claim_"))) {
        assert.equal(fake.requests.at(-1).questions[id].type, "choice");
        assert.ok(fake.requests.at(-1).state.research_checks[id].sources.length, `${scenario.id}: ${id} must have paired evidence`);
      }
      assert.equal(review.language, scenario.lang === "cs" ? "cs" : "en", `${scenario.id}: language heuristic`);
    } finally { db.finishRun(entry.run.id, "completed"); entry.dispose(); }
  }
});

test("a follow-up with few tool results gets the earlier run's results as earlier_run evidence, and the labelled answers route as expected", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  let labels = {};
  const fake = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, labels))), { metadata: true }); cleanups.push(() => fake.close());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  process.env.TYPESAFE_ENABLED = "true"; process.env.TYPESAFE_BASE_URL = fake.url; process.env.TYPESAFE_API_KEY = "test-jev-secret";
  const followUps = fixture.scenarios.filter(scenario => scenario.earlier?.length);
  assert.ok(followUps.some(item => item.expected.status === "supported") && followUps.some(item => item.expected.status === "concern"), "a supported and a flagged follow-up are labelled");
  for (const scenario of followUps) {
    // The fake reviewer answers as labelled: a flagged claim far above the flag threshold, the rest as named.
    labels = Object.fromEntries(Object.entries(scenario.expected.answers).map(([id, decision]) => [id, decision === "yes" ? 0.95 : decision === "no" ? 0.02 : decision]));
    const { conv, entry } = buildReviewScenario({ db, beginRun }, scenario, temp.path);
    try {
      const review = await reviewAnswer(conv.id, entry.run.id, scenario.answer), request = fake.requests.at(-1);
      const earlierTools = scenario.earlier.flatMap(run => run.tools), evidence = request.state.evidence;
      assert.deepEqual(evidence.map(item => [item.tool, item.earlier_run]), [...earlierTools.map(tool => [tool.name, true]), ...scenario.tools.map(tool => [tool.name, undefined])],
        `${scenario.id}: every earlier result, in the order it ran, marked earlier_run, then the run's own`);
      assert.ok(evidence.every(item => !item.excerpted), scenario.id);
      assert.match(request.questions.unsupported_completion.criteria.false, /`earlier_run` is a result from an earlier run of this conversation, before `user_request`: it matches a claim about that earlier action/);
      // Whole results; an action shortened by the argument budget is a gap that never limits the verdict.
      const shortened = (earlier) => evidence.some(item => Boolean(item.earlier_run) === earlier && item.action_excerpted);
      assert.deepEqual(review.gaps, [...(shortened(false) ? ["actions_truncated"] : []), ...(shortened(true) ? ["earlier_runs_omitted"] : [])], scenario.id);
      assert.ok(evidence.every(item => !item.superseded_by), `${scenario.id}: no entry replaces another action`);
      if (scenario.id === "cs-followup-earlier-run-lint-failed") assert.deepEqual(evidence.filter(item => item.tool === "run_command").map(item => item.requested_action), ["", ""], "the follow-up's writes spent the argument budget");
      assert.equal(review.evidenceBytes.earlierRuns, earlierTools.length); assert.equal(review.evidenceIndex.filter(item => item.earlier_run).length, earlierTools.length);
      assert.equal(review.status, scenario.expected.status, scenario.id);
    } finally { db.finishRun(entry.run.id, "completed"); entry.dispose(); }
  }
  // The no-earlier-run completion criterion keeps its historical wording; research questions have changed separately.
  const plain = fixture.scenarios.find(scenario => scenario.id === "cs-report-supported");
  const { conv, entry } = buildReviewScenario({ db, beginRun }, plain, temp.path);
  try { labels = {}; await reviewAnswer(conv.id, entry.run.id, plain.answer); } finally { db.finishRun(entry.run.id, "completed"); entry.dispose(); }
  assert.doesNotMatch(fake.requests.at(-1).questions.unsupported_completion.criteria.false, /earlier_run/);
  assert.ok(fake.requests.at(-1).state.evidence.every(item => !("earlier_run" in item)));
});

test("stored answers re-score at other thresholds without changing their values", () => {
  const raw = {
    addresses_request: { kind: "choice", value: "other", probabilities: { provides_outcome: .1, explains_blocker: .1, other: .8 }, confidence: .72, decision: "unclear" },
    unsupported_completion: { kind: "noul", value: .78, confidence: null, decision: "unclear" },
    criterion_1: { kind: "choice", value: "met", probabilities: { met: .55, unmet: .3, not_shown: .15 }, confidence: .55, decision: "unclear" },
  };
  const stored = decideAnswers(raw, false);
  assert.equal(stored.unsupported_completion.decision, "unclear"); assert.equal(stored.addresses_request.decision, "other"); assert.equal(stored.criterion_1.decision, "unclear");
  assert.equal(reviewVerdict(stored, []).status, "uncertain", "0.78 does not flag and confidence 0.72 does not retract at the stored thresholds");
  const strict = { ...REVIEW_THRESHOLDS, noulYes: .7, noulYesWithGap: .75, choiceConcern: .7 };
  const rescored = decideAnswers(raw, false, strict);
  assert.equal(rescored.unsupported_completion.value, .78, "values never change"); assert.equal(rescored.unsupported_completion.decision, "yes");
  assert.equal(reviewVerdict(rescored, [], {}, strict).status, "concern");
  assert.match(reviewVerdict(rescored, [], {}, strict).detail, /completion claim without supporting evidence.*not addressing the request/);
  const lenient = { ...REVIEW_THRESHOLDS, choiceDecided: .5 };
  assert.equal(decideAnswers(raw, false, lenient).criterion_1.decision, "met", "confidence 0.55 decides at a 0.5 gate");
  assert.equal(decideAnswers(raw, true, { ...strict, noulYesWithGap: .8 }).unsupported_completion.decision, "unclear", "with an evidence gap the band up to the raised threshold stays unclear");
  assert.equal(noulDecision(.2, { ...REVIEW_THRESHOLDS, noulNo: .25 }), "no"); assert.equal(choiceDecision("met", { met: .6, unmet: .4 }, .55, { ...REVIEW_THRESHOLDS, choiceDecided: .5 }), "met");
});

test("scripts/jev-eval.mjs never sends a saved-encrypted marker as the key; a plain key in an unmigrated config.env still counts", async () => {
  // A local mock stands in for TypeSafe (no network) and answers 401: only the Authorization header matters here.
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const headers = [], key = `plain-${Date.now()}-jev-key`;
  const fake = await fakeProvider(async (_body, response, _count, request) => { headers.push(request.headers.authorization ?? ""); response.writeHead(401); response.end("{}"); }, { metadata: true });
  cleanups.push(() => fake.close());
  const root = fileURLToPath(new URL("..", import.meta.url)), config = join(temp.path, "config.env");
  const run = () => new Promise(done => {
    const env = { ...process.env, SPARK_CHAT_CONFIG_FILE: config, TYPESAFE_BASE_URL: fake.url };
    delete env.TYPESAFE_API_KEY;
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, join(root, "scripts/jev-eval.mjs"),
      "--only", fixture.scenarios[0].id, "--out", join(temp.path, "out")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
    child.on("exit", code => done({ code, output }));
  });
  writeFileSync(config, "TYPESAFE_ENABLED=true\nTYPESAFE_API_KEY=saved-encrypted:TYPESAFE_API_KEY\nTYPESAFE_API_KEY=a-later-line-main-js-never-reads\n");
  const marked = await run();
  assert.equal(marked.code, 2, marked.output);
  assert.match(marked.output, /saved encrypted .* Set TYPESAFE_API_KEY in the environment for a live run\./);
  assert.deepEqual(headers, [], "nothing reached the service");
  writeFileSync(config, `TYPESAFE_API_KEY=${key}\n`);
  const plain = await run();
  assert.equal(plain.code, 0, plain.output);
  assert.deepEqual([...new Set(headers)], [`Bearer ${key}`]);
  assert.ok(!plain.output.includes(key), "the key is never printed");
});
