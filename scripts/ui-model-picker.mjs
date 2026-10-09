import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildDirectory, fakeProvider, tempWorkspace } from "../tests/helpers.mjs";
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
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Ollama · 192.168.1.94", LLM_TEST_TYPE: "openai", LLM_MODEL: longModel,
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
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], env: electronEnv });
  const page = await app.firstWindow();
  await page.route("**/api/models*", route => route.fulfill({ json: { defaultModel: longModel, endpoints: [
    { id: "local", label: "Local (llama.cpp)", type: "openai", baseUrl: provider.url, models: [], error: "fetch failed" },
    { id: "test", label: "Ollama · 192.168.1.94", type: "ollama", baseUrl: provider.url, models },
    { id: "lan2", label: "Ollama · 192.168.1.235", type: "ollama", baseUrl: provider.url, models },
    { id: "nvidia", label: "NVIDIA Inference", type: "openai", baseUrl: provider.url, models: cloudModels }
  ] } }));
  await page.reload(); await page.getByRole("button", { name: "Model", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Choose model" });
  await dialog.getByText("Offline", { exact: true }).waitFor();
  assert.equal(await dialog.getByRole("option").count(), 0);
  await dialog.getByRole("button", { name: "Expand Ollama · 192.168.1.94", exact: true }).click();
  await dialog.getByRole("button", { name: "Expand Ollama · 192.168.1.235", exact: true }).click();
  assert.equal(await dialog.getByRole("option").count(), 18);
  const cloud = dialog.getByRole("group", { name: "NVIDIA Inference", exact: true });
  await cloud.getByRole("button", { name: "Expand NVIDIA Inference", exact: true }).click();
  assert.equal(await cloud.getByRole("option").count(), 246);
  await cloud.getByRole("button", { name: "Collapse NVIDIA Inference", exact: true }).click();
  assert.equal(await cloud.getByRole("option").count(), 0);
  const local = dialog.getByRole("group", { name: "Ollama · 192.168.1.94", exact: true });
  await local.getByRole("button", { name: "Collapse Ollama · 192.168.1.94", exact: true }).click();
  assert.equal(await local.getByRole("option").count(), 0);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.ok(await dialog.getByRole("option").evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth)));
  await dialog.getByLabel("Search models").fill("192.168.1.235"); assert.equal(await dialog.getByRole("group").count(), 1);
  await dialog.getByLabel("Search models").fill("QWEN3.6");
  assert.equal(await dialog.getByRole("group").count(), 3);
  assert.equal(await dialog.getByRole("option").count(), 5, "partial names find local and cloud models, including collapsed groups");
  assert.equal(await cloud.getByRole("option").count(), 1);
  await cloud.getByRole("button", { name: "Collapse NVIDIA Inference", exact: true }).click();
  assert.equal(await cloud.getByRole("option").count(), 0);
  await dialog.getByLabel("Search models").fill("grok");
  assert.equal(await cloud.getByRole("option").count(), 1);
  await dialog.getByLabel("Search models").press("ArrowDown"); await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  const selected = page.getByRole("button", { name: "Model", exact: true });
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
