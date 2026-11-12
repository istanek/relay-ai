import test from "node:test";
import assert from "node:assert/strict";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

const release = "https://github.com/acme/orion/releases/tag/b11429";
const older = "https://github.com/acme/orion/releases/tag/b10173";
const guide = "https://raw.githubusercontent.com/acme/orion/main/docs/build.md";
const page = (id, url, text, title = "Recorded source") => ({
  id, tool: "fetch_page", state: "done", requested_action: JSON.stringify({ url }), action_excerpted: false,
  result: JSON.stringify({ url, text, title }), excerpted: false,
});
const evidence = () => [page("release", release, "Build b11429 includes Vulkan.", "Release b11429"),
  page("older", older, "Build b10173 includes CPU binaries."), page("guide", guide, "Build instructions.")];
const opening = `Build b11429 includes Vulkan. [Source](${release})`;
const comparison = `Build b10173 includes CPU binaries, whereas b11429 includes Vulkan. [Source](${older})`;
const last = result => result.checks.at(-1);
const related = check => check.contextual_sources || [];

test("an exact release referenced earlier in the same paragraph supplies labelled evidence, not a direct citation", () => {
  const answer = `${opening} ${comparison}`, result = prepareResearchChecks(answer, evidence()), check = last(result);
  assert.equal(result.checks.length, 2);
  assert.deepEqual(check.sources.map(source => source.url), [older]);
  assert.equal(related(check).length, 1);
  assert.deepEqual(related(check)[0], { url: release, text: "Build b11429 includes Vulkan.", title: "Release b11429",
    kind: "page", excerpted: false, evidenceId: "release", reference: "b11429", provenance: "earlier_sentence" });
  assert.match(check.answer_context, /Build b11429 includes Vulkan/);
  assert.match(check.reason, /not explicitly cited.*incomplete/);
  assert.equal(result.unlinkedClaims, 0);
});

test("earlier release context can cross another sentence but cannot come from a future sentence", () => {
  const middle = `The [guide](${guide}) gives build commands.`;
  const result = prepareResearchChecks(`${opening} ${middle} ${comparison}`, evidence());
  assert.equal(related(last(result))[0].provenance, "earlier_sentence");
  const reversed = prepareResearchChecks(`${comparison} ${middle} ${opening}`, evidence());
  assert.deepEqual(related(reversed.checks[0]), []);
});

test("earlier context cannot make an uncited sentence into a checked claim", () => {
  const result = prepareResearchChecks(`${opening} Build b11429 also includes ray tracing.`, evidence());
  assert.equal(result.unlinkedClaims, 1);
  assert.equal(result.checks.length, 1);
});

test("an uncited release mention cannot borrow another sentence's unrelated source", () => {
  const answer = `The [release notes](${release}) describe Vulkan. Build b11429 is current. ${comparison}`;
  const result = prepareResearchChecks(answer, evidence());
  assert.equal(result.unlinkedClaims, 1);
  assert.deepEqual(related(last(result)), []);
});

test("earlier sentence context excludes another repository, version and command examples", () => {
  const other = "https://github.com/other/orion/releases/tag/b11429";
  for (const first of [
    `Build b11429 includes Vulkan. [Source](${other})`,
    `Build b114290 includes Vulkan. [Source](${release})`,
    `Run \`echo b11429\` to print a label. [Source](${release})`,
  ]) {
    const result = prepareResearchChecks(`${first} ${comparison}`, [...evidence(), page("other", other, "Another project.")]);
    assert.deepEqual(related(last(result)), [], first);
  }
});

test("two candidate releases remain ambiguous across both earlier sentences and the previous paragraph", () => {
  const second = "https://github.com/acme/orion/blob/main/b11429-notes.md";
  const otherSource = `Build b11429 has caveats. [Source](${second})`;
  for (const separator of [" ", "\n\n"]) {
    const result = prepareResearchChecks(`${opening}${separator}${otherSource} ${comparison}`,
      [...evidence(), page("second", second, "Notes for b11429", "b11429 caveats")]);
    // Round-robin ordering can put the comparison after either of its predecessors.
    const check = result.checks.find(item => item.claim.startsWith("Build b10173"));
    assert.deepEqual(related(check), []);
  }
});

test("repeat citations to the same source are deduplicated and use the nearest provenance", () => {
  const result = prepareResearchChecks(`${opening}\n\n${opening} ${comparison}`, evidence());
  const check = result.checks.find(item => item.claim.startsWith("Build b10173"));
  assert.equal(related(check).length, 1);
  assert.equal(related(check)[0].provenance, "earlier_sentence");
  assert.equal(related(check)[0].evidenceId, "release");
});

test("context is not promoted into a new explicit citation or carried transitively", () => {
  const result = prepareResearchChecks(`${opening}\n\n${comparison}\n\nBuild b11429 is discussed by the [guide](${guide}).`, evidence());
  assert.equal(related(result.checks[1]).length, 1);
  assert.deepEqual(related(last(result)), []);
});

test("context candidates respect the four-source limit without concealing omitted evidence", () => {
  const more = Array.from({ length: 3 }, (_, index) => `https://github.com/acme/orion/blob/main/guide${index}.md`);
  const result = prepareResearchChecks(`${opening} ${comparison} ${more.map(url => `[Source](${url})`).join(" ")}`,
    [...evidence(), ...more.map((url, index) => page(`guide${index}`, url, "Build instructions."))]);
  const check = last(result);
  assert.equal(check.sources.length, 4);
  assert.deepEqual(related(check), []);
  assert.match(check.reason, /1 related source\(s\) omitted/);
  assert.ok(check.sources.reduce((sum, source) => sum + source.text.length, 0) <= 3000);
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 24_000);
});
