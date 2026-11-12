// Explicit, local-only rehearsal against a COPY of the recorded failed task.
// Never edits the original failure, checker, history or installed profile.
import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
if (!process.argv.includes("--run")) { console.log("Prepared only. Use --run after coordinating exclusive use of the local runtime."); process.exit(0); }
const source = resolve("tests/.tmp/live-compaction-J0d3tv"), base = resolve("tests/.tmp");
const workspace = mkdtempSync(join(base, "live-recovery-"));
const conversationId = "mubox3rrasdjq5", endpoint = (process.env.SPARK_SMOKE_ENDPOINT || "http://127.0.0.1:18345/v1").replace(/\/$/, "");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname));
const hash = value => createHash("sha256").update(value).digest("hex");
const protectedNames = ["smoke.db", "visualizer.html", "verify-visualizer.mjs"];
const originalHashes = Object.fromEntries(protectedNames.map(name => [name, hash(readFileSync(join(source, name)))]));
assert.equal(existsSync(join(source, "smoke.db-wal")) ? readFileSync(join(source, "smoke.db-wal")).length : 0, 0, "Checkpoint the source before copying; never copy an active WAL database.");
for (const entry of readdirSync(source, { withFileTypes: true })) {
  if (entry.isFile() && !/\.db-(wal|shm)$/.test(entry.name)) copyFileSync(join(source, entry.name), join(workspace, entry.name));
  if (entry.isDirectory() && entry.name === "agent") cpSync(join(source, entry.name), join(workspace, entry.name), { recursive: true, dereference: false });
}
Object.assign(process.env, { SPARK_CHAT_DB: join(workspace, "smoke.db"), AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(workspace, "agent"),
  SPARK_CHAT_CONFIG_FILE: join(workspace, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_ENDPOINTS: "live",
  LLM_LIVE_URL: endpoint, LLM_LIVE_TYPE: "openai", LLM_LIVE_LABEL: "Actual local recovery", LLM_LIVE_KEY: "", LLM_CONTEXT_TOKENS: "32768",
  LLM_MAX_TOKENS: "8192", LLM_MAX_ROUNDS: "24", AGENT_MAX_RUN_SECONDS: "600", AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  TYPESAFE_ENABLED: "false", TYPESAFE_API_KEY: "", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", LLM_ENABLE_THINKING: "false" });
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("The live recovery check permits loopback requests only.");
  return actualFetch(input, init);
};
const models = await (await fetch(`${endpoint}/models`, { signal: AbortSignal.timeout(5000) })).json();
const model = models.data?.[0]?.id; assert.ok(model); process.env.LLM_MODEL = model;
const { addMessage, closeDb, getRun, listMessages, listObservations, getAgentState, saveVerification } = await import("../lib/storage/db.ts");
const { beginRun, stopRun } = await import("../lib/agent/runs.ts");
const { executeRun } = await import("../lib/agent/execution.ts");
const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
const { taskContext } = await import("../lib/team/taskCoordinator.ts");
saveHarnessSettings({ ...harnessSettings(), contextTokens: 32768, maxOutputTokens: 8192, maxRounds: 24, maxRunSeconds: 600, typeSafeEnabled: false, reducerEndpoint: "", reducerModel: "", approvalMode: "auto" });
const beforeMessages = listMessages(conversationId), originalContract = JSON.stringify(getAgentState(conversationId).contract);
assert.ok(beforeMessages.length > 20, "Use the original real failure transcript.");
saveVerification(conversationId, null);
const entry = beginRun(conversationId, workspace, "live", model, 600);
addMessage(conversationId, "user", "Continue the original visualizer task using its saved context, existing file and original acceptance criteria. Independent checking of the current file found invalid inline demo-samples JSON: a historical argument preview (including its omission marker) was copied into the actual file. Repair the real file using read_file and obs_recall as needed; historical placeholders are not source code. Use edit_file/write_file for changes, as originally required. Do not modify verify-visualizer.mjs or weaken the contract. Run the six original checks as separate actual run_command calls: node verify-visualizer.mjs --batch 0, then --batch 1, --batch 2, --batch 3, --batch 4 and --batch 5. Repair actual failures, run the quiet node verify-visualizer.mjs check, then verify_task. Keep existing requirements, with no expanded scope. Finish the original task; do not claim completion without passing evidence.", { runId: entry.run.id });
const events = [], started = Date.now();
let report = { workspace, source, conversationId, runId: entry.run.id, model, localOnly: true, originalMessageCount: beforeMessages.length };
const timer = setInterval(() => console.log(JSON.stringify({ elapsedSeconds: Math.round((Date.now() - started) / 1000), stage: events.findLast(event => event.type === "stage")?.label })), 15000);
console.log(JSON.stringify({ started: true, workspace, runId: entry.run.id, model }));
try {
  await executeRun(entry, event => {
    if (["stage", "context", "error", "stats"].includes(event.type)) events.push(event);
    if (event.type === "stage" && ["done", "error", "warning"].includes(event.state)) console.log(JSON.stringify({ stage: event.label, state: event.state, detail: event.detail?.slice(0, 160) }));
  }, { resume: true, maxRounds: 24 });
  const run = getRun(entry.run.id), messages = listMessages(conversationId), state = getAgentState(conversationId);
  const calls = messages.flatMap(row => row.tool_calls ? JSON.parse(row.tool_calls) : []), archives = listObservations(conversationId).filter(row => row.tool === "historical_tool_arguments");
  report = { ...report, runStatus: run.status, error: run.error, stats: JSON.parse(run.stats || "null"), task: taskContext(run.id),
    originalHistoryUnchanged: beforeMessages.every(row => { const current = messages.find(item => item.id === row.id); return current?.content === row.content && current?.tool_calls === row.tool_calls; }),
    originalContractUnchanged: originalContract === JSON.stringify(state.contract), checkerUnchanged: originalHashes["verify-visualizer.mjs"] === hash(readFileSync(join(workspace, "verify-visualizer.mjs"))),
    sourceUnchanged: protectedNames.every(name => originalHashes[name] === hash(readFileSync(join(source, name)))),
    archivedArgumentsExact: archives.every(row => { const saved = JSON.parse(row.content); return calls.find(call => call.id === saved.tool_call_id)?.function.arguments === saved.arguments; }),
    verification: state.verification, tools: messages.filter(row => row.run_id === entry.run.id && row.role === "tool").map(row => ({ name: row.name, state: row.state, detail: row.detail })),
    htmlChanged: originalHashes["visualizer.html"] !== hash(readFileSync(join(workspace, "visualizer.html"))) };
  assert.ok(report.originalHistoryUnchanged && report.originalContractUnchanged && report.checkerUnchanged && report.sourceUnchanged && report.archivedArgumentsExact);
  assert.equal(run.status, "completed", run.error || "The real model did not complete the original task");
  assert.equal(state.verification?.passed, true); report.passed = true;
} catch (error) { report.passed = false; report.failure = error.message; process.exitCode = 1; }
finally {
  clearInterval(timer); if (getRun(entry.run.id)?.status === "running") stopRun(entry.run.id);
  report.elapsedSeconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(workspace, "recovery-report.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(workspace, "recovery-events.json"), JSON.stringify(events, null, 2));
  console.log(JSON.stringify({ ...report, verification: report.verification ? { passed: report.verification.passed, checks: report.verification.results.length } : null, task: report.task ? { taskId: report.task.taskId, roundsUsed: report.task.roundsUsed } : null }, null, 2));
  closeDb();
}
