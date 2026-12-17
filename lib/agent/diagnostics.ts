import { existsSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { join } from "node:path";
import { db, dbPath } from "../storage/db";
import { logDirectory, scrub } from "../platform/log";
import { envKey, readConfig } from "../models/provider";
import { harnessSettings, selfAdjustments } from "../storage/harnessSettings";
import type { SelfAdjustment } from "../storage/selfAdjustments";
import { workspaceRoot } from "../tools/workspace";
import { schedulerRunning } from "../team/scheduledTasks";
import { lastEngineCheck } from "../models/nativeRuntime";
import { bots } from "../team/bots";
import type { ReviewWeek, RunSpeed, RunStats } from "../types";
import { describeLocalWindow, type LocalWindowFacts, type WindowLimit } from "../models/localWindow";
import { reviewSummary } from "../review/reviewPresentation";
import { reviewWeek } from "../review/reviewWeek";
import { configPath, protectionNote, secretProtection } from "../security/secretStore";
import { knownSecretValues } from "../security/secretValues";
import { catalogBreakdown } from "../models/localWindowMinimum";
import { jevUsageWeek } from "../review/jevUsage";
import { experienceRows } from "../review/jevOutcomeEvaluation";
import { experienceBook, type ExperienceBook } from "../review/experienceBook";
import { runtimeHealthSnapshot, type RuntimeHealth } from "../platform/runtimeHealth";

/**
 * What a support conversation needs first: where this app keeps its data,
 * which connections exist (never their keys), what the database holds and what
 * the log complained about recently. Everything passes through scrub(), and
 * connection URLs are reduced to their host, so the report can be pasted into
 * a chat or an issue.
 */
export type DiagnosticsReport = {
  app: { version: string; buildDir: string; development: boolean; node: string; platform: string; arch: string; pid: number; uptimeSeconds: number };
  profile: { database: string; databaseBytes: number; pages: number; journalMode: string; configFile: string; configPresent: boolean; logDirectory: string | null; logFile: string | null; workspace: string };
  /** How saved keys are kept (lib/security/secretStore.ts): names and counts only, said once in note. */
  keys: { protection: "os" | "plaintext"; reason: string | null; store: string | null; saved: number; movedAtStart: number; recovered: number; notOpened: string[]; unreadable: boolean; inertLines: string[]; note: string };
  /** notVerified: completed runs whose answer Jev could not verify (an uncertain review that did not route to needs_review). */
  counts: { conversations: number; messages: number; runs: Record<string, number>; notVerified: number; bots: number; tasks: { enabled: number; paused: number }; judgments: number; memories: number };
  /** contextCap: the connection's own window limit; null when it follows the Agent setting. */
  connections: { id: string; label: string; type: string; host: string; hasKey: boolean; reasoning: string; contextCap: number | null }[];
  settings: { approvalMode: string; typeSafeEnabled: boolean; typeSafeModel: string; jevService: string; contextTokens: number; maxOutputTokens: number; maxRunSeconds: number; defaultModel: string };
  /** The local llama-server window: its inputs (lib/models/localWindow.ts), the window the agent uses and what limits it. */
  localServer: (LocalWindowFacts & { window: number; launch: number; limits: WindowLimit[]; memoryFit: number | null; reloadNeeded: boolean }) | null;
  scheduler: { running: boolean };
  /** Node event-loop timing only; two bounded windows, with no task content. */
  runtimeHealth: RuntimeHealth;
  /** The daily engine check (lib/models/nativeRuntime.ts): null when the installed build is current, unmanaged or unknown. */
  engine: { installed: string; installedAt: number; latest: string; published?: string } | null;
  /** What every request carries before any history, and the smallest local model that leaves room for one. */
  floor: { tools: number; prompt: number; envelope: number; reserved: number; minimum: number; fits: number | null; headroom: number; largest: { name: string; tokens: number }[] };
  /** What Jev decided over the last seven days: whether the reviewer is earning its place now, not ever. */
  review: ReviewWeek;
  jevUsage?: ReturnType<typeof jevUsageWeek>;
  /** How each bot did on each model in the last 30 days and what its runs met on the way; null when it could not be read. */
  experience: ExperienceBook | null;
  /** The changes the app made by itself from the experience book, newest first, and whether it may make any
   * (lib/review/selfAdjust.ts). */
  adjustments: { enabled: boolean; items: SelfAdjustment[] };
  speed: { models: SpeedModel[]; recent: SpeedRun[] };
  recentLog: { ts: string; level: string; event: string; detail: string }[];
};
/** Medians over a model's recent runs at one Reasoning level; the window facts are its latest run's. null = not reported. */
export type SpeedModel = {
  model: string; endpoint: string; source: string; runs: number;
  /** The level the runs started with ("default": the model's own depth); null for runs recorded before it was. */
  reasoningLevel: string | null;
  /** The thinking budget the latest run sent (llama.cpp); null when it sent none. */
  reasoningBudget: number | null;
  /** Thinking tokens per request: the median over the runs' medians, and the most in one request. */
  reasoningPerRequest: number | null; reasoningMax: number | null;
  contextLimit: number | null; contextSource: RunSpeed["contextSource"] | null; outputCeiling: number | null;
  ttftMs: number | null; firstContentMs: number | null; decodeTps: number | null; decodeSource: RunSpeed["decodeSource"]; prefillTps: number | null;
  cacheHitPct: number | null; prefixPct: number | null;
  /** Percent of a run's wall time spent waiting on and streaming from the model. */
  modelShare: number | null;
};
/** review: the Jev badge beside the status ("Jev: not verified"), a fixed label and never its detail, which can quote the task. */
export type SpeedRun = {
  runId: string; ended: number | null; kind: "chat" | "worker" | "scheduled"; status: string; review: string | null; model: string; endpoint: string;
  rounds: number | null; ms: number | null; ttftMs: number | null; decodeTps: number | null; prefillTps: number | null; cacheHitPct: number | null;
  promptTokensMax: number | null; contextLimit: number | null; modelMs: number | null; toolsMs: number | null; prepareMs: number | null; reviewMs: number | null;
  packed: number | null; omitted: number | null; retries: number | null; cutoffs: number | null;
  queueMs: number | null; queueRequests: number | null;
};

const LOG_TAIL_BYTES = 262_144, LOG_ENTRIES = 40;

/** The last warnings and errors of the current log file, read from its tail only. */
export function recentLogEntries(file: string | null, limit = LOG_ENTRIES): DiagnosticsReport["recentLog"] {
  if (!file || !existsSync(file)) return [];
  const size = statSync(file).size, start = Math.max(0, size - LOG_TAIL_BYTES);
  const handle = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(size - start);
    readSync(handle, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split(/\r?\n/);
    if (start > 0) lines.shift(); // a partial first line
    const entries: DiagnosticsReport["recentLog"] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const { ts, level, event, ...fields } = JSON.parse(line);
        if (level !== "warn" && level !== "error") continue;
        entries.push({ ts: String(ts ?? ""), level: String(level), event: String(event ?? ""), detail: JSON.stringify(fields).slice(0, 400) });
      } catch { /* A torn line at the tail is not a finding. */ }
    }
    return entries.slice(-limit);
  } finally { closeSync(handle); }
}

const host = (url: string) => { try { return new URL(url).host; } catch { return "(invalid URL)"; } };

const SPEED_SCAN = 100, SPEED_MODELS = 8, SPEED_RECENT = 12;
const CONTEXT_SOURCES: readonly unknown[] = ["setting", "connection", "server", "reported"] satisfies RunSpeed["contextSource"][];
type SpeedRow = { id: string; status: string; ended: number | null; stats: string; kind: SpeedRun["kind"] };
type MeasuredRun = { row: SpeedRow; stats: Partial<RunStats>; speed: Partial<RunSpeed> };
// Stored stats are trusted only as far as their shape: anything but a finite number >= 0 reads as "not reported".
const measured = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const short = (value: unknown) => typeof value === "string" ? value.slice(0, 120) : "";
function median(values: (number | null)[], digits = 0): number | null {
  const known = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
  if (!known.length) return null;
  const middle = known.length >> 1, value = known.length % 2 ? known[middle] : (known[middle - 1] + known[middle]) / 2;
  return Number(value.toFixed(digits));
}

/** The newest runs with stored speed stats, newest first; runs recorded before speed telemetry are skipped. */
function measuredRuns(): MeasuredRun[] | null {
  let rows: SpeedRow[];
  try {
    rows = db().prepare(`SELECT r.id, r.status, r.ended, r.stats,
      CASE WHEN d.run_id IS NOT NULL THEN 'worker' WHEN s.run_id IS NOT NULL THEN 'scheduled' ELSE 'chat' END AS kind
      FROM runs r LEFT JOIN delegated_runs d ON d.run_id=r.id LEFT JOIN scheduled_task_runs s ON s.run_id=r.id
      WHERE r.stats != '' ORDER BY r.started DESC, r.rowid DESC LIMIT ?`).all(SPEED_SCAN) as SpeedRow[];
  } catch { return null; }
  const runs: MeasuredRun[] = [];
  for (const row of rows) {
    try {
      const stats = JSON.parse(row.stats) as Partial<RunStats> | null;
      if (stats?.speed && typeof stats.speed === "object") runs.push({ row, stats, speed: stats.speed });
    } catch { /* A damaged stats cell is not a speed finding. */ }
  }
  return runs;
}
/** The Reasoning level a run started with (lib/agent/runTelemetry.ts); null for runs recorded before it was. */
const runLevel = (run: MeasuredRun) => typeof run.speed.reasoningLevel === "string" ? run.speed.reasoningLevel.slice(0, 16) : null;
/** Medians over a group of runs, newest first; the window facts and the level are the latest run's. */
function summarize(group: MeasuredRun[]): SpeedModel {
  const [latest] = group, typical = (read: (speed: Partial<RunSpeed>) => unknown, digits = 0) => median(group.map(run => measured(read(run.speed))), digits);
  const most = group.map(run => measured(run.speed.reasoningMax)).filter((value): value is number => value !== null);
  return {
    model: short(latest.stats.model), endpoint: short(latest.stats.endpoint), source: short(latest.speed.source), runs: group.length,
    reasoningLevel: runLevel(latest), reasoningBudget: measured(latest.speed.reasoningBudget), reasoningPerRequest: typical(speed => speed.reasoningPerRequest),
    reasoningMax: most.length ? Math.max(...most) : null,
    contextLimit: measured(latest.stats.contextLimit), contextSource: CONTEXT_SOURCES.includes(latest.speed.contextSource) ? latest.speed.contextSource! : null,
    outputCeiling: measured(latest.speed.outputCeiling) || null,
    ttftMs: typical(speed => speed.ttftMs), firstContentMs: typical(speed => speed.firstContentMs),
    decodeTps: typical(speed => speed.decodeTps, 1), decodeSource: group.map(run => run.speed.decodeSource).find(source => source === "server" || source === "client") ?? null,
    prefillTps: typical(speed => speed.prefillTps, 1), cacheHitPct: typical(speed => speed.cacheHitPct), prefixPct: typical(speed => speed.prefixPct),
    modelShare: median(group.map(run => {
      const model = measured(run.speed.modelMs), total = measured(run.stats.ms);
      return model !== null && total ? Math.min(100, 100 * model / total) : null;
    })),
  };
}

/**
 * One model's measured speed through one connection, for Settings > Local models: the medians of its recent runs that
 * started at `next`, the Reasoning level its next run starts at (lib/models/reasoning.ts recordedLevel), since a thinking budget
 * changes every figure. While none did, the medians of all its recent runs, saying which: `level` names the level they
 * all started at, else null, with `mixed` when they started at several (or some before levels were recorded) and
 * without it when none recorded one. null: none measured.
 */
export type ModelSpeed = { runs: number; decodeTps: number | null; ttftMs: number | null; level: string | null; mixed: boolean; next: string };
export function modelSpeed(model: string, endpoint: string, next: string): ModelSpeed | null {
  const own = (measuredRuns() ?? []).filter(run => short(run.stats.model) === model && short(run.stats.endpoint) === endpoint);
  const atNext = own.filter(run => runLevel(run) === next), group = atNext.length ? atNext : own;
  if (!group.length) return null;
  const levels = new Set(group.map(runLevel)), { runs, decodeTps, ttftMs } = summarize(group);
  return { runs, decodeTps, ttftMs, level: levels.size === 1 ? [...levels][0] : null, mixed: levels.size > 1, next };
}

/**
 * Where recent runs spent their time, from RunStats.speed (lib/agent/runTelemetry.ts).
 * Runs recorded before speed telemetry are skipped. The kind comes from the
 * worker and schedule link tables, so a worker's run never counts as chat.
 */
export function speedReport(): DiagnosticsReport["speed"] {
  const runs = measuredRuns();
  if (!runs) return { models: [], recent: [] };
  // Newest first, so the models kept are the ones used most recently; one row per model and Reasoning level, since a
  // thinking budget changes every figure (lib/models/reasoning.ts).
  const groups = new Map<string, MeasuredRun[]>();
  for (const run of runs) {
    const key = JSON.stringify([short(run.stats.model), short(run.stats.endpoint), runLevel(run)]), group = groups.get(key);
    if (group) group.push(run);
    else if (groups.size < SPEED_MODELS) groups.set(key, [run]);
  }
  const models = [...groups.values()].map(summarize);
  // Only the recent rows read their review, from the receipt the run stored when it finished.
  const reviewOf = db().prepare("SELECT CASE WHEN json_valid(receipt) THEN json_extract(receipt, '$.semanticReview') END AS review FROM runs WHERE id=?");
  const reviewLabel = (id: string) => {
    try { const stored = (reviewOf.get(id) as { review: string | null } | undefined)?.review; return stored ? reviewSummary(JSON.parse(stored))?.label ?? null : null; }
    catch { return null; }
  };
  const recent = runs.slice(0, SPEED_RECENT).map(({ row, stats, speed }): SpeedRun => ({
    runId: row.id, ended: measured(row.ended), kind: row.kind, status: row.status, review: reviewLabel(row.id), model: short(stats.model), endpoint: short(stats.endpoint),
    rounds: measured(stats.rounds), ms: measured(stats.ms), ttftMs: measured(speed.ttftMs), decodeTps: measured(speed.decodeTps), prefillTps: measured(speed.prefillTps),
    cacheHitPct: measured(speed.cacheHitPct), promptTokensMax: measured(speed.promptTokensMax), contextLimit: measured(stats.contextLimit),
    modelMs: measured(speed.modelMs), toolsMs: measured(speed.toolsMs), prepareMs: measured(speed.prepareMs), reviewMs: measured(speed.reviewMs),
    packed: measured(speed.packedMax), omitted: measured(speed.omittedMax), retries: measured(speed.retries), cutoffs: measured(speed.cutoffs),
    queueMs: measured(speed.queueMs), queueRequests: measured(speed.queueRequests),
  }));
  return { models, recent };
}

const EXPERIENCE_DAYS = 30, EXPERIENCE_TASKS = 500;
/**
 * The experience book of the last 30 days, of the newest 500 tasks at most (lib/review/experienceBook.ts). A profile it
 * cannot be read from has none, and the rest of the report stands.
 */
export function experienceMonth(now = Date.now()): ExperienceBook | null {
  try {
    const since = now - EXPERIENCE_DAYS * 86_400_000, read = experienceRows(db(), { since, limit: EXPERIENCE_TASKS });
    return read.available ? experienceBook(read.rows, { since, guardsSince: read.guardsSince }) : null;
  } catch { return null; }
}

/** Known credential values (environment, decrypted store, MCP and connection keys) are removed wherever they appear, on top of the pattern-based scrub. */
function maskKnownSecrets<T>(report: T, config: ReturnType<typeof readConfig>): T {
  const secrets = [...knownSecretValues(),
    ...config.endpoints.map(endpoint => endpoint.apiKey).filter(value => value && value !== "not-needed" && value.length >= 8)];
  let text = JSON.stringify(report);
  for (const secret of new Set(secrets)) text = text.replaceAll(JSON.stringify(secret).slice(1, -1), "[redacted]");
  return JSON.parse(text);
}

/** `local`: the local server window's facts, which the route reads asynchronously (lib/models/localWindowFacts.ts). */
export function diagnosticsReport(local: LocalWindowFacts | null = null): DiagnosticsReport {
  const view = local && describeLocalWindow(local);
  const handle = db();
  const count = (sql: string) => { try { return (handle.prepare(sql).get() as { n: number }).n; } catch { return -1; } };
  const path = dbPath();
  const databaseBytes = path !== ":memory:" && existsSync(path) ? statSync(path).size : 0;
  const pages = (handle.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
  const journalMode = String((handle.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode);
  const runs: Record<string, number> = {};
  for (const row of handle.prepare("SELECT status, count(*) AS n FROM runs GROUP BY status").all() as { status: string; n: number }[]) runs[row.status] = row.n;
  const config = readConfig(), settings = harnessSettings();
  const logs = logDirectory(), logFile = logs ? join(logs, "spark-chat.log") : null;
  const configFile = configPath(), keys = secretProtection();
  return maskKnownSecrets(scrub({
    app: { version: process.env.SPARK_APP_VERSION || "development", buildDir: process.env.SPARK_BUILD_DIR || ".next", development: process.env.NODE_ENV !== "production", node: process.version, platform: process.platform, arch: process.arch, pid: process.pid, uptimeSeconds: Math.round(process.uptime()) },
    profile: { database: path, databaseBytes, pages, journalMode, configFile, configPresent: existsSync(configFile), logDirectory: logs, logFile, workspace: workspaceRoot() },
    keys: { protection: keys.protection, reason: keys.reason, store: keys.store, saved: keys.names.length, movedAtStart: keys.migrated.length, recovered: keys.recovered.length,
      notOpened: keys.unopened, unreadable: keys.unreadable, inertLines: keys.inert, note: protectionNote(keys) },
    counts: {
      conversations: count("SELECT count(*) AS n FROM conversations"), messages: count("SELECT count(*) AS n FROM messages"), runs,
      // Delivered consultations may complete with an uncertain advisory; count
      // every completed answer that Jev did not verify, including negative leans.
      notVerified: count("SELECT count(*) AS n FROM runs WHERE status='completed' AND json_valid(receipt) AND json_extract(receipt, '$.semanticReview.status')='uncertain'"),
      bots: bots().length,
      tasks: { enabled: count("SELECT count(*) AS n FROM scheduled_tasks WHERE enabled=1"), paused: count("SELECT count(*) AS n FROM scheduled_tasks WHERE enabled=0") },
      judgments: count("SELECT count(*) AS n FROM judgments"), memories: count("SELECT count(*) AS n FROM agent_memories"),
    },
    // Keys never leave the process: only whether one is configured.
    connections: config.endpoints.map(endpoint => ({ id: endpoint.id, label: endpoint.label, type: endpoint.type, host: host(endpoint.baseUrl), hasKey: Boolean(endpoint.apiKey) && endpoint.apiKey !== "not-needed", reasoning: endpoint.reasoning ?? "auto",
      contextCap: Number(process.env[envKey(endpoint.id, "CONTEXT_TOKENS")]) || null })),
    settings: { approvalMode: settings.approvalMode, typeSafeEnabled: settings.typeSafeEnabled, typeSafeModel: settings.typeSafeModel, jevService: settings.jevService, contextTokens: settings.contextTokens, maxOutputTokens: settings.maxOutputTokens, maxRunSeconds: settings.maxRunSeconds, defaultModel: config.defaultModel || "" },
    localServer: local && view ? { ...local, window: view.window, launch: view.launch.tokens, limits: view.limits, memoryFit: view.memoryFit, reloadNeeded: view.reloadNeeded } : null,
    scheduler: { running: schedulerRunning() },
    runtimeHealth: runtimeHealthSnapshot(),
    engine: (() => { const check = lastEngineCheck(); return check ? { installed: check.installed, installedAt: check.installedAt, latest: check.latest, ...(check.published ? { published: check.published } : {}) } : null; })(),
    floor: catalogBreakdown(),
    review: reviewWeek(), jevUsage: jevUsageWeek(), experience: experienceMonth(),
    adjustments: { enabled: settings.adjustFromExperience, items: selfAdjustments().sort((a, b) => b.made - a.made) },
    speed: speedReport(),
    recentLog: recentLogEntries(logFile),
  }), config);
}
