# RTX Spark AI 1.0.1

Internal tester release combining the bot workspace features and local-model fixes
developed after 1.0.0. Windows x64 and ARM64 installers include the app runtime.

## Changes since 1.0.0

- Bot tabs with separate chat lists, per-bot model/personality settings, avatars,
  selected teammates, serial handoffs and named read-only delegated workers.
- Editable five-field cron schedules with time zones, per-bot task overview and
  optional bot review of task instructions. Suggested rewrites require acceptance.
- Bot/task configuration export and import with model/folder mappings,
  compatibility checks and explicit review. Imported schedules start paused.
- Bot-icon generation through the configured image service, with preview and
  explicit save. Icons are normalized to 96 x 96 PNGs.
- Ollama hosted web search as an independent configurable search provider.
- Hugging Face memory/disk checks and a two-model RTX Spark shortlist: Qwen3.8 27B
  and Qwen3.6 35B-A3B. Includes pinned four-bit builds and unified-memory recognition.
- Windows local GGUF models now register their connection after loading and appear
  in the model picker. Settings edits preserve that connection. The last successful
  model restores on startup; explicit Stop clears restoration. Improved process
  shutdown, readiness checks, cancellation and persistent failure messages.
- Restores the source settings helper missing from the original 1.0.0 Git tag.

## Install and test

Choose **windows-x64-setup.exe** for Intel/AMD PCs or **windows-arm64-setup.exe**
for Windows on ARM. Compare transferred files with `SHA256SUMS.txt`. The installers
are unsigned internal test builds; follow your organization's approved test-app
process. Close the existing app before installing the update. Saved settings,
chats and workspaces are retained; use a separate test profile when appropriate.

No developer credentials, conversations, personal memory or model weights are
included. Configure your own model/services. The [tester guide](../TESTING.md) and
[autonomy documentation](../AUTONOMY.md) describe test scenarios and execution limits.

## Known limits

- Scheduled tasks require the app/server running and the computer awake.
- Parallel workers remain read-only; bots share the app's workspace and permissions.
- Model recommendations are memory estimates, not speed/backend guarantees. The
  two Qwen hybrid context caches remain unverified. Text weights are configured;
  vision adapters, MTP and automatic context growth need additional setup. See
  [model compatibility](../MODEL-COMPATIBILITY.md).
- macOS DMG/ZIP packages require a Mac. No macOS binary is included until it has
  been built and verified on macOS. On your Mac, clone the repository, check out
  `v1.0.1`, install Node.js 24 LTS and run `bash scripts/build-macos.command`.
  Packages use ad-hoc signing without notarization.
- Native Intel/AMD installer behavior, the install/uninstall wizard and macOS
  require platform tester coverage. Windows x64 source/local-model checks were
  previously run on native x64; the release packaging host is Windows ARM64.

## Release verification

All **243 isolated regression tests**, TypeScript and the production build passed.
Source/payload audits and packaged-app smoke tests passed with fresh profiles and
local mock providers. Packaged smoke tests exercised chat and native PDF/DOCX/text
imports. Installer archive integrity and native binary architecture checks passed.
Windows ARM64 packages run natively on the packaging host; x64 runs under emulation.
No paid inference or real user schedules are used for release validation.
