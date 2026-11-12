# macOS preview: transfer status of 18 and 21 October 2026

Moved unchanged from `docs/MACOS-PREVIEW.md` on 12 November 2026, when that file became the living
[macOS guide](../MACOS-PREVIEW.md). It records the state of the first macOS preparation on those days and the
instructions written for whoever carried the source between the Windows checkout and the Mac. It does not describe
the current build; later macOS validation is in [REPAIR-VALIDATION-2026-11-09.md](REPAIR-VALIDATION-2026-11-09.md).

## Opening status of the document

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
`lib/tools/runtimePaths.ts` for project checks and runtime verification; engine-update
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

## Optional GitLab runner

The manual macos-preview job uses a Mac runner tagged macos by default and performs
its own lint, test and type checks without waiting for a Windows runner.
MACOS_RUNNER_ARCH=arm64 describes the native host; the package matrix also has an
Intel cross-build. No runner has been installed or registered by this preparation.
