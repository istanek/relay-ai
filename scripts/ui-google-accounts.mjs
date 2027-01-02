import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-google-accounts"), errors = [], actions = [];
let app, server, log = "", accountGets = 0, rejectNextSave = false;
const scopes = { gmail: ["https://www.googleapis.com/auth/gmail.readonly"], drive: ["https://www.googleapis.com/auth/drive.readonly"], calendar: ["https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events.readonly"] };
const data = { configuration: { clientId: "", clientSecretConfigured: false, secureStorageAvailable: false }, accounts: [], authorization: null,
  bots: [{ id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa" }, { id: "researcher", name: "Scout", avatar: "🔎", color: "#38bdf8" }, { id: "coder", name: "Forge", avatar: "🛠️", color: "#fb923c" }, { id: "reviewer", name: "Sage", avatar: "🦉", color: "#4ade80" }] };
const provider = await fakeProvider((_body, response, _count, request) => {
  assert.equal(request.method, "GET", "UI smoke must not trigger model inference");
  response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
}, { metadata: true });

scopes.driveWrite = [...scopes.drive, "https://www.googleapis.com/auth/drive.file"];
scopes.driveEdit = [...scopes.driveWrite, "https://www.googleapis.com/auth/drive"];
scopes.driveDelete = [...scopes.drive, "https://www.googleapis.com/auth/drive"];
scopes.gmailWrite = [...scopes.gmail, "https://www.googleapis.com/auth/gmail.compose"];
scopes.gmailDelete = [...scopes.gmail, "https://www.googleapis.com/auth/gmail.modify"];
scopes.calendarWrite = scopes.calendarDelete = [...scopes.calendar, "https://www.googleapis.com/auth/calendar.events.owned"];

function completeAuthorization() {
  const action = actions.findLast(item => item.action === "connect"); assert.ok(action);
  data.accounts = [{ id: "fixture-account", subject: "fixture-subject", email: "workspace@example.com", enabledServices: action.services,
    grants: action.grants, grantedScopes: action.services.flatMap(service => scopes[service]), calendarIds: ["primary"], status: "connected", connectedAt: 1, updatedAt: Date.now() }];
  data.authorization = { ...data.authorization, status: "connected" };
}

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_MCP_HIDDEN: "*", SPARK_CHAT_DB: join(temp.path, "test.db"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url,
    LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated UI server must start."); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")],
    cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.setWindowOpenHandler(() => ({ action: "deny" })); });
  await page.route("**/api/accounts", async route => {
    if (route.request().method() === "GET") { accountGets++; return route.fulfill({ json: data }); }
    const body = route.request().postDataJSON(); actions.push(body);
    if (body.action === "save-client") { data.configuration.clientId = body.clientId; data.configuration.clientSecretConfigured = Boolean(body.clientSecret); }
    else if (body.action === "connect") {
      data.authorization = { id: `flow-${actions.length}`, status: "pending" };
      return route.fulfill({ json: { ...data, authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?fixture=true" } });
    } else if (body.action === "cancel-authorization") data.authorization.status = "cancelled";
    else if (body.action === "update-access") {
      if (rejectNextSave) { rejectNextSave = false; return route.fulfill({ status: 409, json: { error: "Finish or stop active agents before changing Google account access." } }); }
      data.accounts = data.accounts.map(account => account.id === body.id ? { ...account, enabledServices: body.enabledServices, grants: body.grants, calendarIds: body.calendarIds, updatedAt: Date.now() } : account);
    } else if (body.action === "test-connection") {
      // A real connection check may refresh its token and advance updatedAt.
      data.accounts = data.accounts.map(account => ({ ...account, updatedAt: account.updatedAt + 1 }));
      return route.fulfill({ json: { ...data, testResults: data.accounts[0].enabledServices.map(service => ({ service, connected: true })) } });
    }
    else if (body.action === "disconnect") { data.accounts = []; data.authorization = null; return route.fulfill({ json: { ...data, warning: "Account removed locally. Google revocation could not be confirmed." } }); }
    return route.fulfill({ json: data });
  });
  const settings = () => page.getByRole("region", { name: "Settings", exact: true });
  const accounts = () => settings().getByRole("region", { name: "Google Workspace accounts", exact: true });
  // The redesign of 3.3.0 split the section "Accounts and MCP" in two (app/SettingsNavigation.tsx): "Google Workspace"
  // holds the accounts and "MCP servers" the servers, each under its own heading.
  const openSection = name => settings().getByRole("button", { name, exact: true }).click();
  const noSecureStorage = () => accounts().getByText("Google sign-in needs secure storage. Open Relay on a desktop with system key storage enabled.", { exact: true });
  async function openSettings() {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await openSection("Google Workspace");
    await accounts().getByText("No Google account connected", { exact: true }).waitFor();
  }
  async function capture(name) {
    mkdirSync(output, { recursive: true });
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(250);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(png, "base64"));
  }
  await openSettings();
  assert.equal(await settings().getByRole("heading", { name: "Google Workspace", exact: true }).count(), 1);
  // "Add MCP server" moved with the servers to their own section: it is looked for there, then the check returns.
  await openSection("MCP servers"); await settings().getByRole("button", { name: "Add MCP server", exact: true }).waitFor();
  assert.equal(await settings().getByRole("heading", { name: "MCP servers", exact: true }).count(), 1);
  assert.equal(await settings().getByRole("button", { name: "Add MCP server", exact: true }).count(), 1);
  await openSection("Google Workspace"); await accounts().getByText("No Google account connected", { exact: true }).waitFor();
  // Before an OAuth client is saved the redesign shows no connect form at all (app/AccountsSettings.tsx renders
  // .sp-account-connect only when configured), where main showed it disabled: nothing offers a sign-in here. That the
  // form is disabled without secure storage is asserted below, once the client is saved and the form exists.
  assert.equal(await accounts().getByRole("button", { name: "Connect Google Workspace", exact: true }).count(), 0);
  await noSecureStorage().waitFor(); await capture("setup-unavailable.png");
  await settings().getByRole("button", { name: "Done", exact: true }).click(); data.configuration.secureStorageAvailable = true; await openSettings();
  // The setup instructions and their fields no longer open by themselves for a first connection (the redesign's <details> has no open attribute).
  const setup = accounts().locator("details.sp-account-setup");
  if (!await setup.evaluate(element => element.open)) await setup.locator(":scope > summary").filter({ hasText: /^Set up your Google connection$/ }).click();
  await accounts().getByLabel("Desktop OAuth client ID", { exact: true }).fill("fixture-desktop.apps.googleusercontent.com");
  await accounts().getByLabel("Client secret (if provided by Google)", { exact: true }).fill("private-ui-secret");
  await accounts().getByRole("button", { name: "Save Google setup", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Google connection setup saved." }).waitFor();
  assert.equal(await accounts().getByLabel("Client secret (if provided by Google)", { exact: true }).inputValue(), "");
  // The client ID saved here is what its field is filled from. Saved elsewhere while MCP servers is shown, the new one
  // is in the field on return and the section has no unsaved change: compared with what was saved before its own
  // save, the field counted as typed, kept the old client ID and offered it to Save settings.
  const clientIdField = accounts().getByLabel("Desktop OAuth client ID", { exact: true });
  data.configuration.clientId = "elsewhere.apps.googleusercontent.com";
  await openSection("MCP servers"); await settings().getByRole("button", { name: "Add MCP server", exact: true }).waitFor();
  await openSection("Google Workspace");
  for (let attempt = 0; attempt < 50 && await clientIdField.inputValue() !== "elsewhere.apps.googleusercontent.com"; attempt++) await page.waitForTimeout(100);
  assert.equal(await clientIdField.inputValue(), "elsewhere.apps.googleusercontent.com", "A client ID nobody typed since its save follows the one saved now");
  assert.equal(await settings().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Google Workspace", exact: true }).count(), 1,
    "A client ID saved elsewhere is not an unsaved change of this section");
  if (!await setup.evaluate(element => element.open)) await setup.locator(":scope > summary").click();
  await clientIdField.scrollIntoViewIfNeeded(); await capture("client-id-saved-elsewhere.png");
  data.configuration.clientId = "fixture-desktop.apps.googleusercontent.com";
  // The connect form exists now. Secure storage that is not available keeps it disabled, as before the client was saved on main.
  await settings().getByRole("button", { name: "Done", exact: true }).click(); data.configuration.secureStorageAvailable = false; await openSettings();
  assert.equal(await accounts().getByRole("button", { name: "Connect Google Workspace", exact: true }).isDisabled(), true);
  await noSecureStorage().waitFor();
  await settings().getByRole("button", { name: "Done", exact: true }).click(); data.configuration.secureStorageAvailable = true; await openSettings();
  const newServices = () => accounts().locator(".sp-account-connect").getByRole("group", { name: "Google services", exact: true });
  const serviceTab = name => accounts().getByRole("button", { name, exact: true }).click();
  await serviceTab("Calendar");
  await newServices().getByRole("checkbox", { name: "Calendar", exact: true }).uncheck();
  await serviceTab("Drive & Docs");
  await newServices().getByRole("checkbox", { name: "Drive & Docs", exact: true }).uncheck();
  assert.equal(await accounts().getByRole("checkbox", { name: "Spark: Drive & Docs", exact: true }).isDisabled(), true);
  await serviceTab("Gmail");
  await accounts().getByRole("checkbox", { name: "Spark: Gmail", exact: true }).check();
  await accounts().getByRole("button", { name: "Connect Google Workspace", exact: true }).click();
  await accounts().getByText("Complete sign-in in your browser", { exact: true }).waitFor();
  assert.deepEqual(actions.at(-1), { action: "connect", services: ["gmail"], grants: [{ botId: "spark", services: ["gmail"] }] });
  assert.match(await accounts().getByRole("link", { name: "Open Google sign-in", exact: true }).getAttribute("href"), /^https:\/\/accounts\.google\.com\//);
  await accounts().locator(".sp-account-authorization").scrollIntoViewIfNeeded(); await capture("sign-in-pending.png");
  await accounts().getByRole("button", { name: "Cancel sign-in", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Google sign-in cancelled." }).waitFor();
  await accounts().getByRole("button", { name: "Connect Google Workspace", exact: true }).click();
  await accounts().getByText("Complete sign-in in your browser", { exact: true }).waitFor(); completeAuthorization();
  const accountCard = () => accounts().getByRole("article", { name: "Google account workspace@example.com", exact: true });
  await accountCard().waitFor(); assert.equal(await accounts().getByRole("button", { name: "Connect another Google account", exact: true }).count(), 0);
  await page.waitForTimeout(250); const settledGets = accountGets; await page.waitForTimeout(1600); assert.equal(accountGets, settledGets, "Polling stops after sign-in completes.");
  const savedServices = () => accountCard().getByRole("group", { name: "Google services", exact: true });
  await serviceTab("Drive & Docs");
  const writes = () => savedServices().getByRole("checkbox", { name: /^Drive write/ });
  const sparkWrites = () => accountCard().getByRole("checkbox", { name: "Spark: Drive write", exact: true });
  assert.equal(await writes().isDisabled(), true);
  assert.equal(await writes().isChecked(), false);
  await savedServices().getByRole("checkbox", { name: "Drive & Docs", exact: true }).check();
  await writes().check();
  assert.equal(await sparkWrites().isDisabled(), true);
  await accountCard().getByRole("checkbox", { name: "Spark: Drive & Docs", exact: true }).check();
  assert.equal(await sparkWrites().isChecked(), false);
  await sparkWrites().check();
  await accountCard().getByText("Reconnect to allow the additional services selected above.", { exact: true }).waitFor();
  assert.equal(await accountCard().getByRole("button", { name: "Save access", exact: true }).isDisabled(), true);
  await accountCard().getByRole("button", { name: "Reconnect", exact: true }).click();
  await accounts().getByText("Complete sign-in in your browser", { exact: true }).waitFor();
  assert.equal(actions.at(-1).accountId, "fixture-account");
  assert.deepEqual(actions.at(-1).grants, [{ botId: "spark", services: ["gmail", "drive", "driveWrite"] }]);
  completeAuthorization();
  await accounts().getByText("Complete sign-in in your browser", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await sparkWrites().isChecked(), true);
  await accountCard().evaluate(node => node.scrollIntoView({ block: "start" }));
  await capture("drive-write-enabled.png");
  await writes().uncheck();
  assert.equal(await sparkWrites().isChecked(), false);
  assert.equal(await sparkWrites().isDisabled(), true);
  await serviceTab("Gmail");
  await savedServices().getByRole("checkbox", { name: "Gmail", exact: true }).uncheck(); rejectNextSave = true;
  await accountCard().getByRole("button", { name: "Save access", exact: true }).click();
  await accounts().getByRole("alert").filter({ hasText: "Finish or stop active agents" }).waitFor();
  assert.equal(await savedServices().getByRole("checkbox", { name: "Gmail", exact: true }).isChecked(), false, "Failed save preserves the draft.");
  await serviceTab("Drive & Docs");
  await accountCard().getByRole("button", { name: "Save access", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Account access saved." }).waitFor();
  assert.deepEqual(data.accounts[0].enabledServices, ["drive"]); assert.deepEqual(data.accounts[0].grants, [{ botId: "spark", services: ["drive"] }]);
  await accountCard().getByRole("checkbox", { name: "Forge: Drive & Docs", exact: true }).check();
  await accountCard().getByRole("button", { name: "Test connection", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Drive & Docs: Connected" }).waitFor();
  assert.equal(await accountCard().getByRole("checkbox", { name: "Forge: Drive & Docs", exact: true }).isChecked(), true, "Refreshing account metadata during a connection check must not discard unsaved bot grants");
  assert.equal(await accountCard().getByRole("button", { name: "Save access", exact: true }).isDisabled(), false);
  await accountCard().getByRole("button", { name: "Save access", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Account access saved." }).waitFor();
  assert.deepEqual(data.accounts[0].grants, [{ botId: "spark", services: ["drive"] }, { botId: "coder", services: ["drive"] }]);
  // The redesign keeps this section mounted behind the others while Settings is open, where main mounted it anew on
  // every return, and it read its accounts once for the whole time. It reads them again each time it is shown
  // (app/useReadWhenShown.ts): a sign-in that expired while MCP servers was shown is said on return, by one read, and
  // a grant ticked before leaving and not saved is still ticked after that read.
  const returnToAccounts = async () => {
    await openSection("MCP servers"); await settings().getByRole("button", { name: "Add MCP server", exact: true }).waitFor();
    // With an unsaved grant the section's name carries its mark, so it is not the exact name openSection looks for.
    await settings().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: /^Google Workspace/ }).click();
  };
  const unsavedGrant = accountCard().getByRole("checkbox", { name: "Sage: Drive & Docs", exact: true });
  await unsavedGrant.check();
  data.accounts = data.accounts.map(account => ({ ...account, status: "needs_reauth" }));
  const getsBeforeReturn = accountGets;
  await returnToAccounts();
  await accountCard().getByText("Reconnect needed", { exact: true }).waitFor();
  await accountCard().getByText("Google access has expired or was revoked. Reconnect this account to continue.", { exact: true }).waitFor();
  assert.equal(accountGets, getsBeforeReturn + 1, "A return to the section reads the accounts once.");
  assert.equal(await unsavedGrant.isChecked(), true, "The read on return must not discard an unsaved bot grant");
  assert.equal(await accountCard().getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  await accountCard().evaluate(node => node.scrollIntoView({ block: "start" })); await capture("expired-on-return.png");
  // Reconnected meanwhile: the next return says that too. The grant is unticked again, so nothing is left unsaved.
  data.accounts = data.accounts.map(account => ({ ...account, status: "connected" }));
  await returnToAccounts();
  await accountCard().getByText("Connected", { exact: true }).waitFor();
  assert.equal(await unsavedGrant.isChecked(), true);
  await unsavedGrant.uncheck();
  await settings().getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openSection("Google Workspace");
  await accountCard().waitFor();
  assert.equal(await accountCard().getByRole("checkbox", { name: "Forge: Drive & Docs", exact: true }).isChecked(), true, "Saved grants survive reopening Settings");
  await accountCard().getByRole("checkbox", { name: "Spark: Drive & Docs", exact: true }).uncheck();
  await accountCard().getByRole("checkbox", { name: "Forge: Drive & Docs", exact: true }).uncheck();
  await accountCard().getByRole("button", { name: "Save access", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Account access saved." }).waitFor();
  await accountCard().getByText("No bot can use this account yet.", { exact: true }).waitFor();
  assert.deepEqual(data.accounts[0].grants, [], "No bot is automatically granted access");
  assert.equal(await accountCard().getByRole("button", { name: "Save access", exact: true }).isDisabled(), true);
  await accountCard().evaluate(node => node.scrollIntoView({ block: "start" })); await capture("connected-no-bot-access.png");
  await accountCard().getByRole("checkbox", { name: "Spark: Drive & Docs", exact: true }).check();
  await accountCard().getByText("Unsaved changes across services. Save access to apply them.", { exact: true }).waitFor();
  await accountCard().getByRole("button", { name: "Save access", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Account access saved." }).waitFor();
  assert.equal(await accountCard().getByText("No bot can use this account yet.", { exact: true }).count(), 0);
  const field = name => savedServices().getByRole("checkbox", { name, exact: true });
  for (const product of ["Gmail", "Calendar", "Drive & Docs"]) {
    await serviceTab(product);
    await field(product).check();
    const write = product === "Drive & Docs" ? "Drive write" : product + " write";
    await field(write).check();
    await field(product + " delete").check();
    await field("Spark: " + product).check();
    assert.equal(await field("Spark: " + product + " delete").isChecked(), false);
    await field("Spark: " + product + " delete").check();
    assert.equal(await field("Spark: " + write).isChecked(), false);
    await field("Spark: " + write).check();
    if (product === "Drive & Docs") {
      await field("Drive & Docs edit older").check();
      await field("Spark: Drive & Docs edit older").check();
    }
    assert.equal(await field("Forge: " + product).isChecked(), false);
  }
  await accountCard().getByRole("button", { name: "Reconnect", exact: true }).click();
  await accounts().getByText("Complete sign-in in your browser", { exact: true }).waitFor();
  assert.equal(actions.at(-1).grants.length, 1);
  assert.equal(actions.at(-1).grants[0].services.length, 10);
  completeAuthorization();
  await accounts().getByText("Complete sign-in in your browser", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await field("Spark: Drive & Docs edit older").isChecked(), true);
  assert.equal(await accountCard().getByRole("button", { name: "Save access", exact: true }).isDisabled(), true);
  await accountCard().evaluate(node => node.scrollIntoView({ block: "start" })); await capture("connected-light.png");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; }); await capture("connected-dark.png");
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(760, 920); });
  await accountCard().evaluate(node => node.scrollIntoView({ block: "start" })); await capture("connected-narrow.png");
  assert.ok(await accountCard().locator(".gw-scroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await field("Drive & Docs").uncheck();
  assert.equal(await field("Spark: Drive & Docs delete").isChecked(), false);
  assert.equal(await field("Spark: Drive & Docs edit older").isChecked(), false);
  await serviceTab("Calendar");
  assert.equal(await field("Spark: Calendar delete").isChecked(), true);
  await accountCard().getByRole("button", { name: "Disconnect", exact: true }).click();
  await accountCard().getByRole("button", { name: "Keep connected", exact: true }).click(); assert.equal(data.accounts.length, 1);
  await accountCard().getByRole("button", { name: "Disconnect", exact: true }).click();
  await accountCard().getByRole("button", { name: "Disconnect account", exact: true }).click();
  await accounts().getByRole("status").filter({ hasText: "Account removed locally" }).waitFor();
  await accounts().getByText("No Google account connected", { exact: true }).waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes("private-ui-secret")); assert.deepEqual(errors, []);
  console.log("PASS: Google Workspace and MCP servers sections, secure-storage empty state and disabled connect form, setup/secret clearing, explicit service and bot grants, sign-in/cancel/poll completion, reconnect scopes, save error recovery, connection refresh preserves unsaved bot grants, an expired sign-in read on return to the section with an unsaved grant kept, saved access survives reopening, clear no-bot-access state without implicit grants, disconnect, light/dark/narrow screenshots. Isolated mocked Google account API only.");
} catch (error) {
  console.error(log.slice(-4000)); if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-7000)); console.error(errors); } throw error;
} finally {
  if (app) await app.close(); if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
