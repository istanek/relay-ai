import test from "node:test";
import assert from "node:assert/strict";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

// Authored fixtures exercise rendered report layouts, not a copied private run.
const alphaUrl = "https://example.com/alpha/storage";
const betaUrl = "https://example.com/beta/storage";
const page = (id, url, text) => ({
  id, tool: "fetch_page", state: "done", requested_action: JSON.stringify({ url }), action_excerpted: false,
  result: JSON.stringify({ url, title: "Recorded project documentation", text }), excerpted: false,
});
const evidence = [
  page("alpha", alphaUrl, "Alpha embeds its storage engine in the application. It supports one writer at a time. Atomic commits survive interruptions."),
  page("beta", betaUrl, "Beta runs a separate database server. It supports concurrent writers. Replication uses an external server."),
];
const urls = check => check.sources.map(source => source.url);
const find = (result, text) => {
  const matches = result.checks.filter(check => check.claim.includes(text));
  assert.equal(matches.length, 1, `Expected exactly one claim containing ${JSON.stringify(text)}.`);
  return matches[0];
};

test("a directly cited first-column assertion is checked without covering an uncited sibling", () => {
  const result = prepareResearchChecks([
    "| Claim | Notes |", "| --- | --- |",
    `| Alpha embeds its engine [Source](${alphaUrl}) | No configuration needed |`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].claim, "Claim: Alpha embeds its engine");
  assert.deepEqual(urls(result.checks[0]), [alphaUrl]);
  assert.equal(result.unlinkedClaims, 1);
});

test("blank table cells are not counted as uncovered assertions", () => {
  const result = prepareResearchChecks([
    "| Project | Deployment | Notes |", "| --- | --- | --- |",
    `| Alpha | Embedded engine [Source](${alphaUrl}) | |`,
    `| | Separate server [Source](${betaUrl}) | |`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 2);
  assert.equal(result.unlinkedClaims, 0);
  assert.equal(result.checks[1].claim, "Deployment: Separate server");
  assert.deepEqual(urls(result.checks[1]), [betaUrl]);
});

test("heading and blockquote citations cannot become trailers of preceding prose", () => {
  for (const prefix of ["# ", "## Sources: ", "> "]) for (const separator of ["\n", "\n\n"]) {
    const result = prepareResearchChecks(`Alpha embeds its engine.${separator}${prefix}[Source](${alphaUrl})`, evidence);
    assert.deepEqual(result.checks, [], `${prefix} must be a scope boundary`);
    assert.equal(result.unlinkedClaims, 1);
  }
});

test("source-only tables do not create empty factual checks", () => {
  const result = prepareResearchChecks([
    "| Sources | References |", "| --- | --- |",
    `| [Source](${alphaUrl}) | [Source](${betaUrl}) |`,
  ].join("\n"), evidence);
  assert.deepEqual(result.checks, []);
  assert.equal(result.unlinkedClaims, 0);
});

test("citation-only lines attach to the preceding paragraph's facts instead of becoming URL claims", () => {
  for (const separator of ["\n", "\n\n"]) {
    const result = prepareResearchChecks([
      "Alpha embeds its storage engine in the application. It supports one writer at a time.",
      `— [example.com/alpha/storage](${alphaUrl})`,
    ].join(separator), evidence);
    assert.deepEqual(result.checks.map(check => check.claim), [
      "Alpha embeds its storage engine in the application.", "It supports one writer at a time.",
    ], `Citation placement ${JSON.stringify(separator)} must preserve factual claims.`);
    assert.equal(result.unlinkedClaims, 0);
    for (const check of result.checks) {
      assert.deepEqual(urls(check), [alphaUrl]);
      assert.doesNotMatch(check.claim, /example\.com/);
    }
  }
});

test("a citation-only continuation of a bullet does not cover a sibling bullet", () => {
  const result = prepareResearchChecks([
    "- Alpha embeds its storage engine in the application.",
    "- Beta runs a separate database server.",
    `  [Source](${betaUrl})`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 1);
  assert.equal(result.unlinkedClaims, 1);
  assert.equal(result.checks[0].claim, "Beta runs a separate database server.");
  assert.deepEqual(urls(result.checks[0]), [betaUrl]);
});

test("a different heading separates a citation-only line from prior claims", () => {
  const result = prepareResearchChecks([
    "Alpha embeds its storage engine in the application.", "", "## Further reading", "",
    `[example.com/alpha/storage](${alphaUrl})`,
  ].join("\n"), evidence);
  assert.deepEqual(result.checks, []);
  assert.equal(result.unlinkedClaims, 1);
});

test("explicit bibliography labels and their bare URL lists never retroactively cite a paragraph", () => {
  for (const heading of ["## Sources", "Sources:", "**Zdroje:**"]) {
    const result = prepareResearchChecks([
      "Alpha supports concurrent writers.", "", heading, "",
      `- ${alphaUrl}`, `- ${betaUrl}`,
    ].join("\n"), evidence);
    assert.deepEqual(result.checks, [], heading);
    assert.equal(result.unlinkedClaims, 1, heading);
  }
});

test("adjacent bare URL citation lines attach without dropping a missing source", () => {
  const missingUrl = "https://example.com/alpha/missing";
  const result = prepareResearchChecks([
    "Alpha embeds its storage engine in the application.",
    `${alphaUrl} · ${missingUrl}`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].claim, "Alpha embeds its storage engine in the application.");
  assert.deepEqual(urls(result.checks[0]), [alphaUrl]);
  assert.match(result.checks[0].reason, /1 cited source\(s\) have no usable matching tool evidence/);
});

test("comparison tables become separate row claims retaining their column labels and citations", () => {
  const result = prepareResearchChecks([
    "| Project | Deployment | Sources |",
    "| --- | --- | --- |",
    `| Alpha | Embedded storage engine | [Source](${alphaUrl}) |`,
    `| Beta | Separate database server | [Source](${betaUrl}) |`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 2);
  assert.equal(result.unlinkedClaims, 0);
  const alpha = find(result, "Alpha"), beta = find(result, "Beta");
  assert.match(alpha.claim, /Project/);
  assert.match(alpha.claim, /Deployment/);
  assert.match(alpha.claim, /Embedded storage engine/);
  assert.doesNotMatch(alpha.claim, /Beta|Separate database server/);
  assert.deepEqual(urls(alpha), [alphaUrl]);
  assert.match(beta.claim, /Deployment/);
  assert.match(beta.claim, /Separate database server/);
  assert.doesNotMatch(beta.claim, /Alpha|Embedded storage engine/);
  assert.deepEqual(urls(beta), [betaUrl]);
});

test("an uncited table row stays uncovered despite a cited neighboring row", () => {
  const result = prepareResearchChecks([
    "| Project | Deployment |",
    "| --- | --- |",
    `| Alpha | Embedded storage engine [Source](${alphaUrl}) |`,
    "| Beta | Separate database server |",
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 1);
  assert.equal(result.unlinkedClaims, 1);
  assert.match(result.checks[0].claim, /Alpha/);
  assert.doesNotMatch(result.checks[0].claim, /Beta/);
  assert.deepEqual(urls(result.checks[0]), [alphaUrl]);
});

test("an explicit table source trailer covers each row rather than becoming a source-label claim", () => {
  const result = prepareResearchChecks([
    "| Project | Deployment |",
    "| --- | --- |",
    "| Alpha | Embedded storage engine |",
    "| Beta | Separate database server |", "",
    `Table sources: [Source](${alphaUrl}) [Source](${betaUrl})`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 2);
  assert.equal(result.unlinkedClaims, 0);
  for (const check of result.checks) assert.deepEqual(urls(check), [alphaUrl, betaUrl]);
  find(result, "Alpha"); find(result, "Beta");
  assert.ok(result.checks.every(check => !check.claim.includes("Table sources")));
});

test("a separate bibliography does not retroactively cite an otherwise uncited table", () => {
  const result = prepareResearchChecks([
    "| Project | Deployment |",
    "| --- | --- |",
    "| Alpha | Embedded storage engine |",
    "| Beta | Separate database server |", "",
    "## Sources", "", `[Source](${alphaUrl}) [Source](${betaUrl})`,
  ].join("\n"), evidence);
  assert.deepEqual(result.checks, []);
  assert.equal(result.unlinkedClaims, 2);
});

test("escaped pipes and inline-code pipes do not split table cells or invent columns", () => {
  const result = prepareResearchChecks([
    "| Project | Filter | Example | Sources |",
    "| --- | --- | --- | --- |",
    `| Alpha | one \\| two | \`alpha | beta\` | [Source](${alphaUrl}) |`,
    `| Beta | three \\| four | \`left | right\` | [Source](${betaUrl}) |`,
  ].join("\n"), evidence);
  // Row-wide sources can be checked by row or by data cell. Either shape must
  // preserve the header-to-value relation and the row's identity.
  assert.ok(result.checks.length >= 2 && result.checks.length <= 4);
  for (const [value, heading, project, source] of [
    ["one | two", "Filter", "Alpha", alphaUrl], ["alpha | beta", "Example", "Alpha", alphaUrl],
    ["three | four", "Filter", "Beta", betaUrl], ["left | right", "Example", "Beta", betaUrl],
  ]) {
    const check = find(result, value);
    assert.ok(check.claim.includes(heading));
    assert.ok(check.claim.includes(project));
    assert.deepEqual(urls(check), [source]);
  }
  assert.equal(result.unlinkedClaims, 0);
});

test("a source inside one comparison cell does not cover its uncited factual sibling", () => {
  const result = prepareResearchChecks([
    "| Property | Alpha | Beta |",
    "| --- | --- | --- |",
    `| Deployment | Embedded storage engine [Source](${alphaUrl}) | Separate database server |`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 1);
  assert.equal(result.unlinkedClaims, 1);
  const check = result.checks[0];
  assert.match(check.claim, /Deployment/);
  assert.match(check.claim, /Alpha/);
  assert.match(check.claim, /Embedded storage engine/);
  assert.doesNotMatch(check.claim, /Separate database server/);
  assert.deepEqual(urls(check), [alphaUrl]);
});

test("independently cited comparison cells retain their own source and column identity", () => {
  const result = prepareResearchChecks([
    "| Property | Alpha | Beta |",
    "| --- | --- | --- |",
    `| Deployment | Embedded storage engine [Source](${alphaUrl}) | Separate database server [Source](${betaUrl}) |`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 2);
  assert.equal(result.unlinkedClaims, 0);
  const alpha = find(result, "Embedded storage engine"), beta = find(result, "Separate database server");
  assert.match(alpha.claim, /Alpha/);
  assert.match(alpha.claim, /Deployment/);
  assert.doesNotMatch(alpha.claim, /Separate database server/);
  assert.deepEqual(urls(alpha), [alphaUrl]);
  assert.match(beta.claim, /Beta/);
  assert.match(beta.claim, /Deployment/);
  assert.doesNotMatch(beta.claim, /Embedded storage engine/);
  assert.deepEqual(urls(beta), [betaUrl]);
});

test("sentence punctuation inside a comparison cell does not create claims without the row subject", () => {
  const result = prepareResearchChecks([
    "| Project | Limitations | Sources |",
    "| --- | --- | --- |",
    `| Alpha | One writer at a time. Readers can still proceed. | [Source](${alphaUrl}) |`,
    `| Beta | Concurrent writers. Conflicts may require retries. | [Source](${betaUrl}) |`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 2);
  assert.match(find(result, "Alpha").claim, /Readers can still proceed/);
  assert.match(find(result, "Beta").claim, /Conflicts may require retries/);
});

test("large tables keep bounded row-level checks and count skipped rows rather than discarding the whole table", () => {
  const answer = ["| Project | Deployment | Sources |", "| --- | --- | --- |",
    ...Array.from({ length: 11 }, (_, index) => `| Project ${index + 1} | Embedded storage engine | [Source](${alphaUrl}) |`),
  ].join("\n");
  const result = prepareResearchChecks(answer, evidence);
  assert.equal(result.checks.length, 6);
  assert.equal(result.omittedClaims, 5);
  assert.equal(result.unlinkedClaims, 0);
  for (const check of result.checks) {
    assert.equal((check.claim.match(/Project \d+/g) || []).length, 1);
    assert.deepEqual(urls(check), [alphaUrl]);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 24_000);
});

test("fenced and indented code between a paragraph and citation trailer block source attribution", () => {
  const barriers = [
    ["```text", "An unrelated code example.", "```"],
    ["~~~text", "An unrelated code example.", "~~~"],
    ["    An unrelated code example."],
    ["\tAn unrelated code example."],
  ];
  for (const barrier of barriers) {
    const answer = [
      "Alpha embeds its storage engine in the application.", "", ...barrier, "",
      `[example.com/alpha/storage](${alphaUrl})`,
    ].join("\n");
    const result = prepareResearchChecks(answer, evidence);
    assert.deepEqual(result.checks, [], `Code must be an attribution boundary: ${JSON.stringify(barrier)}.`);
    assert.equal(result.unlinkedClaims, 1);
    assert.equal(result.omittedClaims, 0);
  }
});

test("a factual link label on a later physical line does not become a paragraph-wide citation", () => {
  const result = prepareResearchChecks([
    "Alpha embeds its storage engine in the application. Every writer can proceed concurrently.",
    `The documented limit is [one writer at a time](${alphaUrl}).`,
  ].join("\n"), evidence);
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].claim, "The documented limit is one writer at a time.");
  assert.deepEqual(urls(result.checks[0]), [alphaUrl]);
  assert.equal(result.unlinkedClaims, 2, "A linked factual assertion cannot supply citations to its uncited predecessors.");
  assert.match(result.checks[0].answer_context, /Every writer can proceed concurrently/);
});

test("URL-label trailers retrieve the actual late technical fact rather than repetitive navigation", () => {
  const navigation = "Navigation: example.com/alpha/storage - documentation - overview - index - contents.\n";
  const fact = "The txn_fence_v7 barrier keeps committed records durable across a crash. Durability requires an explicit filesystem sync; it is not guaranteed before sync finishes.";
  const text = navigation.repeat(250) + fact + "\n" + navigation.repeat(180);
  const claim = "The txn_fence_v7 barrier keeps committed records durable across a crash, but only after an explicit filesystem sync.";
  const result = prepareResearchChecks(`${claim}\n- [example.com/alpha/storage](${alphaUrl})`, [page("late-fact", alphaUrl, text)]);
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].claim, claim);
  assert.equal(result.unlinkedClaims, 0);
  const passage = result.checks[0].sources[0];
  assert.equal(passage.url, alphaUrl);
  assert.equal(passage.evidenceId, "late-fact");
  assert.ok(passage.text.includes(fact), "The unique technical detail and its negative qualification must both reach Jev.");
  assert.equal(passage.excerpted, true);
  assert.ok(passage.text.length <= 3000);
  const segments = passage.text.split("\n[. source text omitted .]\n");
  let position = -1;
  for (const segment of segments) {
    const found = text.indexOf(segment, position + 1);
    assert.ok(found >= 0, "Every selected passage remains a verbatim, ordered source segment.");
    position = found;
  }
});
