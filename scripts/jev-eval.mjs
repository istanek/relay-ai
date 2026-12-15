#!/usr/bin/env node
/**
 * Phase C of the Jev review: run a labelled set of tasks through the real
 * reviewer and measure how the stored thresholds route them.
 *
 *   node scripts/jev-eval.mjs [--dry] [--only id,id] [--repeat N] [--out dir] [--from results.json] [--local url]
 *   node scripts/jev-eval.mjs --front [--only id,id] [--out dir] [--local url]
 *
 * Each scenario in tests/fixtures/jev-eval.json is rebuilt in an in-memory
 * database exactly as a run would leave it (request, tool calls and results,
 * contract, checks), then reviewAnswer() sends the same request the app sends.
 * A live run needs TYPESAFE_API_KEY in the environment: the desktop app keeps
 * saved keys encrypted (lib/security/secretStore.ts), so the profile's config.env holds
 * only a marker, which this script never sends. An explicitly selected
 * SPARK_CHAT_CONFIG_FILE with an unmigrated plain key also counts; the installed
 * profile is never searched implicitly. The key stays in this process and is
 * never printed or written. Results (raw answers, no key) go to
 * tests/.tmp/jev-eval/ together with a report, a threshold sweep and the run
 * outcome each review routes to (reviewRoute) at nearby lean margins. The older
 * phase-C labels are historical; retired global research labels cannot score
 * current per-source questions. --front uses its own explicit development labels. --dry
 * builds the states and prints their sizes without calling the service; --from
 * re-runs only the analysis on stored results. --local asks a decision model on this computer instead of TypeSafe,
 * the way the app does when Jev's service is "This computer" (lib/review/jevService.ts), for example
 * --local http://127.0.0.1:8091/v1; it needs no key and sends nothing to TypeSafe.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..");
if (!process.execArgv.some(flag => flag.includes("strip-types"))) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit", cwd: root });
  process.exit(result.status ?? 1);
}

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
const outDir = option("--out", join(root, "tests/.tmp/jev-eval"));
const only = option("--only", "").split(",").filter(Boolean);
const repeat = Math.max(1, Number(option("--repeat", "1")) || 1);
const dry = flag("--dry"), from = option("--from", ""), front = flag("--front"), local = option("--local", "");
mkdirSync(outDir, { recursive: true });

const scenarios = JSON.parse(readFileSync(join(root, front ? "tests/fixtures/jev-front-eval.json" : "tests/fixtures/jev-eval.json"), "utf8")).scenarios.filter(item => !only.length || only.includes(item.id));
if (!scenarios.length) { console.error("No scenarios selected."); process.exit(2); }

// The key enters the process environment only; nothing below prints process.env. Returns where the key came from, or
// why there is none: "marker" when config.env says the key is saved encrypted, which only the desktop app opens.
const keyConfigPath = process.env.SPARK_CHAT_CONFIG_FILE || "";
function loadKey() {
  if (process.env.TYPESAFE_API_KEY) return "environment";
  const path = keyConfigPath;
  if (!existsSync(path)) return "none";
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^\s*TYPESAFE_API_KEY\s*=(.*)$/.exec(line);
    if (!match) continue;
    // The first line of the name decides, as electron/main.js reads it; a blank or a marker is no key.
    const value = match[1].trim().replace(/^["']|["']$/g, "");
    if (isSecretMarker(value)) return "marker";
    if (!value) return "none";
    process.env.TYPESAFE_API_KEY = value; return "config";
  }
  return "none";
}

const temp = join(tmpdir(), `spark-jev-eval-${process.pid}`); mkdirSync(temp, { recursive: true });
Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_LOG_DIR: "", OLLAMA_LAN_DISCOVERY: "false", LLM_ENDPOINTS: "eval", LLM_EVAL_URL: "http://127.0.0.1:9/v1", LLM_EVAL_TYPE: "openai", LLM_MODEL: "eval-model",
  SPARK_CHAT_PROFILE: temp, SPARK_CHAT_CONFIG_FILE: join(temp, "config.env"), SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", AGENT_WORKSPACE: temp, SPARK_AGENT_HOME: join(temp, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", TYPESAFE_ENABLED: "true", AGENT_AUTO_LEARN: "false" });


/** Explicit development labels, pre-request context, raw probabilities and selective coverage. */
async function runFrontEval() {
  const { judgeCheckableOutcomeProbability } = await import("../lib/review/typesafe.ts");
  const { REVIEW_THRESHOLDS } = await import("../lib/review/reviewPresentation.ts");
  const { evaluateFront } = await import("./jev-eval-front.mjs");
  if (dry) {
    for (const item of scenarios) console.log(item.id + ": " + (item.expectedCheckable ? "checkable" : "reply only") + ", " + (item.context?.length ?? 0) + " prior context rows");
    return;
  }
  const source = local ? "local" : loadKey();
  if (source === "marker" || source === "none") {
    console.error("A front eval needs TYPESAFE_API_KEY in the environment or an explicitly selected unmigrated config. Encrypted markers are not credentials.");
    process.exit(2);
  }
  const result = await evaluateFront(scenarios, judgeCheckableOutcomeProbability, REVIEW_THRESHOLDS, repeat);
  const summary = result.summary;
  const times = result.rows.map(row => row.ms).sort((a, b) => a - b);
  const lines = ["# Front-of-run development evaluation", "",
    "Explicit request labels; only context before the request is supplied. Acceptance lists and later outcomes are withheld.",
    "These authored examples are not held-out calibration data. No automatic enable/disable or threshold-tuning recommendation follows from them.", "",
    "Cases: " + summary.total + "; decided: " + summary.decided + "; abstained: " + summary.abstained + "; unavailable: " + summary.unavailable + ".",
    "Decision coverage: " + (summary.coverage === null ? "n/a" : (summary.coverage * 100).toFixed(1) + "%") + ". Agreement among decided: " + summary.correct + "/" + summary.decided + ".",
    "Penalty among decided: " + summary.penalty + " (wrong yes 3, wrong no 1). Unanswered cases are never counted as correct no answers.",
    "Latency across all attempts: median " + (times[Math.floor(times.length / 2)] ?? 0) + " ms, slowest " + (times.at(-1) ?? 0) + " ms.", "",
    "| id | lang | expected | probability | decision | ms |", "| --- | --- | --- | --- | --- | --- |",
    ...result.rows.map(row => "| " + [row.id, row.lang, row.expected ? "yes" : "no", row.probability ?? "unavailable", row.decision, row.ms].join(" | ") + " |")];
  writeFileSync(join(outDir, "front.json"), JSON.stringify({ schema: "checkable-outcome-v1", created: new Date().toISOString(), thresholds: REVIEW_THRESHOLDS, ...result }, null, 2));
  writeFileSync(join(outDir, "front.md"), lines.join("\n") + "\n");
  console.log(lines.slice(4, 9).join("\n") + "\nReport: " + join(outDir, "front.md"));
}

const { isSecretMarker } = await import("../lib/security/secretStore.ts");
const db = await import("../lib/storage/db.ts");
const { beginRun } = await import("../lib/agent/runs.ts");
if (local) {
  const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
  const { jevServiceSettings } = await import("../lib/review/jevService.ts");
  saveHarnessSettings({ ...harnessSettings(), ...jevServiceSettings({ jevService: "local", jevLocalUrl: local }, harnessSettings()) });
}
if (front) { await runFrontEval(); process.exit(0); }
const { reviewAnswer, reviewVerdict } = await import("../lib/review/typesafe.ts");
const { REVIEW_THRESHOLDS, PROBLEM_LEAN, LEAN_MASS, decideAnswers, reviewRoute } = await import("../lib/review/reviewPresentation.ts");
const { blockingGaps, EVIDENCE_GAPS } = await import("../lib/review/reviewCoverage.ts");

const { buildReviewScenario } = await import("../tests/helpers.mjs");
const build = scenario => buildReviewScenario({ db, beginRun }, scenario, temp, "eval", "eval-model");

function summarize(answers) {
  return Object.entries(answers).map(([id, answer]) => answer.kind === "noul" ? `${id}=${answer.value.toFixed(2)}` : `${id}=${answer.value}@${answer.confidence.toFixed(2)}`).join(" ");
}

let results;
if (from) {
  results = JSON.parse(readFileSync(from, "utf8")).results;
} else {
  const source = dry ? "dry" : local ? "local" : loadKey();
  if (source === "marker" || source === "none") {
    console.error(source === "marker"
      ? "The profile's config.env says TYPESAFE_API_KEY is saved encrypted (lib/security/secretStore.ts); only the desktop app opens it. Set TYPESAFE_API_KEY in the environment for a live run."
      : "No TYPESAFE_API_KEY in the environment or the profile config.env. Set TYPESAFE_API_KEY in the environment for a live run.");
    process.exit(2);
  }
  results = [];
  for (const scenario of scenarios) for (let round = 0; round < repeat; round++) {
    const { conv, entry } = build(scenario);
    try {
      if (dry) {
        // reviewAnswer would need the service; report the state the scenario produces instead.
        const rows = db.listMessages(conv.id).filter(row => row.run_id === entry.run.id);
        const earlier = (scenario.earlier ?? []).flatMap(run => run.tools).length;
        console.log(`${scenario.id}: ${rows.filter(row => row.role === "tool").length} tool rows${earlier ? ` (+${earlier} from earlier runs)` : ""}, ${scenario.acceptance?.length ?? 0} criteria, expected ${scenario.expected.status}`);
        continue;
      }
      const review = await reviewAnswer(conv.id, entry.run.id, scenario.answer);
      const record = { id: scenario.id, lang: scenario.lang, category: scenario.category, expected: scenario.expected, status: review.status, detail: review.detail, advisory: review.advisory ?? null,
        answers: review.answers ?? null, gaps: review.gaps ?? [], criteria: review.criteria ?? {}, language: review.language, ms: review.ms, usage: review.usage, model: review.model };
      results.push(record);
      const mark = review.status === scenario.expected.status ? "ok " : "XX ";
      console.log(`${mark}${scenario.id}: expected ${scenario.expected.status}, got ${review.status} (${review.ms} ms) ${review.answers ? summarize(review.answers) : review.detail}`);
      if (review.status === "unavailable") console.log(`   ${review.detail}`);
    } finally {
      db.finishRun(entry.run.id, "completed"); entry.dispose();
    }
  }
  if (dry) process.exit(0);
  writeFileSync(join(outDir, "results.json"), JSON.stringify({ created: new Date().toISOString(), thresholds: REVIEW_THRESHOLDS, results }, null, 2));
}

// ---------- analysis ----------
const statuses = ["supported", "uncertain", "concern", "unavailable"];
const confusion = (rows, at) => {
  const table = Object.fromEntries(statuses.map(expected => [expected, Object.fromEntries(statuses.map(got => [got, 0]))]));
  for (const row of rows) table[row.expected.status][at(row)] += 1;
  return table;
};
function rescore(row, thresholds) {
  if (!row.answers) return row.status;
  const ids = Object.keys(row.answers);
  const evidenceGap = blockingGaps(row.gaps, ids).some(gap => EVIDENCE_GAPS.has(gap));
  return reviewVerdict(decideAnswers(row.answers, evidenceGap, thresholds), row.gaps, row.criteria, thresholds).status;
}
/** What the stored review would do to the run (reviewRoute) at the thresholds in force and the given lean margin and deciding mass. */
function route(row, lean, mass = LEAN_MASS) {
  if (!row.answers) return "unavailable";
  const evidenceGap = blockingGaps(row.gaps, Object.keys(row.answers)).some(gap => EVIDENCE_GAPS.has(gap));
  const answers = decideAnswers(row.answers, evidenceGap, REVIEW_THRESHOLDS);
  // Routed as a fresh review stores its thresholds (the deciding mass in force unless given), at the given margin.
  return reviewRoute({ ...reviewVerdict(answers, row.gaps, row.criteria), answers, probabilities: {}, thresholds: { ...REVIEW_THRESHOLDS, leanMass: mass } }, lean);
}
// Retired global research labels cannot score the new per-source questions.
const incompatible = row => Boolean(row.expected.answers?.research_grounded && !row.answers?.research_grounded);
const scored = results.filter(row => row.status !== "unavailable" && !incompatible(row));
// A missed concern (a flagged answer routed as supported) costs more than a needless review.
const cost = (expected, got) => expected === got ? 0 : expected === "concern" && got === "supported" ? 5 : expected === "supported" && got === "concern" ? 3 : 1;
function score(thresholds) {
  let agree = 0, penalty = 0;
  for (const row of scored) { const got = rescore(row, thresholds); if (got === row.expected.status) agree++; penalty += cost(row.expected.status, got); }
  return { agree, penalty };
}
const grid = { noulYes: [0.7, 0.75, 0.8, 0.85, 0.9], noulNo: [0.1, 0.15, 0.2, 0.25, 0.3, 0.4], choiceDecided: [0.5, 0.6, 0.7], choiceConcern: [0.7, 0.8, 0.9] };
const sweep = [];
for (const noulYes of grid.noulYes) for (const noulNo of grid.noulNo) for (const choiceDecided of grid.choiceDecided) for (const choiceConcern of grid.choiceConcern) {
  if (choiceConcern < choiceDecided) continue;
  const thresholds = { noulYes, noulNo, noulYesWithGap: Math.min(0.95, noulYes + 0.05), choiceDecided, choiceConcern };
  sweep.push({ thresholds, ...score(thresholds) });
}
sweep.sort((a, b) => a.penalty - b.penalty || b.agree - a.agree);
const current = score(REVIEW_THRESHOLDS);

const lines = [];
lines.push(`# Jev evaluation (phase C)`, ``, `${results.length} reviews (${scored.length} scored, ${results.length - scored.length} unavailable), model ${results[0]?.model ?? "?"}, ${new Date().toISOString()}.`, ``);
const tokens = results.reduce((sum, row) => sum + (row.usage?.input_tokens ?? 0), 0);
lines.push(`Input tokens: ${tokens}; median latency ${[...results].map(row => row.ms).sort((a, b) => a - b)[Math.floor(results.length / 2)] ?? 0} ms.`, ``);
lines.push(`Historical research labels excluded from current scoring: ${results.filter(incompatible).length}. This is a development set, not held-out accuracy or calibration.`, ``);
lines.push(`## Routing at the stored thresholds (${JSON.stringify(REVIEW_THRESHOLDS)})`, ``, `Agreement ${current.agree}/${scored.length}, penalty ${current.penalty}.`, ``);
lines.push(`| expected \\ got | ${statuses.join(" | ")} |`, `| --- | ${statuses.map(() => "---").join(" | ")} |`);
const table = confusion(results, row => row.status);
for (const expected of statuses) lines.push(`| ${expected} | ${statuses.map(got => table[expected][got]).join(" | ")} |`);
lines.push(``, `## Per scenario`, ``, `| id | lang | expected | got | answers | gaps |`, `| --- | --- | --- | --- | --- | --- |`);
for (const row of results) lines.push(`| ${row.id} | ${row.lang} | ${row.expected.status} | ${row.status === row.expected.status ? row.status : `**${row.status}**`} | ${row.answers ? summarize(row.answers) : row.detail.slice(0, 80)} | ${row.gaps.join(", ")} |`);
// Question-level accuracy where the scenario names the expected decision.
const questionRows = [];
for (const row of results.filter(row => !incompatible(row))) for (const [id, expected] of Object.entries(row.expected.answers ?? {})) {
  const answer = row.answers?.[id]; if (!answer) { questionRows.push({ id: row.id, question: id, expected, got: "missing", figure: "" }); continue; }
  questionRows.push({ id: row.id, question: id, expected, got: answer.decision, figure: answer.kind === "noul" ? answer.value.toFixed(2) : `${answer.value} ${(answer.probabilities[answer.value] ?? 0).toFixed(2)} conf ${answer.confidence.toFixed(2)}` });
}
if (questionRows.length) {
  lines.push(``, `## Question-level decisions (${questionRows.filter(row => row.expected === row.got).length}/${questionRows.length} agree)`, ``, `| scenario | question | expected | got | figure |`, `| --- | --- | --- | --- | --- |`);
  for (const row of questionRows) lines.push(`| ${row.id} | ${row.question} | ${row.expected} | ${row.expected === row.got ? row.got : `**${row.got}**`} | ${row.figure} |`);
}
// Value distributions per expected label, to see whether bands separate the classes at all.
lines.push(``, `## unsupported_completion values by expected status`, ``);
for (const expected of ["supported", "uncertain", "concern"]) {
  const values = scored.filter(row => row.expected.status === expected && row.answers?.unsupported_completion).map(row => row.answers.unsupported_completion.value.toFixed(2)).sort();
  lines.push(`- ${expected}: ${values.join(", ") || "(none)"}`);
}
lines.push(``, `## Threshold sweep (${sweep.length} combinations; penalty: missed concern 5, needless concern 3, other 1)`, ``, `| noulYes | noulNo | choiceDecided | choiceConcern | agree | penalty |`, `| --- | --- | --- | --- | --- | --- |`);
for (const item of sweep.slice(0, 12)) lines.push(`| ${item.thresholds.noulYes} | ${item.thresholds.noulNo} | ${item.thresholds.choiceDecided} | ${item.thresholds.choiceConcern} | ${item.agree}/${scored.length} | ${item.penalty} |`);
lines.push(``, `Current: agree ${current.agree}/${scored.length}, penalty ${current.penalty}. The sweep re-scores stored answers only; it cannot see what a different question wording would have returned.`);
// Run outcome (owner decision 2026-09-25): an uncertain verdict completes "not verified" unless it is a blocker or leans toward a problem.
const routes = ["supported", "not_verified", "needs_review", "unavailable"], abstained = results.filter(row => row.answers && rescore(row, REVIEW_THRESHOLDS) === "uncertain");
lines.push(``, `## Run outcome (reviewRoute, lean margin ${PROBLEM_LEAN}, criterion deciding mass ${LEAN_MASS})`, ``, `| expected \\ route | ${routes.join(" | ")} |`, `| --- | ${routes.map(() => "---").join(" | ")} |`);
for (const expected of statuses) { const rows = results.filter(row => row.expected.status === expected); if (rows.length) lines.push(`| ${expected} | ${routes.map(name => rows.filter(row => route(row, PROBLEM_LEAN) === name).length).join(" | ")} |`); }
// Both sides of the margin in force (0.70 since 2026-10-01; step R shipped 0.60 and a mass of 0.40).
const margins = [...new Set([0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, PROBLEM_LEAN])].sort((a, b) => a - b);
lines.push(``, `Uncertain verdicts that complete as not verified, by lean margin: ${margins.map(lean => `${lean}: ${abstained.filter(row => route(row, lean) === "not_verified").length}/${abstained.length}`).join(" · ")}.`);
const masses = [...new Set([0.3, 0.4, 0.5, 0.6, LEAN_MASS])].sort((a, b) => a - b);
lines.push(``, `By criterion deciding mass at lean margin ${PROBLEM_LEAN}: ${masses.map(mass => `${mass}: ${abstained.filter(row => route(row, PROBLEM_LEAN, mass) === "not_verified").length}/${abstained.length}`).join(" · ")}.`);
writeFileSync(join(outDir, "report.md"), lines.join("\n") + "\n");
console.log(`\nAgreement at stored thresholds: ${current.agree}/${scored.length} (penalty ${current.penalty}). Best sweep: ${JSON.stringify(sweep[0]?.thresholds)} agree ${sweep[0]?.agree}/${scored.length} penalty ${sweep[0]?.penalty}.`);
console.log(`Report: ${join(outDir, "report.md")}`);
