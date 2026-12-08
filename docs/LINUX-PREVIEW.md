# Relay AI on Linux

Relay AI builds on Linux as an AppImage and a tar.gz archive, for glibc x64 and ARM64. On Linux the app manages a
local vLLM server instead of llama.cpp. This guide covers the build, the desktop requirements, the vLLM setup and
the checks that run against a real package.

Which Linux builds were published and on which hosts they were checked is recorded with each release in
[releases/](releases/) and in the dated reports:

- [LINUX-PREVIEW-VALIDATION-2026-11-09.md](reports/LINUX-PREVIEW-VALIDATION-2026-11-09.md): the builds, hosts and
  measurements of the Linux preview;
- [LINUX-LIBRARY-WINDOWS-2026-11-08.md](reports/LINUX-LIBRARY-WINDOWS-2026-11-08.md): the model library and the
  window controls;
- [REPAIR-VALIDATION-2026-11-09.md](reports/REPAIR-VALIDATION-2026-11-09.md): the 2.5.0 repair build.

## Build

Linux packages are built on Linux only: `scripts/release.mjs --linux` stops on any other host. Use Node.js 22.13 or
later, npm, Git and the desktop libraries Electron needs, in a clean source checkout. Keep Python virtual
environments, downloaded models, test profiles and other application data **outside** the source and build
directory: Turbopack follows their symbolic links while it traces files, and the build can fail.

```bash
npm ci
npm run dist:linux -- --arch=arm64
# On an x64 Linux host, use --arch=x64 instead.
```

Without `--arch` the build targets the host's architecture. `--dir` stops after the unpacked application, for
diagnostics. The output folder (`dist`) holds:

| File | What it is |
| --- | --- |
| `Relay-AI-<version>-linux-<arch>.AppImage`, `Relay-AI-<version>-linux-<arch>.tar.gz` | The packages. |
| `manifest-linux-<arch>.json` | Every file of the packaged app with its size and SHA-256, plus the commit, the source digest and the build ID. |
| `SHA256SUMS.txt` | Checksums of the packages. |
| `linux-arm64-unpacked/` or `linux-unpacked/` (x64) | The unpacked application; its executable is `relay-ai`. |

The native image packages (`@napi-rs/canvas-linux-<arch>-gnu`, `@img/sharp-linux-<arch>`,
`@img/sharp-libvips-linux-<arch>`) are downloaded from the npm registry for the target architecture and accepted
only when they match the integrity values in `package-lock.json`. Staging, the private-data audit and the comparison
of the packaged files with the audited ones are the steps listed for macOS in [MACOS-PREVIEW.md](MACOS-PREVIEW.md);
Linux packages are not signed. `scripts/deliver-release.mjs` and `scripts/publish-gitlab-release.mjs` handle Windows
installers only: do not use them for a Linux package.

Run the result:

```bash
chmod +x dist/Relay-AI-<version>-linux-arm64.AppImage
./dist/Relay-AI-<version>-linux-arm64.AppImage
```

An AppImage needs the distribution's FUSE support. Without it, extract the tar.gz archive into a new directory and
run `relay-ai`. Do not disable Chromium's sandbox to work around a missing dependency.

### A separate profile

`scripts/start-linux-preview.sh APPIMAGE PROFILE DEFAULT_WORKSPACE [Electron flags]` starts an AppImage with its
own profile folder, so that a build under test does not touch the installed app's settings and history. It sets the
profile, database, configuration file and agent home to paths inside `PROFILE`, and the workspace to
`DEFAULT_WORKSPACE` until the profile's `config.env` saves another one. All three paths must be absolute. Do not
add model, endpoint, discovery or Jev settings to the environment of such a launcher: a variable set in the launch
environment wins over the same name in `config.env` (`loadConfig` in `electron/main.js`), so a later change saved in
Settings would appear to be ignored.

## Window and tray

The Linux window has no native frame. The app draws its own title bar with minimize, maximize and close
(`app/DesktopTitleBar.tsx`, `electron/window-controls.js`) and adds a tray icon with **Show Relay AI** and **Quit**.
On Hyprland, which has no minimized state, minimize hides the window and maximize toggles fullscreen; the tray icon or
starting the app again brings the window back. Windows and macOS keep their native frames.

## Screen sharing

On Wayland, **Screenshot** and **Share screen** go through the desktop portal (xdg-desktop-portal with PipeWire; on
Hyprland, xdg-desktop-portal-hyprland). The portal's own dialog chooses the screen, window or region; Relay then
lists that one choice as **Chosen in the system picker**, and selecting it starts the capture without a second
dialog. **Refresh windows** opens the dialog again. Relay waits up to three minutes for an answer, and does not
reopen the dialog by itself when its window regains focus (`usesSystemPicker` and `createScreenPicker` in
`electron/screen-sharing.js`). Electron cannot list windows and screens together on Wayland: that listing never
returns, which is why releases up to the `v2.8.0` tag stopped with "Listing windows took too long". Native window
control is not available on Linux; sharing is read-only. On X11 the app lists windows and monitors itself, as on
Windows.

## Desktop credentials

Saved keys are encrypted with the operating system's secret store, so the graphical session needs a working one:
GNOME Keyring or a KWallet service. Chromium's `basic_text` and unknown backends do not count as a secret store
(`installSecureStorage` in `electron/main.js`): with them the keys you save stay as plain text in the profile's
`config.env`, Settings and Diagnostics say so (`lib/security/secretStore.ts`), and a Google account cannot be
connected. Chromium does not recognize Hyprland and would select `basic_text` even with GNOME Keyring running, so on
Hyprland the app selects `gnome-libsecret` itself unless the launch already passes a `--password-store` switch.

A test launch over SSH has to use the desktop session's own D-Bus and Wayland environment; an SSH shell alone is
not that session.

## Local inference through vLLM

On Linux, **Settings > Local models** manages a vLLM server (`lib/models/vllmRuntime.ts`). The app does not install
or replace Python or CUDA: it starts and stops the vLLM that an existing Python environment provides, and can update
that vLLM (see **Updating vLLM** below). GGUF files and llama.cpp are the Windows and macOS path and are not accepted
here.

**Advanced** holds the launch settings (`lib/models/vllmSettings.ts`) in two levels. In view are the ones that
change with the model: the context window, the GPU memory fraction, concurrent sequences, and whether the last
model is loaded when the app starts. The block **Environment and server details** folds the ones a working
installation sets once: the Python executable of the vLLM environment, an optional CUDA directory, an optional C
and C++ compiler pair, the model cache directory, the loopback port, batch tokens, and whether FlashInfer
autotuning is disabled. While closed, the block shows the Python executable, the CUDA directory, the compilers and
the port in one line. It opens by itself when the Python executable is not set, or when saving or loading reports
a problem with one of its settings (`lib/client/vllmEnvironment.ts`); after that it stays as the user leaves it.
The settings are validated when saved and apply to the next Load. They cannot be changed while a managed model is
running or an agent task is running.

**Installed** lists the saved model entries and the complete Safetensors checkpoints in the model library, each
with **Load** (or **Reload**); a saved entry also has **Remove entry**, which keeps the downloaded files. The status
card shows what is being served and offers **Stop**, or **Cancel loading** while a model starts.

The **Context window** card in Installed offers **8k, 16k, 32k, 64k, 128k and 256k** presets (1k is 1,024 tokens),
plus **Custom** for any whole number from 8,192 to 1,000,000 tokens. An existing value outside the presets appears
as Custom and is preserved. Stop the managed model, choose the context, click **Save vLLM settings**, then **Load**
the model. Choosing a preset alone does not save or reload anything. Save includes any pending Advanced changes;
the Advanced context field edits the same setting. Larger windows need more memory and must be supported by the
checkpoint; the selection does not guarantee that the model will fit.

**Get models** searches Hugging Face and downloads Safetensors checkpoints into the library; a download does not
change the running model, and an incomplete download does not appear under Installed. Its collapsed section **Add a
checkpoint manually or configure parsers** saves an entry for a complete local checkpoint directory (one that
contains `config.json`) or a public Hugging Face `owner/repository`, with its served name, tool parser, reasoning
parser and a text-only switch. Saving an entry downloads nothing: the first Load of a repository downloads its
weights through vLLM into the cache directory. The app removes Hugging Face tokens from the vLLM process's
environment, so only public repositories load this way.

Parsers matter: a model that answers plain text correctly can still fail every tool call when its tool-call parser
is wrong. For a library checkpoint the app fills in the parsers it knows (`lib/models/vllmLibrary.ts`): `hermes` for
the `qwen2`, `qwen3` and `qwen3_moe` architectures, `qwen3_coder` for `qwen3_5` and `qwen3_5_moe`, the `qwen3`
reasoning parser for the four `qwen3` architectures named here, `qwen3_coder` with `nemotron_v3` for the
`nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4` checkpoint, and `inkling` for both with Inkling 2
(`inkling2`, `inkling2_loop`). Load fills an entry's empty parser fields with these and saves them
(`withRecommendedParsers`): without its tool parser a model answers every agent request with HTTP 400 ("auto" tool
choice requires --enable-auto-tool-choice), and without its reasoning parser its thinking appears as the answer. A
parser you set yourself is never replaced. The entry's card names the recommended parsers, and **Use recommended
parsers** saves them before the next Load. Stop the model and load it again to apply a change.

Loading:

- Load is refused while an agent task is running, while another load or stop is in progress, when no Python
  executable is set, when the context window is smaller than the agent's tools need, and when the port is already
  in use.
- The status card shows the weight-loading and compilation progress that vLLM reports. The first shard can take
  minutes before its counter moves, and all weights loaded does not yet mean the HTTP server is ready. A load that
  is not ready within 30 minutes fails.
- When the server answers with the model, the app adds or updates the **Local · vLLM** connection in Connections
  and, after an explicit Load, selects the model for the current bot. A model restored at startup does not change
  the bot's selection.
- **Stop** also cancels a load in progress and clears the model remembered for startup.
- The server runs in its own process group under a small Python supervisor that ends the group when the app exits
  or disappears. The app never adopts or stops a server it did not start in this session.

A vLLM server you start yourself keeps working through **Settings > Connections > vLLM**
(`http://127.0.0.1:8000/v1` by default). When it occupies the managed port, Local models marks it as started
outside the app and disables Load; use it in chat, or stop it in its own launcher before loading a managed model.

If CUDA rejects the system compiler while vLLM compiles a GPU kernel, set a compiler pair your CUDA toolkit
supports in Advanced, under **Environment and server details**. The two paths become `CC`, `CXX` and `NVCC_CCBIN` of the vLLM process only; the system
compiler and CUDA's own compatibility checks are untouched. The C++ standard library headers must be compatible
too, so choose a complete toolchain, not a compiler alone. When the server log contains an
"unsupported GNU/clang version" line, the failure message names it and points to this setting.

**Server log** on the status card shows the tail of the server's output and the path of the log file. The log
rotates across three files of at most 256 KiB each. Request logging is switched off, known secrets are masked
before a line is stored, and the last failure is shown again after the app restarts. The stored status never makes
the app treat an old process ID as its own.

### Updating vLLM

**Advanced** starts with the **vLLM engine** card (`lib/models/vllmEngine.ts`, `app/VllmEngine.tsx`). It shows the
vLLM, torch and FlashInfer versions of the configured environment; **Check for updates** asks PyPI for the latest
vLLM release. **Review update to** a newer version, or **Return to** the version before the last update, first runs a
dry run and lists every package the install would change; nothing is installed until **Update to vLLM** is chosen.

- Installs use `uv`, as FlashInfer's own install commands do. The app looks for it next to the environment's Python,
  on `PATH`, in `~/.local/bin`, in `~/.cargo/bin` and among the mise shims. An environment without `uv` shows how to
  get it and cannot be updated from the app.
- torch, torchvision, torchaudio, torchcodec, Triton and the `nvidia-*` CUDA libraries are pinned to the installed
  versions for every install. A vLLM release that needs others is refused at the dry run with uv's explanation;
  such a change is a new environment, made by hand.
- When the install changes `flashinfer-python`, the app reinstalls the precompiled kernels that the environment had
  (`flashinfer-cubin`, `flashinfer-jit-cache`) for the new version with `python -m flashinfer install-cubin-wheel`
  and `install-jit-cache-wheel`, then checks that `import vllm` reports the new version.
- Before installing, the environment's package list is saved next to the server log as
  `vllm-packages-before-<time>.txt`; a failed update says that the environment may be partly updated and names
  that file. The version replaced by the last update is offered under **Return to**.
- The update is refused while a managed model runs, loads or stops, or an agent task runs. Until it finishes, Load,
  startup restore and saving the vLLM settings are refused. The update log stays on the card.

#### Release and nightly vLLM

A model can need a newer vLLM than any release, as Inkling 2 Mini needed vLLM 0.35 while 0.34.0 was the newest
release (its `inkling2_loop` architecture made vLLM 0.34.0 stop with "Transformers does not recognize this
architecture"). The card's **Nightly** part adds a nightly build of vLLM main for that (`lib/models/vllmChannels.ts`):

- It lives in its own virtual environment next to the release one, `<release environment>-nightly` (for
  `…/vllm-env/bin/python`, `…/vllm-env-nightly/bin/python`), created with `uv venv` from the release environment's
  Python. The release environment is never changed by it. A release environment that is not a virtual environment
  (no `pyvenv.cfg`) gets no nightly part.
- **Check for updates** also reads the nightly index (`https://wheels.vllm.ai/nightly/vllm/`) for the newest build
  for this machine's architecture. **Install nightly** installs exactly that build from its own per-commit index
  (`https://wheels.vllm.ai/<commit>`) with `--prerelease=allow` and the CUDA build of the release torch as
  `--torch-backend` (torch `2.14.0+cu132` gives `cu132`). If a newer build appeared since the check, the app asks to
  check again. FlashInfer's kernels are installed to match those of the release environment, and the install ends by
  importing vLLM, as for a release update. torch is not pinned here: the environment is separate.
- **Use nightly** and **Use release** point **Python executable** at the other environment; the other launch
  settings and the model list stay. Like any launch setting, switching needs the managed model stopped. Installing
  or updating the environment that is not in use does not stop or pause Load.
- **Installed** checks each configured local checkpoint's `config.json`: when the vLLM in use does not register its
  architecture and its Transformers does not know its `model_type`, the model's card says so and offers **Use nightly
  vLLM** (or **Use release vLLM**) when the other environment supports it, or **Set up nightly vLLM** when there is no
  nightly environment yet. The check reads vLLM's model registry and Transformers' configuration table as files,
  without importing either, and is a recommendation: Load stays available and vLLM decides. Checkpoints with their
  own code (`auto_map`) and Hugging Face names that are not downloaded yet are not checked.

Sizing is yours to choose: a larger context window and more concurrent sequences need more memory, every bot that
shares the server adds to its cache, and on a unified-memory device the desktop needs room too. The app binds the
managed server to `127.0.0.1`.

## Checks against a real package

```bash
node scripts/check-ci-host.mjs --expected-platform=linux --expected-arch=arm64 --native-modules
node scripts/audit-linux-package.mjs --arch=arm64
node scripts/check-packaged-app.mjs --exe dist/linux-arm64-unpacked/relay-ai
node scripts/check-linux-appimage.mjs dist/Relay-AI-<version>-linux-arm64.AppImage
```

- `check-ci-host.mjs` checks the host and loads SQLite, canvas and sharp natively.
- `audit-linux-package.mjs` reads the unpacked package without starting it: no links, every application file equal
  to its manifest entry, every ELF binary 64-bit and of the target architecture. It writes
  `dist/audit-linux-<arch>.json`.
- `check-packaged-app.mjs` starts the unpacked app with an isolated profile and workspace and no model: the
  authenticated API, the UI, native modules, settings, the Chrome extension archive and browser checks on real
  pages.
- `check-linux-appimage.mjs` starts the AppImage on the logged-in desktop, checks that the secret-store backend is
  not `basic_text`, closes the app, starts it again and checks that an encrypted value, a bot setting and a
  conversation survived.

None of these runs a model. With a vLLM server already running on the machine, these opt-in checks use it, with
isolated profiles and no cloud provider:

```bash
export SPARK_PLAYWRIGHT_MODULE="$PWD/node_modules/playwright/index.mjs"
export SPARK_SMOKE_ENDPOINT=http://127.0.0.1:8000/v1
node scripts/ui-packaged-live-code.mjs --run --exe dist/linux-arm64-unpacked/relay-ai
node scripts/check-linux-stop.mjs dist/Relay-AI-<version>-linux-arm64.AppImage
```

- `ui-packaged-live-code.mjs` gives the packaged app a small coding task, then runs the task's eight assertions
  itself and checks that the two fixture files are unchanged.
- `check-linux-stop.mjs` waits until vLLM reports a running request, presses Stop in the UI, checks that the run
  stopped and the server went idle, and completes a new task. It expects the server on port 8000.

Three more scripts drive the managed vLLM and the model library with a real GPU runtime; each takes `--exe` and
`--output`, and a settings file or launcher as its header comment says:
`scripts/check-linux-vllm-managed.mjs` (load, cancel, stop, restart, and an external server left alone),
`scripts/check-linux-library-window.mjs` (a public Hugging Face download, Load and inference, and the window
controls) and `scripts/check-linux-connection-persistence.mjs` (keyring, saved connections and restart, with dummy
credentials and no model).

These checks cover what they name. Long agent runs, delegation and Linux x64 need their own runs, reported with
their measured results in a dated report. Screen sharing through the desktop portal needs a person to answer the
portal dialog, so no script checks it; it was checked by hand on Hyprland ARM64 on 26 November 2026.

## References

[Electron safeStorage on Linux](https://www.electronjs.org/docs/latest/api/safe-storage),
[electron-builder Linux targets](https://www.electron.build/v26/docs/linux/),
[vLLM GPU installation](https://docs.vllm.ai/en/latest/getting_started/installation/gpu/).
