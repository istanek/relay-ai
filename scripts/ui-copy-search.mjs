import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const prompt = "Zkopíruj tento dotaz.\nDruhý řádek: <hello> & čárky.", answer = "## Odpověď\n\nText s **Markdownem**.\n\n```js\nconst n = 42;\n```";
let app, server, page, url, slowStarted, releaseSlow;
const errors = [], output = join(root, "tests/.tmp/ui-copy-search");
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Copy test" }, finish_reason: "stop" }] }));
  return reply(response, { content: answer, thinking: "This reasoning must not be copied with the answer." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
  SPARK_MCP_SERVERS: "", LLAMA_MODEL_DIRS: join(temp.path, "no-models"), LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test", LLM_MODEL: "test-model", LLM_TEST_MODEL: "", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "";
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  for (let i = 0; i < 100; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") }; delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  // Spy on the clipboard boundary; never inspect or change the user's OS clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async value => {
      if (window.rejectCopy) throw new Error("Fixture clipboard failure"); window.copiedText = value;
    } } });
  });
  await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "light" }) });
  await page.reload(); await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt); await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Copy response", exact: true }).waitFor(); await page.getByRole("button", { name: "Send message" }).waitFor();
  for (const [label, expected] of [["Copy prompt", prompt], ["Copy response", answer]]) {
    const button = page.getByRole("button", { name: label, exact: true }); await button.click();
    assert.equal(await page.evaluate(() => window.copiedText), expected); assert.equal(await button.innerText(), "Copied");
  }
  await shot("copy-light.png");
  await page.evaluate(() => { window.rejectCopy = true; }); await page.getByRole("button", { name: "Copy prompt", exact: true }).click();
  await page.getByRole("button", { name: "Copy prompt", exact: true }).getByText("Copy failed", { exact: true }).waitFor();
  await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
  await page.reload(); await page.locator(".sp-rail-row").filter({ hasText: "Copy test" }).click();
  await page.getByRole("button", { name: "Copy response", exact: true }).click(); assert.equal(await page.evaluate(() => window.copiedText), answer);
  await shot("copy-dark.png");

  let notifySlow;
  slowStarted = new Promise(resolve => { notifySlow = resolve; });
  await page.route("**/api/model-recommendations*", route => route.fulfill({ status: 503, json: { error: "Catalog disabled in this isolated search test." } }));
  await page.route("**/api/model-library?*", async route => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get("search") === "slow") { const gate = new Promise(resolve => { releaseSlow = resolve; }); notifySlow(); await gate; }
    const data = q.has("repo") ? { repo: q.get("repo"), revision: "a".repeat(40), files: [{ path: "model.gguf", bytes: 128 }] }
      : { models: q.get("search") === "empty" ? [] : [{ id: `example/${q.get("search")}-GGUF`, downloads: 42, gated: false }] };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(data) }).catch(() => {});
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Local models", exact: true }).click();
  // Search is always open in Get models; a result opens the review step in place, and its breadcrumb comes back.
  await settings.getByRole("tab", { name: /^Get models/ }).click();
  const input = settings.getByRole("textbox", { name: "Search Hugging Face", exact: true }), results = settings.locator(".sp-hub-search-results");
  // The redesigned Settings navigation has a section named "Search" (app/SettingsNavigation.tsx), so the button beside
  // the field is asked for inside the Local models page, as scripts/ui-local-models-page.mjs does; it is still the only one there.
  const searchButton = settings.locator(".sp-lm").getByRole("button", { name: "Search", exact: true });
  const search = async query => { await input.fill(query); await searchButton.click(); };
  await search("first"); await results.getByRole("button", { name: /example\/first-GGUF/ }).waitFor();
  await results.getByText("Search results (1)", { exact: true }).waitFor();
  await shot("search-results.png");
  await results.getByRole("button", { name: /example\/first-GGUF/ }).click(); await settings.getByRole("combobox", { name: "GGUF file" }).waitFor();
  assert.equal(await input.isVisible(), false, "the review replaces the search in place");
  await settings.getByRole("button", { name: "Get models", exact: true }).click();
  await results.getByRole("button", { name: /example\/first-GGUF/ }).waitFor(); assert.equal(await input.inputValue(), "first", "back keeps the search");
  await settings.getByRole("button", { name: "Clear Hugging Face search", exact: true }).click();
  assert.equal(await input.inputValue(), ""); assert.equal(await results.count(), 0); assert.equal(await input.evaluate(node => node === document.activeElement), true);
  await search("again"); await results.getByRole("button", { name: /example\/again-GGUF/ }).waitFor(); await input.fill(""); assert.equal(await results.count(), 0);
  await search("slow"); await slowStarted; await input.fill(""); releaseSlow(); await page.waitForTimeout(150);
  assert.equal(await results.count(), 0, "A cancelled late response cannot repopulate a cleared search");
  assert.equal(await searchButton.isDisabled(), true);
  await search("fresh"); await results.getByRole("button", { name: /example\/fresh-GGUF/ }).waitFor();
  // The format filter chooses the runtimes on offer; changing it starts a new search.
  await settings.getByRole("button", { name: "Other servers · Safetensors", exact: true }).click();
  assert.equal(await settings.getByRole("combobox", { name: "Model runtime", exact: true }).inputValue(), "vllm"); assert.equal(await results.count(), 0);
  await search("empty"); await results.getByText("No models found. Try another name.", { exact: true }).waitFor();
  await settings.getByRole("tab", { name: /^Installed/ }).click(); assert.equal(await input.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log("PASS: exact multiline prompt and Markdown response copied without reasoning; copy failure feedback; historical chat and both themes; search results, review step and back, clear field/button, late response cancellation, format changes and empty results.");
} catch (error) { if (app) await shot("failure.png").catch(() => {}); throw error; }
finally {
  releaseSlow?.();
  if (app) await app.close(); if (server?.exitCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; } await provider.close(); temp.cleanup();
}
