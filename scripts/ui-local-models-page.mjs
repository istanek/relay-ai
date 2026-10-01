import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { fakeProvider, tempWorkspace } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Settings > Local models as three views: Installed (running card, window control, rows with Details),
// Get models (transfers, recommendations, search, files already here, review in place) and Advanced.
// Every API the page reads is a fixture: no model, runtime, download or inference is touched.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace(), GiB = 1024 ** 3;
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-local-models-page"); mkdirSync(output, { recursive: true });
const library = "C:\\Users\\fixture\\AppData\\Roaming\\RTX SPARK AI\\agent\\models";
const models = [
  { file: `${library}\\unsloth\\Qwen3-Coder-Next-GGUF\\3f9a1c2e7b4d\\Qwen3-Coder-Next-UD-Q3_K_XL\\Qwen3-Coder-Next-UD-Q3_K_XL.gguf`, name: "Qwen3-Coder-Next-UD-Q3_K_XL", bytes: 33.8 * GiB, architecture: "qwen3next", trainedContext: 262144,
    loaded: true, server: "llama-server.exe", format: "gguf", availability: "loadable", deleteDirectory: `${library}\\unsloth\\Qwen3-Coder-Next-GGUF\\3f9a1c2e7b4d\\Qwen3-Coder-Next-UD-Q3_K_XL`,
    imageSupport: { status: "unavailable", canPrepare: false, reason: "This model revision does not provide an image projector. It remains available for text; use a vision model for image input." } },
  { file: `${library}\\ThinkingCap\\ThinkingCap-Qwen3.8-27B-GGUF\\a1b2c3d4e5f6\\ThinkingCap-Qwen3.8-27B-Q4_K_M\\ThinkingCap-Qwen3.8-27B-Q4_K_M.gguf`, name: "ThinkingCap-Qwen3.8-27B-Q4_K_M", bytes: 16.6 * GiB, architecture: "qwen35", trainedContext: 262144,
    loaded: false, server: "llama-server.exe", format: "gguf", availability: "loadable", deleteDirectory: `${library}\\ThinkingCap\\ThinkingCap-Qwen3.8-27B-GGUF\\a1b2c3d4e5f6\\ThinkingCap-Qwen3.8-27B-Q4_K_M`,
    imageSupport: { status: "unprepared", canPrepare: true, reason: "A matching image component can be prepared from the pinned repository." } },
  { file: "D:\\LM Studio\\models\\Laguna\\Laguna-XS-2.1-Q4_K_M.gguf", name: "Laguna-XS-2.1-Q4_K_M", bytes: 18.9 * GiB, architecture: "laguna", trainedContext: 131072, loaded: false, server: "llama-server.exe",
    format: "gguf", availability: "loadable", external: true, imageSupport: { status: "unavailable", canPrepare: false, reason: "Imported model; source pairing is unverified." } },
  { file: `${library}\\nvidia\\Nemotron-Nano-12B-v3-NVFP4\\9e8d7c6b5a49\\safetensors`, name: "nvidia/Nemotron-Nano-12B-v3-NVFP4", bytes: 8.2 * GiB, architecture: "nemotron_h", trainedContext: 131072, loaded: false, server: "",
    format: "safetensors", availability: "external-server", quantization: "NVFP4", repo: "nvidia/Nemotron-Nano-12B-v3-NVFP4", deleteDirectory: `${library}\\nvidia\\Nemotron-Nano-12B-v3-NVFP4\\9e8d7c6b5a49\\safetensors`,
    reason: "These Safetensors weights are stored on this device. The managed llama.cpp server loads GGUF only. Use a separate inference server that supports this model's architecture and quantization, or download a GGUF variant for native Windows use." },
];
const server = { running: true, occupied: true, ours: true, pid: 18244, port: 8080, model: models[0].name, baseUrl: "http://127.0.0.1:8080/v1", loading: null, error: null, restoring: false, supportsImages: false, contextTokens: 32768, slots: 1, launchedContext: 32768 };
let facts = { setting: 32768, legacy: null, agent: 32768, model: models[0].name, trained: 262144, launched: 32768, reported: 32768, slots: 1, memory: { baseBytes: 40.6 * GiB, perToken: 24576, budget: 89.6 * GiB }, checkpointMinStep: null, kind: "hybrid" };
const connection = { id: "local_llama", label: "Local · llama.cpp", baseUrl: server.baseUrl, type: "openai", model: "", contextTokens: 32768, keyConfigured: false, reasoning: "auto", localServer: true };
const hardware = { checkedAt: Date.now(), platform: "win32", arch: "arm64", cpu: "Fixture ARM CPU", ramTotal: 128 * GiB, ramAvailable: 71 * GiB, diskFree: 1400 * GiB, gpus: [{ name: "NVIDIA RTX Spark N1X (fixture)", total: 16 * GiB, free: 14 * GiB, unified: true }], notes: ["CPU and GPU share system memory. RAM and GPU memory are counted once; the GPU allocation limit is not measured."] };
const fit = (bytes, extra = {}) => ({ status: "caution", title: "May fit, with limitations", reasons: ["The estimate reserves 30% of unified memory for the system. This is a planning allowance, not a measured GPU allocation limit.", "Context-cache memory could not be estimated reliably for this model/runtime. The displayed minimum excludes that cache; actual use can be higher."],
  suggestions: ["Check the model card and runtime requirements. A shorter context generally needs less cache memory."], hardware, downloadBytes: bytes, weightBytes: bytes, contextTokens: 32768, kvBytes: null, overheadBytes: bytes * .2, estimatedBytes: null,
  memoryBudget: 89.6 * GiB, memoryLabel: "Shared memory planning budget", diskEnough: true, alternatives: [], ...extra });
const catalog = [
  { id: "qwen38-27b", name: "Qwen3.8 27B", repo: "unsloth/Qwen3.8-27B-GGUF", file: "Qwen3.8-27B-UD-Q4_K_M.gguf", bytes: 16.9 * GiB },
  { id: "qwen36-35b", name: "Qwen3.6 35B-A3B", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf", bytes: 21.9 * GiB },
].map(entry => ({ ...entry, error: "", manifest: { repo: entry.repo, revision: "3f9a1c2e7b4d".padEnd(40, "0"), files: [{ path: entry.file, bytes: entry.bytes }, { path: entry.file.replace("UD-Q4_K_M", "UD-Q3_K_XL"), bytes: entry.bytes * .77 }] },
  assessment: fit(entry.bytes, { imageComponent: { file: "mmproj-F16.gguf", bytes: .9 * GiB }, downloadBytes: entry.bytes + .9 * GiB, alternatives: [{ file: entry.file.replace("UD-Q4_K_M", "UD-Q3_K_XL"), bytes: entry.bytes * .77 }] }) }));
const day = 24 * 3600 * 1000, now = Date.now();
const downloads = [
  { id: "active", repo: "unsloth/Qwen3.8-27B-GGUF", kind: "model", status: "downloading", phase: "model", downloaded: 7.6 * GiB, total: 16.9 * GiB, file: "Qwen3.8-27B-UD-Q4_K_M.gguf", destination: `${library}\\unsloth\\Qwen3.8-27B-GGUF\\c0ffee000000\\Qwen3.8-27B-UD-Q4_K_M`, error: "", created: now - 600000 },
  { id: "h1", repo: "unsloth/Qwen3-Coder-Next-GGUF", status: "completed", downloaded: 33.8 * GiB, total: 33.8 * GiB, file: "Qwen3-Coder-Next-UD-Q3_K_XL.gguf", destination: models[0].deleteDirectory, error: "", created: now - 10 * day },
  { id: "h2", repo: "unsloth/Qwen3.8-27B-GGUF", kind: "image-support", status: "interrupted", downloaded: .3 * GiB, total: .9 * GiB, file: "mmproj-F16.gguf", destination: "", error: "Network timeout after 3 retries.", created: now - 11 * day },
  { id: "h3", repo: "ThinkingCap/ThinkingCap-Qwen3.8-27B-GGUF", status: "completed", downloaded: 16.6 * GiB, total: 16.6 * GiB, file: "ThinkingCap-Qwen3.8-27B-Q4_K_M.gguf", destination: models[1].deleteDirectory, error: "", created: now - 12 * day },
  { id: "h4", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", status: "cancelled", downloaded: 4.1 * GiB, total: 21.9 * GiB, file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf", destination: "", error: "Download cancelled.", created: now - 13 * day },
  { id: "h5", repo: "nvidia/Nemotron-Nano-12B-v3-NVFP4", status: "completed", downloaded: 8.2 * GiB, total: 8.2 * GiB, file: "model-00003-of-00003.safetensors", destination: models[3].deleteDirectory, error: "", created: now - 15 * day },
  { id: "h6", repo: "unsloth/gpt-oss-120b-GGUF", status: "failed", downloaded: 2 * GiB, total: 62 * GiB, file: "gpt-oss-120b-UD-Q4_K_XL-00001-of-00002.gguf", destination: "", error: "Not enough disk space.", created: now - 16 * day },
  { id: "h7", repo: "unsloth/Qwen3-0.6B-GGUF", status: "completed", downloaded: .4 * GiB, total: .4 * GiB, file: "Qwen3-0.6B-Q4_K_M.gguf", destination: `${library}\\unsloth\\Qwen3-0.6B-GGUF\\x`, error: "", created: now - 20 * day },
  { id: "h8", repo: "unsloth/Qwen3-1.7B-GGUF", status: "completed", downloaded: 1.1 * GiB, total: 1.1 * GiB, file: "Qwen3-1.7B-Q4_K_M.gguf", destination: `${library}\\unsloth\\Qwen3-1.7B-GGUF\\x`, error: "", created: now - 21 * day },
];
const libraryState = { settings: { directory: library, llamaExecutable: "C:\\Users\\fixture\\AppData\\Roaming\\RTX SPARK AI\\agent\\runtimes\\llama.cpp\\b11064-cuda-arm64\\llama-server.exe", runtimeInstalled: true, tokenConfigured: true,
  native: { platform: "win32", arch: "arm64", automatic: true, install: { phase: "idle", message: "", downloaded: 0, total: 0 } } }, downloads,
  externalModels: [{ file: "D:\\LM Studio\\models\\openai\\gpt-oss-20b-MXFP4.gguf", name: "gpt-oss-20b-MXFP4.gguf", bytes: 12.1 * GiB }, { file: "D:\\LM Studio\\models\\Qwen\\Qwen3-8B-Q4_K_M.gguf", name: "Qwen3-8B-Q4_K_M.gguf", bytes: 4.7 * GiB, hidden: true }] };
const results = [["unsloth/Qwen3-Coder-Next-GGUF", 412380], ["unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF", 1208114], ["Qwen/Qwen3-Coder-Next-GGUF", 96522], ["bartowski/Qwen_Qwen3-Coder-30B-A3B-Instruct-GGUF", 88740], ["lmstudio-community/Qwen3-Coder-Next-GGUF", 41903, true]]
  .map(([id, count, gated]) => ({ id, downloads: count, gated: Boolean(gated) }));
let app, serverProcess, page, log = "", windowSaves = 0, loads = 0, recommendationRequests = 0, fitChecks = 0;
const errors = [];
const provider = await fakeProvider((_body, response, _n, request) => { assert.equal(request.method, "GET", "This check must not run inference"); response.end(JSON.stringify({ data: [{ id: "test-model" }] })); }, { metadata: true });
const evaluate = expression => page.evaluate(expression);
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  serverProcess = spawn(process.execPath, [join(root, process.env.SPARK_BUILD_DIR || ".next-preview", "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  serverProcess.stdout.on("data", bytes => log += bytes); serverProcess.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) { if (serverProcess.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  await sessionFetch(env, base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "light" }) });
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(document, "hidden", { get: () => false }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/model-recommendations*", route => { recommendationRequests++; return route.fulfill({ json: { hardware, models: catalog, suggestedId: "qwen36-35b", checkedAt: Date.now() } }); });
  await page.route(/\/api\/local-models(?:\?.*)?$/, route => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") { loads++; return route.fulfill({ status: 409, json: { error: "Fixture: loading is not part of this check." } }); }
    if (route.request().method() !== "GET") return route.fulfill({ status: 409, json: { error: "Fixture: stopping is not part of this check." } });
    if (url.searchParams.get("window") === "1") return route.fulfill({ json: { window: facts } });
    return route.fulfill({ json: url.searchParams.get("status") === "1" ? { server, connection } : { models, server, connection } });
  });
  await page.route("**/api/local-models/window", route => {
    windowSaves++; const { contextTokens } = route.request().postDataJSON();
    facts = { ...facts, setting: contextTokens, legacy: null };
    return route.fulfill({ json: { connection: { ...connection, contextTokens }, window: facts } });
  });
  await page.route("**/api/model-library?*", route => {
    const query = new URL(route.request().url()).searchParams, repo = query.get("repo");
    if (repo) return route.fulfill({ json: catalog.find(item => item.repo === repo)?.manifest ?? { repo, revision: "a".repeat(40), files: [{ path: "model-Q4_K_M.gguf", bytes: 18 * GiB }] } });
    return route.fulfill({ json: { models: results } });
  });
  await page.route("**/api/model-library", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: libraryState });
    const body = route.request().postDataJSON();
    if (body.action === "check-fit") { fitChecks++; return route.fulfill({ json: { assessment: catalog.find(item => item.repo === body.repo)?.assessment ?? fit(18 * GiB) } }); }
    throw new Error(`Unexpected library action ${body.action}`);
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 960));
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Local models", exact: true }).click();
  const tab = name => settings.getByRole("tab", { name });
  const status = settings.locator(".sp-local-status");
  await status.filter({ hasText: "Serving Qwen3-Coder-Next-UD-Q3_K_XL on port 8080" }).waitFor();

  // Installed opens first: the card holds the only Reload and Stop, each row one action and one Details.
  assert.equal(await settings.getByRole("tab").count(), 3);
  assert.equal(await tab(/^Installed/).getAttribute("aria-selected"), "true");
  assert.match(await tab(/^Installed/).innerText(), /Installed\s*4/);
  for (const [name, count] of [["Reload", 1], ["Stop", 1], ["Load", 2], ["Loading…", 0]]) assert.equal(await settings.getByRole("button", { name, exact: true }).count(), count, name);
  assert.equal(await settings.locator(".sp-local-status").count(), 1);
  assert.match(await status.innerText(), /selected for Spark|starts with the app/);
  const card = settings.getByRole("region", { name: "Running model", exact: true }), windowSelect = card.getByRole("combobox", { name: "Server context window", exact: true });
  assert.equal(await windowSelect.inputValue(), "32768");
  await card.getByText(/Runs with 32,768 tokens, set by the Server context window · model maximum 262,144 · memory fits about/).waitFor();
  assert.deepEqual(await windowSelect.locator("option").allTextContents(), ["Agent setting (32k)", "32k", "64k", "128k", "256k · model maximum", "512k · model stops at 256k", "1M · model stops at 256k"]);
  await card.getByText(/Memory ≈ 41\.\d GiB of the 89\.6 GiB budget at 32,768 tokens/).waitFor();
  const footer = page.locator(".sp-settings-content > footer");
  assert.match(await footer.innerText(), /Model changes apply immediately\.\s*Done/); assert.equal(await footer.getByRole("button", { name: "Save settings" }).count(), 0);
  const list = settings.getByRole("list", { name: "Downloaded models", exact: true }), row = name => list.locator(":scope > li").filter({ hasText: name });
  assert.equal(await list.locator(":scope > li").count(), 4);
  assert.equal(await row("Qwen3-Coder-Next").getByText("Running", { exact: true }).count(), 1);
  assert.equal(await row("Nemotron").getByRole("button", { name: "Load", exact: true }).count(), 0, "Safetensors cannot be loaded here");
  await row("Nemotron").getByText("Needs a separate server", { exact: true }).waitFor();
  await row("Laguna").getByText("External file", { exact: true }).waitFor();
  const details = row("ThinkingCap").getByRole("button", { name: "Details for ThinkingCap-Qwen3.8-27B-Q4_K_M", exact: true });
  assert.equal(await details.getAttribute("aria-expanded"), "false");
  assert.equal(await row("ThinkingCap").getByRole("group", { name: /Image support for/ }).isVisible(), false, "closed Details stay mounted but hidden");
  // The image chip opens Details at the image section.
  await row("ThinkingCap").getByRole("button", { name: "Text only · add images", exact: true }).click();
  assert.equal(await details.getAttribute("aria-expanded"), "true");
  await row("ThinkingCap").getByRole("button", { name: "Prepare image support", exact: true }).waitFor();
  await row("ThinkingCap").getByText("Loads with 32,768 tokens (server context window)", { exact: true }).waitFor();
  await row("Laguna").getByRole("button", { name: /^Details for/ }).click();
  await row("Laguna").getByText("Loads with 32,768 tokens (server context window)", { exact: true }).waitFor();
  await row("Laguna").getByRole("button", { name: "Hide Laguna-XS-2.1-Q4_K_M from the list", exact: true }).waitFor();
  await row("Laguna").getByRole("button", { name: /^Details for/ }).click();
  await row("Qwen3-Coder-Next").getByRole("button", { name: /^Details for/ }).click();
  await row("Qwen3-Coder-Next").getByText("Stop the model to delete it.", { exact: true }).waitFor();
  assert.equal(await row("Qwen3-Coder-Next").getByRole("button", { name: /Delete .* from library/ }).count(), 0);
  await row("Qwen3-Coder-Next").getByRole("button", { name: /^Details for/ }).click();
  // Delete opens the same confirmation as before; Cancel keeps the model.
  await row("ThinkingCap").getByRole("button", { name: "Delete ThinkingCap-Qwen3.8-27B-Q4_K_M from library", exact: true }).click();
  const deletion = page.getByRole("dialog", { name: "Delete downloaded model", exact: true });
  await deletion.getByText(/Already on this computer/).waitFor(); await deletion.getByRole("button", { name: "Cancel", exact: true }).click(); await deletion.waitFor({ state: "detached" });
  // How it works: one panel instead of four notes.
  await settings.getByRole("button", { name: "How it works" }).click();
  assert.equal(await settings.getByRole("note", { name: "How local models work" }).locator("li").count(), 5);
  await settings.getByRole("button", { name: "How it works" }).click();
  assert.equal(await settings.getByRole("note", { name: "How local models work" }).isVisible(), false);
  console.log("Installed: one Reload/Stop, chips, Details with image support and delete, window facts and footer passed.");

  // The window saves at once; a running server keeps its window until Reload, which turns primary.
  await windowSelect.selectOption("131072");
  await card.getByText("Saved · used the next time a model loads", { exact: true }).waitFor();
  await card.getByText(/Running with 32,768 · Reload to start with 131,072/).waitFor();
  assert.equal(windowSaves, 1); assert.match(await card.getByRole("button", { name: "Reload", exact: true }).getAttribute("class"), /sp-lm-primary/);
  await card.getByRole("definition").first().waitFor();
  assert.equal(await card.getByRole("button", { name: "Hide limits" }).getAttribute("aria-expanded"), "true");
  assert.equal(await footer.getByRole("button", { name: "Save settings" }).count(), 0, "a saved window is not an unsaved draft edit");
  await capture("installed-window-light-1440.png");
  await card.getByRole("button", { name: "Hide limits" }).click();
  await windowSelect.selectOption("32768"); await card.getByText(/Runs with 32,768 tokens/).waitFor();

  // Arrow keys move between views; Get models shows the transfer first, with its progress on the tab.
  await tab(/^Installed/).focus(); await page.keyboard.press("ArrowRight");
  assert.equal(await tab(/^Get models/).getAttribute("aria-selected"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "tab");
  assert.match(await tab(/^Get models/).innerText(), /45%/);
  const transfers = settings.getByRole("region", { name: "Active transfers", exact: true });
  await transfers.getByText("Downloading Qwen3.8-27B-UD-Q4_K_M.gguf", { exact: true }).waitFor();
  const recommendations = settings.getByRole("region", { name: "Recommended local models", exact: true });
  assert.equal(await recommendations.getByRole("article").count(), 2);
  await recommendations.getByRole("article", { name: "Qwen3.8 27B" }).getByText("Downloading 45%", { exact: true }).waitFor();
  const search = settings.getByRole("textbox", { name: "Search Hugging Face", exact: true });
  await search.fill("qwen3 coder"); await settings.getByRole("button", { name: "Search", exact: true }).click();
  const found = settings.locator(".sp-hub-search-results");
  await found.getByRole("button", { name: /unsloth\/Qwen3-Coder-Next-GGUF/ }).getByText("Installed", { exact: true }).waitFor();
  assert.equal(await found.getByRole("listitem").count(), 5);
  await settings.getByRole("heading", { name: /Already on this computer/ }).waitFor();
  await settings.getByRole("button", { name: "Show in list", exact: true }).waitFor(); await settings.getByRole("button", { name: "Copy to library", exact: true }).waitFor();
  console.log("Get models: transfer strip and tab progress, state-aware recommendations, search with installed marks, files already here passed.");

  // Review in place: breadcrumb back keeps the search and the recommendations.
  await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click();
  await settings.getByRole("heading", { name: "Qwen3.6 35B-A3B", level: 3 }).waitFor();
  const report = settings.getByRole("region", { name: "Hardware compatibility", exact: true });
  await report.getByText("May fit, with limitations", { exact: true }).waitFor();
  await settings.getByRole("complementary", { name: "What happens next" }).getByText(/llama\.cpp runtime is ready/).waitFor();
  await settings.getByRole("note", { name: "Image support in download" }).getByText("Image component included", { exact: true }).waitFor();
  assert.equal(await settings.getByRole("button", { name: "Download & prepare", exact: true }).isDisabled(), true, "one download at a time");
  await settings.getByText("Another download is in progress.", { exact: true }).waitFor();
  assert.equal(await recommendations.isVisible(), false);
  await settings.getByRole("button", { name: "Get models", exact: true }).click();
  await recommendations.waitFor(); assert.equal(await search.inputValue(), "qwen3 coder"); assert.equal(await found.getByRole("listitem").count(), 5);
  console.log("Review: in-place step, fit tiles, what happens next, gating and back with kept search passed.");

  // A new server window re-assesses an open review and the recommendations at that window, once per change.
  await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click();
  await report.getByText("May fit, with limitations", { exact: true }).waitFor();
  const [requestsBefore, checksBefore] = [recommendationRequests, fitChecks];
  await tab(/^Installed/).click(); await windowSelect.selectOption("65536");
  await card.getByText("Saved · used the next time a model loads", { exact: true }).waitFor();
  await tab(/^Get models/).click();
  await page.waitForFunction(() => document.querySelector("[aria-label='Hardware compatibility'] strong")?.textContent === "May fit, with limitations");
  await page.waitForTimeout(300);
  assert.deepEqual([recommendationRequests - requestsBefore, fitChecks - checksBefore], [1, 1], "one new recommendations read and one new check");
  await tab(/^Installed/).click(); await windowSelect.selectOption("32768"); await card.getByText(/Runs with 32,768 tokens/).waitFor();
  await tab(/^Get models/).click(); await settings.getByRole("button", { name: "Get models", exact: true }).click(); await recommendations.waitFor();
  console.log("Window change: the open review and the recommendations are checked again at the new window passed.");

  // Advanced: runtime, token, folder and a flat history; a view survives switching Settings sections.
  await tab("Advanced").click();
  await settings.getByRole("region", { name: "Runtime", exact: true }).getByRole("button", { name: "Save runtime path" }).waitFor();
  await settings.getByRole("region", { name: "Hugging Face access", exact: true }).getByRole("button", { name: "Remove token" }).waitFor();
  const history = settings.locator(".sp-transfer-history");
  assert.equal(await history.locator("tbody tr").count(), 6);
  await history.getByRole("button", { name: "Show all" }).click(); assert.equal(await history.locator("tbody tr").count(), 8);
  assert.equal(await history.getByRole("button", { name: "Download again" }).count(), 1, "failed model transfers can be reviewed again");
  await history.getByRole("button", { name: "Show fewer" }).click();
  await settings.getByRole("button", { name: "Connections", exact: true }).click(); await settings.getByRole("button", { name: "Local models", exact: true }).click();
  assert.equal(await tab("Advanced").getAttribute("aria-selected"), "true", "the chosen view survives switching sections");
  console.log("Advanced: runtime, token, folder, history with Show all and Download again, view kept across sections passed.");

  // Layout: the view row sticks, there is no scroller inside the page and nothing overflows sideways.
  await tab(/^Get models/).click();
  const layout = async () => page.evaluate(() => {
    const body = document.querySelector(".sp-settings-body"), nav = document.querySelector(".sp-lm-nav");
    body.scrollTop = body.scrollHeight;
    const nested = [...body.querySelectorAll("*")].filter(node => { const style = getComputedStyle(node); return /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1 && node.offsetParent !== null; }).map(node => node.className);
    const result = { scrolled: body.scrollTop > 0, navTop: Math.round(nav.getBoundingClientRect().top - body.getBoundingClientRect().top), nested, sideways: body.scrollWidth - body.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
    body.scrollTop = 0; return result;
  });
  for (const [width, height] of [[1440, 960], [1024, 800]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]); await page.waitForTimeout(150);
    const result = await layout();
    assert.ok(result.scrolled, `${width}: Get models is long enough to scroll`); assert.ok(Math.abs(result.navTop) <= 1, `${width}: the view row stays at the top (${result.navTop})`);
    assert.deepEqual(result.nested, [], `${width}: no inner scrollers`); assert.ok(result.sideways <= 0 && result.page <= 0, `${width}: no horizontal overflow ${JSON.stringify(result)}`);
  }
  await page.evaluate(() => { const body = document.querySelector(".sp-settings-body"); body.scrollTop = body.scrollHeight; });
  await tab("Advanced").click();
  assert.equal(await page.evaluate(() => document.querySelector(".sp-settings-body").scrollTop), 0, "another view opens at its top");
  await tab(/^Get models/).click();
  console.log("Layout: sticky views, views open at their top, no nested scrollers and no horizontal overflow at 1440 and 1024 passed.");

  // Captures of every view, light and dark, 1440 and 1024 wide (app window only).
  for (const theme of ["light", "dark"]) for (const [width, height] of [[1440, 960], [1024, 800]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const view of ["installed", "get", "review", "advanced"]) {
      await tab(view === "installed" ? /^Installed/ : view === "advanced" ? "Advanced" : /^Get models/).click();
      if (view === "review") await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click();
      if (view === "installed") { if (await details.getAttribute("aria-expanded") !== "true") await details.click(); }
      if (view === "review") await report.getByText("May fit, with limitations", { exact: true }).waitFor();
      await page.evaluate(() => { document.querySelector(".sp-settings-body").scrollTop = 0; });
      await capture(`${view}-${theme}-${width}.png`);
      if (view === "review") await settings.getByRole("button", { name: "Get models", exact: true }).click();
    }
  }
  assert.equal(loads, 0, "no load was requested yet");

  // A transfer that finishes offers Load now; one that fails offers Try again, which reviews the same file afresh.
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 960));
  await tab(/^Get models/).click();
  const finished = { ...downloads[0], status: "completed", downloaded: downloads[0].total };
  downloads.splice(0, 1, { id: "late", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", kind: "model", status: "failed", downloaded: GiB, total: 21.9 * GiB, file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf", destination: "", error: "Hugging Face returned HTTP 503.", created: Date.now() }, finished);
  models.push({ file: `${finished.destination}\\Qwen3.8-27B-UD-Q4_K_M.gguf`, name: "Qwen3.8-27B-UD-Q4_K_M", bytes: 16.9 * GiB, architecture: "qwen35", trainedContext: 262144, loaded: false, server: "llama-server.exe",
    format: "gguf", availability: "loadable", deleteDirectory: finished.destination, imageSupport: { status: "unprepared", canPrepare: true, reason: "A matching image component can be prepared from the pinned repository." } });
  const strip = settings.locator(".sp-lm-strip");
  await strip.getByText("Qwen3.8-27B-UD-Q4_K_M is ready", { exact: true }).waitFor();
  await strip.getByText("unsloth/Qwen3.6-35B-A3B-MTP-GGUF did not finish", { exact: true }).waitFor();
  assert.equal(await settings.getByRole("region", { name: "Active transfers" }).count(), 0);
  await tab(/^Installed\s*5/).waitFor();
  await recommendations.getByRole("article", { name: "Qwen3.8 27B" }).getByRole("button", { name: "Show in Installed" }).waitFor();
  await capture("get-outcomes-light-1440.png");
  await strip.getByRole("button", { name: "Try again" }).click();
  await settings.getByRole("heading", { name: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", level: 3 }).waitFor();
  assert.equal(await settings.getByLabel("GGUF file", { exact: true }).inputValue(), "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf");
  await report.getByText("May fit, with limitations", { exact: true }).waitFor();
  assert.equal(await settings.getByRole("button", { name: "Download & prepare", exact: true }).isEnabled(), true, "nothing transfers now");
  await settings.getByRole("button", { name: "Get models", exact: true }).click();
  await strip.getByRole("button", { name: "Load now" }).click();
  assert.equal(await tab(/^Installed/).getAttribute("aria-selected"), "true", "Load now shows the running card");
  await card.locator(".sp-modal-warn[role=alert]").filter({ hasText: "Fixture: loading is not part of this check." }).waitFor();
  assert.equal(loads, 1, "Load now asked the server to load the finished model"); assert.deepEqual(errors, []);
  console.log("Outcomes: Load now after a finished transfer, Try again reviews a failed one, recommendations know installed models passed.");
  console.log(`PASS: Local models views, Installed card and rows, Get models with review and outcomes, Advanced, sticky layout; ${16 + 2} app-only captures in tests/.tmp/ui-local-models-page. No real model, runtime, download or inference.`);
} catch (error) { console.error(log.slice(-2000)); if (page) { await capture("failure.png").catch(() => {}); console.error((await page.locator("body").innerText()).slice(-4000)); } throw error; }
finally { if (app) await app.close(); if (serverProcess && serverProcess.exitCode === null) { const exited = once(serverProcess, "exit"); serverProcess.kill(); await exited; } await provider.close(); temp.cleanup(); }
