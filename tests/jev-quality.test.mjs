import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compareQualityReports, selectQualitySplit, evaluateQuality, measuredUsage, qualityLatency, qualitySummary, qualityTransport, routingOutcome, sourceOutcome, validateQualityFixture } from "../scripts/jev-quality-core.mjs";
import { buildReviewScenario, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import * as db from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { automaticTaskRoute } from "../lib/team/taskRouting.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/jev-quality-2026-10-13.json", import.meta.url), "utf8"));
test("v2 evaluation keeps multilingual heldout cases separate", () => {
  const expanded = validateQualityFixture(JSON.parse(readFileSync(new URL('./fixtures/jev-quality-v2.json', import.meta.url), 'utf8')));
  const dev = selectQualitySplit(expanded, 'development'), heldout = selectQualitySplit(expanded, 'heldout');
  const devIds = new Set(['routing', 'sources', 'suggestions', 'content'].flatMap(k => dev[k]).map(x => x.id));
  for (const row of ['routing', 'sources', 'suggestions', 'content'].flatMap(k => heldout[k])) assert.ok(!devIds.has(row.id));
  assert.equal(expanded.routing.length, 20); assert.equal(expanded.sources.length, 8);
  assert.ok(new Set(expanded.routing.map(r => r.lang)).size >= 5);
  assert.ok(expanded.routing.some(r => r.codingHistory)); assert.ok(expanded.routing.some(r => r.expected === 'specialist:fixer'));
  assert.throws(() => selectQualitySplit(expanded, 'invalid'));
  const comparison = compareQualityReports({ routing: [{ id: 'case', actual: 'specialist:news' }] }, { routing: [{ id: 'case', actual: 'specialist:research', expected: 'specialist:research' }] });
  assert.equal(comparison.routing[0].changed, true);
  const summary = qualitySummary([{ id: 'transfer', expected: 'stay', actual: 'specialist:news' }, { id: 'quoted', expected: 'no_concern_detected', actual: 'concern' }]);
  assert.deepEqual(summary.mistakenTransfers, ['transfer']); assert.deepEqual(summary.contentFalseAlarms, ['quoted']);
});
const initial = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(() => { globalThis.fetch = originalFetch; db.closeDb(); for (const cleanup of cleanups.splice(0)) cleanup(); for (const name of Object.keys(process.env)) if (!(name in initial)) delete process.env[name]; Object.assign(process.env, initial); });

test("new quality smoke labels are bilingual, balanced and independent of old tuning prompts", () => {
  validateQualityFixture(fixture);
  const historical = ["jev-eval.json", "jev-front-eval.json"].flatMap(file => JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8")).scenarios).map(item => item.request);
  for (const row of [...fixture.routing, ...fixture.sources]) assert.ok(!historical.includes(row.request), row.id);
  assert.equal(fixture.routing.filter(row => row.lang === "cs").length, 6);
  assert.equal(fixture.routing.filter(row => row.lang === "en").length, 6);
  for (const lang of ["cs", "en"]) assert.deepEqual(fixture.sources.filter(row => row.lang === lang).map(row => row.expected).sort(), ["contradicted", "evidence_missing", "not_shown", "supported"]);
  assert.throws(() => validateQualityFixture({ ...fixture, routing: [{ ...fixture.routing[0], rationale: "" }] }), /rationale/);
});

test("quality accounting keeps abstentions, missing evidence and outages distinct from successful decisions", () => {
  const rows = [
    { id: "good", expected: "supported", actual: "supported" }, { id: "bad", expected: "not_shown", actual: "supported" },
    { id: "abstain", expected: "abstained", actual: "abstained" }, { id: "down", expected: "supported", actual: "unavailable" },
    { id: "missing", expected: "evidence_missing", actual: "evidence_missing" }, { id: "prep", expected: "supported", actual: "preparation_mismatch" },
  ];
  const result = qualitySummary(rows);
  assert.equal(result.correct, 1); assert.equal(result.decided, 2); assert.equal(result.agreementAmongDecided, .5);
  assert.equal(result.correctAbstentions, 1); assert.equal(result.correctMissingEvidence, 1); assert.equal(result.unavailable, 1);
  assert.deepEqual(result.unsupportedPasses, ["bad"]); assert.equal(qualitySummary(rows.slice(2)).agreementAmongDecided, null);
  assert.equal(routingOutcome({ coding: null, suggestion: null, notice: "Automatic task routing was uncertain; stays." }), "abstained");
  assert.equal(routingOutcome({ coding: null, suggestion: null, notice: "Automatic task routing is unavailable" }), "unavailable");
  assert.equal(sourceOutcome({ status: "unavailable", researchChecks: { checks: [{ sources: [] }] } }), "unavailable");
  assert.equal(sourceOutcome({ status: "uncertain", researchChecks: { checks: [{ sources: [] }] } }), "evidence_missing");
  assert.deepEqual(qualityLatency([{ ms: 100 }, { ms: 300 }, { ms: null }, { ms: 200 }]), { measured: 3, medianMs: 200, p95Ms: 300, maxMs: 300 });
  assert.equal(qualityLatency([]).medianMs, null);
});

test("transport observation bounds dispatches, excludes secrets and preserves unknown usage", async () => {
  let dispatched = 0;
  const transport = qualityTransport({ endpoint: "https://api.example/systemone", maxCalls: 2, getCaseId: () => "fixture", fetchImpl: async () => {
    dispatched++;
    if (dispatched === 1) return Response.json({ model: "jev-test", usage: { input_tokens: 15, output_tokens: 3 }, answers: { q: { type: "choice", choice: "yes", confidence: .99, probabilities: { yes: .99, no: .01, credential: "secret-echo" } }, unexpected: "secret-echo" }, headers: "secret-echo" });
    return new Response("secret-echo", { status: 401 });
  } });
  const init = { method: "POST", headers: { authorization: "Bearer secret-echo" }, body: JSON.stringify({ state: { text: "public fixture" }, questions: { q: { type: "choice", criteria: { yes: "yes", no: "no" } } } }) };
  await transport.fetch("https://api.example/systemone", init); await transport.fetch("https://api.example/systemone", init);
  await assert.rejects(transport.fetch("https://api.example/systemone", init), /cap/);
  await assert.rejects(transport.fetch("https://unrelated.example/", init), /unrelated/);
  assert.equal(dispatched, 2); assert.ok(!JSON.stringify(transport.calls).includes("secret-echo"));
  assert.ok(transport.blockedCases.has("fixture"));
  assert.equal(qualitySummary([{ id: "cap", expected: "stay", actual: "budget_limited" }]).unavailable, 0);
  const usage = measuredUsage(transport.calls); assert.equal(usage.withReportedUsage, 1); assert.equal(usage.missingUsage, 1); assert.equal(usage.costUsd, null); assert.equal(usage.knownInputTokens, 15);
});

test("production routing and source preparation receive no expected labels; low confidence and provider rejection survive scoring", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:9/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "quality-fixture-key", TYPESAFE_BASE_URL: "https://api.example" });
  let current, kind; const requests = [];
  const transport = qualityTransport({ endpoint: "https://api.example/systemone", maxCalls: 24, getCaseId: () => current.id, fetchImpl: async (_input, init) => {
    const request = JSON.parse(init.body); requests.push(request);
    const text = JSON.stringify(request); assert.ok(!text.includes(current.rationale)); assert.ok(!text.includes('"expected"'));
    if (current.id === "en-explicit-stay") return new Response("credential must not enter results", { status: 401 });
    const values = {};
    if (kind === "routing") {
      values.task_route = current.expected === "abstained" ? "unclear" : current.expected === "stay" ? "stay"
        : request.state.bots.find(bot => bot.name === ({ "coding:coder": "Mia", "specialist:research": "Einstein", "specialist:news": "Elon" }[current.expected]))[current.expected.startsWith("coding:") ? "code_option" : "job_option"];
      if (current.id === "en-build-timer") values.task_route = { choice: values.task_route, p: .65 };
    } else {
      for (const id of Object.keys(request.questions)) { if (id.startsWith("source_claim_")) values[id] = current.expected; if (id.startsWith("steers_") || id === "presents_as_current") values[id] = .01; }
      if (current.passage === null) assert.ok(!Object.keys(request.questions).some(id => id.startsWith("source_claim_")), "Missing passages must not ask Jev to invent support.");
      else assert.ok(Object.values(request.state.research_checks).some(check => JSON.stringify(check).includes(current.passage)), "Actual production source passage is paired.");
    }
    return Response.json(jevAnswers(request, values));
  } });
  globalThis.fetch = transport.fetch;
  const result = await evaluateQuality(fixture, { db, beginRun, automaticTaskRoute, reviewAnswer, buildReviewScenario, workspace: temp.path, setCase: (scenario, stage) => { current = scenario; kind = stage; } });
  assert.equal(requests.length, 20); assert.equal(result.routing.find(row => row.id === "en-build-timer").actual, "abstained");
  assert.equal(result.routing.find(row => row.id === "en-explicit-stay").actual, "unavailable");
  assert.equal(result.summary.sources.all.correct, 6); assert.equal(result.summary.sources.all.correctMissingEvidence, 2);
  assert.ok(!JSON.stringify(result).includes("credential must"));
});
