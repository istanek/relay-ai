// Runs one Terminal-Bench task through Relay's agent loop, without a window, inside the task's container.
// Started by relay_terminal_bench.py (Harbor's installed agent) from the bundle that build-agent-bundle.mjs makes:
//   node --experimental-strip-types --no-warnings --import <bundle>/tests/register.mjs relay-agent.mjs \
//     --instruction-file <file> --workspace <folder> --out <folder>
// The model comes from the environment the agent class sets: LLM_BENCH_URL, LLM_BENCH_TYPE, LLM_MODEL, LLM_BENCH_KEY.
// The run is the app's own: beginRun / executeRun, the database (in memory), the tools, the checks and the ledger.
// Commands run in the container with the agent user's permissions; the container is the sandbox.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const option = name => { const index = process.argv.indexOf(name); return index > 0 ? process.argv[index + 1] : undefined; };
const instruction = readFileSync(option("--instruction-file") ?? "", "utf8");
const workspace = resolve(option("--workspace") ?? process.cwd());
const out = resolve(option("--out") ?? process.cwd());
const tools = process.env.RELAY_TB_TOOLS === "core" ? "core" : "app";
mkdirSync(out, { recursive: true });

// The isolation of scripts/agent-benchmark-core.mjs (benchmarkEnvironment), except what a container already isolates:
// PATH and HOME stay the container's, because the task's own tools live there.
const profile = mkdtempSync(join(tmpdir(), "relay-tb-"));
const defaults = {
  SPARK_CHAT_PROFILE: profile, SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_CHAT_DB: ":memory:", SPARK_AGENT_HOME: join(profile, "agent"),
  AGENT_WORKSPACE: workspace, SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", SPARK_LOG_DIR: out,
  LLAMA_MODEL_DIRS: join(profile, "no-models"), OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false",
  IMAGE_GENERATOR_ENDPOINT: "", LLM_ENDPOINTS: "bench", LLM_BENCH_TYPE: "openai", LLM_BENCH_KEY: "not-needed", LLM_ENABLE_THINKING: "false",
  LLM_CONTEXT_TOKENS: "32768", LLM_MAX_ROUNDS: "100", SPARK_TASK_MAX_ROUNDS: "300", AGENT_MAX_RUN_SECONDS: "3600",
  // Nobody answers an approval card here: what would raise one is refused at once and the run goes on (docs/AUTONOMY.md, section 4).
  // A version before 3.4.0 does not know the variable and raises the card; endUnanswered below ends its run.
  AGENT_NOBODY_ANSWERS: "1",
};
for (const [key, value] of Object.entries(defaults)) if (process.env[key] === undefined || process.env[key] === "") process.env[key] = value;
if (!process.env.LLM_BENCH_URL || !process.env.LLM_MODEL) throw new Error("Set LLM_BENCH_URL and LLM_MODEL.");
writeFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "# Terminal-Bench run; the connection is in the environment.\n");

// The steps and the transcript are written while the run goes on: Harbor kills a run at its task timeout, before `finally`.
const started = performance.now(), eventsFile = join(out, "relay-events.jsonl");
writeFileSync(eventsFile, "");
const result = { tools, model: process.env.LLM_MODEL, workspace, status: "not_started", error: "", answer: "" };
let database, conversation;
// Also while one long command runs and no step ends, so the log of a killed run holds the command it was in.
const snapshots = setInterval(snapshot, 30000);
snapshots.unref();
const unanswered = [], cards = setInterval(endUnanswered, 2000);
cards.unref();
try {
  database = await import("../../lib/storage/db.ts");
  const { beginRun } = await import("../../lib/agent/runs.ts");
  const { executeRun } = await import("../../lib/agent/execution.ts");
  const { saveBot, getBot } = await import("../../lib/team/bots.ts");
  // "app": the default Spark bot as the app ships it, with its teammates and every tool that works without a window.
  // "core": the eight tools of the small benchmark (scripts/agent-benchmark-worker.mjs) and no teammates.
  const core = ["list_files", "read_file", "write_file", "edit_file", "run_command", "set_task_contract", "verify_task", "update_plan"];
  const spark = getBot("spark");
  saveBot({ ...spark, endpoint: "bench", model: process.env.LLM_MODEL, ...(tools === "core" ? { handoffs: false, teammates: [], tools: core } : {}) });
  conversation = database.createConversation("Terminal-Bench task", "spark");
  // 0 is "no limit", as in the app's settings: the app's harness settings read it from the environment, and the run
  // gets no limit of its own (beginRun would take 0 as zero seconds).
  const seconds = Number(process.env.AGENT_MAX_RUN_SECONDS), rounds = Number(process.env.LLM_MAX_ROUNDS);
  const entry = beginRun(conversation.id, workspace, "bench", process.env.LLM_MODEL, seconds > 0 ? seconds : undefined);
  database.addMessage(conversation.id, "user", instruction, { runId: entry.run.id });
  const outcome = await executeRun(entry, event => progress(event), rounds > 0 ? { maxRounds: rounds } : {});
  let stats = {}; try { stats = JSON.parse(outcome.run.stats || "{}"); } catch { /* Missing metrics stay empty. */ }
  Object.assign(result, { status: outcome.run.status, error: outcome.run.error ?? "", answer: outcome.answer ?? "", stats, usage: usage(database),
    checks: checks(outcome.run.receipt) });
} catch (error) {
  result.status = "failed_to_run";
  result.error = error instanceof Error ? error.stack ?? error.message : String(error);
  process.exitCode = 1;
} finally {
  clearInterval(snapshots);
  clearInterval(cards);
  result.approvalsUnanswered = unanswered;
  result.wallMs = Math.round(performance.now() - started);
  result.approvalsRefused = approvalsRefused();
  snapshot();
  writeFileSync(join(out, "relay-result.json"), JSON.stringify(result, null, 1));
  database?.closeDb();
  console.log(`Relay run ${result.status} in ${Math.round(result.wallMs / 1000)} s${result.error ? `: ${result.error.split("\n")[0]}` : ""}`);
}

/** The steps of the run as the app's activity shows them; token deltas and thoughts are left out. */
function progress(event) {
  if (event.type !== "stage" && event.type !== "handoff" && event.type !== "stats") return;
  const at = Math.round(performance.now() - started);
  appendFileSync(eventsFile, JSON.stringify({ at, ...event }) + "\n");
  if (event.type !== "stage" || event.state === "running") return;
  console.log(`${Math.round(at / 1000)}s [${event.state}] ${event.label}${event.detail ? `: ${String(event.detail).slice(0, 200)}` : ""}`);
}

/** The conversation so far, every 30 seconds while the run goes on and once at its end. */
function snapshot() {
  if (!database || !conversation) return;
  try { writeFileSync(join(out, "relay-transcript.json"), JSON.stringify(database.listMessages(conversation.id).map(shorten), null, 1)); }
  catch { /* A transcript that cannot be written leaves the run alone. */ }
}

/** Rejects a card nobody will answer, which ends the run. Waiting would end at Harbor's timeout with the same files in
 * the container, only up to an hour later. */
async function endUnanswered() {
  const waiting = [...(globalThis.sparkToolApprovals?.values() ?? [])].map(item => item.request)
    .filter(request => Date.now() - request.created > 5000 && !unanswered.some(item => item.id === request.id));
  for (const { id, runId, tool, risk, args } of waiting) {
    unanswered.push({ id, tool, risk: risk?.kind ?? null, command: String(args?.command ?? "").slice(0, 500) });
    const { decideApproval } = await import("../../lib/tools/toolApprovals.ts");
    try { decideApproval(id, runId, false); } catch { /* The run ended meanwhile, and its card with it. */ }
  }
}

/** What the run was refused because nobody could approve it, from the app's own log (approval.refused). */
function approvalsRefused() {
  const file = join(process.env.SPARK_LOG_DIR, "spark-chat.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(line => line.includes("approval.refused")).flatMap(line => {
    try { const { tool, risk } = JSON.parse(line); return [{ tool, risk }]; } catch { return []; }
  });
}

/** What the run's receipt says was checked: "completed" alone does not say whether anything was. */
function checks(text) {
  let receipt; try { receipt = JSON.parse(text || "null"); } catch { /* A receipt that cannot be read says nothing. */ }
  const results = receipt?.verification?.results ?? [];
  return { ran: results.length, passed: results.filter(row => row.passed).length, contract: Boolean(receipt?.contract),
    ...(receipt?.contract?.afterActions ? { contractAfterActions: receipt.contract.afterActions } : {}) };
}

/** Every request the app put in its task ledger, as scripts/agent-benchmark-worker.mjs counts them. */
function usage(database) {
  const rows = database.db().prepare("SELECT quality,prompt_tokens,completion_tokens FROM task_usage").all();
  const reported = rows.filter(row => row.quality === "reported");
  return { requests: rows.length, reportedRequests: reported.length,
    promptTokens: reported.reduce((sum, row) => sum + (row.prompt_tokens ?? 0), 0),
    completionTokens: reported.reduce((sum, row) => sum + (row.completion_tokens ?? 0), 0) };
}

/** A message row for the log, with long text cut so one large tool result does not make the log unreadable. */
function shorten(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === "string" && value.length > 20000
    ? `${value.slice(0, 20000)}… [${value.length - 20000} more characters]` : value]));
}
