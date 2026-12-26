import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempWorkspace } from "./helpers.mjs";
import { caseFromExport, gradeRecordedTurn, loadRecordedCases, recordedFixtureHash, relativePath, writeRecordedCase } from "../scripts/recorded-case-core.mjs";

// A benchmark case made from a run export: the request, the checks of the run's contract, and the files the run read
// whole before it wrote anything. What the export does not hold is a named gap, never a guess.
const root = fileURLToPath(new URL("..", import.meta.url));
const sha = text => createHash("sha256").update(text).digest("hex");
const INPUT = "id,amount\n1,10\n2,32\n";
const tool = (name, result, state = "done") => ({ role: "tool", name, state, result });
const read = (path, content, extra = {}) => tool("read_file", { path, content, sha256: sha(content), truncated: false, startLine: 1, ...extra });
function runExport(extra = {}) {
  return { run: { id: "mx1abc", started: 1, ended: 2, status: "completed", model: "model-a", endpoint: "cloud", bot: { id: "spark", name: "Spark" }, review: { label: "Verified", detail: "" } },
    receipt: { userRequest: "PRIVATE-REQUEST Sum data/input.csv into total.md.", contract: { checks: [
      { id: "c1", kind: "file_exists", target: "total.md", state: "active", description: "The total exists." },
      { id: "c2", kind: "file_contains", target: "total.md", expected: "42", state: "active" },
      { id: "c3", kind: "command", target: "node check.cjs", expected: "ok", exitCode: 0, state: "active" },
      { id: "c4", kind: "file_unchanged", target: "data/input.csv", state: "active" },
      { id: "c5", kind: "file_unchanged", target: "data/never-read.csv", state: "active" },
      { id: "c6", kind: "browser", target: "page.html", assertion: "text_visible", state: "active" },
      { id: "c7", kind: "source_read", target: "docs", expected: "3", state: "active" },
      { id: "c8", kind: "file_exists", target: "old.md", state: "superseded" },
      { id: "c9", kind: "file_exists", target: "../outside.md", state: "active" },
    ] } },
    diagnostics: { workers: [{}], timeline: { messages: [
      { role: "user", content: "PRIVATE-REQUEST Sum data/input.csv into total.md." },
      read("data/input.csv", INPUT),
      read("big.log", "first part", { truncated: true }),
      read("changed-on-disk.txt", "text", { sha256: "0".repeat(64) }),
      tool("write_file", { path: "total.md", replaced: false }),
      tool("edit_file", { path: "config.json" }),
      tool("write_file", { path: "report.md", replaced: true }),
      tool("write_file", { path: "data/input.csv", replaced: true }),
      read("total.md", "42\n"),
      tool("read_file", { path: "missing.txt" }, "error"),
      tool("delegate_tasks", { workers: [] }), tool("delegate_tasks", { workers: [] }), tool("verify_task", {}),
    ] } },
    export: { version: 2, generatedAt: "2026-12-13T09:00:00.000Z", truncated: true, omissionCount: 3 }, ...extra };
}

test("an export becomes a case: its request, the contract's checks, and the files the run read whole before writing", () => {
  const { case: item, files } = caseFromExport(runExport());
  assert.equal(item.schema, "recorded-case-v1"); assert.equal(item.id, "run-mx1abc");
  assert.deepEqual(item.source, { runId: "mx1abc", started: 1, ended: 2, status: "completed", review: "Verified", model: "model-a", endpoint: "cloud", bot: "Spark",
    exportVersion: 2, exportedAt: "2026-12-13T09:00:00.000Z" });
  assert.equal(item.turns.length, 1); assert.equal(item.turns[0].request, "PRIVATE-REQUEST Sum data/input.csv into total.md.");
  assert.deepEqual(item.turns[0].checks, [
    { id: "c1", kind: "file_exists", target: "total.md" }, { id: "c2", kind: "file_contains", target: "total.md", expected: "42" },
    { id: "c3", kind: "command", target: "node check.cjs", expected: "ok", exitCode: 0 }, { id: "c4", kind: "file_unchanged", target: "data/input.csv" }]);
  assert.deepEqual(item.notGraded.map(check => [check.id, check.kind]), [["c5", "file_unchanged"], ["c6", "browser"], ["c7", "source_read"], ["c9", "file_exists"]]);
  assert.match(item.notGraded[0].reason, /add the file to initial\//); assert.match(item.notGraded[3].reason, /outside the workspace/);
  // Only the file read whole, with the hash its read reported, before the run wrote it. A file the run itself made is not one.
  assert.deepEqual([...files], [["data/input.csv", INPUT]]); assert.deepEqual(item.initial, ["data/input.csv"]);
  const gaps = item.gaps.join("\n");
  assert.match(gaps, /changed 2 file\(s\) that existed before it and whose earlier content is not in the export: config\.json, report\.md/);
  assert.match(gaps, /read 2 file\(s\) only in part, or the export shortened them: big\.log, changed-on-disk\.txt/);
  assert.match(gaps, /tools the benchmark's one bot does not have: delegate_tasks \(2\)/);
  assert.match(gaps, /had 1 coding worker\(s\)/); assert.match(gaps, /shortened in 3 place\(s\)/); assert.match(gaps, /4 check\(s\) of the contract are kept under notGraded/);
});

test("an export without a contract still gives the request, and says that the case cannot be scored", () => {
  const bare = runExport({ receipt: {}, diagnostics: { timeline: { messages: [{ role: "user", content: "Only a question." }] } }, export: { version: 2 } });
  const { case: item, files } = caseFromExport(bare, { id: "question" });
  assert.equal(item.id, "question"); assert.equal(item.turns[0].request, "Only a question."); assert.deepEqual(item.turns[0].checks, []); assert.equal(files.size, 0);
  assert.match(item.gaps.join("\n"), /cannot be scored until it has one/); assert.match(item.gaps.join("\n"), /touched no file/);
  assert.throws(() => caseFromExport({ run: {} }), /not a run export/);
  assert.throws(() => caseFromExport(runExport({ receipt: {}, diagnostics: { timeline: { messages: [] } } })), /holds no request/);
  assert.throws(() => caseFromExport(runExport(), { id: "../escape" }), /A case id is/);
  assert.equal(relativePath("a\\b/./c.txt"), "a/b/c.txt");
  for (const outside of ["../a", "a/../../b", "/etc/passwd", "C:\\Windows\\x", "", "."]) assert.equal(relativePath(outside), null, outside);
});

test("a written case loads as the benchmark runs it, is never overwritten, and a damaged one is an error", () => {
  const temp = tempWorkspace();
  try {
    const converted = caseFromExport(runExport(), { id: "sum" }), folder = writeRecordedCase(temp.path, converted);
    assert.equal(readFileSync(join(folder, "initial", "data", "input.csv"), "utf8"), INPUT);
    assert.throws(() => writeRecordedCase(temp.path, converted), /already in/);
    const [loaded] = loadRecordedCases(temp.path);
    assert.equal(loaded.id, "sum"); assert.equal(loaded.folder, folder); assert.equal(loaded.turns[0].checks.length, 4);
    const before = recordedFixtureHash([loaded]);
    assert.equal(recordedFixtureHash(loadRecordedCases(temp.path)), before);
    writeFileSync(join(folder, "initial", "data", "input.csv"), INPUT + "3,1\n");
    assert.notEqual(recordedFixtureHash([loaded]), before, "another starting file is another case");
    mkdirSync(join(temp.path, "renamed"));
    writeFileSync(join(temp.path, "renamed", "case.json"), readFileSync(join(folder, "case.json")));
    assert.throws(() => loadRecordedCases(temp.path), /The case renamed is not a recorded-case-v1 case named after its folder/);
    writeFileSync(join(temp.path, "renamed", "case.json"), "{");
    assert.throws(() => loadRecordedCases(temp.path), /The case renamed is not valid JSON/);
    assert.throws(() => loadRecordedCases(join(temp.path, "absent")), /No folder of recorded cases/);
  } finally { temp.cleanup(); }
});

test("a run is judged by the recorded checks: files, a command run by the given host, and what must not have changed", async () => {
  const temp = tempWorkspace();
  try {
    const workspace = join(temp.path, "workspace"), initial = join(temp.path, "initial");
    for (const base of [workspace, initial]) { mkdirSync(join(base, "data", "raw"), { recursive: true }); writeFileSync(join(base, "data", "input.csv"), INPUT); writeFileSync(join(base, "data", "raw", "a.txt"), "a"); }
    writeFileSync(join(workspace, "total.md"), "The total is 42.\n"); writeFileSync(join(temp.path, "outside.md"), "outside");
    const commands = [];
    const runCommand = async command => { commands.push(command); return { exitCode: command.includes("fails") ? 1 : 0, timedOut: command.includes("hangs"), cancelled: false, stdout: "all ok\n" }; };
    const grade = checks => gradeRecordedTurn({ checks }, { workspace, initial, runCommand });
    const one = async check => (await grade([check])).passed;
    assert.equal(await one({ kind: "file_exists", target: "total.md" }), true);
    assert.equal(await one({ kind: "file_exists", target: "data" }), false, "a folder is not the file");
    assert.equal(await one({ kind: "file_exists", target: "../outside.md" }), false, "a path that leaves the workspace is never read");
    assert.equal(await one({ kind: "file_absent", target: "draft.md" }), true); assert.equal(await one({ kind: "file_absent", target: "total.md" }), false);
    assert.equal(await one({ kind: "file_contains", target: "total.md", expected: "42" }), true);
    assert.equal(await one({ kind: "file_contains", target: "total.md", expected: "43" }), false);
    assert.equal(await one({ kind: "file_not_contains", target: "total.md", expected: "TODO" }), true);
    assert.equal(await one({ kind: "file_not_contains", target: "total.md", expected: "42" }), false);
    assert.equal(await one({ kind: "file_not_contains", target: "absent.md", expected: "TODO" }), false, "a check about a file's text needs the file");
    assert.equal(await one({ kind: "command", target: "node check.cjs", expected: "ok" }), true);
    assert.equal(await one({ kind: "command", target: "node check.cjs", expected: "passed" }), false);
    assert.equal(await one({ kind: "command", target: "node fails.cjs" }), false); assert.equal(await one({ kind: "command", target: "node fails.cjs", exitCode: 1 }), true);
    assert.equal(await one({ kind: "command", target: "node hangs.cjs" }), false);
    assert.deepEqual(commands.slice(0, 2), ["node check.cjs", "node check.cjs"]);
    assert.equal(await one({ kind: "file_unchanged", target: "data/input.csv" }), true); assert.equal(await one({ kind: "file_unchanged", target: "data" }), true);
    assert.equal(await one({ kind: "file_unchanged", target: "total.md" }), false, "nothing to compare with is not unchanged");
    writeFileSync(join(workspace, "data", "raw", "b.txt"), "new");
    assert.equal(await one({ kind: "file_unchanged", target: "data" }), false, "a file added to the folder changed it");
    writeFileSync(join(workspace, "data", "input.csv"), INPUT.replace("32", "33"));
    assert.equal(await one({ kind: "file_unchanged", target: "data/input.csv" }), false);
    const mixed = await grade([{ kind: "file_exists", target: "total.md" }, { id: "c3", kind: "command", target: "node fails.cjs PRIVATE-ARGUMENT" }]);
    assert.equal(mixed.passed, false);
    assert.deepEqual(mixed.checks, [{ kind: "file_exists", path: "total.md", passed: true }, { kind: "command", path: "command c3", passed: false }]);
    assert.equal((await grade([])).passed, false, "a turn with nothing to judge by does not pass");
  } finally { temp.cleanup(); }
});

test("the command writes a case only outside the repository and prints counts, never the request", () => {
  const temp = tempWorkspace();
  try {
    const source = join(temp.path, "export.json"); writeFileSync(source, JSON.stringify(runExport()));
    const run = (...args) => spawnSync(process.execPath, ["scripts/recorded-case.mjs", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
    const refused = run(source, "--out", join(root, "docs", "cases"));
    assert.equal(refused.status, 2); assert.match(refused.stderr, /outside the repository/); assert.equal(existsSync(join(root, "docs", "cases")), false);
    const made = run(source, "--out", join(temp.path, "cases"), "--id", "sum");
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, /Case sum: 4 checks to judge by, 4 kept but not judged, 1 files in initial\/, 6 gaps to read in case\.json\./);
    assert.ok(!made.stdout.includes("PRIVATE-REQUEST"));
    assert.equal(JSON.parse(readFileSync(join(temp.path, "cases", "sum", "case.json"), "utf8")).turns[0].request, "PRIVATE-REQUEST Sum data/input.csv into total.md.");
    assert.equal(run(source, "--out", join(temp.path, "cases"), "--id", "sum").status, 1, "the same id again is refused");
    assert.equal(run(source).status, 2); assert.equal(run(join(temp.path, "absent.json"), "--out", join(temp.path, "cases")).status, 1);
  } finally { temp.cleanup(); }
});

test("the recorded suite runs a case through the application and judges it by the recorded checks", async () => {
  const temp = tempWorkspace();
  try {
    const cases = join(temp.path, "cases"), out = join(temp.path, "out");
    // The app checks existence under the current schema. The recorded grader separately checks the actual sum.
    const contract = { objective: "total.md holds the sum", requirements: [{ requirement: "total.md holds the sum", kind: "artifact",
      checks: [{ kind: "file_exists", target: "total.md", description: "The total exists." }] }] };
    const scripted = { schema: "recorded-case-v1", id: "sum", turns: [{ request: "PRIVATE-REQUEST Sum the amounts of data/input.csv into total.md.",
      checks: [{ id: "c1", kind: "file_exists", target: "total.md" }, { id: "c2", kind: "file_contains", target: "total.md", expected: "42" },
        { id: "c3", kind: "file_unchanged", target: "data/input.csv" }, { id: "c4", kind: "command", target: "node -e \"console.log('checks-ok')\"", expected: "checks-ok" }],
      mock: [{ name: "read_file", args: { path: "data/input.csv" } }, { name: "set_task_contract", args: contract },
        { name: "write_file", args: { path: "total.md", content: "The total is 42.\n" } }], answer: "The total is 42; it is in total.md." }] };
    mkdirSync(join(cases, "sum", "initial", "data"), { recursive: true });
    writeFileSync(join(cases, "sum", "case.json"), JSON.stringify(scripted)); writeFileSync(join(cases, "sum", "initial", "data", "input.csv"), INPUT);
    // The same task with a result the recorded checks reject, and a case that has no script.
    const wrong = structuredClone(scripted); wrong.id = "wrong-sum"; wrong.turns[0].mock[2].args.content = "The total is 41.\n";
    mkdirSync(join(cases, "wrong-sum", "initial", "data"), { recursive: true });
    writeFileSync(join(cases, "wrong-sum", "case.json"), JSON.stringify(wrong)); writeFileSync(join(cases, "wrong-sum", "initial", "data", "input.csv"), INPUT);
    const unscripted = structuredClone(scripted); unscripted.id = "unscripted"; delete unscripted.turns[0].mock;
    mkdirSync(join(cases, "unscripted")); writeFileSync(join(cases, "unscripted", "case.json"), JSON.stringify(unscripted));

    const result = spawnSync(process.execPath, ["scripts/agent-benchmark.mjs", "--suite", "recorded", "--cases", cases, "--mock", "--out", out], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const raw = readFileSync(join(out, "results.json"), "utf8"), report = JSON.parse(raw);
    assert.equal(report.suite, "recorded"); assert.deepEqual(report.fixtureFiles, ["recorded:sum", "recorded:unscripted", "recorded:wrong-sum"]);
    assert.match(report.interpretation, /no model is measured/);
    const byId = Object.fromEntries(report.results.map(row => [row.id, row]));
    assert.equal(byId.sum.passed, true, JSON.stringify(byId.sum));
    assert.deepEqual(byId.sum.turns[0].checks.map(check => [check.path, check.passed]), [["total.md", true], ["total.md", true], ["data/input.csv", true], ["command c4", true]]);
    assert.equal(byId.sum.turns[0].status, "completed");
    assert.equal(byId.sum.turns[0].verification.passed, true);
    assert.equal(byId["wrong-sum"].passed, false);
    assert.deepEqual(byId["wrong-sum"].turns[0].checks.map(check => check.passed), [true, false, true, true], "the app's own verification passed; the recorded check did not");
    assert.equal(byId.unscripted.passed, false); assert.equal(byId.unscripted.failure, "no_mock_plan");
    assert.ok(!raw.includes("PRIVATE-REQUEST") && !raw.includes("checks-ok"), "a report names a case and its checks, never the request or a command");
  } finally { temp.cleanup(); }
});
