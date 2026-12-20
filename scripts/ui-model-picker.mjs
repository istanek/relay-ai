import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const longModel = "hf.co/Unrestricted/Gemma4-26B-A4B-Uncensored-HauhauCS-Balanced:Q4_K_M";
const models = [longModel, "qwen3.6:27b", "pixtral-fixed:latest", "glm-ocr:latest", "nemotron3:33b", "gemma4:31b", "qwen3.6:35b", "nemotron-3-ultra:cloud", "qwen3-vl:30b"];
const cloudModels = ["xai/xai/grok-4.6", "qwen/qwen3.6-27b", ...Array.from({ length: 244 }, (_, index) => `provider/model-${index + 1}`)];
const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: models.map(id => ({ id })) })), { metadata: true });
let app, server;
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
    // All four the route mock below shows, configured for real. Choosing a model now writes it to the active bot,
    // and saveBot resolves the endpoint - so a model from an endpoint that exists only in the browser mock can
    // never stick, and the keyboard assertion below could not have passed since that landed. The list the picker
    // draws is still the mock's; this is only so the choice can be saved.
    LLM_ENDPOINTS: "local,test,lan2,nvidia", LLM_MODEL: longModel,
    LLM_LOCAL_URL: provider.url, LLM_LOCAL_LABEL: "Local (llama.cpp)", LLM_LOCAL_TYPE: "openai",
    LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Ollama · 192.168.1.94", LLM_TEST_TYPE: "openai",
    LLM_LAN2_URL: provider.url, LLM_LAN2_LABEL: "Ollama · 192.168.1.235", LLM_LAN2_TYPE: "openai",
    LLM_NVIDIA_URL: provider.url, LLM_NVIDIA_LABEL: "NVIDIA Inference", LLM_NVIDIA_TYPE: "openai",
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", X_SEARCH_ENDPOINT: "" };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/.test(key)) delete env[key];
  Object.assign(env, standaloneSession(`http://127.0.0.1:${port}`).env);
  let log = "";
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  const url = `http://127.0.0.1:${port}`;
  for (let count = 0; count < 100; count++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, url)).ok) break; } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") }; delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  const page = await app.firstWindow();
  await page.route("**/api/models*", route => route.fulfill({ json: { defaultModel: longModel, endpoints: [
    { id: "local", label: "Local (llama.cpp)", type: "openai", baseUrl: provider.url, models: [], error: "fetch failed" },
    { id: "test", label: "Ollama · 192.168.1.94", type: "ollama", baseUrl: provider.url, models },
    { id: "lan2", label: "Ollama · 192.168.1.235", type: "ollama", baseUrl: provider.url, models },
    { id: "nvidia", label: "NVIDIA Inference", type: "openai", baseUrl: provider.url, models: cloudModels }
  ] } }));
  await page.reload(); await page.getByRole("button", { name: "Model", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Choose model" });
  // Only the model list. The dialog also carries the reasoning-effort select, and its seven native <option>
  // elements have the same ARIA role as a model row - so an unscoped count here read 7 where it wanted 0 and
  // blamed the machine's model folder.
  const options = dialog.locator(".sp-model-options");
  await dialog.getByText("Offline", { exact: true }).waitFor();
  const firstGroup = dialog.getByRole("group", { name: "Ollama · 192.168.1.94", exact: true });
  assert.equal(await firstGroup.getByRole("option").count(), 9, "The first online connection opens automatically");
  await firstGroup.getByRole("button", { name: "Collapse Ollama · 192.168.1.94", exact: true }).click();
  assert.equal(await options.getByRole("option").count(), 0);
  await dialog.getByRole("button", { name: "Expand Ollama · 192.168.1.94", exact: true }).click();
  await dialog.getByRole("button", { name: "Expand Ollama · 192.168.1.235", exact: true }).click();
  assert.equal(await options.getByRole("option").count(), 18);
  const cloud = dialog.getByRole("group", { name: "NVIDIA Inference", exact: true });
  await cloud.getByRole("button", { name: "Expand NVIDIA Inference", exact: true }).click();
  assert.equal(await cloud.getByRole("option").count(), 246);
  assert.equal(await options.getByRole("option").count(), 264);
  await cloud.getByRole("button", { name: "Collapse NVIDIA Inference", exact: true }).click();
  assert.equal(await cloud.getByRole("option").count(), 0);
  const local = dialog.getByRole("group", { name: "Ollama · 192.168.1.94", exact: true });
  await local.getByRole("button", { name: "Collapse Ollama · 192.168.1.94", exact: true }).click();
  assert.equal(await local.getByRole("option").count(), 0);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.ok(await options.getByRole("option").evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth)));
  await dialog.getByLabel("Search models").fill("192.168.1.235"); assert.equal(await dialog.getByRole("group").count(), 1);
  await dialog.getByLabel("Search models").fill("QWEN3.6");
  assert.equal(await dialog.getByRole("group").count(), 3);
  assert.equal(await options.getByRole("option").count(), 5, "partial names find local and cloud models, including collapsed groups");
  assert.equal(await cloud.getByRole("option").count(), 1);
  await cloud.getByRole("button", { name: "Collapse NVIDIA Inference", exact: true }).click();
  assert.equal(await cloud.getByRole("option").count(), 0);
  await dialog.getByLabel("Search models").fill("grok");
  assert.equal(await cloud.getByRole("option").count(), 1);
  await dialog.getByLabel("Search models").press("ArrowDown"); await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  const selected = page.getByRole("button", { name: "Model", exact: true });
  // The dialog hides on the click; the choice is a round trip to /api/bots, because the model lives on the bot.
  // Reading the trigger straight after the dialog closed was a race this check used to lose.
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent?.includes("grok-4.6"));
  assert.match(await selected.textContent(), /grok-4.6/); assert.match(await selected.textContent(), /NVIDIA Inference/);
  await selected.click();
  assert.equal(await cloud.getByRole("option").count(), 0, "large groups reopen collapsed even with a selected model");
  await dialog.getByLabel("Search models").fill("not-found"); await dialog.getByText("No matching models.").waitFor();
  await dialog.getByLabel("Search models").fill("");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  const output = join(root, "tests/.tmp/ui-artifacts"); mkdirSync(output, { recursive: true }); writeFileSync(join(output, "models-long.png"), Buffer.from(png, "base64"));
  await dialog.getByLabel("Search models").press("Escape"); await dialog.waitFor({ state: "hidden" });
  console.log("Model picker: 264 models across three connections, collapse/expand, global partial search, keyboard selection, offline state and no horizontal overflow passed.");
} finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
