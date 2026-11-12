import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { environmentReport } from "./fixtures/env-report.mjs";
import { commandEnvironment } from "../lib/security/commandEnvironment.ts";
import { saveConfigValues } from "../lib/security/credentials.ts";
import { closeDb, createConversation, finishRun, getRun } from "../lib/storage/db.ts";
import { runDevelopmentHelper } from "../lib/tools/developmentRuntime.ts";
import { callMcpTool, disconnectMcp, saveMcpServer } from "../lib/integrations/mcpServers.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { stopBackgroundCommands } from "../lib/tools/backgroundCommands.ts";

/*
 * A model's processes get the user's environment without the app's configuration and secrets (lib/security/commandEnvironment.ts).
 * Each test plays a desktop launch with a temporary config.env of fake keys. Every value the app must keep to itself
 * carries "app-<marker>", the user's own ones "user-<marker>"; a process reports only names and marked values
 * (fixtures/env-report.mjs), so no real environment value is read into an assertion or printed.
 */
const windows = process.platform === "win32";
const initial = { ...process.env }, moduleLaunch = globalThis.__sparkChatLaunchEnvironment, cwd = process.cwd(), cleanups = [];
const fixtures = resolve("tests/fixtures"), reporter = join(fixtures, "env-report.mjs");
// The harness itself may use Electron; commands intentionally remove its host
// flags and therefore need a genuine Node binary, supplied by scripts/test.mjs.
const nodeExecutable = process.env.SPARK_TEST_NODE || process.execPath;
afterEach(async () => {
  // Windows keeps a folder that is still a process's working directory: leave it and end the MCP server first.
  process.chdir(cwd); await disconnectMcp();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpOpening", "sparkMcpErrors", "sparkMcpGenerations", "sparkMcpControllers", "sparkToolApprovals", "__sparkChatConfigFiles"]) delete globalThis[key];
  globalThis.__sparkChatLaunchEnvironment = moduleLaunch;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

function desktop() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const root = temp.path, marker = randomBytes(6).toString("hex"), app = name => `app-${marker}-${name}`, user = name => `user-${marker}-${name}`;
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: root, SPARK_AGENT_HOME: join(root, "agent") });
  // Settings saved these: connection, Jev and search keys, an HF token and a setting whose name does not look secret.
  const saved = { LLM_FIXTURE_KEY: app("connection-key"), TYPESAFE_API_KEY: app("jev-key"), SEARCH_BRAVE_KEY: app("search-key"), HF_TOKEN: app("hf-token"), FIXTURE_ENDPOINT_URL: `http://${app("endpoint")}.invalid/v1` };
  const config = join(root, "config.env");
  writeFileSync(config, [...Object.entries(saved).map(([name, value]) => `${name}=${value}`), `PATH=${app("config-path")}`, `export FIXTURE_EXPORTED=${app("exported")}`, "# FIXTURE_COMMENTED=commented out", ""].join("\n"));
  // The environment the app was launched with: the user's own tool, proxy and token, a name config.env also defines
  // (so even the user's value stays out), and what a VS Code terminal or a launcher adds: Electron's run-as-Node
  // switch, the standalone session secret, NODE_ENV and an app key.
  const launch = { ...moduleLaunch, FIXTURE_TOOL_HOME: user("tool-home"), HTTPS_PROXY: `http://${user("proxy")}.invalid:8080`, FIXTURE_GIT_TOKEN: user("own-token"),
    FIXTURE_COMMENTED: user("commented"), FIXTURE_EXPORTED: app("exported-launch"), HF_TOKEN: app("hf-also-in-config"),
    ELECTRON_RUN_AS_NODE: "1", SPARK_HTTP_TOKEN: "ab".repeat(32), SPARK_HTTP_ORIGIN: "http://127.0.0.1:9", NODE_ENV: "production", LLM_LAUNCHER_KEY: app("launcher-key") };
  for (const name of ["NODE_OPTIONS", "PORT", "SPARK_DESKTOP_SESSION_TOKEN"]) delete launch[name];
  globalThis.__sparkChatLaunchEnvironment = Object.freeze(launch);
  // What electron/main.js and Next.js set while running: the loaded config, the server's own variables and an app secret.
  Object.assign(process.env, saved, { SPARK_CHAT_CONFIG_FILE: config, PORT: "39123", __NEXT_PRIVATE_STANDALONE_CONFIG: JSON.stringify({ distDir: app("next-config") }),
    NODE_OPTIONS: "--no-deprecation", FIXTURE_APP_SESSION_SECRET: app("session-secret") });
  // The packaged server's working directory has no env files; a developer's .env.local in this checkout must not count.
  process.chdir(root);
  return { root, marker, config, app, user,
    forbidden: [...Object.keys(saved), "FIXTURE_EXPORTED", "LLM_LAUNCHER_KEY", "FIXTURE_APP_SESSION_SECRET", "SPARK_CHAT_CONFIG_FILE", "SPARK_CHAT_DB", "SPARK_AGENT_HOME",
      "SPARK_HTTP_TOKEN", "SPARK_HTTP_ORIGIN", "ELECTRON_RUN_AS_NODE", "NODE_ENV", "NODE_OPTIONS", "PORT", "__NEXT_PRIVATE_STANDALONE_CONFIG"],
    required: { FIXTURE_TOOL_HOME: user("tool-home"), HTTPS_PROXY: `http://${user("proxy")}.invalid:8080`, FIXTURE_GIT_TOKEN: user("own-token"), FIXTURE_COMMENTED: user("commented") } };
}

/** No configured, internal or app-set name or value; the user's own variables and PATH (not config.env's) arrive. */
function assertClean(report, fixture, required = {}) {
  const fold = name => windows ? name.toUpperCase() : name, names = new Set(report.names.map(fold));
  for (const name of fixture.forbidden) assert.equal(names.has(fold(name)), false, `${name} reached the process`);
  assert.deepEqual(Object.keys(report.hits).filter(name => report.hits[name].includes(`app-${fixture.marker}`)), [], "a value the app keeps to itself reached the process");
  for (const [name, value] of Object.entries({ ...fixture.required, ...required })) assert.equal(report.hits[name], value, `${name} did not arrive`);
  assert.ok(names.has(fold("PATH")) && report.pathLength > 0, "PATH did not arrive");
}

/** The PowerShell or sh command run_command gets: it prints its own environment's report. */
const reportCommand = marker => windows ? [
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
  "$e=[Environment]::GetEnvironmentVariables(); $hits=@{}; $pathLength=0",
  `foreach($n in $e.Keys){ $v=[string]$e[$n]; if($v -like '*${marker}*'){ $hits[[string]$n]=$v }; if($n -eq 'PATH'){ $pathLength=$v.Length } }`,
  "@{ names=@($e.Keys | ForEach-Object { [string]$_ }); hits=$hits; pathLength=$pathLength } | ConvertTo-Json -Compress",
].join("; ") : `"${nodeExecutable}" "${reporter}" ${marker}`;

function running(root) {
  const conv = createConversation("Command environment"), entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(async () => {
    await stopBackgroundCommands(entry.run.id);
    if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped");
    releaseWorkspaceWriter(entry.run.id); entry.dispose();
  });
  return { conversationId: conv.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal };
}

test("the environment keeps the app's configuration, internals and keys out, and the user's own environment in", () => {
  const fixture = desktop();
  assertClean(environmentReport(fixture.marker, commandEnvironment()), fixture);
  const env = commandEnvironment(), launch = globalThis.__sparkChatLaunchEnvironment;
  assert.ok((env.PATH ?? env.Path) === (launch.PATH ?? launch.Path), "config.env never takes PATH away or replaces it");
  env.FIXTURE_TOOL_HOME = "changed"; assert.equal(commandEnvironment().FIXTURE_TOOL_HOME, fixture.user("tool-home"), "every call is a fresh copy");
  // Nothing set after the launch arrives, whatever its name; a name saved in Settings later counts at once.
  process.env.FIXTURE_LATE_SETTING = fixture.app("late"); assert.equal("FIXTURE_LATE_SETTING" in commandEnvironment(), false);
  saveConfigValues({ FIXTURE_TOOL_HOME: fixture.app("tool-home-now-configured") });
  assert.equal("FIXTURE_TOOL_HOME" in commandEnvironment(), false, "a name config.env defines is the app's, even with the user's value");
});

test("names from every config file count: the desktop app's .env.local and the working directory's env files", () => {
  const fixture = desktop(), dev = join(fixture.root, "dev"), work = join(fixture.root, "work");
  mkdirSync(dev); mkdirSync(work);
  writeFileSync(join(dev, ".env.local"), "FIXTURE_TOOL_HOME=from-dev-env-local\n");
  writeFileSync(join(work, ".env.development.local"), "FIXTURE_GIT_TOKEN=from-next-env-file\n");
  if (windows) writeFileSync(join(work, ".env"), "https_proxy=lower-case-is-the-same-name-on-windows\n");
  assert.equal(commandEnvironment().FIXTURE_TOOL_HOME, fixture.user("tool-home"));
  globalThis.__sparkChatConfigFiles = [join(dev, ".env.local")];
  process.chdir(work);
  const env = commandEnvironment();
  assert.equal("FIXTURE_TOOL_HOME" in env, false, "electron/main.js's .env.local");
  assert.equal("FIXTURE_GIT_TOKEN" in env, false, "the env files Next.js loads from its working directory");
  if (windows) assert.equal("HTTPS_PROXY" in env, false, "Windows names are case-insensitive");
  assert.equal(env.FIXTURE_COMMENTED, fixture.user("commented"), "a commented-out line defines nothing");
});

test("outside the desktop app the environment at first load is the base: what tests or the server set later never arrives", () => {
  globalThis.__sparkChatLaunchEnvironment = moduleLaunch;
  process.env.FIXTURE_SERVER_SET = "set-after-load"; process.env.SPARK_HTTP_TOKEN = "cd".repeat(32);
  const env = commandEnvironment();
  assert.equal("FIXTURE_SERVER_SET" in env, false); assert.equal("SPARK_HTTP_TOKEN" in env, false);
  assert.ok(Object.keys(env).some(name => name.toUpperCase() === "PATH"));
});

test("run_command in PowerShell sees no configured name or value, and the user's own environment", { timeout: 60000 }, async () => {
  const fixture = desktop(), context = running(fixture.root);
  const { result } = await executeTool("run_command", { command: reportCommand(fixture.marker) }, context);
  assert.equal(result.exitCode, 0, "the report command failed");
  assertClean(JSON.parse(result.stdout), fixture);
});

test("a background command sees the same environment, plus PYTHONUNBUFFERED", { timeout: 90000 }, async () => {
  const fixture = desktop(), context = running(fixture.root);
  const args = { command: reportCommand(fixture.marker), background: true };
  let { result } = await executeTool("run_command", args, context);
  assert.equal(result.background, true);
  const pid = result.pid, deadline = Date.now() + 60000;
  let stdout = result.stdout;
  // The first response is allowed to be empty after ten seconds. Poll the same
  // process until it ends; never mistake startup latency for missing credentials.
  while (result.running && Date.now() < deadline) {
    ({ result } = await executeTool("run_command", args, context));
    assert.equal(result.poll, true, "polling must not start another process");
    if (pid !== null) assert.equal(result.pid, pid);
    stdout += result.stdout;
  }
  assert.equal(result.running, false, "the report command did not finish");
  assert.equal(result.exitCode, 0, "the report command failed");
  const report = JSON.parse(stdout);
  assertClean(report, fixture);
  assert.ok(report.names.includes("PYTHONUNBUFFERED"));
});

test("a development runtime spawn, in a project and without one, sees the same environment", { timeout: 60000 }, async () => {
  const fixture = desktop(), signal = new AbortController().signal;
  assertClean(JSON.parse(await runDevelopmentHelper(nodeExecutable, [reporter, fixture.marker], signal, fixture.root)), fixture);
  assertClean(JSON.parse(await runDevelopmentHelper(nodeExecutable, [reporter, fixture.marker], signal)), fixture);
});

test("a stdio MCP server gets the cleaned environment and only its own configured env, never another server's", { timeout: 60000 }, async () => {
  const fixture = desktop(), server = { name: "Environment check", transport: "stdio", command: nodeExecutable, url: "", cwd: "" };
  await saveMcpServer({ ...server, id: "envcheck", enabled: true, args: [join(fixtures, "mcp-env-server.mjs"), fixture.marker], env: { FIXTURE_MCP_OWN: `own-${fixture.marker}` } });
  await saveMcpServer({ ...server, id: "other", enabled: false, args: [join(fixtures, "mcp-server.mjs")], env: { FIXTURE_OTHER_SERVER_KEY: fixture.app("other-server") } });
  const { output: result } = await callMcpTool("envcheck", "environment", "{}");
  const report = JSON.parse(result.content[0].text);
  assertClean(report, { ...fixture, forbidden: [...fixture.forbidden, "SPARK_MCP_SERVERS", "FIXTURE_OTHER_SERVER_KEY"] }, { FIXTURE_MCP_OWN: `own-${fixture.marker}` });
});
