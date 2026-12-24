import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace(), GiB = 1024 ** 3;
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const hardware = { checkedAt: Date.now(), platform: "win32", arch: "arm64", cpu: "Fixture CPU", ramTotal: 32 * GiB, ramAvailable: 24 * GiB, diskFree: 200 * GiB, gpus: [{ name: "Fixture GPU", total: 8 * GiB, free: 7 * GiB, unified: false }], notes: [] };
const small = { status: "fits", title: "Likely to fit in memory", reasons: ["Fixture: weights and context fit with headroom."], suggestions: [], hardware, downloadBytes: 3 * GiB, weightBytes: 3 * GiB, contextTokens: 32768, kvBytes: GiB, overheadBytes: GiB, estimatedBytes: 5 * GiB, memoryBudget: 7 * GiB, memoryLabel: "Fixture GPU usable VRAM estimate", diskEnough: true, alternatives: [] };
const large = { ...small, status: "not-recommended", title: "Not recommended for this computer", reasons: ["The model needs 17.6 GiB before context cache; this GPU has 8.0 GiB VRAM."], suggestions: ["Choose a smaller model or a smaller quantized variant."], weightBytes: 16 * GiB, downloadBytes: 16 * GiB, estimatedBytes: 20 * GiB, alternatives: [{ file: "small-Q4.gguf", bytes: 3 * GiB }] };
// A file of a type the installed llama.cpp does not know: it would fit in memory and still not load.
const foreign = { ...small, status: "not-recommended", title: "The installed llama.cpp cannot load this model", unknownArchitecture: "mistral5",
  reasons: ["The installed llama.cpp (b13685) does not know this file's model type, \"mistral5\", and would refuse to load it. The file may be made for another program or for a newer llama.cpp.", ...small.reasons],
  suggestions: ["Choose a GGUF of this model from another publisher.", "If Local models offers a llama.cpp update, a newer build may know this type."] };
const manifest = { repo: "fixture/model", revision: "a".repeat(40), files: [{ path: "large-Q8-00001-of-00002.gguf", bytes: 8 * GiB }, { path: "large-Q8-00002-of-00002.gguf", bytes: 8 * GiB }, { path: "small-Q4.gguf", bytes: 3 * GiB }] };
const sparkHardware = { ...hardware, ramTotal: 48 * GiB, ramAvailable: 42 * GiB, gpus: [{ name: "NVIDIA RTX Spark N1X (fixture)", total: 46 * GiB, free: 40 * GiB, unified: true }], notes: ["Shared RAM and GPU memory are counted once."] };
const catalog = [
  { id: "qwen38-27b", name: "Qwen3.8 27B", repo: "unsloth/Qwen3.8-27B-GGUF", file: "Qwen3.8-27B-UD-Q4_K_M.gguf", bytes: 16464440224 },
  { id: "qwen36-35b", name: "Qwen3.6 35B-A3B", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf", bytes: 22663387424 },
].map(entry => ({ ...entry, manifest: { repo: entry.repo, revision: "c".repeat(40), files: [{ path: entry.file, bytes: entry.bytes }] }, error: "", assessment: { ...small, hardware: sparkHardware, status: "caution", title: "May fit, with limitations", downloadBytes: entry.bytes, weightBytes: entry.bytes, kvBytes: null, estimatedBytes: null, memoryBudget: 48 * GiB * .7, reasons: ["Context-cache memory is not verified for this hybrid model."], alternatives: [] } }));
// The same two models with a context cache that could be estimated and fits: each check is a complete fit.
const fitting = catalog.map(m => ({ ...m, assessment: { ...m.assessment, status: "fits", title: "Likely to fit in memory", kvBytes: GiB, estimatedBytes: m.bytes + 2 * GiB, reasons: ["Fixture: weights and context fit with headroom."] } }));
let app, server, page, log = "", download, mode = "normal", recommendationMode = "normal", recommendationRequests = 0, releaseSlow, notifySlow, checks = 0, stalledCheck;
let runtimeInstall = { phase: "idle", message: "", downloaded: 0, total: 0 };
const errors = [];
const provider = await fakeProvider((_body, response, _n, request) => { assert.equal(request.method, "GET", "UI fit checks must not run inference"); response.end(JSON.stringify({ data: [{ id: "test-model" }] })); }, { metadata: true });
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000); page.on("pageerror", e => errors.push(e.message)); await page.emulateMedia({ reducedMotion: "reduce" });
  const output = join(root, "tests/.tmp/ui-model-fit"); mkdirSync(output, { recursive: true });
  async function capture(name) { await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); }); await page.waitForTimeout(250); const value = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")); writeFileSync(join(output, name), Buffer.from(value, "base64")); }
  await page.route("**/api/model-recommendations*", route => {
    recommendationRequests++;
    if (recommendationMode === "offline") return route.fulfill({ status: 503, json: { error: "Fixture catalog offline" } });
    const models = recommendationMode === "small" ? catalog.map(m => ({ ...m, assessment: large })) : recommendationMode === "partial" ? catalog.map((m, i) => i ? { ...m, manifest: null, assessment: null, error: "Fixture build unavailable" } : m)
      : recommendationMode === "fits" ? fitting : catalog;
    return route.fulfill({ json: { hardware: recommendationMode === "small" ? hardware : sparkHardware, models, suggestedId: ["normal", "fits"].includes(recommendationMode) ? "qwen36-35b" : null, checkedAt: Date.now() } });
  });
  await page.route("**/api/model-library?*", route => {
    const q = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: q.has("repo") ? manifest : { models: [{ id: manifest.repo, downloads: 1, gated: false }] } });
  });
  await page.route("**/api/model-library", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { settings: { directory: temp.path, llamaExecutable: join(temp.path, "llama-server.exe"), runtimeInstalled: true, tokenConfigured: false, native: { platform: "win32", arch: "arm64", automatic: true, install: runtimeInstall } }, downloads: [], externalModels: [] } });
    const body = route.request().postDataJSON();
    if (body.action === "check-fit") {
      checks++;
      if (mode === "stalled") { stalledCheck = route; return; }
      const candidate = catalog.find(m => m.repo === body.repo);
      if (candidate) { assert.equal(body.revision, candidate.manifest.revision); assert.equal(body.file, candidate.file); return route.fulfill({ json: { assessment: candidate.assessment } }); }
      if (mode === "slow") { mode = "normal"; notifySlow(); await new Promise(resolve => { releaseSlow = resolve; }); }
      if (mode === "error") return route.fulfill({ status: 400, json: { error: "Fixture temporary check failure" } });
      const assessment = mode === "disk" ? { ...small, status: "not-recommended", title: "Not enough disk space", diskEnough: false } : mode === "foreign" ? foreign : mode === "unknown" ? { ...small, status: "unknown", title: "Memory fit is not fully verified", kvBytes: null, estimatedBytes: null, memoryBudget: null } : body.file.startsWith("large") ? large : small;
      return route.fulfill({ json: { assessment } }).catch(() => {});
    }
    assert.equal(body.action, "download"); download = body;
    if (mode === "changed") return route.fulfill({ status: 409, json: { error: "Hardware assessment changed. Review the new result.", assessment: large } });
    return route.fulfill({ json: {} }); // Never a real runtime or model download.
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await page.getByRole("button", { name: "Local models", exact: true }).click();
  // Nothing is installed, so Local models opens on Get models; Review is a step there and its breadcrumb goes back.
  await page.getByRole("tab", { name: /^Get models/ }).and(page.locator("[aria-selected=true]")).waitFor();
  const back = () => page.getByRole("button", { name: "Get models", exact: true }).click();
  const recommendations = page.getByRole("region", { name: "Recommended local models", exact: true });
  const firstModel = recommendations.getByRole("article", { name: "Qwen3.8 27B", exact: true }), secondModel = recommendations.getByRole("article", { name: "Qwen3.6 35B-A3B", exact: true });
  // The shortlist now discloses hardware on request and labels only confirmed fits as recommended.
  await recommendations.locator(".sp-recommendation-hardware summary").click();
  await recommendations.getByText("Unified memory · counted once", { exact: true }).waitFor(); assert.equal(await recommendations.getByRole("article").count(), 2);
  assert.equal(await recommendations.getByText("Context memory unverified", { exact: true }).count(), 2); assert.equal(download, undefined);
  // No check is a complete fit and the server names the 35B: the provisional starter pick, in the words it had up to
  // 3.2.0 (lib/client/starterPick.ts; the redesign had dropped it and the owner asked for it back). It is marked the way
  // the redesign marks a model: first in the list, the accent edge on its card, the primary Review download. The list
  // goes on saying that no fit is confirmed.
  const marks = recommendations.locator(".sp-starter-badge"), reviewClass = model => model.getByRole("button", { name: /Review download/ }).getAttribute("class");
  const edge = model => model.evaluate(node => { const style = getComputedStyle(node); return parseFloat(style.borderLeftWidth) - parseFloat(style.borderTopWidth); });
  const firstListed = () => recommendations.getByRole("article").first().getAttribute("aria-label");
  await secondModel.getByText("Starter pick · verify fit", { exact: true }).waitFor(); assert.equal(await marks.count(), 1, "one model is marked");
  assert.equal(await firstListed(), "Qwen3.6 35B-A3B", "the starter pick stands first");
  assert.notEqual(await secondModel.getAttribute("data-preferred"), null); assert.equal(await firstModel.getAttribute("data-preferred"), null);
  assert.ok(await edge(secondModel) > 0, "the starter pick's card has the accent edge"); assert.equal(await edge(firstModel), 0);
  assert.match(await reviewClass(secondModel), /sp-lm-primary/); assert.match(await reviewClass(firstModel), /sp-lm-quiet/);
  await recommendations.getByText(/^No confirmed fit\./).waitFor();
  await recommendations.scrollIntoViewIfNeeded(); await capture("recommendations-light.png");
  await secondModel.getByRole("button", { name: /Review download/ }).click();
  await page.getByRole("region", { name: "Hardware compatibility", exact: true }).getByText("May fit, with limitations", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("GGUF file", { exact: true }).inputValue(), catalog[1].file); assert.equal(await page.getByLabel("Model runtime", { exact: true }).inputValue(), "llama"); assert.equal(download, undefined);
  assert.equal(await recommendations.isVisible(), false, "the review replaces the list in place"); await back();
  await firstModel.getByRole("button", { name: /Review download/ }).click();
  await page.getByRole("region", { name: "Hardware compatibility", exact: true }).getByText("May fit, with limitations", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("GGUF file", { exact: true }).inputValue(), catalog[0].file);
  await back(); await recommendations.waitFor();
  recommendationMode = "small"; await recommendations.getByRole("button", { name: "Refresh recommendations", exact: true }).click(); await firstModel.getByText("Not recommended for this computer", { exact: true }).waitFor();
  assert.equal(await recommendations.getByText("Recommended", { exact: true }).count(), 0);
  assert.equal(await recommendations.getByText(/Starter pick/).count(), 0); assert.equal(await marks.count(), 0, "the server names no model: none is marked");
  assert.equal(await firstListed(), "Qwen3.8 27B", "the catalog's order");
  await recommendations.getByText(/^No confirmed fit\./).waitFor();
  recommendationMode = "partial"; await recommendations.getByRole("button", { name: "Refresh recommendations", exact: true }).click(); await secondModel.getByText("Fixture build unavailable", { exact: true }).waitFor();
  assert.equal(await firstModel.getByRole("button", { name: /Review download/ }).isEnabled(), true); assert.equal(await secondModel.getByRole("button", { name: /Review download/ }).isDisabled(), true);
  recommendationMode = "offline"; await recommendations.getByRole("button", { name: "Refresh recommendations", exact: true }).click(); await recommendations.getByRole("alert").waitFor();
  assert.equal(await recommendations.getByRole("article").count(), 2); assert.equal(await firstModel.getByRole("button", { name: /Review download/ }).isDisabled(), true);
  // A complete fit is "Recommended": the same mark with the other words, and nothing says that no fit is confirmed.
  recommendationMode = "fits";
  await recommendations.getByRole("button", { name: "Refresh recommendations", exact: true }).click();
  await secondModel.getByText("Recommended", { exact: true }).waitFor(); assert.equal(await marks.count(), 1);
  assert.equal(await recommendations.getByText(/Starter pick/).count(), 0); assert.equal(await recommendations.getByText(/^No confirmed fit\./).count(), 0);
  assert.equal(await firstListed(), "Qwen3.6 35B-A3B"); assert.match(await reviewClass(secondModel), /sp-lm-primary/);
  await recommendations.scrollIntoViewIfNeeded(); await capture("recommended-light.png");
  recommendationMode = "normal";
  await recommendations.getByRole("button", { name: "Refresh recommendations", exact: true }).click();
  await recommendations.getByText("Starter pick · verify fit", { exact: true }).waitFor();
  await recommendations.getByText(/^No confirmed fit\./).waitFor();
  assert.equal(await recommendations.getByText("Context memory unverified", { exact: true }).count(), 2);
  assert.equal(await recommendations.getByText("Recommended", { exact: true }).count(), 0, "a provisional pick is not called Recommended");
  // The first reading and the five refreshes of this check (the complete fit above is the fifth request).
  assert.equal(recommendationRequests, 6, "recommendations are not refetched by the library's background job polling");
  console.log("Automatic two-model shortlist, unified memory, pinned preselection, weak hardware and retry states passed.");
  await page.getByLabel("Search Hugging Face", { exact: true }).fill("fixture/model"); await page.getByRole("button", { name: "Open repo", exact: true }).click();
  const file = page.getByLabel("GGUF file", { exact: true }), report = page.getByRole("region", { name: "Hardware compatibility", exact: true }), button = page.getByRole("button", { name: "Download & prepare", exact: true }), consent = page.getByRole("checkbox", { name: /I understand this model is not recommended/ });
  assert.equal(await button.isDisabled(), true); await file.selectOption(manifest.files[0].path);
  await report.getByText("Not recommended for this computer", { exact: true }).waitFor(); assert.equal(await button.isDisabled(), true); assert.equal(download, undefined);
  assert.equal(await report.locator("dl div").filter({ hasText: "Total download" }).locator("dd").first().innerText(), "16.0 GiB");
  await report.scrollIntoViewIfNeeded(); await capture("model-too-large-light.png");
  await consent.check(); assert.equal(await button.isEnabled(), true); await consent.uncheck();
  await report.getByText("Smaller variants in this repository", { exact: true }).click(); await report.getByRole("button", { name: /small-Q4.gguf/ }).click();
  await report.getByText("Likely to fit in memory", { exact: true }).waitFor(); assert.equal(await button.isEnabled(), true); assert.equal(await consent.count(), 0); assert.equal(download, undefined);
  console.log("Small GPU warning, total shards, opt-in and smaller-variant selection passed.");
  mode = "changed"; await button.click(); await report.getByText("Not recommended for this computer", { exact: true }).waitFor(); assert.equal(await button.isDisabled(), true);
  mode = "normal"; await report.getByRole("button", { name: "Refresh check", exact: true }).click(); await report.getByText("Likely to fit in memory", { exact: true }).waitFor();
  const slowStarted = new Promise(resolve => { notifySlow = resolve; }); mode = "slow"; await file.selectOption(manifest.files[0].path); await slowStarted; assert.equal(await button.isDisabled(), true);
  await file.selectOption("small-Q4.gguf"); await report.getByText("Likely to fit in memory", { exact: true }).waitFor(); releaseSlow(); await page.waitForTimeout(200); assert.equal(await report.getByText("Not recommended for this computer", { exact: true }).count(), 0);
  mode = "disk"; await report.getByRole("button", { name: "Refresh check", exact: true }).click(); await report.getByText("Not enough disk space", { exact: true }).waitFor(); assert.equal(await button.isDisabled(), true); assert.equal(await consent.count(), 0);
  // A model type the engine does not know is said before the download, which then needs a confirmation of its own.
  mode = "foreign"; await report.getByRole("button", { name: "Refresh check", exact: true }).click(); await report.getByText(foreign.title, { exact: true }).waitFor();
  await report.getByText(/does not know this file's model type, "mistral5"/).waitFor(); await report.getByText(/from another publisher/).waitFor();
  await page.getByText("Confirm that you want the file although llama.cpp here cannot load it.", { exact: true }).waitFor(); assert.equal(await button.isDisabled(), true);
  await report.scrollIntoViewIfNeeded(); await capture("model-type-unknown-light.png");
  await consent.check(); assert.equal(await button.isEnabled(), true); await consent.uncheck(); assert.equal(await button.isDisabled(), true);
  mode = "error"; await report.getByRole("button", { name: "Refresh check", exact: true }).click(); await report.getByRole("alert").waitFor(); assert.equal(await button.isDisabled(), true);
  await page.getByText("Compatibility check failed. See the details above and refresh the check.", { exact: true }).waitFor();
  assert.equal(await page.getByText("Checking memory and disk space…", { exact: true }).count(), 0);
  await page.clock.install(); mode = "stalled";
  await report.getByRole("button", { name: "Refresh check", exact: true }).click();
  await report.getByText("Checking this computer and model…", { exact: true }).waitFor();
  await page.clock.fastForward(60001);
  await report.getByRole("alert").filter({ hasText: "timed out" }).waitFor();
  assert.equal(await report.getByRole("button", { name: "Refresh check", exact: true }).isEnabled(), true);
  assert.equal(await page.getByText("Checking memory and disk space…", { exact: true }).count(), 0);
  assert.equal(await button.isDisabled(), true);
  await stalledCheck?.abort().catch(() => {}); await page.clock.resume();
  mode = "unknown"; await report.getByRole("button", { name: "Refresh check", exact: true }).click(); await report.getByText("Memory fit is not fully verified", { exact: true }).waitFor(); assert.equal(await button.isEnabled(), true);
  console.log("Server recheck, stale responses, disk blocking and unknown/error states passed.");
  mode = "normal"; await file.selectOption(manifest.files[0].path); await report.getByText("Not recommended for this computer", { exact: true }).waitFor(); await consent.check(); const accepted = page.waitForResponse(r => r.url().endsWith("/api/model-library") && r.request().method() === "POST" && r.request().postDataJSON().action === "download"); await button.click(); await accepted; assert.equal(download.acknowledgeRisk, true); assert.equal(download.file, manifest.files[0].path);
  await page.getByRole("checkbox", { name: /Download files only/ }).check(); await report.getByText("Not recommended for this computer", { exact: true }).waitFor(); assert.equal(await consent.isChecked(), false);
  await sessionFetch(env, base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) }); await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await page.getByRole("button", { name: "Local models", exact: true }).click();
  await page.getByLabel("Search Hugging Face", { exact: true }).fill("fixture/model"); await page.getByRole("button", { name: "Open repo", exact: true }).click(); await file.selectOption("small-Q4.gguf"); await report.getByText("Likely to fit in memory", { exact: true }).waitFor(); await report.scrollIntoViewIfNeeded(); await capture("model-fits-dark.png");
  await back(); await secondModel.getByText("Starter pick · verify fit", { exact: true }).waitFor(); await recommendations.scrollIntoViewIfNeeded(); await capture("recommendations-dark.png");
  runtimeInstall = { phase: "downloading", message: "Installing llama-b11696-bin-win-cuda-13.4-arm64.zip", downloaded: 140.1 * 1024 ** 2, total: 286.3 * 1024 ** 2 };
  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await page.getByRole("button", { name: "Local models", exact: true }).click();
  await page.getByRole("tab", { name: "Advanced", exact: true }).click();
  const installation = page.getByRole("status", { name: "Runtime installation", exact: true }).filter({ visible: true });
  await installation.getByText(runtimeInstall.message, { exact: true }).waitFor();
  for (const width of [1280, 900]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width);
    await installation.scrollIntoViewIfNeeded(); await page.waitForTimeout(100);
    const counter = await installation.locator("small").boundingBox(), cancel = await installation.getByRole("button", { name: "Cancel setup", exact: true }).boundingBox();
    assert.ok(counter && cancel);
    assert.ok(cancel.x >= counter.x + counter.width + 12 || cancel.y >= counter.y + counter.height + 8, "Cancel button must stay separated from the byte counter.");
  }
  await capture("runtime-progress-dark.png");
  assert.deepEqual(errors, []); assert.ok(checks >= 12);
  console.log("PASS: model suitability UI, full-shard sizes, smaller variants, explicit override, stale/error/disk handling and light/dark themes. No real downloads or inference.");
} catch (error) { console.error(log.slice(-2000)); if (page) console.error((await page.locator("body").innerText()).slice(-5000)); throw error; }
finally { releaseSlow?.(); if (app) await app.close(); if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; } await provider.close(); temp.cleanup(); }
