# Relay AI on Mac

## Current development preview — 1 November 2026

The latest local test package is **Relay AI Preview 2.4.0-spectre.554ad06**, built
from `554ad06` on native Apple Silicon. Its build ID is
`_E1lWWRS1exWHBLXCwL5z`. It includes Unix command-descendant cleanup and the
deduplicated agent-browser shortcut. The Preview identity/profile is retained
from the preceding Preview, separately from the ordinary Relay AI installation.

Native packaged startup and 15 smoke checks passed in a disposable profile with
a mock provider/keychain. DMG integrity, deep/strict signature verification and
18,007 packaged file hashes passed. The package uses ad-hoc signing without
Apple notarization. Actual live task results and limitations are in
[the 1 November validation report](HARNESS-VALIDATION-2026-11-01.md).

Local artifacts and proofs are in `dist/spectre-preview-20261101/`. They are not
part of a Git checkout or a newly published release. Close Preview before
replacing it in Applications, then check the exact version in Settings > About.
The current source and [future plan](REMOTE-LINUX-ROADMAP.md) are synchronized
through the GitHub branch `codex/agent-communication`; use platform-native
dependencies when switching between Mac and Windows.

## Historical first-preview setup

This prepares the main Relay AI desktop application for macOS, Apple Silicon
first. The changes were prepared and checked on Windows. A native Mac build and
interactive tests are still required. This is not a new release.

## Mac build feedback and transfer status (18 October 2026)

The user reports that the original source ZIP did not complete macOS packaging.
An agent on the Mac repaired it and reported successful packaging after the
changes below. The actual edited files and native build proofs have not yet been
returned to the Windows checkout. These are reported findings, not fixes already
merged here. Do not reuse the original ZIP as a corrected Mac build.

Since re-implemented here on 21 October 2026 (written on Windows from these
notes, not the Mac agent's files, and not yet built on a Mac): `findNpmCli()` in
`lib/runtimePaths.ts` for project checks and runtime verification; engine-update
tests that set the platform they test, plus one proving a Mac is never offered
the Windows engine; a feature guide that bundles the same on CRLF and LF
checkouts; and a Dock click that reopens the window on the running server
instead of starting a second one. The Turbopack alias, CommonJS icon helper and
build-folder findings below are still open.

- npm discovery must support the Unix prefix layout
  `../lib/node_modules/npm/bin/npm-cli.js` and resolve launcher symlinks, in
  addition to the Windows layout. The Mac agent added `findNpmCli()` and used it
  for project checks.
- Engine-update tests must explicitly simulate Windows where they test Windows
  behavior and restore the platform afterwards. Keep the production Windows-only
  installer restriction. Test that macOS cannot offer a Windows update even with
  a populated catalog cache.
- Regenerate the in-app guide with `node scripts/bundle-feature-guide.mjs` after
  documentation changes. Validate the guide in the transferred source, including
  any line-ending conversion, rather than only in the originating checkout.
- Turbopack aliases in `.next-release/node_modules` may point into the traced
  standalone dependency subset. Resolve/materialize supported aliases after
  completing production dependencies and target-native libraries. Never accept
  arbitrary links outside the verified dependency roots.
- The downloaded CommonJS icon helper must not inherit the source project's
  `type: module`. Its builder cache needs its own CommonJS package boundary.
- Build and sign outside Desktop/Finder-managed folders in a fresh temporary
  workspace. Verify there, then copy only finished DMG/ZIP artifacts and matching
  checksums/proofs into dist. Removing extended attributes once was reported
  insufficient to prevent Finder metadata from breaking codesign.

Do not skip failing tests to make a package. Classify application failures,
platform-specific test assumptions and environment restrictions separately. The
Mac agent reported local HTTP fixture failures with `listen EPERM` inside its
sandbox and success outside it. A successful Next build is not proof of a working
installer: retain native architecture, signature, checksum and startup evidence.

## Working without GitLab access on the Mac

Windows remains the GitLab checkout. Transfer source ZIPs to the Mac; no GitLab
login or copy of the `.git` directory is required on the Mac. Local build tools
and network access for npm/Electron dependencies are separate requirements.

Return the Mac's changed source files (including new helper files and tests) in a
ZIP, together with a short change list and build results. Do not include saved
credentials, chat data, node_modules, generated Next output or builder caches.
Merge/review those changes on Windows before making the next source ZIP. A fresh
export must include both Windows changes and the returned Mac fixes, so it does
not overwrite the working Mac implementation. Never overwrite the only working
Mac source folder with a new export; extract each transfer into a new directory.

## Build on your Mac

1. Extract the source ZIP to a local folder, or use the matching repository
   checkout. Do not copy Windows node_modules or an existing build to the Mac.
2. Install native ARM64 Node.js 24 LTS from https://nodejs.org. Install Apple's
   Command Line Tools if Git is unavailable (`xcode-select --install`). Reopen
   Terminal. On Apple Silicon, `node -p process.arch` must return `arm64`.
3. In Terminal, type `cd `, drag the extracted project folder into Terminal and
   press Enter. Then run:

   ```sh
   bash scripts/build-macos.command
   ```

The script checks the host, installs locked dependencies, runs lint, automated
tests and TypeScript checks, then builds the application and checks its native
architecture and signature. Internet access is needed for dependencies. The
default target is the Mac's native architecture; it does not also build Intel.
If a check fails, the script stops. Keep the error for diagnosis.

The dist folder opens when complete. The Apple Silicon installer is named
`Relay-AI-<version>-macos-arm64.dmg`; a ZIP and SHA-256 checksums are also produced.
Open the DMG and copy Relay AI to Applications, then launch it from there.

These preview packages have an ad-hoc signature, not an Apple Developer ID or
notarization. macOS may block first launch. For your own trusted local build,
use System Settings > Privacy & Security > Open Anyway if offered. Do not disable
Gatekeeper globally. Managed Macs may require IT approval. Public distribution
will need Developer ID signing and notarization as a separate step.

## Test on Apple Silicon

- Launch from Applications and quit/reopen. Check the window, settings, chat
  history and bot icons. Closing the main window quits Relay.
- Add a provider and test a short chat. The source ZIP contains no saved keys or
  chats. Check that a saved key still works after reopening the installed app.
- Check Cmd+C, Cmd+V, Cmd+A, text editing, pasted images and file/folder selection.
- Try Spark to Mia to Spark with a small coding task, then research with Einstein.
  Commands must use the Mac shell, not PowerShell.
- With a vision model, select Screenshot and then Share screen. Grant Relay AI
  access under System Settings > Privacy & Security > Screen Recording (or Screen
  & System Audio Recording). Quit and reopen after changing permission. Test
  denial and recovery, stopping sharing, and changing chat/bot. Share only a
  window you intend the selected model provider to see.
- Try microphone dictation if configured; macOS may ask for microphone access.
- Check that command approval and folder restrictions still apply.

Record the Mac model, macOS version, Node architecture, and any error. Automated
checks alone do not establish that screen permissions, Keychain, packaged startup
or native dependencies work in the installed application.

## Preview limitations

- Screen images are supported; window clicking, keys and scrolling use a Windows
  helper and are unavailable on macOS. The control button is hidden there.
- Standalone Fixer export/installation and automated llama.cpp/runtime installation
  remain Windows features. Use remote providers or a separately configured local
  server for the first Mac test. Full standalone Fixer parity is separate work.
- Developer tools and optional speech engines must already be installed/configured.
  Finder does not necessarily inherit Terminal's PATH; use explicit executable paths
  for custom local servers where needed.
- Intel builds can be requested with `npm run dist:mac -- --arch=x64`, but require
  separate execution testing. Building on ARM does not verify Intel.

## Optional GitLab runner

The manual macos-preview job uses a Mac runner tagged macos by default and performs
its own lint, test and type checks without waiting for a Windows runner.
MACOS_RUNNER_ARCH=arm64 describes the native host; the package matrix also has an
Intel cross-build. No runner has been installed or registered by this preparation.
