import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, tempWorkspace } from "../tests/helpers.mjs";

/**
 * 1.0.6 surfaces: the Diagnostics tab shows the build and connections without a
 * key, and Bot settings edits a bundled specialist's tool groups. The Speed
 * section reads two seeded runs (a local chat and a cloud worker), so it shows
 * medians, dashes for what a provider did not report, and run kinds.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-diagnostics-tools.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const { TOOL_GROUPS } = await import(pathToFileURL(join(root, "lib/toolMetadata.ts")).href);
const total = TOOL_GROUPS.reduce((count, group) => count + group.tools.length, 0);
let app;
const errors = [], output = join(root, "tests/.tmp/ui-diagnostics-tools");

/** Two finished runs with stored speed stats, written before launch so the app opens a database that has them. */
async function seedSpeedRuns(database) {
  process.env.SPARK_CHAT_DB = database;
  const store = await import(pathToFileURL(join(root, "lib/db.ts")).href);
  const speed = overrides => ({ source: "llama.cpp", contextSource: "setting", outputCeiling: 16384, maxTokensMin: 16384, measured: 4, promptTokensMax: 48000, cachedTokens: 150000,
    cacheHitPct: 80, prefixPct: 92, frontChanges: 0, prefillTokens: 30000, prefillMs: 15000, prefillTps: 2000, decodeTps: 42.5, decodeSource: "server", reasoningTokens: 900,
    ttftMs: 850, ttftMaxMs: 1400, firstContentMs: 2300, prepareMs: 40, waitMs: 0, modelMs: 21000, toolsMs: 6000, reviewMs: 0, retries: 0, cutoffs: 0,
    packedMax: 0, forcedPacking: 0, omittedMax: 0, compactions: 0, ...overrides });
  const run = (conversationId, started, model, runSpeed) => {
    const id = `speed-fixture-${started}`;
    store.insertRun({ id, conversation_id: conversationId, workspace: temp.path, endpoint: "test", model, status: "running", started, ended: null, error: "", stats: "" });
    store.finishRun(id, "completed", "", { ms: 30000, completionTokens: 800, promptTokens: 160000, tokensPerSecond: 26.7, estimated: false, model, endpoint: "Fixture", rounds: 4, contextLimit: 262144, speed: runSpeed });
    return id;
  };
  const now = Date.now(), chat = store.createConversation("Speed fixture").id;
  // The local run thought at Low: a 1,024-token budget, a median request thought 536 tokens and the longest was cut at the
  // budget (its closing message is the server's and not counted).
  const parent = run(chat, now - 60000, "fixture-local", speed({ reasoningLevel: "low", reasoningBudget: 1024, reasoningPerRequest: 536, reasoningMax: 1024 }));
  // A visible turn, so the chat's receipt shows the generation rate beside the whole-run figure.
  store.addMessage(chat, "user", "Fixture question", { runId: parent });
  store.addMessage(chat, "assistant", "Fixture answer.", { runId: parent });
  const worker = run(store.createConversation("Speed worker fixture").id, now - 30000, "fixture-cloud",
    speed({ source: "openai", cachedTokens: null, cacheHitPct: null, prefillTokens: null, prefillMs: null, prefillTps: null, decodeTps: 88.2, decodeSource: "client", ttftMs: 2400 }));
  store.db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(worker, parent, "Fixture worker");
  store.closeDb();
  return chat;
}

try {
  const speedChat = await seedSpeedRuns(join(temp.path, "test.db"));
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18091", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test,local_llama", LLM_TEST_URL: "http://127.0.0.1:9/v1", LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_TEST_KEY: "fixture-key-1234567890", LLM_TEST_CONTEXT_TOKENS: "131072", LLM_MODEL: "fixture-model",
    LLM_LOCAL_LLAMA_URL: "http://127.0.0.1:18091/v1", LLM_LOCAL_LLAMA_TYPE: "openai", LLM_LOCAL_LLAMA_LABEL: "Local · llama.cpp",
    // Set here, so a development .env.local (read as a fallback) cannot decide the local window section. 8,192 is below the
    // smallest window the agent works in: it used to fill the local connection's field and fail every settings save.
    LLM_CONTEXT_TOKENS: "262144", LLAMA_MAX_CTX: "8192" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };

  // Diagnostics: build, database, connections without the key, empty log tail.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Diagnostics", exact: true }).click();
  const diagnostics = page.getByRole("region", { name: "Diagnostics", exact: true });
  await diagnostics.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  const text = await diagnostics.innerText();
  assert.match(text, /Version\s+\d+\.\d+\.\d+/, "the inlined version is shown");
  assert.match(text, /\.next-check|\.next-preview/); assert.match(text, /test\.db/); assert.match(text, /Fixture/); assert.match(text, /127\.0\.0\.1:9/); assert.match(text, /configured/);
  assert.ok(!text.includes("fixture-key-1234567890"), "the key never reaches the panel");
  assert.match(text, /Bots\s+5/);
  assert.match(text, /131,072/, "the connection's context cap is listed");
  // LLAMA_MAX_CTX is raised to the smallest window the agent works in (its tools, its system prompt and a short reply).
  const raised = text.match(/Local model server\s+Agent uses\s+([\d,]+) tokens · limited by LLAMA_MAX_CTX\s+Server starts with\s+\1 tokens/);
  assert.ok(raised, "the local server window and what limits it");
  const minimum = Number(raised[1].replace(/,/g, ""));
  assert.ok(minimum >= 12000 && minimum < 32768, `the smallest local window is ${minimum}`);
  // The row limits the window: its "limits" mark is set in capitals.
  assert.match(text, new RegExp(`LLAMA_MAX_CTX\\s*(?:LIMITS)?\\s+${raised[1]} · raised from 8,192, below what the agent's tools and a short reply need`), "the raise is told");

  // Speed: per-model medians, a dash (never a zero) where the provider reported nothing, and run kinds.
  await diagnostics.getByRole("heading", { name: "Speed", exact: true }).waitFor();
  const speedTable = diagnostics.getByRole("table", { name: "Speed by model", exact: true });
  const speedText = await speedTable.innerText();
  for (const expected of [/fixture-local/, /fixture-cloud/, /42\.5 tok\/s/, /88\.2 tok\/s/, /2,000 tok\/s/, /262,144 · Agent setting/, /80%/, /70%/, /850 ms/, /2\.4 s/]) assert.match(speedText, expected);
  const cloud = speedTable.locator("tr", { hasText: "fixture-cloud" });
  assert.equal(await cloud.getByTitle("Not reported by this provider", { exact: true }).count(), 2, "prefill and cache reuse are dashes for the cloud model");
  assert.equal(await speedTable.locator("tr", { hasText: "fixture-local" }).getByTitle("Not reported by this provider", { exact: true }).count(), 0);
  // The thinking budget a level sent and the thinking it produced, per model and level.
  assert.match(await speedTable.locator("tr", { hasText: "fixture-local" }).innerText(), /Low, budget 1,024[\s\S]*536 · max 1,024/);
  assert.equal(await cloud.getByTitle("No thinking counted: the model did not think, or its provider does not report it", { exact: true }).count(), 1);
  assert.equal(await cloud.getByTitle("Measured in the app from the first streamed token", { exact: true }).count(), 1);
  await diagnostics.getByText("Recent runs", { exact: true }).click();
  const recent = diagnostics.getByRole("table", { name: "Recent runs", exact: true });
  await recent.waitFor();
  const recentRows = await recent.locator("tbody tr").allInnerTexts();
  assert.equal(recentRows.length, 2);
  assert.match(recentRows[0], /worker\s+completed\s+fixture-cloud/); assert.match(recentRows[1], /chat\s+completed\s+fixture-local/);
  await capture("diagnostics.png");
  await page.getByRole("button", { name: "Close settings", exact: true }).click();

  // The receipt: the model's own generation rate beside the whole-run figure, which also counts tools.
  await page.locator(`[data-conversation-id="${speedChat}"] > button`).click();
  await page.locator("summary", { hasText: "Run details" }).first().click();
  const receipt = await page.locator(".sp-stats").first().innerText();
  assert.match(receipt, /42\.5 tok\/s generation · 26\.7 tok\/s overall · 30\.0s/);
  await capture("receipt.png");

  // Bot settings: Elon ships with a limited toolset, edited by group.
  await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: "Elon", exact: true }).click();
  await page.getByRole("button", { name: "Configure Elon", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Bot settings", exact: true });
  const limit = dialog.getByRole("checkbox", { name: "Limit this bot to selected tool groups", exact: true });
  await limit.waitFor(); assert.equal(await limit.isChecked(), true, "the bundled specialist is limited");
  await dialog.getByText(`18 of ${total} tools.`, { exact: false }).waitFor();
  // "Team" is the one group this bot only half has: it was whole when the bundle was exported (2026-09-23), and then
  // create_bot and update_bot joined the group (lib/toolMetadata.ts) without joining the bot. The box is therefore
  // indeterminate rather than checked, which is what the user sees and what this should assert.
  for (const [group, on] of [["Research", true], ["Workspace reading", true], ["Files and commands", false], ["Image generation", false], ["Setup and integrations", false]]) {
    assert.equal(await dialog.getByRole("checkbox", { name: new RegExp(`^${group} `) }).isChecked(), on, `${group} is ${on ? "on" : "off"} for Elon`);
  }
  const team = dialog.getByRole("checkbox", { name: /^Team / });
  assert.equal(await team.isChecked(), false, "Team is not whole for Elon");
  assert.equal(await team.evaluate(box => box.indeterminate), true, "and the part it does have shows as part of the group");
  await capture("bot-tools.png");
  await dialog.getByRole("checkbox", { name: /^Files and commands / }).check();
  await dialog.getByText(`22 of ${total} tools.`, { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Save bot", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const bots = await page.evaluate(async () => (await fetch("/api/bots")).json());
  const elon = bots.bots.find(bot => bot.name === "Elon");
  assert.equal(elon.tools.length, 22); assert.ok(elon.tools.includes("write_file") && !elon.tools.includes("generate_image"));

  // The local connection's field shows the raised window and says why; saving settings works and stores it, with
  // LLAMA_MAX_CTX as its copy for older versions of the app.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Connections", exact: true }).click();
  const localCard = page.getByRole("region", { name: "Local · llama.cpp", exact: true });
  await localCard.getByRole("button", { name: /Local · llama.cpp/ }).click();
  assert.equal(await localCard.getByRole("combobox", { name: "Server context window", exact: true }).inputValue(), String(minimum));
  await localCard.getByText(`which asks for 8,192 tokens, below the ${raised[1]} the agent's tools and a short reply need, so the window is ${raised[1]}`, { exact: false }).waitFor();
  await localCard.scrollIntoViewIfNeeded(); await capture("local-window-raised.png");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  assert.equal((await saved).status(), 200, "a small LLAMA_MAX_CTX no longer fails every settings save");
  const config = readFileSync(env.SPARK_CHAT_CONFIG_FILE, "utf8");
  assert.match(config, new RegExp(`^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=${minimum}$`, "m")); assert.match(config, new RegExp(`^LLAMA_MAX_CTX=${minimum}$`, "m"));
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ diagnosticsShown: true, keyHidden: true, speedRows: recentRows.length, elonTools: elon.tools.length, errors }, null, 2));
  console.log("Diagnostics and tools UI passed: report without the key; Speed medians, dashes, run kinds and the thinking budget with the thinking per request; Elon's groups edited and saved; a small LLAMA_MAX_CTX raised, told and saved with its copy.");
} finally {
  await app?.close().catch(() => {});
  temp.cleanup();
}
