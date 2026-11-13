import test from "node:test";
import assert from "node:assert/strict";
import { researchEvidence, reviewEvidence } from "../lib/review/reviewEvidence.ts";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

const result = (id, name, content = {}, extra = {}) => ({
  id, name, content: typeof content === "string" ? content : JSON.stringify(content), created: 1, state: "done", role: "tool", ...extra,
});
const call = (id, name, args, extra = {}) => ({
  id: `request-${id}`, name: "", content: "", created: 0, state: "done", role: "assistant",
  tool_calls: JSON.stringify([{ id, function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }]), ...extra,
});
const page = (id, url, text = "The source establishes the fact.", extra = {}) => result(id, "fetch_page", { url, text }, extra);
const noise = (count, prefix = "recall") => Array.from({ length: count }, (_, index) => result(`${prefix}-${index}`, "obs_recall", { text: "Recalled fragment, not a new source." }));

test("source collection retains an early original page whole, where the general evidence keeps an excerpt of it", () => {
  const url = "https://example.org/release", text = "Original source. ".repeat(5000) + "Published 2026-10-11T04:23:57Z.";
  const rows = [call("fetch-1", "fetch_page", { url }), page("source-1", url, text, { tool_call_id: "fetch-1" }), ...noise(31), result("checked", "verify_task", { passed: true })];
  const general = reviewEvidence(rows);
  // 2026-11-13: the owner decided that the byte budget alone bounds the general evidence (lib/review/reviewEvidence.ts).
  // Under the newest-24 cap the early page was left out of it; now it is in it, shortened. The research collection
  // below keeps it whole, which is what this test is about.
  assert.equal(general.omittedTools, 0);
  assert.equal(general.evidence.filter(item => item.tool === "fetch_page").map(item => item.excerpted).join(), "true");
  const evidence = researchEvidence(rows);
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].id, "source-1");
  assert.equal(JSON.parse(evidence[0].result).text, text);
  assert.equal(evidence[0].requested_action, JSON.stringify({ url }));
  assert.equal(evidence[0].excerpted, false);
  assert.equal(evidence[0].action_excerpted, false);
});

test("all current research tool kinds survive more than 24 source results without admitting recall or assistant prose", () => {
  const kinds = ["fetch_page", "web_search", "x_search"];
  const sources = Array.from({ length: 30 }, (_, index) => result(`source-${index}`, kinds[index % kinds.length], { index }));
  const rows = [...sources, result("recalled", "obs_recall", { url: "https://example.org/fake", text: "Not an original page." }),
    result("assistant-source", "fetch_page", { text: "Intent is not a result." }, { role: "assistant" }), result("review", "review_answer")];
  assert.deepEqual(researchEvidence(rows).map(item => item.id), sources.map(row => row.id));
  assert.deepEqual(researchEvidence(rows).map(item => JSON.parse(item.result).index), Array.from({ length: 30 }, (_, index) => index));
});

test("a later failed retry supersedes its earlier successful source across the general cutoff", () => {
  const url = "https://example.org/retry";
  const rows = [call("old-call", "fetch_page", { url }), page("old-source", url, "Old success.", { tool_call_id: "old-call" }), ...noise(30),
    call("new-call", "fetch_page", `{ "url" : "${url}" }`), result("new-source", "fetch_page", { error: "Fetch failed" }, { state: "error", tool_call_id: "new-call" })];
  const evidence = researchEvidence(rows);
  assert.equal(evidence.length, 2);
  assert.equal(evidence[0].superseded_by, "new-source");
  assert.equal(evidence[1].state, "error");
  assert.equal(evidence[1].superseded_by, undefined);
  assert.equal(prepareResearchChecks(`The source says this. [Source](${url})`, evidence).checks[0].sources.length, 0,
    "A failed newest attempt must not silently resurrect its superseded success.");
});

test("matching uses complete original arguments even when redaction makes different actions look identical", () => {
  const url = "https://example.org/private";
  const rows = [call("one", "fetch_page", { url, token: "fixture-key-one" }), page("one-result", url, "First.", { tool_call_id: "one" }),
    call("two", "fetch_page", { url, token: "fixture-key-two" }), page("two-result", url, "Second.", { tool_call_id: "two" })];
  const evidence = researchEvidence(rows, value => value.replace(/fixture-key-(?:one|two)/g, "[REDACTED]"));
  assert.equal(evidence[0].requested_action, evidence[1].requested_action);
  assert.ok(evidence.every(item => item.superseded_by === undefined));
});

test("call provenance requires both the recorded call ID and the same tool name", () => {
  const url = "https://example.org/source";
  const rows = [call("correct", "fetch_page", { url }), page("correct-result", url, "First.", { tool_call_id: "correct" }),
    call("wrong-tool", "web_search", { url }), page("wrong-result", url, "Second.", { tool_call_id: "wrong-tool" }),
    page("missing-call", url, "Third.", { tool_call_id: "absent" }), page("no-call-id", url, "Fourth.")];
  const evidence = researchEvidence(rows);
  assert.equal(evidence[0].requested_action, JSON.stringify({ url }));
  assert.ok(evidence.slice(1).every(item => item.requested_action === null));
  assert.ok(evidence.every(item => item.superseded_by === undefined), "Unpaired requests cannot establish retry equivalence.");
});

test("original requested and final URLs preserve a recorded redirect and its message identity", () => {
  const requested = "https://example.org/install.html", final = "https://example.org/install/";
  const rows = [call("redirect", "fetch_page", { url: requested }), page("redirect-result", final, "The package supports ARM64.", { tool_call_id: "redirect" }), ...noise(30)];
  const evidence = researchEvidence(rows);
  const checks = prepareResearchChecks(`The package supports ARM64. [Source](${requested})`, evidence).checks;
  assert.equal(checks[0].sources[0].url, final);
  assert.equal(checks[0].sources[0].evidenceId, "redirect-result");
  assert.equal(checks[0].sources[0].text, "The package supports ARM64.");
  assert.equal(prepareResearchChecks("The package supports ARM64. [Source](https://example.org/install?variant=other)", evidence).checks[0].sources.length, 0);
});

test("redaction covers original result and arguments after removing an observation handle without changing input rows", () => {
  const url = "https://example.org/redacted", token = "fixture-secret-value";
  const body = JSON.stringify({ url, text: `Evidence with ${token}.`, truncated: true });
  const rows = [call("redacted-call", "fetch_page", { url, token }), result("redacted-result", "fetch_page", `@@obs:obs_test_123@@\n${body}`, { tool_call_id: "redacted-call" })];
  const before = JSON.stringify(rows);
  const [evidence] = researchEvidence(rows, value => value.replaceAll(token, "[REDACTED]"));
  assert.equal(evidence.result, body.replaceAll(token, "[REDACTED]"));
  assert.equal(JSON.parse(evidence.result).truncated, true, "Original tool-side truncation metadata must remain intact.");
  assert.equal(evidence.excerpted, false, "The collector itself did not excerpt the recorded result.");
  assert.equal(evidence.action_excerpted, false);
  assert.doesNotMatch(JSON.stringify(evidence), /fixture-secret-value|@@obs:/);
  assert.match(evidence.requested_action, /\[REDACTED\]/);
  assert.equal(JSON.stringify(rows), before);
});

test("all recorded result states remain visible for downstream success filtering", () => {
  const states = ["done", "error", "rejected", "running"];
  const rows = states.map((state, index) => page(`state-${index}`, `https://example.org/${index}`, "Recorded source.", { state }));
  rows.push(result("malformed", "web_search", "{not valid JSON"));
  const evidence = researchEvidence(rows);
  assert.deepEqual(evidence.slice(0, states.length).map(item => item.state), states);
  assert.equal(evidence.at(-1).result, "{not valid JSON");
});

test("few-tool follow-ups retain only research among the newest eight eligible earlier tool candidates", () => {
  const earlier = [page("evicted-page", "https://example.org/evicted"), result("evicted-file", "read_file"),
    call("retained-call", "fetch_page", { url: "https://example.org/retained" }),
    page("retained-page", "https://example.org/retained", "Earlier fact.", { tool_call_id: "retained-call" }),
    result("earlier-file-1", "read_file"), result("retained-search", "web_search", { results: [] }),
    ...Array.from({ length: 5 }, (_, index) => result(`earlier-file-${index + 2}`, "read_file")),
    result("lesson", "learn_run"), result("recovery", "recover_output"), result("stream-recovery", "recover_stream"), result("old-review", "review_answer")];
  const current = [page("current-page", "https://example.org/current"), result("current-file", "read_file"), result("current-check", "verify_task"), result("current-review", "review_answer")];
  const evidence = researchEvidence(current, value => value, earlier);
  assert.deepEqual(evidence.map(item => item.id), ["retained-page", "retained-search", "current-page"]);
  assert.ok(evidence.slice(0, 2).every(item => item.earlier_run === true));
  assert.equal(evidence[2].earlier_run, undefined);
  assert.equal(evidence[0].requested_action, JSON.stringify({ url: "https://example.org/retained" }));
  assert.deepEqual(researchEvidence([...current, result("fourth-tool", "read_file")], value => value, earlier).map(item => item.id), ["current-page"],
    "Four current tool results disable the earlier-run fallback even when most are not research.");
});

test("earlier candidates are selected before filtering to research, so old sources do not jump the history boundary", () => {
  const earlier = [page("too-old", "https://example.org/old"), ...noise(8, "earlier")];
  assert.deepEqual(researchEvidence([], value => value, earlier), []);
});

test("a current exact retry supersedes an eligible earlier-run source using original row IDs", () => {
  const url = "https://example.org/followup";
  const earlier = [call("earlier-fetch", "fetch_page", { url }), page("earlier-result", url, "Earlier content.", { tool_call_id: "earlier-fetch" })];
  const current = [call("current-fetch", "fetch_page", { url }), page("current-result", url, "Current content.", { tool_call_id: "current-fetch" })];
  const evidence = researchEvidence(current, value => value, earlier);
  assert.equal(evidence[0].earlier_run, true);
  assert.equal(evidence[0].superseded_by, "current-result");
  assert.equal(evidence[1].id, "current-result");
  assert.equal(evidence[1].superseded_by, undefined);
});
