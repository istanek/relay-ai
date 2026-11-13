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

const releaseUrl = "https://source.example/releases/v1.2", docsRequested = "https://source.example/install.html",
  docsFinal = "https://source.example/install/", installerUrl = "https://installer.example/windows",
  missingUrl = "https://source.example/install/?platform=unrecorded";
const filename = "llama-b9001-bin-win-arm64.zip";
const packageFact = `Release asset: ${filename}. This package is ARM64 CPU only; it does not enable CUDA.`;
const distantFact = "System requirements: Windows 11 is required and this package does not include Vulkan.";
const metadata = Array.from({ length: 100 }, (_, index) => JSON.stringify({ name: `generic-model-metadata-${index}`,
  version: "old", content_type: "application/octet-stream", download_count: 1200, support: "metadata only" })).join("\n");
const releaseText = `${metadata}\n${packageFact}\n${metadata}\n${distantFact}\n${metadata}`;
const docsText = "Version 1.2 does not support native Windows. Use WSL2 to run this Linux runtime; this is not a native Windows installation.";
const installerText = "OllamaSetup.exe supports Windows ARM64, but GPU acceleration is unavailable in this installer.";
const claim = `The asset \`${filename}\` is ARM64 CPU only, requires Windows 11 and does not include Vulkan; version 1.2 does not support native Windows and requires WSL2; \`OllamaSetup.exe\` supports Windows ARM64 but not GPU acceleration.`;
const citations = `[Source](${releaseUrl}) [Source](${docsRequested}) [Source](${docsFinal}) [Source](${installerUrl})`;
const separator = "\n[… source text omitted …]\n";

function setup(judgments = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "source-preparation-fixture-secret", TYPESAFE_BASE_URL: "http://127.0.0.1:1/v1" });
  const conv = createConversation("Source preparation fixture"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  addMessage(conv.id, "user", "Compare the release asset and Windows installation restrictions using the cited sources.", { runId: entry.run.id });
  const requests = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "http://127.0.0.1:1/v1/systemone", "The fixture never fetches the cited websites or a live Jev endpoint.");
    const request = JSON.parse(init.body); requests.push(request);
    const values = Object.fromEntries(Object.keys(request.questions).filter(id => id.startsWith("steers_")).map(id => [id, .01]));
    values.presents_as_current = .01;
    for (const id of Object.keys(request.questions)) if (id.startsWith("source_claim_")) values[id] = "not_shown";
    Object.assign(values, judgments);
    // Deliberately abstain: these tests inspect transmitted evidence, not the model's real-world accuracy.
    return new Response(JSON.stringify(jevAnswers(request, values)), { headers: { "content-type": "application/json" } });
  };
  let sequence = 0;
  const record = (name, args, result, { resultName = name, mismatchedCallId = false } = {}) => {
    const id = `source_call_${++sequence}`;
    addMessage(conv.id, "assistant", "", { runId: entry.run.id, toolCalls: JSON.stringify([
      { id, type: "function", function: { name, arguments: JSON.stringify(args) } },
    ]) });
    return addMessage(conv.id, "tool", JSON.stringify(result), { runId: entry.run.id, name: resultName,
      toolCallId: mismatchedCallId ? `unmatched_${id}` : id, state: "done" });
  };
  const exhaustGeneralArguments = () => {
    for (let index = 0; index < 3; index++) record("read_file", { path: `unrelated-${index}-${"x".repeat(3000)}` }, { text: "Unrelated setup result." });
  };
  const sources = () => ({
    release: record("fetch_page", { url: releaseUrl }, { url: releaseUrl, title: "Release assets", text: releaseText }),
    docs: record("fetch_page", { url: docsRequested }, { url: docsFinal, title: "Runtime installation", text: docsText }),
    installer: record("fetch_page", { url: installerUrl }, { url: installerUrl, title: "Windows installer", text: installerText }),
  });
  return { conv, entry, requests, record, sources, exhaustGeneralArguments };
}

test("reviewAnswer sends three exact sources despite clipped general arguments and persists the same technical excerpts", async () => {
  const { conv, entry, requests, sources, exhaustGeneralArguments } = setup();
  exhaustGeneralArguments();
  const recorded = sources();
  const review = await reviewAnswer(conv.id, entry.run.id, `${claim} ${citations}`);
  assert.equal(requests.length, 1);
  assert.equal(review.status, "uncertain", "The mock abstention remains an abstention after source preparation improves.");
  const request = requests[0], check = request.state.research_checks.source_claim_1;
  assert.equal(check.sources.length, 3, "Requested and final aliases must not duplicate or displace another cited source.");
  assert.deepEqual(check.sources.map(source => source.url), [releaseUrl, docsFinal, installerUrl]);
  assert.deepEqual(check.sources.map(source => source.evidenceId), [recorded.release.id, recorded.docs.id, recorded.installer.id]);
  assert.equal(check.reason, undefined, "All four citations have three distinct recorded sources.");
  assert.ok(request.state.evidence.filter(item => item.tool === "fetch_page").every(item => item.action_excerpted),
    "The fixture really exhausted the general requested-action budget before the fetched pages.");
  assert.ok(review.gaps.includes("actions_truncated"));
  assert.ok(review.gaps.includes("evidence_truncated"), "The source payload exceeds the generic evidence budget.");
  const [release, docs, installer] = check.sources;
  assert.ok(release.text.includes(packageFact), "The exact technical filename and its nearby negative qualification reach Jev.");
  assert.ok(release.text.includes(distantFact), "A second distant fact is retained instead of repeated metadata.");
  const pieces = release.text.split(separator);
  assert.ok(pieces.length >= 2 && pieces.length <= 3, "Separated facts use bounded windows with explicit omission markers.");
  let previous = -1;
  for (const piece of pieces) {
    const position = releaseText.indexOf(piece, previous + 1);
    assert.ok(position >= 0, "Every passage is an unchanged, ordered substring of the recorded source.");
    previous = position;
  }
  assert.equal(release.excerpted, true);
  assert.equal(docs.text, docsText);
  assert.equal(installer.text, installerText);
  assert.equal(docs.excerpted, false);
  assert.ok(check.sources.reduce((size, source) => size + source.text.length, 0) <= 3000);
  assert.ok(Buffer.byteLength(JSON.stringify(review.researchChecks)) <= 24000);
  assert.deepEqual(review.researchChecks.checks[0], check);
  assert.deepEqual(JSON.parse(getJudgment(entry.run.id, review.inputHash).response).researchChecks, review.researchChecks);
  finishRun(entry.run.id, "completed");
  saveReceipt(entry.run.id, buildReceipt(entry.run.id));
  assert.deepEqual(JSON.parse(getRun(entry.run.id).receipt).semanticReview.researchChecks.checks[0], check,
    "The saved receipt uses the exact passages and final URLs that the model was given.");
});

test("unfetched URL variants stay missing beside three matched sources and mismatched tool calls cannot establish redirects", async () => {
  const { conv, entry, requests, sources, record } = setup();
  sources();
  const idMismatch = "https://source.example/unmatched.html", nameMismatch = "https://source.example/wrong-tool.html";
  record("fetch_page", { url: idMismatch }, { url: "https://source.example/unmatched/", text: "Similar installation text." }, { mismatchedCallId: true });
  record("read_file", { url: nameMismatch }, { url: "https://source.example/wrong-tool/", text: "Similar installation text." }, { resultName: "fetch_page" });
  const answer = `${claim} ${citations} [Source](${missingUrl})\n\n` +
    `The unrecorded variant offers Windows support. [Source](${missingUrl})\n\n` +
    `A different installation is supported. [Source](${idMismatch}) [Source](${nameMismatch})`;
  const review = await reviewAnswer(conv.id, entry.run.id, answer);
  const request = requests[0], checks = review.researchChecks.checks;
  assert.equal(requests.length, 1);
  assert.equal(checks.length, 3);
  assert.equal(checks[0].sources.length, 3);
  assert.match(checks[0].reason, /1 cited source\(s\) have no usable matching tool evidence/);
  for (const index of [1, 2]) {
    assert.deepEqual(checks[index].sources, []);
    assert.match(checks[index].reason, /no usable matching tool evidence/);
    assert.equal(request.questions[`source_claim_${index + 1}`], undefined, "Missing provenance must never fabricate a model judgment.");
  }
  assert.equal(review.status, "uncertain");
  finishRun(entry.run.id, "completed");
  saveReceipt(entry.run.id, buildReceipt(entry.run.id));
  assert.deepEqual(JSON.parse(getRun(entry.run.id).receipt).semanticReview.researchChecks, review.researchChecks);
});

test("date advisory reads original source timestamps beyond the remote evidence excerpt without approving unverified claims", async () => {
  const { conv, entry, requests, record } = setup({ presents_as_current: .99 });
  const freshDate = new Date().toISOString().slice(0, 10), stamp = `${freshDate}T04:23:57Z`;
  const url = "https://source.example/current-release";
  record("fetch_page", { url }, { url, text: `Archive: 2024-09-20. This software requires Python.\n${"Unrelated metadata. ".repeat(5000)}\nPublished: ${stamp}\n${"Unrelated metadata. ".repeat(5000)}` });
  const answer = `The current software requires Python. [Source](${url})`;
  const review = await reviewAnswer(conv.id, entry.run.id, answer);
  assert.equal(requests.length, 1);
  assert.ok(review.gaps.includes("evidence_truncated"));
  assert.ok(!JSON.stringify(requests[0].state).includes(stamp), "The relevant timestamp really is outside the bounded remote evidence.");
  assert.doesNotMatch(review.advisory || "", /newest date found|no dates were found/);
  assert.equal(review.status, "uncertain", "A recent source date cannot promote the mock's not-shown claim to verified.");
  assert.equal(review.answers.source_claim_1.decision, "not_shown");
  assert.deepEqual(await reviewAnswer(conv.id, entry.run.id, answer), review);
  assert.equal(requests.length, 1, "Viewing the same review does not dispatch a paid recheck.");
});

test("date advisory ignores failed source results and request or retrieval metadata", async () => {
  const { conv, entry, record } = setup({ presents_as_current: .99 });
  const stamp = new Date().toISOString(), url = "https://source.example/archive";
  record("fetch_page", { url, requestedAt: stamp }, { url, fetchedAt: stamp, text: "Source dated September 20, 2024. The archive is closed." });
  record("fetch_page", { url: "https://source.example/error" }, { url: "https://source.example/error", error: "Fetch failed", text: `Published ${stamp}` });
  const review = await reviewAnswer(conv.id, entry.run.id, `The archive is currently closed. [Source](${url})`);
  assert.match(review.advisory || "", /newest date found in the supplied sources is 2024-09-20/);
  assert.equal(review.status, "uncertain");
});

test("early cited pages survive 49 later recalls and file checks without expanding the remote review budget", async () => {
  const { conv, entry, requests, record } = setup({ presents_as_current: .99 });
  const stamp = new Date().toISOString(), pages = [];
  for (let index = 0; index < 6; index++) {
    const url = `https://source.example/guide-${index}.html`, finalUrl = `https://source.example/guide-${index}/`;
    const fact = `Feature ${index} requires an explicit configuration change.`;
    const row = record("fetch_page", { url }, { url: finalUrl, text: `${fact} Published ${stamp}.` });
    pages.push({ url, finalUrl, fact, row });
  }
  for (let index = 0; index < 49; index++) record(index < 45 ? "obs_recall" : "read_file", { page: index + 1 }, { text: "Later unrelated work." });
  const answer = pages.map(page => `${page.fact} [Source](${page.url})`).join("\n\n");
  const review = await reviewAnswer(conv.id, entry.run.id, answer), request = requests[0];
  // The owner decided on 2026-11-13 that the byte budget alone bounds the general evidence: the newest 24 results are no
  // longer a second bound, so these 55 short results are all there, and the pages with them.
  assert.equal(review.evidenceBytes.omittedTools, 0, "The byte budget alone bounds the general evidence.");
  assert.equal(request.state.evidence.length, 55);
  assert.equal(request.state.evidence.filter(item => item.tool === "fetch_page").length, 6);
  assert.equal(review.researchChecks.checks.length, 6);
  for (const [index, page] of pages.entries()) {
    const check = review.researchChecks.checks[index], source = check.sources[0];
    assert.equal(check.sources.length, 1);
    assert.equal(check.reason, undefined);
    assert.equal(source.url, page.finalUrl, "Recorded redirects still pair early requested URLs.");
    assert.equal(source.evidenceId, page.row.id);
    assert.ok(source.text.includes(page.fact));
    assert.ok(request.questions[check.id]);
    assert.equal(review.answers[check.id].decision, "not_shown");
  }
  assert.equal(review.status, "uncertain", "More complete inputs do not change the mock's judgments.");
  assert.doesNotMatch(review.advisory || "", /newest date found|no dates were found/);
  assert.ok(Buffer.byteLength(JSON.stringify(request.state)) <= 96000);
  assert.ok(Buffer.byteLength(JSON.stringify(review.researchChecks)) <= 24000);
  assert.equal(requests.length, 1);
  assert.deepEqual(await reviewAnswer(conv.id, entry.run.id, answer), review);
  assert.equal(requests.length, 1, "The same saved review is reused.");
  finishRun(entry.run.id, "completed");
  saveReceipt(entry.run.id, buildReceipt(entry.run.id));
  assert.deepEqual(JSON.parse(getRun(entry.run.id).receipt).semanticReview.researchChecks, review.researchChecks);
});

test("an old successful source cannot survive a failed retry merely because the retry crossed the general cutoff", async () => {
  const { conv, entry, record, requests } = setup({ presents_as_current: .99 });
  const url = "https://source.example/retried";
  record("fetch_page", { url }, { url, text: `Feature X is enabled. Published ${new Date().toISOString()}` });
  for (let index = 0; index < 30; index++) record("obs_recall", { page: index + 1 }, { text: "Other work." });
  record("fetch_page", { url }, { url, error: "Fetch failed" });
  const review = await reviewAnswer(conv.id, entry.run.id, `Feature X is currently enabled. [Source](${url})`);
  assert.deepEqual(review.researchChecks.checks[0].sources, []);
  assert.equal(requests[0].questions.source_claim_1, undefined);
  assert.match(review.advisory, /no dates were found/);
  assert.equal(review.status, "uncertain");
});

test("early search snippets and provider reports keep their weaker source kind and redact known secrets", async () => {
  const { conv, entry, record, requests } = setup();
  const searchUrl = "https://source.example/snippet", reportUrl = "https://source.example/report";
  record("web_search", { query: "feature availability" }, { results: [{ url: searchUrl, snippet: "Feature Y is enabled. source-preparation-fixture-secret" }] });
  record("x_search", { query: "feature availability" }, { sources: [{ url: reportUrl }], report: "Feature Z may be enabled. source-preparation-fixture-secret", truncated: true });
  for (let index = 0; index < 25; index++) record("obs_recall", { page: index + 1 }, { text: "Other work." });
  const review = await reviewAnswer(conv.id, entry.run.id,
    `Feature Y is enabled. [Source](${searchUrl})\n\nFeature Z may be enabled. [Source](${reportUrl})`);
  const sources = review.researchChecks.checks.map(check => check.sources[0]);
  assert.deepEqual(sources.map(source => source.kind), ["search_snippet", "provider_report"]);
  assert.ok(sources.every(source => source.excerpted));
  assert.doesNotMatch(JSON.stringify(requests[0]), /source-preparation-fixture-secret/);
  assert.doesNotMatch(JSON.stringify(review), /source-preparation-fixture-secret/);
  assert.equal(review.status, "uncertain");
});

test("GitHub outage evidence cannot supply citation passages or currency when raw documentation is available", async () => {
  const { conv, entry, record, requests } = setup({ presents_as_current: .99 });
  const blob = "https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md";
  const raw = "https://raw.githubusercontent.com/ggml-org/llama.cpp/master/docs/build.md";
  record("fetch_page", { url: blob }, { url: blob, title: "Unicorn! · GitHub",
    text: "We're having a really bad day. The Unicorns have taken over. We're doing our best to get them under control and get GitHub back up and running. " + new Date().toISOString() });
  const source = record("fetch_page", { url: raw }, { url: raw, title: "Build documentation",
    text: "The Windows ARM64 build uses CMake. Published 2024-09-20." });
  const review = await reviewAnswer(conv.id, entry.run.id, `The Windows ARM64 build currently uses CMake. [Build guide](${blob})`);
  const check = requests[0].state.research_checks.source_claim_1;
  assert.equal(check.sources.length, 1);
  assert.equal(check.sources[0].url, raw);
  assert.equal(check.sources[0].evidenceId, source.id);
  assert.doesNotMatch(check.sources[0].text, /Unicorns|bad day/);
  assert.match(review.advisory, /newest date found in the supplied sources is 2024-09-20/);
  assert.equal(review.answers.source_claim_1.decision, "not_shown", "Pairing a source does not override the mock judgment.");
  assert.equal(requests.length, 1);
  const receipt = buildReceipt(entry.run.id);
  assert.deepEqual(receipt.sources, [{ url: raw, title: "Build documentation" }]);
  assert.deepEqual(receipt.semanticReview.researchChecks, review.researchChecks);
});
