# Portable Fixer: build notes and validation records of release 1.9.0 (14 October 2026)

Moved unchanged from `docs/PORTABLE-FIXER.md` on 12 November 2026; the living description is
[PORTABLE-FIXER.md](../PORTABLE-FIXER.md). The text names no date: 14 October 2026 is the day it was committed,
with release 1.9.0. It records the rename of that release, folders that existed on the build computer (`.release/`
is git-ignored and is not in the repository), measured sizes, test runs and build identifiers.

## Rename note

The main application is now **Relay AI**. The portable app starts as **Fixer**,
including its splash, window title and `runtime/Fixer.exe`. Existing encrypted
connection exports and the portable `profile/` and `workspace/` folders remain
compatible. Use a fresh complete export for the local-copy launcher; keep each
build's runtime, launcher and manifests together. Older data folders remain untouched.

## Local preview and older folders

The main-app preview is started with `.release/Spustit-Relay-AI.cmd`. The current
build and its test evidence are recorded in `docs/reports/TECHNICAL-HANDOFF-LOG.md`. Use the
complete export flow below to create a fresh Fixer folder. Older `.release/Fixer-ARM64-Final` and
`.release/Fixer-x64-Final` folders remain compatible, but do not contain this
latest application build.

## Archive layout and the export test

New release builds store the portable application in an ASAR archive prepared
when the release is built. Electron reads this archive directly; Fixer does not
unpack thousands of files at export or on first launch. The tested archive
layout contains about 80 runtime/launcher files, instead of roughly 18,000
individual files, with the encrypted profile, recovery file and export manifest added afterward.
The actual count can change with dependencies. This reduces the many small-file
writes that made the final part of a USB export slow. Measured timings and final
packaged verification belong to the current technical handoff.

The original export with individual application files was tested from actual ARM64 and x64 release runtimes: export,
launch the resulting Fixer, unlock its encrypted connection, and test the exact
saved key/model against a local mock provider. Cancellation and progress recovery
also passed. x64 ran under Windows ARM emulation; the destination was a local
test folder, not a physical USB drive. The reproducible check is
`scripts/ui-portable-app-export.mjs --exe <Relay AI.exe> --output <proof-folder>`.

## Sizes and build identifiers

From the paragraph on installed size:

> The current ARM64 prototype archive is approximately 234 MB, with about 37 MB of adjacent native libraries; the
> exact extra space depends on the build.

From the paragraph on `scripts/ui-portable-fixer.mjs`:

> Native ARM64 and x64 under ARM emulation passed this check for build `H1zZAw3zbWqnhcE84tFOe`; physical USB and a
> physical x64 host remain user tests.

From the paragraph on `scripts/ui-portable-connection.mjs`:

> The encrypted-connection build is `eYkH4GhYYVTOrohRyZptd`.
