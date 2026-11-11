import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { log, logDirectory, scrub } from "../lib/platform/log.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const directory = () => { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); process.env.SPARK_LOG_DIR = join(temp.path, "logs"); return process.env.SPARK_LOG_DIR; };
const lines = dir => readFileSync(join(dir, "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line));

test("log writes one JSON line per event beside the profile and masks credential shapes", () => {
  const dir = directory();
  delete process.env.SPARK_LOG_LEVEL;
  log("info", "unit.event", { runId: "r1", detail: "Authorization: Bearer abcdef123456ZZ failed; key sk-1234567890abcdef", nested: { authorization: "Bearer zzzzzzzzzzzz", ok: 3 }, error: new Error("token=supersecretvalue"),
    command: "git clone https://alice:hunter2pass@example.test/repo && curl -u bob:pw12345 https://x --password topsecret9 && AWS_SECRET_ACCESS_KEY=AKIAABCDEF node run.mjs --port 3210" });
  const [entry] = lines(dir);
  assert.equal(entry.event, "unit.event"); assert.equal(entry.level, "info"); assert.equal(entry.runId, "r1"); assert.equal(entry.pid, process.pid);
  assert.match(entry.ts, /^\d{4}-\d{2}-\d{2}T/);
  for (const secret of ["abcdef123456ZZ", "1234567890abcdef", "zzzzzzzzzzzz", "supersecretvalue", "hunter2pass", "pw12345", "topsecret9", "AKIAABCDEF"]) assert.ok(!JSON.stringify(entry).includes(secret), secret);
  assert.match(entry.command, /alice:\[redacted\]@example\.test/); assert.match(entry.command, /--port 3210/, "Ordinary flags survive masking.");
  assert.equal(entry.nested.ok, 3); assert.equal(entry.error.name, "Error");
  process.env.SPARK_LOG_LEVEL = "constructor";
  log("info", "unit.prototype-key");
  assert.equal(lines(dir).at(-1).event, "unit.prototype-key", "An unknown level name falls back to info rather than disabling the threshold.");
});

test("the level threshold and the in-memory database default disable output", () => {
  const dir = directory();
  process.env.SPARK_LOG_LEVEL = "warn";
  log("info", "unit.hidden"); log("warn", "unit.shown");
  assert.deepEqual(lines(dir).map(entry => entry.event), ["unit.shown"]);
  delete process.env.SPARK_LOG_DIR; process.env.SPARK_CHAT_DB = ":memory:";
  assert.equal(logDirectory(), null);
  log("error", "unit.nowhere");
  process.env.SPARK_CHAT_DB = join(dir, "..", "profile", "spark-chat.db");
  assert.equal(logDirectory(), join(dir, "..", "profile", "logs"));
  process.env.SPARK_LOG_DIR = "";
  assert.equal(logDirectory(), null, "An empty override disables the file entirely.");
});

test("rotation keeps a bounded set of files and never throws", () => {
  const dir = directory();
  process.env.SPARK_LOG_MAX_BYTES = "4096";
  for (let index = 0; index < 60; index += 1) log("info", "unit.fill", { padding: "x".repeat(400), index });
  const files = readdirSync(dir).sort();
  assert.ok(files.includes("spark-chat.log")); assert.ok(files.includes("spark-chat.log.1"));
  assert.ok(files.length <= 4, files.join(", "));
  assert.ok(!existsSync(join(dir, "spark-chat.log.4")));
  assert.equal(scrub("plain text stays"), "plain text stays");
});
