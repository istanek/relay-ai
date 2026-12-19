import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, log = "", holdSearch = false, releaseSearch;
const errors = [], searches = [], key = "test-ui-ollama-key";
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.url === "/mock-search") {
    searches.push({ body, authorization: request.headers.authorization });
    if (holdSearch) await new Promise(resolve => { releaseSearch = resolve; });
    if (request.headers.authorization !== `Bearer ${key}`) { response.writeHead(401); response.end("Rejected test fixture key"); return; }
    response.end(JSON.stringify({ results: [{ title: "Fixture source", url: "https://example.com/research", content: "Isolated search evidence." }] })); return;
  }
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Ollama search test" }, finish_reason: "stop" }] }));
  const result = body.messages.findLast(message => message.role === "tool" && message.name === "web_search");
  if (!result) return reply(response, { calls: [{ name: "web_search", args: { query: "Ollama integration fixture", count: 2 } }] });
  const evidence = JSON.parse(result.content);
  assert.equal(evidence.provider, "ollama"); assert.equal(evidence.results[0].snippet, "Isolated search evidence.");
  assert.ok(!JSON.stringify(body).includes(key));
  return reply(response, { content: "Search returned fixture evidence." });
}, { metadata: true });

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
    SPARK_TEST_OLLAMA_SEARCH_URL: new URL("/mock-search", provider.url).href, SEARCH_PROVIDER: "duckduckgo", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Test provider", LLM_TEST_TYPE: "openai", LLM_MODEL: "test-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, ["--import", pathToFileURL(join(root, "tests/fixtures/ollama-search-fetch.mjs")).href,
    join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated UI server must start.");
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")],
    cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  const settings = () => page.getByRole("region", { name: "Settings", exact: true });
  // 2026-12-19, the redesign of 3.3.0 split the section "Jev, X & search" in two (app/SettingsNavigation.tsx): web and
  // X search are in "Search", Jev in "Answer checks". The search provider and its key are reached through "Search".
  async function openSettings() {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await settings().getByRole("navigation", { name: "Settings sections", exact: true }).getByRole("button", { name: "Search", exact: true }).click();
    await settings().getByLabel("Search provider", { exact: true }).waitFor();
  }
  // The footer's note is a status of its own in the redesigned Settings (app/AgentSettings.tsx, the footer), so Settings
  // is never without one: where this check counted no status at all, it now reads every status Settings shows. With
  // an unsaved search key that is the footer's sentence alone, and no test result beside it.
  const statuses = () => settings().getByRole("status").allTextContents();
  // Save settings keeps the editor open on what was saved: the footer says so and offers Done in its place, which
  // closes it (app/AgentSettings.tsx: save() closes only from the leave bar). Until 3.2.0 a successful save closed
  // Settings by itself. Done is there only once nothing is unsaved.
  async function saveAndClose() {
    await settings().getByRole("button", { name: "Save settings", exact: true }).click();
    await settings().getByRole("status").filter({ hasText: /^Settings saved\.$/ }).waitFor();
    await settings().getByRole("button", { name: "Done", exact: true }).click();
    await settings().waitFor({ state: "hidden" });
  }
  const saved = async () => (await (await sessionFetch(env, base + "/api/agent-settings")).json());
  await openSettings();
  await settings().getByLabel("Search provider", { exact: true }).selectOption("ollama");
  const keyInput = () => settings().getByLabel("Ollama search API key", { exact: true });
  assert.equal(await keyInput().getAttribute("placeholder"), "Enter API key");
  await keyInput().fill("test-wrong-key");
  await settings().getByRole("button", { name: "Test Ollama search", exact: true }).click();
  await settings().getByRole("status").filter({ hasText: "rejected the API key" }).waitFor();
  await keyInput().fill(key);
  assert.deepEqual(await statuses(), ["Unsaved changes in Search"]);
  await settings().getByRole("button", { name: "Test Ollama search", exact: true }).click();
  await settings().getByRole("status").filter({ hasText: "Connected to Ollama web search" }).waitFor();
  assert.equal((await saved()).connections.searchProvider, "duckduckgo");
  assert.equal((await saved()).connections.ollamaSearchKeyConfigured, false);

  // Editing the draft invalidates a pending response even if the server finishes.
  holdSearch = true;
  await settings().getByRole("button", { name: "Test Ollama search", exact: true }).click();
  for (let attempt = 0; !releaseSearch && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(releaseSearch);
  await keyInput().fill("test-replacement-key");
  holdSearch = false; releaseSearch(); releaseSearch = undefined;
  await page.waitForTimeout(200);
  assert.deepEqual(await statuses(), ["Unsaved changes in Search"]);
  assert.equal(await settings().getByRole("button", { name: "Test Ollama search", exact: true }).isEnabled(), true);
  await keyInput().fill(key);
  await saveAndClose();
  const configured = await saved();
  assert.equal(configured.connections.searchProvider, "ollama"); assert.equal(configured.connections.ollamaSearchKeyConfigured, true);
  assert.ok(!JSON.stringify(configured).includes(key));

  await openSettings(); assert.equal(await keyInput().inputValue(), "");
  assert.match(await keyInput().getAttribute("placeholder"), /Saved/);
  await settings().getByRole("button", { name: "Test Ollama search", exact: true }).click();
  await settings().getByRole("status").filter({ hasText: "Connected to Ollama web search" }).waitFor();
  await keyInput().scrollIntoViewIfNeeded();
  const capture = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  const output = join(root, "tests/.tmp/ui-ollama-search"); mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "settings.png"), Buffer.from(capture, "base64"));
  await settings().getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Search the web using the configured provider.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Search returned fixture evidence.", { exact: true }).waitFor({ timeout: 30000 });
  assert.ok(searches.some(({ body, authorization }) => body.query === "Ollama integration fixture" && body.max_results === 2 && authorization === `Bearer ${key}`));
  await page.waitForFunction(() => document.querySelector("textarea.sp-input")?.disabled === false);
  await openSettings(); await settings().getByRole("button", { name: "Remove saved key", exact: true }).click();
  await settings().getByLabel("Search provider", { exact: true }).selectOption("duckduckgo");
  await saveAndClose();
  assert.equal((await saved()).connections.ollamaSearchKeyConfigured, false);
  assert.deepEqual(errors, []);
  console.log("PASS: Ollama search UI, unsaved/saved key tests, errors, stale-response cancellation, private persistence, agent web_search and key removal; isolated mocks only.");
} catch (error) { console.error(log.slice(-5000)); throw error; }
finally {
  releaseSearch?.();
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
