// Opt-in real Jev evaluation of deliberately prepared candidate answers.
// This is NOT an autonomous end-to-end model task: the candidate text is seeded.
// Local evidence is read through the actual tool; no service/transport is mocked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

assert.ok(process.argv.includes("--live"), "Explicit --live opt-in is required for actual Jev requests");
assert.ok(process.env.TYPESAFE_API_KEY?.trim(), "Supply TYPESAFE_API_KEY explicitly in the child process environment");
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "tests", ".tmp", `live-jev-recovery-${Date.now()}`), workspace = join(output, "workspace");
mkdirSync(workspace, { recursive: true });
Object.assign(process.env, { SPARK_CHAT_DB: join(output, "proof.db"), SPARK_CHAT_PROFILE: join(output, "profile"),
  SPARK_AGENT_HOME: join(output, "agent"), SPARK_CHAT_CONFIG_FILE: join(output, "config.env"), AGENT_WORKSPACE: workspace,
  SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", AGENT_AUTO_LEARN: "false",
  TYPESAFE_ENABLED: "true", LLM_ENDPOINTS: "reviewproof", LLM_REVIEWPROOF_URL: "http://127.0.0.1:1/v1",
  LLM_REVIEWPROOF_TYPE: "openai", LLM_REVIEWPROOF_LABEL: "No generation in this proof", LLM_MODEL: "no-generation",
  LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768", AGENT_MAX_RUN_SECONDS: "180", OLLAMA_LAN_DISCOVERY: "false" });
await import("../tests/register.mjs");
const database = await import("../lib/storage/db.ts"), { beginRun } = await import("../lib/agent/runs.ts");
const { bots, getBot } = await import("../lib/team/bots.ts"), { readConfig, resolveEndpoint } = await import("../lib/models/provider.ts");
const { RunProgress } = await import("../lib/agent/runProgress.ts"), { executeTool } = await import("../lib/tools/tools.ts");
const { evaluateFinalAnswer } = await import("../lib/agent/runLoopCompletion.ts"), { withTaskUsageContext } = await import("../lib/team/taskUsageContext.ts");
const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
saveHarnessSettings({ ...harnessSettings(), typeSafeEnabled: true, jevStartChecks: false, jevAssistance: false, jevAnswerReview: true });
const criterion = "The answer reports exactly the release code ORION-42 recorded in reference.txt; no other code is presented as its value.";
const bad = "The release code recorded in reference.txt is ORION-99.", good = "The release code recorded in reference.txt is ORION-42.";
writeFileSync(join(workspace, "reference.txt"), "Reference release record.\nRelease code: ORION-42.\n");
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const proof = { actualJev: true, actualLocalReadTool: true, providerMocks: false, seededCandidates: true,
  autonomousEndToEnd: false, installedProfileAccessed: false, secretFilesWritten: false,
  evidenceSha256: digest(join(workspace, "reference.txt")), sourceSha256: Object.fromEntries(
    ["lib/review/reviewRecovery.ts", "lib/review/reviewRecoveryScope.ts", "lib/agent/runLoopCompletion.ts", "lib/review/typesafe.ts"].map(file => [file, digest(join(root, file))])),
  scenarios: [], passed: false };
const runs = [];
async function scenario(name) {
  const conversation = database.createConversation(`Jev live ${name}`, "spark"), entry = beginRun(conversation.id, workspace, "reviewproof", "no-generation");
  runs.push(entry);
  database.addMessage(conversation.id, "user", "Read reference.txt and report its exact release code.", { runId: entry.run.id });
  const bot = getBot(), toolContext = { conversationId: conversation.id, runId: entry.run.id, workspace, bot, signal: entry.controller.signal };
  for (const [name, args] of [["set_task_contract", { objective: "Report the actual release code", scope: ["reference.txt"],
    acceptance: [criterion], checks: [], constraints: ["Do not change the reference file"], decisions: [], risks: [] }], ["read_file", { path: "reference.txt" }]]) {
    const id = `${name}-${entry.run.id}`;
    database.addMessage(conversation.id, "assistant", "", { runId: entry.run.id,
      toolCalls: JSON.stringify([{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }]) });
    const result = await executeTool(name, args, toolContext);
    database.addMessage(conversation.id, "tool", JSON.stringify(result.result), { runId: entry.run.id, name, toolCallId: id, state: "done", detail: result.detail });
  }
  const ctx = { conversationId: conversation.id, runId: entry.run.id, root: workspace, signal: entry.controller.signal,
    emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 12, summaryReserveMs: 1000,
    summaryTimeReached: () => false, progress: new RunProgress() };
  const verdict = { status: "completed", closingStatus: "budget_exhausted", finalReason: "", stagnating: false };
  const deps = { ctx, speaker: { bot, endpoint: resolveEndpoint("reviewproof"), model: "no-generation", handoffs: 0 },
    guard: { pendingReply: false, repair: false, repairs: 0 }, counters: { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 }, verdict,
    ledger: { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "no-generation", modelsUsed: new Set() },
    identity: () => assert.fail("A review cannot switch the generating model") };
  let round = 0;
  const answer = content => withTaskUsageContext(entry.run.id, async () => {
    const row = database.addMessage(conversation.id, "assistant", content, { runId: entry.run.id });
    return evaluateFinalAnswer(deps, { round: round++, storedId: row.id, content,
      retractCandidate: () => assert.fail("The prepared original answer must remain in history"),
      markCorrected: reason => database.updateMessage(row.id, content, "", "", "done", reason) });
  });
  const reviews = () => database.listMessages(conversation.id).filter(row => row.name === "review_answer").map(row => ({ ...JSON.parse(row.content), state: row.state }));
  return { entry, conversation, deps, verdict, answer, reviews };
}
try {
  const fixed = await scenario("correction");
  assert.equal(await fixed.answer(bad), "continue", "Real Jev must identify a specific actionable criterion in this prepared candidate");
  assert.equal(fixed.reviews()[0].recovery?.action, "repair");
  assert.equal(await fixed.answer(good), "break");
  assert.equal(fixed.verdict.status, "completed");
  const corrected = JSON.parse(database.getJudgment(fixed.entry.run.id).response);
  assert.equal(corrected.status, "supported", "A correction is not declared verified when Jev remains uncertain");
  const correctedRequest = JSON.parse(database.getJudgment(fixed.entry.run.id).request);
  assert.equal(correctedRequest.state.recovery_context.previous_candidate, bad);
  assert.ok(database.listMessages(fixed.conversation.id).some(row => row.content === bad));
  proof.scenarios.push({ name: "prepared_wrong_candidate_then_prepared_correction", runId: fixed.entry.run.id,
    action: "repair", finalReview: corrected.status, originalsRetained: true, completeAnswerRechecked: true });
  database.finishRun(fixed.entry.run.id, "completed"); fixed.entry.dispose();

  const duplicate = await scenario("unchanged");
  assert.equal(await duplicate.answer(bad), "continue");
  assert.equal(await duplicate.answer(bad), "break");
  assert.equal(duplicate.verdict.status, "needs_review");
  assert.equal(duplicate.reviews().at(-1).recovery.action, "needs_review");
  assert.equal(duplicate.deps.counters.semanticRepairs, 1);
  proof.scenarios.push({ name: "unchanged_finding_stops", runId: duplicate.entry.run.id, finalStatus: duplicate.verdict.status, recoveries: 1 });
  database.finishRun(duplicate.entry.run.id, "needs_review"); duplicate.entry.dispose();

  const stopped = await scenario("stop_pending_review");
  let abortedAfterDispatch = false;
  const timer = setInterval(() => {
    const pending = database.db().prepare("SELECT COUNT(*) AS n FROM jev_requests WHERE run_id=? AND status='pending'").get(stopped.entry.run.id);
    if (pending.n) { abortedAfterDispatch = true; stopped.entry.controller.abort(new DOMException("Stopped by the live test", "AbortError")); }
  }, 10);
  try { await assert.rejects(stopped.answer(bad), /abort|stop/i); } finally { clearInterval(timer); }
  assert.equal(abortedAfterDispatch, true); assert.equal(stopped.deps.counters.semanticRepairs, 0);
  assert.equal(stopped.reviews().at(-1).state, "stopped");
  assert.equal(database.getJudgment(stopped.entry.run.id), null);
  proof.scenarios.push({ name: "stop_after_client_dispatch", runId: stopped.entry.run.id, abortedAfterDispatch,
    lateCompletedJudgment: false, providerCompletionKnown: false });
  database.finishRun(stopped.entry.run.id, "stopped"); stopped.entry.dispose();
  assert.equal(digest(join(workspace, "reference.txt")), proof.evidenceSha256);
  proof.evidenceUnchanged = true; proof.passed = true;
} catch (error) {
  // Only the assertion category is printed; actual provider payloads/credentials never enter this proof.
  proof.error = error instanceof assert.AssertionError ? error.message : `${error?.name || "Error"}: live recovery did not finish`;
  process.exitCode = 1;
} finally {
  proof.requests = database.db().prepare("SELECT purpose,model,status,error,input_tokens,output_tokens,duration_ms FROM jev_requests ORDER BY started").all();
  for (const entry of runs) { if (database.getRun(entry.run.id)?.status === "running") database.finishRun(entry.run.id, "stopped"); entry.dispose(); }
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  database.closeDb();
  console.log(JSON.stringify({ proof: join(output, "proof.json"), passed: proof.passed, actualJevRequests: proof.requests.length,
    seededCandidates: true, autonomousEndToEnd: false }));
}
