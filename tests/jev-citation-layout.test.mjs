import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getJudgment, getRun, saveReceipt } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(async () => {
  globalThis.fetch = originalFetch;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

// Authored source content and a local mock: these are input-pipeline checks,
// not measurements of Jev's real-world factual accuracy.
const alphaUrl = "https://example.com/alpha/runtime", betaUrl = "https://example.com/beta/runtime";
const alphaFacts = "Alpha embeds its storage engine in the application. It supports one writer at a time.";
const betaFacts = "Beta runs a separate database server. It supports concurrent writers.";

function setup() {
  const temp = tempWorkspace();
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", {
    AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "",
  });
  Object.assign(process.env, {
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true",
    TYPESAFE_API_KEY: "citation-layout-fixture-secret", TYPESAFE_BASE_URL: "http://127.0.0.1:1/v1",
  });
  const conv = createConversation("Authored citation layout fixture");
  const entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Compare Alpha and Beta storage deployment and writer concurrency using source citations.", { runId: entry.run.id });
  const requests = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "http://127.0.0.1:1/v1/systemone", "Never fetch cited websites or a live model endpoint.");
    const request = JSON.parse(init.body); requests.push(request);
    const values = Object.fromEntries(Object.keys(request.questions)
      .filter(id => id.startsWith("steers_")).map(id => [id, .01]));
    values.presents_as_current = .01;
    for (const id of Object.keys(request.questions)) {
      if (id.startsWith("source_claim_")) values[id] = { choice: "supported", p: .99 };
    }
    return new Response(JSON.stringify(jevAnswers(request, values)), { headers: { "content-type": "application/json" } });
  };
  let sequence = 0;
  const source = (url, text) => {
    const id = `citation_layout_${++sequence}`;
    addMessage(conv.id, "assistant", "", { runId: entry.run.id, toolCalls: JSON.stringify([
      { id, type: "function", function: { name: "fetch_page", arguments: JSON.stringify({ url }) } },
    ]) });
    return addMessage(conv.id, "tool", JSON.stringify({ url, title: "Recorded runtime documentation", text }), {
      runId: entry.run.id, name: "fetch_page", toolCallId: id, state: "done",
    });
  };
  return { conv, entry, requests, source };
}

function claimWith(checks, text) {
  const matching = checks.filter(check => check.claim.includes(text));
  assert.equal(matching.length, 1, `Expected one transmitted claim containing ${JSON.stringify(text)}.`);
  return matching[0];
}

test("reviewAnswer sends factual paragraph and individual table-cell claims with exact source provenance", async () => {
  const { conv, entry, requests, source } = setup();
  const alpha = source(alphaUrl, alphaFacts), beta = source(betaUrl, betaFacts);
  const answer = [
    alphaFacts,
    `— [example.com/alpha/runtime](${alphaUrl})`, "",
    "| Capability | Alpha | Beta |",
    "| --- | --- | --- |",
    `| Deployment | Embedded storage engine [Source](${alphaUrl}) | Separate database server [Source](${betaUrl}) |`,
  ].join("\n");
  const review = await reviewAnswer(conv.id, entry.run.id, answer);
  assert.equal(requests.length, 1);
  const request = requests[0], checks = Object.values(request.state.research_checks);
  assert.equal(checks.length, 4);
  assert.equal(review.researchChecks.unlinkedClaims, 0);
  assert.equal(review.researchChecks.omittedClaims, 0);
  assert.equal(review.status, "supported", "The mock's favorable judgment is retained when all authored claim units have explicit sources.");
  assert.ok(checks.every(check => !check.claim.includes("example.com")), "A URL label must not replace a factual claim.");

  const first = claimWith(checks, "Alpha embeds its storage engine in the application.");
  const second = claimWith(checks, "It supports one writer at a time.");
  assert.equal(first.claim, "Alpha embeds its storage engine in the application.");
  assert.equal(second.claim, "It supports one writer at a time.");
  assert.equal(second.answer_context, alphaFacts, "The pronoun's subject remains available to the judge.");
  const tableAlpha = claimWith(checks, "Embedded storage engine"), tableBeta = claimWith(checks, "Separate database server");
  assert.match(tableAlpha.claim, /Deployment/);
  assert.match(tableAlpha.claim, /Alpha/);
  assert.doesNotMatch(tableAlpha.claim, /Separate database server/);
  assert.match(tableBeta.claim, /Deployment/);
  assert.match(tableBeta.claim, /Beta/);
  assert.doesNotMatch(tableBeta.claim, /Embedded storage engine/);
  for (const check of [first, second, tableAlpha]) {
    assert.deepEqual(check.sources.map(item => [item.url, item.evidenceId, item.text]), [[alphaUrl, alpha.id, alphaFacts]]);
  }
  assert.deepEqual(tableBeta.sources.map(item => [item.url, item.evidenceId, item.text]), [[betaUrl, beta.id, betaFacts]]);
  for (const check of checks) {
    assert.ok(request.questions[check.id]);
    assert.equal(review.answers[check.id].decision, "supported");
  }
  assert.deepEqual(review.researchChecks.checks, checks);
  assert.deepEqual(JSON.parse(getJudgment(entry.run.id, review.inputHash).response).researchChecks, review.researchChecks);
  finishRun(entry.run.id, "completed");
  saveReceipt(entry.run.id, buildReceipt(entry.run.id));
  assert.deepEqual(JSON.parse(getRun(entry.run.id).receipt).semanticReview.researchChecks, review.researchChecks);
  assert.deepEqual(await reviewAnswer(conv.id, entry.run.id, answer), review);
  assert.equal(requests.length, 1, "Reading a saved review must not trigger another provider request.");
});

test("a strong supported mock cannot hide an uncited sibling table cell", async () => {
  const { conv, entry, requests, source } = setup();
  source(alphaUrl, alphaFacts);
  source(betaUrl, betaFacts); // Fetched evidence alone is not an explicit citation.
  const answer = [
    "| Capability | Alpha | Beta |",
    "| --- | --- | --- |",
    `| Deployment | Embedded storage engine [Source](${alphaUrl}) | Separate database server |`,
  ].join("\n");
  const review = await reviewAnswer(conv.id, entry.run.id, answer);
  const checks = Object.values(requests[0].state.research_checks);
  assert.equal(requests.length, 1);
  assert.equal(checks.length, 1);
  assert.match(checks[0].claim, /Alpha/);
  assert.doesNotMatch(checks[0].claim, /Separate database server/);
  assert.deepEqual(checks[0].sources.map(item => item.url), [alphaUrl]);
  assert.equal(review.answers[checks[0].id].decision, "supported");
  assert.equal(review.researchChecks.unlinkedClaims, 1);
  assert.equal(review.status, "uncertain");
  assert.match(review.detail, /Source review incomplete/);
  assert.match(review.detail, /missing coverage, not a confirmed error/);
  assert.equal(buildReceipt(entry.run.id).semanticReview.researchChecks.unlinkedClaims, 1);
});

test("a citation trailer with an unfetched source preserves the factual claim and explicit missing evidence", async () => {
  const { conv, entry, requests, source } = setup();
  source(alphaUrl, alphaFacts);
  const answer = [
    "Alpha embeds its storage engine in the application.",
    `— [example.com/alpha/runtime](${alphaUrl})`, "",
    "Beta runs a separate database server.",
    `— [example.com/beta/runtime](${betaUrl})`,
  ].join("\n");
  const review = await reviewAnswer(conv.id, entry.run.id, answer);
  const request = requests[0], checks = Object.values(request.state.research_checks);
  assert.equal(requests.length, 1);
  assert.equal(checks.length, 2);
  const missing = claimWith(checks, "Beta runs a separate database server.");
  assert.equal(missing.claim, "Beta runs a separate database server.");
  assert.deepEqual(missing.sources, []);
  assert.match(missing.reason, /no usable matching tool evidence/);
  assert.equal(request.questions[missing.id], undefined, "No model judgment is fabricated when source provenance is missing.");
  assert.equal(review.answers[missing.id], undefined);
  assert.equal(review.researchChecks.unlinkedClaims, 0, "This claim is cited, but its source was not fetched.");
  assert.equal(review.status, "uncertain");
  assert.match(review.detail, /Source review incomplete/);
});
