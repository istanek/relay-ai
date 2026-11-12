# Relay AI on macOS

Relay AI builds and runs on macOS as one package per architecture: Apple Silicon (`arm64`) and Intel (`x64`). The
packages are ad-hoc signed and not notarized. This guide says how the build works, what the scripts check, and where
the app behaves differently from Windows.

Which macOS builds of a release were published and checked on a Mac is recorded with that release, in
[releases/](releases/) and in the validation reports under [reports/](reports/) (for 2.5.0:
[REPAIR-VALIDATION-2026-11-09.md](reports/REPAIR-VALIDATION-2026-11-09.md)). The state of the first macOS
preparation in October 2026 is kept in
[MACOS-PREVIEW-TRANSFER-2026-10-21.md](reports/MACOS-PREVIEW-TRANSFER-2026-10-21.md).

## Build on a Mac

macOS packages are built on macOS only: `scripts/release.mjs --mac` stops on any other host. You need:

- Node.js 22.13 or newer with npm, native to the Mac's processor. On Apple Silicon `node -p process.arch` prints
  `arm64`; `scripts/check-ci-host.mjs` refuses an older Node and a Node whose architecture is not the hardware's
  (an x64 Node under Rosetta, for example).
- Git. Apple's Command Line Tools provide it, and the `lipo` and `codesign` tools the build script calls:
  `xcode-select --install`.
- Network access for `npm ci`, for Electron and the electron-builder helpers, and for the native packages named below.
- A fresh checkout or source folder. Do not copy `node_modules` or a build folder from another computer.

The one-step build is:

```sh
bash scripts/build-macos.command
```

It runs, in this order, and stops at the first failure:

1. `node scripts/check-ci-host.mjs --expected-platform=darwin --expected-arch=<node arch>`: platform, Node version,
   Node and hardware architecture, Git.
2. `npm ci`.
3. The same host check with `--native-modules`: it opens SQLite in memory, draws a PNG with `@napi-rs/canvas` and
   reads it back with `sharp`, and writes `tests/.tmp/ci-host-proof.json`.
4. `npm run lint`, `npm test`, `npm run typecheck`.
5. `npm run dist:mac -- --arch=<node arch>`.
6. `lipo -verify_arch` on the app's executable and `codesign --verify --deep --strict` on the app bundle.
7. `open dist`.

The script builds the Mac's own architecture only. To build by hand, or for the other architecture:

```sh
npm ci
npm run dist:mac                      # the host's architecture
npm run dist:mac -- --arch=x64        # Intel
npm run dist:mac -- --arch=arm64,x64  # both, one after the other
```

`BUILD_ARCH` in the environment does the same as `--arch`. `--dir` stops after the unpacked app. `--skip-build`
repackages an existing `.next-release` whose stamp matches the source (see [RELEASING.md](RELEASING.md)).
`SPARK_RELEASE_OUT=<folder>` writes the output somewhere other than `dist`.

The output folder holds:

| File | What it is |
| --- | --- |
| `Relay-AI-<version>-macos-<arch>.dmg`, `Relay-AI-<version>-macos-<arch>.zip` | The packages. |
| `manifest-darwin-<arch>.json` | Every file of the packaged app with its size and SHA-256, plus the commit, the source digest, the build ID and whether the tree had uncommitted changes. |
| `SHA256SUMS.txt` | Checksums of the packages. |
| `mac-arm64/Relay AI.app` or `mac/Relay AI.app` (Intel) | The unpacked app that was packaged. |

### What `scripts/release.mjs` does for macOS

1. Builds the Next.js server into `.next-release` (`next build`, then `scripts/bundle.mjs`) and stamps it with the
   version, commit, source digest and build ID.
2. Stages the app in `.release/app-darwin-<arch>`: the standalone server's entry points, `electron/`,
   `extensions/relay-tab`, the icons, and the complete production dependency closure copied from `node_modules`
   (tests, examples, documentation and source maps of dependencies are left out).
3. Replaces the native image packages with the target's: `@napi-rs/canvas-darwin-<arch>`, `@img/sharp-darwin-<arch>`
   and `@img/sharp-libvips-darwin-<arch>` are downloaded from the npm registry and accepted only when their SHA-512
   equals the integrity value in `package-lock.json`. This is what lets an Apple Silicon Mac package the Intel
   variant; it does not run it.
4. Copies dependency aliases that Turbopack created as links into the staged tree as real folders, and refuses a link
   that leaves `node_modules`.
5. Audits the staged tree (`auditRelease` in `scripts/release-audit.mjs`): no links, no private or development files
   (`.env*`, `config.env`, databases, key files, `docs/`, `tests/` and similar), no value of a key, token, secret or
   password variable from the build environment or the local configuration files, no private key block.
6. Runs electron-builder for the `dmg` and `zip` targets with `asar: false`. After packing, the audited server is
   copied into `Relay AI.app/Contents/Resources/app` and every packaged file is compared with the staged audit; an
   unexpected, missing or changed file fails the build.
7. Audits the signed app once more, because signing can change embedded native binaries, and writes the final
   manifest and `SHA256SUMS.txt`.

electron-builder's downloaded helpers are CommonJS, so the script gives its cache folder (`.release/builder-cache`) a
`package.json` of its own instead of letting it inherit the project's `"type": "module"`.

Build in an ordinary local folder. The first macOS preparation reported that Finder metadata on files in Desktop and
other Finder-managed folders broke `codesign`; the scripts do not detect or repair that.

## Signing and notarization

The scripts sign ad hoc and do nothing else. The `mac` section of the electron-builder configuration in
`scripts/release.mjs` sets `identity: "-"`, `hardenedRuntime: false` and `notarize: false`. There is no Developer ID
certificate, no notarization step and no signing secret in the repository or in any CI definition.
`scripts/build-macos.command` and the GitHub workflow check the result with `codesign --verify --deep --strict` and
`lipo -verify_arch`; that proves the bundle is intact and of the right architecture, not that Apple trusts it.

Because the package is not notarized, macOS can refuse to open it the first time. For a build you made or trust, use
**System Settings > Privacy & Security > Open Anyway**; do not turn Gatekeeper off. A managed Mac may need its
administrator. Distribution to people who should not have to do this needs Developer ID signing and notarization,
which this repository does not implement.

The app's `Info.plist` gets one usage description, `NSMicrophoneUsageDescription`, for dictation.

## CI

- **GitHub Actions, `.github/workflows/release-macos.yml` ("Build macOS release")**: started by hand with the
  version to build. Two jobs, `arm64` on `macos-15` and `x64` on `macos-15-intel`, each: check that `package.json`
  has that version, run both host checks, `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`,
  `npm run dist:mac -- --arch=<arch>`, the `lipo` and `codesign` checks, UI checks against the release build
  (`npm run test:ui -- --build-dir=.next-release black-theme connection-advanced`, `tests/ui-team-panel.mjs`,
  `tests/ui-run-health.mjs`) and `scripts/ui-packaged.mjs` against the packaged executable, which starts a copy of
  the real app outside the checkout with a mock provider. The jobs upload the packages, checksums, manifest,
  `README.md` and proofs as artifacts. Nothing is published.
- **GitHub Actions, `.github/workflows/verify.yml` ("Verify harness")**: on pull requests and pushes to `main` it
  runs type check, lint, the mock benchmarks and the test suite on `macos-15` and `windows-2025`. It does not start
  Electron.
- **GitLab, `macos-preview` in `.gitlab-ci.yml`**: a manual, optional job for a Mac runner tagged `macos`
  (`MACOS_RUNNER_TAG`), with a native architecture of `MACOS_RUNNER_ARCH` (default `arm64`). It does not wait for the
  Windows `verify` job. It runs both host checks, `npm ci`, lint, tests, type check and `npm run dist:mac` once per
  architecture (`BUILD_ARCH`), and keeps the packages, checksums and manifests as artifacts. It has no signature or
  architecture check of its own.

## What differs from Windows at run time

| Area | On macOS | Where |
| --- | --- | --- |
| Commands | `run_command` and the command checks of a task run through `/bin/sh -c` in their own process group, which is killed on Stop, on timeout and when the shell ends. The prompt tells the model the shell is `sh`. A process that leaves the group with `setsid` is not contained. Windows uses PowerShell inside a Job Object. | `startWorkspaceCommand` in `lib/tools/workspace.ts`, `lib/prompt/prompts.ts` |
| Saved keys | Encrypted with Electron `safeStorage`, which is the Keychain; macOS may ask for Keychain access. | `installSecureStorage` in `electron/main.js`, `lib/security/secretStore.ts` |
| Menu | An application menu with the app, Edit, View and Window menus; the Edit roles are what make Cmd+C, Cmd+V and Cmd+A work. Windows and Linux have no application menu. | `desktopMenu` in `electron/desktop-platform.js` |
| Window | Closing the main window quits the app, as on Windows. A Dock click while the app is still running without its main window opens a new window on the server that is already running. | `electron/main.js` (`window-all-closed`, `activate`) |
| Screen sharing | Before and after listing sources the app reads the Screen Recording permission; when macOS has denied it, the error says where to allow it and that the app must be reopened. The sources come from Electron's `desktopCapturer`; the Windows window catalog is not used. | `screenSources` in `electron/desktop-platform.js` |
| Window control | Clicking, typing and scrolling in a shared native window use a Windows helper and are not available; **Allow window control** is not offered for a native window. Control of a Chrome tab through the paired extension is unaffected. | `createWindowInput` in `electron/window-input.js`, `windowControlSupported` in `lib/integrations/sharedScreen.ts` |
| Whole-screen share | The app window is not excluded from a shared monitor; that uses a Windows API. | `electron/monitor-capture.js` |
| Local models | Models are GGUF files run by `llama-server`, as on Windows, but the app does not download llama.cpp: set the path of an installed `llama-server` in **Settings > Local models > Advanced > Runtime** (or `LLAMA_SERVER_EXE`). No engine update is offered. Managed vLLM is Linux only. | `runtimeSupport`, `llamaExecutable` in `lib/models/nativeRuntime.ts` |
| Hardware fit | Apple Silicon is one unified-memory device: RAM is counted once and no separate VRAM figure is read. It is detected under Rosetta too. | `inspectHardware` in `lib/models/modelHardware.ts` |
| Python and Node for coding | `ensure_runtime` checks an installed Python or Node and prepares a project `.venv`; it does not download a runtime. npm is found beside `node` or in `<prefix>/lib/node_modules/npm`, following a symlinked `node`. | `lib/tools/developmentRuntime.ts`, `findNpmCli` in `lib/tools/runtimePaths.ts` |
| Dictation | The app does not download whisper.cpp: automatic speech setup is Windows only. macOS asks for microphone access when dictation starts. | `whisperSupport` in `lib/integrations/speechRuntime.ts` |
| Read aloud | The built-in Windows voices are not listed. The service voices and a custom command work as elsewhere. | `windowsVoices` in `lib/integrations/speak.ts` |
| Portable Fixer | A macOS build cannot export the Fixer app, and release builds prepare the export files for Windows only. | `createPortableAppExport` in `electron/portable-export.js`, `afterSign` in `scripts/release.mjs` |
| Skills | When GitHub's API rate limit is reached, the archive fallback for installing a skill is Windows only; the install fails with a message to retry later. | `lib/tools/skillInstall.ts` |
| Built-in browser | Enter on a closed drop-down submits the form, as Chromium does on macOS; on Windows and Linux it opens the list. | `PAGE_PLATFORM` in `electron/browser-sessions.js` |
| Tailscale | The CLI is looked for in `/Applications/Tailscale.app/Contents/MacOS/Tailscale` and `/opt/homebrew/bin/tailscale` before the common Unix folders and `PATH`. | `tailscaleExecutableCandidates` in `lib/models/tailscale.ts` |
| Paths | File paths are compared as written; Windows compares them without regard to case. | for example `artifactPathKey` in `lib/review/artifactRegistry.ts` |

Tools are looked up on the `PATH` the app was started with. An app opened from Finder does not necessarily have the
`PATH` of a Terminal session, so give the full path wherever a setting takes an executable.

## Check a build by hand

The automated checks do not prove that screen permission, the Keychain, packaged startup and native modules work in
the installed app on a given Mac. After a build:

- Open the DMG, copy Relay AI to Applications and start it from there. Quit and reopen: the window, settings, chat
  history and bot icons are as before. Closing the main window quits the app.
- Add a provider and run a short chat. Check that the saved key still works after reopening the app.
- Check Cmd+C, Cmd+V and Cmd+A, text editing, pasted images and the file and folder pickers.
- Run a small coding task and a research task. Commands must run in the Mac shell, not PowerShell, and command
  approval and folder restrictions must still apply.
- With a model that takes images, use **Screenshot** and then **Share screen**. Allow Relay AI under **System
  Settings > Privacy & Security > Screen Recording** (named **Screen & System Audio Recording** on newer versions),
  then quit and reopen. Try a refusal and the recovery from it, stopping the share, and changing chat and bot while
  sharing.
- Try dictation if it is set up; macOS asks for microphone access.

Record the Mac model, the macOS version, `node -p process.arch` and any error with the result.

## Known limits

- The packages are not notarized and carry no Developer ID signature.
- Building the Intel variant on Apple Silicon, or the reverse, checks the files and their architecture, not that the
  app runs there. Each architecture needs its own run on its own hardware.
- No automatic setup of llama.cpp, whisper.cpp, Python or Node; no window control; no Fixer export. See the table.
- `scripts/deliver-release.mjs` and `scripts/publish-gitlab-release.mjs` handle the Windows installers only. A
  macOS package is published by hand from the artifacts of the GitHub workflow; see [RELEASING.md](RELEASING.md).
