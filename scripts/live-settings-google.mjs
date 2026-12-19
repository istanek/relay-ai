import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace, launchFolder, appWindow } from "../tests/helpers.mjs";

// Opt-in live verification. Only encrypted Google settings are copied from the
// installed profile; all UI writes and tool provenance stay in a disposable DB.
// No route/fetch/vault replacement, OAuth revoke, or mail writes. Optional agent
// verification uses only a loopback model; account data never goes to a cloud LLM.
assert.equal(process.env.SPARK_LIVE_GOOGLE_READ, "1", "Explicit live Google read opt-in is required");
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const installedDb = process.env.SPARK_LIVE_SOURCE_DB || join(process.env.APPDATA, "spark-chat", "spark-chat.db");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const readSourceSettings = () => {
  const source = new DatabaseSync(installedDb, { readOnly: true });
  try { return source.prepare("SELECT key, value FROM settings WHERE key = 'google_workspace.v1' OR key LIKE 'google_workspace.v1.credential.%' ORDER BY key").all(); }
  finally { source.close(); }
};
const original = readSourceSettings(), sourceSettings = JSON.parse(original.find(row => row.key === "google_workspace.v1").value);
assert.equal(sourceSettings.accounts.length, 1, "The explicitly selected installed profile must contain one account");
assert.equal(sourceSettings.accounts[0].status, "connected");
const database = join(temp.path, "live.db"), seeded = new DatabaseSync(database);
seeded.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
for (const row of original) seeded.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(row.key, row.value);
seeded.close();
mkdirSync(join(temp.path, "workspace"), { recursive: true });
// Chromium's Windows vault uses a DPAPI-protected profile key. Copy only that
// encrypted key, never cookies, browser preferences, or decrypted credentials.
const installedLocalState = join(dirname(installedDb), "Local State");
const encryptedProfileKey = JSON.parse(readFileSync(installedLocalState, "utf8")).os_crypt?.encrypted_key;
assert.equal(typeof encryptedProfileKey, "string", "Native profile encryption metadata must be present");
mkdirSync(join(temp.path, "profile"), { recursive: true });
writeFileSync(join(temp.path, "profile", "Local State"), JSON.stringify({ os_crypt: { encrypted_key: encryptedProfileKey } }));
const output = join(root, "tests/.tmp/live-settings-google"); mkdirSync(output, { recursive: true });
const googleOnly = process.env.SPARK_LIVE_GOOGLE_ONLY === "1", agentOnly = process.env.SPARK_LIVE_AGENT_ONLY === "1";
const proofFile = join(output, agentOnly ? "local-agent-proof.json" : googleOnly ? "google-proof.json" : "proof.json");
assert.ok(!process.env.SPARK_LIVE_CLOUD_ENDPOINT && !process.env.SPARK_LIVE_CLOUD_MODEL, "Live verification supports only a local model");
const localAgentUrl = process.env.SPARK_LIVE_LOCAL_AGENT_URL, localAgentModel = process.env.SPARK_LIVE_LOCAL_AGENT_MODEL;
const agentEndpoint = localAgentUrl && localAgentModel ? "live_local" : undefined, agentModel = localAgentModel;
const proof = { actualElectronMain: true, actualGoogleAPI: false, temporaryProfile: true, copiedEncryptedProfileKey: true, modelCalls: 0 };
let app, stage = "desktop-start";
try {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, {
    NODE_ENV: "production", SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || ".next-handoff", SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: database, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: join(temp.path, "workspace"),
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", SPARK_MCP_SERVERS: "", LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
    // These UI/account checks do not need a model endpoint. No mock server runs.
    LLM_ENDPOINTS: "unused", LLM_UNUSED_URL: "http://127.0.0.1:1/v1", LLM_UNUSED_TYPE: "openai", LLM_UNUSED_LABEL: "No model needed for this check", LLM_MODEL: "",
  });
  if (localAgentUrl && localAgentModel) {
    const address = new URL(localAgentUrl);
    assert.ok(address.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(address.hostname) && !address.username && !address.password, "The local agent must use only a loopback endpoint");
    Object.assign(env, { LLM_ENDPOINTS: "live_local", LLM_LIVE_LOCAL_URL: localAgentUrl, LLM_LIVE_LOCAL_TYPE: "openai", LLM_LIVE_LOCAL_LABEL: "Local model validation", LLM_LIVE_LOCAL_CONTEXT_TOKENS: "32768", LLM_MODEL: localAgentModel,
      LLM_MAX_TOKENS: "4096", LLM_MAX_ROUNDS: "4", LLM_ENABLE_THINKING: "false", AGENT_MAX_RUN_SECONDS: "180" });
  }
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "electron/main.js")], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  // 2026-12-19: not the redesign. electron/main.js opens a splash before the app window (createSplash, :670, then
  // createWindow, :677) and closes it once the app is shown, so firstWindow() handed back the splash, where no Settings
  // button ever appears. The app window is taken as every other script that starts the real shell takes it
  // (appWindow, tests/helpers.mjs:84).
  const page = await appWindow(app); page.setDefaultTimeout(25000);
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor();
  const api = (path, body) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    if (!response.ok) throw new Error(`Live endpoint returned HTTP ${response.status}`);
    return response.json();
  }, { path, body });
  const summary = await api("/api/accounts"); assert.equal(summary.configuration.secureStorageAvailable, true);
  assert.equal(summary.accounts.length, 1);
  proof.nativeSecureStorage = true;
  stage = "native-credential-unlock";
  proof.copiedCredentialReadable = await app.evaluate(() => {
    const rows = globalThis.sparkChatDb.prepare("SELECT key, value FROM settings WHERE key LIKE 'google_workspace.v1.credential.%'").all();
    try {
      const credentials = rows.map(row => JSON.parse(globalThis.__sparkChatGoogleSecureStorage.decrypt(row.value)));
      return credentials.some(value => typeof value.accessToken === "string" && typeof value.refreshToken === "string");
    } catch { return false; }
  });
  assert.ok(proof.copiedCredentialReadable, "Native credentials must unlock in the isolated profile");
  stage = "about";
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  if (!googleOnly) {
  await page.getByRole("button", { name: "About", exact: true }).click();
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const about = page.getByRole("region", { name: "About Relay AI", exact: true });
  await about.getByText(version, { exact: true }).waitFor(); await about.getByText("@Igor Stanek™", { exact: true }).waitFor();
  proof.aboutVersion = version; proof.aboutCredit = true;
  stage = "real-transfer-export";
  // 2026-12-19: the redesign of 3.3.0 named the section "Bots & tasks transfer" "Import & export"
  // (app/SettingsNavigation.tsx:25); the bots' export and import are its first part (app/AgentSettings.tsx:388-390).
  await page.getByRole("button", { name: "Import & export", exact: true }).click();
  const exportPath = join(temp.path, "exported.json");
  await app.evaluate(({ BrowserWindow }, path) => {
    globalThis.liveSettingsDownload = "waiting";
    BrowserWindow.getAllWindows()[0].webContents.session.once("will-download", (_event, item) => {
      item.setSavePath(path); item.once("done", (_event, state) => globalThis.liveSettingsDownload = state);
    });
  }, exportPath);
  await page.getByRole("button", { name: "Export bots and tasks", exact: true }).click();
  let download;
  for (let i = 0; i < 100; i++) { download = await app.evaluate(() => globalThis.liveSettingsDownload); if (download !== "waiting") break; await page.waitForTimeout(100); }
  assert.equal(download, "completed");
  // 2026-12-19: not followed, and not the redesign. The three counts below (4 exported, "Imported 4 bots", 8 afterwards)
  // were written for the four presets (lib/team/botTypes.ts:21-24). A fresh profile started without
  // SPARK_DEFAULT_TEAM=presets, as this one is (every SPARK_ variable is removed above), starts with the bundled team of
  // six (lib/team/bots.ts:24, lib/team/defaultBots.ts), and the export carries every bot (lib/team/botTransfer.ts:33).
  // Left as written: which team this check runs with is the owner's decision.
  const exported = JSON.parse(readFileSync(exportPath, "utf8")); assert.equal(exported.bots.length, 4);
  assert.ok(!JSON.stringify(exported).includes(sourceSettings.accounts[0].email), "Bot transfer must exclude account identity");
  proof.exportedBots = exported.bots.length;
  stage = "real-transfer-preview-import";
  const chooserEvent = page.waitForEvent("filechooser"); await page.getByRole("button", { name: "Choose configuration file", exact: true }).click();
  await (await chooserEvent).setFiles(exportPath);
  await page.getByRole("button", { name: "Check compatibility", exact: true }).click();
  const report = page.getByRole("region", { name: "Compatibility report", exact: true });
  await report.getByText("Ready to import paused", { exact: true }).waitFor();
  const importButton = report.getByRole("button", { name: "Import configuration", exact: true });
  assert.equal(await importButton.isDisabled(), true); await report.getByRole("checkbox").check(); await importButton.click();
  await page.getByRole("status").filter({ hasText: "Imported 4 bots and 0 paused tasks" }).waitFor();
  assert.equal((await api("/api/bots")).bots.length, 8); proof.previewThenConfirmedImport = true;
  }
  stage = "google-explicit-access-save";
  // 2026-12-19: the redesign of 3.3.0 split the section "Accounts and MCP" in two (app/SettingsNavigation.tsx:19-20):
  // the accounts are under "Google Workspace" (app/AgentSettings.tsx:399). It is reopened by the same name below.
  await page.getByRole("button", { name: "Google Workspace", exact: true }).click();
  const accounts = page.getByRole("region", { name: "Google Workspace accounts", exact: true });
  const account = accounts.locator(".sp-account-card"); await account.waitFor();
  await account.getByText("No bot can use this account yet.", { exact: true }).waitFor();
  // Importing bots creates duplicate display names, so select the original ID.
  const gmailGrant = account.locator(`input[id$="-spark-gmail"]`);
  await gmailGrant.check();
  await account.getByRole("button", { name: "Save access", exact: true }).click();
  await accounts.getByRole("status").filter({ hasText: "Account access saved." }).waitFor();
  assert.deepEqual((await api("/api/accounts")).accounts[0].grants, [{ botId: "spark", services: ["gmail"] }]);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await page.getByRole("button", { name: "Google Workspace", exact: true }).click();
  await account.waitFor(); assert.equal(await gmailGrant.isChecked(), true);
  proof.googleGrantSavedAndReopened = true;
  if (!agentOnly) {
  stage = "google-real-connection-check";
  const beforeCheck = (await api("/api/accounts")).accounts[0].updatedAt;
  // Expire only the copied cache timestamp to exercise a genuine OAuth refresh.
  // Tokens and network responses are real; the installed credential is untouched.
  await app.evaluate((_electron, expectedDatabase) => {
    if (process.env.SPARK_CHAT_DB !== expectedDatabase) throw new Error("Unexpected live verification profile");
    const settings = JSON.parse(globalThis.sparkChatDb.prepare("SELECT value FROM settings WHERE key = 'google_workspace.v1'").get().value);
    const key = `google_workspace.v1.credential.${settings.accounts[0].id}`;
    const row = globalThis.sparkChatDb.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    const secure = globalThis.__sparkChatGoogleSecureStorage, credential = JSON.parse(secure.decrypt(row.value));
    credential.expiresAt = 0;
    globalThis.sparkChatDb.prepare("UPDATE settings SET value = ? WHERE key = ?").run(secure.encrypt(JSON.stringify(credential)), key);
  }, database);
  proof.forcedOnlyCopiedCredentialExpiry = true;
  // A genuine OAuth refresh during Test connection must not erase this unsaved
  // UI edit. Persisted permission remains Spark/Gmail until Save is clicked.
  await gmailGrant.uncheck();
  const checkResponse = page.waitForResponse(response => response.url().endsWith("/api/accounts") && response.request().method() === "POST" && response.request().postDataJSON()?.action === "test-connection");
  await account.getByRole("button", { name: "Test connection", exact: true }).click();
  const checked = await (await checkResponse).json();
  proof.actualGoogleAPI = true;
  await account.getByRole("button", { name: "Save access", exact: true }).waitFor();
  assert.equal(await gmailGrant.isChecked(), false, "A real connection check must preserve the unsaved access edit");
  assert.deepEqual((await api("/api/accounts")).accounts[0].grants, [{ botId: "spark", services: ["gmail"] }]);
  proof.unsavedEditPreservedDuringRealCheck = true;
  proof.accountMetadataChangedDuringCheck = checked.accounts[0].updatedAt !== beforeCheck;
  assert.equal(proof.accountMetadataChangedDuringCheck, true, "Genuine OAuth refresh must update account metadata during the unsaved edit");
  await gmailGrant.check();
  proof.connectionChecks = checked.testResults.map(result => ({ service: result.service, connected: result.connected, ...(result.error ? { error: result.error } : {}) }));
  stage = "google-live-read-tool";
  // Invoke production tool dispatch in the real app main process, with its real
  // DPAPI bridge and fetch implementation. Only counts leave that process.
  proof.gmailRead = await app.evaluate(async (_electron, projectRoot) => {
    const { createRequire, registerHooks } = process.getBuiltinModule("module"), { pathToFileURL } = process.getBuiltinModule("url"), { join } = process.getBuiltinModule("path");
    const require = createRequire(join(projectRoot, "package.json"));
    // Load the unchanged production TypeScript modules in Electron's own Node
    // runtime; this only resolves source extensions and the existing @/ alias.
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) specifier = pathToFileURL(join(projectRoot, specifier.slice(2))).href;
      try { return nextResolve(specifier, context); }
      catch (error) {
        if (error.code !== "ERR_MODULE_NOT_FOUND" || (!specifier.startsWith(".") && !specifier.startsWith("file:"))) throw error;
        return nextResolve(specifier + ".ts", context);
      }
    } });
    const { createConversation } = require(join(projectRoot, "lib/storage/db.ts"));
    const { getBot } = require(join(projectRoot, "lib/team/bots.ts"));
    const { withGoogleRun, googleAccountsForBot } = require(join(projectRoot, "lib/integrations/googleWorkspacePolicy.ts"));
    const { googleApiRequest } = require(join(projectRoot, "lib/integrations/googleWorkspace.ts"));
    const { executeTool } = require(join(projectRoot, "lib/tools/tools.ts"));
    const conversation = createConversation("Live Google read verification", "spark");
    return withGoogleRun(conversation.id, "spark", async () => {
      const available = googleAccountsForBot();
      if (available.length !== 1 || !available[0].services.includes("gmail")) throw new Error("Live tool grant is unavailable");
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      const context = { conversationId: conversation.id, bot: getBot("spark") };
      let search;
      try { search = await executeTool("gmail_search", { account_id: available[0].id, query: `after:${Math.floor(midnight.getTime() / 1000)}`, limit: 1 }, context); }
      catch {
        // Public error enums only; Google error messages may contain project IDs.
        const reasons = [];
        for (const [service, url] of [["gmail", "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&fields=resultSizeEstimate"], ["drive", "https://www.googleapis.com/drive/v3/files?pageSize=1&fields=kind"]]) {
          const response = await googleApiRequest(available[0].id, url);
          const value = await response.json();
          const candidates = [...(value.error?.errors || []), ...(value.error?.details || [])].map(item => item.reason).filter(item => typeof item === "string" && /^[A-Za-z_]{1,80}$/.test(item));
          reasons.push({ service, httpStatus: response.status, reasons: [...new Set(candidates)] });
        }
        return { searchSucceeded: false, maxResults: 1, threadRead: false, diagnostics: reasons };
      }
      const rows = search.result.data.messages;
      let threadRead = false, messagesRead = 0;
      if (rows.length) {
        const thread = await executeTool("gmail_read_thread", { account_id: available[0].id, thread_id: rows[0].threadId }, context);
        threadRead = true; messagesRead = thread.result.data.messages.length;
      }
      return { searchSucceeded: true, returnedMessages: rows.length, maxResults: 1, threadRead, messagesRead };
    });
  }, root);
  }
  if (agentEndpoint && agentModel && (agentOnly || proof.gmailRead.searchSucceeded)) {
    stage = "live-local-agent-gmail";
    console.log("LIVE_GOOGLE verifying the real loopback agent through /api/chat");
    const { conversation } = await api("/api/conversations", { title: "Live Google tool availability check", bot_id: "spark" });
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    const httpStatus = await page.evaluate(async ({ id, endpoint, model, after }) => {
      const response = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(200000), body: JSON.stringify({ conversationId: id, endpoint, model, keepCurrentBot: true,
        message: { content: `Use Gmail search to find at most one message received today (query after:${after}, limit 1). Do not read message bodies or threads. Do not use other services, delegate, or change anything. Report only how many results were returned: reply with exactly the integer 0 or 1, without subjects, senders, links, or any other text.` } }) });
      // Consume the real stream without returning/logging its private tool data.
      const reader = response.body?.getReader(); if (reader) for (;;) { const chunk = await reader.read(); if (chunk.done) break; }
      return response.status;
    }, { id: conversation.id, endpoint: agentEndpoint, model: agentModel, after: Math.floor(midnight.getTime() / 1000) });
    assert.equal(httpStatus, 200);
    proof.agent = await app.evaluate((_electron, id) => {
      const run = globalThis.sparkChatDb.prepare("SELECT status, stats FROM runs WHERE conversation_id = ? ORDER BY started DESC LIMIT 1").get(id);
      const messages = globalThis.sparkChatDb.prepare("SELECT role, name, state, content FROM messages WHERE conversation_id = ? ORDER BY rowid").all(id);
      const tools = messages.filter(row => row.role === "tool").map(row => ({ name: row.name, state: row.state }));
      const search = messages.find(row => row.role === "tool" && row.name === "gmail_search" && row.state === "done");
      let count = null; try { count = JSON.parse(search.content).data.messages.length; } catch { /* Report a failed integration, never its content. */ }
      const answer = messages.filter(row => row.role === "assistant" && row.content).at(-1)?.content.trim() || "";
      const stats = JSON.parse(run.stats || "{}");
      return { status: run.status, tools, resultCount: count, replyWasOnlyCount: /^[01]\.?$/.test(answer), rounds: stats.rounds ?? null, toolCalls: stats.toolCalls ?? null };
    }, conversation.id);
    proof.agent.location = "loopback";
    proof.actualGoogleAPI = proof.agent.tools.some(tool => tool.name === "gmail_search" && tool.state === "done");
    proof.modelCalls = proof.agent.rounds;
    assert.equal(proof.agent.status, "completed");
    assert.ok(proof.actualGoogleAPI);
    assert.ok(proof.agent.resultCount === 0 || proof.agent.resultCount === 1);
    assert.equal(proof.agent.replyWasOnlyCount, true);
  }
  stage = "installed-profile-unchanged";
  assert.equal(JSON.stringify(readSourceSettings()), JSON.stringify(original), "Installed Google settings and encrypted credentials must be unchanged");
  assert.equal(JSON.parse(readFileSync(installedLocalState, "utf8")).os_crypt.encrypted_key, encryptedProfileKey, "Installed vault key must be unchanged");
  proof.installedProfileUnchanged = true;
  proof.pass = agentOnly ? proof.agent?.status === "completed" && proof.actualGoogleAPI : proof.connectionChecks.every(result => result.connected) && proof.gmailRead.searchSucceeded;
  writeFileSync(proofFile, JSON.stringify(proof, null, 2));
  console.log(JSON.stringify(proof));
  if (!proof.pass) process.exitCode = 1;
} catch (error) {
  // Do not log account identities, mail content, response bodies or credentials.
  const safeError = String(error.message).split("\n")[0].replaceAll(sourceSettings.accounts[0].email, "[account]").replaceAll(sourceSettings.accounts[0].id, "[account]").replace(/(?:file:\/\/\/|[A-Za-z]:[\\/])\S+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]").slice(0, 300);
  writeFileSync(proofFile, JSON.stringify({ ...proof, pass: false, failedStage: stage, errorType: error.name, safeError }, null, 2));
  console.error(`LIVE_SETTINGS_GOOGLE_FAILED stage=${stage} type=${error.name}`); process.exitCode = 1;
} finally {
  if (app) await app.close();
  // Removes only this verified helper-created temporary directory, locally.
  // Never call disconnect: revoking a copied refresh token affects the real app.
  temp.cleanup();
}
