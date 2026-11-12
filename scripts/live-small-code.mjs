// Opt-in genuine local model task. Supplied inputs/checks are immutable fixtures;
// only the model writes the implementation. No installed profile or cloud calls.
//   node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/live-small-code.mjs --run
//     [--ctx=32768] [--max-tokens=4096] [--followup | --followup-cs]
// --followup asks a second question in the same conversation (--followup-cs asks
// it in Czech, and the answer must stay Czech). The app log goes to the temp
// folder, and its per-round speed summary is printed at the end.
import assert from "node:assert/strict";
import { input, checker, prompt } from "./live-code-fixture.mjs";
import { speedSummary } from "./speed-summary.mjs";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
const flag = (name, fallback, min, max) => {
  const hit = process.argv.find(arg => arg.startsWith(`--${name}=`)), value = hit ? Number(hit.slice(name.length + 3)) : fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`--${name} must be an integer from ${min} to ${max}.`);
  return value;
};
const CTX = flag("ctx", 32768, 4096, 1000000), MAX_TOKENS = flag("max-tokens", 4096, 128, 65536);
const FOLLOWUP_CS = process.argv.includes("--followup-cs"), FOLLOWUP = FOLLOWUP_CS || process.argv.includes("--followup");
// Answerable from the first run's work; the expected facts are blue and 1098.
const FOLLOWUP_PROMPT = FOLLOWUP_CS
  ? "Díky. Který sku v orders.json má podle tvé funkce summarize() nejvyšší tržbu a kolik je totalCents? Odpověz jednou krátkou větou."
  : "Thanks. According to your summarize(), which sku in orders.json has the highest revenue, and what is totalCents? Answer in one short sentence.";
if (!process.argv.includes("--run")) { console.log("Prepared only; coordinate local runtime use before --run."); process.exit(0); }
const workspace = mkdtempSync(join(resolve("tests/.tmp"), "live-small-code-"));
const logFile = join(workspace, "logs", "spark-chat.log");
const endpoint = (process.env.SPARK_SMOKE_ENDPOINT || "http://127.0.0.1:18345/v1").replace(/\/$/, "");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname));
Object.assign(process.env, { SPARK_CHAT_DB: join(workspace, "smoke.db"), SPARK_CHAT_CONFIG_FILE: join(workspace, "config.env"),
  SPARK_AGENT_HOME: join(workspace, "agent"), AGENT_WORKSPACE: workspace, SPARK_LOG_DIR: join(workspace, "logs"), LLM_ENDPOINTS: "live", LLM_LIVE_URL: endpoint,
  LLM_LIVE_TYPE: "openai", LLM_LIVE_LABEL: "Actual local coding", LLM_LIVE_KEY: "", LLM_CONTEXT_TOKENS: String(CTX), LLM_MAX_TOKENS: String(MAX_TOKENS),
  LLM_MAX_ROUNDS: "12", AGENT_MAX_RUN_SECONDS: "360", AGENT_AUTO_LEARN: "false", LLM_ENABLE_THINKING: "false",
  OLLAMA_LAN_DISCOVERY: "false", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", TYPESAFE_ENABLED: "false",
  TYPESAFE_API_KEY: "", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "" });
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Only the local model is permitted in this check.");
  return actualFetch(input, init);
};
const models = await (await fetch(`${endpoint}/models`, { signal: AbortSignal.timeout(5000) })).json();
const model = models.data?.[0]?.id; assert.ok(model); process.env.LLM_MODEL = model;
writeFileSync(join(workspace, "orders.json"), JSON.stringify(input, null, 2));
writeFileSync(join(workspace, "verify.mjs"), checker);
const hash = value => createHash("sha256").update(value).digest("hex");
const before = Object.fromEntries(["orders.json", "verify.mjs"].map(name => [name, hash(readFileSync(join(workspace, name)))]));
const { addMessage, closeDb, createConversation, getAgentState, getRun, listMessages, saveContract, savePlan, saveVerification } = await import("../lib/storage/db.ts");
const { beginRun, stopRun } = await import("../lib/agent/runs.ts");
const { executeRun } = await import("../lib/agent/execution.ts");
const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
const { verificationIsCurrent } = await import("../lib/review/artifactVerification.ts");
saveHarnessSettings({ ...harnessSettings(), contextTokens: CTX, maxOutputTokens: MAX_TOKENS, maxRounds: 12, maxRunSeconds: 360,
  typeSafeEnabled: false, reducerEndpoint: "", reducerModel: "", approvalMode: "auto" });
const conversation = createConversation("Actual local bounded coding task"), entry = beginRun(conversation.id, workspace, "live", model, 360);
addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
const contract = { objective: "Implement the requested pure order summary", scope: ["summarize.mjs"], constraints: ["Do not modify input or independent checks"],
  acceptance: ["All eight supplied assertions pass"], checks: [{ kind: "command", target: "node verify.mjs", description: "Original independent assertions", expected: '"passed":true' }],
  decisions: [], risks: [], proposedBy: "user", runId: entry.run.id };
saveContract(conversation.id, contract);
const events = [], started = Date.now();
const observe = run => event => {
  if (["stage", "error", "context", "stats"].includes(event.type)) events.push({ run, ...event });
  if (event.type === "stage" && ["done", "error"].includes(event.state)) console.log(JSON.stringify({ run, stage: event.label, state: event.state, detail: event.detail?.slice(0, 150) }));
};
let report = { workspace, model, ctx: CTX, maxTokens: MAX_TOKENS, conversationId: conversation.id, runId: entry.run.id, localOnly: true };
let followup;
console.log(JSON.stringify(report));
try {
  await executeRun(entry, observe(1), { maxRounds: 12 });
  const run = getRun(entry.run.id), state = getAgentState(conversation.id);
  report = { ...report, status: run.status, reason: run.error, stats: JSON.parse(run.stats || "null"),
    fixturesUnchanged: Object.entries(before).every(([name, digest]) => hash(readFileSync(join(workspace, name))) === digest),
    originalContractUnchanged: JSON.stringify(state.contract) === JSON.stringify(contract), verification: state.verification,
    tools: listMessages(conversation.id).filter(row => row.role === "tool").map(row => ({ name: row.name, state: row.state, detail: row.detail })) };
  assert.equal(run.status, "completed"); assert.ok(report.fixturesUnchanged && report.originalContractUnchanged);
  assert.ok(verificationIsCurrent(conversation.id, workspace));
  if (FOLLOWUP) {
    // As the chat route does for a new message: a fresh task, same conversation.
    saveContract(conversation.id, null); savePlan(conversation.id, []); saveVerification(conversation.id, null);
    followup = beginRun(conversation.id, workspace, "live", model, 360);
    addMessage(conversation.id, "user", FOLLOWUP_PROMPT, { runId: followup.run.id });
    const followStarted = Date.now(), { answer } = await executeRun(followup, observe(2), { maxRounds: 12 });
    const second = getRun(followup.run.id);
    report.followup = { runId: followup.run.id, language: FOLLOWUP_CS ? "cs" : "en", status: second.status, reason: second.error, stats: JSON.parse(second.stats || "null"),
      elapsedSeconds: Math.round((Date.now() - followStarted) / 1000), answer: answer.slice(0, 400),
      mentionsTotal: /1[\s .,]?098/.test(answer), czech: /[ěščřžýůťďň]/i.test(answer) };
    assert.equal(second.status, "completed"); assert.ok(answer.trim(), "The follow-up has no answer.");
    if (FOLLOWUP_CS) assert.ok(report.followup.czech, "The Czech follow-up was not answered in Czech.");
  }
  report.passed = true;
} catch (error) { report.passed = false; report.failure = error.message; process.exitCode = 1; }
finally {
  for (const item of [entry, followup]) if (item && getRun(item.run.id)?.status === "running") stopRun(item.run.id);
  report.elapsedSeconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(workspace, "proof.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(workspace, "events.json"), JSON.stringify(events, null, 2));
  console.log(JSON.stringify({ ...report, verification: report.verification ? { passed: report.verification.passed, checks: report.verification.results.length } : null }));
  closeDb();
  if (existsSync(logFile)) console.log(speedSummary(readFileSync(logFile, "utf8")).join("\n"));
}
