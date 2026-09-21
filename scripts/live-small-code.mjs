// Opt-in genuine local model task. Supplied inputs/checks are immutable fixtures;
// only the model writes the implementation. No installed profile or cloud calls.
import assert from "node:assert/strict";
import { input, checker, prompt } from "./live-code-fixture.mjs";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
if (!process.argv.includes("--run")) { console.log("Prepared only; coordinate local runtime use before --run."); process.exit(0); }
const workspace = mkdtempSync(join(resolve("tests/.tmp"), "live-small-code-"));
const endpoint = (process.env.SPARK_SMOKE_ENDPOINT || "http://127.0.0.1:18345/v1").replace(/\/$/, "");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname));
Object.assign(process.env, { SPARK_CHAT_DB: join(workspace, "smoke.db"), SPARK_CHAT_CONFIG_FILE: join(workspace, "config.env"),
  SPARK_AGENT_HOME: join(workspace, "agent"), AGENT_WORKSPACE: workspace, LLM_ENDPOINTS: "live", LLM_LIVE_URL: endpoint,
  LLM_LIVE_TYPE: "openai", LLM_LIVE_LABEL: "Actual local coding", LLM_LIVE_KEY: "", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096",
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
const { addMessage, closeDb, createConversation, getAgentState, getRun, listMessages, saveContract } = await import("../lib/db.ts");
const { beginRun, stopRun } = await import("../lib/runs.ts");
const { executeRun } = await import("../lib/execution.ts");
const { harnessSettings, saveHarnessSettings } = await import("../lib/harnessSettings.ts");
const { verificationIsCurrent } = await import("../lib/artifactVerification.ts");
saveHarnessSettings({ ...harnessSettings(), contextTokens: 32768, maxOutputTokens: 4096, maxRounds: 12, maxRunSeconds: 360,
  typeSafeEnabled: false, reducerEndpoint: "", reducerModel: "", approvalMode: "auto" });
const conversation = createConversation("Actual local bounded coding task"), entry = beginRun(conversation.id, workspace, "live", model, 360);
addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
const contract = { objective: "Implement the requested pure order summary", scope: ["summarize.mjs"], constraints: ["Do not modify input or independent checks"],
  acceptance: ["All eight supplied assertions pass"], checks: [{ kind: "command", target: "node verify.mjs", description: "Original independent assertions", expected: '"passed":true' }],
  decisions: [], risks: [], proposedBy: "user", runId: entry.run.id };
saveContract(conversation.id, contract);
const events = [], started = Date.now();
let report = { workspace, model, conversationId: conversation.id, runId: entry.run.id, localOnly: true };
console.log(JSON.stringify(report));
try {
  await executeRun(entry, event => {
    if (["stage", "error", "context", "stats"].includes(event.type)) events.push(event);
    if (event.type === "stage" && ["done", "error"].includes(event.state)) console.log(JSON.stringify({ stage: event.label, state: event.state, detail: event.detail?.slice(0, 150) }));
  }, { maxRounds: 12 });
  const run = getRun(entry.run.id), state = getAgentState(conversation.id);
  report = { ...report, status: run.status, reason: run.error, stats: JSON.parse(run.stats || "null"),
    fixturesUnchanged: Object.entries(before).every(([name, digest]) => hash(readFileSync(join(workspace, name))) === digest),
    originalContractUnchanged: JSON.stringify(state.contract) === JSON.stringify(contract), verification: state.verification,
    tools: listMessages(conversation.id).filter(row => row.role === "tool").map(row => ({ name: row.name, state: row.state, detail: row.detail })) };
  assert.equal(run.status, "completed"); assert.ok(report.fixturesUnchanged && report.originalContractUnchanged);
  assert.ok(verificationIsCurrent(conversation.id, workspace)); report.passed = true;
} catch (error) { report.passed = false; report.failure = error.message; process.exitCode = 1; }
finally {
  if (getRun(entry.run.id)?.status === "running") stopRun(entry.run.id);
  report.elapsedSeconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(workspace, "proof.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(workspace, "events.json"), JSON.stringify(events, null, 2));
  console.log(JSON.stringify({ ...report, verification: report.verification ? { passed: report.verification.passed, checks: report.verification.results.length } : null }));
  closeDb();
}
