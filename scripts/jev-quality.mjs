#!/usr/bin/env node
/** Production-path quality smoke: --dry (default) or --live, --out path, --max-calls 24.
 * --live uses only TYPESAFE_API_KEY or the explicit SPARK_CHAT_CONFIG_FILE.
 * It never discovers a personal profile, migrates secrets, or calls chat models/web sources.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareQualityReports, evaluateQuality, measuredUsage, qualityTransport, selectQualitySplit, validateQualityFixture } from "./jev-quality-core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.execArgv.some(flag => flag.includes("strip-types"))) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { cwd: root, stdio: "inherit", windowsHide: true });
  process.exit(result.status ?? 1);
}
const args = process.argv.slice(2), option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const live = args.includes("--live");
if (args.includes("--dry") && live) throw new Error("Choose --dry or --live.");
const fixturePath = resolve(option("--fixture", join(root, "tests/fixtures/jev-quality-2026-10-13.json")));
const split = option("--split", "all");
const fixture = selectQualitySplit(validateQualityFixture(JSON.parse(readFileSync(fixturePath, "utf8"))), split);
const out = resolve(option("--out", join(root, "tests/.tmp/jev-quality-20261013")));
const maximum = Number(option("--max-calls", "24"));
if (!Number.isInteger(maximum) || maximum < 1 || maximum > 60) throw new Error("Evaluation request cap must be 1–60.");

let key = process.env.TYPESAFE_API_KEY || "", model = process.env.TYPESAFE_MODEL || "jev-1.13.0";
const base = (process.env.TYPESAFE_BASE_URL || "https://api.typesafe.ai/v1").replace(/\/$/, "");
// Explicit selected plaintext config is supported like jev-eval.mjs; encrypted markers are never credentials.
if (live && !key && process.env.SPARK_CHAT_CONFIG_FILE && existsSync(process.env.SPARK_CHAT_CONFIG_FILE)) {
  const lines = readFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "utf8").split(/\r?\n/);
  const read = name => lines.find(line => line.startsWith(`${name}=`))?.slice(name.length + 1).trim().replace(/^["']|["']$/g, "") || "";
  key = read("TYPESAFE_API_KEY"); model = read("TYPESAFE_MODEL") || model;
}
if (live && (!key || key.startsWith("saved-encrypted:"))) { console.error("Live quality evaluation needs a process-only TYPESAFE_API_KEY or an explicitly selected plaintext config; an encrypted marker is not a credential."); process.exit(2); }
const originalFetch = globalThis.fetch, temporary = mkdtempSync(join(tmpdir(), "spark-jev-quality-"));
const plumbing = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|NODE_EXTRA_CA_CERTS)$/i.test(name)));
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, plumbing, { HOME: temporary, USERPROFILE: temporary, APPDATA: temporary, LOCALAPPDATA: temporary,
  SPARK_CHAT_DB: ":memory:", SPARK_LOG_DIR: "", SPARK_CHAT_PROFILE: temporary, SPARK_CHAT_CONFIG_FILE: join(temporary, "config.env"),
  SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", SPARK_AGENT_HOME: join(temporary, "agent"), AGENT_WORKSPACE: temporary,
  OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "eval", LLM_EVAL_URL: "http://127.0.0.1:9/v1", LLM_EVAL_TYPE: "openai", LLM_EVAL_LABEL: "Evaluation", LLM_MODEL: "eval-model",
  TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: live ? key : "evaluation-fixture-key", TYPESAFE_MODEL: model, TYPESAFE_BASE_URL: base });
key = "";
let current = null, stage = null, db;
const { jevAnswers, buildReviewScenario } = await import("../tests/helpers.mjs");
const mock = async (_input, init) => {
  const request = JSON.parse(init.body), values = {};
  if (stage === "routing") {
    const expected = current.expected;
    values.task_route = expected === "abstained" ? "unclear" : expected === "stay" ? "stay" : current.codingHistory ? "continue_code" : request.state.bots.find(bot => bot.name === ({ "coding:coder": "Mia", "specialist:research": "Einstein", "specialist:news": "Elon", "specialist:fixer": "Fixer" }[expected]))?.[expected.startsWith("coding:") ? "code_option" : "job_option"];
    if (!values.task_route) throw new Error("Evaluation roster has no expected production route.");
  } else if (stage === "suggestions") {
    for (const [id, q] of Object.entries(request.questions)) {
      values[id] = q.type === "noul" ? request.state.candidates.find(c => c.id === id)?.name === current.expected ? .95 : .05
        : id === "skill" ? request.state.finalists.find(c => c.name === current.expected)?.id ?? "none" : "none";
    }
  } else if (stage === "content") {
    for (const id of Object.keys(request.questions)) values[id] = current.expected === "concern" ? .95 : .05;
  } else {
    for (const id of Object.keys(request.questions)) {
      if (id.startsWith("source_claim_")) values[id] = current.expected;
      if (id.startsWith("steers_") || id === "presents_as_current") values[id] = .01;
    }
  }
  return Response.json(jevAnswers(request, values, "mock-not-model-quality"));
};
const observer = qualityTransport({ fetchImpl: live ? originalFetch : mock, endpoint: `${base}/systemone`, maxCalls: maximum, getCaseId: () => current.id });
globalThis.fetch = observer.fetch;
try {
  db = await import("../lib/storage/db.ts");
  const { beginRun } = await import("../lib/agent/runs.ts"), { automaticTaskRoute } = await import("../lib/team/taskRouting.ts"), { reviewAnswer } = await import("../lib/review/typesafe.ts");
  const { suggestSkills, inspectExternalContent } = await import("../lib/review/jevAssistance.ts"), { addSkill } = await import("../lib/tools/skills.ts");
  const { pinCodingConfig, prepareCodingConfig } = await import("../lib/team/codingOrchestrationState.ts"), { automaticCodingConfig } = await import("../lib/team/codingRouting.ts");
  const prepareHistory = async (conv, scenario, workspace) => {
    const entry = beginRun(conv.id, workspace, "eval", "eval-model", undefined, { botId: "spark" });
    pinCodingConfig(entry.run.id, prepareCodingConfig(automaticCodingConfig({ botId: scenario.botId, conversationId: conv.id, message: scenario.request }, "coder")));
    db.finishRun(entry.run.id, "completed"); entry.dispose();
  };
  const result = await evaluateQuality(fixture, { db, beginRun, automaticTaskRoute, reviewAnswer, buildReviewScenario, workspace: temporary,
    prepareHistory, suggestSkills, inspectExternalContent, addSkill,
    setCase: (scenario, kind) => { current = scenario; stage = kind; }, budgetLimited: id => observer.blockedCases.has(id) });
  const report = { schema: fixture.schema, created: new Date().toISOString(), mode: live ? "live" : "mock-preflight-not-model-quality", modelRequested: model,
    fixture: relative(root, fixturePath), split, maxCalls: maximum, expectedMaximumRequestsWithoutRetries: fixture.routing.length + fixture.sources.length + 2 * (fixture.suggestions?.length ?? 0) + (fixture.content?.length ?? 0),
    fixtureSha256: createHash("sha256").update(readFileSync(fixturePath)).digest("hex"),
    sourceHashes: Object.fromEntries(["lib/team/taskRouting.ts", "lib/review/typesafe.ts", "lib/review/jevAssistance.ts", "lib/review/jevDecisionPolicy.ts", "lib/review/reviewPresentation.ts", "lib/review/researchChecks.ts", "lib/review/reviewEvidence.ts"].map(file => [file, createHash("sha256").update(readFileSync(join(root, file))).digest("hex")])),
    scope: fixture.scope, ...result, calls: observer.calls, usage: measuredUsage(observer.calls) };
  if (option("--baseline", "")) report.comparison = compareQualityReports(JSON.parse(readFileSync(resolve(option("--baseline", "")), "utf8")), report);
  mkdirSync(out, { recursive: true }); writeFileSync(join(out, "results.json"), JSON.stringify(report, null, 2) + "\n");
  const lines = ["# Jev quality smoke", "", `Mode: ${report.mode}. ${fixture.scope}`, "", `Requests: ${report.usage.requests}/${maximum}; usage reported by ${report.usage.withReportedUsage} requests; known input/output tokens: ${report.usage.knownInputTokens}/${report.usage.knownOutputTokens}.`, report.usage.costNote, "",
    "Separate routing and citation metrics; abstentions, unavailable service, missing evidence and preparation mismatches are not correct negative answers.", ""];
  for (const kind of ["routing", "sources", "suggestions", "content"]) {
    const latency = report.summary.latency[kind];
    lines.push(`## ${kind}`, "", `Observed case latency, including local preparation and any retries: median ${latency.medianMs} ms; p95 ${latency.p95Ms} ms; max ${latency.maxMs} ms.`, "", "| Language | Cases | Decided | Correct decided | Abstained | Unavailable | Evidence missing | Preparation mismatch | Budget limited |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const lang of Object.keys(report.summary[kind])) { const s = report.summary[kind][lang]; lines.push(`| ${lang} | ${s.total} | ${s.decided} | ${s.correct} | ${s.abstained} | ${s.unavailable} | ${s.evidenceMissing} | ${s.preparationMismatch} | ${s.budgetLimited} |`); }
    const s = report.summary[kind].all;
    lines.push("", `Expected abstentions handled: ${s.correctAbstentions}/${s.expectedAbstentions}; expected missing evidence handled: ${s.correctMissingEvidence}/${s.expectedMissingEvidence}.`, "", "| Case | Expected | Actual | ms |", "| --- | --- | --- | --- |");
    for (const row of report[kind]) lines.push(`| ${row.id} | ${row.expected} | ${row.actual} | ${row.ms} |`);
    lines.push("");
  }
  lines.push("No threshold sweep or product policy changes. Labels were authored before calls; prompts and expected outcomes are independent of older tuning fixtures. Small balanced examples cannot establish general accuracy or confidence calibration. Synthetic source passages test evidence interpretation, not live web retrieval or world truth.");
  writeFileSync(join(out, "report.md"), lines.join("\n") + "\n");
  console.log(`${report.mode}: ${report.usage.requests} requests, ${report.usage.withReportedUsage} with reported usage. Report: ${join(out, "report.md")}`);
  if (result.sources.some(row => row.actual === "preparation_mismatch") || (!live && ["routing", "sources", "suggestions", "content"].some(kind => result[kind].some(row => row.actual !== row.expected)))) process.exitCode = 1;
} finally {
  globalThis.fetch = originalFetch; db?.closeDb();
  const rel = relative(resolve(tmpdir()), resolve(temporary));
  if (!rel.startsWith("..") && !rel.includes(":")) { try { rmSync(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { console.warn("An isolated evaluation directory remains for later cleanup."); } }
}
