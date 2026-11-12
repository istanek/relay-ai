import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * A model's command in the real app (lib/security/commandEnvironment.ts). The profile's config.env holds the connection and Jev
 * keys, as Settings saves them: electron/main.js loads them, the app's own requests to the mock provider carry the
 * connection key, and the run_command the model asks for sees neither key, no configured or internal name and nothing
 * the server set, while the user's own variable and PATH arrive. The command reports names only; every fixture value
 * carries a random marker, and no real environment value is printed or saved. Its own temporary profile, database and
 * workspace; captures only the app's own window. Windows (PowerShell), like the other Electron checks.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-command-environment.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const workspace = join(temp.path, "workspace"), profile = join(temp.path, "profile"), output = join(root, "tests/.tmp/ui-command-environment");
for (const folder of [workspace, profile, output]) mkdirSync(folder, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const marker = randomBytes(6).toString("hex"), key = `app-${marker}-connection-key`, jev = `app-${marker}-jev-key`, tool = `user-${marker}-tool-home`;
// Names the command must not see: config.env's, the launcher's internal ones and what main.js and Next.js set.
const PROBED = ["LLM_ENDPOINTS", "LLM_TEST_URL", "LLM_TEST_KEY", "LLM_MODEL", "TYPESAFE_API_KEY", "TYPESAFE_ENABLED", "SPARK_CHAT_CONFIG_FILE", "SPARK_CHAT_PROFILE", "SPARK_CHAT_DB",
  "SPARK_AGENT_HOME", "SPARK_BUILD_DIR", "NODE_ENV", "PORT", "HOSTNAME", "__NEXT_PRIVATE_STANDALONE_CONFIG"];
const PROBE = `$e=[Environment]::GetEnvironmentVariables(); $leaked=@(); foreach($n in $e.Keys){ if(([string]$e[$n]) -like '*app-${marker}*' -or @(${PROBED.map(name => `'${name}'`).join(",")}) -contains $n){ $leaked+=[string]$n } }; 'LEAKED=' + ($leaked -join ','); 'TOOL=' + $env:FIXTURE_TOOL_HOME; 'PATHLENGTH=' + ([string]$env:Path).Length`;
const results = { marker, authorizedWithConfigKey: false, checks: {} };
let app, toolResult = "";
const errors = [], authorizations = new Set();
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  authorizations.add(request.headers.authorization === `Bearer ${key}`);
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Environment fixture" }, finish_reason: "stop" }] }));
  const tool = body.messages.find(message => message.role === "tool");
  // 2026-11-12: a command declares its file outputs (run_command's `outputs`, "[] = none", lib/tools/tools.ts, since
  // be2471a of 2026-10-22). Without the declaration the run is not finished: its "Declared output scope" check fails
  // (lib/review/verification.ts), the answer is asked for again and the run ends as "Checks failed", so "Environment
  // checked." was in the chat three times, as three responses. The probe only reads the environment and writes no file.
  if (!tool) return reply(response, { calls: [{ name: "run_command", args: { command: PROBE, outputs: [] } }] });
  toolResult = typeof tool.content === "string" ? tool.content : JSON.stringify(tool.content);
  return reply(response, { content: "Environment checked." });
}, { metadata: true });
const freePort = async () => { const probe = createServer(); await new Promise(done => probe.listen(0, "127.0.0.1", done)); const { port } = probe.address(); await new Promise(done => probe.close(done)); return port; };

try {
  // Saved the way Settings saves them; main.js finds this file through SPARK_CHAT_PROFILE.
  writeFileSync(join(profile, "config.env"), [`LLM_ENDPOINTS=test`, `LLM_TEST_URL=${provider.url}`, "LLM_TEST_LABEL=Fixture", "LLM_TEST_TYPE=openai", `LLM_TEST_KEY=${key}`,
    "LLM_MODEL=fixture-model", "LLM_CONTEXT_TOKENS=32768", "LLM_MAX_TOKENS=1024", `TYPESAFE_API_KEY=${jev}`, "TYPESAFE_ENABLED=false", ""].join("\n"));
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-check"), SPARK_CHAT_PROFILE: profile, SPARK_DEFAULT_TEAM: "presets",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace, LLAMA_MODEL_DIRS: join(temp.path, "external"),
    LLAMA_PORT: String(await freePort()), OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", FIXTURE_TOOL_HOME: tool });
  // Electron itself would run as plain Node with it; lib/security/commandEnvironment.ts drops it too (tests/command-environment.test.mjs).
  // PORT and HOSTNAME are probed as what main.js sets, so the launch must not bring its own.
  for (const name of ["ELECTRON_RUN_AS_NODE", "PORT", "HOSTNAME"]) delete env[name];
  const launcher = join(temp.path, "launch.cjs");
  // An error in the main process goes to stderr, not to Electron's modal dialog on the desktop of whoever runs the check.
  writeFileSync(launcher, `process.on('uncaughtException', error => { console.error('[ui-command-environment]', error); }); const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  // main.js recorded the launch before it loaded config.env: the key is in the server's environment, not in the launch's.
  results.checks.launchRecordedBeforeConfig = await app.evaluate(() => {
    const launch = globalThis.__sparkChatLaunchEnvironment;
    return Boolean(launch) && Object.isFrozen(launch) && !("LLM_TEST_KEY" in launch) && Boolean(process.env.LLM_TEST_KEY) && Array.isArray(globalThis.__sparkChatConfigFiles);
  });
  assert.equal(results.checks.launchRecordedBeforeConfig, true);

  await box.fill("Check the command environment.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Environment checked.", { exact: true }).waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  // The app's own requests still use the key from config.env.
  results.authorizedWithConfigKey = authorizations.size === 1 && authorizations.has(true);
  assert.equal(results.authorizedWithConfigKey, true, "every model request carried the connection key from config.env");
  const leaked = /LEAKED=([A-Za-z0-9_,]*)/.exec(toolResult)?.[1];
  assert.equal(leaked, "", `the command saw the app's configuration: ${leaked}`);
  assert.ok(toolResult.includes(`TOOL=${tool}`), "the user's own variable arrived");
  assert.ok(Number(/PATHLENGTH=(\d+)/.exec(toolResult)?.[1]) > 0, "PATH arrived");
  Object.assign(results.checks, { leakedNames: leaked, userVariableArrived: true, pathArrived: true });

  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
  await page.waitForTimeout(350);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, "command-environment.png"), Buffer.from(png, "base64"));
  assert.deepEqual(errors, []);
  results.passed = true;
  writeFileSync(join(output, "proof.json"), JSON.stringify(results, null, 2));
  console.log(`PASS command environment in the real app: config.env keys reach the provider, never the model's command. Evidence: ${output}`);
} finally {
  await app?.close().catch(() => {});
  await provider.close();
  try { temp.cleanup(); } catch { /* A closing app can still hold its profile for a moment; tests/.tmp is cleaned later. */ }
}
