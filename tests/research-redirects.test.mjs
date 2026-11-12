import test from "node:test";
import assert from "node:assert/strict";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

const requested = "https://docs.vllm.ai/en/latest/getting_started/installation/gpu.html";
const final = "https://docs.vllm.ai/en/latest/getting_started/installation/gpu/";
const text = "vLLM does not support Windows natively.";
const claim = url => `${text} [Documentation](${url})`;
const fetched = (extra = {}, result = {}) => ({ id: "redirect-page", tool: "fetch_page", state: "done",
  requested_action: JSON.stringify({ url: requested }), action_excerpted: false, excerpted: false,
  result: JSON.stringify({ url: final, title: "GPU installation", text, ...result }), ...extra });

test("a recorded requested/final fetch pair supports either citation while preserving the final URL", () => {
  for (const url of [requested, final]) {
    const check = prepareResearchChecks(claim(url), [fetched()]).checks[0];
    assert.equal(check.reason, undefined);
    assert.equal(check.sources.length, 1);
    assert.equal(check.sources[0].url, final);
    assert.equal(check.sources[0].evidenceId, "redirect-page");
    assert.equal(check.sources[0].text, text);
  }
});

test("redirect attribution does not infer unrelated path, query or domain aliases", () => {
  for (const url of [requested + "?version=other", final + "?version=other", requested.replace("gpu.html", "gpu"),
    requested.replace("docs.vllm.ai", "docs.vllm.ai.evil.example")]) {
    const check = prepareResearchChecks(claim(url), [fetched()]).checks[0];
    assert.equal(check.sources.length, 0, url);
    assert.match(check.reason, /no usable matching tool evidence/);
  }
});

test("missing, clipped, malformed or unsafe requested arguments cannot create an alias", () => {
  for (const extra of [
    { requested_action: null }, { requested_action: '{"url":' }, { requested_action: JSON.stringify({ url: final }) },
    { action_excerpted: true }, { requested_action: JSON.stringify({ url: 42 }) },
    { requested_action: JSON.stringify({ url: "javascript:alert(1)" }) },
    { requested_action: JSON.stringify({ url: "https://user:password@docs.vllm.ai/en/latest/getting_started/installation/gpu.html" }) },
  ]) {
    assert.equal(prepareResearchChecks(claim(requested), [fetched(extra)]).checks[0].sources.length, 0);
    assert.equal(prepareResearchChecks(claim(final), [fetched(extra)]).checks[0].sources.length, 1,
      "The valid final result remains available independently of its argument metadata.");
  }
});

test("arguments alone, failed/superseded results and other tool types cannot establish a redirect", () => {
  for (const row of [
    fetched({ state: "error" }), fetched({ superseded_by: "later" }), fetched({ tool: "web_search" }),
    fetched({}, { error: "Denied" }), fetched({}, { url: undefined }), fetched({}, { text: "" }),
    fetched({}, { url: "file:///private/report" }), fetched({}, { url: "https://user:password@other.example/report" }),
  ]) {
    assert.equal(prepareResearchChecks(claim(requested), [row]).checks[0].sources.length, 0);
  }
});

test("page provenance wins over snippets at both redirect keys and complete fetches replace excerpts", () => {
  const snippet = { id: "search", tool: "web_search", state: "done", requested_action: null, action_excerpted: false,
    excerpted: false, result: JSON.stringify({ results: [requested, final].map(url => ({ url, snippet: "Only a preview." })) }) };
  for (const rows of [[snippet, fetched(), snippet], [fetched({}, { truncated: true }), fetched({ id: "complete" }), snippet]]) {
    for (const url of [requested, final]) {
      const check = prepareResearchChecks(claim(url), rows).checks[0];
      assert.equal(check.sources[0].kind, "page");
      assert.equal(check.sources[0].text, text);
      assert.equal(check.sources[0].excerpted, false);
      assert.equal(check.sources[0].url, final);
    }
  }
});

test("a proven cross-domain redirect exposes the actual destination as its source", () => {
  const target = "https://new-docs.example.org/install";
  const check = prepareResearchChecks(claim(requested), [fetched({}, { url: target })]).checks[0];
  assert.equal(check.sources.length, 1);
  assert.equal(check.sources[0].url, target, "The original domain must not lend its identity to a redirected page.");
});

test("requested and final citations share one source without concealing a separate missing citation", () => {
  const answer = `${text} [Original](${requested}) [Redirected](${final}) [Unavailable](${requested}?target=unseen)`;
  const check = prepareResearchChecks(answer, [fetched()]).checks[0];
  assert.equal(check.sources.length, 1, "The same fetch must not consume two source slots.");
  assert.equal(check.sources[0].url, final);
  assert.equal(check.reason, "1 cited source(s) have no usable matching tool evidence.");
});
