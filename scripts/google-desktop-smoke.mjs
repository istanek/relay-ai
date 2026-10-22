import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace } from "../tests/helpers.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const buildDir = process.env.SPARK_BUILD_DIR || ".next";
assert.ok(existsSync(join(root, buildDir, "standalone", "server.js")), "Build and bundle the standalone app first.");
const temp = tempWorkspace();
const launcher = join(temp.path, "desktop-smoke.mjs");
const mainUrl = pathToFileURL(join(root, "electron", "main.js")).href;

writeFileSync(launcher, `
import assert from "node:assert/strict";
import { app, BrowserWindow } from "electron";
// Exercise the actual main process without displaying a test window.
BrowserWindow.prototype.show = function () {};
await import(${JSON.stringify(mainUrl)});
app.whenReady().then(async () => {
try {
  let base;
  for (let attempt = 0; attempt < 300; attempt++) {
    if (globalThis.__sparkChatGoogleSecureStorage && process.env.PORT) {
      base = "http://127.0.0.1:" + process.env.PORT;
      try { if ((await fetch(base + "/api/accounts")).ok) break; } catch {}
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const secure = globalThis.__sparkChatGoogleSecureStorage;
  assert.ok(secure?.isAvailable(), "Native OS secure storage is unavailable.");
  const dummy = "isolated-desktop-vault-fixture";
  const encrypted = secure.encrypt(dummy);
  assert.notEqual(encrypted, dummy);
  assert.ok(!Buffer.from(encrypted, "base64").toString("utf8").includes(dummy));
  assert.equal(secure.decrypt(encrypted), dummy);
  const summary = await (await fetch(base + "/api/accounts")).json();
  assert.equal(summary.configuration.secureStorageAvailable, true);
  assert.deepEqual(summary.accounts, []);
  const response = await fetch(base + "/api/accounts", {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ action: "save-client", revision: summary.revision, clientId: "desktop-smoke.apps.googleusercontent.com", clientSecret: dummy }),
  });
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.configuration.clientSecretConfigured, true);
  assert.ok(!JSON.stringify(saved).includes(dummy));
  const row = globalThis.sparkChatDb.prepare("SELECT value FROM settings WHERE key = ?").get("google_workspace.v1.credential.client");
  assert.ok(row?.value && !row.value.includes(dummy));
  assert.equal(JSON.parse(secure.decrypt(row.value)).secret, dummy);
  await assert.rejects(globalThis.__sparkChatOpenGoogleAuthorization("https://example.test/"), /Invalid/);
  console.log("GOOGLE_DESKTOP_SMOKE_OK native-vault encrypted-persistence accounts-api browser-allowlist");
  app.quit();
} catch (error) {
  console.error("GOOGLE_DESKTOP_SMOKE_FAILED", error.message);
  app.exit(1);
}
});
`);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
delete env.SPARK_CHAT_DEV_URL;
Object.assign(env, {
  SPARK_BUILD_DIR: buildDir, SPARK_CHAT_PROFILE: join(temp.path, "profile"),
  SPARK_CHAT_DB: join(temp.path, "smoke.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: join(temp.path, "workspace"),
  OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", SPARK_MCP_SERVERS: "",
  LLM_ENDPOINTS: "desktop_smoke", LLM_DESKTOP_SMOKE_URL: "http://127.0.0.1:1/v1", LLM_DESKTOP_SMOKE_TYPE: "openai",
});
let child, timer;
try {
  const executable = (await import("electron")).default;
  child = spawn(executable, [launcher], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output = (output + chunk).slice(-20000); });
  child.stderr.on("data", chunk => { output = (output + chunk).slice(-20000); });
  timer = setTimeout(() => child.kill(), 60_000);
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  assert.equal(code, 0, output);
  assert.match(output, /GOOGLE_DESKTOP_SMOKE_OK/, output);
  console.log("PASS: native Electron Google vault, encrypted client persistence, accounts API, and browser allowlist.");
} finally {
  clearTimeout(timer);
  if (child?.exitCode === null) child.kill();
  temp.cleanup();
}
