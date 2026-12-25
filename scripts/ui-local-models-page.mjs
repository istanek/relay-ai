import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Settings > Local models as three views: Installed (running card, window control, rows with Details),
// Get models (transfers, recommendations, search, files already here, review in place) and Advanced.
// Also: the card in every server state, keyboard and screen-reader access (focus rings, focus after a view
// switch, explanations in place, quiet live regions) and short or narrow windows.
// Every API the page reads is a fixture: no model, runtime, download or inference is touched.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace(), GiB = 1024 ** 3;
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-local-models-page"); mkdirSync(output, { recursive: true });
/** The decision model's server as its row is told, and what the row asked for. */
const decision = { running: false, starting: false, file: null, error: null }, decisionPosts = [];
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
// As lib/models/localWindowFacts.ts reads Qwen3-Coder-Next: 8 prompt checkpoints per slot of 75 MiB each (its recurrent state).
let facts = { setting: 32768, legacy: null, agent: 32768, model: models[0].name, trained: 262144, launched: 32768, reported: 32768, slots: 1, memory: { baseBytes: 40.6 * GiB, perToken: 24576, budget: 89.6 * GiB },
  checkpointMinStep: 1024, ctxCheckpoints: 8, checkpointBytes: 79036416, kind: "hybrid" };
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
  { id: "active", repo: "unsloth/Qwen3.8-27B-GGUF", kind: "model", status: "downloading", phase: "model", downloaded: 7.6 * GiB, total: 16.9 * GiB, file: "Qwen3.8-27B-UD-Q4_K_M.gguf", destination: `${library}\\unsloth\\Qwen3.8-27B-GGUF\\c0ffee000000\\Qwen3.8-27B-UD-Q4_K_M`, error: "", created: now - 600000, request: {} },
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
let app, serverProcess, page, log = "", windowSaves = 0, loads = 0, recommendationRequests = 0, fitChecks = 0, factsReads = 0;
// Fixture switches: whether the Local · llama.cpp connection exists yet, a chat that runs, and a window save that never answers.
let connectionExists = true, chatRunning = false, holdWindow = null, captures = 0;
// What /api/model-library?runtime=1 says about the engine (lib/models/nativeRuntime.ts runtimeUpdateStatus); null: nothing, and no engine line.
let engine = null;
// The running model's measured speed (Diagnostics medians at the Reasoning level its next run starts at); null before its first measured run.
let measuredSpeed = { runs: 12, decodeTps: 38.2, ttftMs: 870, level: "low", mixed: false, next: "low" };
const errors = [], transferPosts = [];
const provider = await fakeProvider((_body, response, _n, request) => { assert.equal(request.method, "GET", "This check must not run inference"); response.end(JSON.stringify({ data: [{ id: "test-model" }] })); }, { metadata: true });
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64")); captures++;
}
const resize = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
  await page.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, [width, height]); await page.waitForTimeout(150);
};
// Every visible control of the page focused as from the keyboard: no scrolling box may cut its ring (the scroller's
// sides, and its top for the row of views; its own top and bottom move with scrolling). A summary is one of them since
// the redesign: Get models has disclosures (app/ModelRecommendations.tsx: the hardware readings and each Model details).
const rings = () => page.evaluate(() => {
  const body = document.querySelector(".sp-settings-body"), root = body.querySelector(".sp-lm"), nav = root.querySelector(".sp-lm-nav"), cut = [];
  const name = node => (node.getAttribute("aria-label") || node.textContent || node.tagName).trim().slice(0, 40);
  body.scrollTop = 0;
  for (const node of root.querySelectorAll("button, summary, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])")) {
    if (node.offsetParent === null || node.disabled) continue;
    node.focus();
    const style = getComputedStyle(node);
    if (!node.matches(":focus-visible") || style.outlineStyle === "none") { cut.push(`${name(node)}: no ring`); continue; }
    const grow = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth), rect = node.getBoundingClientRect();
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const p = getComputedStyle(parent);
      if (p.overflowX === "visible" && p.overflowY === "visible") continue;
      const box = parent.getBoundingClientRect(), left = box.left + parent.clientLeft, top = box.top + parent.clientTop;
      const sides = { left: left - (rect.left - grow), right: rect.right + grow - (left + parent.clientWidth) };
      // A clipping box around the scroller (the redesign's .sp-settings-content, app/settingsDesign.css:88) reaches at
      // least as far up and down as the scroller does, so there it cuts nothing the scroller's own moving edge does not
      // cut first: only its sides count. On main that box clipped nothing.
      const around = parent !== body && parent.contains(body);
      if (!around && (parent !== body || nav.contains(node))) sides.top = top - (rect.top - grow);
      if (!around && parent !== body) sides.bottom = rect.bottom + grow - (top + parent.clientHeight);
      for (const [side, amount] of Object.entries(sides)) if (amount > 0.5) cut.push(`${name(node)}: ${side} ${amount.toFixed(1)} px by ${parent.className || parent.tagName}`);
    }
  }
  body.scrollTop = 0;
  return cut;
});
// The page in a short or narrow window: where the row of views sits, how much of the scroller it covers when scrolled,
// and anything wider than the scroller (the row of tabs scrolls sideways by design, so what it holds is reachable).
// room is the scroller's own height, without its padding: what its size container gives the rule of app/localModels.css
// that lets the row of views scroll away in a short scroller.
const fitsWindow = () => page.evaluate(() => {
  const body = document.querySelector(".sp-settings-body"), nav = body.querySelector(".sp-lm-nav");
  body.scrollTop = body.scrollHeight;
  const edge = body.getBoundingClientRect().right, covered = Math.max(0, Math.round(nav.getBoundingClientRect().bottom - body.getBoundingClientRect().top));
  const scrolls = node => { for (let parent = node.parentElement; parent && parent !== body; parent = parent.parentElement) if (getComputedStyle(parent).overflowX !== "visible") return true; return false; };
  const wide = [...body.querySelectorAll(".sp-lm *")].filter(node => node.offsetParent !== null && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().right > edge + 1 && !scrolls(node))
    .map(node => `${node.tagName}.${node.className}`.slice(0, 60));
  body.scrollTop = 0;
  const style = getComputedStyle(body), room = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"].reduce((height, side) => height - parseFloat(style[side]), body.getBoundingClientRect().height);
  return { position: getComputedStyle(nav).position, scroller: body.clientHeight, room, covered, wide: [...new Set(wide)], page: document.documentElement.scrollWidth - innerWidth };
});
const focusedId = () => page.evaluate(() => document.activeElement?.id ?? "");
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  serverProcess = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  serverProcess.stdout.on("data", bytes => log += bytes); serverProcess.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) { if (serverProcess.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  await sessionFetch(env, base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "light" }) });
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(document, "hidden", { get: () => false }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/model-recommendations*", route => { recommendationRequests++; return route.fulfill({ json: { hardware, models: catalog, suggestedId: "qwen36-35b", checkedAt: Date.now() } }); });
  await page.route(/\/api\/local-models(?:\?.*)?$/, route => {
    const url = new URL(route.request().url());
    // The decision model's row asks for its server's state by itself and starts or stops it (app/DecisionModelControl.tsx).
    if (route.request().method() === "POST" && String(route.request().postDataJSON()?.action).startsWith("decision_")) {
      const sent = route.request().postDataJSON(); decisionPosts.push(sent);
      Object.assign(decision, sent.action === "decision_start" ? { running: true, file: sent.file } : { running: false, file: null });
      return route.fulfill({ json: { decision } });
    }
    if (route.request().method() === "GET" && url.searchParams.get("decision") === "1") return route.fulfill({ json: { decision } });
    if (route.request().method() === "POST") { loads++; return route.fulfill({ status: 409, json: { error: "Fixture: loading is not part of this check." } }); }
    if (route.request().method() !== "GET") return route.fulfill({ status: 409, json: { error: "Fixture: stopping is not part of this check." } });
    if (url.searchParams.get("window") === "1") return route.fulfill({ json: { window: facts } });
    if (url.searchParams.get("preferences") === "1") return route.fulfill({ json: { autoRestore: true } });
    return route.fulfill({ json: url.searchParams.get("status") === "1" ? { server, connection } : { models, server, connection } });
  });
  await page.route("**/api/local-models/window", async route => {
    if (route.request().method() === "GET") { factsReads++; return route.fulfill({ json: { window: facts, connection: connectionExists } }); }
    windowSaves++;
    // A save that never answers: the control gives up on its own; the request is dropped here once released.
    if (holdWindow) { await holdWindow; return route.abort().catch(() => {}); }
    const { contextTokens } = route.request().postDataJSON();
    // Saving keeps LLAMA_MAX_CTX a copy of the window for older versions of the app (lib/models/connections.ts); empty clears it.
    facts = { ...facts, setting: contextTokens, legacy: contextTokens }; connectionExists = true;
    return route.fulfill({ json: { connection: { ...connection, contextTokens }, window: facts } });
  });
  await page.route("**/api/local-models/speed*", route => route.fulfill({ json: { speed: new URL(route.request().url()).searchParams.get("model") === models[0].name ? measuredSpeed : null } }));
  await page.route("**/api/conversations", route => {
    if (route.request().method() !== "GET" || !chatRunning) return route.continue();
    const time = Date.now();
    return route.fulfill({ json: { conversations: [{ id: "busy-chat", title: "Busy chat", bot_id: "spark", running: true, model: "test-model", endpoint: "test", created: time, updated: time }] } });
  });
  await page.route("**/api/model-library?*", route => {
    const query = new URL(route.request().url()).searchParams, repo = query.get("repo");
    if (repo) return route.fulfill({ json: catalog.find(item => item.repo === repo)?.manifest ?? { repo, revision: "a".repeat(40), files: [{ path: "model-Q4_K_M.gguf", bytes: 18 * GiB }] } });
    if (query.has("runtime") && engine) return route.fulfill({ json: engine });
    return route.fulfill({ json: { models: results } });
  });
  await page.route("**/api/model-library", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: libraryState });
    const body = route.request().postDataJSON();
    if (body.action === "check-fit") { fitChecks++; return route.fulfill({ json: { assessment: catalog.find(item => item.repo === body.repo)?.assessment ?? fit(18 * GiB) } }); }
    if (["pause", "resume", "discard"].includes(body.action)) {
      const job = downloads.find(item => item.id === body.id); transferPosts.push(body.action);
      if (body.action === "pause") Object.assign(job, { status: "interrupted", error: "You paused this download.", resumable: true });
      if (body.action === "resume") { Object.assign(job, { status: "downloading", error: "" }); delete job.resumable; }
      if (body.action === "discard") { Object.assign(job, { status: "cancelled", error: "The downloaded part was removed.", downloaded: 0 }); delete job.resumable; }
      return route.fulfill({ json: body.action === "pause" ? { cancelled: true } : { job } });
    }
    throw new Error(`Unexpected library action ${body.action}`);
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await resize(1440, 960);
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
  assert.doesNotMatch(await status.innerText(), /selected for Spark/, "A running local model must not imply the active bot selected it");
  await settings.getByRole("checkbox", { name: /Load the last local model when .* starts/ }).waitFor();
  const card = settings.getByRole("region", { name: "Running model", exact: true }), windowSelect = card.getByRole("combobox", { name: "Server context window", exact: true });
  const summaryLine = card.locator(".sp-lm-window-summary");
  assert.equal(await windowSelect.inputValue(), "32768");
  await card.getByText(/Runs with 32,768 tokens, set by the Server context window · model maximum 262,144 · memory fits about/).waitFor();
  assert.deepEqual(await windowSelect.locator("option").allTextContents(), ["Agent setting (32k)", "32k", "64k", "128k", "256k · model maximum", "512k · model stops at 256k", "1M · model stops at 256k"]);
  await card.getByText(/Memory ≈ 41\.\d GiB of the 89\.6 GiB budget at 32,768 tokens/).waitFor();
  await card.getByText("38.2 tok/s · first token 870 ms · median of 12 runs at Low reasoning", { exact: true }).waitFor();
  assert.equal(await card.getByText(/Changing it adds the Local · llama\.cpp connection/).count(), 0, "the connection exists");
  const footer = page.locator(".sp-settings-card > footer");
  assert.match(await footer.innerText(), /Downloads stay on disk\. Server settings apply on load\.\s*Done/);
  assert.equal(await footer.getByRole("button", { name: "Save settings" }).count(), 0);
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
  // "+ Get models" is hidden with Installed when it opens Get models: focus moves into that view, not to the page.
  await settings.getByRole("button", { name: "+ Get models", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === "sp-lm-panel-get");
  await tab(/^Installed/).click();
  console.log("Installed: one Reload/Stop, chips, Details with image support and delete, window facts, measured speed, footer and focus after + Get models passed.");

  // The window saves at once; a running server keeps its window until Reload, which turns primary.
  await windowSelect.selectOption("131072");
  await card.getByText("Saved · used the next time a model loads", { exact: true }).waitFor();
  await card.getByText(/Running with 32,768 · Reload to start with 131,072/).waitFor();
  assert.equal(windowSaves, 1); assert.match(await card.getByRole("button", { name: "Reload", exact: true }).getAttribute("class"), /sp-lm-primary/);
  await card.getByRole("definition").first().waitFor();
  assert.equal(await card.getByRole("button", { name: "Hide limits" }).getAttribute("aria-expanded"), "true");
  // The table reads what the window rows read elsewhere: LLAMA_MAX_CTX as the saved window's copy, the running server's
  // --ctx-size against the next launch's, and what the prompt checkpoints take.
  const limitRows = await card.getByLabel("Local server window", { exact: true }).innerText();
  assert.match(limitRows, /LLAMA_MAX_CTX\s+131,072 · a copy of the connection's window for older versions of the app/, limitRows);
  assert.match(limitRows, /Server starts with\s+131,072 tokens · running with 32,768 until the model is loaded again/, limitRows);
  assert.match(limitRows, /Prompt checkpoints\s+every 1,024 tokens, at most 8 per slot · about 75 MiB each, 603 MiB per busy slot \(hybrid model\)/, limitRows);
  assert.doesNotMatch(limitRows, /up to about 0 tokens/);
  assert.equal(await footer.getByRole("button", { name: "Save settings" }).count(), 0, "a saved window is not an unsaved draft edit");
  await capture("installed-window-light-1440.png");
  await card.getByRole("button", { name: "Hide limits" }).click();
  await windowSelect.selectOption("32768"); await card.getByText(/Runs with 32,768 tokens/).waitFor();

  // Arrow keys move between views; Get models shows the transfer first, with its progress on the tab.
  await tab(/^Installed/).focus(); await page.keyboard.press("ArrowRight");
  assert.equal(await tab(/^Get models/).getAttribute("aria-selected"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "tab");
  assert.equal(await focusedId(), "sp-lm-tab-get", "Focus follows the selected view inside the new settings navigation");
  assert.match(await tab(/^Get models/).innerText(), /45%/);
  const transfers = settings.getByRole("region", { name: "Active transfers", exact: true });
  await transfers.getByText("Downloading Qwen3.8-27B-UD-Q4_K_M.gguf", { exact: true }).waitFor();
  const recommendations = settings.getByRole("region", { name: "Recommended local models", exact: true });
  assert.equal(await recommendations.getByRole("article").count(), 2);
  const progressChip = recommendations.getByRole("article", { name: "Qwen3.8 27B" }).getByText("Downloading 45%", { exact: true });
  await progressChip.waitFor();
  // The strip reports progress; the card's copy changes on every poll and is no live region.
  assert.equal(await progressChip.getAttribute("role"), null);
  // The server names the 35B and no check is a complete fit: the provisional starter pick, in the words it had up to
  // 3.2.0 (lib/client/starterPick.ts; the redesign had dropped it and the owner asked for it back). It is marked as the
  // redesign marks a model, first in the list with the primary Review download, and the list goes on saying that no fit
  // is confirmed. The captures of Get models below show it in light and dark, down to 380 px wide, and the checks of
  // overflow there hold its badge, which is longer than "Recommended".
  const starter = recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" });
  await starter.getByText("Starter pick · verify fit", { exact: true }).waitFor(); assert.equal(await recommendations.locator(".sp-starter-badge").count(), 1);
  assert.equal(await recommendations.getByRole("article").first().getAttribute("aria-label"), "Qwen3.6 35B-A3B", "the starter pick stands first");
  assert.match(await starter.getByRole("button", { name: /Review download/ }).getAttribute("class"), /sp-lm-primary/);
  const notices = recommendations.locator("[role=status], [aria-live=polite], [aria-live=assertive]");
  assert.deepEqual(await notices.allTextContents(), ["No confirmed fit. Check memory and disk space before downloading."]);
  const search = settings.getByRole("textbox", { name: "Search Hugging Face", exact: true });
  await search.fill("qwen3 coder"); await settings.locator(".sp-lm").getByRole("button", { name: "Search", exact: true }).click();
  const found = settings.locator(".sp-hub-search-results");
  await found.getByRole("button", { name: /unsloth\/Qwen3-Coder-Next-GGUF/ }).getByText("Installed", { exact: true }).waitFor();
  assert.equal(await found.getByRole("listitem").count(), 5);
  await settings.getByRole("heading", { name: /Already on this computer/ }).waitFor();
  await settings.getByRole("button", { name: "Show in list", exact: true }).waitFor(); await settings.getByRole("button", { name: "Copy to library", exact: true }).waitFor();
  console.log("Get models: transfer strip and tab progress, state-aware recommendations without a live progress copy, search with installed marks, files already here passed.");

  // Explanations open in place from their ⓘ, by keyboard too: none is left in a title only.
  const unverified = recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: "Context memory unverified", exact: true });
  const unverifiedNote = recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByText(/^Memory needed for the conversation context could not be estimated/);
  assert.equal(await unverified.getAttribute("aria-expanded"), "false"); assert.equal(await unverifiedNote.isVisible(), false);
  await unverified.focus(); await page.keyboard.press("Enter");
  await unverifiedNote.waitFor(); assert.equal(await unverified.getAttribute("aria-expanded"), "true");
  assert.equal(await page.evaluate(id => document.getElementById(id)?.textContent?.startsWith("Memory needed"), await unverified.getAttribute("aria-controls")), true);
  const hardwareDetails = recommendations.locator(".sp-recommendation-hardware summary");
  await hardwareDetails.click();
  const readings = recommendations.getByRole("button", { name: "Notes on these readings", exact: true });
  await readings.click(); await recommendations.getByText(/^CPU and GPU share system memory/).waitFor(); assert.equal(await readings.getAttribute("aria-expanded"), "true");
  await capture("get-explained-light-1440.png");
  await unverified.focus(); await page.keyboard.press("Enter"); await unverifiedNote.waitFor({ state: "hidden" });
  await readings.click(); await recommendations.getByText(/^CPU and GPU share system memory/).waitFor({ state: "hidden" });
  await hardwareDetails.click();
  assert.equal(await settings.locator(".sp-lm [title]").evaluateAll(nodes => nodes.filter(node => /sp-fit-badge|sp-recommendation-hardware|sp-lm-chip is-warn/.test(node.className)).length), 0, "no explanation lives only in a title");
  console.log("Explanations: the unverified badge and the hardware readings open their notes in place, by keyboard, with aria-expanded passed.");

  // Review in place: breadcrumb back keeps the search and the recommendations.
  await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click();
  await settings.getByRole("heading", { name: "Qwen3.6 35B-A3B", level: 3 }).waitFor();
  const report = settings.getByRole("region", { name: "Hardware compatibility", exact: true });
  await report.getByText("May fit, with limitations", { exact: true }).waitFor();
  // The review's chip is explained by the reasons listed under it, in view.
  assert.equal(await report.getByText("Context memory unverified", { exact: true }).getAttribute("title"), null);
  await report.getByText(/^Context-cache memory could not be estimated reliably/).waitFor();
  await settings.getByRole("complementary", { name: "What happens next" }).getByText(/llama\.cpp runtime is ready/).waitFor();
  await settings.getByRole("note", { name: "Image support in download" }).getByText("Image component included", { exact: true }).waitFor();
  assert.equal(await settings.getByRole("button", { name: "Download & prepare", exact: true }).isDisabled(), true, "one download at a time");
  await settings.getByText("Another download is in progress.", { exact: true }).waitFor();
  assert.equal(await recommendations.isVisible(), false);
  await settings.getByRole("button", { name: "Get models", exact: true }).click();
  await recommendations.waitFor(); assert.equal(await search.inputValue(), "qwen3 coder"); assert.equal(await found.getByRole("listitem").count(), 5);
  // The Get models tab, pressed while its review is open, leads back as well.
  await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click();
  await report.waitFor(); await tab(/^Get models/).click(); await recommendations.waitFor(); assert.equal(await report.count(), 0);
  console.log("Review: in-place step, fit tiles, what happens next, gating and back with kept search passed.");

  // Keyboard: no focus ring is cut by a scrolling box in any view (the view tabs, the review flush with the scroller's edge).
  await page.keyboard.press("Tab");
  for (const view of ["installed", "get", "review", "advanced"]) {
    await tab(view === "installed" ? /^Installed/ : view === "advanced" ? "Advanced" : /^Get models/).click();
    if (view === "review") { await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click(); await report.getByText("May fit, with limitations", { exact: true }).waitFor(); }
    // The hardware readings are a disclosure since the redesign, closed until asked for: open here, so that the ⓘ of
    // their notes is shown and its ring is checked with the others, as it was while the readings were always in view.
    if (view === "get") { await hardwareDetails.click(); await readings.waitFor(); }
    await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
    assert.deepEqual(await rings(), [], `${view}: focus rings are drawn whole`);
    if (view === "get") { await hardwareDetails.click(); await readings.waitFor({ state: "hidden" }); }
    if (view === "review") await settings.getByRole("button", { name: "Get models", exact: true }).click();
  }
  await tab("Advanced").focus(); await page.keyboard.press("ArrowLeft"); await capture("tabs-focus-light-1440.png");
  // Shift+Tab upward through Get models stops each control below the sticky row of views, never behind it.
  await tab(/^Get models/).click();
  await page.evaluate(() => { const body = document.querySelector(".sp-settings-body"); body.scrollTop = body.scrollHeight; });
  await settings.locator(".sp-lm-found-list button").last().focus();
  for (let step = 0, inPanel = true; inPanel && step < 30; step++) {
    await page.keyboard.press("Shift+Tab");
    const gap = await page.evaluate(() => { const node = document.activeElement, nav = document.querySelector(".sp-lm-nav"); return node?.closest(".sp-lm-panel") ? Math.round(node.getBoundingClientRect().top - nav.getBoundingClientRect().bottom) : null; });
    if (gap === null) inPanel = false; else assert.ok(gap >= 0, `a control focused from below is under the row of views (${gap} px)`);
  }
  // "Open Advanced" in a review that needs a llama-server path is hidden with Get models: focus moves into Advanced.
  const runtimeSettings = libraryState.settings;
  libraryState.settings = { ...runtimeSettings, runtimeInstalled: false, native: { ...runtimeSettings.native, automatic: false } };
  await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click();
  await settings.getByRole("complementary", { name: "What happens next" }).getByText("Choose a llama-server first").waitFor();
  await settings.getByRole("button", { name: "Open Advanced", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === "sp-lm-panel-advanced");
  libraryState.settings = runtimeSettings;
  await tab(/^Get models/).click(); await settings.getByRole("button", { name: "Get models", exact: true }).click(); await recommendations.waitFor();
  console.log("Keyboard: whole focus rings in every view, Shift+Tab below the sticky row, focus into Advanced from Open Advanced passed.");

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
    // The fieldset reserves five pixels for keyboard focus rings. Its sticky
    // content starts at that padded edge, not at the outer border box.
    const contentTop = body.getBoundingClientRect().top + body.clientTop + parseFloat(getComputedStyle(body).paddingTop);
    const result = { scrolled: body.scrollTop > 0, navTop: Math.round(nav.getBoundingClientRect().top - contentTop), nested, sideways: body.scrollWidth - body.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
    body.scrollTop = 0; return result;
  });
  for (const [width, height] of [[1440, 960], [1024, 800]]) {
    await resize(width, height);
    const result = await layout();
    assert.ok(result.scrolled, `${width}: Get models is long enough to scroll`); assert.ok(Math.abs(result.navTop) <= 1, `${width}: the view row stays at the top (${result.navTop})`);
    assert.deepEqual(result.nested, [], `${width}: no inner scrollers`); assert.ok(result.sideways <= 0 && result.page <= 0, `${width}: no horizontal overflow ${JSON.stringify(result)}`);
  }
  await page.evaluate(() => { const body = document.querySelector(".sp-settings-body"); body.scrollTop = body.scrollHeight; });
  await tab("Advanced").click();
  assert.equal(await page.evaluate(() => document.querySelector(".sp-settings-body").scrollTop), 0, "another view opens at its top");
  await tab(/^Get models/).click();
  console.log("Layout: sticky views, views open at their top, no nested scrollers and no horizontal overflow at 1440 and 1024 passed.");

  // Short windows (the app's smallest is 720×520): the row of views scrolls away with the page instead of covering most
  // of the little height the Settings scroller has, and nothing overflows sideways; light and dark.
  // A short scroller is one with at most 319 px of its own height (app/localModels.css, the sp-lm-scroller container).
  // Since the redesign Settings has the whole window (app/relay.css, .sp-shell.rs-settings) and three low bars around
  // the scroller under 860 px (app/settingsDesign.css), so a page of 800×600 leaves the scroller about 400 px and one of
  // 720×520 about 319 px, on one side of the bound or the other with the display's scaling. Each is held to the rule by
  // what its scroller measures (where the row sticks, it takes less than half of the scroller). The app's smallest
  // window stays a fixed case: its 720×520 bounds the window, not the page (electron/main.js, minWidth and minHeight),
  // and the title bar takes 36 px of it where the app draws it (app/spark.css, .relay-titlebar) and about as much where
  // the system does. A page of 720×484 leaves the scroller about 283 px, and there the row has to scroll away.
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const [width, height] of [[720, 484], [720, 520], [800, 600]]) {
      await resize(width, height);
      for (const view of ["installed", "get"]) {
        await tab(view === "installed" ? /^Installed/ : /^Get models/).click();
        const result = await fitsWindow(), short = result.room <= 319;
        if (height === 484) assert.ok(short, `${width}×${height} ${view}: a scroller with ${result.room.toFixed(1)} px of its own is a short one`);
        assert.equal(result.position, short ? "static" : "sticky", `${width}×${height} ${view}: the row of views is ${short ? "not sticky" : "sticky"} in a ${result.scroller} px scroller (${result.room.toFixed(1)} px of its own)`);
        if (short) assert.equal(result.covered, 0, `${width}×${height} ${view}: scrolled content is not covered`);
        else assert.ok(result.covered * 2 < result.scroller, `${width}×${height} ${view}: the row of views covers ${result.covered} of the scroller's ${result.scroller} px, not most of it`);
        assert.deepEqual([result.wide, result.page <= 0], [[], true], `${width}×${height} ${view}: no horizontal overflow`);
        await capture(`${view}-${theme}-${width}x${height}.png`);
        // Scrolled: the content has the whole scroller.
        if (view === "installed") { await page.evaluate(() => { const body = document.querySelector(".sp-settings-body"); body.scrollTop += body.querySelector(".sp-lm-now").getBoundingClientRect().top - body.getBoundingClientRect().top; }); await capture(`${view}-${theme}-${width}x${height}-scrolled.png`); }
      }
    }
  }
  // Narrower than the app allows (380, the plan's check): every view still fits its width.
  await resize(380, 900);
  for (const view of ["installed", "get", "review", "advanced"]) {
    await tab(view === "installed" ? /^Installed/ : view === "advanced" ? "Advanced" : /^Get models/).click();
    if (view === "review") { await recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B" }).getByRole("button", { name: /Review download/ }).click(); await report.getByText("May fit, with limitations", { exact: true }).waitFor(); }
    const result = await fitsWindow();
    assert.deepEqual([result.wide, result.page <= 0], [[], true], `380 ${view}: no horizontal overflow`);
    await capture(`${view}-dark-380.png`);
    if (view === "review") await settings.getByRole("button", { name: "Get models", exact: true }).click();
  }
  await resize(1024, 800);
  assert.equal((await fitsWindow()).position, "sticky", "a tall scroller keeps the row of views");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  console.log("Short and narrow windows: the row of views scrolls away in the page of the app's smallest window (720×484) and follows the scroller's height at 720×520 and 800×600 without taking most of it, nothing overflows at 380, it sticks at 1024×800 passed.");

  // Captures of every view, light and dark, 1440 and 1024 wide (app window only).
  for (const theme of ["light", "dark"]) for (const [width, height] of [[1440, 960], [1024, 800]]) {
    await resize(width, height);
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

  // A paused download stays in the strip with what it has: Continue goes on with it, Remove gives the space back. The
  // button that was pressed goes away each time, so focus moves to Get models.
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await resize(1440, 960); await tab(/^Get models/).click();
  const running = { ...downloads[0] }, unfinished = settings.getByRole("group", { name: "Unfinished download: Qwen3.8-27B-UD-Q4_K_M.gguf", exact: true });
  const getFocused = () => page.waitForFunction(() => document.activeElement?.id === "sp-lm-panel-get");
  await transfers.getByRole("button", { name: "Pause", exact: true }).click(); await getFocused();
  await unfinished.getByText(/^7\.6 GiB of 16\.9 GiB is kept\. You paused this download\.$/).waitFor();
  assert.equal(await transfers.count(), 0); assert.equal(await settings.getByText(/did not finish$/).count(), 0, "one card says it, not two");
  for (const [width, height, theme] of [[1440, 960, "light"], [380, 800, "light"], [1440, 960, "dark"]]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme); await resize(width, height);
    assert.deepEqual((await fitsWindow()).wide, [], `the unfinished download fits ${width} px`);
    await capture(`get-unfinished-${theme}-${width}.png`);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; }); await resize(1440, 960);
  await unfinished.getByRole("button", { name: "Continue", exact: true }).click(); await getFocused();
  await transfers.getByRole("button", { name: "Cancel download", exact: true }).waitFor(); assert.equal(await unfinished.count(), 0);
  for (const [phase, words] of [["waiting", "The connection was lost. Trying again…"], ["checking", "Checking the part that is already here…"]]) {
    downloads[0].phase = phase; await transfers.getByText(words, { exact: true }).waitFor(); await capture(`get-${phase}-light-1440.png`);
  }
  await transfers.getByRole("button", { name: "Pause", exact: true }).click();
  await unfinished.getByRole("button", { name: "Remove", exact: true }).click(); await getFocused();
  await unfinished.waitFor({ state: "detached" });
  assert.deepEqual(transferPosts, ["pause", "resume", "pause", "discard"]); assert.deepEqual(errors, []);
  downloads[0] = running; await transfers.getByRole("button", { name: "Pause", exact: true }).waitFor({ timeout: 60000 });
  console.log("Unfinished downloads: Pause, Continue and Remove, the waiting and checking texts, 1440 and 380 px passed.");

  // A transfer that finishes offers Load now (or Show in Installed); one that fails offers Try again, which reviews the same
  // file afresh. Each × names what it dismisses and leaves focus in Get models.
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await resize(1440, 960);
  await tab(/^Get models/).click();
  const finished = { ...downloads[0], status: "completed", downloaded: downloads[0].total };
  downloads.splice(0, 1, { id: "late", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", kind: "model", status: "failed", downloaded: GiB, total: 21.9 * GiB, file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf", destination: "", error: "Hugging Face returned HTTP 503.", created: Date.now() }, finished,
    { id: "copied", repo: "gpt-oss-20b-MXFP4", kind: "model", status: "completed", downloaded: 12.1 * GiB, total: 12.1 * GiB, file: "gpt-oss-20b-MXFP4.gguf", destination: `${library}\\imported\\gpt-oss-20b-MXFP4`, error: "", created: Date.now() });
  models.push({ file: `${finished.destination}\\Qwen3.8-27B-UD-Q4_K_M.gguf`, name: "Qwen3.8-27B-UD-Q4_K_M", bytes: 16.9 * GiB, architecture: "qwen35", trainedContext: 262144, loaded: false, server: "llama-server.exe",
    format: "gguf", availability: "loadable", deleteDirectory: finished.destination, imageSupport: { status: "unprepared", canPrepare: true, reason: "A matching image component can be prepared from the pinned repository." } });
  const strip = settings.locator(".sp-lm-strip");
  await strip.getByText("Qwen3.8-27B-UD-Q4_K_M is ready", { exact: true }).waitFor();
  await strip.getByText("unsloth/Qwen3.6-35B-A3B-MTP-GGUF did not finish", { exact: true }).waitFor();
  await strip.getByText("gpt-oss-20b-MXFP4.gguf is ready", { exact: true }).waitFor();
  for (const name of ["Dismiss: Qwen3.8-27B-UD-Q4_K_M is ready", "Dismiss: unsloth/Qwen3.6-35B-A3B-MTP-GGUF did not finish", "Dismiss: gpt-oss-20b-MXFP4.gguf is ready"]) await strip.getByRole("button", { name, exact: true }).waitFor();
  assert.equal(await settings.getByRole("region", { name: "Active transfers" }).count(), 0);
  await tab(/^Installed\s*5/).waitFor();
  await capture("get-outcomes-light-1440.png");
  await strip.getByRole("button", { name: "Dismiss: gpt-oss-20b-MXFP4.gguf is ready", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === "sp-lm-panel-get");
  assert.equal(await strip.getByText("gpt-oss-20b-MXFP4.gguf is ready").count(), 0);
  // Show in Installed is hidden with Get models: focus moves into Installed.
  await recommendations.getByRole("article", { name: "Qwen3.8 27B" }).getByRole("button", { name: "Show in Installed" }).click();
  await page.waitForFunction(() => document.activeElement?.id === "sp-lm-panel-installed");
  await tab(/^Get models/).click();
  await strip.getByRole("button", { name: "Try again" }).click();
  await settings.getByRole("heading", { name: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", level: 3 }).waitFor();
  assert.equal(await settings.getByLabel("GGUF file", { exact: true }).inputValue(), "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf");
  await report.getByText("May fit, with limitations", { exact: true }).waitFor();
  assert.equal(await settings.getByRole("button", { name: "Download & prepare", exact: true }).isEnabled(), true, "nothing transfers now");
  await settings.getByRole("button", { name: "Get models", exact: true }).click();
  await strip.getByRole("button", { name: "Load now" }).click();
  assert.equal(await tab(/^Installed/).getAttribute("aria-selected"), "true", "Load now shows the running card");
  await page.waitForFunction(() => document.activeElement?.id === "sp-lm-panel-installed");
  await card.locator(".sp-modal-warn[role=alert]").filter({ hasText: "Fixture: loading is not part of this check." }).waitFor();
  assert.equal(loads, 1, "Load now asked the server to load the finished model"); assert.deepEqual(errors, []);
  console.log("Outcomes: Load now and Show in Installed move focus into Installed, × names its outcome and keeps focus in Get models, Try again reviews a failed one passed.");

  // Images: only a server that reports no image input is asked to Reload for a saved component; one that does not
  // report it (older or custom builds) is not asked again after every Reload.
  const refresh = () => settings.getByRole("button", { name: "Refresh local models", exact: true }).click();
  const imageSupport = models[0].imageSupport;
  models[0].imageSupport = { status: "prepared", canPrepare: false, projector: "mmproj-F16.gguf", bytes: .9 * GiB };
  await refresh();
  await card.getByText("Reload to turn on images", { exact: true }).waitFor();
  assert.match(await card.getByRole("button", { name: "Reload", exact: true }).getAttribute("class"), /sp-lm-primary/);
  await row("Qwen3-Coder-Next").getByText("Images: Reload to use", { exact: true }).waitFor();
  delete server.supportsImages; await refresh();
  await row("Qwen3-Coder-Next").getByText("Images ready", { exact: true }).waitFor();
  assert.equal(await card.getByText("Reload to turn on images").count(), 0);
  assert.doesNotMatch(await card.getByRole("button", { name: "Reload", exact: true }).getAttribute("class") ?? "", /sp-lm-primary/);
  await row("Qwen3-Coder-Next").getByRole("button", { name: /^Details for/ }).click();
  await row("Qwen3-Coder-Next").getByText(/^This server does not report image support\. Reload it if it started before the component was saved\./).waitFor();
  await row("Qwen3-Coder-Next").getByRole("button", { name: /^Details for/ }).click();
  server.supportsImages = true; await refresh();
  await card.getByText("Images on", { exact: true }).waitFor(); await row("Qwen3-Coder-Next").getByText("Images on", { exact: true }).waitFor();
  models[0].imageSupport = imageSupport; server.supportsImages = false; await refresh();
  await card.getByText("Images on").waitFor({ state: "detached" });
  console.log("Images: Reload to turn on images only while the server reports no image input passed.");

  // Four slots without a unified cache split the window: the line names the --ctx-size the server was started with, as
  // the table does, never n_ctx per slot, and says that the agent gets a share of it.
  Object.assign(server, { slots: 4, contextTokens: 8192 }); facts = { ...facts, reported: 8192, slots: 4 };
  await refresh();
  await summaryLine.filter({ hasText: /^Runs with 32,768 tokens, set by the Server context window · model maximum 262,144 · memory fits about [\d,]+ · the agent uses 8,192, split across 4 slots/ }).waitFor();
  // The table may be hidden here: its text then has no line breaks, and the limiting row carries its mark.
  assert.match(await card.getByLabel("Local server window", { exact: true }).textContent(), /Server reports\s*(?:limits)?\s*8,192 per slot · 4 slots split the 32,768 it was started with/i);
  Object.assign(server, { slots: 1, contextTokens: 32768 }); facts = { ...facts, reported: 32768, slots: 1 };
  await refresh();
  await page.waitForFunction(() => !document.querySelector(".sp-lm-now .sp-lm-window-summary")?.textContent.includes("the agent uses"));
  await summaryLine.filter({ hasText: /^Runs with 32,768 tokens, set by the Server context window · model maximum 262,144 · memory fits about/ }).waitFor();
  console.log("Split slots: the window line compares like with like and names the agent's share passed.");

  // Nothing runs: the card shows the saved window for the next Load, not the last model's maximum or memory, and says
  // that the first change adds the Local · llama.cpp connection while there is none.
  const runningServer = { ...server }, runningFacts = { ...facts };
  Object.assign(server, { running: false, occupied: false, ours: false, pid: null, model: null });
  for (const key of ["supportsImages", "contextTokens", "slots", "launchedContext"]) delete server[key];
  facts = { ...facts, launched: null, reported: null, slots: null }; connectionExists = false;
  await refresh(); await status.filter({ hasText: "Nothing loaded" }).waitFor();
  await summaryLine.filter({ hasText: /^The next Load starts with 32,768 tokens, set by the Server context window/ }).waitFor();
  assert.doesNotMatch(await summaryLine.innerText(), /model maximum|memory fits/);
  assert.equal(await card.getByText(/^Memory ≈/).count(), 0);
  assert.deepEqual(await windowSelect.locator("option").allTextContents(), ["Agent setting (32k)", "32k", "64k", "128k", "256k", "512k", "1M"]);
  const creatingNote = card.getByText("Changing it adds the Local · llama.cpp connection, which the first Load adds anyway.", { exact: true });
  await creatingNote.waitFor();
  // The note is read with the window control while it applies.
  const creatingId = await creatingNote.getAttribute("id");
  assert.ok(creatingId, "the note has an id"); assert.equal(await windowSelect.getAttribute("aria-describedby"), creatingId);
  await capture("idle-light-1440.png");
  // A save that never answers gives up after 15 s: it says so, the window shows what is saved, and the next change saves.
  let release; holdWindow = new Promise(resolve => { release = resolve; });
  const readsBefore = factsReads;
  await windowSelect.selectOption("65536");
  await card.getByText("Saving…", { exact: true }).waitFor();
  await card.getByRole("alert").filter({ hasText: /did not confirm the server context window within 15 seconds/ }).waitFor({ timeout: 25000 });
  assert.equal(await card.getByText("Saving…", { exact: true }).count(), 0); assert.equal(await windowSelect.isEnabled(), true);
  assert.equal(await windowSelect.inputValue(), "32768", "the control shows the saved window again");
  for (let i = 0; i < 50 && factsReads === readsBefore; i++) await page.waitForTimeout(100);
  assert.ok(factsReads > readsBefore, "the facts are read again after a save that was not confirmed");
  holdWindow = null; release();
  await windowSelect.selectOption("65536");
  await card.getByText("Saved · used the next time a model loads", { exact: true }).waitFor();
  assert.equal(await card.getByText(/Changing it adds the Local · llama\.cpp connection/).count(), 0, "the first save added the connection");
  assert.equal(await windowSelect.getAttribute("aria-describedby"), null, "no note to read once the connection exists");
  await windowSelect.selectOption("32768"); await summaryLine.filter({ hasText: /^The next Load starts with 32,768 tokens/ }).waitFor();
  console.log("Idle: the next Load's window without the last model's facts, the connection note in the control's description, a save that never answers gives up after 15 s passed.");

  // Loading another model before its server starts: the facts still describe the previous one, and the card leaves them out.
  Object.assign(server, runningServer, { running: false, model: null, loading: models[1].name });
  for (const key of ["supportsImages", "contextTokens", "slots", "launchedContext"]) delete server[key];
  facts = { ...runningFacts }; connectionExists = true;
  // The app may read the new state before this click does: a read of its own that the previous step left in flight is
  // answered with it, the load disables Refresh, and Loading is already shown. The step checks what the card shows while
  // loading, not who read it first (the click lost that race in three runs of the 2.7.0 stage, 2026-11-19).
  const loadingShown = status.filter({ hasText: `Loading ${models[1].name}` });
  const clicked = settings.getByRole("button", { name: "Refresh local models", exact: true }).click({ timeout: 5000 })
    .catch(async error => { if (!await loadingShown.count()) throw error; });
  await loadingShown.waitFor(); await clicked;
  await summaryLine.filter({ hasText: /^Starts with 32,768 tokens, set by the Server context window/ }).waitFor();
  assert.doesNotMatch(await summaryLine.innerText(), /model maximum|memory fits/); assert.equal(await card.getByText(/^Memory ≈/).count(), 0);
  await capture("loading-light-1440.png");
  // Once its server runs, the facts are the loading model's own. Refresh waits while a model loads; Home's status poll brings each change.
  const until = async (check, what) => { for (let i = 0; i < 150 && !check(); i++) await page.waitForTimeout(100); assert.ok(check(), what); };
  let reads = factsReads;
  server.ours = false; facts = { ...runningFacts, model: null, trained: null, launched: null, reported: null, slots: null, memory: null };
  await until(() => factsReads > reads, "the facts are read again once the previous server is gone");
  await summaryLine.filter({ hasText: /^Starts with 32,768 tokens/ }).waitFor();
  reads = factsReads;
  server.ours = true; facts = { ...runningFacts, model: models[1].name, launched: 32768, reported: null, slots: null, memory: { baseBytes: 19.5 * GiB, perToken: 65536, budget: 89.6 * GiB } };
  await until(() => factsReads > reads, "the facts are read again once the loading model's server starts");
  await summaryLine.filter({ hasText: /^Runs with 32,768 tokens, set by the Server context window · model maximum 262,144 · memory fits about/ }).waitFor();
  await card.getByText(/^Memory ≈ 21\.\d GiB of the 89\.6 GiB budget/).waitFor();
  console.log("Loading: the previous model's facts are left out until the loading model's server starts passed.");

  // A running chat: Reload, Stop and the window wait, and one line says why, which each of them points to.
  Object.assign(server, runningServer); facts = { ...runningFacts }; chatRunning = true; measuredSpeed = null;
  await page.reload(); await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await settings.getByRole("button", { name: "Local models", exact: true }).click();
  await status.filter({ hasText: "Serving" }).waitFor();
  await card.getByText("Speed is measured from the first chat", { exact: true }).waitFor();
  const reason = card.locator(".sp-lm-reason");
  await reason.filter({ hasText: "Available when the running chat finishes." }).waitFor();
  assert.equal(await settings.locator(".sp-lm-reason").count(), 1, "the reason is shown once");
  const reasonId = await reason.getAttribute("id");
  for (const control of [card.getByRole("button", { name: "Reload", exact: true }), card.getByRole("button", { name: "Stop", exact: true }), windowSelect]) {
    assert.equal(await control.isDisabled(), true); assert.equal(await control.getAttribute("aria-describedby"), reasonId);
  }
  await capture("blocked-light-1440.png");
  // Without the connection as well, the window control is described by the reason and then the note, both shown.
  connectionExists = false;
  await settings.getByRole("button", { name: "Connections", exact: true }).click(); await settings.getByRole("button", { name: "Local models", exact: true }).click();
  await creatingNote.waitFor(); await reason.waitFor();
  assert.equal(await windowSelect.getAttribute("aria-describedby"), `${await reason.getAttribute("id")} ${await creatingNote.getAttribute("id")}`);
  assert.equal(await card.getByRole("button", { name: "Reload", exact: true }).getAttribute("aria-describedby"), await reason.getAttribute("id"));
  connectionExists = true;
  // With no model running there is none to take away from the chat, which may be waiting for one: Load works.
  const loadButton = settings.locator(".sp-local-list").first().getByRole("button", { name: "Load", exact: true }).first();
  assert.equal(await loadButton.isDisabled(), true, "Load waits while the chat's model runs");
  Object.assign(server, { ours: false, running: false, occupied: false, model: null, pid: null, loading: null });
  for (let i = 0; i < 150 && await loadButton.isDisabled(); i++) await page.waitForTimeout(100);
  assert.equal(await loadButton.isDisabled(), false, "Load works during a chat once no model runs");
  await reason.filter({ hasText: /^The server context window can be changed when the running chat finishes\.$/ }).waitFor();
  assert.equal(await windowSelect.isDisabled(), true);
  await capture("chat-without-model-light-1440.png");
  Object.assign(server, runningServer);
  chatRunning = false;
  assert.deepEqual(errors, []);
  console.log("Blocked: one reason for Reload, Stop and the window, referenced by each, and by the window with the connection note passed.");

  // A decision model answers Jev's questions and cannot chat: its row has no Load. Run starts it beside the chat model.
  const decisionName = "NVIDIA-Nemotron-3.5-Decision-8B-Q8_0", decisionFile = `${library}\\owner\\${decisionName}-GGUF\\7c1d\\${decisionName}\\${decisionName}.gguf`;
  models.push({ file: decisionFile, name: decisionName, bytes: 8.4 * GiB, architecture: "mistral3", trainedContext: 131072, loaded: false, server: "llama-server.exe",
    format: "gguf", availability: "loadable", deleteDirectory: `${library}\\owner\\${decisionName}-GGUF\\7c1d\\${decisionName}`, decision: "nvidia-nemotron-decision" });
  await settings.getByRole("button", { name: "Refresh local models", exact: true }).click();
  const decisionRow = settings.locator(".sp-local-list > li").filter({ hasText: decisionName });
  await decisionRow.locator(".sp-lm-chips").getByText("Decision model", { exact: true }).waitFor();
  assert.equal(await decisionRow.getByRole("button", { name: "Load", exact: true }).count(), 0, "a decision model is not loaded as the chat model");
  const loadsBefore = loads;
  await decisionRow.getByRole("button", { name: `Run ${decisionName} for Jev`, exact: true }).click();
  await decisionRow.getByText("Running for Jev", { exact: true }).waitFor();
  assert.deepEqual(decisionPosts, [{ action: "decision_start", file: decisionFile }]);
  await capture("decision-model-running-light-1440.png");
  await decisionRow.getByRole("button", { name: `Stop ${decisionName}`, exact: true }).click();
  await decisionRow.getByRole("button", { name: `Run ${decisionName} for Jev`, exact: true }).waitFor();
  assert.deepEqual(decisionPosts.map(sent => sent.action), ["decision_start", "decision_stop"]);
  assert.equal(loads, loadsBefore, "the chat model's server was not asked to load or stop anything");
  await decisionRow.getByRole("button", { name: `Details for ${decisionName}`, exact: true }).click();
  await decisionRow.getByText(/It answers Jev's questions and cannot chat\./).waitFor();
  assert.equal(await decisionRow.getByRole("region", { name: "Image support" }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("Decision model: its own row without Load, Run and Stop through its own action, and what it is for passed.");

  // Shown again. Settings keeps a visited section mounted behind the others, where main mounted the page anew on every
  // return, and the page read the measured speed and the engine line once for as long as Settings stayed open. Both
  // are read again each time Local models is shown (app/LocalModelsPage.tsx; EngineBuild in app/ModelLibrary.tsx).
  const leaveAndReturn = async () => {
    await settings.getByRole("button", { name: "Connections", exact: true }).click(); await settings.getByRole("button", { name: "Local models", exact: true }).click();
  };
  await card.getByText("Speed is measured from the first chat", { exact: true }).waitFor();
  // While Connections is shown a run finishes and measures the model, and the engine is a hand-placed one that has
  // not said which build it is.
  measuredSpeed = { runs: 1, decodeTps: 41.5, ttftMs: 640, level: "low", mixed: false, next: "low" };
  engine = { installed: { release: "", backend: "", arch: "arm64", installed: 0, managed: false, path: "D:\\llama.cpp\\llama-server.exe" }, latest: null, updatable: false };
  await leaveAndReturn();
  await card.getByText("41.5 tok/s · first token 640 ms · median of 1 run at Low reasoning", { exact: true }).waitFor();
  assert.equal(await card.getByText("Speed is measured from the first chat", { exact: true }).count(), 0);
  await capture("speed-on-return-light-1440.png");
  await tab("Advanced").click();
  const engineLine = settings.getByRole("region", { name: "Runtime", exact: true }).locator("p").filter({ hasText: /^Engine / });
  await engineLine.filter({ hasText: "Engine build unknown · it has not reported one yet; start the local model · not installed by this app" }).waitFor();
  // The model started meanwhile, and its server said which build it is.
  engine = { ...engine, installed: { ...engine.installed, release: "b13465" } };
  await leaveAndReturn();
  await engineLine.filter({ hasText: "Engine b13465 · not installed by this app" }).waitFor();
  await capture("engine-on-return-light-1440.png");
  engine = null;
  assert.deepEqual(errors, []);
  console.log("Shown again: the measured speed and the engine line are read on each return to Local models passed.");
  console.log(`PASS: Local models views, Installed card in every state and rows, Get models with review and outcomes, Advanced, sticky and short/narrow layouts, keyboard and screen-reader access; ${captures} app-only captures in tests/.tmp/ui-local-models-page. No real model, runtime, download or inference.`);
} catch (error) { console.error(log.slice(-2000)); if (page) { await capture("failure.png").catch(() => {}); console.error((await page.locator("body").innerText()).slice(-4000)); } throw error; }
finally { if (app) await app.close(); if (serverProcess && serverProcess.exitCode === null) { const exited = once(serverProcess, "exit"); serverProcess.kill(); await exited; } await provider.close(); temp.cleanup(); }
