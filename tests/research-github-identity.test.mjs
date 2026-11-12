import test from "node:test";
import assert from "node:assert/strict";
import { githubDocumentIdentity, sameSourceDocument } from "../lib/review/sourceUrlIdentity.ts";
import { prepareResearchChecks } from "../lib/review/researchChecks.ts";

const blob = "https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md";
const raw = "https://raw.githubusercontent.com/ggml-org/llama.cpp/master/docs/build.md";
const text = "Windows ARM64 uses the arm64-windows-llvm-release preset.";
const claim = url => `${text} [Build guide](${url})`;
const fetched = (url = raw, extra = {}, result = {}) => ({ id: "raw-guide", tool: "fetch_page", state: "done",
  requested_action: JSON.stringify({ url }), action_excerpted: false, excerpted: false,
  result: JSON.stringify({ url, title: "Build instructions", text, ...result }), ...extra });

test("known GitHub blob and raw views share a narrow identity without claiming a commit snapshot", () => {
  for (const ref of ["main", "master", "a1".repeat(20)]) {
    const left = blob.replace("master", ref), right = raw.replace("master", ref);
    assert.equal(sameSourceDocument(left, right), true, ref);
    assert.equal(githubDocumentIdentity(left), githubDocumentIdentity(right));
    assert.equal(sameSourceDocument(`${left}#windows`, `${right}#other`), true);
  }
  assert.equal(sameSourceDocument(blob.replace("ggml-org/llama.cpp", "GGML-ORG/LLAMA.CPP"), raw), true);
  assert.equal(sameSourceDocument("https://example.com/document", "https://example.com/document"), false,
    "This helper does not replace existing exact-URL matching for other domains.");
});

test("GitHub identities do not merge repositories, refs, file case, path prefixes or ambiguous branch names", () => {
  for (const other of [
    raw.replace("ggml-org", "other"), raw.replace("llama.cpp", "llama.cpp-extra"), raw.replace("master", "main"),
    raw.replace("docs/build.md", "docs/Build.md"), raw.replace("docs/build.md", "docs/other/build.md"),
    raw.replace("master", "feature/topic"), raw.replace("master", "release/v1.0"), raw.replace("master", "v1.0"),
    raw.replace("master", "0123456"), raw.replace("master", "HEAD"),
  ]) assert.equal(sameSourceDocument(blob, other), false, other);
  assert.equal(githubDocumentIdentity(raw.replace("master", "feature/topic")), null);
  assert.equal(githubDocumentIdentity(blob.replace("master", "feature/topic")), null);
});

test("unsafe and noncanonical GitHub addresses stay exact-URL-only", () => {
  for (const url of [
    `${raw}?download=1`, `${raw}?`, raw.replace("https:", "http:"), raw.replace(".com/", ".com:444/"),
    raw.replace("https://", "https://user:password@"), raw.replace("raw.githubusercontent.com", "raw.githubusercontent.com.evil.example"),
    raw.replace("raw.githubusercontent.com", "www.raw.githubusercontent.com"), raw.replace("master", "master%2fother"),
    raw.replace("docs/build.md", "docs%2fbuild.md"), raw.replace("docs/build.md", "docs/%62uild.md"),
    raw.replace("docs/build.md", "docs/../build.md"), raw.replace("docs/build.md", "docs//build.md"),
    raw.replace("docs/build.md", "docs\\build.md"), `${raw}/`, ` ${raw}`, `${raw}\n`,
  ]) assert.equal(githubDocumentIdentity(url), null, url);
});

test("a fetched raw file pairs a blob citation and preserves the fetched URL and evidence ID", () => {
  for (const [citation, observed] of [[blob, raw], [raw, blob]]) {
    const check = prepareResearchChecks(claim(citation), [fetched(observed)]).checks[0];
    assert.equal(check.reason, undefined);
    assert.equal(check.sources.length, 1);
    assert.equal(check.sources[0].url, observed);
    assert.equal(check.sources[0].evidenceId, "raw-guide");
    assert.equal(check.sources[0].text, text);
    assert.equal(check.sources[0].kind, "page");
  }
});

test("failed, superseded or snippet-only observations cannot create a raw/blob document alias", () => {
  for (const row of [fetched(raw, { state: "error" }), fetched(raw, { superseded_by: "retry" }),
    fetched(raw, {}, { error: "Failure" }), fetched(raw, {}, { text: "" }),
    { id: "search", tool: "web_search", state: "done", excerpted: false,
      result: JSON.stringify({ results: [{ url: raw, title: "Guide", snippet: text }] }) },
  ]) {
    const check = prepareResearchChecks(claim(blob), [row]).checks[0];
    assert.equal(check.sources.length, 0);
    assert.match(check.reason, /no usable matching tool evidence/);
  }
});

test("GitHub query/ref/path variants cannot borrow an otherwise usable raw source", () => {
  for (const citation of [`${blob}?plain=1`, blob.replace("master", "main"), blob.replace("build.md", "windows.md"),
    blob.replace("ggml-org", "other"), blob.replace("github.com", "github.com.evil.example")]) {
    assert.equal(prepareResearchChecks(claim(citation), [fetched()]).checks[0].sources.length, 0, citation);
  }
});

test("URL normalization cannot turn noncanonical GitHub paths or hosts into document aliases", () => {
  const variants = base => [
    ...["docs/../docs/build.md", "docs/./build.md", "docs/%2e%2e/docs/build.md", "docs/%2E/build.md",
      "docs/.%2e/docs/build.md", "docs/%2e./docs/build.md", "docs\\build.md"].map(path => base.replace("docs/build.md", path)),
    base.replace("https://", "https:///"), base.replace("github.com", "%67ithub.com"),
    base.replace("raw.githubusercontent.com", "raw.%67ithubusercontent.com"),
  ].filter(url => url !== base);
  for (const [citation, observed] of [[blob, raw], [raw, blob]]) {
    for (const noncanonical of variants(citation)) {
      assert.equal(githubDocumentIdentity(noncanonical), null, noncanonical);
      assert.equal(sameSourceDocument(noncanonical, observed), false, noncanonical);
      const check = prepareResearchChecks(claim(noncanonical), [fetched(observed)]).checks[0];
      assert.equal(check.sources.length, 0, noncanonical);
      assert.ok(check.reason, noncanonical);
    }
    for (const noncanonical of variants(observed)) {
      assert.equal(prepareResearchChecks(claim(citation), [fetched(noncanonical)]).checks[0].sources.length, 0,
        `An observed noncanonical URL must not create an alias: ${noncanonical}`);
    }
  }
});

test("path guards do not consume literal or encoded dot segments inside query values", () => {
  for (const url of ["https://example.org/docs?next=/docs/../build.md", "https://example.org/docs?next=/docs/%2e%2e/build.md",
    `${blob}?next=/docs/../build.md`, `${blob}?next=/docs/%2e%2e/build.md`]) {
    const check = prepareResearchChecks(claim(url), [fetched(url)]).checks[0];
    assert.equal(check.sources.length, 1, url);
    assert.equal(check.sources[0].url, url);
  }
});

test("recorded exact fetches and redirects remain preferred over document-view inference", () => {
  const exact = fetched(blob, { id: "exact-guide" }, { text: "Observed directly at the cited address." });
  for (const evidence of [[exact, fetched()], [fetched(), exact]]) {
    assert.equal(prepareResearchChecks(claim(blob), evidence).checks[0].sources[0].evidenceId, "exact-guide");
  }
  const destination = "https://docs.example.org/build";
  const redirected = fetched(blob, { id: "redirect" }, { url: destination });
  const check = prepareResearchChecks(claim(blob), [redirected, fetched()]).checks[0];
  assert.equal(check.sources[0].url, destination);
  assert.equal(check.sources[0].evidenceId, "redirect");
  assert.equal(prepareResearchChecks(claim(raw), [redirected]).checks[0].sources.length, 0,
    "A requested GitHub address cannot lend repository identity to another actual destination.");
});

test("a fetched original improves an exact snippet and duplicate raw/blob citations use one source slot", () => {
  const snippet = { id: "search", tool: "web_search", state: "done", excerpted: false,
    result: JSON.stringify({ results: [{ url: blob, title: "Guide", snippet: "An abbreviated search result." }] }) };
  const result = prepareResearchChecks(`${text} [Blob](${blob}) [Raw](${raw})`, [fetched(), snippet]);
  assert.equal(result.checks[0].sources.length, 1);
  assert.equal(result.checks[0].sources[0].evidenceId, "raw-guide");
  assert.equal(result.checks[0].sources[0].url, raw);
});

test("a GitHub outage page is not evidence; a usable raw fallback wins in either observation order", () => {
  const outage = fetched(blob, { id: "github-outage" }, { title: "Unicorn! · GitHub",
    text: "We're having a really bad day. The Unicorns have taken over. We're doing our best to get them under control and get GitHub back up and running. Contact Support — GitHub Status — @githubstatus" });
  assert.equal(prepareResearchChecks(claim(blob), [outage]).checks[0].sources.length, 0);
  for (const rows of [[outage, fetched()], [fetched(), outage]]) {
    const check = prepareResearchChecks(claim(blob), rows).checks[0];
    assert.equal(check.sources.length, 1);
    assert.equal(check.sources[0].evidenceId, "raw-guide");
    assert.equal(check.sources[0].url, raw);
  }
});
