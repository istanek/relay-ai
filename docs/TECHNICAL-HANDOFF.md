# Technical handoff: RTX SPARK AI

Updated 2026-09-21. Start here when continuing development on another computer.
This is the portable engineering context, not a transcript or a user profile.
Update it when behavior, release status or important limitations change.

## Current source and release

- The project is a personal general-purpose agent harness: programming, research,
  documents and local files, with a desktop UI and configurable model services.
- Source baseline for this handoff: `0afad2f` on `main` (bot/task transfer and
  generated icons). Run `git log -5 --oneline` and `git status --short --branch`
  on arrival; later commits may supersede this snapshot.
- Published Windows installers are **v1.0.0**, from release commit `7bfa173`.
  Current `main` contains next-release features. `package.json` still says 1.0.0,
  so record the source commit/build provenance as well as the displayed version.
  Pulling source does not update an installed executable or an existing build.
- v1.0.0 has Windows **x64** (Intel/AMD, not 32-bit x86) and **ARM64** packages.
  The original validation host was Windows ARM64: ARM64 ran natively and x64 ran
  under emulation. Native Intel/AMD behavior and the interactive installer wizard
  were not established by that smoke test. No macOS binary has been published.
- The immutable v1.0.0 source tag accidentally omitted `lib/credentials.ts` due
  to an overly broad ignore rule. The Windows installers contain its compiled
  implementation. Commit `c9de5c8` restores the source helper; build current `main`
  for development. Do not replace the tagged source/release assets silently.

The subsequent hardware-suitability follow-up is implemented in the next-release
source: Hugging Face downloads now show a RAM/VRAM/disk assessment, complete shard
sizes, supported GGUF context-cache estimates, smaller variants and an explicit
override for unsuitable models. Unknown measurements remain unverified. See
[model compatibility behavior and limits](MODEL-COMPATIBILITY.md). The current
implementation does not benchmark speed or guarantee backend/architecture support.

The next-release model picker also shows an automatic two-entry RTX Spark shortlist:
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

Automatic shortlist: all 220 isolated regressions passed, including seven new
cases covering the two-entry catalog, N1X recognition, capacity/free-memory
selection, pinned metadata, caching, partial/offline failures and overlapping
request cancellation. The 18 relevant checks passed again after tightening the
host-RAM guard. TypeScript and production preview build/bundle passed. The extended
`scripts/ui-model-fit.mjs` passed automatic display, pinned preselection, small-GPU,
partial/offline/retry cases and the existing download-guard scenarios. Light/dark
app-only captures were inspected. No live inference or real model/runtime download
was used. Other UI smoke scripts now mock the new catalog endpoint as well.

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
