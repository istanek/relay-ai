import test from "node:test";
import assert from "node:assert/strict";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

const page = (id, url, text, title = "Recorded source") => ({
  id, tool: "fetch_page", state: "done", requested_action: JSON.stringify({ url }), action_excerpted: false,
  result: JSON.stringify({ url, title, text }), excerpted: false,
});
const url = "https://example.com/guide";
const directUrls = check => check.sources.map(source => source.url);
const contextualUrls = check => (check.contextual_sources || []).map(source => source.url);
const byClaim = (result, text) => {
  const check = result.checks.find(candidate => candidate.claim === text);
  assert.ok(check, `Missing verbatim claim: ${text}`);
  return check;
};

test("one paragraph yields sentence checks with its complete later qualification retained as context", () => {
  const paragraph = "The package supports GPU acceleration. It is still a preview. This applies only to the development build, not the public installer.";
  const result = prepareResearchChecks(`${paragraph} [Source](${url})`, [page("guide", url, paragraph)]);
  assert.deepEqual(result.checks.map(check => check.claim), [
    "The package supports GPU acceleration.",
    "It is still a preview.",
    "This applies only to the development build, not the public installer.",
  ]);
  assert.equal(result.unlinkedClaims, 0);
  for (const check of result.checks) {
    assert.equal(check.answer_context, paragraph, "A later scope qualification must remain available when judging an earlier sentence.");
    assert.deepEqual(directUrls(check), [url]);
    assert.deepEqual(contextualUrls(check), []);
  }
});

test("sentence boundaries preserve versions, Czech dates, quoted punctuation and inline code", () => {
  const first = 'Verze v2.4.1 vyšla 23. 9. 2026 a dokumentace uvádí „Je to preview. Není to finální vydání.“';
  const second = "Příkaz `node app.v2.js` načítá `C:\\models\\v2.4.1\\config.json` a hodnotu `first. second`.";
  const result = prepareResearchChecks(`${first} ${second} [Zdroj](${url})`, [page("guide", url, `${first} ${second}`)]);
  assert.deepEqual(result.checks.map(check => check.claim), [first,
    "Příkaz node app.v2.js načítá C:\\models\\v2.4.1\\config.json a hodnotu first. second."]);
  assert.equal(result.unlinkedClaims, 0);
  assert.equal(result.omittedClaims, 0);
});

test("a comparison and its uncertainty are not cut apart at commas or semicolons", () => {
  const claim = "The release enables GPU acceleration, whereas the developer guide says CPU-only; the reason for that difference is not established.";
  const result = prepareResearchChecks(`${claim} [Source](${url})`, [page("guide", url, claim)]);
  assert.deepEqual(result.checks.map(check => check.claim), [claim]);
});

test("inline source links stay with their own sentences rather than migrating throughout a paragraph", () => {
  const firstUrl = "https://example.com/first", secondUrl = "https://example.com/second";
  const result = prepareResearchChecks(
    `The [release](${firstUrl}) enables CPU support. The [guide](${secondUrl}) describes GPU limitations.`,
    [page("first", firstUrl, "The release enables CPU support."), page("second", secondUrl, "The guide describes GPU limitations.")]);
  assert.equal(result.checks.length, 2);
  assert.deepEqual(directUrls(byClaim(result, "The release enables CPU support.")), [firstUrl]);
  assert.deepEqual(directUrls(byClaim(result, "The guide describes GPU limitations.")), [secondUrl]);
});

test("a citation following sentence punctuation stays with that sentence when there is another citation", () => {
  const firstUrl = "https://example.com/first", secondUrl = "https://example.com/second";
  const result = prepareResearchChecks(
    `The release enables CPU support. [Source](${firstUrl}) The guide describes GPU limitations. [Source](${secondUrl})`,
    [page("first", firstUrl, "CPU support."), page("second", secondUrl, "GPU limitations.")]);
  assert.deepEqual(directUrls(byClaim(result, "The release enables CPU support.")), [firstUrl]);
  assert.deepEqual(directUrls(byClaim(result, "The guide describes GPU limitations.")), [secondUrl]);
});

test("parenthesized citation clusters retain the source of each preceding sentence", () => {
  const firstUrl = "https://example.com/product-a", secondUrl = "https://example.com/product-b";
  const result = prepareResearchChecks(
    `Product A supports ARM. ([Source](${firstUrl})) Product B supports CUDA. ([Source](${secondUrl}))`,
    [page("product-a", firstUrl, "Product A supports ARM."), page("product-b", secondUrl, "Product B supports CUDA.")]);
  assert.equal(result.checks.length, 2);
  assert.equal(result.unlinkedClaims, 0);
  assert.equal(result.omittedClaims, 0);
  assert.deepEqual(directUrls(byClaim(result, "Product A supports ARM.")), [firstUrl]);
  assert.deepEqual(directUrls(byClaim(result, "Product B supports CUDA.")), [secondUrl]);
});

test("an ordinal at the start of a later Czech sentence is a date rather than a list marker", () => {
  const paragraph = "Verze je dostupná. 12. října 2026 vydali opravu.";
  const result = prepareResearchChecks(`${paragraph} [Zdroj](${url})`, [page("guide", url, paragraph)]);
  assert.deepEqual(result.checks.map(check => check.claim), ["Verze je dostupná.", "12. října 2026 vydali opravu."]);
  assert.equal(result.unlinkedClaims, 0);
  assert.equal(result.omittedClaims, 0);
  assert.equal(result.checks[1].answer_context, paragraph);
});

test("a factual anchor at paragraph end does not become a shared source for an earlier uncited sentence", () => {
  const gpuUrl = "https://example.com/gpu-limitations";
  const result = prepareResearchChecks(
    `CPU support is documented. GPU acceleration is [not supported](${gpuUrl}).`,
    [page("gpu-guide", gpuUrl, "GPU acceleration is not supported.")]);
  assert.deepEqual(result.checks.map(check => check.claim), ["GPU acceleration is not supported."]);
  assert.deepEqual(directUrls(result.checks[0]), [gpuUrl]);
  assert.equal(result.unlinkedClaims, 1);
  assert.equal(result.omittedClaims, 0);
  assert.equal(result.checks[0].answer_context, "CPU support is documented. GPU acceleration is not supported.");
});

test("a sole paragraph-end citation cluster is shared by the paragraph's sentence checks", () => {
  const secondUrl = "https://example.com/release";
  const result = prepareResearchChecks(`CPU support is available. GPU support remains experimental. [1](${url}) [2](${secondUrl})`,
    [page("guide", url, "GPU support remains experimental."), page("release", secondUrl, "CPU support is available.")]);
  assert.equal(result.checks.length, 2);
  for (const check of result.checks) assert.deepEqual(directUrls(check), [url, secondUrl]);
  assert.equal(result.unlinkedClaims, 0);
});

test("sentences without a citation remain uncovered even when a neighboring sentence has an inline citation", () => {
  const result = prepareResearchChecks(`GPU support is available. The [guide](${url}) documents CPU support. Every installer supports both.`,
    [page("guide", url, "The guide documents CPU support.")]);
  assert.deepEqual(result.checks.map(check => check.claim), ["The guide documents CPU support."]);
  assert.equal(result.unlinkedClaims, 2);
  assert.equal(result.omittedClaims, 0);
  assert.match(result.checks[0].answer_context, /Every installer supports both\./);
});

test("a paragraph's trailing source does not silently cover uncited prose in another paragraph or list item", () => {
  const result = prepareResearchChecks([
    "GPU support is available. Every installer supports it.", "",
    `The guide documents CPU support. [Source](${url})`, "",
    "- All devices are compatible.",
    `- The supported device list is incomplete. [Source](${url})`,
  ].join("\n"), [page("guide", url, "The guide documents CPU support. The supported device list is incomplete.")]);
  assert.equal(result.checks.length, 2);
  assert.equal(result.unlinkedClaims, 3);
});

const releaseUrl = "https://github.com/acme/orion/releases/tag/v2.4.1";
const guideUrl = "https://raw.githubusercontent.com/acme/orion/main/docs/windows.md";
const releaseClaim = "Orion v2.4.1 enables GPU acceleration.";
const comparison = "The developer guide says CPU-only, unlike release v2.4.1; the scope of this difference is not established.";
const releaseEvidence = () => [
  page("release", releaseUrl, releaseClaim, "Orion v2.4.1 release notes"),
  page("developer-guide", guideUrl, "Windows builds do not include GPU acceleration libraries.", "Windows developer guide"),
];
const compareAnswer = (first = `${releaseClaim} [Source](${releaseUrl})`, current = comparison, source = guideUrl) =>
  `${first}\n\n${current} [Source](${source})`;

test("an explicit release reference can pair the immediately previous same-project source as separately marked context", () => {
  const result = prepareResearchChecks(compareAnswer(), releaseEvidence());
  const check = byClaim(result, comparison);
  assert.deepEqual(directUrls(check), [guideUrl]);
  assert.deepEqual(contextualUrls(check), [releaseUrl]);
  const context = check.contextual_sources[0];
  assert.equal(context.reference, "v2.4.1");
  assert.equal(context.provenance, "previous_paragraph");
  assert.equal(context.evidenceId, "release");
  assert.equal(context.kind, "page");
  assert.match(context.text, /Orion v2\.4\.1 enables GPU acceleration/);
  assert.ok(check.reason, "Inherited context must not silently repair the missing direct citation.");
  assert.match(check.reason, /context|previous|direct|citat/i);
});

test("a build-tag comparison retains its exact reference without version guessing", () => {
  const buildUrl = "https://github.com/acme/orion/releases/tag/b12345";
  const claim = "The guide differs from release b12345; their scope is unclear.";
  const result = prepareResearchChecks(compareAnswer(`Build b12345 includes a preview. [Source](${buildUrl})`, claim), [
    page("build-release", buildUrl, "Build b12345 includes a preview.", "b12345"), ...releaseEvidence(),
  ]);
  assert.deepEqual(contextualUrls(byClaim(result, claim)), [buildUrl]);
  assert.equal(byClaim(result, claim).contextual_sources[0].reference, "b12345");
});

test("same version numbers from another repository cannot fill a comparison's missing source", () => {
  const otherUrl = "https://github.com/other/nebula/releases/tag/v2.4.1";
  const result = prepareResearchChecks(compareAnswer(`Nebula v2.4.1 enables GPU acceleration. [Source](${otherUrl})`), [
    ...releaseEvidence(), page("other", otherUrl, "Nebula v2.4.1 enables GPU acceleration.", "v2.4.1"),
  ]);
  assert.deepEqual(contextualUrls(byClaim(result, comparison)), []);
  assert.deepEqual(directUrls(byClaim(result, comparison)), [guideUrl]);
});

test("a nearby but different version never substitutes for the explicitly named release", () => {
  const otherUrl = "https://github.com/acme/orion/releases/tag/v2.4.10";
  const result = prepareResearchChecks(compareAnswer(`Orion v2.4.10 enables GPU acceleration. [Source](${otherUrl})`), [
    ...releaseEvidence(), page("other-version", otherUrl, "Orion v2.4.10 enables GPU acceleration.", "v2.4.10"),
  ]);
  assert.deepEqual(contextualUrls(byClaim(result, comparison)), []);
});

test("ambiguous previous sources for the exact same release remain unpaired", () => {
  const secondReleaseUrl = "https://github.com/acme/orion/blob/v2.4.1/CHANGELOG.md";
  const result = prepareResearchChecks(compareAnswer(`${releaseClaim} [1](${releaseUrl}) [2](${secondReleaseUrl})`), [
    ...releaseEvidence(), page("changelog", secondReleaseUrl, "A different changelog for v2.4.1.", "v2.4.1 changelog"),
  ]);
  assert.deepEqual(contextualUrls(byClaim(result, comparison)), []);
});

test("uncited, nonadjacent and heading-separated releases are not inherited into a comparison", () => {
  for (const prior of [
    releaseClaim,
    `${releaseClaim} [Source](${releaseUrl})\n\nAn unrelated intervening paragraph.`,
    `${releaseClaim} [Source](${releaseUrl})\n\n## Another comparison`,
  ]) {
    const result = prepareResearchChecks(compareAnswer(prior), releaseEvidence());
    assert.deepEqual(contextualUrls(byClaim(result, comparison)), [], prior);
  }
});

test("implicit references and version-shaped inline examples do not establish a contextual source", () => {
  for (const claim of [
    "The guide disagrees with that release; the scope is unclear.",
    "The guide shows the example filename `v2.4.1.json`; its scope is unclear.",
    "The guide lists the command `echo v2.4.1`; its effect is unclear.",
  ]) {
    const result = prepareResearchChecks(compareAnswer(undefined, claim), releaseEvidence());
    const current = result.checks.at(-1);
    assert.deepEqual(contextualUrls(current), [], claim);
  }
});

test("a standalone backtick-formatted release reference can pair context but a command containing it cannot", () => {
  const releaseReference = "The guide differs from release `v2.4.1`; its scope is unclear.";
  const releaseResult = prepareResearchChecks(compareAnswer(undefined, releaseReference), releaseEvidence());
  const check = byClaim(releaseResult, "The guide differs from release v2.4.1; its scope is unclear.");
  assert.deepEqual(directUrls(check), [guideUrl]);
  assert.deepEqual(contextualUrls(check), [releaseUrl]);
  assert.equal(check.contextual_sources[0].reference, "v2.4.1");
  assert.equal(check.contextual_sources[0].provenance, "previous_paragraph");
  assert.ok(check.reason);

  const commandReference = "The guide shows command `echo v2.4.1`; its effect is unclear.";
  const commandResult = prepareResearchChecks(compareAnswer(undefined, commandReference), releaseEvidence());
  const commandCheck = byClaim(commandResult, "The guide shows command echo v2.4.1; its effect is unclear.");
  assert.deepEqual(directUrls(commandCheck), [guideUrl]);
  assert.deepEqual(contextualUrls(commandCheck), []);
});

test("claim capacity is distributed across paragraphs instead of being consumed by the first one", () => {
  const paragraphs = ["Alpha", "Beta", "Gamma", "Delta"].map(name =>
    `${name} supports CPU execution. ${name} supports offline operation. ${name} remains experimental. [Source](${url})`);
  const result = prepareResearchChecks(paragraphs.join("\n\n"), [page("guide", url, paragraphs.join(" "))]);
  assert.equal(result.checks.length, 6);
  assert.equal(result.omittedClaims, 6, "The omission count refers to unreviewed sentence units.");
  assert.equal(result.unlinkedClaims, 0);
  assert.deepEqual(result.checks.map(check => check.claim), [
    "Alpha supports CPU execution.", "Beta supports CPU execution.", "Gamma supports CPU execution.", "Delta supports CPU execution.",
    "Alpha supports offline operation.", "Beta supports offline operation.",
  ]);
  assert.deepEqual(result.checks.map(check => check.id), Array.from({ length: 6 }, (_, index) => `source_claim_${index + 1}`));
});

test("overlong parent context is omitted rather than losing a later caveat", () => {
  const sentences = Array.from({ length: 5 }, (_, index) => `Claim ${index + 1} ${"mentions a preview limitation ".repeat(22).trim()}.`);
  sentences.push("These observations apply only to unreleased builds, not the public installer.");
  assert.ok(sentences.join(" ").length > 2400);
  assert.ok(sentences.every(sentence => sentence.length < 1200));
  const result = prepareResearchChecks(`${sentences.join(" ")} [Source](${url})`, [page("guide", url, sentences.join(" "))]);
  assert.equal(result.checks.length, 0);
  assert.equal(result.omittedClaims, sentences.length);
  assert.equal(result.unlinkedClaims, 0);
});

test("UTF-8 payload and passage limits include sentence context and contextual-source metadata", () => {
  const paragraphs = Array.from({ length: 5 }, (_, index) => {
    const sentence = `Model ${index + 1} ${"支持预览版本 ".repeat(72).trim()}.`;
    return `${sentence} It remains experimental. [Source](${url})`;
  });
  const result = prepareResearchChecks(paragraphs.join("\n\n"), [page("guide", url, "支持预览版本 ".repeat(2000))]);
  assert.ok(result.checks.length > 0 && result.checks.length <= 6);
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 24_000);
  assert.equal(result.checks.length + result.omittedClaims, 10);
  for (const check of result.checks) {
    assert.ok(check.claim.length <= 1200);
    assert.ok((check.answer_context || "").length <= 2400);
    const sources = [...check.sources, ...(check.contextual_sources || [])];
    assert.ok(sources.reduce((total, source) => total + source.text.length, 0) <= 3000);
  }
});
