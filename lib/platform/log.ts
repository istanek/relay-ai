import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { maskKnownSecrets } from "../security/secretValues";

/**
 * Profile-local JSON lines beside the database: `<profile>/logs/spark-chat.log`.
 * Electron on Windows has no stdout, so this is the only durable trace of what
 * a run, the scheduler or a local model did. Rules: never log prompts, message
 * content, credentials or response bodies; a log call must never throw or slow
 * the caller noticeably. Of a model request the server rejected, the log keeps
 * the server's own error message, cut to 200 characters (rejectionWords in
 * lib/models/modelEndpointError.ts). Tests use an in-memory database and get no file
 * unless SPARK_LOG_DIR points somewhere. SPARK_LOG_LEVEL selects the threshold.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";
const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const FILE = "spark-chat.log", KEEP = 3;
const SECRETS = [
  /\b(bearer\s+)[a-z0-9._~+/=-]{8,}/gi,
  /\b(sk|hf|xai|gsk|ghp|glpat|nvapi)[-_][a-z0-9._-]{8,}/gi,
  /((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi,
  // URL userinfo, `--password x`, `-u user:pass` and NAME_SECRET=value assignments, as they appear in command lines and error text.
  /(:\/\/[^\s/:@]+:)[^\s@]+(?=@)/g,
  /(\s--password[\s=])\S+/gi,
  /(\s-u\s+[^\s:]+:)\S+/g,
  /((?:^|\s)[A-Z0-9_]*(?:SECRET|PASSWORD|TOKEN|API_?KEY)[A-Z0-9_]*=)\S+/g,
];

export function logDirectory(): string | null {
  if (process.env.SPARK_LOG_DIR !== undefined) return process.env.SPARK_LOG_DIR || null;
  const database = process.env.SPARK_CHAT_DB ?? join(process.cwd(), "data", "spark-chat.db");
  return database === ":memory:" ? null : join(dirname(database), "logs");
}
export function logLevel(): LogLevel {
  const value = process.env.SPARK_LOG_LEVEL;
  return value && Object.hasOwn(LEVELS, value) ? value as LogLevel : "info";
}
const maxBytes = () => { const value = Number(process.env.SPARK_LOG_MAX_BYTES); return Number.isFinite(value) && value >= 4096 ? value : 5 * 1024 * 1024; };

/** Known credential shapes are masked wherever they appear, including inside error text. */
export function scrub<T>(value: T): T {
  if (typeof value === "string") return SECRETS.reduce((text: string, pattern) => text.replace(pattern, (_match, prefix: string) => `${prefix}[redacted]`), value as string) as T;
  if (Array.isArray(value)) return value.map(scrub) as T;
  if (value instanceof Error) return { name: value.name, message: scrub(value.message) } as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)])) as T;
  return value;
}

/** 'fetch failed' hides the network reason; the cause's code (ENOTFOUND, ECONNRESET, UND_ERR_SOCKET…) is kept, never the cause's message. */
export function errorCode(error: unknown): string | undefined {
  const value = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = value?.cause?.code ?? value?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
}
export function describeError(error: unknown): { name: string; message: string; code?: string } {
  const code = errorCode(error);
  const described = error instanceof Error ? { name: error.name, message: error.message.slice(0, 500) } : { name: "Error", message: String(error).slice(0, 500) };
  return code ? { ...described, code } : described;
}

function rotate(file: string) {
  try { if (statSync(file).size < maxBytes()) return; } catch { return; }
  for (let index = KEEP - 1; index >= 1; index -= 1) {
    const from = `${file}.${index}`;
    if (existsSync(from)) renameSync(from, `${file}.${index + 1}`);
  }
  renameSync(file, `${file}.1`);
}

export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  if (LEVELS[level] < LEVELS[logLevel()]) return;
  const directory = logDirectory();
  if (!directory) return;
  try {
    mkdirSync(directory, { recursive: true });
    const file = join(directory, FILE);
    rotate(file);
    // On top of the shapes scrub() knows, every key this process holds is removed by value (lib/security/secretValues.ts).
    appendFileSync(file, `${maskKnownSecrets(JSON.stringify({ ts: new Date().toISOString(), level, event, pid: process.pid, ...scrub(fields) }))}\n`, "utf8");
  } catch {
    // Another process may hold the file during rotation; the line is dropped and the caller continues.
  }
}
