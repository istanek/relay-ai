import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation } from "../lib/db.ts";
import { log } from "../lib/log.ts";
import { diagnosticsReport, recentLogEntries } from "../lib/diagnostics.ts";
import { GET } from "../app/api/diagnostics/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
const KEY = "test-secret-key-1234567890abcdef";

test("the diagnostics report names paths, counts, connection hosts and recent warnings, and never a key", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_TEST_KEY: KEY, SPARK_LOG_DIR: join(temp.path, "logs"), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  // useProvider clears the config path so tests never touch a real file; this test points it at an absent fixture file.
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  createConversation("One");
  log("warn", "fixture.warning", { token: KEY, detail: "something happened" });
  log("info", "fixture.info", { detail: "quiet" });
  const response = await GET();
  assert.equal(response.status, 200);
  const text = await response.text(), report = JSON.parse(text);
  assert.ok(!text.includes(KEY) && !text.includes(KEY.slice(-12)), "the configured key appears nowhere, not even inside a logged field");
  assert.deepEqual(report.connections, [{ id: "test", label: "Test", type: "openai", host: "127.0.0.1:1", hasKey: true, reasoning: "auto" }]);
  assert.equal(report.counts.conversations, 1); assert.equal(report.counts.messages, 0); assert.equal(report.counts.bots, 4); assert.deepEqual(report.counts.tasks, { enabled: 0, paused: 0 });
  assert.equal(report.profile.database, ":memory:"); assert.equal(report.profile.workspace, temp.path); assert.equal(report.profile.configPresent, false);
  assert.equal(report.profile.logFile, join(temp.path, "logs", "spark-chat.log"));
  assert.equal(report.app.version, "development"); assert.equal(typeof report.app.uptimeSeconds, "number"); assert.equal(typeof report.scheduler.running, "boolean");
  assert.equal(report.settings.approvalMode, "auto"); assert.equal(report.settings.typeSafeEnabled, false);
  assert.equal(report.recentLog.length, 1, "only warnings and errors are listed");
  assert.equal(report.recentLog[0].event, "fixture.warning"); assert.equal(report.recentLog[0].level, "warn"); assert.match(report.recentLog[0].detail, /something happened/);
});

test("recentLogEntries reads only the tail, skips torn and non-JSON lines and keeps the newest entries", () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  mkdirSync(join(temp.path, "logs"), { recursive: true });
  const file = join(temp.path, "logs", "spark-chat.log");
  const lines = Array.from({ length: 3000 }, (_, index) => JSON.stringify({ ts: `2026-09-23T10:${String(index % 60).padStart(2, "0")}:00.000Z`, level: index % 3 === 0 ? "warn" : "info", event: `event.${index}`, pid: 1, padding: "x".repeat(200) }));
  writeFileSync(file, `${lines.join("\n")}\nnot json at all\n{"ts":"2026-09-23T11:00:00.000Z","level":"error","event":"last.error","pid":1,"code":"E1"}\n`);
  const entries = recentLogEntries(file, 5);
  assert.equal(entries.length, 5);
  assert.equal(entries.at(-1).event, "last.error"); assert.equal(entries.at(-1).level, "error"); assert.match(entries.at(-1).detail, /"code":"E1"/);
  assert.ok(entries.slice(0, 4).every(entry => entry.level === "warn"));
  assert.deepEqual(recentLogEntries(join(temp.path, "missing.log")), []);
  assert.deepEqual(recentLogEntries(null), []);
});

test("diagnosticsReport works without a log directory and with an empty database", () => {
  useProvider("http://127.0.0.1:1/v1");
  const report = diagnosticsReport();
  assert.equal(report.profile.logFile, null); assert.deepEqual(report.recentLog, []);
  assert.equal(report.counts.conversations, 0); assert.equal(report.connections[0].hasKey, false, "a placeholder key counts as none");
});
