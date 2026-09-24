import { existsSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { join } from "node:path";
import { db, dbPath } from "./db";
import { logDirectory, scrub } from "./log";
import { readConfig } from "./provider";
import { harnessSettings } from "./harnessSettings";
import { workspaceRoot } from "./workspace";
import { schedulerRunning } from "./scheduledTasks";
import { bots } from "./bots";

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
  counts: { conversations: number; messages: number; runs: Record<string, number>; bots: number; tasks: { enabled: number; paused: number }; judgments: number; memories: number };
  connections: { id: string; label: string; type: string; host: string; hasKey: boolean; reasoning: string }[];
  settings: { approvalMode: string; typeSafeEnabled: boolean; typeSafeModel: string; contextTokens: number; maxOutputTokens: number; maxRunSeconds: number; defaultModel: string };
  scheduler: { running: boolean };
  recentLog: { ts: string; level: string; event: string; detail: string }[];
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

/** Known credential values (environment and connection keys) are removed wherever they appear, on top of the pattern-based scrub. */
function maskKnownSecrets<T>(report: T, config: ReturnType<typeof readConfig>): T {
  const secrets = [...Object.entries(process.env).filter(([name, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name) && value && value.length >= 8).map(([, value]) => value!),
    ...config.endpoints.map(endpoint => endpoint.apiKey).filter(value => value && value !== "not-needed" && value.length >= 8)];
  let text = JSON.stringify(report);
  for (const secret of new Set(secrets)) text = text.replaceAll(JSON.stringify(secret).slice(1, -1), "[redacted]");
  return JSON.parse(text);
}

export function diagnosticsReport(): DiagnosticsReport {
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
  const configFile = process.env.SPARK_CHAT_CONFIG_FILE || join(process.cwd(), ".env.local");
  return maskKnownSecrets(scrub({
    app: { version: process.env.SPARK_APP_VERSION || "development", buildDir: process.env.SPARK_BUILD_DIR || ".next", development: process.env.NODE_ENV !== "production", node: process.version, platform: process.platform, arch: process.arch, pid: process.pid, uptimeSeconds: Math.round(process.uptime()) },
    profile: { database: path, databaseBytes, pages, journalMode, configFile, configPresent: existsSync(configFile), logDirectory: logs, logFile, workspace: workspaceRoot() },
    counts: {
      conversations: count("SELECT count(*) AS n FROM conversations"), messages: count("SELECT count(*) AS n FROM messages"), runs, bots: bots().length,
      tasks: { enabled: count("SELECT count(*) AS n FROM scheduled_tasks WHERE enabled=1"), paused: count("SELECT count(*) AS n FROM scheduled_tasks WHERE enabled=0") },
      judgments: count("SELECT count(*) AS n FROM judgments"), memories: count("SELECT count(*) AS n FROM agent_memories"),
    },
    // Keys never leave the process: only whether one is configured.
    connections: config.endpoints.map(endpoint => ({ id: endpoint.id, label: endpoint.label, type: endpoint.type, host: host(endpoint.baseUrl), hasKey: Boolean(endpoint.apiKey) && endpoint.apiKey !== "not-needed", reasoning: endpoint.reasoning ?? "auto" })),
    settings: { approvalMode: settings.approvalMode, typeSafeEnabled: settings.typeSafeEnabled, typeSafeModel: settings.typeSafeModel, contextTokens: settings.contextTokens, maxOutputTokens: settings.maxOutputTokens, maxRunSeconds: settings.maxRunSeconds, defaultModel: config.defaultModel || "" },
    scheduler: { running: schedulerRunning() },
    recentLog: recentLogEntries(logFile),
  }), config);
}
