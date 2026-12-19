# Portable Fixer

Portable Fixer is a separate Windows application with a compact interface for computer diagnosis and explicitly
approved repairs. It is named **Fixer** in its splash, its window title and its executable, `runtime/Fixer.exe`. It
exposes one protected Fixer bot. It can import one explicitly exported, password-protected inference connection,
including its existing API key. The runtime reuses the packaged application code, but exposes only Fixer's interface
and restricted endpoints. Main-app team settings, local models, configured MCP servers and imported skills are not
copied.

Windows ARM64 is the primary target. A separate x64 folder can be built using the matching x64 runtime. An x64 check
under Windows ARM emulation is not a test on a physical Intel/AMD computer.

A Fixer folder is produced in one of two ways:

- **Exported from an installed Relay AI for Windows.** Every Windows release carries the prepared portable
  application in `resources/portable-export/`; `scripts/prepare-portable-export.mjs` builds it while `npm run dist`
  packages the release. **Settings > Import & export > Portable Fixer** copies it to a folder you choose, together with
  one encrypted connection. This is the normal way and is described first.
- **Built by a developer** with `scripts/portable-fixer.mjs`, from a fresh build and an unpacked release runtime,
  without a connection. See [Build a test folder](#build-a-test-folder).

The build notes, measured sizes and test runs recorded when the export was built are in
[PORTABLE-FIXER-VALIDATION-2026-10-14.md](reports/PORTABLE-FIXER-VALIDATION-2026-10-14.md).

## Export the complete app to USB

1. In Relay AI, open **Settings > Import & export > Portable Fixer**. Save any pending connection changes first.
2. Choose a saved connection and model. Enter and confirm an export password.
3. Choose **Choose folder…** and select the USB drive or another writable folder in the Windows folder picker.
4. Choose **Export Fixer app** and wait for the completed folder path. Progress is shown while copying; **Cancel
   export** removes only that export's unfinished folder. Closing Settings leaves copying running; reopen the
   section to see its progress.
5. Keep the resulting folder together. Open **Start Fixer.cmd**, enter the export password in **Connection &
   access**, and choose **Unlock connection**. The connection and its existing API key are already included; no
   separate JSON import is needed.

The architecture follows the running Relay AI application: ARM64 exports ARM64, and x64 exports x64 for Intel/AMD.
An x64 app running under Windows ARM emulation still exports x64. The export includes the runtime and the Fixer
icon, so no Node.js installation is required to start it. This is a folder containing the app, not a single-file
executable.

Each export creates a new folder, named `Fixer-<version>-<architecture>`, and leaves previous exports untouched. It
copies only the release's listed, hashed runtime files and the selected encrypted connection. Main-app chats, other
keys, models and computer permissions are not copied. Repair commands start disabled and folder grants reset on
each launch. Keep the password separately from the USB drive. Windows desktop releases contain the required export
resources; a browser or development session can still export the connection file separately.

Release builds store the portable application in an ASAR archive prepared when the release is built. Electron reads
the archive directly, so Fixer does not unpack thousands of files at export or on first launch, and an export to a
USB drive writes one large archive instead of many small files. The encrypted profile, the recovery file and the
export manifest are added at export.

`scripts/ui-portable-app-export.mjs --exe <Relay AI.exe> --output <proof-folder>`, with `SPARK_PLAYWRIGHT_MODULE`
pointing to Playwright's `index.mjs`, checks the export against a packaged app. It exports to a test folder (the
answer of the Windows folder dialog is supplied by the test), cancels one export while files are being copied,
starts the exported Fixer, unlocks its encrypted connection and tests the saved key and model against a local mock
provider.

## Start and connect

1. Keep the entire exported folder together on a local drive or USB drive.
2. Open **Start Fixer.cmd**. It first prepares a local copy in `%LOCALAPPDATA%\Relay AI\Fixer\<exportId>`, showing
   copy progress, then opens that copy. It also adds **Fixer** to the current user's Start menu and Windows
   installed-app list. Afterward, find **Fixer** through Start or Windows Search; this shortcut opens the local copy
   without the USB drive. Later launches reuse it. No administrator access or preinstalled Node.js/Python is
   needed. The local copy keeps its own chats, logs, workspace and encrypted connection; the USB original is
   unchanged.
3. Open **Connection & access**. Import an encrypted connection from Relay AI as described below, or enter the
   server URL, protocol, model and API key manually. Supported protocols are OpenAI-compatible, Ollama and
   Anthropic. **Use NVIDIA Inference** fills the NVIDIA gateway URL; a custom saved URL is preserved when imported.
4. Save the settings and choose **Test connection**. It sends one short inference request using the saved model and
   key, and reports success with elapsed time or a connection, key, model or timeout error. Unlock an imported
   connection first; unsaved settings cannot be tested. The request may use a small amount of provider quota, but
   creates no chat or computer action.
5. Start with a diagnostic request, for example: "Check this computer's architecture and available Python, Node.js
   and Git installations. Do not change anything."

The server URL, protocol and model are retained in the local copy's `profile/portable.json`. A manually entered key
stays in server memory for that launch. An imported key is stored encrypted and unlocked with your export password
after each restart. Closing the main Fixer window immediately locks its key and access grants and exits, even if an
auxiliary window remains open. **Lock connection** locks without deleting the encrypted key. Portable Fixer never
automatically reads credentials from the installed Relay AI profile. A server accepting unauthenticated local
requests may use a blank key.

**Forget saved key** removes this copy's saved key; it does not revoke the provider API key. To restore it, import
**Fixer connection.json** from the original complete export (or the separately exported connection JSON), with the
same password. `portable-manifest.json` only describes the application and cannot restore a connection. The launcher
never overwrites an existing local profile or restores a forgotten key automatically. The original encrypted
recovery file stays on the export drive, not in the automatically prepared local copy.

## Find and uninstall the local app

The Start menu has one **Fixer** entry, using the Fixer icon. Explicitly starting a new export updates this entry to
its local copy; earlier copies keep their own data. A shortcut or installed-app entry belonging to another
installation is preserved. If Windows registration fails, the local app can still open and the launcher reports the
problem; run **Start Fixer.cmd** again to retry registration.

To remove it, close Fixer and open **Windows Settings > Apps > Installed apps > Fixer > Uninstall**. Confirm in the
Fixer uninstaller. By default it removes the registered application runtimes and Windows entries while keeping local
chats, saved connections and workspace files. Select the additional data-removal option to delete those too. The USB
export and the main Relay AI application are left untouched. Uninstalling does not revoke the inference provider's
API key.

When data is retained, launching the same complete USB export reinstalls its verified runtime and reconnects it to
that local data. It does not restore an API key previously removed with **Forget saved key**. A running application
or locked file must be closed before uninstall can finish; an incomplete removal keeps its uninstall registration so
it can be retried. A file that antivirus or the search indexer holds only for a moment is not such a lock:
registration and uninstall retry each file replacement for about 300 ms before reporting it.

## Reuse the NVIDIA Inference key from Relay AI

1. In Relay AI, open **Settings > Import & export > Portable Fixer**. Save any pending connection changes first: export
   uses the last saved configuration.
2. Select the existing **NVIDIA Inference** connection, then choose **Portable model** from the available models
   reported by that server. **Search models** filters the list without changing your selection. If the endpoint has
   only one model and it matches the saved default (or there is no default), its name is shown without a selector.
   **Refresh models** reloads the list; **Enter model ID manually** supports servers that do not list models. A
   saved ID absent from the returned list is explicitly marked **not listed**. The export retains the connection's
   saved URL, API format and API key; it never substitutes the public NVIDIA endpoint for your configured gateway.
3. To update an existing Fixer without exporting the app again, enter and confirm an export password, then choose
   **Export connection only**. Save the downloaded JSON file with your portable folder.
4. In Portable Fixer settings, choose **Import connection from Relay AI > Choose encrypted connection file**, select
   the JSON, enter the same password and choose **Import and unlock**.
5. After closing and reopening Portable Fixer, enter the **Connection password** and choose **Unlock connection**.
   You do not need to paste the API key again.

The file and saved vault use scrypt with fixed parameters and authenticated AES-256-GCM
(`lib/integrations/portableConnection.ts`). The password is never saved. The unlocked key stays server-side and is
included in existing secret redaction. A wrong password or damaged file leaves the prior settings untouched. Unlock
restores the authenticated server address with the key, preventing edited plain connection metadata from
redirecting it. Changing the URL, protocol, model or key clears the previous saved envelope; use **Forget saved
key** to remove it explicitly. This does not revoke the provider key or erase other copies of the exported JSON.

Export works only from an existing saved connection with an available key; it cannot extract a locked OS key store
or use a discovered endpoint. Imports preserve only the current launch's computer-access grants. They never grant
command access on another machine.

An inference connection is required. This is not an offline model bundle or bootable recovery medium. The included
launcher prepares and registers a local Windows app without a separate installer download.

## Computer access

Each launch starts with repair commands disabled and no additional folder grants. The portable workspace is
available for file reads. Use the folder picker in **Connection & access** to grant read-only access to other
folders on the current computer; select them again after restarting or moving the drive.

An entire local drive can be selected too: choose its root, such as `C:\`, and save settings. Bare `C:` is a
drive-relative Windows path and is rejected with guidance. File reads do not try to create an existing drive root.
Windows account permissions still apply.

Enabling repair commands makes command and runtime-installation tools available. Every such action still requires
an individual confirmation, including when the ordinary approval mode is Auto. The confirmation names the action in
words (for example "Running a command") with one line on what allowing it does; the tool's internal name is listed
under the details. Rejecting an action stops that run. Connection and access settings cannot change during a
running task.

A stopped, interrupted, limited or held-back run says what happened in the same words as Relay AI and offers
**Continue task** (or **Continue and address the review**) on the latest turn. Continue goes on with the same task
and its remaining allowance; it does not reset it.

An approved command runs with your normal Windows account privileges. The read-only folder grants do not sandbox a
shell, and the app does not automatically grant administrator access. Fixer cannot hand tasks to another bot, invoke
coding orchestration, or use MCP/skill installation as a hidden execution path.

## Files and portability

The conversation list has a small **×** beside each chat. It removes the chat from the list at once and deletes it
ten seconds later; **Undo** brings it back until then and **Delete now** deletes it straight away. Closing Fixer
within those ten seconds deletes it too. A running chat must be stopped before deletion. Deleting another chat keeps
the current draft; failed deletion leaves the chat in place. The exported Fixer portrait is included in the chat,
app window and executable icon.

A fresh complete export receives a unique export ID and prepares a separate local copy. Keep its runtime, launcher
and manifests together; do not mix files from different builds. Existing local copies keep their chats and settings.
To restore a connection into a new copy, import the encrypted connection JSON with its export password.

The generated folder contains:

- `Start Fixer.cmd`: prepares/reuses the local copy, then opens it.
- `Fixer connection.json`: password-encrypted recovery file; retained only on the original export when the launcher
  prepares a local copy.
- `runtime/`: the application and matching Electron/native dependencies.
- `runtime/resources/app.asar`: application code and assets; keep the adjacent `app.asar.unpacked/` native libraries
  with it.
- `runtime/prepare-local.ps1`, `runtime/windows-integration.ps1` and `runtime/local-copy-files.json`: built-in
  Windows copy/registration helpers and exact runtime hashes. No dependency download is needed.
- `portable-manifest.json`: export ID, build ID and architecture; no API key.
- `profile/`: the complete export seeds only its public connection metadata and encrypted vault. Its local copy
  later holds conversation history, browser data, agent records and logs.
- `workspace/`: created in the local copy at launch.

The installed Relay AI profile remains separate. Opening the executable directly also activates portable mode
through its packaged marker. Moving the folder preserves an imported encrypted connection; it still requires your
password. Session-only keys and machine-specific access grants reset. Saved workspace paths from another machine do
not override the current portable workspace.

After the initial local copy has completed, Fixer runs from the computer. Its local profile and workspace remain
there after closing; encryption protects the saved connection key, not chat history. Treat both the original export
and the local copy as private. Windows may also keep ordinary system logs and temporary files. Starting
`runtime/Fixer.exe` directly still uses that folder's profile and may be slow on USB; use the launcher for the
local-copy flow.

## How a release prepares the export

`scripts/release.mjs` awaits `preparePortableExport` (`scripts/prepare-portable-export.mjs`) in electron-builder's
`afterSign` hook for Windows, after auditing the actual architecture-specific runtime and after the executable has
its final icon and version metadata. It creates, in `resources/portable-export/`, a version 2 hashed file manifest,
a portable `app.asar`, its unpacked native libraries and the Fixer files: a `Fixer.exe` with the Fixer icon, the
launcher, the two PowerShell helpers and a README. The installed main application keeps its individual-file layout.
The desktop copier also accepts version 1 export resources, which list individual application files.

ASAR preparation starts from the fully audited app tree. The portable package metadata and marker are explicit
archive overlays. Every archive path, type, size and actual content hash is then checked against the audited input
or overlay; unexpected files, links, path collisions, overlapping data and trailing payloads are rejected. Native
`.node`, `.dll` and `.exe` files remain physically unpacked, are checked for the target architecture before packing,
and must match their audited bytes afterward. Auditing the archive's outer hash alone is insufficient.

Electron cannot use a directory inside ASAR as an operating-system working directory. Portable startup therefore
uses the real portable workspace. The build helper changes exactly one expected `process.chdir(__dirname)` line in
the archived Next server bootstrap to use that workspace, and refuses an unfamiliar bootstrap instead of guessing.
The ordinary installed server is unchanged. No extraction to a temporary application tree is required.

The desktop exporter (`electron/portable-export.js`) copies the manifest's exact list asynchronously into a new
destination, verifies sizes and SHA-256 hashes, then adds the encrypted `profile/portable.json`, the encrypted
recovery file and the export record. It uses Electron's `original-fs` API for physical file reads because the
patched `node:fs` API treats an ASAR archive as a virtual directory. Export does not invoke a packager, install
dependencies or scan the live user profile.

The local-copy helper (`scripts/portable-local-launcher.ps1`, shipped as `runtime/prepare-local.ps1`) copies each
listed source file sequentially to a new staging directory and verifies its hash before making the copy available.
It validates ordinary local paths, rejects junctions, and seeds only allowlisted public connection scalars plus the
encrypted envelope. It does not copy USB history, browser data, logs or filesystem grants. Cleanup removes only the
files and directories that attempt created. A reused copy is checked against the same runtime recipe, with its local
profile preserved. A changed runtime or mismatched build fails with guidance to export a fresh copy.

This trades installed size for export speed: the main release carries the prebuilt portable archive in addition to
its ordinary app files. The exported folder contains one application archive, not both app layouts. A development
desktop can use an explicitly prepared runtime via `SPARK_PORTABLE_EXPORT_RUNTIME`; packaged apps always use their
own runtime.

## Build a test folder

`scripts/portable-fixer.mjs` is for independent developer builds. It produces the individual-file layout, with no
connection in it, and its `Start Fixer.cmd` starts `runtime\Fixer.exe` from the folder itself: there is no local
copy and no Start menu entry, and the profile, history, logs and workspace stay in the folder. To exercise the ASAR
path and the local-copy launcher, build a main release and use its in-app export.

Build from a clean isolated source tree, with no real `.env*`, `config.env`, key store, conversation database or
user profile. The tracked `.env.example` is allowed. Use a supported Node.js version and install from the lockfile in
that isolated tree. The packaged Electron runtime and native dependencies must match the intended target
architecture; the packager validates this and materializes Next's native-module aliases from that target runtime.

From that tree, build fresh application code and copy its static assets:

```powershell
npm ci
$env:SPARK_BUILD_DIR = '.next-portable'
node node_modules/next/dist/bin/next build
node scripts/bundle.mjs
```

Package it using an already audited unpacked release runtime of the same app version, architecture and dependency
versions. The runtime supplies Electron and its complete dependency closure; the portable page, server, static
assets and Electron application code come from the fresh build.

```powershell
node scripts/portable-fixer.mjs --source C:\Build\spark-portable-source --build-dir .next-portable --runtime C:\Build\release\win-arm64-unpacked --output C:\Build\Spark-Fixer-Portable-arm64 --arch arm64
```

For x64, use an x64 unpacked runtime, a distinct output folder and `--arch x64`. The output must not already exist
and must be outside both the source and runtime directories. The packager checks the build ID, portable page,
dependency versions, private paths and native binary architecture. It creates a folder, not an installer, and never
copies the installed Relay AI profile.

Focused regression checks:

```powershell
node scripts/test.mjs portable
```

These tests use temporary profiles, mock providers and synthetic packaging fixtures. They do not replace launching
the actual packaged folder: verify first connection, restart key/grant reset, a read-only diagnostic, folder
selection, rejection of a repair command, and approval of a harmless command such as `Write-Output 'FIXER_OK'`.

Two scripts check a packaged folder; both need `SPARK_PLAYWRIGHT_MODULE` pointing to Playwright's `index.mjs`:

- `scripts/ui-portable-fixer.mjs <portable-folder>` copies the folder to a fresh temporary path, starts the actual
  EXE, and uses a local mock inference service. It verifies both approval decisions, a real harmless command, Stop,
  history reload, delayed startup navigation, session-key/access reset, and app-only visual captures. The folder
  picker uses the real bridge with only the OS dialog result mocked.
- `scripts/ui-portable-connection.mjs --source <isolated-source> --build-dir .next-portable --portable-bundle
  <portable-folder>` opens a separate main-app fixture profile, exports a real encrypted download, imports it in the
  actual packaged Fixer, verifies the exact original fixture key against a local provider, restarts locked, rejects
  a wrong password, and unlocks without re-entering the key. It also scans profile files for plaintext credentials
  and passwords. Captures use only the application's surface.

Neither replaces a run on a physical USB drive or on a physical x64 computer.
