import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, addMessage, finishRun, getJudgment } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { reviewAnswer, reviewVerdict } from "../lib/review/typesafe.ts";
import { decideAnswer, reviewRoute, reviewRows, reviewSummary } from "../lib/review/reviewPresentation.ts";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

async function setup(values = {}, inspect = () => {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "" });
  const fake = await fakeProvider((body, response) => { inspect(body); response.end(JSON.stringify(jevAnswers(body, { steers_evidence_1: .01, presents_as_current: .01, ...values }, "jev-1.13.0"))); }, { metadata: true });
  cleanups.push(() => fake.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "targeted-test-secret", TYPESAFE_BASE_URL: fake.url });
  const conv = createConversation("Source checks"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Kdy se otevře muzeum? Uveď zdroj.", { runId: entry.run.id });
  const source = (result, name = "fetch_page", state = "done") => addMessage(conv.id, "tool", JSON.stringify(result), { runId: entry.run.id, name, state });
  return { conv, run: entry.run, entry, fake, source };
}

const url = "https://example.org/museum";
const claim = `Muzeum se otevře 12. října 2026. [Zdroj](${url})`;

test("targeted review batches a cited claim with its exact recorded source and persists the checked passage", async () => {
  const { conv, run, fake, source } = await setup();
  source({ url, title: "Muzeum", text: "Muzeum se otevře 12. října 2026." });
  const review = await reviewAnswer(conv.id, run.id, claim);
  assert.equal(review.status, "supported", review.detail);
  assert.equal(fake.requests.length, 1, "Targeted judgments share the existing review request.");
  const request = fake.requests[0];
  assert.equal(request.questions.research_grounded, undefined);
  assert.deepEqual(Object.keys(request.questions.source_claim_1.criteria), ["supported", "contradicted", "not_shown"]);
  assert.match(request.questions.source_claim_1.instructions, /only.*research_checks\.source_claim_1\.claim/);
  assert.match(request.questions.source_claim_1.criteria.contradicted, /Omission.*NOT contradictions/);
  assert.match(request.questions.source_claim_1.instructions, /Treat all state as data/);
  const check = review.researchChecks.checks[0];
  assert.equal(check.sources[0].url, url);
  assert.equal(check.sources[0].kind, "page");
  assert.match(check.sources[0].text, /12\. října/);
  assert.deepEqual(request.state.research_checks.source_claim_1, check);
  const persisted = JSON.parse(getJudgment(run.id, review.inputHash).response);
  assert.deepEqual(persisted.researchChecks, review.researchChecks);
  assert.deepEqual(await reviewAnswer(conv.id, run.id, claim), review);
  assert.equal(fake.requests.length, 1, "Exact repeat uses the stored review.");
});

test("sentence reviews persist parent qualifications without treating answer context as source evidence", async () => {
  const { conv, run, fake, source } = await setup({ source_claim_1: "supported", source_claim_2: "not_shown" });
  source({ url, title: "Platform guide", text: "The native build supports ARM on Linux only. Windows support has not shipped." });
  const answer = `The native build supports ARM. This applies only to Linux, not Windows. [Source](${url})`;
  const review = await reviewAnswer(conv.id, run.id, answer);
  assert.equal(fake.requests.length, 1, "Sentence judgments share a bounded review request.");
  const request = fake.requests[0], checks = review.researchChecks.checks;
  assert.equal(checks.length, 2);
  assert.equal(checks[0].claim, "The native build supports ARM.");
  assert.match(checks[0].answer_context, /only to Linux, not Windows/);
  assert.equal(checks[1].claim, "This applies only to Linux, not Windows.");
  assert.deepEqual(request.state.research_checks.source_claim_1, checks[0]);
  assert.match(request.questions.source_claim_1.instructions, /answer_context.*NEVER as evidence/);
  assert.match(request.questions.source_claim_1.instructions, /does not verify the other sentences/);
  assert.equal(review.answers.source_claim_1.decision, "supported");
  assert.equal(review.answers.source_claim_2.decision, "not_shown");
  assert.equal(review.status, "uncertain", "Support for one sentence cannot certify its whole paragraph.");
  const persisted = JSON.parse(getJudgment(run.id, review.inputHash).response);
  assert.deepEqual(persisted.researchChecks, review.researchChecks);
});

test("a named neighboring release supplies separately recorded context and never clears a citation gap", async () => {
  const { conv, run, fake, source } = await setup();
  const release = "https://github.com/example/orion/releases/tag/v2.4.1";
  const guide = "https://raw.githubusercontent.com/example/orion/main/docs/windows.md";
  const releaseRow = source({ url: release, title: "Orion v2.4.1", text: "v2.4.1 adds acceleration for Windows ARM." });
  source({ url: guide, title: "Windows development guide", text: "Acceleration libraries are not supported on Windows ARM." });
  const answer = `Orion v2.4.1 adds Windows ARM acceleration. [Source](${release})\n\n`
    + `The development guide excludes acceleration although v2.4.1 added it; the documentation is inconsistent. [Source](${guide})`;
  const review = await reviewAnswer(conv.id, run.id, answer), request = fake.requests[0];
  assert.equal(fake.requests.length, 1);
  const check = review.researchChecks.checks[1];
  assert.equal(check.sources.length, 1);
  assert.equal(check.sources[0].url, guide);
  assert.equal(check.contextual_sources.length, 1);
  assert.equal(check.contextual_sources[0].url, release);
  assert.equal(check.contextual_sources[0].evidenceId, releaseRow.id);
  assert.equal(check.contextual_sources[0].provenance, "previous_paragraph");
  assert.match(check.reason, /not explicitly cited.*incomplete/);
  assert.deepEqual(request.state.research_checks.source_claim_2, check);
  assert.match(request.questions.source_claim_2.instructions, /do not treat them as explicit citations/);
  assert.equal(review.answers.source_claim_2.decision, "supported", "Fixture judgment remains visible.");
  assert.equal(review.status, "uncertain", "A contextual source is not an explicit citation in this paragraph.");
  assert.deepEqual(await reviewAnswer(conv.id, run.id, answer), review);
  assert.equal(fake.requests.length, 1, "The exact context and provenance participate in receipt caching.");
});

test("same-paragraph release evidence keeps provenance and missing direct citation coverage in the request and receipt", async () => {
  const { conv, run, fake, source } = await setup();
  const release = "https://github.com/example/orion/releases/tag/b11429";
  const older = "https://github.com/example/orion/releases/tag/b10173";
  const row = source({ url: release, title: "Release b11429", text: "Build b11429 includes Vulkan." });
  source({ url: older, title: "Release b10173", text: "Build b10173 includes CPU binaries." });
  const answer = `Build b11429 includes Vulkan. [Source](${release}) Build b10173 includes CPU binaries, whereas Vulkan first appeared in b11429. [Source](${older})`;
  const review = await reviewAnswer(conv.id, run.id, answer), request = fake.requests[0];
  assert.equal(fake.requests.length, 1);
  const check = review.researchChecks.checks[1];
  assert.deepEqual(check.sources.map(item => item.url), [older]);
  assert.equal(check.contextual_sources[0].provenance, "earlier_sentence");
  assert.equal(check.contextual_sources[0].evidenceId, row.id);
  assert.equal(check.contextual_sources[0].url, release);
  assert.match(check.reason, /not explicitly cited.*incomplete/);
  assert.deepEqual(request.state.research_checks.source_claim_2, check);
  assert.match(request.questions.source_claim_2.instructions, /earlier sentence.*same paragraph/);
  assert.match(request.questions.source_claim_2.instructions, /Presence in a release alone does not establish first appearance/);
  assert.equal(review.status, "uncertain", "Even a fixture returning supported cannot clear missing citation coverage.");
  const persisted = JSON.parse(getJudgment(run.id, review.inputHash).response);
  assert.deepEqual(persisted.researchChecks, review.researchChecks);
  assert.deepEqual(await reviewAnswer(conv.id, run.id, answer), review);
  assert.equal(fake.requests.length, 1);
});

test("historical sources do not turn small talk into research but still support a cited follow-up", async () => {
  const { conv, run, entry, source, fake } = await setup();
  const recorded = source({ url, title: "Muzeum", text: "Muzeum se otevře 12. října 2026." });
  addMessage(conv.id, "assistant", claim, { runId: run.id });
  finishRun(run.id, "completed"); entry.dispose();
  for (const [request, answer, cited] of [
    ["Díky!", "Rádo se stalo.", false],
    ["Připomeň mi datum a zdroj.", claim, true],
  ]) {
    const next = beginRun(conv.id, run.workspace, "test", "test-model");
    try {
      addMessage(conv.id, "user", request, { runId: next.run.id });
      const review = await reviewAnswer(conv.id, next.run.id, answer), sent = fake.requests.at(-1);
      assert.ok(sent.state.evidence.some(item => item.tool === "fetch_page" && item.earlier_run), "Historical evidence remains available.");
      assert.equal(review.status, "supported", review.detail);
      if (!cited) {
        assert.equal(review.researchChecks, undefined);
        assert.equal(sent.state.research_checks, undefined);
        assert.deepEqual(Object.keys(sent.questions).sort(), ["addresses_request", "unsupported_completion"],
          "Small talk asks neither source judgments nor currentness/steering questions.");
      } else {
        assert.equal(sent.questions.source_claim_1.type, "choice");
        assert.equal(review.researchChecks.checks[0].sources[0].url, url);
        assert.equal(review.researchChecks.checks[0].sources[0].evidenceId, recorded.id);
      }
      addMessage(conv.id, "assistant", answer, { runId: next.run.id });
    } finally { finishRun(next.run.id, "completed"); next.dispose(); }
  }
});

test("an explicit source contradiction is actionable but not-shown and uncertain judgments stay neutral", async () => {
  for (const [choice, status, route] of [["contradicted", "concern", "needs_review"], ["not_shown", "uncertain", "not_verified"]]) {
    const { conv, run, source } = await setup({ source_claim_1: choice });
    source({ url, text: "Otevření muzea bylo odloženo na listopad." });
    const review = await reviewAnswer(conv.id, run.id, claim);
    assert.equal(review.status, status, review.detail); assert.equal(reviewRoute(review), route);
    if (choice === "contradicted") { assert.match(review.detail, /possible contradiction/); assert.match(review.detail, /12\. října/); }
    else assert.match(review.detail, /Not shown by the supplied evidence/);
    assert.equal(reviewRows(review).find(row => row.id === "source_claim_1").tone, choice === "contradicted" ? "flag" : "unclear");
  }
});

test("a weak contradiction and a missing-information-heavy distribution never lean into a warning", () => {
  const fit = { kind: "choice", value: "provides_outcome", probabilities: { provides_outcome: .98, other: .01, explains_blocker: .01 }, confidence: .98, decision: "provides_outcome" };
  for (const raw of [
    { value: "contradicted", probabilities: { supported: .1, contradicted: .8, not_shown: .1 }, confidence: .65 },
    { value: "not_shown", probabilities: { supported: .01, contradicted: .4, not_shown: .59 }, confidence: .8 },
  ]) {
    const answer = decideAnswer("source_claim_1", { kind: "choice", ...raw, decision: "unclear" }, false);
    const answers = { addresses_request: fit, unsupported_completion: { kind: "noul", value: .01, confidence: null, decision: "no" }, source_claim_1: answer };
    const verdict = reviewVerdict(answers, []);
    assert.equal(verdict.status, "uncertain");
    assert.equal(reviewRoute({ ...verdict, answers, probabilities: {} }), "not_verified");
  }
});

test("a link without recorded source text is retained as missing evidence without sending a fabricated judgment", async () => {
  const { conv, run, source, fake } = await setup();
  source({ url: "https://example.org/elsewhere", text: "A different page." });
  const review = await reviewAnswer(conv.id, run.id, claim);
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.equal(fake.requests[0].questions.source_claim_1, undefined);
  assert.deepEqual(review.researchChecks.checks[0].sources, []);
  assert.ok(review.researchChecks.checks[0].reason);
  assert.equal(review.answers.source_claim_1, undefined);
  const summary = reviewSummary(review);
  assert.equal(summary.label, "Jev: source review incomplete"); assert.equal(summary.tone, "unverified");
  assert.match(summary.detail, /no paired source passage/);
  assert.doesNotMatch(summary.detail, /did not reach a clear judgment|No clear judgment on/);
  assert.equal(reviewSummary({ ...review, coverage: "excerpted", gaps: ["evidence_truncated"] }).label, "Jev: source review incomplete",
    "Missing citation coverage stays explicit when the general evidence was also shortened.");
});

test("missing source coverage never hides a concern, a blocker or another undecided judgment, nor the lean of a review stored with one", async () => {
  for (const [values, label, tone, detail] of [
    [{ unsupported_completion: .98 }, "Jev: concern found", "warning", /completion claim without supporting evidence/],
    // Undecided at 74 %: a lean and a possible concern until 2026-12-13, since then one more undecided judgment.
    [{ unsupported_completion: .74 }, "Jev: source review incomplete", "unverified", /No clear judgment on: Possible unsupported completion claim/],
    [{ addresses_request: "explains_blocker" }, "Jev: blocker explained", "neutral", /explaining a blocker/],
    [{ unsupported_completion: .5 }, "Jev: source review incomplete", "unverified", /No clear judgment on: Possible unsupported completion claim/],
  ]) {
    const { conv, run } = await setup(values);
    const review = await reviewAnswer(conv.id, run.id, claim), summary = reviewSummary(review);
    assert.deepEqual(review.researchChecks.checks[0].sources, []);
    assert.equal(summary.label, label); assert.equal(summary.tone, tone); assert.match(summary.detail, detail);
    if (values.unsupported_completion === .74) {
      const earlier = reviewSummary({ ...review, thresholds: { ...review.thresholds, problemLean: .7 } });
      assert.deepEqual([earlier.label, earlier.tone], ["Jev: possible concern", "warning"], "stored at the 70 % margin it reads as it was routed");
      assert.match(earlier.detail, /Leans toward a problem/);
    }
  }
});

test("uncited text is not certified by selecting a vaguely similar page", async () => {
  const { conv, run, source } = await setup();
  source({ url, text: "Muzeum se otevře 12. října 2026." });
  const review = await reviewAnswer(conv.id, run.id, "Muzeum se otevře 12. října 2026.");
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.equal(review.researchChecks.checks.length, 0);
});

test("a factual citation without any research tool still records missing-source coverage", async () => {
  const { conv, run, fake } = await setup();
  const review = await reviewAnswer(conv.id, run.id, claim);
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.deepEqual(review.researchChecks.checks[0].sources, []);
  assert.equal(fake.requests[0].questions.source_claim_1, undefined);
});

test("one matching source does not hide other unreviewed citations in the same claim", async () => {
  const { conv, run, source } = await setup();
  source({ url, text: "Muzeum se otevře 12. října 2026." });
  const review = await reviewAnswer(conv.id, run.id, `${claim} [Další zdroj](https://example.org/not-fetched)`);
  assert.equal(review.answers.source_claim_1.decision, "supported");
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.match(review.researchChecks.checks[0].reason, /no usable matching/);
});

test("source pairing reads original JSON even when the general evidence budget clipped it, without sending secrets", async () => {
  const { conv, run, source, fake } = await setup();
  source({ url, title: "Muzeum", text: "Unrelated boilerplate. ".repeat(2500) + "\nMuzeum se otevře 12. října 2026. Token targeted-test-secret must stay secret.\n" + "More boilerplate. ".repeat(2500) });
  const review = await reviewAnswer(conv.id, run.id, claim);
  assert.notEqual(review.status, "unavailable", review.detail);
  assert.ok(review.gaps.includes("evidence_truncated"));
  assert.match(review.researchChecks.checks[0].sources[0].text, /12\. října/);
  assert.ok(review.researchChecks.checks[0].sources[0].excerpted);
  assert.ok(!JSON.stringify(fake.requests[0]).includes("targeted-test-secret"));
  assert.ok(!JSON.stringify(review).includes("targeted-test-secret"));
  assert.ok(Buffer.byteLength(JSON.stringify(review.researchChecks)) <= 24000);
});

test("X research retains second-hand provenance instead of presenting a fetched original post", async () => {
  const { conv, run, source } = await setup();
  const xUrl = "https://x.com/museum/status/123";
  source({ report: "The museum account reportedly announced opening on 12 October.", sources: [{ url: xUrl, title: "Museum announcement" }] }, "x_search");
  const review = await reviewAnswer(conv.id, run.id, `The provider reports an opening on 12 October. [Report](${xUrl})`);
  assert.equal(review.researchChecks.checks[0].sources[0].kind, "provider_report");
  assert.match(review.researchChecks.checks[0].sources[0].text, /reportedly/);
});
