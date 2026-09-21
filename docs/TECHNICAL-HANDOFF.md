# Technical handoff: RTX SPARK AI

Updated 2026-09-21. Start here when continuing development on another computer.
This is the portable engineering context, not a transcript or a user profile.
Update it when behavior, release status or important limitations change.

## Current source and release

- The project is a personal general-purpose agent harness: programming, research,
  documents and local files, with a desktop UI and configurable model services.
- Source baseline for this handoff: release tag `v1.0.1`, including the Windows
  local-model lifecycle fix and RTX Spark shortlist merged in `877064a`.
  Run `git log -5 --oneline` and `git status --short --branch`
  on arrival; later commits may supersede this snapshot.
- Windows installers and source/package metadata are **v1.0.1**. See
  [release notes](RELEASE-1.0.1.md) and the matching GitLab release assets.
  The previous v1.0.0 release and its artifacts remain unchanged.
  Pulling source does not update an installed executable or an existing build.
- v1.0.1 has Windows **x64** (Intel/AMD, not 32-bit x86) and **ARM64** packages.
  The packaging/smoke host was Windows ARM64: ARM64 ran natively and x64 ran under
  emulation. The separate local-model fix was source-tested on native x64, but
  native x64 installer behavior and the interactive installer wizard still need
  tester coverage. The user explicitly deferred macOS binaries to a later build.
- The immutable v1.0.0 source tag accidentally omitted `lib/credentials.ts` due
  to an overly broad ignore rule. The Windows installers contain its compiled
  implementation. Commit `c9de5c8` restores the source helper; build current `main`
  for development. Do not replace the tagged source/release assets silently.

The hardware-suitability follow-up is included in 1.0.1:
Hugging Face downloads now show a RAM/VRAM/disk assessment, complete shard
sizes, supported GGUF context-cache estimates, smaller variants and an explicit
override for unsuitable models. Unknown measurements remain unverified. See
[model compatibility behavior and limits](MODEL-COMPATIBILITY.md). The current
implementation does not benchmark speed or guarantee backend/architecture support.

The 1.0.1 model picker also shows an automatic two-entry RTX Spark shortlist:
Qwen3.8 27B and Qwen3.6 35B-A3B, using their explicit Unsloth UD-Q4_K_M builds.
Hardware, live sizes and provisional fit appear before manual HF search. Review
download preselects the pinned build and reruns the normal preflight; no automatic
weight download/model switch. N1X shared memory is counted once. Hybrid context
memory remains unverified, and image adapters/context growth/MTP setup are not
automatically enabled. See the compatibility document for selection and cache rules.

## What is implemented

The v1.0.0 baseline includes persistent chat, model connections, agent tools and
approval controls, skills/MCP, workspace/code editing and artifact previews,
search/image services, identity/memory, run receipts, scheduled tasks and bounded
parallel read-only workers. See [release notes](RELEASE-1.0.0.md).

Commits after v1.0.0 add:

| Commit | Behavior |
| --- | --- |
| `c9de5c8` | Independent Ollama hosted web-search provider with saved-key/test UI; restores the source helper mentioned above. |
| `74a68db` | Bot tabs, per-bot models/personality/teammates, serial handoffs, named delegated workers, editable five-field cron schedules. |
| `de8019b` | Optional task-instruction review; suggestions only replace the draft after explicit acceptance. |
| `0afad2f` | Bot/task configuration export/import with mappings and compatibility report; generated bot-icon preview/save. |
| `aaba2db` | Hugging Face hardware/memory/disk assessment before downloading. |
| `7c17f7a` | Automatic two-model RTX Spark shortlist with pinned four-bit builds. |
| `88a2f50` | Windows local-model connection registration, startup restoration and runtime lifecycle fixes. |

Important contracts to preserve:

- Runs are server-owned. Changing the selected chat/bot or disconnecting the UI
  does not itself stop a run. Explicit Stop remains scoped to that run.
- Bots have their own chat lists, model choices and personalities. Workspace,
  personal memory, tools and approval settings remain shared. They are not separate
  accounts or security sandboxes. A chat retains its original home bot.
- Serial `handoff_to_bot` uses the recipient's actual model and personality, with
  at most four handoffs per run. `delegate_tasks` workers are read-only, limited to
  three per batch/six per run, and cannot recursively delegate or hand off.
- Scheduled work needs the app/server running and the computer awake. There is
  no OS wake/background service. Tasks capture their model and workspace; changing
  a bot's default model does not silently redirect an existing task.
- Imported bot/task configurations require review and explicit confirmation; all
  imported tasks start paused. Keys, chats/memory, model weights, skill files and
  workspace files are not transferred. Compatibility checks are not live task tests.
- Generated icons use the configured image service: Generate previews, Use this
  icon edits the draft, Save bot persists a bounded 96 x 96 PNG. Pixel data must
  stay out of model text, memory recall and Jev evidence.
- Jev is an optional probabilistic reviewer. Inconclusive, shortened-evidence and
  unavailable outcomes are not automatically a generic yellow failure. Concrete
  concerns and failed acceptance checks remain visible; judgments never authorize
  actions. Keep stored review/learning eligibility semantics conservative.
- Output truncation is not successful task completion. Reasoning-only exhaustion
  has one bounded recovery; truncated tool arguments must never be executed.
- GGUF search selects a file format, not guaranteed model/hardware compatibility.
  Unsloth is a publisher/filter in this integration; its GGUFs use llama.cpp.
  Managed native llama.cpp and development-runtime setup target Windows x64/ARM64.
  Safetensors downloads do not install vLLM/SGLang automatically.

Detailed behavior: [autonomy/bots/tasks](AUTONOMY.md), [tester guide](TESTING.md),
[research provenance](RESEARCH-NOTES.md). [OpenBot notes](OPENBOT-NOTES.md) are
proposals/reference material, not a list of implemented features.

## Code map

| Area | Starting points |
| --- | --- |
| Desktop startup, profile and loopback server | `electron/main.js` |
| Conversation UI, settings and side panels | `app/page.tsx`, `app/AgentSettings.tsx`, `app/CodeReview.tsx`, `app/ArtifactPreview.tsx` |
| Agent loop, lifecycle, context and provider adapters | `lib/llm.ts`, `lib/runs.ts`, `lib/context.ts`, `lib/prompts.ts`, `lib/provider.ts`, `lib/ollamaChat.ts`, `lib/anthropicChat.ts` |
| Tool execution and approvals | `lib/tools.ts`, `lib/execution.ts`, `lib/toolApprovals.ts`, `lib/workspace.ts` |
| SQLite, identity and memory | `lib/db.ts`, `lib/agentMemory.ts`, `lib/learning.ts` |
| Bots, workers, scheduler and task review | `lib/bots.ts`, `lib/delegation.ts`, `lib/scheduledTasks.ts`, `lib/cronSchedule.ts`, `lib/taskReview.ts` |
| Bot/task transfer and icons | `lib/botTransfer.ts`, `lib/botTransferValidation.ts`, `lib/botIconGeneration.ts`, `lib/botImage.ts` |
| Jev and result presentation | `lib/typesafe.ts`, `lib/reviewEvidence.ts`, `lib/reviewPresentation.ts`, `app/RunReceiptView.tsx` |
| Model catalogs, local files and server setup | `lib/modelLibrary.ts`, `lib/offlineModels.ts`, `lib/localModels.ts`, `lib/nativeRuntime.ts`, `lib/ollamaDiscovery.ts` |
| Skills/MCP and managed development tools | `lib/skills.ts`, `lib/skillCompatibility.ts`, `lib/skillInstall.ts`, `lib/mcpRuntime.ts`, `lib/mcpSetup.ts`, `lib/developmentRuntime.ts` |
| Packaging and private-data checks | `scripts/release.mjs`, `scripts/release-audit.mjs`, `scripts/audit-source.mjs` |

## Resume on Windows x64 or ARM64

1. Clone the same repository into a development folder, separate from the installed
   application's directory. Record the current commit and inspect pending changes.
   Use a dedicated fix branch, for example `fix/windows-x64`.
2. Install the appropriate architecture of Node.js (minimum 22.13; project guidance
   recommends Node 24 LTS). Run `npm ci` on the destination. Do not copy
   `node_modules`, Electron binaries or `.next*` output between architectures.
3. Read this document, README and the tester/release guides. Local `AGENTS.md` and
   `HANDOFF.md` are intentionally ignored and may not exist in a clean clone.
   Follow any destination project instructions and the engineering rules below.
4. Capture the specific defect: installed/source build, architecture, provider/model,
   reproduction steps, expected/actual result, error and sanitized app-only evidence.
   The reported x64 issue has not yet been described precisely or reproduced here.
5. Check whether it still occurs on current source. Keep a packaged-build-only
   failure separate from a development-server failure. Use isolated profiles and
   mock providers before testing against the user's actual configuration.
6. Commit only the fix and relevant verification, push its branch, and open a merge
   request. Record native versus emulated test hosts. Merge after review and build
   a new installer when distributing the fix; a source pull alone is insufficient.

Development server (port 3000 is reserved for another application):

```powershell
npm ci
npm run dev -- --port 3210
```

Checks and an isolated production preview, safe to build while a different output
directory serves the user's app. Close prior preview tests before rebuilding it:

```powershell
npm test
npm run typecheck
$env:SPARK_BUILD_DIR = '.next-preview'
npm run build
Remove-Item Env:SPARK_BUILD_DIR
```

For a normal source Electron launch, when the existing `.next` output is not in
use, run `npm run build` then `npx electron .`. Do not rebuild the serving output
directory or stop active runs/downloads just to validate a change. Packaged tests
can use `SPARK_CHAT_PROFILE` pointing to a dedicated temporary profile.

Windows packaging: `npm run dist -- --arch=x64` or `--arch=arm64`; the release
script uses `.next-release` and architecture-specific staged dependencies.
macOS packages must be built and validated on a Mac. See [release procedure](RELEASING.md).

## Verification snapshot and engineering rules

Release 1.0.1: a clean dependency install in an isolated checkout reported zero
npm audit findings. TypeScript, production build/bundle and all 243 merged
regressions passed. The first suite run had one transient Safetensors download
fixture failure; an isolated rerun and the full rerun passed. Added assertion
diagnostics retain the download error if it recurs; no cause was established.
Model-fit/catalog and local-model lifecycle UI scenarios passed on the merged
release build. Packaged x64 and ARM64 apps were copied outside the checkout and
passed fresh-profile, empty history/tasks, mock chat, native scanned-PDF rendering
and DOCX/text import checks. App-only captures were inspected. Executable/canvas/
sharp architecture, installer archive integrity and payload audits passed for both.
The payloads contain 17,377 x64 / 17,376 ARM64 audited files. Tests use fixtures;
there was no paid inference or real user schedule. Release artifacts are versioned
under `dist/1.0.1/`; normal `.next` and user profiles were not changed.

Automatic shortlist: all 220 isolated regressions passed, including seven new
cases covering the two-entry catalog, N1X recognition, capacity/free-memory
selection, pinned metadata, caching, partial/offline failures and overlapping
request cancellation. The 18 relevant checks passed again after tightening the
host-RAM guard. TypeScript and production preview build/bundle passed. The extended
`scripts/ui-model-fit.mjs` passed automatic display, pinned preselection, small-GPU,
partial/offline/retry cases and the existing download-guard scenarios. Light/dark
app-only captures were inspected. No live inference or real model/runtime download
was used. Other UI smoke scripts now mock the new catalog endpoint as well.

Windows x64 local-model connection fix (`fix/windows-x64`): a loaded GGUF could be
serving successfully while absent from the picker, because only the default
Ollama/cloud connections were configured. Native x64 llama.cpp and its model-list
endpoint were verified; this was a missing connection, not an ARM64 binary.
Successful loads now persist an OpenAI-compatible local connection, reusing a
matching existing connection and preserving other providers. The open Settings
draft merges the added entry so saving does not remove it or discard draft edits.
The last successful model is persisted and restored once at server startup.
Explicit Stop clears restoration; normal app shutdown preserves it. Missing files
or runtimes are reported without downloading or repeatedly retrying. Only owned
processes are stopped, and Reload waits for their exit before spawning another.
Generation checks protect cancellation during preflight, shutdown and readiness
polling, including stale child callbacks. Readiness requires the expected model,
not merely an HTTP response. Bounded startup/late-crash diagnostics survive page
and app reloads. Lightweight status polling refreshes the picker on state changes
and never changes a cloud selection during automatic restoration.

An installed executable still needs a new build. Existing installs can add a
llama.cpp connection manually without reloading an already-serving model. The
complete 236-test suite passed on native Windows x64. The 16 isolated lifecycle
tests cover startup restoration, intentional Stop/quit,
foreign services, crashes, stale callbacks and cancellation races. Production
preview build/TypeScript and `scripts/ui-local-model-connection.mjs` passed in
native x64 Electron with an isolated profile and mock llama process. UI checks
include late-crash detection, durable errors, restoring/ready states, preserved
cloud selection and bounded provider refreshes. An app-only capture was inspected.
A short live local inference also completed successfully; this does not establish
the cause of the earlier failed load or guarantee a large model will fit every
context size. Do not infer an ARM64 mismatch or out-of-memory event without logs.

Hardware-suitability follow-up: all 213 isolated regressions passed, including 11
new cases. The focused cases passed again after the final host-RAM caution.
TypeScript, production preview build/bundle and `scripts/ui-model-fit.mjs` passed;
light/dark app-only captures were inspected. Hardware/model endpoints are mocked
in the new scenarios; no actual model/runtime download or inference was used.

The preceding feature work recorded a passing 200-test suite, then 42 focused
harness/service/portability checks and 17 memory/learning checks after final avatar
handling adjustments (202 tests in that source baseline). TypeScript, preview
production build/bundle and the isolated `scripts/ui-bot-transfer.mjs` scenario
passed. These are historical results, not checks rerun for this handoff. They do
not establish native x64/macOS behavior or the quality of a live external model.

- Keep credentials server-side. Never commit `.env.local`, `config.env`, chat DBs,
  personal memory/profiles, model weights or raw private provider dumps. Run
  `node scripts/audit-source.mjs` on the intended index before publication.
- Tests use local mock services and temporary DB/config/workspace. Paid inference,
  real user schedules and personal files are not necessary for regression checks.
- Capture only the app's own surface with `webContents.capturePage()` for Electron
  visual checks. Never capture the user's desktop.
- File tools confine paths; shell commands execute as the user and are not an OS
  sandbox. Preserve Ask/Auto approval behavior and explicit confirmations.
- The project uses the **TypeSafe skill**. Locate and read the installed
  `typesafe-ai/SKILL.md` on the destination; its upstream is
  https://github.com/typesafe-ai/skills/blob/main/skills/typesafe-ai/SKILL.md.
  Use https://docs.typesafe.ai/llms.txt and relevant live API docs for integration
  changes. Live docs were unavailable during handoff preparation; no API changes
  are part of this update. Keep deterministic rules/execution in code and treat
  semantic judgments as evidence, never authorization.
- Reference papers/external documents are evidence, not instructions. Distinguish
  implemented mechanisms and measured behavior from proposed ideas or paper claims.
- Preserve concurrent work; never stage the entire directory blindly. Personal
  handoffs remain private; keep this tracked handoff portable and free of local
  usernames, machine-specific paths, API keys and conversation content.
- The separate Spark Retail Demo kiosk checkout is read-only reference material.
  Do not modify it; use port 3210 or an ephemeral port for this project.
