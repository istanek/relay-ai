import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
const files = readdirSync(new URL("../tests/", import.meta.url)).filter(file => file.endsWith(".test.mjs")).map(file => `tests/${file}`);
const child = spawn(process.execPath, ["--experimental-strip-types", "--import", "./tests/register.mjs", "--test", "--test-concurrency=1", ...files], { stdio: "inherit", windowsHide: true,
  // A test that opens the database before its own setup must not write into data/spark-chat.db.
  env: { ...process.env, SPARK_CHAT_DB: process.env.SPARK_CHAT_DB ?? ":memory:", SPARK_DEFAULT_TEAM: process.env.SPARK_DEFAULT_TEAM ?? "presets" } });
child.on("exit", code => process.exit(code ?? 1));
