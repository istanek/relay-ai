import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { closeDb, createConversation, addMessage, getRun, finishRun, saveContract } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { verifyTask } from "../lib/review/verification.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { defineContract } from "../lib/harness/contract.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); closeDb(); });
const blob = "https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md";
const raw = "https://raw.githubusercontent.com/ggml-org/llama.cpp/master/docs/build.md";
const outage = { url: blob, title: "Unicorn! · GitHub", text: "We're having a really bad day.\n\nThe Unicorns have taken over. We're doing our best to get them under control and get GitHub back up and running.\n\nContact Support —\nGitHub Status —\n@githubstatus" };
function setup(target = blob) {
  useProvider("http://127.0.0.1:1/v1");
  const workspace = tempWorkspace(); cleanups.push(() => workspace.cleanup());
  const conv = createConversation("Source validation");
  const entry = beginRun(conv.id, workspace.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed"); entry.dispose(); });
  saveContract(conv.id, defineContract({ objective: "Read official build instructions", requirements: [{ requirement: "Source is archived", kind: "source",
    checks: [{ kind: "source_url", target, description: "Build documentation was fetched" }] }] }, null, { runId: entry.run.id, policy: { allowCommands: true }, frozen: false }).contract);
  return {
    page: (page, state = "done") => addMessage(conv.id, "tool", JSON.stringify(page), { name: "fetch_page", state, runId: entry.run.id }),
    verify: () => verifyTask(conv.id, workspace.path, undefined, undefined, entry.run.id),
    receipt: () => buildReceipt(entry.run.id),
  };
}

test("legacy successful HTTP-200 outage pages fail URL verification and are absent from receipt sources", async () => {
  const fixture = setup(); fixture.page(outage);
  const result = await fixture.verify();
  assert.equal(result.passed, false);
  assert.equal(result.results[0].evidence.issue, "provider_outage");
  assert.notEqual(result.results[0].detail, "Source was fetched and its text is archived");
  assert.deepEqual(fixture.receipt().sources, []);
});

test("an archived raw document satisfies its GitHub citation while retaining the fetched URL", async () => {
  const fixture = setup(); fixture.page(outage);
  fixture.page({ url: raw, title: "Build instructions", text: "Build with CMake on Windows." });
  const result = await fixture.verify();
  assert.equal(result.passed, true);
  assert.deepEqual(result.results[0].evidence, { url: raw, title: "Build instructions", requestedUrl: blob });
  assert.deepEqual(fixture.receipt().sources, [{ url: raw, title: "Build instructions" }]);
});

test("a raw fetch from another revision cannot satisfy a cited document", async () => {
  const fixture = setup(); fixture.page({ url: raw.replace("/master/", "/main/"), title: "Build", text: "Other revision instructions." });
  assert.equal((await fixture.verify()).passed, false);
});

test("exact source URLs outside GitHub retain normal verification", async () => {
  const url = "https://example.org/docs?version=2";
  const fixture = setup(url); fixture.page({ url, title: "Docs", text: "Official installation instructions." });
  assert.equal((await fixture.verify()).passed, true);
});

test("error and stopped results containing page-shaped data never verify a source or populate its receipt", async () => {
  const fixture = setup();
  fixture.page({ url: blob, title: "Build", text: "Partial document", error: "Upstream failed" });
  fixture.page({ url: blob, title: "Build", text: "Interrupted document" }, "stopped");
  assert.equal((await fixture.verify()).passed, false);
  assert.deepEqual(fixture.receipt().sources, []);
});

test("ordinary documentation quoting a GitHub outage message is still usable evidence", async () => {
  const fixture = setup();
  fixture.page({ ...outage, title: "Build troubleshooting", text: "When GitHub is unavailable, its error page says:\n" + outage.text + "\nRetry the download after the outage. Configure CMake normally." });
  assert.equal((await fixture.verify()).passed, true);
  assert.equal(fixture.receipt().sources.length, 1);
});
