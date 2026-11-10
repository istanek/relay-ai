# RTX Spark AI 1.0.2

Internal Windows tester release with Google Workspace account connections and
desktop fixes since 1.0.1. Separate unsigned x64 and ARM64 installers include the
application runtime. No macOS binary is included in this release.

## Google Workspace accounts

**Settings > Accounts and MCP** replaces the former MCP settings label. Google
account controls appear above the existing MCP server controls. Connect one
Google account with your own Google Cloud **Desktop app OAuth client**, select
services and grant access to individual bots. No bot receives access by default.
Sign-in opens in the system browser; credentials use operating-system encryption
and are not returned to the browser UI or model.

- **Gmail:** search mail and read bounded conversation threads, with source links.
- **Drive and Docs:** find files and read native Google Docs or uploaded plain text.
- **Calendar:** list calendars and read events from the allowed calendar, initially
  the account's primary calendar.
- **Account controls:** check enabled API connections, save bot/service access,
  reconnect for expired or additional permissions, cancel sign-in, and disconnect.
  Disconnect removes local credentials immediately; an unsuccessful Google
  revocation attempt is reported separately.

This version is read-only. Agents can prepare reply text in Spark. Creating Gmail
drafts, sending mail, editing Google files/events, attachment downloads and reading
PDF/DOCX/Sheets/Slides content through Google are not included.

Retrieved content goes to the selected bot's configured model service and remains
in local chat history after disconnect. Account permissions are rechecked for
tools, recalled history, handoffs and delegated workers. Google-derived
conversations skip auxiliary review/summary models and automatic personal memory;
their task journals contain metadata only, and their content is excluded from
automatic Obsidian history backups. These controls do not provide separate OS
security sandboxes for bots or command tools.

Scheduled tasks bind the permitted account IDs when saved. Re-save older tasks
after connecting Google, and explicitly save imported tasks before granting them
Google access. Replacing a disconnected account requires a new chat and re-saving
related schedules. See the [Google setup and behavior guide](../GOOGLE-WORKSPACE.md)
for client setup, scope details and remaining limits.

## Desktop and agent fixes

- Local template-based models receive one leading system message while preserving
  conversation and tool-result order. This fixes Qwen/llama.cpp requests rejected
  with **System message must be at the beginning**. Only that specific pre-stream
  rejection permits a bounded compatibility retry; generic server errors do not.
- Downloaded run records include the terminal failure diagnostic, including older
  saved receipts that previously exported only a failed status.
- X research recognizes structured provider citations as well as inline citations.
  Uncited responses remain unverified. Timeouts cover response-body reads and are
  distinguished from cancellation; uncertain requests are not automatically retried.
- Pasting a clipboard image adds an attachment through the existing import flow.
  Ordinary text paste stays unchanged. Prose blocks retain Copy without code-review
  actions, and Bot settings keeps its Save/Cancel footer visible in smaller windows.
- Working status pulses while respecting reduced-motion preferences. Green
  completion reflects a successfully completed latest task. Text selection has
  readable foreground/background colors in light and dark themes.
- Local-model recommendations explain that **Context memory unverified** means the
  context-cache estimate is unavailable; it is not a model-loading failure.
- Bots have separate memory notes, automatic-learning preferences and task journals.
  Shared SOUL/USER profile documents remain shared. Failed/stopped tasks retain
  history, while reusable learned notes require completed work and cited evidence.
  Optional Obsidian backup writes bot-specific history snapshots; an unavailable
  vault does not fail the task. Learning stores notes, not trained model weights.
- The bundle step removes unexpected development/source data copied into raw
  standalone output. Release staging retains its explicit runtime allowlist and
  private-data audit. Source databases and installed user profiles are preserved.

## Install and test

Choose **windows-x64-setup.exe** for Intel/AMD Windows PCs or
**windows-arm64-setup.exe** for Windows on ARM. Verify transferred files against
the release's `SHA256SUMS.txt`. These are unsigned internal builds; follow your
organization's approved test-app process. Close the existing app before updating.
Saved settings, chats and workspaces remain in the app profile; use an isolated
test profile where appropriate.

No developer credentials, chat history, personal memory, downloaded models or
external skills are included. Configure your own model/service credentials.
Google additionally requires your own OAuth client, enabled APIs and browser
consent. Standalone browser development mode lacks the desktop secure-storage
bridge and cannot connect an account. See the [tester guide](../TESTING.md).

## Validation and remaining coverage

Source validation on native Windows x64 passed all **311 regression tests** after
a clean locked dependency install (zero npm audit findings), TypeScript, the
production build/bundle and isolated Electron UI checks. Desktop checks exercised
clipboard attachments, prose/code controls, working/completed indicators,
small-window settings, per-bot history and light/dark selection contrast. A short
live local Qwen request reproduced the previous template error and returned a valid
answer after the message-order fix.

Google tests used temporary databases, fake credentials and mocked provider
responses. They exercised OAuth/callback and token lifecycle, bounded service
reads, grant enforcement, history/worker/schedule access, settings validation and
sign-in/reconnect/disconnect UI. Native x64 Electron checks exercised real OS
encryption, credential persistence and the account API. Light, dark and narrow
window captures were inspected. No real Google mailbox was read or modified, and
live sign-in still needs the account owner's configured OAuth client and consent.

The packaged x64 app passed a smoke test from a separate copy outside the checkout,
using a fresh profile: empty chats/schedules, native PDF rendering, DOCX/text
imports, mock chat, real OS encryption and encrypted Google credential persistence.
The renderer and account API did not expose the test secret. Both installers and
their embedded application archives passed integrity checks. Source and payload
audits passed, covering 17,396 x64 and 17,395 ARM64 application files; packaged
runtime hashes matched their staging manifests. Both architectures' Electron,
canvas, sharp and libvips binaries matched the intended platform. Release assets
include payload manifests and `SHA256SUMS.txt` for the two installers.

This release adds no x64-only native dependency. Architecture checks cover matching
Windows runtime assets and rejection of mismatched binaries, but **native Windows
ARM64 execution of 1.0.2 remains unverified**. Interactive
installation/uninstallation and broader platform coverage remain tester work.

Schedules require the app/server running and an awake computer. There is no
incoming-mail background service or OS wake-up support. Model suitability remains
an estimate rather than a performance guarantee. Live paid X research, Google OAuth
app verification, enterprise administrator approval and macOS behavior are not
established by the local tests. See [model compatibility](../MODEL-COMPATIBILITY.md),
[autonomy limits](../AUTONOMY.md) and [release procedure](../RELEASING.md).
