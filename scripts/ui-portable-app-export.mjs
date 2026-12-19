import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { appWindow, fakeProvider } from "../tests/helpers.mjs";

// Actual packaged Relay AI -> native picker -> verified runtime copy -> actual
// exported Fixer -> local preparation -> password unlock -> local mock connection
// check. Windows shortcuts/registration use isolated folders and a private test
// registry key; uninstall/reinstall must preserve local settings/history.
// Usage: node scripts/ui-portable-app-export.mjs --exe path/to/Relay-AI.exe
const args = process.argv.slice(2);
const argument = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const executable = resolve(argument("--exe", process.env.SPARK_UI_MAIN_EXE || ".release/Relay-AI-Export-ARM64/Relay AI.exe"));
const output = resolve(argument("--output", "tests/.tmp/ui-portable-app-export"));
const exportTimeout = Number(process.env.SPARK_EXPORT_TIMEOUT_MS || 600000);
assert.ok(Number.isSafeInteger(exportTimeout) && exportTimeout >= 30000 && exportTimeout <= 3600000, "Export timeout must be 30 seconds to 1 hour");
assert.ok(existsSync(executable), "Supply the packaged Relay AI executable with --exe");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const isolated = mkdtempSync(join(tmpdir(), "relay-app-export-proof-"));
const profile = join(isolated, "Main profile"), usb = join(isolated, "USB destination");
const localAppData = join(isolated, "Isolated local application data");
const roamingAppData = join(isolated, "Isolated roaming application data");
const localDestination = join(localAppData, "Relay AI", "Fixer");
const programsDirectory = join(isolated, "Isolated Start Menu", "Programs");
const registrySubKey = `Software\\RelayAIFixerTests\\${randomUUID()}`;
const detachedUsb = join(isolated, "USB temporarily detached");
let usbDetached = false;
for (const folder of [output, profile, usb, localAppData, roamingAppData, programsDirectory, join(isolated, "workspace")]) mkdirSync(folder, { recursive: true });
writeFileSync(join(usb, "existing-file.txt"), "Keep the existing USB contents.\n");
const fixtureKey = "portable-app-export-fixture-key-only", password = "portable app export fixture password only", model = "portable-app-fixture";
const errors = [], probes = [];
const provider = await fakeProvider((body, response, _index, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "other-fixture" }, { id: model }] }));
  try {
    assert.equal(request.headers.authorization === `Bearer ${fixtureKey}`, true, "Exported saved key must reach the mock provider unchanged");
    assert.equal(body.model, model); assert.equal(body.stream, false); assert.equal(body.tools, undefined);
    assert.equal(body.messages.length, 1); assert.equal(body.messages[0].content, "Reply with OK.");
    probes.push({ selectedModel: true, savedKey: true, toolsAbsent: true });
    response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { completion_tokens: 1 } }));
  } catch (error) { errors.push(String(error)); throw error; }
}, { metadata: true });
function cleanEnvironment() {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_|MCP_|GOOGLE_|NEXT_|__NEXT_|HF_|HUGGING)/i.test(name)) delete env[name];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS; delete env.NODE_PATH;
  env.LOCALAPPDATA = localAppData; env.APPDATA = roamingAppData;
  return env;
}
const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const runPowerShell = (script, parameters = []) => promisify(execFile)(powershell,
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...parameters],
  { cwd: isolated, env: cleanEnvironment(), windowsHide: true, timeout: exportTimeout, maxBuffer: 2 * 1024 * 1024 });
const inspectionScript = join(isolated, "inspect-isolated-registration.ps1");
writeFileSync(inspectionScript, `
param([string]$RegistrySubKey,[string]$Shortcut,[switch]$Cleanup)
$ErrorActionPreference='Stop'
if ($RegistrySubKey -notmatch '^Software\\\\RelayAIFixerTests\\\\[a-f0-9-]{36}$') { throw 'Only isolated fixture registry keys are allowed.' }
$registry=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,[Microsoft.Win32.RegistryView]::Registry64)
try {
  if ($Cleanup) { $registry.DeleteSubKeyTree($RegistrySubKey,$false); exit 0 }
  $key=$registry.OpenSubKey($RegistrySubKey)
  $values=$null
  if ($null -ne $key) {
    try { $values=@{}; foreach ($name in $key.GetValueNames()) { $values[$name]=$key.GetValue($name) } }
    finally { $key.Dispose() }
  }
  $shortcutData=$null
  if ($Shortcut) {
    if (!(Test-Path -LiteralPath $Shortcut -PathType Leaf)) { throw 'Fixture shortcut is missing.' }
    $shell=New-Object -ComObject WScript.Shell
    try {
      $link=$shell.CreateShortcut($Shortcut)
      try { $shortcutData=@{target=$link.TargetPath;arguments=$link.Arguments;workingDirectory=$link.WorkingDirectory;icon=$link.IconLocation} }
      finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($link) }
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
  }
  @{registry=$values;shortcut=$shortcutData} | ConvertTo-Json -Depth 5 -Compress
} finally { $registry.Dispose() }
`);
const inspectIntegration = async shortcut => JSON.parse((await runPowerShell(inspectionScript,
  ["-RegistrySubKey", registrySubKey, ...(shortcut ? ["-Shortcut", shortcut] : [])])).stdout);
const releaseScript = join(isolated, "wait-fixture-executable-release.ps1");
writeFileSync(releaseScript, `
param([string]$Executable,[string]$FixtureRoot)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($FixtureRoot).TrimEnd('\\')+'\\'
$path=[IO.Path]::GetFullPath($Executable)
if (!$path.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) { throw 'Only a fixture executable can be probed.' }
$timer=[Diagnostics.Stopwatch]::StartNew()
while ($true) {
  try {
    $stream=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
    $stream.Dispose()
    Write-Output $timer.ElapsedMilliseconds
    exit 0
  } catch [IO.IOException] {
    if ($timer.ElapsedMilliseconds -ge 10000) { throw }
    [Threading.Thread]::Sleep(100)
  }
}
`);
const executableReleaseWaits = [];
const waitForExecutableRelease = async executable => {
  // Electron's close event can precede Windows releasing the mapped executable,
  // especially for x64 under ARM emulation. Do not treat that as an uninstall
  // request while the app is still closing; fail after a bounded wait instead.
  const { stdout } = await runPowerShell(releaseScript,
    ["-Executable", executable, "-FixtureRoot", isolated]);
  const elapsedMs = Number(stdout.trim());
  assert.ok(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 11000);
  executableReleaseWaits.push(elapsedMs);
};
const listFiles = folder => readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
  const path = join(folder, entry.name);
  assert.equal(lstatSync(path).isSymbolicLink(), false, "Fixture trees cannot contain redirected entries");
  return entry.isDirectory() ? listFiles(path) : [path];
});
const fileSnapshot = folder => listFiles(folder).sort().map(path => {
  const info = lstatSync(path);
  return { path: relative(folder, path), size: info.size, modified: info.mtimeMs };
});
const samePath = (left, right) => resolve(left).toLowerCase() === resolve(right).toLowerCase();
const moveFixtureUsb = (source, destination) => {
  assert.ok([usb, detachedUsb].includes(source) && [usb, detachedUsb].includes(destination));
  assert.equal(lstatSync(source).isSymbolicLink(), false);
  assert.ok(samePath(realpathSync(source), source));
  assert.ok(samePath(resolve(source, ".."), isolated) && samePath(resolve(destination, ".."), isolated));
  assert.equal(existsSync(destination), false, "Never replace any destination during fixture detachment");
  renameSync(source, destination);
};
const restoreUsb = () => { if (usbDetached) { moveFixtureUsb(detachedUsb, usb); usbDetached = false; } };
const mainEnvironment = { ...cleanEnvironment(), NODE_ENV: "production", SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: join(profile, "test.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"),
  AGENT_WORKSPACE: join(isolated, "workspace"), LLAMA_MODEL_DIRS: join(isolated, "no-models"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  LLM_ENDPOINTS: "nvidia", LLM_NVIDIA_URL: provider.url, LLM_NVIDIA_LABEL: "NVIDIA Inference fixture", LLM_NVIDIA_TYPE: "openai", LLM_NVIDIA_KEY: fixtureKey, LLM_MODEL: model };
let app, page, exported;
const proof = { isolated: true, packagedMain: true, nativePicker: true, serverEncryption: true };
const api = (path, options) => page.evaluate(async ({ path, options }) => { const response = await fetch(path, options); return { status: response.status, body: await response.json() }; }, { path, options });
const capture = async name => {
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
};
const until = async (check, label, timeout = 180000) => {
  const deadline = Date.now() + timeout;
  while (!(await check())) { if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 250)); }
};
const close = async () => { await app?.close(); app = null; page = null; };
try {
  app = await _electron.launch({ executablePath: executable, cwd: isolated, env: mainEnvironment, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
  proof.architecture = await app.evaluate(() => process.arch);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  // The redesign moved the export from Connections to Import & export, which it shares with the transfer of bots and
  // tasks. That page's heading has the same text as the export's summary, so the summary is the one named.
  await settings.getByRole("button", { name: "Import & export", exact: true }).click();
  await settings.locator("summary", { hasText: /^Portable Fixer$/ }).click();
  const section = settings.locator("details").filter({ has: page.locator("summary", { hasText: /^Portable Fixer$/ }) });
  await section.getByRole("combobox", { name: "Saved connection", exact: true }).selectOption("nvidia");
  await section.getByRole("searchbox", { name: "Search models", exact: true }).fill("portable-app");
  await section.getByRole("group", { name: "Matching models", exact: true }).getByRole("button", { name: model, exact: true }).click();
  assert.equal(await section.getByRole("combobox", { name: "Portable model", exact: true }).inputValue(), model);
  const exportButton = section.getByRole("button", { name: "Export Fixer app", exact: true });
  const pickButton = section.getByRole("button", { name: "Choose folder…", exact: true });
  const fillPassword = async () => {
    await section.getByLabel("Export password", { exact: true }).fill(password);
    await section.getByLabel("Confirm export password", { exact: true }).fill(password);
  };
  const availability = await api("/api/portable-app-export");
  assert.equal(availability.status, 200); assert.equal(availability.body.available, true, availability.body.reason); assert.equal(availability.body.architecture, proof.architecture);
  await pickButton.waitFor();
  proof.appVersion = availability.body.appVersion;
  await fillPassword(); assert.equal(await exportButton.isDisabled(), true, "Destination must be selected natively first");
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
  await pickButton.click(); await until(async () => !(await pickButton.isDisabled()), "cancelled folder dialog returns", 15000);
  assert.equal(await section.getByLabel("Export folder", { exact: true }).inputValue(), "");
  const chooseDestination = async () => {
    await app.evaluate(({ dialog }, destination) => { dialog.showOpenDialog = async (_window, options) => {
      const request = options ?? _window;
      if (!request.properties.includes("openDirectory")) throw new Error("Expected a native directory picker");
      return { canceled: false, filePaths: [destination] };
    }; }, usb);
    await pickButton.click();
    await until(async () => (await section.getByLabel("Export folder", { exact: true }).inputValue()) === usb, "selected destination shown", 15000);
  };
  await chooseDestination(); assert.equal(await exportButton.isDisabled(), false);
  // Exercise cancellation while the genuine runtime copy is active.
  await exportButton.click();
  await section.getByRole("progressbar", { name: "Fixer export progress", exact: true }).waitFor();
  assert.equal(await section.getByLabel("Export password", { exact: true }).inputValue(), "");
  assert.equal(await section.getByLabel("Confirm export password", { exact: true }).inputValue(), "");
  await section.getByRole("button", { name: "Cancel export", exact: true }).click();
  await section.getByText("Export cancelled.", { exact: true }).waitFor({ timeout: 60000 });
  assert.equal((await api("/api/portable-app-export")).body.job.state, "cancelled");
  assert.deepEqual(readdirSync(usb), ["existing-file.txt"], "Cancelled copy removes only its newly created output");
  proof.cancelledCopyRemoved = true;
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.__droppedExportResponse = false;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (!window.__droppedExportResponse && new URL(typeof input === "string" ? input : input.url, location.href).pathname === "/api/portable-app-export"
        && options?.method === "POST" && JSON.parse(options.body)?.action === "start" && response.status === 202) {
        window.__droppedExportResponse = true;
        throw new TypeError("Fixture: accepted export response was lost.");
      }
      return response;
    };
  });
  await chooseDestination(); await fillPassword();
  const exportStarted = Date.now();
  await exportButton.click();
  const progress = section.getByRole("progressbar", { name: "Fixer export progress", exact: true });
  await progress.waitFor();
  assert.equal(await page.evaluate(() => window.__droppedExportResponse), true, "Progress recovered after a lost accepted-start response");
  const copyingJob = (await api("/api/portable-app-export")).body.job;
  assert.equal(copyingJob.state, "copying");
  assert.ok(Number.isSafeInteger(copyingJob.completedFiles) && copyingJob.completedFiles >= 0);
  assert.ok(Number.isSafeInteger(copyingJob.totalFiles) && copyingJob.totalFiles > copyingJob.completedFiles);
  const progressUnit = copyingJob.layout === "archive" ? "bytes" : "files";
  const progressTotal = progressUnit === "bytes" ? copyingJob.totalBytes : copyingJob.totalFiles;
  await until(async () => (await progress.getAttribute("max")) === String(progressTotal), `${progressUnit} drive export progress`, 15000);
  assert.match(await progress.getAttribute("aria-valuetext"), /[\d.,\s]+ of [\d.,\s]+ files · [\d.]+ MB of [\d.]+ MB/);
  assert.match(await section.getByText(/^Copying Fixer · /).innerText(), / files · /);
  proof.progress = { unit: progressUnit, layout: copyingJob.layout || "files", showsFileAndByteCounts: true, totalFiles: copyingJob.totalFiles };
  await progress.scrollIntoViewIfNeeded();
  await capture("copying.png");
  await section.locator("summary").click();
  await section.locator("summary").click();
  await section.getByRole("progressbar", { name: "Fixer export progress", exact: true }).waitFor();
  await section.getByText(/^Fixer exported to /).waitFor({ timeout: exportTimeout });
  const result = (await api("/api/portable-app-export")).body;
  assert.equal(result.job.state, "complete"); assert.equal(result.job.completedBytes, result.job.totalBytes);
  assert.equal(result.job.completedFiles, result.job.totalFiles); assert.equal(result.job.totalFiles, copyingJob.totalFiles);
  exported = result.job.outputPath; proof.copiedBytes = result.job.totalBytes; proof.exportDurationMs = Date.now() - exportStarted;
  assert.ok(exported.startsWith(usb + "\\")); assert.ok(existsSync(join(exported, "Start Fixer.cmd"))); assert.ok(existsSync(join(exported, "runtime", "Fixer.exe")));
  assert.equal(readFileSync(join(usb, "existing-file.txt"), "utf8"), "Keep the existing USB contents.\n");
  const exportedText = readFileSync(join(exported, "profile", "portable.json"), "utf8"), exportedProfile = JSON.parse(exportedText);
  assert.equal(exportedProfile.connection.model, model); assert.equal(exportedProfile.connection.baseUrl, provider.url);
  assert.equal(exportedProfile.vault.format, "spark-portable-connection");
  assert.equal(exportedText.includes(fixtureKey) || exportedText.includes(password), false);
  assert.equal(exportedProfile.computerAccess, undefined);
  const exportRecord = JSON.parse(readFileSync(join(exported, "portable-manifest.json"), "utf8"));
  assert.match(exportRecord.exportId, /^[a-f0-9-]{36}$/);
  assert.ok(existsSync(join(exported, "runtime", "prepare-local.ps1")));
  assert.ok(existsSync(join(exported, "runtime", "local-copy-files.json")));
  const backupText = readFileSync(join(exported, "Fixer connection.json"), "utf8");
  assert.deepEqual(JSON.parse(backupText), exportedProfile.vault);
  assert.equal(backupText.includes(fixtureKey) || backupText.includes(password), false);
  proof.encryptedRecoveryBackupIncluded = true;
  proof.encryptedProfileIncluded = true; proof.settingsReopenDuringCopy = true; proof.lostStartResponseRecovered = true;
  await section.getByText(/^Fixer exported to /).evaluate(async node => {
    node.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await capture("complete.png");
  await close();
  const originalUsb = fileSnapshot(usb);
  const prepareLocal = async () => {
    const started = Date.now();
    const { stdout, stderr } = await runPowerShell(join(exported, "runtime", "prepare-local.ps1"),
      ["-PrepareOnly", "-RegisterApp", "-DestinationBase", localDestination,
        "-ProgramsDirectory", programsDirectory, "-RegistrySubKey", registrySubKey]);
    assert.equal(stdout.includes(fixtureKey) || stdout.includes(password) || stderr.includes(fixtureKey) || stderr.includes(password), false);
    assert.match(stdout, /Fixer local folder:/);
    return Date.now() - started;
  };
  const firstPreparationMs = await prepareLocal();
  const localRoot = join(localDestination, exportRecord.exportId);
  const registrationRoot = join(localDestination, "_registration");
  const registration = JSON.parse(readFileSync(join(registrationRoot, "registration.json"), "utf8"));
  assert.equal(registration.currentExportId, exportRecord.exportId);
  assert.equal(registration.registrySubKey, registrySubKey);
  assert.ok(samePath(registration.programsDirectory, programsDirectory));
  assert.ok(registration.exports.some(item => item.exportId === exportRecord.exportId && /^[a-f0-9]{64}$/.test(item.receiptSha256)));
  const shortcuts = listFiles(programsDirectory).filter(path => path.toLowerCase().endsWith(".lnk"));
  assert.equal(shortcuts.length, 1, "Register one isolated Start menu shortcut");
  const shortcutPath = shortcuts[0];
  const integration = await inspectIntegration(shortcutPath);
  assert.equal(integration.registry.DisplayName, "Fixer");
  assert.equal(integration.registry.DisplayVersion, proof.appVersion);
  assert.ok(samePath(integration.registry.InstallLocation, localRoot));
  assert.ok(integration.registry.UninstallString.includes(join(registrationRoot, "uninstall.ps1")));
  assert.ok(samePath(integration.shortcut.target, join(localRoot, "runtime", "Fixer.exe")));
  assert.equal(integration.shortcut.arguments, "");
  assert.ok(samePath(integration.shortcut.workingDirectory, localRoot));
  assert.ok(samePath(integration.shortcut.icon.replace(/,\s*-?\d+$/, ""), join(localRoot, "runtime", "Fixer.exe")));
  assert.ok(existsSync(join(localRoot, "runtime", "Fixer.exe")));
  assert.deepEqual(JSON.parse(readFileSync(join(localRoot, "profile", "portable.json"), "utf8")), exportedProfile);
  assert.equal(existsSync(join(localRoot, "profile", "spark-chat.db")), false, "Preparation seeds only the connection, not chat history");
  moveFixtureUsb(usb, detachedUsb); usbDetached = true;
  app = await _electron.launch({ executablePath: integration.shortcut.target, cwd: integration.shortcut.workingDirectory,
    env: { ...cleanEnvironment(), LOCALAPPDATA: localAppData }, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.waitForURL("**/portable"); assert.equal(await page.title(), "Fixer");
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), join(localRoot, "profile"));
  const dialog = page.getByRole("dialog", { name: "Connection & access", exact: true });
  await dialog.waitFor();
  const locked = (await api("/api/portable")).body;
  assert.deepEqual(locked.vault, { stored: true, locked: true });
  assert.deepEqual(locked.bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(probes.length, 0, "Locked app cannot use its saved key");
  assert.equal(existsSync(usb), false, "The actual local shortcut target started with its USB source detached");
  restoreUsb();
  await dialog.getByLabel("Connection password", { exact: true }).fill(password);
  await dialog.getByRole("button", { name: "Unlock connection", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByRole("button", { name: "Test connection", exact: true }).click();
  await until(() => probes.length === 1, "exported key reaches only the local mock provider", 15000);
  await dialog.getByRole("button", { name: "Test connection", exact: true }).waitFor();
  await capture("exported-fixer-unlocked.png");
  proof.portableLaunch = { lockedUntilPassword: true, sameSavedKeyReachedMock: true, selectedModel: true, commandsDisabled: true };
  const chat = await api("/api/conversations", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Local preparation persistence fixture", bot_id: "fixer" }) });
  assert.equal(chat.status, 200); assert.ok(chat.body.conversation.id);
  // The redesigned dialog shows one step at a time and opens a working connection on Connect manually. The saved key
  // is under Other options > Manage saved key, and Forget asks once more there before it removes the key.
  await dialog.getByRole("button", { name: "Other options", exact: true }).click();
  await dialog.getByRole("button", { name: /^Manage saved key\s*Lock or remove the saved connection\.$/ }).click();
  await dialog.getByRole("button", { name: "Forget saved key…", exact: true }).click();
  await dialog.getByRole("button", { name: "Forget saved key", exact: true }).click();
  await until(async () => !(await api("/api/portable")).body.vault.stored, "forget removes the local vault", 15000);
  writeFileSync(join(localRoot, "workspace", "keep-local.txt"), "Local workspace must survive repeated preparation.\n");
  // Exercise the actual window close, not only Playwright's app.close().
  const exited = app.waitForEvent("close", { timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
    setTimeout(() => main.close(), 0);
  });
  await exited; app = null; page = null;
  const localSettings = readFileSync(join(localRoot, "profile", "portable.json"));
  const localDatabase = readFileSync(join(localRoot, "profile", "spark-chat.db"));
  assert.equal(JSON.parse(localSettings).vault, undefined);
  const repeatedPreparationMs = await prepareLocal();
  assert.deepEqual(readFileSync(join(localRoot, "profile", "portable.json")), localSettings, "Later USB starts must not restore a forgotten local key");
  assert.deepEqual(readFileSync(join(localRoot, "profile", "spark-chat.db")), localDatabase, "Preparation must preserve local chat history byte-for-byte");
  assert.equal(readFileSync(join(localRoot, "workspace", "keep-local.txt"), "utf8"), "Local workspace must survive repeated preparation.\n");
  assert.equal(readFileSync(join(exported, "profile", "portable.json"), "utf8"), exportedText, "The original USB connection is unchanged");
  app = await _electron.launch({ executablePath: join(localRoot, "runtime", "Fixer.exe"), cwd: isolated,
    env: { ...cleanEnvironment(), LOCALAPPDATA: localAppData }, timeout: 60000 });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  const reopened = (await api("/api/portable")).body;
  assert.deepEqual(reopened.vault, { stored: false, locked: false });
  assert.equal(reopened.connection.hasKey, false);
  assert.equal(reopened.requiresKey, true);
  assert.equal(reopened.configured, false, "Forgotten credentials cannot become an apparently configured keyless connection");
  assert.deepEqual(reopened.bot.computerAccess, { commands: "disabled", readFolders: [] });
  // With no saved connection the redesigned dialog opens on its list of choices; the form that holds Test connection
  // is Connect manually.
  const setup = page.getByRole("dialog", { name: "Connection & access", exact: true });
  await setup.getByRole("button", { name: /^Connect manually\s*Set the server, model and optional API key\.$/ }).click();
  assert.equal(await setup.getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  assert.ok((await api("/api/conversations")).body.conversations.some(item => item.id === chat.body.conversation.id));
  assert.equal(probes.length, 1, "Reopening and preparation do not silently probe or restore the key");
  proof.localPreparation = { firstPreparationMs, repeatedPreparationMs, isolatedDestination: true,
    explicitDestinationAndLocalAppData: true, forgottenVaultNotRestored: true, historyPreserved: true, workspacePreserved: true, sourceProfileUnchanged: true };
  await close();
  const beforeUninstallSettings = readFileSync(join(localRoot, "profile", "portable.json"));
  const beforeUninstallDatabase = readFileSync(join(localRoot, "profile", "spark-chat.db"));
  writeFileSync(join(localDestination, "unrelated-local-file.txt"), "Uninstall must preserve neighboring files.\n");
  const uninstall = async removeData => {
    await waitForExecutableRelease(join(localRoot, "runtime", "Fixer.exe"));
    return runPowerShell(join(registrationRoot, "uninstall.ps1"),
      ["-Action", "Uninstall", "-Confirmed", ...(removeData ? ["-RemoveData"] : []),
        "-ProgramsDirectory", programsDirectory, "-RegistrySubKey", registrySubKey]);
  };
  await uninstall(false);
  assert.equal(existsSync(join(localRoot, "runtime")), false, "Default uninstall removes the local runtime");
  assert.equal(existsSync(shortcutPath), false);
  assert.equal((await inspectIntegration()).registry, null);
  assert.equal(JSON.parse(readFileSync(join(localRoot, "local-copy.json"), "utf8")).runtimeRemoved, true);
  assert.deepEqual(readFileSync(join(localRoot, "profile", "portable.json")), beforeUninstallSettings);
  assert.deepEqual(readFileSync(join(localRoot, "profile", "spark-chat.db")), beforeUninstallDatabase);
  assert.equal(readFileSync(join(localRoot, "workspace", "keep-local.txt"), "utf8"), "Local workspace must survive repeated preparation.\n");
  const reinstallMs = await prepareLocal();
  assert.ok(existsSync(join(localRoot, "runtime", "Fixer.exe")));
  assert.deepEqual(readFileSync(join(localRoot, "profile", "portable.json")), beforeUninstallSettings, "Reinstallation must not restore a forgotten credential");
  assert.deepEqual(readFileSync(join(localRoot, "profile", "spark-chat.db")), beforeUninstallDatabase);
  const reinstalled = await inspectIntegration(shortcutPath);
  assert.equal(reinstalled.registry.DisplayName, "Fixer");
  assert.ok(samePath(reinstalled.shortcut.target, integration.shortcut.target));
  app = await _electron.launch({ executablePath: reinstalled.shortcut.target, cwd: reinstalled.shortcut.workingDirectory,
    env: cleanEnvironment(), timeout: 60000 });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  const afterReinstall = (await api("/api/portable")).body;
  assert.equal(afterReinstall.connection.hasKey, false); assert.equal(afterReinstall.requiresKey, true); assert.equal(afterReinstall.configured, false);
  assert.deepEqual(afterReinstall.vault, { stored: false, locked: false });
  assert.ok((await api("/api/conversations")).body.conversations.some(item => item.id === chat.body.conversation.id));
  await close();
  await uninstall(true);
  assert.equal(existsSync(localRoot), false, "Explicit data removal deletes only the owned local installation");
  assert.equal(existsSync(shortcutPath), false);
  assert.equal((await inspectIntegration()).registry, null);
  assert.equal(readFileSync(join(localDestination, "unrelated-local-file.txt"), "utf8"), "Uninstall must preserve neighboring files.\n");
  assert.deepEqual(fileSnapshot(usb), originalUsb, "Registration/uninstall must not modify the USB source");
  assert.equal(probes.length, 1);
  proof.windowsIntegration = { isolatedProgramsDirectory: true, isolatedRegistry64: true, actualShortcutVerified: true,
    localShortcutTargetStartedWithoutUsb: true, initialLaunchLocked: true, uninstallRemovesShortcutAndRegistry: true,
    keepDataUninstallPreservesProfileAndHistory: true, reinstallMs, reinstallPreservesForgottenKey: true,
    explicitRemoveDataPasses: true, unrelatedLocalFilePreserved: true, usbSourceUnchanged: true, executableReleaseWaits };
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ ...proof, exported, localRoot, probes, errors }, null, 2) + "\n");
  console.log(`PASS packaged Fixer export, isolated Windows integration, shortcut startup without USB, saved-key probe and uninstall/reinstall isolation: ${output}`);
} catch (error) {
  if (app && page && !page.isClosed()) await capture("failure.png").catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {}); restoreUsb();
  await runPowerShell(inspectionScript, ["-RegistrySubKey", registrySubKey, "-Cleanup"]).catch(error => {
    console.error(`Could not remove isolated registry test key ${registrySubKey}: ${error.message}`);
  });
  await provider.close(); console.log(`Isolated exported runtime retained at ${isolated}`);
}
