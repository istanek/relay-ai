# Technical handoff: RTX SPARK AI

Updated 2026-09-22. Start here when continuing development on another computer.
This is the portable engineering context, not a transcript or a user profile.
Update it when behavior, release status or important limitations change.

## Current source and release

- The combined local launcher in `sparkai-mia-fix` now shows the requested GUI
  process and recovers a hidden main window on a repeated launch. Native tests
  exercised the actual `.cmd` chain before and after the fix, including recovery
  of the same HWND/PID. See [launcher validation](LOCAL-LAUNCHER-FIX-2026-09-22.md).
- Local follow-up after the candidate: Gmail evidence projection/batch reads,
  no-progress detection, shared closing-request reservation and collapsed chat
  activity. The user now requests **local execution only, no new installer**.
  Start with `Start-Local-Fix.cmd` after closing the installed app. See
  [local fix and validation](MAIL-AND-ACTIVITY-FIX-2026-09-22.md); existing rc.1
  installer files do not contain this follow-up.
- Active local candidate: **1.0.4-rc.1**, worktree `sparkai-handoff-fix`, branch
  `fix/handoff-continuation`, implementation commit `7799aa3` above `319e182`. The user
  subsequently authorized local x64 and ARM64 installers, superseding the earlier
  instruction to stop at architecture review. No online publication is authorized
  by that instruction. See [implementation status](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md)
  and [current live validation](LIVE-VALIDATION-2026-09-22.md) before using this candidate.
  The following v1.0.3 release information describes the previously published baseline.
- The project is a personal general-purpose agent harness: programming, research,
  documents and local files, with a desktop UI and configurable model services.
- Source baseline for this handoff: version `1.0.3`, including Google
  Workspace accounts, bounded research, visual consultations, visible worker
  chats and confirmed specialist suggestions.
  Run `git log -5 --oneline` and `git status --short --branch`
  on arrival; later commits may supersede this snapshot.
- Windows installers and source/package metadata are **v1.0.3**. See
  [release notes](RELEASE-1.0.3.md). Installers are available in the
  [GitLab release](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.3)
  and locally in `dist`. The release tag points to tested source commit
  `ebebca17db69ed78182f90085eae043e180b4fe5`; subsequent publication documentation
  updates do not change the installer payloads. Both uploaded installers were
  downloaded again and verified against their SHA-256 checksums.
  Earlier release tags and their artifacts remain unchanged.
  Pulling source does not update an installed executable or an existing build.
- v1.0.3 has Windows **x64** (Intel/AMD, not 32-bit x86) and **ARM64** packages.
  The packaging and validation host is native Windows x64. Native ARM64 execution
  of the new release and interactive install/uninstall wizard behavior still need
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
- Bots have their own chat lists, model choices, personalities, notes and journals.
  Workspace, the personal SOUL/USER profile and approval settings remain shared. They are not separate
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
| Google accounts and read tools | `app/AccountsSettings.tsx`, `app/api/accounts/route.ts`, `lib/googleWorkspace.ts`, `lib/googleCredentialStore.ts`, `lib/googleWorkspaceTools.ts`, `lib/googleWorkspacePolicy.ts` |
| Packaging and private-data checks | `scripts/release.mjs`, `scripts/release-audit.mjs`, `scripts/audit-source.mjs` |

## Resume on Windows x64 or ARM64

Google Workspace source follow-up: **Settings > Accounts and MCP** now combines
native Google account setup with existing MCP servers. One Desktop OAuth account,
OS-encrypted credentials and per-bot Gmail/Drive/Calendar read grants are supported.
The six read tools and account discovery reuse normal agent runs and schedules.
Account-bearing history retains source permissions across handoffs/recall;
workers intersect parent and target grants. Auxiliary Jev/reducers and automatic
personal memory are bypassed for that content; journals retain metadata only.
Schedules bind account IDs on save, and older/imported schedules need re-saving.
See [Google setup and limits](GOOGLE-WORKSPACE.md). Gmail drafts/sending, Google
writes and PDF/DOCX/Sheets/Slides content reads remain future work. These features
ship in release 1.0.2; already installed 1.0.1 apps require an update. Live Google
sign-in still needs a configured client and the owner's browser consent.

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

Unreleased desktop/harness follow-up on `fix/handoff-continuation`:

- This source work is based on main `319e182`; it does **not** change the published
  v1.0.3 installers, release tag or package version. About reads that package version.
  The user explicitly requested no new installer yet and a detailed architecture
  document for independent agent review before further implementation/release work.
  Start that review with [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md), its three
  technical appendices, [the proposed coordinator](SPARK-ORCHESTRATOR-PROPOSAL.md)
  and [REVIEW-BRIEF.md](REVIEW-BRIEF.md). Proposed orchestration is not implemented.
- Approved handoffs carry a durable six-part work packet and explicit recipient
  state. A narrow detector repairs a stale transfer acknowledgement at most once,
  including after planning or failed read tools; repeated failure is `needs_review`.
  This is not a general detector of unsupported completion claims.
- The new Mia export reproduced a 32k compaction failure after successful file
  edits. Memory is now fitted using serialized size, and historical large write/edit
  arguments are projected as opaque references with scoped recall handles. Original
  records remain intact. A subsequent live stress test caught the model writing a
  historical excerpt into JSON; the new guard rejects the application's own
  archived placeholders before file mutation. Removing an existing placeholder
  through edit_file.old_text remains possible. Single-file search now works as well.
- Read-only delegated researchers can use X with the existing shared budget.
  Generic MCP calls invalidate acceptance results and freeze the existing contract
  after execution, preventing reuse of checks from before an MCP mutation.
- Deleting/changing chats resets the plan and task presentation; late responses
  cannot repopulate another view. Saved generated images open the side panel and
  can be restored from the latest run. About and bot-transfer layout are updated.
- Google account metadata refresh could remount the editor and discard unsaved bot
  grants. The UI retains drafts and distinguishes account services from bot access.
  No grants are added automatically. Disk save/reopen preserves explicit grants;
  the inspected installed account had no bot grants. Agent instructions now explain
  built-in Google access instead of treating absent MCP servers as proof of no mail.
- The complete implementation review and remaining Grok Bot differences are in
  [HARNESS-REVIEW.md](HARNESS-REVIEW.md). No managed browser/VM, always-on cloud
  worker or universal semantic completion guarantee has been introduced.
- A complete native Windows x64 live task used real Ollama Cloud Deepseek,
  one approved handoff to local Qwen/Mia, actual HTML writes and six acceptance
  checks. It completed in 209 seconds; a separate browser checked canvas animation,
  pause/resume, slider input and absence of JavaScript errors. Real delegated X
  research also completed with one provider search and a returned source URL.
- Final regression validation passed 391/391 tests. TypeScript and the isolated
  production build/bundle passed. Real Gmail/Drive/Calendar requests and a complete
  local Qwen Gmail task passed after the user enabled the missing Google APIs.
  The larger 32k context stress task still failed: Continue preserved the original
  history, contract and checker but exhausted another 12 rounds reading without
  repairing the invalid JSON. Actual Electron confirmed the file remained broken.
  Passing regression checks do not establish success for that task.
  These supplement the user's requested actual runtime tests;
  see [live evidence and remaining limits](LIVE-VALIDATION-2026-09-21.md).
  Separate profiles/workspaces are used; native ARM64 execution remains untested.

Agent reliability and collaboration in release 1.0.3:

- Read-only diagnostics traced the reported X run to the full 900-second deadline,
  with 15 outer X requests, five uncited failures and 77 reported internal searches
  across its ten successful results. Ordinary web/page calls were much faster.
  `lib/xSearch.ts` now uses documented provider turn/reasoning controls;
  `lib/researchBudget.ts` bounds passes across a run and its consultations.
  `runs.ts` exposes remaining execution time without charging approval waits.
  Closing rounds avoid auxiliary reducers, lower supported reasoning and cap
  output at 1,024 tokens. Live provider latency is still unverified by mocks.
- The installed Mia settings selected 16,384 output tokens and 32,768 context,
  but the old context/8 clamp sent 4,096. Output now fits the model ceiling and
  actual indispensable input, including documents and image evidence. The saved
  preference is unchanged. A single recovery favors small complete file edits;
  incomplete calls still cannot execute.
- `imageEvidence.ts` validates workspace paths, MIME/content, input bytes and
  decoded pixels, then provides bounded image attachments. `context.ts` keeps
  visual tool evidence after its complete call/result group. Delegation validates
  grants before copying explicit images. Worker chats are discoverable under
  their own bot and remain read-only, with a parent link and live polling.
- `botRouting.ts` locally matches clear EN/CZ requests against allowed teammate
  specialties. Preflight confirmation starts a new bot-owned chat with the current
  draft and attachments, without copying old messages. Existing account-source
  restrictions propagate. Failed pre-run requests preserve the composer.
- Model-requested in-chat handoffs always use `approveBotHandoff`, independently
  of coding auto-approval. Recipient/grant changes are checked again after the
  user's decision. Decline preserves the current run and prevents repeated
  takeover requests. Read-only consultations retain their existing bounds.
- Verification passed 364/364 regression tests on native Windows x64, TypeScript,
  the isolated production build/bundle and `scripts/ui-delegated-routing.mjs`.
  Light/dark/narrow captures were inspected. Tests use isolated profiles and mock
  models/services; installed settings and live user tasks are preserved.
- `scripts/ui-packaged.mjs` passed against the x64 1.0.3 package copied outside
  the checkout, with fresh history/settings, PDF/DOCX/text imports, mock chat and
  the native encrypted Google credential bridge/API. Native ARM64 execution
  remains unverified; the separate ARM64 installer uses audited matching binaries.

Desktop feedback included in release 1.0.2 (developed on `fix/desktop-feedback`):

- Local Qwen failures were traced to a template rejection: `System message must
  be at the beginning.` The harness appends language/worker/recovery instructions
  after conversation history. Template-based servers now receive one leading
  system message containing those instructions; user messages, images and complete
  tool-call/result pairs retain their order. Metadata detects llama.cpp proactively;
  an explicit matching rejection has one endpoint-scoped fallback before streaming.
  Generic HTTP 500 errors are not replayed. A native x64 live check reproduced the
  old request's HTTP 500 and received `OK` from the same loaded model with the fix.
- Downloaded run records include the terminal error, including old saved receipts
  that previously exported `failed` without the provider diagnostic.
- X search accepts structured provider-level citations as well as inline citation
  annotations. Uncited prose remains unverified. Timeouts cover the response body
  and are distinguished from user cancellation; uncertain requests are not retried
  automatically. A cited provider report is not independent verification of posts.
- Clipboard images use the existing attachment import; ordinary text paste remains
  native. Prose fences keep Copy without code review. Bot settings use a scrolling
  body with a visible footer. Working status pulses (respecting reduced motion);
  green completion requires a successfully completed latest task. Selected text has
  distinct foreground/background colors in light and dark themes.
- `Context memory unverified` concerns an unavailable context-cache estimate; it
  is not a model loading failure. Recommendations now explain that distinction.
- Each bot has its own memory notes, learning toggle and task journal. Shared
  SOUL/USER documents remain shared. Legacy records retain their identifiers and
  source links. Failed/stopped tasks retain history, while reusable learned notes
  require completed work and cited supporting evidence. Optional Obsidian backup
  writes bot-specific history snapshots after tasks; a missing vault does not
  invalidate the task. Learning stores retrievable notes, not trained model weights.
  Tasks using protected connected-account sources retain metadata-only journal
  entries; their content and learned notes are excluded from automatic backups.

Validation on native Windows x64: all 311 regressions passed after a clean locked
dependency install (zero npm audit findings), including the connected-account
integration and standalone cleanup. Production release build, TypeScript and
bundle passed. The isolated Electron feedback and Google accounts UI smoke
covered clipboard attachments, prose/code controls, working/completed indicators,
small-window Save visibility, per-bot history and selection contrast. A short live
local Qwen request reproduced the original Jinja rejection and returned a valid
answer with the corrected message order. This was local inference, not a paid
X-provider test; provider availability and live X research quality remain external.

ARM64 compatibility remains required. The 49 relevant runtime/release/provider/
memory/authentication tests passed, including simulated native ARM64 and emulated
x64 host detection, architecture-matched assets and rejection of mismatched PE
binaries. Release staging still supplies matching Electron/canvas/sharp packages
for both Windows architectures. These changes add no x64-only native dependency.
This validation ran on x64; native ARM64 execution of the new changes is untested.

Next instrumentation tracing was observed copying development data and source
folders into raw standalone output despite outputFileTracingExcludes. Bundle now
keeps only the release runtime entry points and dependencies, validating cleanup
paths and rejecting redirected folders before removing generated copies. Four
focused cleanup/release regressions passed. The source database and installed
profile are preserved. Release staging also has its existing allowlist and audits;
raw `next build` output must still pass the bundle step before use/distribution.
The feedback and Google integration are included in release 1.0.2. Publishing
the release does not automatically update an installed application.

Release 1.0.2 packaged x64 smoke passed from a copy outside the checkout with a
fresh profile: empty history/tasks, native PDF rendering, DOCX/text import, mock
chat and actual OS encryption for Google credentials. The renderer and account
API do not expose the test secret. Both installers and embedded app archives
passed integrity checks, and runtime PE architectures match their x64/ARM64
targets. Audited payloads contain 17,396 x64 / 17,395 ARM64 files; manifests and
installer SHA-256 checksums are included as release assets. No live Google
sign-in or paid inference was used. The native
ARM64 execution and interactive installer wizard remain untested on this x64 host.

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
