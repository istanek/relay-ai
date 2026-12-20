import {
  app, BrowserWindow, Menu, Tray, Notification, dialog, session, shell, clipboard, safeStorage, powerMonitor, desktopCapturer, systemPreferences,
} from "electron";
import { windowControls } from "./window-controls.js";
import { desktopMenu, screenSources } from "./desktop-platform.js";
import { createWindowCatalog } from "./window-catalog.js";
import { createMonitorCaptureGuard } from "./monitor-capture.js";
import { createScreenPicker, usesSystemPicker } from "./screen-sharing.js";
import { createWindowInput } from "./window-input.js";
import { createChromeTabBridge } from "./chrome-tab-bridge.js";
import { createChromeTabTrustStore } from "./chrome-tab-trust.js";
import { combineScreenTransports } from "./screen-transports.js";
import { bundledExtensionVersion, chromeExtensionArchive } from "./chrome-extension-package.js";
import { createServer } from "node:net";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { createDesktopHttpSession, trustedAppSession, protectAppNavigation, SESSION_HEADER } from "./http-session.js";
import { installHtmlVerifier } from "./html-verifier.js";
import { createPageRenderer } from "./page-renderer.js";
import { installAgentBrowser } from "./browser-sessions.js";
import { lockPortableSession, preparePortableMode } from "./portable-mode.js";
import { createPortableAppExport } from "./portable-export.js";
import { startSpectreSupervisor } from "./spectre-supervisor.js";
import { beginSession, endSession, uncaughtRecord } from "./session-record.js";
import { withEnvironment } from "./launch-environment.js";
import { failureAction, failureLinks } from "./start-failure.js";

/**
 * The window, and the server under it.
 *
 * The app needs a running Node: API routes, SQLite, the calls to the model. So
 * this is not a static page in a frame - inside the window there is a local
 * HTTP server with a webview over it. Electron is the shell because its main
 * process *is* Node, so the server runs in here rather than beside it.
 *
 * Nothing in the page knows it is in Electron. That was the rule from the
 * start, and it is what keeps the shell replaceable.
 */

// Before config.env is loaded and the server sets its own variables: a model's commands start from this, not from
// process.env (lib/security/commandEnvironment.ts).
const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, "..");
// One-use launcher receipt; never expose its path to the server/model's command
// environment, which is captured below. Normal installed launches do not use it.
const previewLaunchStatus = process.env.RELAY_PREVIEW_LAUNCH_STATUS;
delete process.env.RELAY_PREVIEW_LAUNCH_STATUS;
const portable = preparePortableMode(process.env, projectRoot);
const displayName = portable ? "Fixer" : "Relay AI";
const appIcon = extension => join(projectRoot, "build", `${portable ? "fixer-icon" : "icon"}.${extension}`);
// Chromium does not recognize Hyprland and otherwise selects basic_text even
// when Omarchy's GNOME Keyring is running. Select Secret Service before ready;
// keep explicit user overrides and the vault's rejection of insecure fallback.
if (process.platform === "linux" && /(?:^|:)hyprland(?:$|:)/i.test(process.env.XDG_CURRENT_DESKTOP || "") && !app.commandLine.hasSwitch("password-store")) {
  app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}
globalThis.__sparkChatLaunchEnvironment = Object.freeze({ ...process.env });

const standalone = join(projectRoot, process.env.SPARK_BUILD_DIR || ".next", "standalone");
function runtimeBuildId() {
  for (const file of [join(standalone, process.env.SPARK_BUILD_DIR || ".next", "BUILD_ID"), join(standalone, ".next-release", "BUILD_ID")]) {
    try { return readFileSync(file, "utf8").trim(); } catch { /* Development may not have a production build. */ }
  }
  return null;
}
let previewStartupReported = false;
let previewStartupTimer;
function reportPreviewStartup(state, fields = {}) {
  if (!previewLaunchStatus || previewStartupReported) return;
  previewStartupReported = true;
  clearTimeout(previewStartupTimer);
  try {
    writeFileSync(previewLaunchStatus + ".tmp", JSON.stringify({ state, pid: process.pid, buildId: runtimeBuildId(), ...fields }));
    renameSync(previewLaunchStatus + ".tmp", previewLaunchStatus);
  } catch { /* A closed launcher must not crash the app. */ }
}

// A separate profile supports isolated packaged-app checks without touching a
// tester's or developer's existing history. Normal launches keep their profile.
if (process.env.SPARK_CHAT_PROFILE) app.setPath("userData", process.env.SPARK_CHAT_PROFILE);
if (portable) {
  app.setName("Fixer");
  app.setPath("sessionData", portable.browser);
  if (process.platform === "win32") app.setAppUserModelId("com.istanek.spark-fixer-portable");
}

/**
 * No page this app loads (the agent browser, the HTML verifier, the page
 * renderer) speaks with the user's identity. Without an allowlist, Chromium on
 * Windows answers NTLM and Negotiate silently for intranet hosts; this one
 * matches no host, so it asks instead (the login event, which the agent browser
 * cancels). Proxies still get integrated sign-in. A launch that sets its own
 * list keeps it. Must be set before the app is ready.
 */
if (!app.commandLine.hasSwitch("auth-server-whitelist")) app.commandLine.appendSwitch("auth-server-whitelist", "no-integrated-sign-in.invalid");
// Without a handler Electron answers a TLS client-certificate request with the first certificate in the user's store.
app.on("select-client-certificate", (event, _contents, _url, _list, callback) => {
  event.preventDefault();
  try { callback(null); } catch { /* The request then fails instead of carrying a certificate. */ }
});

/**
 * The same JSON-lines file the server writes through lib/platform/log.ts, for the few
 * events that happen before or after the server exists: startup, a failed
 * start, quitting. Electron on Windows has no stdout, so this is the trace.
 * It honors SPARK_LOG_LEVEL like the server writer; its only free-text field is
 * the startup error, and rotation is left to the server, which writes far more.
 */
const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
function desktopLog(level, event, fields = {}) {
  try {
    const threshold = LOG_LEVELS[Object.hasOwn(LOG_LEVELS, process.env.SPARK_LOG_LEVEL ?? "") ? process.env.SPARK_LOG_LEVEL : "info"];
    if (LOG_LEVELS[level] < threshold) return;
    const directory = process.env.SPARK_LOG_DIR !== undefined ? process.env.SPARK_LOG_DIR : join(app.getPath("userData"), "logs");
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    appendFileSync(join(directory, "spark-chat.log"), `${JSON.stringify({ ts: new Date().toISOString(), level, event, pid: process.pid, source: "electron-main", ...fields })}\n`);
  } catch {
    // Logging must never take the window down.
  }
}

/**
 * How this session ends, in the log (electron/session-record.js). The exit line covers every exit the engine performs;
 * a session that was killed or crashed natively is reported by the next start. A lost child process and an uncaught
 * error are logged as they happen, without changing what the app does about them.
 */
function recordSessionStart() {
  const profile = app.getPath("userData");
  const previous = beginSession(profile, { pid: process.pid, started: new Date().toISOString() });
  if (previous) desktopLog("warn", "app.previous_session_not_ended", { previousPid: previous.pid ?? null, previousStarted: previous.started ?? null });
  process.on("exit", code => { desktopLog("info", "app.exit", { code }); endSession(profile, process.pid); });
}
process.on("uncaughtExceptionMonitor", error => { const record = uncaughtRecord(error); desktopLog(record.level, record.event, record.fields); });
app.on("child-process-gone", (_event, details) => {
  if (details.reason === "clean-exit") return;
  desktopLog("warn", "app.child_process_gone", { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name ?? null });
});
app.on("render-process-gone", (_event, _contents, details) => {
  if (details.reason !== "clean-exit") desktopLog("warn", "app.render_process_gone", { reason: details.reason, exitCode: details.exitCode });
});

/** In development the Next dev server is already running; just point at it. */
const devUrl = process.env.SPARK_CHAT_DEV_URL;
let mainWindow = null;
let spectreSupervisor;
// A splash can close or time out before the local server has created the real window.
// That auxiliary window disappearing must not terminate a cold startup.
let startupInProgress = true;
// Set by every before-quit: the handler first asks the app window to close (quitWaitsForWindow), then holds the quit
// back for the cleanup and asks for it again (within 12 s in the Fixer; in Relay once every hook has ended well or
// one has failed). The quit that goes through closes the windows that exist at that moment. One opened later is a
// window nobody asked to close, and the process stays for it. So while the note is set, a start whose server answers
// only then makes no app window, and a server that fails or a page whose load fails (at a start or after a Dock
// click) opens no window that reports it (startCutShort, loadMainPage and the startup below). Once the app has
// started, a Dock click still makes its window. The note is taken back in one place: the page of the app window
// refused to unload (createWindow).
let quitRequested = false;
if (!app.requestSingleInstanceLock()) {
  reportPreviewStartup("blocked", { message: "Another Relay instance is already using this profile. The requested preview did not start. Close the installed Relay app and run the preview again. Closing Relay may stop its loaded local model; load it again in the preview." });
  app.exit(previewLaunchStatus ? 1 : 0);
}
if (previewLaunchStatus) previewStartupTimer = setTimeout(() => {
  reportPreviewStartup("failed", { message: "The requested preview did not open its main window within 90 seconds. Check the app startup log before retrying." });
  app.quit(); // Only this newly launched preview; never another app/model process.
}, 90000);
app.on("second-instance", () => {
  // Auxiliary render/verification windows are deliberately hidden. Restore only
  // our app window, including when a launcher left that window hidden.
  const window = mainWindow;
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
});

/**
 * Main-process-only vault; never expose decrypt or OAuth tokens through IPC. One bridge over safeStorage (DPAPI on
 * Windows, the Keychain on macOS) serves Google accounts and the app's saved keys (lib/security/secretStore.ts).
 */
function installSecureStorage() {
  const available = () => safeStorage.isEncryptionAvailable() && (process.platform !== "linux" || !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend()));
  const bridge = Object.freeze({
    isAvailable: available,
    encrypt(value) {
      if (!available()) throw new Error("OS secure storage is unavailable.");
      return safeStorage.encryptString(value).toString("base64");
    },
    decrypt(value) {
      if (!available()) throw new Error("OS secure storage is unavailable.");
      return safeStorage.decryptString(Buffer.from(value, "base64"));
    },
  });
  globalThis.__sparkChatSecureStorage = bridge;
  globalThis.__sparkChatGoogleSecureStorage = bridge;
  globalThis.__sparkChatOpenGoogleAuthorization = async value => {
    const url = new URL(value);
    if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth" || url.username || url.password) throw new Error("Invalid Google authorization URL.");
    await shell.openExternal(url.toString());
  };
  // An MCP server's own sign-in page (lib/integrations/mcpOAuth.ts): its host is the server's choice, so only the scheme is fixed.
  // openExternal hands any scheme to the OS, and a custom protocol handler is not a web page.
  globalThis.__sparkChatOpenMcpAuthorization = async value => {
    const url = new URL(value), local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (!(url.protocol === "https:" || (url.protocol === "http:" && local)) || url.username || url.password) throw new Error("Invalid MCP authorization URL.");
    await shell.openExternal(url.toString());
  };
}

/** An ephemeral port, so two copies of the app never fight over one. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Endpoints and keys live next to the user's data, not inside the installed
 * app: changing which model answers should not mean reinstalling. A file
 * shipped with the build is the fallback. The keys themselves are encrypted in
 * config.secrets.json beside config.env; the server moves any plain ones there
 * and decrypts them into memory when it starts (lib/security/secretStore.ts).
 */
function loadConfig() {
  const candidates = [
    join(app.getPath("userData"), "config.env"),
    ...(!app.isPackaged ? [join(projectRoot, ".env.local")] : []),
  ];
  // Paths only: every name these files define stays out of a model's commands (lib/security/commandEnvironment.ts).
  globalThis.__sparkChatConfigFiles = Object.freeze(candidates);
  // Only the profile's own config.env gives its keys to the encrypted store; .env.local and another
  // SPARK_CHAT_CONFIG_FILE stay plain inputs.
  globalThis.__sparkChatProfileConfigFile = candidates[0];

  for (const path of candidates) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      if (/^\s*#/.test(line) || !line.includes("=")) continue;
      const index = line.indexOf("=");
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim();
      // The first file found wins for any key it sets.
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  }
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000), headers: globalThis.__sparkChatHttpSession ? { [SESSION_HEADER]: globalThis.__sparkChatHttpSession.token } : {} });
      if (response.ok || response.status === 404) return true;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

/**
 * fetch_page's browser for pages plain HTTP cannot read, hardened like the HTML
 * verifier and the agent browser (electron/page-renderer.js). The server picks
 * this up off globalThis and does without it when it is not there.
 */
function installPageRenderer() {
  globalThis.__sparkChatRenderPage = createPageRenderer({ BrowserWindow, session });
}

/**
 * A real folder picker, which only the shell can put on screen. The server
 * calls this when the user asks to browse, and does without it when it is not
 * there - under `npm run dev` the path gets typed instead.
 */
/**
 * A paused run is silent: the window may be behind something else or minimised, and the agent waits until someone
 * notices. Windows gets a notification and the taskbar button flashes; both are ignored while the window is the one
 * being looked at, where the card is already on screen.
 */
function installApprovalAlert() {
  globalThis.__sparkChatApprovalWaiting = (request) => {
    try {
      const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      if (!window || window.isFocused()) return;
      window.flashFrame(true);
      window.once("focus", () => { if (!window.isDestroyed()) window.flashFrame(false); });
      if (!Notification.isSupported()) return;
      const what = { write_file: "write a file", edit_file: "edit a file", run_command: "run a command", mcp_call: "call an external tool",
        ensure_runtime: "install a development runtime", install_skill: "install a skill", install_mcp_server: "add an MCP server",
        handoff_to_bot: "hand the task to another bot", schedule_task: "schedule a task", browser: "send a browser request", create_bot: "create a bot" }[request?.tool];
      const notification = new Notification({
        title: `${displayName} is waiting`,
        body: what ? `The agent asks to ${what}.` : "The agent is waiting for your approval.",
        icon: appIcon("png"),
      });
      // Clicking it is the point: it brings the window forward, where the card with the action is.
      notification.on("click", () => { if (!window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
      notification.show();
    } catch { /* A notification that cannot be shown must never hold up the run. */ }
  };
}

/**
 * Something that waits for the user where nobody is looking (lib/platform/attention.ts): a schedule that stopped
 * itself, a run without the user that waits for an approval. Unlike the approval of a chat on screen, nobody is
 * waiting at the window for these - that is the point of unattended work - so it notifies whether or not the window
 * has focus, and says what and why. The server states the title and the reason; the shell only shows them.
 */
function installAttentionAlert() {
  globalThis.__sparkChatAttention = (item) => {
    try {
      if (!Notification.isSupported()) return;
      const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const notification = new Notification({
        title: String(item?.title || `${displayName} needs your attention`).slice(0, 80),
        body: String(item?.reason || "Open the app to see what is waiting.").slice(0, 200),
        icon: appIcon("png"),
      });
      notification.on("click", () => { if (window && !window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
      notification.show();
    } catch { /* A notification that cannot be shown must never hold up the scheduler. */ }
  };
}

function installFolderPicker() {
  globalThis.__sparkChatOpenFile = (path) => shell.openPath(path);
  globalThis.__sparkChatPickFolder = async (current, title = "Choose the agent's workspace") => {
    // The app window, never a hidden reader or an offscreen agent browser window.
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const options = {
      title,
      defaultPath: current,
      properties: ["openDirectory", "createDirectory"],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  };
}

/** The main app exports only its packaged, manifest-listed runtime; profile data comes from the encrypted API request. */
function installPortableAppExport() {
  const exporter = createPortableAppExport({
    runtimeRoot: app.isPackaged ? dirname(app.getPath("exe")) : process.env.SPARK_PORTABLE_EXPORT_RUNTIME,
    architecture: process.arch,
    pickDirectory: async () => {
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const options = { title: "Choose a folder or USB drive for Fixer", properties: ["openDirectory", "createDirectory"] };
      const selected = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return selected.canceled ? null : selected.filePaths[0] ?? null;
    },
  });
  globalThis.__sparkPortableAppExport = Object.freeze({ status: exporter.status, pickDestination: exporter.pickDestination,
    validateDestinationToken: exporter.validateDestinationToken, start: exporter.start, cancel: exporter.cancel });
  globalThis.__sparkShutdownPortableExport = exporter.shutdown;
}

async function startServer() {
  if (devUrl) {
    const target = new URL(devUrl);
    if (target.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) || target.username || target.password) throw new Error("Desktop development requires a loopback HTTP server.");
    return target.origin;
  }

  const port = await freePort();

  // The standalone server resolves .next/static and public relative to its own
  // directory, and reads the port out of the environment.
  process.env.PORT = String(port);
  process.env.HOSTNAME = "127.0.0.1";
  createDesktopHttpSession(`http://127.0.0.1:${port}`);
  // An archived portable server can read through Electron's ASAR filesystem,
  // but the OS working directory must be a physical folder.
  process.chdir(portable && projectRoot.endsWith(".asar") ? portable.workspace : standalone);

  try {
    await import(pathToFileURL(join(standalone, "server.js")).href);
  } finally {
    // Next names its host process "next-server". It shares Electron's process,
    // whose name macOS uses in the application menu, including on startup failure.
    process.title = displayName;
  }

  const url = `http://127.0.0.1:${port}`;
  if (!(await waitForServer(url))) {
    throw new Error(`The local server did not answer on ${url}.`);
  }
  // Printed so the server inside the window can be reached from outside it.
  console.log(`[spark-chat] serving ${url}`);
  return url;
}

function createWindow(url, splash = null) {
  const http = globalThis.__sparkChatHttpSession;
  let screenPicker;
  const trusted = http ? trustedAppSession(http, { screenCapture: true, hasScreenSelection: contents => screenPicker?.pendingFor(contents) === true }) : null;
  const window = new BrowserWindow({
    width: portable ? 620 : 1180,
    height: portable ? 780 : 820,
    minWidth: portable ? 420 : 720,
    minHeight: 520,
    backgroundColor: "#fcfbf7",
    title: displayName,
    icon: appIcon(process.platform === "win32" ? "ico" : "png"),
    show: false,
    ...(process.platform === 'linux' ? { frame: false } : {}),
    webPreferences: {
      // The page talks to its own server over HTTP and needs nothing from
      // Electron, so it gets nothing from Electron.
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      ...(trusted ? { session: trusted.session } : {}),
    },
  });
  mainWindow = window;
  if (process.platform === 'linux') {
    const controls = windowControls(window, { name: displayName, hyprland: /(?:^|:)hyprland(?:$|:)/i.test(process.env.XDG_CURRENT_DESKTOP || '') });
    globalThis.__relayWindowControls = controls;
    let tray;
    const restore = () => { if (!window.isDestroyed()) { window.restore(); window.show(); window.focus(); } };
    try {
      tray = new Tray(appIcon('png'));
      tray.setToolTip(displayName);
      tray.setContextMenu(Menu.buildFromTemplate([{ label: `Show ${displayName}`, click: restore }, { label: 'Quit', click: () => window.close() }]));
      tray.on('click', restore);
    } catch (error) { desktopLog('warn', 'window.tray_unavailable', { error: String(error).slice(0, 300) }); }
    window.once('closed', () => { tray?.destroy(); if (globalThis.__relayWindowControls === controls) globalThis.__relayWindowControls = undefined; });
  }
  if (trusted) {
    const captureGuard = createMonitorCaptureGuard(window);
    const picker = createScreenPicker({ windowCatalog: process.platform === 'win32' ? createWindowCatalog() : undefined,
      systemPicker: usesSystemPicker({ ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') }), getSources: options => screenSources({ platform: process.platform, getStatus: kind => systemPreferences.getMediaAccessStatus(kind), getSources: opts => desktopCapturer.getSources(opts) }, options), contents: window.webContents,
      origin: new URL(url).origin, path: portable ? '/portable' : '/', onStop: () => { captureGuard.reset(); globalThis.__sparkScreenStop?.(); } });
    screenPicker = picker;
    // Load only when Chrome sharing is requested. A damaged optional trust file
    // must not prevent the rest of Relay/Fixer from starting.
    let chromeTrust;
    const trust = () => chromeTrust ??= createChromeTabTrustStore({ filePath: join(app.getPath('userData'), 'chrome-tab-trust.json') });
    const chrome = createChromeTabBridge({ trustStore: {
      getPort: () => trust().getPort(), setPort: port => trust().setPort(port),
      hasTrusted: () => trust().hasTrusted(),
      remember: (origin, token) => trust().remember(origin, token),
      verify: (origin, token) => trust().verify(origin, token),
      revoke: (origin, token) => trust().revoke(origin, token),
      prove: (...args) => trust().prove(...args), verifyProof: (...args) => trust().verifyProof(...args),
      revokeCredential: (origin, id) => trust().revokeCredential(origin, id),
      forgetAll: () => trust().forgetAll(),
    }, expectedExtensionVersion: bundledExtensionVersion(join(projectRoot, 'extensions', 'relay-tab')),
    onStart: ({ automatic, extensionVersion, expectedExtensionVersion, extensionOutdated }) => {
      desktopLog("info", "chrome.sharing.started", { automatic, extensionVersion });
      // Replaced files keep running as old code until Reload in chrome://extensions; say so before it looks like a Relay bug.
      if (extensionOutdated) desktopLog("warn", "chrome.extension.outdated", { expected: expectedExtensionVersion, running: extensionVersion });
      if (expectedExtensionVersion && !window.isDestroyed()) void window.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-chrome-extension', { detail: ${JSON.stringify({ expected: expectedExtensionVersion, running: extensionVersion, outdated: extensionOutdated === true })} }))`).catch(() => {});
    }, onStop: ({ sourceId, reason, op, detail, ageMs, extensionVersion }) => {
      // Fixed codes only (no URL, title or pixels). op/detail/ageMs/extensionVersion are what the 20 October
      // operation_failed lacked: which step failed, how soon, and which extension was talking.
      desktopLog("info", "chrome.sharing.ended", { reason, ...(op ? { op } : {}), ...(detail ? { detail } : {}), ageMs, extensionVersion });
      // Queue the page's event first. Failing the pending read below also queues 'relay-chrome-request-cancel', and the
      // page must see the disconnect before that cancel: otherwise the cancel stops the session silently and the cause
      // banner never appears (review, 2026-10-20). Both are queued to the page in this order.
      if (!window.isDestroyed()) void window.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-chrome-disconnected', { detail: ${JSON.stringify({ sourceId, reason })} }))`).catch(() => {});
      // The server words a pending read's failure from this code before the page reports anything (this all runs
      // before any page reply can arrive); the page's later report then finds nothing pending. Without it the model
      // was told "the selected chat, bot or model changed".
      try { globalThis.__sparkChromeSharingEnded?.({ sourceId, reason }); } catch { /* The page's own report still follows. */ }
      globalThis.__sparkScreenStop?.();
    } });
    globalThis.__sparkChromeTabs = chrome;
    globalThis.__sparkChromeExtensionArchive = () => chromeExtensionArchive(join(projectRoot, 'extensions', 'relay-tab'));
    const dispatchChromeRequest = (name, detail) => {
      if (window.isDestroyed()) return;
      void window.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail)} }))`).catch(() => {});
    };
    globalThis.__sparkChromeRequestTab = detail => dispatchChromeRequest('relay-chrome-request', detail);
    globalThis.__sparkChromeCancelRequest = detail => dispatchChromeRequest('relay-chrome-request-cancel', detail);
    const nativePicker = { ...picker, monitorExcludesApp: captureGuard.supported,
      async select(id) {
        await picker.select(id);
        if (!picker.pendingFor(window.webContents)) throw new Error('Screen selection was cancelled.');
        await captureGuard.prepare(id);
        if (!picker.pendingFor(window.webContents)) { captureGuard.reset(); throw new Error('Screen selection was cancelled.'); }
      } };
    const nativeInput = process.platform === 'win32' ? createWindowInput({ returnWindow: () => !window.isDestroyed() ? window.getNativeWindowHandle() : undefined }) : undefined;
    const transports = combineScreenTransports(nativePicker, nativeInput, chrome);
    globalThis.__sparkScreenPicker = transports.picker;
    globalThis.__sparkWindowInput = transports.input;
    globalThis.__sparkScreenRequestFrame = (id, requestId) => {
      if (window.isDestroyed() || !transports.picker.active()) return;
      void window.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-screen-frame-request', { detail: ${JSON.stringify({ id, requestId })} }))`).catch(() => {});
    };
    trusted.session.setDisplayMediaRequestHandler((request, callback) => picker.handle(request, result => {
      if (result.video) captureGuard.started(); else captureGuard.reset();
      callback(result);
    }));
    const stopSharing = () => { transports.picker.reset(); if (!window.isDestroyed()) void window.webContents.executeJavaScript("window.dispatchEvent(new Event('fixer-screen-stop'))").catch(() => {}); };
    window.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) transports.picker.reset(); });
    window.webContents.on('render-process-gone', stopSharing);
    powerMonitor.on('suspend', stopSharing);
    powerMonitor.on('lock-screen', stopSharing);
    window.once('closed', () => { transports.picker.reset(); void chrome.dispose(); globalThis.__sparkChromeTabs = undefined; globalThis.__sparkChromeExtensionArchive = undefined; globalThis.__sparkChromeRequestTab = undefined; globalThis.__sparkChromeCancelRequest = undefined; globalThis.__sparkScreenPicker = undefined; globalThis.__sparkWindowInput = undefined; globalThis.__sparkScreenRequestFrame = undefined; powerMonitor.removeListener('suspend', stopSharing); powerMonitor.removeListener('lock-screen', stopSharing); });
  }
  window.once("closed", () => {
    if (mainWindow === window) mainWindow = null;
    if (portable) {
      // Closing Fixer is the end of its unlocked session, not a background mode.
      // Explicit quit also closes any auxiliary window that would otherwise keep
      // window-all-closed from firing.
      lockPortableSession();
      try { globalThis.__sparkChatStopRuns?.(); } catch { /* Shutdown retries the run cleanup. */ }
      // When the page could not load, the separate recovery window still needs to accept Retry.
      if (!mainWindow) app.quit();
      return;
    }
    // Offscreen agent browser windows count as windows: without this, window-all-closed never fires.
    void globalThis.__sparkChatStopBrowser?.();
  });
  // A page with unsaved text refuses to unload (app/CodeEditor.tsx, app/TaskEditor.tsx), and its window stays. A quit
  // that had asked the window to close ends there (quitWaitsForWindow says what has been stopped by then: as a rule
  // nothing); a window asked for later is wanted again, and its failed load is reported instead of taken for one
  // more start the quit cut short. The event comes for every unload the page refuses (its close button, a
  // navigation), also while a quit is still held for its cleanup; before-quit notes that quit again before it closes
  // anything.
  window.webContents.on("will-prevent-unload", () => { quitRequested = false; });

  // macOS edit roles enable native Cmd+C/V/A and application controls.
  const menu = desktopMenu(process.platform, displayName);
  Menu.setApplicationMenu(menu ? Menu.buildFromTemplate(menu) : null);

  trusted?.register(window.webContents);
  protectAppNavigation(window.webContents, new URL(url).origin, target => shell.openExternal(target), portable ? "/portable" : "/");
  loadMainPage(window, portable ? new URL("/portable", url).href : url, splash);
  return window;
}

function loadMainPage(window, url, splash) {
  // A failed navigation can also paint an error document. Wait for both signals before revealing the app.
  const painted = new Promise(resolve => window.once("ready-to-show", resolve));
  window.once("closed", () => closeSplash(splash));
  void Promise.all([window.loadURL(url), painted]).then(() => {
    if (window.isDestroyed()) return;
    window.show();
    tellSplash(splash, 100, "Ready");
    closeSplash(splash);
    reportPreviewStartup("ready", { visible: window.isVisible(), windowId: window.id });
  }).catch(error => {
    if (window.isDestroyed() || mainWindow !== window) return;
    // A quit closes the window under a page that is still loading, and the load is reported here as failed
    // (ERR_FAILED) before the window is gone. That is not a failed start. From the redesign of 19 December 2026 to
    // the next day the window reporting one opened here, after the quit had asked the others to close, and the app
    // stayed until someone closed that window.
    if (quitRequested) { startCutShort(splash, error); window.destroy(); return; }
    reportPreviewStartup("failed", { message: `The preview window could not load: ${String(error?.message ?? error).slice(0, 300)}` });
    desktopLog("error", "app.window_load_failed", { error: String(error?.message ?? error).slice(0, 300) });
    closeSplash(splash);
    showFailure(error);
    window.destroy();
  });
}

/**
 * The window shown while the local server starts. Nothing can be served until it answers, so this is a
 * file on disk with no script, font or image fetched from anywhere.
 */
const closingSplashes = new WeakSet();
function createSplash() {
  try {
    const splash = new BrowserWindow({
      width: 460, height: 260, frame: false, transparent: false, resizable: false, movable: true,
      alwaysOnTop: true, skipTaskbar: false, show: false, title: displayName,
      backgroundColor: "#fcfbf7",
      icon: appIcon(process.platform === "win32" ? "ico" : "png"),
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    const painted = new Promise(resolve => splash.once("ready-to-show", resolve));
    const loaded = splash.loadFile(join(here, "splash.html"), { query: { portable: portable ? "1" : "0", version: app.getVersion() } });
    // First paint can precede image decoding. Finish the complete local frame while hidden;
    // never flash a partially painted transparent surface or show it after the main window.
    const timeout = setTimeout(() => closeSplash(splash), 4000);
    splash.once("closed", () => clearTimeout(timeout));
    void Promise.all([loaded, painted]).then(async () => {
      if (splash.isDestroyed() || closingSplashes.has(splash)) return;
      const ready = await splash.webContents.executeJavaScript("window.sparkSplash?.ready ?? false");
      if (splash.isDestroyed() || closingSplashes.has(splash)) return;
      if (ready === true) splash.show();
      else closeSplash(splash);
    }).catch(() => closeSplash(splash)).finally(() => clearTimeout(timeout));
    return splash;
  } catch {
    // A splash that cannot open is not a reason for the app not to start.
    return null;
  }
}

function tellSplash(splash, percent, label, version) {
  if (!splash || splash.isDestroyed()) return;
  const call = version
    ? `window.sparkSplash?.version(${JSON.stringify(version)})`
    : `window.sparkSplash?.set(${Number(percent)}, ${JSON.stringify(String(label))})`;
  splash.webContents.executeJavaScript(call, true).catch(() => { /* The splash is already gone. */ });
}

function closeSplash(splash) {
  if (!splash || splash.isDestroyed() || closingSplashes.has(splash)) return;
  closingSplashes.add(splash);
  if (!splash.isVisible()) { splash.destroy(); return; }
  // Long enough for the bar to finish its last move, short enough that nobody waits for it.
  setTimeout(() => { if (!splash.isDestroyed()) splash.close(); }, 260);
}

/**
 * A start, or a window opened again from the Dock, that a quit cut short (quitRequested). It is not a failed start
 * and no window reports one; an app window already made is destroyed by the caller. The log says so, because
 * app.started and app.exit may never be written for it (docs/HARNESS.md, app.start_cut_short).
 */
function startCutShort(splash, error) {
  desktopLog("info", "app.start_cut_short", error === undefined ? {} : { error: String(error?.message ?? error).slice(0, 300) });
  closeSplash(splash);
}

function showFailure(error) {
  const window = new BrowserWindow({
    width: 580, height: 360, minWidth: 360, minHeight: 270, title: displayName,
    icon: appIcon(process.platform === "win32" ? "ico" : "png"),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  mainWindow = window;
  window.once("closed", () => { if (mainWindow === window) mainWindow = null; });
  Menu.setApplicationMenu(null);
  const message = String(error?.message ?? error);
  const details = message.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  let restarting = false;
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => {
    event.preventDefault();
    if (restarting) return;
    // The page runs no script: a click on one of its two links arrives here as the address it would go to (start-failure.js).
    const action = failureAction(event.url);
    if (action === "retry") {
      restarting = true;
      // The next process takes what it inherits for the environment the user launched the app with (launch-environment.js).
      withEnvironment(process.env, globalThis.__sparkChatLaunchEnvironment, () => app.relaunch());
      app.quit();
    } else if (action === "copy") {
      void clipboard.writeText(`${displayName} ${app.getVersion()}\n${message}`)
        .then(() => "Details copied", () => "Select the details and copy manually")
        .then(result => window.webContents.executeJavaScript(`document.querySelector('[role=status]').textContent = ${JSON.stringify(result)}`))
        .catch(() => { /* The window may have closed while copying. */ });
    }
  });
  void window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
    <html lang="en"><meta charset="utf-8"><title>${displayName}</title>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>
      body { margin: 28px; font: 14px/1.5 "Segoe UI", system-ui, sans-serif; background: #fcfbf7; color: #212522; --accent: #af3e20; }
      @media (prefers-color-scheme: dark) { body { background: #191b19; color: #f5f3ed; --accent: #ff9d79; } }
      h1 { margin: 0 0 14px; font-size: 22px; font-weight: 600; }
      pre { max-height: 36vh; overflow: auto; overflow-wrap: anywhere; white-space: pre-wrap; font: inherit; margin: 0 0 22px; }
      a { display: inline-block; padding: 8px 14px; margin-right: 6px; border-radius: 7px; color: var(--accent); text-decoration: none; }
      a:first-of-type { background: #af3e20; color: white; }
      a:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    </style>
    <h1>${displayName} could not start</h1><pre tabindex="0">${details}</pre>
    <a href="${failureLinks.retry}">Try again</a><a href="${failureLinks.copy}">Copy details</a><p role="status"></p></html>`));
}

// Startup reports its own failures (showFailure below); nothing else waits for it.
void app.whenReady().then(async () => {
  process.env.SPARK_CHAT_CONFIG_FILE ??= join(app.getPath("userData"), "config.env");
  if (!portable) loadConfig();
  else globalThis.__sparkChatConfigFiles = Object.freeze([]);

  if (!devUrl) {
    // Keep the database with the user's other data, not inside the installed
    // application directory, which may not even be writable.
    process.env.SPARK_CHAT_DB ??= join(app.getPath("userData"), "spark-chat.db");
  }

  // Installed before the server starts, so the very first tool call can use them.
  if (!portable) {
    installPageRenderer();
    installHtmlVerifier();
    installAgentBrowser();
    installSecureStorage();
    installPortableAppExport();
  }
  installFolderPicker();
  installApprovalAlert();
  installAttentionAlert();

  const splash = createSplash();
  let serverUrl = null;
  try {
    const url = serverUrl = await startServer();
    if (quitRequested) { startCutShort(splash); return; }
    tellSplash(splash, 70, "Opening the workspace…");
    desktopLog("info", "app.started", { url, version: app.getVersion(), packaged: app.isPackaged, arch: process.arch, electron: process.versions.electron, buildDir: process.env.SPARK_BUILD_DIR || ".next", buildId: runtimeBuildId() });
    recordSessionStart();
    createWindow(url, splash);
    if (!portable && !devUrl) spectreSupervisor = startSpectreSupervisor({
      logPath: join(app.getPath("userData"), "logs", "spectre-supervisor.log"),
      databasePath: process.env.SPARK_CHAT_DB,
      onObservation: snapshot => { globalThis.__sparkSpectreObservation = snapshot; },
      onError: error => { globalThis.__sparkSpectreObservation = { checkedAt: Date.now(), available: false, limited: false, runs: [] }; desktopLog("warn", "spectre.observer_failed", { error: String(error?.message ?? error).slice(0, 200) }); },
      onRecovered: durationMs => {
        desktopLog("warn", "spectre.responsive_again", { durationMs });
        try {
          if (Notification.isSupported()) new Notification({ title: "Relay AI responded again", body: "Spectre detected that the app was temporarily unresponsive. Check your task before continuing.", icon: appIcon("png") }).show();
        } catch { /* Notifications are optional. */ }
      },
    });
  } catch (error) {
    if (quitRequested) { startCutShort(splash, error); return; }
    closeSplash(splash);
    reportPreviewStartup("failed", { message: `Relay preview startup failed: ${String(error?.message ?? error).slice(0, 300)}` });
    desktopLog("error", "app.start_failed", { error: String(error?.message ?? error).slice(0, 500) });
    showFailure(error);
  } finally {
    startupInProgress = false;
  }

  app.on("activate", () => {
    // Hidden readers and offscreen agent browsers are windows too; only the app window counts here.
    if (mainWindow && !mainWindow.isDestroyed()) return;
    // The server that is already running. Starting another picked a new port and session token, and server.js is
    // a cached import, so nothing listened there: a Dock click with only an auxiliary window open waited 30 s and
    // threw (macOS preview, 18 Oct 2026). With no server, startup failed and already said so.
    if (!serverUrl) return;
    try { createWindow(serverUrl); }
    catch (error) {
      desktopLog("error", "app.reopen_failed", { error: String(error?.message ?? error).slice(0, 500) });
      showFailure(error);
    }
  });
});

let readyToQuit = false;
let shutdownStarted = false;
// The app window a quit has asked to close and is waiting for.
let askedToClose = null;
/**
 * A quit asks the app window to close before anything is stopped, and waits for the answer. Returns true while the
 * quit waits; the window's closing asks for the quit again, which then finds no window.
 *
 * The page may refuse (unsaved text). The quit ends there, nothing has been stopped, and the window comes to the
 * front, since the page itself shows nothing. Until 20 December 2026 the cleanup ran first and the database was
 * closed before any window was asked: the page refused, its window stayed, and requests that read the database
 * (chats, tasks) answered 500 until the app was started again, while the next quit ran no cleanup (3.3.0, the real
 * shell over its own server). One answer still comes after the cleanup: that of a window a Dock click opened while
 * the cleanup ran. Its line in the log says afterCleanup; the hooks have run and later quits run none.
 *
 * A page that does not answer is closed by Chromium itself after about a second, and the quit goes on. With a
 * debugger attached, as the desktop checks have, such a page holds the quit instead, as it did before, but with
 * nothing stopped. Electron then usually says so after five seconds: the log gets a line, the window comes to the
 * front, and the wait goes on, because the page may still answer. A page whose process is gone cannot answer, so
 * its window is closed.
 */
function quitWaitsForWindow(event) {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return false;
  event.preventDefault();
  if (askedToClose === window) return true;
  askedToClose = window;
  const page = window.webContents;
  const answered = () => {
    if (askedToClose === window) askedToClose = null;
    window.removeListener("closed", closed);
    window.removeListener("unresponsive", unanswered);
    if (!window.isDestroyed()) { page.removeListener("will-prevent-unload", refused); page.removeListener("render-process-gone", gone); }
  };
  const toFront = () => { if (window.isMinimized()) window.restore(); window.show(); window.focus(); };
  const when = () => shutdownStarted ? { afterCleanup: true } : {};
  const closed = () => { answered(); app.quit(); };
  const refused = () => { answered(); desktopLog("info", "app.quit_refused", when()); toFront(); };
  const unanswered = () => { desktopLog("warn", "app.quit_unanswered", when()); toFront(); };
  const gone = () => { if (!window.isDestroyed()) window.destroy(); };
  window.once("closed", closed);
  window.once("unresponsive", unanswered);
  page.once("will-prevent-unload", refused);
  page.once("render-process-gone", gone);
  window.close();
  return true;
}
/**
 * Fold the write-ahead log back in before the process goes away. The database
 * module is inside the server bundle, so it is reached the same way the routes
 * reach it - through the global the server parked it on.
 */
app.on("before-quit", (event) => {
  quitRequested = true;
  if (quitWaitsForWindow(event)) return;
  spectreSupervisor?.stop(); spectreSupervisor = undefined;
  globalThis.__sparkSpectreObservation = undefined;
  if (portable) lockPortableSession();
  if (!readyToQuit && (globalThis.__sparkChatShutdown || globalThis.__sparkChatStopDownloads || globalThis.__sparkChatStopRuntime || globalThis.__sparkChatStopMcp || globalThis.__sparkChatStopDevelopment || globalThis.__sparkChatStopLocalModel || globalThis.__sparkChatStopDecisionModel || globalThis.__sparkChatStopGoogle || globalThis.__sparkChatStopBrowser || globalThis.__sparkShutdownPortableExport)) {
    event.preventDefault();
    if (!shutdownStarted) {
      shutdownStarted = true;
      desktopLog("info", "app.quit", {});
      const finish = () => {
        if (readyToQuit) return;
        if (deadline) clearTimeout(deadline);
        readyToQuit = true;
        app.quit();
      };
      // Runs normally get up to ten seconds to stop. A stuck provider or cleanup
      // must not leave portable Fixer running invisibly after its window closes.
      const deadline = portable ? setTimeout(() => {
        desktopLog("warn", "app.portable_shutdown_timeout", {});
        finish();
      }, 12000) : null;
      const stops = [globalThis.__sparkChatShutdown, globalThis.__sparkChatStopDownloads, globalThis.__sparkChatStopRuntime, globalThis.__sparkChatStopMcp, globalThis.__sparkChatStopDevelopment, globalThis.__sparkChatStopLocalModel, globalThis.__sparkChatStopDecisionModel, globalThis.__sparkChatStopGoogle, globalThis.__sparkChatStopBrowser, globalThis.__sparkShutdownPortableExport];
      const cleanup = stops.map(stop => Promise.resolve().then(() => stop?.()));
      // Portable cleanup runs every hook even if one throws synchronously.
      (portable ? Promise.allSettled(cleanup) : Promise.all(cleanup)).catch(() => {}).finally(finish);
    }
    return;
  }
  try {
    globalThis.sparkChatDb?.exec?.("PRAGMA wal_checkpoint(TRUNCATE)");
    globalThis.sparkChatDb?.close?.();
  } catch {
    // Nothing useful to do on the way out.
  }
});

app.on("window-all-closed", () => { if (!startupInProgress) app.quit(); });
// After sleep the server's fetch transport still holds connections from before the network changed (lib/platform/networkReset.ts).
void app.whenReady().then(() => {
  powerMonitor.on("suspend", () => { spectreSupervisor?.pause(); desktopLog("info", "app.suspend"); });
  for (const event of ["resume", "unlock-screen"]) powerMonitor.on(event, () => {
    spectreSupervisor?.resume();
    desktopLog("info", `app.${event}`);
    try { globalThis.__sparkChatNetworkReset?.(event); } catch (error) { desktopLog("warn", "app.network_reset_failed", { error: String(error?.message ?? error).slice(0, 200) }); }
  });
});
