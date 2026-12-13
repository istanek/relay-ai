/**
 * Benchmark cases made from the owner's own runs.
 *
 * A run export (lib/storage/runExport.ts, the download in Run details) holds the request, the task contract with its
 * machine-checkable checks, and every tool call and result of the run. That is most of a benchmark case: the request
 * is the task, the contract's checks are what a later run of the same task is judged by, and a file the run read whole
 * before it wrote anything is a file the workspace started with. This module makes the case, loads cases and judges a
 * run by a case's checks. It imports nothing from lib/, so the benchmark's main script can use it without the loader.
 *
 * What a case is not: an independent oracle. Its checks are the ones a model wrote for the recorded run, so a case says
 * "the task is done as that run defined done". A check that was too weak there is too weak here; read a case before
 * relying on it. Cases hold the owner's requests and file contents and belong outside the repository.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const RECORDED_SCHEMA = "recorded-case-v1";
/** The contract check kinds the benchmark judges by itself after a run (lib/harness/checks.ts names all nine). */
export const GRADED_KINDS = ["file_exists", "file_absent", "file_contains", "file_not_contains", "file_unchanged", "command"];
const NOT_GRADED = {
  browser: "needs the app's page verifier, which the benchmark does not start",
  source_url: "is about what the run fetched, which only the run's own record shows",
  source_read: "is about what the run read, which only the run's own record shows",
};
/** The tools of the benchmark's bot (scripts/agent-benchmark-worker.mjs), with the contract tools it implies. */
const BENCH_TOOLS = new Set(["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command", "set_task_contract", "revise_checks",
  "verify_task", "update_plan"]);
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const record = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** A workspace-relative path with forward slashes, or null for one that is absolute or leaves the workspace. */
export function relativePath(value) {
  if (typeof value !== "string" || !value.trim() || isAbsolute(value) || /^[a-z]:/i.test(value)) return null;
  const parts = value.replaceAll("\\", "/").split("/").filter(part => part && part !== ".");
  return parts.length && !parts.includes("..") ? parts.join("/") : null;
}

/**
 * The case a run export describes. Returns the case, the files its workspace starts with (path to text, only those the
 * run read whole and unchanged before writing them), and nothing else: what could not be taken from the export is named
 * in case.gaps, in words, for the person who completes the case.
 */
export function caseFromExport(data, { id } = {}) {
  const run = record(data?.run), receipt = record(data?.receipt), messages = data?.diagnostics?.timeline?.messages;
  if (!data?.export || !Array.isArray(messages)) throw new Error("This is not a run export: it has no export note or no timeline.");
  const first = messages.find(message => message?.role === "user" && typeof message.content === "string" && message.content.trim());
  const request = typeof receipt.userRequest === "string" && receipt.userRequest.trim() ? receipt.userRequest : first?.content;
  if (!request) throw new Error("The export holds no request: neither the receipt nor the timeline has the user's message.");
  const name = id ?? `run-${String(run.id ?? "unknown").replace(/[^a-z0-9._-]/gi, "-")}`;
  if (!ID.test(name)) throw new Error("A case id is 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit.");

  // What the workspace started with: a file read whole, from its first line, before the run wrote it, whose text hashes
  // to the hash the read reported. Anything less is a gap, never a guess.
  const files = new Map(), partial = new Set(), written = new Set(), existedBefore = new Set(), used = new Map();
  for (const message of messages) {
    if (message?.role !== "tool" || typeof message.name !== "string") continue;
    used.set(message.name, (used.get(message.name) ?? 0) + 1);
    const result = record(message.result), path = relativePath(result.path);
    if (message.state !== "done" || !path) continue;
    if (message.name === "read_file" && !written.has(path) && !files.has(path)) {
      const whole = result.truncated === false && (result.startLine ?? 1) === 1 && typeof result.content === "string";
      if (whole && sha256(result.content) === result.sha256) { files.set(path, result.content); partial.delete(path); }
      else partial.add(path);
    }
    if (message.name === "write_file" || message.name === "edit_file") {
      if (!written.has(path) && (message.name === "edit_file" || result.replaced === true)) existedBefore.add(path);
      written.add(path);
    }
  }

  const checks = [], notGraded = [];
  for (const check of Array.isArray(record(receipt.contract).checks) ? receipt.contract.checks : []) {
    if ((check?.state ?? "active") !== "active" || typeof check.kind !== "string" || typeof check.target !== "string") continue;
    const spec = { ...(typeof check.id === "string" ? { id: check.id } : {}), kind: check.kind, target: check.target,
      ...(typeof check.expected === "string" ? { expected: check.expected } : {}), ...(Number.isInteger(check.exitCode) ? { exitCode: check.exitCode } : {}) };
    const target = relativePath(check.target);
    const unchangedKnown = check.kind === "file_unchanged" && target && [...files.keys()].some(path => path === target || path.startsWith(`${target}/`));
    if (NOT_GRADED[check.kind]) notGraded.push({ ...spec, reason: NOT_GRADED[check.kind] });
    else if (!GRADED_KINDS.includes(check.kind)) notGraded.push({ ...spec, reason: "is a kind this benchmark does not know" });
    else if (check.kind !== "command" && !target) notGraded.push({ ...spec, reason: "names a path outside the workspace" });
    else if (check.kind === "file_unchanged" && !unchangedKnown)
      notGraded.push({ ...spec, reason: "needs the content from before the run: add the file to initial/ and move this check to the turn's checks" });
    else checks.push(spec);
  }

  const gaps = [];
  const unknownBefore = [...existedBefore].filter(path => !files.has(path));
  if (unknownBefore.length) gaps.push(`The run changed ${unknownBefore.length} file(s) that existed before it and whose earlier content is not in the export: `
    + `${unknownBefore.join(", ")}. Put them into initial/ as they were.`);
  const incomplete = [...partial].filter(path => !files.has(path));
  if (incomplete.length) gaps.push(`The run read ${incomplete.length} file(s) only in part, or the export shortened them: ${incomplete.join(", ")}. `
    + "Put them into initial/ if the task needs them.");
  // The app's own records among the tool rows are not tools a bot calls.
  const beyond = [...used].filter(([tool]) => !BENCH_TOOLS.has(tool) && !["recover_output", "recover_stream", "review_answer"].includes(tool));
  if (beyond.length) gaps.push(`The run used tools the benchmark's one bot does not have: ${beyond.map(([tool, count]) => `${tool} (${count})`).join(", ")}. `
    + "Run alone, the task may need another way to its result.");
  const workers = Array.isArray(data.diagnostics.workers) ? data.diagnostics.workers.length : 0;
  if (workers) gaps.push(`The run had ${workers} coding worker(s); the benchmark runs the task with one bot.`);
  if (data.export.truncated) gaps.push(`The export was shortened in ${data.export.omissionCount ?? "some"} place(s), so a request, a check or a file may be incomplete.`);
  if (!checks.length) gaps.push("No check of the run's contract can be judged by the benchmark, so this case cannot be scored until it has one.");
  if (notGraded.length) gaps.push(`${notGraded.length} check(s) of the contract are kept under notGraded and are not judged.`);
  if (!used.has("list_files") && !files.size && !written.size) gaps.push("The run touched no file: the case has nothing in its workspace and nothing to check there.");

  const review = record(run.review);
  return { files, case: { schema: RECORDED_SCHEMA, id: name, created: new Date().toISOString(),
    source: { runId: run.id ?? null, started: run.started ?? null, ended: run.ended ?? null, status: run.status ?? null,
      review: typeof review.label === "string" ? review.label : null, model: run.model ?? null, endpoint: run.endpoint ?? null,
      bot: record(run.bot).name ?? null, exportVersion: data.export.version ?? null, exportedAt: data.export.generatedAt ?? null },
    turns: [{ request, checks }], notGraded, initial: [...files.keys()].sort(), gaps } };
}

/** Writes <folder>/<id>/case.json and its initial/ files. Never overwrites a case that is already there. */
export function writeRecordedCase(folder, converted) {
  const target = join(folder, converted.case.id);
  if (existsSync(target)) throw new Error(`A case ${converted.case.id} is already in ${folder}; choose another --id or remove it yourself.`);
  mkdirSync(target, { recursive: true });
  for (const [path, content] of converted.files) {
    const file = join(target, "initial", ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  writeFileSync(join(target, "case.json"), JSON.stringify(converted.case, null, 2) + "\n");
  return target;
}

function validTurn(turn) {
  return typeof turn?.request === "string" && turn.request.trim() && Array.isArray(turn.checks)
    && turn.checks.every(check => GRADED_KINDS.includes(check?.kind) && typeof check.target === "string" && check.target.trim());
}
/** Every case of a folder as the benchmark runs it. A folder that holds a damaged case is an error, not a smaller suite. */
export function loadRecordedCases(folder) {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`No folder of recorded cases at ${folder}.`);
  return readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory() && existsSync(join(folder, entry.name, "case.json")))
    .map(entry => entry.name).sort().map(name => {
      let stored;
      try { stored = JSON.parse(readFileSync(join(folder, name, "case.json"), "utf8")); } catch { throw new Error(`The case ${name} is not valid JSON.`); }
      if (stored?.schema !== RECORDED_SCHEMA || stored.id !== name || !ID.test(name) || !Array.isArray(stored.turns) || !stored.turns.length
        || !stored.turns.every(validTurn)) throw new Error(`The case ${name} is not a ${RECORDED_SCHEMA} case named after its folder, with a request and known checks in every turn.`);
      return { id: name, category: "recorded", language: null, folder: join(folder, name), turns: stored.turns };
    });
}

function filesUnder(root) {
  if (!existsSync(root)) return [];
  if (statSync(root).isFile()) return [""];
  return readdirSync(root, { withFileTypes: true, recursive: true }).filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath ?? entry.path, entry.name)).split(sep).join("/")).sort();
}
/** One hash of what the selected cases are: each case.json and each file of its initial/. */
export function recordedFixtureHash(cases) {
  const hash = createHash("sha256");
  for (const item of cases) {
    hash.update(`${item.id}\0`).update(readFileSync(join(item.folder, "case.json")));
    for (const path of filesUnder(join(item.folder, "initial"))) hash.update(`\0${path}\0`).update(readFileSync(join(item.folder, "initial", ...path.split("/"))));
  }
  return hash.digest("hex");
}

function sameContent(after, before) {
  const beforeFiles = filesUnder(before), afterFiles = filesUnder(after);
  if (!beforeFiles.length || beforeFiles.join("\n") !== afterFiles.join("\n")) return false;
  return beforeFiles.every(path => readFileSync(path ? join(before, ...path.split("/")) : before).equals(readFileSync(path ? join(after, ...path.split("/")) : after)));
}

/**
 * Judges a finished run by a recorded turn's checks. initial: the case's initial/ folder, which file_unchanged compares
 * with. runCommand: runs a command check in the workspace and resolves to { exitCode, timedOut, cancelled, stdout }; the
 * worker passes the app's own command host, so a command means what it meant in the recorded run. A report gets the
 * kind, the place and the verdict of each check, never a file's text or a command's output.
 */
export async function gradeRecordedTurn(turn, { workspace, initial, runCommand }) {
  const results = [];
  for (const [index, check] of turn.checks.entries()) {
    let passed = false;
    try {
      const path = relativePath(check.target), file = path ? resolve(workspace, ...path.split("/")) : null;
      const isFile = () => Boolean(file) && existsSync(file) && statSync(file).isFile();
      if (check.kind === "command") {
        const outcome = await runCommand(check.target);
        passed = !outcome.timedOut && !outcome.cancelled && outcome.exitCode === (check.exitCode ?? 0)
          && (!check.expected || String(outcome.stdout ?? "").includes(check.expected));
      } else if (!file) passed = false;
      else if (check.kind === "file_exists") passed = isFile();
      else if (check.kind === "file_absent") passed = !existsSync(file);
      else if (check.kind === "file_contains") passed = isFile() && Boolean(check.expected) && readFileSync(file, "utf8").includes(check.expected);
      else if (check.kind === "file_not_contains") passed = isFile() && Boolean(check.expected) && !readFileSync(file, "utf8").includes(check.expected);
      else if (check.kind === "file_unchanged") passed = sameContent(file, resolve(initial, ...path.split("/")));
    } catch { /* A check that could not be run did not pass. */ }
    results.push({ kind: check.kind, path: check.kind === "command" ? `command ${check.id ?? index + 1}` : check.target, passed });
  }
  return { passed: results.length > 0 && results.every(result => result.passed), checks: results };
}
