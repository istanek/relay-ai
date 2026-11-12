import test from "node:test";
import assert from "node:assert/strict";
import { artifactFromRun, findActiveRun, newTurn, previewTarget, snapshotPreview, toTurns } from "../lib/client/chatTurns.ts";

const run = (id, status = "completed", extra = {}) => ({ id, conversation_id: "c1", status, workspace: "C:\\ws", endpoint: "test", model: "m", started: 1, ended: status === "running" ? null : 2, error: status === "failed" ? "Boom" : "", stats: "", receipt: "", ...extra });
const spark = { id: "spark", name: "Spark", avatar: "S", color: "#000" };

test("toTurns groups every assistant round and tool call under the preceding user message", () => {
  const runs = [run("r1", "completed", { stats: JSON.stringify({ ms: 5, promptTokens: 1, completionTokens: 2, tokensPerSecond: 3, estimated: false, model: "m", endpoint: "test" }) }), run("r2", "running")];
  const turns = toTurns([
    { role: "assistant", content: "orphan reply with no question" },
    { id: "u1", role: "user", content: "First question", runId: "r1", attachments: [{ id: "a", name: "a.png", mime: "image/png", kind: "image", text: "", data: "", note: "" }] },
    { id: "m1", role: "assistant", content: "", reasoning: "thinking...", runId: "r1", bot: spark, toolCalls: [{ id: "call-1", name: "read_file", detail: "notes.md - 12 bytes", state: "done" }, { id: "call-2", name: "mystery_tool", state: "error" }] },
    { id: "m2", role: "assistant", content: "Rejected draft", state: "rejected", runId: "r1", bot: spark },
    { id: "m3", role: "assistant", content: "Final answer", runId: "r1", bot: spark },
    { id: "u2", role: "user", content: "Second question", runId: "r2" },
    { id: "m4", role: "assistant", content: "", state: "active", runId: "r2" },
  ], runs);
  assert.equal(turns.length, 2);
  const [first, second] = turns;
  assert.equal(first.id, "turn-0"); assert.equal(first.question, "First question"); assert.equal(first.attachments.length, 1);
  assert.deepEqual(first.stats, { ms: 5, promptTokens: 1, completionTokens: 2, tokensPerSecond: 3, estimated: false, model: "m", endpoint: "test" });
  assert.equal(first.error, null); assert.equal(first.done, true); assert.equal(first.run.id, "r1");
  assert.deepEqual(first.stages.map(stage => [stage.id, stage.label, stage.icon, stage.state, stage.detail, stage.botId]), [
    ["call-1", "Reading a file", "docs", "done", "notes.md - 12 bytes", "spark"], ["call-2", "Running mystery_tool", "search", "error", undefined, "spark"]]);
  assert.equal(first.reply, "Final answer", "Rejected drafts never reach the visible reply.");
  assert.equal(first.thinking, "thinking...");
  // A rejected draft is not the reply, but it was on screen before the run took it back, so it comes back folded.
  assert.deepEqual(first.responses.map(part => [part.id, part.content, part.thinking]),
    [["m1", "", "thinking..."], ["m2", "Rejected draft", ""], ["m3", "Final answer", ""]]);
  assert.deepEqual(first.responses.map(part => Boolean(part.withdrawn)), [false, true, false]);
  assert.equal(second.done, false, "A running run keeps its turn open."); assert.equal(second.run.status, "running");
  assert.deepEqual(second.responses.map(part => part.bot.id), ["spark"], "An active empty round is shown with the default bot until its speaker arrives.");
});

test("toTurns reports a failed run's error and marks a partial Jev review not verified, neither done nor a warning", () => {
  // A partial review is an uncertain verdict on excerpts whose judgments still support the answer, on a run that needs review.
  const uncertain = { status: "uncertain", coverage: "excerpted", probabilities: { addresses_request: 0.95, unsupported_completion: 0.05 }, detail: "excerpts only", model: "jev", inputHash: "h", ms: 1, usage: null };
  const partial = run("r1", "needs_review", { receipt: JSON.stringify({ semanticReview: uncertain, status: "needs_review" }) });
  const failed = run("r2", "failed");
  const turns = toTurns([
    { role: "user", content: "Check", runId: "r1" }, { role: "assistant", content: "Reviewed", runId: "r1", toolCalls: [{ id: "j", name: "review_answer", state: "error", detail: "raw" }] },
    { role: "user", content: "Again", runId: "r2" }, { role: "assistant", content: "", runId: "r2", toolCalls: [{ id: "k", name: "review_answer", state: "error", detail: "concern" }] },
  ], [partial, failed]);
  assert.equal(turns[0].stages[0].state, "unverified", "The step says what the run's badge says: Jev: not verified."); assert.match(turns[0].stages[0].detail, /Partial review/);
  assert.equal(turns[1].error, "Boom"); assert.equal(turns[1].stages[0].state, "warning"); assert.equal(turns[1].stages[0].detail, "concern");
});

test("toTurns reads only a run's last Jev step from its receipt: a concern on a withdrawn answer keeps its warning", () => {
  // Concern -> repair -> favorable judgments on excerpts: the receipt holds the partial review, the first step the concern.
  const partial = JSON.stringify({ semanticReview: { status: "uncertain", coverage: "excerpted", probabilities: { addresses_request: 0.95, unsupported_completion: 0.05 }, detail: "excerpts only", model: "jev", inputHash: "h", ms: 1, usage: null } });
  const concern = "Jev flagged a completion claim without supporting evidence.", note = "Partial review: favorable judgments on excerpts; full evidence was not verified.";
  const review = (id, state, detail) => ({ id: `m-${id}`, role: "assistant", content: "", toolCalls: [{ id, name: "review_answer", state, detail }] });
  const turns = toTurns([
    { role: "user", content: "Run the checks", runId: "r1" }, { ...review("j1", "warning", concern), runId: "r1" },
    { role: "assistant", content: "All checks passed.", state: "rejected", runId: "r1" }, { ...review("j2", "unverified", "stored"), runId: "r1" }, { role: "assistant", content: "Repaired", runId: "r1" },
    // Before step R the concern step was stored as an error and the partial one as done; a queued message split this run into two turns.
    { role: "user", content: "Check the logs", runId: "r2" }, { ...review("j3", "error", concern), runId: "r2" }, { role: "assistant", content: "Logs are clean.", state: "rejected", runId: "r2" },
    { role: "user", content: "Also the config", runId: "r2" }, { ...review("j4", "done", "stored"), runId: "r2" }, { role: "assistant", content: "Repaired", runId: "r2" },
  ], [run("r1", "completed", { receipt: partial }), run("r2", "needs_review", { receipt: partial })]);
  assert.deepEqual(turns.map(turn => turn.stages.map(stage => [stage.id, stage.state, stage.detail])), [
    [["j1", "warning", concern], ["j2", "unverified", note]],
    [["j3", "warning", concern]],
    [["j4", "unverified", note]],
  ]);
});

test("newTurn is the exact literal a new user message starts with", () => {
  assert.deepEqual(newTurn("turn-1", "Hello", []), { id: "turn-1", question: "Hello", attachments: [], stages: [], thinking: "", reply: "", stats: null, error: null, done: false });
  assert.equal("responses" in newTurn("t", "q", []), false, "Live turns build their responses from speaker events.");
});

test("artifactFromRun opens the last Markdown or image change of a finished run and nothing for running or malformed receipts", () => {
  const receipt = JSON.stringify({ changes: [{ path: "site\\index.html", sha256: "1" }, { path: "notes.md", sha256: "2" }, { path: "images\\hero.png", sha256: "3" }, { path: "app.js", sha256: "4" }] });
  assert.deepEqual(artifactFromRun(run("r1", "completed", { receipt })), { kind: "file", path: "images\\hero.png", root: "C:\\ws", runId: "r1", sha256: "3" });
  assert.equal(artifactFromRun(run("r1", "running", { receipt })), null);
  assert.equal(artifactFromRun(run("r1", "completed", { receipt: "{not json" })), null);
  assert.equal(artifactFromRun(run("r1", "completed", { receipt: JSON.stringify({ changes: [{ path: "app.js", sha256: "4" }] }) })), null);
  assert.equal(artifactFromRun(run("r1", "completed")), null);
});

test("artifactFromRun opens the run's own document at the end, never the browser screenshot it took last", () => {
  const shot = (sha256) => ({ path: `screenshots/browser-${sha256.repeat(10)}.png`, sha256: sha256.repeat(64), operation: "browser" });
  const finished = changes => artifactFromRun(run("r1", "completed", { receipt: JSON.stringify({ changes }) }));
  // A report, then screenshots of the page it describes: the report opens.
  assert.equal(finished([{ path: "report.md", sha256: "1", operation: "write_file" }, shot("a"), shot("b")]).path, "report.md");
  // A page the run built and then checked in the browser: the panel ended on the screenshot, so the page opens again.
  assert.deepEqual(finished([{ path: "site/index.html", sha256: "2", operation: "write_file" }, shot("c")]), { kind: "file", path: "site/index.html", root: "C:\\ws", runId: "r1", sha256: "2" });
  // A generated image is the run's own; a run that only looked at pages opens nothing at the end.
  assert.equal(finished([{ path: "images/hero.png", sha256: "3", operation: "generate_image" }, shot("d")]).path, "images/hero.png");
  assert.equal(finished([shot("e"), shot("f")]), null);
  // Without a screenshot last, a run of code files keeps whatever the panel showed, as before.
  assert.equal(finished([shot("g"), { path: "app.js", sha256: "4", operation: "write_file" }]), null);
});

test("registered command outputs reopen, while registered browser evidence remains secondary", () => {
  const base = run("r1", "completed"), hash = "a".repeat(64);
  const output = { path: "result.csv", sha256: hash, bytes: 32, producer: "run_command" };
  const browser = { path: "screenshots/browser.png", sha256: hash, bytes: 64, producer: "browser" };
  const opened = artifacts => artifactFromRun({ ...base, receipt: JSON.stringify({ workspace: base.workspace, changes: [], artifacts }) });
  assert.equal(opened([browser]), null);
  assert.equal(opened([output, browser]).path, "result.csv");
  assert.equal(opened([output, browser]).sha256, hash);
});

test("previewTarget distinguishes a saved file from a draft still being generated", () => {
  const saved = { id: "p", runId: "r1", root: "C:\\ws", path: "index.html", content: "", phase: "saved", operation: "write", sha256: "abc" };
  assert.deepEqual(previewTarget(saved), { kind: "file", path: "index.html", root: "C:\\ws", runId: "r1", sha256: "abc" });
  const draft = { ...saved, phase: "generating", content: "<html>" };
  assert.deepEqual(previewTarget(draft), { ...draft, kind: "draft" });
});

test("snapshotPreview restores only the active coding parent's associated child draft", () => {
  const active = { id: "main", status: "running", coding: { orchestratorBotId: "spark", workerBotId: "coder" } };
  const preview = { id: "draft", runId: "child", parentRunId: "main", root: "C:\\ws", path: "app.ts", content: "const x = 1", phase: "generating", operation: "write" };
  assert.deepEqual(snapshotPreview([active], preview), { ...preview, kind: "draft" });
  assert.equal(snapshotPreview([active], { ...preview, parentRunId: "another" }), null);
  assert.equal(snapshotPreview([{ ...active, coding: undefined }], preview), null);
  assert.deepEqual(snapshotPreview([active], { ...preview, phase: "saved", sha256: "hash" }), { kind: "file", path: "app.ts", root: "C:\\ws", runId: "child", sha256: "hash" });
});

test("snapshotPreview follows the active run's draft, else the last finished artifact, else nothing", () => {
  const finished = run("r1", "completed", { receipt: JSON.stringify({ changes: [{ path: "notes.md", sha256: "2" }] }) });
  const active = run("r2", "running");
  const preview = { id: "p", runId: "r2", root: "C:\\ws", path: "index.html", content: "<h1>", phase: "generating", operation: "write" };
  assert.equal(findActiveRun([finished, active]).id, "r2"); assert.equal(findActiveRun([finished]), undefined); assert.equal(findActiveRun(undefined), undefined);
  assert.deepEqual(snapshotPreview([finished, active], preview), { ...preview, kind: "draft" });
  assert.equal(snapshotPreview([finished, active], { ...preview, runId: "r1" }), null, "A preview from another run never opens over an active run.");
  assert.equal(snapshotPreview([finished, active], undefined), null);
  assert.deepEqual(snapshotPreview([finished], preview), { kind: "file", path: "notes.md", root: "C:\\ws", runId: "r1", sha256: "2" });
  assert.equal(snapshotPreview([], preview), null); assert.equal(snapshotPreview(undefined, undefined), null);
});

test("a run that wrote no document opens the picture it looked at", () => {
  const opened = receipt => artifactFromRun(run("r1", "completed", { receipt: JSON.stringify(receipt) }));
  const viewed = [{ path: "images/rtx-spark-4k-wallpaper.png", sha256: "9" }];
  // The case this exists for: a render fetched by a command, which writes no change of its own.
  assert.deepEqual(opened({ changes: [], viewed }), { kind: "file", path: "images/rtx-spark-4k-wallpaper.png", root: "C:\\ws", runId: "r1", sha256: "9" });
  // A script the run wrote is not a document to show, so the picture still opens.
  assert.equal(opened({ changes: [{ path: "comfy.ps1", sha256: "1", operation: "write_file" }], viewed }).path, "images/rtx-spark-4k-wallpaper.png");
  // A document or an image the run wrote wins: that is its own work, not something it inspected.
  assert.equal(opened({ changes: [{ path: "report.md", sha256: "2", operation: "write_file" }], viewed }).path, "report.md");
  assert.equal(opened({ changes: [{ path: "images/hero.png", sha256: "3", operation: "generate_image" }], viewed }).path, "images/hero.png");
  // The newest of several, and an old receipt without the field still opens nothing.
  assert.equal(opened({ changes: [], viewed: [{ path: "a.png" }, { path: "b.png" }] }).path, "b.png");
  assert.equal(opened({ changes: [] }), null);
});

test("a finished round says in one line what it did", async () => {
  const { stepSummary } = await import("../lib/client/responsePresentation.ts");
  const step = (id, label, state = "done") => ({ id, label, state });
  assert.equal(stepSummary([]), "");
  assert.equal(stepSummary([step("a", "Read file")]), "1 step · Read file");
  // Repeats say less than the count does, so each label appears once, in the order it happened.
  assert.equal(stepSummary([step("a", "Read file"), step("b", "Read file"), step("c", "Search the web")]),
    "3 steps · Read file · Search the web");
  assert.equal(stepSummary([step("a", "One"), step("b", "Two"), step("c", "Three"), step("d", "Four")]),
    "4 steps · One · Two · Three · …");
  // A failure is the one thing worth saying before the list is opened.
  assert.equal(stepSummary([step("a", "Run command", "error"), step("b", "Write file")]),
    "2 steps · Run command · Write file · 1 failed");
});
