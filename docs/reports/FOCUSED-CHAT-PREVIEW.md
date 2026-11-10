# Focused chat preview

## Current 2.1.0 build

The root preview launcher now selects `.release/relay-ai-2.1.0-build/.next-release`
and the matching ARM64 packaged export runtime in that stage’s `dist/win-arm64-unpacked`.
Build ID: `SYPvvxlkZmmydKm1S2hCY`. Close the installed application first.
Use `Spustit-Relay-AI-Nahled.cmd --check` to validate without opening a profile.
See [2.1.0 release notes](../releases/RELEASE-2.1.0.md). The sections below retain earlier
design checkpoints and their historical build paths.

The focused-chat design is included in Relay AI 2.0.0. This document describes
its local preview launcher and the design checks. Existing generated bot avatars
are preserved. See [2.0.0 release notes](../releases/RELEASE-2.0.0.md) for changes since 1.9.0.

## Open the preview

Close the installed Relay AI window, then run `Spustit-Relay-AI-Nahled.cmd`
from the repository root. It selects `.release/relay-ai-2.0.0-build/.next-release` and uses the existing
desktop settings and chat history. It does not reinstall the application.
`Spustit-Relay-AI-Nahled.cmd --check` validates the launcher without opening it.

For the anthracite reference appearance, select **Settings > Appearance > Dark**.
An existing Light, Black or System preference is retained until you change it.
The `.release/Spustit-Relay-AI.cmd` launcher also selects the 2.0.0 build.

## Standalone Fixer

Latest main-app preview also fixes clipped focus outlines in the settings
scrollport and bot editor. Export password borders were checked in all three
themes and a 390px window. Build ID: `pUwJwR--FkB8ZXRP1NdNN`.
The existing standalone export runtime below remains unchanged.

Fixer now uses the same focused dark palette, violet accent, shared typography
and quiet controls as Relay AI. Its compact header centers the title/model and
has an icon for Settings. The generated avatar and access behavior are retained.

Restart this preview and export Fixer again to a new folder. The launcher uses
the fresh ARM64 export runtime at `.release/focused-fixer-preview-runtime`, not
the published 1.9.0 payload. Existing exported copies are unchanged.
BUILD_ID: `irD70kNiqfUTUFzuGpflN`. Build/typecheck/lint, isolated UI checks at
1000/780/390px and the actual exported ARM64 app checks all passed, including
unlock/test/lock, command approvals, restart and chat deletion.

## Team activity and export feedback

The small activity control below the centered chat title shows working tasks,
new results and tasks needing attention. Open it and select a row to go to its
chat. Results stop being new once opened; pending approvals stay visible until
answered. The active bot also shows its latest task state beside its name.

Export chat now shows a short Exported confirmation. Click it to see the full
saved path; errors use the same compact disclosure. Neither changes header height.

BUILD_ID: `HHUEisHRZThCm6wIjU8W2`. TypeScript, ESLint, build/bundle, four activity
state tests, the coding-child approval regression and the isolated Electron UI
scenario passed, including real export, background completion navigation,
approval attention and 390px layout. Logs: `tests/.tmp/focused-activity-*`.

## Header adjustment

Bot settings is now the small settings icon beside the active bot name in the
header. The duplicate footer action was removed from the team menu; teammate
configuration and New bot remain there. The title is centered across the header,
with a separate centered title row below 1000px to keep controls apart.
Production build/bundle, TypeScript, changed-file ESLint and the isolated Electron
scenario pass. The scenario checks opening the active bot editor from the header,
center alignment and no overlap at 390px, plus existing settings/streaming flows.
Logs: `tests/.tmp/focused-header-{build,lint,ui}.log`.

## What changed

- The active bot and team menu are in the header. The sidebar has labeled
  search, Tasks, Your team, chat history, workspace and settings controls.
- A new chat groups the greeting and composer. Suggestions fill the draft;
  sending still requires the usual action. Existing chats retain their bottom
  composer, live stream, Stop, approval controls and file panels.
- Connections are a compact expandable list. Selected is separate from
  Available, Offline and Not checked; other service errors say Needs attention.
  Editing a connection invalidates its test, including an in-flight response.
- Local models use grouped rows and a running/idle summary. Context and runtime
  details expand on demand. Startup loading remains an explicit opt-in.
- Bot settings have Profile, Instructions, Model, Collaboration and Tools &
  access tabs. All tabs share one draft. Change avatar opens the existing
  generator; simply opening settings does not generate or replace an image.
- Light and dark surfaces share design tokens. Narrow windows have a sidebar
  drawer and retain access to bot/model selection and every settings section.

Feedback corrections: sidebar width is 224–360 CSS pixels (up to one third of
the desktop window), including clamping old saved widths. Search chats and
Ctrl+K stay on one line. Connections have server/cloud SVGs instead of square
and diamond characters that resembled checkboxes. LAN discovery is unchanged.

An uncertain non-coding route no longer activates coding simply because the
chat previously used a coding team. This fixes the supplied HTML/email question.
Only a valid leading `continue_code` choice preserves the existing team below
the transfer threshold. A later implementation request can still reuse that
team; explicit Continue retains the original run mode. Coding review itself,
routing confirmation, permissions and credentials are unchanged.

## Verification

The production preview BUILD_ID is `Z7H7RGsVDfc6C333QDWIP`.
Feedback checks: 68/68 targeted regressions, 16/16 extended follow-up checks,
TypeScript, changed-file ESLint, build/bundle and isolated Electron UI passed.
Logs: `tests/.tmp/focused-feedback-{tests,followup,types,lint,build,ui}.log`.
The UI check exercises sidebar bounds with keyboard and pointer, a complete
search label/shortcut at minimum width, and SVG connection icons, in addition
to the scenarios below. The previous full-suite result belongs to the initial
redesign; the full suite was not repeated for these targeted corrections.

Initial redesign validation:
TypeScript, changed-file ESLint, production build and standalone bundle pass.
The full regression run has 1,825 passed, one failed and one platform skip.
The failure was a Windows file-replacement lock in the existing portable
uninstaller test; the complete affected integration file passed 18/18 when
rerun alone. No production workaround was added for that transient failure.

Logs: `tests/.tmp/focused-tests.log`, `focused-windows-recheck.log`,
`focused-types-final.log`, `focused-lint.log`, `focused-build-final.log`.

The Electron scenario is `tests/ui-focused-chat.mjs`. It uses an isolated
configuration/database/workspace, bundled bot avatars and local mock providers.
It covers drafts across bots/settings/tasks, suggestions without sending,
tab keyboard navigation, hidden-field validation, Cancel/Save, unchanged
avatars, connection status and late responses, manual model loading, long
history, streaming/Stop, approvals, both themes and a narrow window.

Run it against a prepared standalone build with PowerShell:

```powershell
$env:SPARK_BUILD_DIR = '.next-focused-header'
$env:SPARK_PLAYWRIGHT_MODULE = (Resolve-Path node_modules/playwright/index.mjs).Path
node tests/ui-focused-chat.mjs
```

The final result is recorded in `tests/.tmp/ui-focused-chat/proof.json` and
`tests/.tmp/focused-ui-final.log`. Screenshots use only Electron's own
`webContents.capturePage()`:

- `tests/.tmp/ui-focused-chat/chat-dark.png`
- `tests/.tmp/ui-focused-chat/connections-dark.png`
- `tests/.tmp/ui-focused-chat/models-dark.png`
- `tests/.tmp/ui-focused-chat/bot-dark.png`

Light and narrow variants are beside them. Their conversations, connections
and local model are test fixtures, not the user's profile.

This verifies the UI on Windows ARM64 with mock services; it does not claim
a new live-provider, model-download, microphone, installer or x64 acceptance
test. Some older standalone UI scripts still select the removed inline bot
bar or the formerly expanded context control and need navigation updates
before reuse. The new scenario exercises their replacement controls.
