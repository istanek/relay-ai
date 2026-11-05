# macOS 2.5.0-rc.1 validation — 5 November 2026

This adds a native Apple Silicon Mac package to the existing Windows release
candidate. It retains RC1 features and passive Spectre diagnostics. The separate
Spectre-supervision development branch is not included.

## Source and reproducibility

- Windows base: `8f20d71bd6f9af94c029e24c574f8a7bcb6d375d`, tag `v2.5.0-rc.1`.
- Mac runtime: `30c966276e76585773b3e8713ec4bddf9f1e6f14`, tag
  `v2.5.0-rc.1-macos`. The existing Windows tag is unchanged.
- Mac build ID: `FkmDkXn468xgI1DWbkFaV`.
- Runtime source digest:
  `2c7f735889504118e692a5b57d604ce836a62a91f0e22f2e96e95c39a9fcc71f`.
- Build host: native ARM64, macOS 27.0.1 (26A434), Node 22.22.3, Electron 44.4.1.
- The public payload manifest records `dirty: false`. The only runtime input
  changed from Windows RC1 is `electron/main.js`: restore the product process name
  after the embedded Next server starts, including startup failure.
- Packaged validation uses test commit
  `578ce2c2456d1f9f5f016f4ef943815845d6d2bf`. This later commit only adjusts the
  smoke fixture and handoff to RC1's automatic Team panel; it changes no runtime
  inputs and is not represented as the binary's build commit.

The original packaged RC1 reproduced `next-server (v16.4.5)` instead of `Relay AI`.
The correction restores the previously implemented `startServer()` finally block.
[PR #5](https://github.com/istanek/relay-ai/pull/5) retains both the correction and
the packaged process/menu assertions for future Windows-led development.

## Checks performed

- Fresh locked dependency installation; Windows-tag source suite on this Mac:
  **3,102 passed, 0 failed, 77 conditional skips** (3,179 total). This full suite
  preceded the isolated process-name correction; it is baseline evidence.
- Baseline types and lint passed (55 existing lint warnings); corrected-source
  types and changed-file lint passed. The final fixture also passed lint.
- Production dependency audit: zero reported vulnerabilities at this checkpoint.
- Actual public package launched natively outside the source checkout with a
  disposable profile. Process and application menu both remained `Relay AI`.
- Packaged authenticated APIs, fresh history/tasks, default restricted Fixer,
  folder-picker bridge, encrypted Google vault, native sharp PNG processing,
  native PDF rendering, DOCX/text upload, fixture chat and Team/Browser/Code tabs
  passed. The Team panel opened automatically for the fixture task.
- DMG container integrity and deep strict ad-hoc code-signature verification
  passed. All **18,161** runtime files matched their manifest hashes and exact
  file set. All 26 Electron source files matched the build source. The executable
  is ARM64; both downloadable archives match `SHA256SUMS.txt`.

The UI test uses an isolated mock inference provider, mocked OS folder-dialog
results and Chromium's test keychain. It does not exercise a real model, the real
Mac keychain prompt, live screen-sharing permissions or multi-hour workloads.
Test flags are not added to the distributed application.

## Local Preview upgrade

A separate `Relay AI Preview` build, `2.5.0-rc.1-preview.30c9662`, passed the same
native packaged smoke and DMG/file/signature checks. Build ID:
`4HxL9O5uTX6CyBTboaKB4`. Its manifest intentionally records modified Preview
packaging: product name, bundle identifier, version, isolated profile/workspace,
tracing root and bundle metadata cleanup before signing. Other application
sources match the Mac runtime commit.

The local Preview was upgraded from `2.4.0-spectre.554ad06`, after backing up the
old app and database. Normal installed launch passed with process name
`Relay AI Preview`. Database integrity passed; conversation, message, run and task
counts were preserved, and configuration files were unchanged by installation.
No model task was started for this check. Personal data and backups are not
included in release assets. The normal Relay AI installation was left in place.

## Distribution limits

Only **macOS ARM64 / Apple Silicon** is published here. GitHub Actions run
[41980641836](https://github.com/istanek/relay-ai/actions/runs/41980641836) could not
start either Mac job because the account billing/spending gate rejected execution.
No CI success or Intel runtime support is claimed; Intel needs a separately
validated native build. The local ARM64 checks above are the release evidence.

The app is ad-hoc signed, without Developer ID signing or Apple notarization.
Gatekeeper may require manual confirmation for this test build. This is a
prerelease, not a claim of production signing or uninterrupted long-run reliability.

The attached README is byte-for-byte the existing Windows RC1 README
(SHA-256 `7fe79746a6aeec5986fb405a1c0576f3a51aabe5fa1d6d51e81251aed8c5fb4d`). Its
older Mac availability wording describes the Windows publication checkpoint;
this report and the Mac release page document the newly validated Mac package.
