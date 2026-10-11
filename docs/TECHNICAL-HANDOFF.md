# Technical handoff: RTX Spark AI

## Current release checkpoint — 11 October 2026, 1.6.0

Version **1.6.0** follows 1.5.0. See [release notes](RELEASE-1.6.0.md) for downloads,
validation and platform limits, and [NEXT-ROUND.md](NEXT-ROUND.md) for remaining work.
The [supplementary release history](RELEASE-1.6.0-HISTORY.md) covers the earlier
main-branch changes since the 1.5.0 tag, including dictation and cloud voice settings.
The 1.0.4 engineering history below is retained for context. Current behavior:

- Automatic read-aloud queues complete sentences while the answer is streaming. It excludes
  reasoning/tool arguments and code blocks, and stops on navigation, new requests and Stop.
  Manual Read aloud takes precedence even before automatic voice settings finish loading.
- Jev is advisory, as selected by the user: it cannot trigger an automatic rewrite. Research
  checks pair cited claims with recorded passages and distinguish support, contradiction and
  insufficient evidence. See [targeted checks](JEV-TARGETED-CHECKS.md) and the
  [audit](JEV-AUDIT-2026-10-11.md). Deterministic artifact/check recovery remains active.
- UI polish adapts system typography and restrained control depth from Retail Kiosk v5.0.2;
  the original kiosk is read-only. `app/kioskPolish.css` contains the adaptation, including
  the user-approved solid composer background in black mode.
- Download/import journal replacement retries transient Windows file locks.

Windows ARM64 and x64 packages use the audited staging/NSIS extraction workflow in
[RELEASING.md](RELEASING.md). Development and release validation use isolated profiles;
the user's installed application/profile is not modified by that validation. Do not use
the earlier engineering sections below as the current release status.

### 1.6.0 release validation

- Clean `npm ci`, lint (zero errors; 31 existing unused-binding warnings), TypeScript,
  **1,202/1,202 regression tests**, production build and bundle passed.
- Real-Electron speech checks passed with local mock providers, including speech before
  response completion and manual playback taking precedence over delayed voice settings.
  The advisory/source-check and light/dark/black UI checks passed during development;
  live Jev accuracy and real-provider voice latency were not measured.
- Both Windows installers passed the actual NSIS decoder plus SHA-256 comparison:
  **17,780 files for x64**, **17,779 for ARM64**. Payload and known-credential audits passed.
- Architecture/manifest audit passed for both packages, including ten native dependencies
  per architecture and the previously reviewed shared 32-bit NSIS elevation helper.
  The audit now honors `ELECTRON_BUILDER_CACHE` while keeping the exact helper hash check.
- Packaged smoke checks passed outside the checkout with fresh profiles: ARM64 native,
  x64 emulated on this Windows ARM host. Checks include API authorization, encrypted storage,
  native PDF rendering, DOCX/text attachments and a mock chat. Separate Intel/AMD hardware
  and macOS were not tested. The smoke fixture now selects the real app window, not its splash.
- The compaction regression no longer assumes a fixed count of steps, which varied with the
  length of the checkout path. It checks the actual hysteresis thresholds and retains the
  existing preservation/non-growth assertions. No production compaction behavior changed.

Local proof locations (ignored, not required by a fresh clone): `.release/release-1.6.0-*.log`,
`.release/release-1.6.0-source-proof.json` (308 matching product source files), and
`.release/release-1.6.0-build/tests/.tmp/` (`release-arch-proof.json`, `ui-packaged/*-proof.json`).
Speech proofs are in `.release/speech-stream-20261011/tests/.tmp/ui-read-aloud/`.
Installers, SHA256SUMS and payload manifests are in `.release/release-1.6.0-build/dist/`;
they are published as GitLab release assets, not committed into source history.
At release preparation, GitLab's `verify` job was pending without an assigned Windows
runner. The checks above were performed locally; a pending CI pipeline is not a CI pass.

## Earlier engineering record

Updated 2026-09-22. Start here when continuing on another computer or assigning
the repository to another coding agent. Private profiles, credentials, model
weights and test conversations are not dependencies of a clean source checkout.
The current guide below supersedes the historical archive at the end.

## Architecture hardening (evening of 2026-09-22, branch `refactor/architecture-hardening`, unreleased)

Two real failures from the installed **1.0.4** drove this work. Neither fix is
in the published installers.

- **Mia on local `Qwen3-Coder-Next-UD-Q3_K_XL` failed in 408 ms** with
  `Failed to initialize samplers: failed to parse grammar`. The installed 1.0.4
  has no grammar fallback at all; the source fallback described below only
  removed `maxLength >= 2000` and relied on the exact error text. `lib/llamaToolSchema.ts`
  now moves every counted bound (`minLength`, `maxLength`, `minimum`, `maximum`,
  `maxItems`) into descriptions, keeping structure, `required` and enums.
  `lib/provider.ts` sends that projection to a detected llama.cpp server
  (`/props` metadata, the same signal as `systemMessagesFirst`) from the first
  request, keeps one reactive retry for gateways that hide the metadata, and
  names `scripts/llama-grammar-check.mjs` when a projected request is still
  rejected. That script probes a running server with one-token requests and
  reports the offending tool. Validation at execution time is unchanged.
  Verified live on 2026-09-23 against the loaded Qwen3-Coder-Next-UD-Q3_K_XL: the
  raw catalog of 36 tools is rejected (400, the exact failure above), the projected
  catalog is accepted, and three real runs on that model completed.
- **Picaso → Mia (cloud) ran 20 rounds and 734 s** before the user stopped it.
  The first `handoff_to_bot` failed only because `reason` exceeded 500
  characters, costing a full 50k-token request. `executeTool` now shortens an
  over-long reason to its limit, and every validation error names the bound and
  what was received. After the handoff, Mia spent eight `run_command` calls on
  the `agent-browser` CLI, one of which was `Get-Process ... chrome | Stop-Process -Force`
  in Auto mode. `lib/commandSafety.ts` and `approveCodingAction` now pause Auto
  mode for process termination, power, disk/registry, history-rewriting Git and
  recursive deletion outside the workspace; `app/ToolApproval.tsx` shows why.
  The loop itself was model behavior on a slow external CLI; no harness change
  ends it earlier.
- **Import cycle removed.** `provider.ts`, `ollamaChat.ts` and `anthropicChat.ts`
  no longer import the tool catalog; `lib/toolTypes.ts` holds the wire types and
  `StreamCallbacks.tools` carries the catalog from `llm.ts`. Of the tests that
  call `streamTurn` directly, `tests/provider.test.mjs` and
  `tests/cloud-providers.test.mjs` now pass `tools: availableTools()` because
  they assert on the catalog; the other direct callers exercise tool-less turns.
  `lib/` has zero runtime cycles, and `tests/import-cycles.test.mjs` keeps it so
  since the agent browser merge (2026-10-02), whose one cycle passed every unit
  test and failed only the production build.
- **Structured log.** `lib/log.ts` writes JSON lines to `<profile>/logs/spark-chat.log`
  (5 MiB rotation, three archives). It never writes prompts, message text,
  command lines or provider response bodies; known credential shapes in the
  remaining fields are masked. Hooks: run start/end, tool failures (structured
  fields for `run_command`), provider rejections classified by kind, fallbacks,
  run guards, approvals, scheduler claims/pauses, local model
  spawn/ready/failure, server start, and Electron start/quit from
  `electron/main.js`. `SPARK_LOG_LEVEL` (`debug` adds one line per provider
  request), `SPARK_LOG_DIR`.
- **Adversarial review of the first commit** (four lenses, three verifiers per
  finding) confirmed 29 findings, all fixed in the follow-up commit: the command
  guard now anchors verbs to command position (no pauses for `grep pkill`),
  judges deletion targets over the whole command line (pipelines, `cd`,
  variables), knows the `kill`/`spps` aliases, `xargs kill`, `.Kill()`, WMI
  terminate, registry writes, `git clean --force` and `git push +ref`, ignores
  redirection operands and `--rm`-style flags, and accepts MSYS `/c/` paths.
- **UI regression scripts.** Every mock-fixture Electron script that spawns the
  standalone server had been red since the HTTP perimeter landed: production
  fails closed without the desktop session. `scripts/ui-standalone-session.mjs`
  supplies the token and every standalone spawner now imports it
  (`ui-settings-transfer` carries its own equivalent bootstrap). A Playwright
  `route.fetch()` re-issues the request from Node, outside the shell's header
  injection, so `ui-design`, `ui-smoke` and `ui-code-review` add the header to
  that call explicitly. On this machine `ui-bot-transfer`, `ui-bots-cron`,
  `ui-conversation-reset`, `ui-copy-search`, `ui-delegated-routing`,
  `ui-desktop-feedback`, `ui-google-accounts`, `ui-local-model-connection`,
  `ui-mcp-setup`, `ui-model-fit`, `ui-ollama-search` and the two
  `electron/main.js` scripts pass. `ui-design` and `ui-smoke` pass again since
  step R's J2 and L3 changes check the Jev outcomes as runs store them and a
  real run error in Run details, and so does `ui-artifacts`, which step L
  updated for the Local models views (all three rerun on the merge of
  `feature/review-local-models` into main, 2026-10-01). The rest reach the UI
  and fail on assertions that predate later features (drift, not this branch):
  `ui-autonomy` expects the task editor to be open before "New task" is
  clicked, `ui-model-picker` expects the keyboard to select a searched cloud
  model, `ui-output-budget` now answers the specialist suggestion and verifies
  the "Response limit reached" notice but then finds two advanced sections in
  Agent settings, and `ui-code-review` and `ui-session` fail as before;
  `ui-run-activity` refuses to run beside a developer `.env.local`.

  **2026-10-07.** A whole-suite run that reports each script's real exit status
  gives **31 of 49** (`docs/RELEASE-1.5.0.md`; an earlier "49 of 49" came from a
  loop that read `printf`'s status instead). Before that number meant anything,
  21 scripts had to stop taking `app.firstWindow()`: 1.3.0 added the splash,
  which is now the first window and closes as soon as the app window is ready.
  `tests/helpers.mjs` exports `appWindow()` for this. The drift listed above is
  unchanged and is still the largest group.
- **Per-bot learning that actually saves.** Memory was already keyed by bot, but
  the post-run extractor almost never produced a lesson: it needed two results
  from an allowlist, an exact-case quote from a 1,800-character excerpt and a
  15-second answer, so specialists' journals read "No new supported lesson
  saved" and Spark's notes were the ones the model wrote itself with the
  `memory` tool (including inventory facts about installed tools that later
  went stale). `lib/learning.ts` now accepts one result from any task tool,
  matches quotes across whitespace and case, waits 45 s, records the lesson
  kind (workspace fact or working method) and lets a bot retire its own earlier
  notes when the run's evidence contradicts them; user notes are never retired.
  The `memory` tool description tells the model not to store what the runtime
  reports on every run. Settings → Identity & memory gained a bot picker for
  Memory and History (`tests/learning.test.mjs`).
- **Jev, phase A of `docs/JEV-REVIEW-2026-09-23.md`.** The reviewer model is pinned to
  `jev-1.13.0`; the date-comparison question became the single-hop
  `presents_as_current` with the date ordering computed in code
  (`researchCurrency`, `currencyAdvisory`) and surfaced as an advisory that never
  changes the verdict; a reviewer outage no longer turns a completed run into
  `needs_review`; HTTP 4xx from TypeSafe is reported as a request defect with the
  body excerpt and logged as `review.rejected`; the review request is also passed
  through `scrub()`; state above ~80 KB shrinks its evidence budget. The request
  shape (question set, criteria polarity, state keys, model) is pinned in
  `tests/services.test.mjs`.
- **Jev, phase B.** Choice questions for the request fit and each acceptance
  criterion (with confidence gates 0.60/0.80), a one-condition completion
  question with its boundaries in the criteria, ten named coverage gaps instead of
  one boolean (`lib/reviewCoverage.ts`), provenance moved out of the state into
  `evidenceIndex`, an advisory steering check per fetched source, a plain-language
  repair note for the model after a retraction, and a decision-first receipt.
  Verified live against jev-1.13.0 on four scenarios; details and the first
  phase-C data point in `docs/JEV-REVIEW-2026-09-23.md`.
- **CI.** `.gitlab-ci.yml` gains a `verify` job (tests + typecheck) on every
  branch push and merge request; packaging jobs stay manual.
- Section 7 of `ARCHITECTURE-DESKTOP.md` still lists the missing HTTP
  authentication layer as a review question; `proxy.ts` and `lib/httpPerimeter.ts`
  implemented it later. `docs/README.md` now separates living documents from
  dated reports.

New regressions: `tests/command-safety.test.mjs`, `tests/approvals-auto-mode.test.mjs`,
`tests/log.test.mjs`, `tests/tool-validation.test.mjs`, `tests/chat-turns.test.mjs`,
`tests/run-loop-trace.test.mjs` (the ordered event and row trace of the agent
loop for six scenarios, recorded from the pre-decomposition commit),
`tests/run-loop-state.test.mjs`, `tests/run-loop-dispatch.test.mjs`,
`tests/run-loop-completion.test.mjs` (unit tests of the extracted loop modules
against in-memory SQLite), `tests/chat-view.test.mjs` (the view reducer), plus
provider tests for the proactive projection. `lib/chatTurns.ts` now holds the React-free
turn mapping that `app/page.tsx` used to define inline (`toTurns`,
`artifactFromRun`, `previewTarget`, `snapshotPreview`, `newTurn`), and
`ReviewTarget` lives in `lib/types.ts` so `lib/` never imports from `app/`.
The decomposition of `runChatWithAccounts` and of the `Home` component follows
plans from an independent judge panel (three designs and two judges per
target). **The loop decomposition is complete**: `lib/llm.ts` keeps the loop
skeleton (255 lines, down from 484) and the state lives in the records of
`lib/runLoopState.ts`; `lib/runBudget.ts` owns the output budget mutations and
the closing reason strings; `lib/runLoopTurn.ts` holds the context rejection and
the stream/output recoveries; `lib/runLoopHandoff.ts` the approved-handoff
callback; `lib/runLoopDispatch.ts` one tool call, progress observation and the
repetition guard; `lib/runLoopCompletion.ts` the gates before a final answer
counts and the Continue-time verification. Every block moved verbatim with its
writes, events and log lines in the original order; the trace test, the full
suite and TypeScript passed after each step. **The view decomposition is complete as well**: `lib/chatTurns.ts` holds the
pure turn mapping and `lib/chatView.ts` the reducer for the per-conversation
view state (fifteen fields that `detach` resets as one frozen constant, an
exhaustive `StreamEvent` switch, same-reference returns where the preview panel
depends on them). `app/page.tsx` shrank from 1411 to 1190 lines across both steps
(1292 after the turn mapping left), from 46 to 32 `useState` calls, and no longer holds a per-conversation setter; race guards
remain refs at the call sites. Verified with `tests/chat-view.test.mjs`,
`tests/chat-turns.test.mjs` and the Electron scripts `ui-conversation-reset`,
`ui-delegated-routing`, `ui-desktop-feedback` and `ui-handoff-views` against the
rebuilt `.next-preview`. See the updated section 2 of `ARCHITECTURE-DESKTOP.md`
for the rule new presentation state must follow.

## Source fixes for local testing (2026-09-22, after 1.0.4)

The user requested source synchronization and local testing **without building
another installer**. These fixes are not in the published 1.0.4 application.
The package version and existing release assets are unchanged. The current
`Start-Local-Fix.cmd` uses `.next-preview`; rebuild that output on another machine
using the source-build instructions below, then close the installed application
before launching it. The launcher uses the existing local settings and history.

### Handoffs preserve context and open the recipient

- An approved handoff changes the active chat owner and automatically selects
  the recipient's bot view. The sender shows its own responses and a link to the
  recipient; the recipient shows its own responses and the request. Both are
  views of **one conversation and task ledger**, not duplicated sessions or a
  reset request allowance. Historical sender views cannot submit new work.
- `botConversationTurns` filters presentation only. The inference context keeps
  the full conversation. Since 2026-09-23 the recipient's view starts at the turn
  in which it took the task over (`handoffTakeoverIndex`); earlier turns are the
  sender's history, reachable from the banner, whatever bot their rows carry (rows
  without a bot snapshot fall back to Spark, which used to leak the sender's turns
  into Spark's view). The sender's view keeps its own turns. `session_search` previously filtered by message author,
  hiding the sender's original request from the recipient. A recorded approved
  handoff now grants the recipient recall of that conversation. Workspace and
  Google account exclusions still apply; unrelated bots' chats remain isolated.
- Existing 1.0.4 chats whose task owner moved but conversation owner did not are
  projected to the latest task's approved recipient when opened/listed. This
  neither rewrites original messages nor creates another task.
- An observed recipient failure was a cloud stream ending before its completion
  marker, after a successful handoff. OpenAI-compatible and native Ollama streams
  now allow one bounded recovery inside the existing task budget. Partial tool
  arguments are never executed. Completed results stay in history; recovery asks
  the model to continue from them. A second interruption, cancellation or exhausted
  allowance stops recovery. This does not guarantee provider availability.
- Regression coverage includes recipient access to the original request,
  unrelated-history isolation, old conversation ownership, split bot views,
  non-execution of an interrupted write, and bounded repeated interruptions.
  `scripts/ui-handoff-views.mjs` checks confirmation, automatic navigation,
  sender/recipient links, reload and recovery using an isolated Electron profile
  and mock provider. It captures only the application's own surface.

### Local Qwen models and library inventory

- The reported Qwen HTTP 400 was `Failed to initialize samplers: failed to parse
  grammar`, before any tokens. Large string bounds across the harness's tool
  schemas exceeded llama.cpp's grammar capacity. On this exact pre-generation
  rejection only, the provider retries once with large `maxLength` constraints
  represented in descriptions. Original tool validation remains in force and
  tools remain enabled. The compatibility decision is cached per endpoint.
- The original 24-tool request failed against the local llama.cpp b10360 runtime;
  the projected request and then the actual fixed `streamTurn` both returned
  `OK` from Qwen3.6. No model re-download was needed. Qwen3.8 was not separately
  exercised end to end; it reported the same grammar failure.
- Deleting an imported library copy previously exposed its still-existing source
  file through the external directory scan. Imported originals are now hidden
  from the inventory after successful deletion, while their files stay intact.
  External rows have **Hide from list** in their Details; **Get models → Already
  on this computer → Show in list** restores visibility. Path/origin details
  distinguish the two copies.
- Image preparation now recognizes canonical F16/BF16/F32 projector variants in
  the same snapshot and chooses F16. Mixed model families and arbitrary ambiguous
  mappings remain rejected. The reported pinned Qwen snapshot has those three
  precision variants; MXFP quantization names are normalized for family matching.
  No projector weights were downloaded during this diagnostic.

The earlier ARM64 installer extraction correction is also retained in source for
a future release. Do not create or publish an installer until requested.

Validation on Windows ARM64: **521/521 tests passed**, TypeScript passed, and the
`.next-preview` production build/bundle passed. The isolated Electron handoff
test passed, including original-context checks in both recipient requests and
the one allowed interrupted-stream recovery. Local model validation used the
already-running Qwen3.6 server with a harmless text request, without executing
tools. These checks do not certify real cloud-model answers or every GGUF model.
Ignored local evidence is under `tests/.tmp/ui-handoff-views/`,
`tests/.tmp/llama-grammar-diagnostic/`, and the `model-handoff-*-final.log` files.

Added 2026-09-23 (branch `refactor/architecture-hardening`):

- **Bots own their schedules.** `schedule_task` (`lib/agentScheduling.ts`) lets a
  bot create a scheduled task for itself or an allowed teammate; the user confirms
  it in the chat (`ToolApproval` card with owner, timing, first run, model and the
  prompt), in Ask and Auto mode alike, and a decline is returned to the model without
  stopping the run. Before this tool a bot asked to "check X.com every hour" had no
  way to create the task and improvised (a markdown file in the workspace, or a
  handoff to Spark). Workers do not see the tool. Tests: `tests/schedule-task-tool.test.mjs`;
  Electron: `scripts/ui-schedule-task.mjs` (card, Create task, Don't schedule) and the extended
  `scripts/ui-handoff-views.mjs` (recipient view starts at the takeover turn), both passed on `.next-check`.
- **Prompt size.** The catalog plus system instructions take about 12.3k tokens
  (`schedule_task` is 1.4 KB of JSON; the largest entries are `install_mcp_server`,
  `set_task_contract`, `delegate_tasks`). The budget fixtures in `tests/harness.test.mjs`
  and `tests/output-recovery.test.mjs` moved from 16k windows to 20k/26k so the saved
  output limits stay exact; any further catalog growth costs output tokens on 16k models.
- **Jev phase C.** `scripts/jev-eval.mjs` runs the labelled set in `tests/fixtures/jev-eval.json`
  (40 tasks, Czech-first, written by three author agents and three critics over twelve seeds)
  against the live reviewer and re-scores stored answers at other thresholds. Measured bands:
  flag 0.80 (0.85 with an evidence gap), "no" 0.30, Choice retracts from 0.75; 78/80 on two
  passes. Long tool results now keep failure lines when excerpted (`evidenceExcerpt`); small talk
  answered in kind is the requested outcome. Details and the residual case in
  `docs/JEV-REVIEW-2026-09-23.md`, section "fáze C". The user's own judgments are still to be
  labelled (`scripts/jev-judgments-report.mjs --csv`, run from the user's side). A live run
  needs `TYPESAFE_API_KEY` in the environment: since keys are encrypted at rest the profile's
  `config.env` holds only a `saved-encrypted:` marker, and the script stops (exit 2) rather
  than send it.
- **Test runner.** `scripts/test.mjs` now defaults `SPARK_CHAT_DB` to `:memory:`.
  A test that touched the database before its own setup wrote into the developer's
  `data/spark-chat.db` (28 fixture conversations had accumulated there); those rows
  were removed by hand on 2026-09-23. Single-file runs outside the runner should set
  the variable themselves.

## Current release status

**After 1.0.6 (2026-09-24, on `main`, not yet released):**

- **Typing while the agent works.** The composer stays open during a run. Enter queues
  the message on the server (`lib/steering.ts`, `/api/chat/queue`). The loop delivers it
  at the start of the next round, after the tool results, so the order stays
  assistant(tool_calls) → tool → user. A message queued during a final answer keeps
  the run going. The chat shows queued chips, and a delivered message starts a new turn
  (`user_message` event, `turnRedirects` in the reducer). Leftovers after the run
  are sent as a follow-up (completed/needs_review) or returned to the composer.
  Tests: `steering.test.mjs`; Electron check: `scripts/ui-steering.mjs`.
- **Cloud connections after sleep.** No app cache keeps the failure. The process's
  fetch transport (undici global dispatcher: keep-alive pool, TLS sessions) survives
  the sleep, and only a restart replaced it. Local models on 127.0.0.1 were unaffected.
  `lib/networkReset.ts` replaces the dispatcher on powerMonitor `resume`/`unlock-screen`
  (`electron/main.js`) or on a clock gap over 30 s (watchdog started in
  `instrumentation.ts`); in-flight requests finish on the old one. The window re-polls
  the catalog 5 s and 15 s after a remote error, and on visibility and `online`.
  Errors now carry the network cause code (`errorCode` in `lib/log.ts`, e.g.
  "fetch failed (ENOTFOUND)"), and failed provider fetches are logged. If a wake still
  fails, look in the log for `app.resume` / `network.reset` and the code. An ENOTFOUND
  or EAI_AGAIN after a reset would point at DNS on the libuv threadpool, which a
  dispatcher swap does not cure. Tests: `network-reset.test.mjs`.
- **Send now.** A queued message can interrupt the current step instead of
  waiting for it. Each round registers one step controller (`beginStep` in
  `lib/steering.ts`); the model request and the round's tools run under it, while
  the run's own signal keeps Stop separate. Interrupting keeps partial prose,
  never runs a half-streamed tool call, and gives every call of the round an
  "Interrupted by the user" result before the next round delivers the message.
  Closing rounds are not interruptible. The chat has a Send now button on the
  queued list and Ctrl+Enter. Tests: `steering.test.mjs`; Electron:
  `scripts/ui-steering.mjs` phase 2.
- **Output-limit recovery for every cutoff.** Until now only a reasoning-only
  cutoff recovered. A model that spent its 16k response writing one large file
  (glm-5.3-flash on Ollama cloud, 197 s) therefore ended the run after one request.
  Now a cut-off tool call is reported by name and size and never executed, and
  the model is asked to build the file in smaller steps. A cut-off answer keeps
  its text and continues where it stopped (`PROSE_CONTINUATION_HINT`). Recovery
  runs at most twice per run and never in two consecutive rounds
  (`canRecoverOutput`, `lastOutputRecoveryRound`). `OutputLimitError.cutOff`
  carries the partial calls. Tests: `output-recovery.test.mjs`; the older pins in
  `output-budget.test.mjs` count the extra recovery request.
- **Black appearance.** Settings > Appearance offers Black (`data-theme="black"`:
  true black background, neutral greys, the same accent). Electron check:
  `scripts/ui-black-theme.mjs`.
- **Light wallpaper.** The light appearance (and System on a light OS) paints the
  RTX Spark key-visual backdrop, without the laptop, behind half-transparent
  layout panes: `--sp-wallpaper`, `--sp-pane`, `--sp-pane-side` and `--sp-panel`
  in `app/interface.css`. The dark themes set the same tokens to their old solid
  colours, so they look exactly as before. No `backdrop-filter`: the plate is
  already soft, and a large blur would cost GPU time on every scroll. The asset
  (3840x2160 webp, 108 KB) is made from the 16k key visual by
  `scripts/make-light-wallpaper.mjs`, which is byte-for-byte reproducible.
  Electron check: `scripts/ui-light-wallpaper.mjs`.
- **Smooth long chats.** Scrolling a long chat jerked every 2 s, typing lagged and
  streaming saturated the main thread: every render of the page re-parsed and
  re-highlighted every reply (react-markdown builds a processor per call), about
  0.35-0.42 s for 40 long turns, and the page rendered on the 2 s conversation
  poll, each keystroke, each token and the run clock. Now each turn is a memoised
  `ChatTurn` with stable props (app/page.tsx), replies render again only when
  their text changes (app/TurnResponses.tsx, lib/markdownRender.ts: one
  highlight.js set-up, an LRU cache of finished replies, the live reply
  throttled to 80-250 ms), the reducer shares unchanged turns and keeps ids on
  poll and recovery (`reconcileTurns`), and polls keep the previous value when
  the data is equal (`keepIfEqual`). Following the newest line moved to
  app/useStickToBottom.ts: a ResizeObserver instead of a per-render effect, and
  only the reader's own input (wheel, keys, touch, scrollbar) lets go; no
  `scroll-behavior: smooth` on the stream. Measured with
  `scripts/ui-scroll-perf.mjs` on a 40-turn chat: long frames over 50 ms went
  from 7 per 11 s of scrolling, 40 per 30 keystrokes and 52 per stream to none;
  a keystroke's event time from 376 ms to 32 ms. Behaviour check:
  `scripts/ui-stick-to-bottom.mjs`. Keep new per-turn props stable (a new
  object or inline arrow per render silently brings the old cost back).

**1.0.6 (2026-09-23, evening) adds per-bot toolsets, a Diagnostics tab and the
schedule failure policy.** `BotProfile.tools` is an allow-list edited by group
(`TOOL_GROUPS` in `lib/toolMetadata.ts`); `availableTools(bot)` filters the catalog,
`executeTool` enforces it, and `requiredInputReserve`/`prepareMessages` take the bot so the
budget matches the request. `lib/diagnostics.ts` + `/api/diagnostics` + `DiagnosticsSettings`
give a scrubbed, copyable report (version inlined via `next.config.ts` env). Recurring
schedules pause after `SCHEDULE_FAILURE_LIMIT` (3) undelivered runs, `needs_review` counts as
delivered, `consecutive_failures` is a new column; scheduled runs get
`scheduledRunInstruction()` and skip `learnFromRun`. Tests: `bot-tools`, `diagnostics`,
`scheduled-unattended`; the older scheduler tests were updated to the new policy.

**1.0.5 is published (2026-09-23).** Tag `v1.0.5` identifies source commit
`d9c4ffc` on `main`, merged from `refactor/architecture-hardening` (25 commits: the
loop decomposition, Jev phases A to C, bot scheduling, the handoff view, the bundled
team). Release build `54kBooDFvoTtMjimUDx3v`; payload audits 17,434 x64 and 17,433
ARM64 files; NSIS extraction verified; 592/592 tests. Checksums and limits are in
[RELEASE-1.0.5.md](RELEASE-1.0.5.md). Installers were uploaded to the generic package
registry `sparkai/1.0.5` and linked from the GitLab release by
`scripts/publish-gitlab-release.mjs`. Everything below this paragraph about 1.0.4 is
historical.


**ARM64 installer follow-up (2026-09-22):** the published 1.0.4 ARM64 installer
can omit the application EXE and eight DLLs because its NSIS decoder does not
support the archive's automatic ARM64 compression filter. A native ARM64
installation reproduced this despite matching the published SHA-256. Local
recovery and a packaging correction are described in
[the installer incident](ARM64-INSTALLER-FIX-2026-09-22.md). The repaired package
passed native ARM64 smoke checks; the original GitLab installer remains affected.
The extraction correction needs a new release; existing tags/assets are unchanged.

**1.0.4 is published.** All combined fixes were merged and pushed to `main`.
Tag `v1.0.4` identifies source commit
`e25d87af11c51e28c6ad29927d4e5df81db819e7`. Later documentation commits do not
change its installer payloads. Dated validation documents describe their original
tests; earlier local-only/no-publication wording is historical.

- `package.json` and `package-lock.json` now specify **1.0.4**.
- Final combined regression suite: **511/511 passed on native Windows x64**.
- TypeScript and the isolated `.next-contextfix` production build/bundle passed.
  That local build is `jlA-N5-zcqz5S4A9DDY7q`; the release build is separate.
- Source/version commit **`e4b90a1`** passed the private-data/source audit across
  378 indexed files. The fresh `.next-release` build/bundle passed with build ID
  **`Bw4sCuOL3rVrlhGV3Cv-i`**. Final packaged payload audits passed for
  **17,438 x64 files** and **17,437 ARM64 files**, including exact manifest
  hashes and architecture-matching native dependencies from locked archives.
- The actual `Start-Local-Fix.cmd` chain passed, including visible startup and
  recovery of the same hidden main window on a second launch.
- The final packaged **x64 1.0.4** application passed outside the checkout
  with an empty profile: protected HTTP, encrypted Google storage, accounts
  API, native PDF rendering, DOCX/text imports and isolated mock chat.
- Both NSIS installers passed 7-Zip integrity checks. Both installers, both
  manifests and `SHA256SUMS.txt` were uploaded, downloaded again and matched
  their local SHA-256 hashes. The GitLab release API confirmed all five links
  and the expected tag commit. See [release notes and hashes](RELEASE-1.0.4.md).
- Download [release 1.0.4](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4):
  [Windows x64 installer](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4/downloads/RTX-Spark-AI-1.0.4-windows-x64-setup.exe)
  or [Windows ARM64 installer](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4/downloads/RTX-Spark-AI-1.0.4-windows-arm64-setup.exe).
  Initial publication did not verify native ARM64 installation; the incident
  above records the later reproduced extraction failure and local recovery.
  Do not reuse earlier rc.1 installers or hashes for this release.

Repository: [istanek/sparkai](https://gitlab-master.nvidia.com/istanek/sparkai).
The published `main` includes `fix/mia-vision-preflight` and the earlier
`fix/handoff-continuation` work. Local worktree folder names are not required
on the destination. Useful checkpoints:

| Checkpoint | Meaning |
| --- | --- |
| `319e182` | Previously published 1.0.3 baseline and publication documentation. |
| `7799aa3`, `8f7b94c` | Task oversight, HTTP/execution hardening and the earlier 1.0.4-rc.1 candidate. |
| `d59091f`, `e003e67`, `75f53d6` | Image capability checks, handoff preflight and corrected image captions. |
| `e5f82fa`, `ef08154`, `0580cce`, `43540fe` | Verified projector preparation, settings integration and actual Qwen vision validation. |
| `62fa25a`, merged by `0a4048a` | Gmail coverage/time windows, bounded work and collapsed activity. |
| `5929471` | Windows launcher visibility and second-instance recovery. |
| `e4b90a1` | Version 1.0.4, Mia's optional-memory fix and persistent focus on the explicitly handed-off image. |
| `e25d87a` / `v1.0.4` | Published merge and immutable source for both verified installers. |

On arrival run `git status --short --branch`, `git log -12 --oneline` and
`git tag --list 'v1.0.4*'`. Check the actual package version and release record.
Pulling source does not update an installed desktop executable or stale build.

## Combined behavior to preserve

### Persistent tasks, handoffs and recovery

The candidate adds persistent tasks above individual runs. Explicit **Continue**
creates another attempt under the same task, approved owner and shared request
allowance. A new ordinary request starts a new task. A delegated worker shares
its parent's allowance but cannot complete the parent merely by returning.

The default shared allowance is 80 model requests, including counted transport
retries, consultations and auxiliary inference. Unknown token usage stays
unknown. This is request accounting, not currency accounting or a guarantee
about provider-internal search cost. **Tool rounds per attempt = Auto (0)**
derives up to 40 action rounds from remaining task capacity; positive saved
limits remain explicit limits. The last shared request is reserved for a useful
closing answer. Continue never resets that allowance.

Approved handoffs carry objective, artifacts, evidence, state, obstacles and a
next step. A narrow guard repairs a repeated request for already granted transfer
approval once. Approvals bind the actual attempt, bot, destination and relevant
configuration/file state; a stale hash or changed target invalidates them.
Restart does not automatically replay a previously approved external action.

Criteria become immutable after action starts. Verification is bound to current
files and criteria, and later file changes invalidate it. Supported created
artifacts receive independent checks even when the model omitted a contract.
Parsing, existence or a successful page load do not prove all requested behavior.
Repeated inspection without new evidence receives a bounded correction and can
end as `needs_review`, preserving the unfinished task.

Read [implementation and omissions](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md),
[architecture decisions](ARCHITECTURE-REVIEW-DECISIONS.md) and
[live candidate evidence](LIVE-VALIDATION-2026-09-22.md). The broader
[orchestrator proposal](SPARK-ORCHESTRATOR-PROPOSAL.md) includes future ideas;
do not treat the entire proposal as implemented functionality.

### Google Workspace, Gmail and activity

**Settings > Accounts and MCP** combines one native Desktop OAuth Google account
with existing MCP servers. Credentials use the desktop's OS-encrypted storage.
Services and per-bot Gmail/Drive/Calendar read grants are separate: sign-in does
not grant access automatically. Account refresh preserves unsaved grant edits.

Gmail search and thread reads now have a `gmail_read_messages` batch companion
for 1–10 selected messages, at most 3,000 characters each. Context projection
preserves message/thread IDs, source links, categories, cursor state and coverage.
Exact windows accept RFC3339 `time_min`/`time_max` with a time zone and are
converted to Gmail whole-second boundaries in code. Conflicting date operators
and fractional-second boundaries are rejected instead of silently shifting time.

Progress tracking compares actual source identities/content. A changed query or
archive handle alone does not make repeated mail new evidence. New bodies, later
pages and changed content remain progress. One collapsed **Run activity** per
user turn retains reasoning and intermediate updates; final responses, handoff
cards and historical artifacts remain accessible with their original bot identity.

Account provenance follows history, handoffs and recall; workers receive the
intersection of applicable grants. Google-derived content bypasses auxiliary
Jev/reducers and automatic personal learning, with metadata-only journals. The
selected chat provider still receives retrieved content: selecting a cloud model
does not become local inference through this integration. Sending, draft creation,
Google writes, attachment downloads and Drive PDF/DOCX/Sheets/Slides content
reading remain outside scope.

See [Google setup](GOOGLE-WORKSPACE.md) and
[the newer Gmail/activity behavior](MAIL-AND-ACTIVITY-FIX-2026-09-22.md). The
setup document's original tool list predates the batch message reader.

### Qwen and local image components

The first image transfer failed because the active llama.cpp server had no
matching projector loaded and reported vision disabled. A model-family name
does not establish the capabilities of the running server.

New managed GGUF downloads include an unambiguous matching projector from the
same pinned Hugging Face revision. Existing managed snapshots expose **Prepare
image support**, downloading only a missing component. Selection validates
revision, model family, paths, size and checksum. Ambiguous pairing, corrupted
components and unsafe metadata fail clearly. Imported weights without verified
source metadata require explicit manual configuration.

Preparation does not reload the model. **Image component ready** means a verified
file is saved; **Load/Reload** starts it with `--mmproj`; **Images enabled** requires
live server confirmation. Preparation is unavailable during agent work/model
transitions. The initial download needs internet; subsequent supported image
inference is local. A text-only architecture cannot gain vision from a projector.

Image-bearing requests reject explicit unsupported capability before dispatch.
Handoffs check it before approval and again before transfer; images are retained
instead of silently dropped or routed to another provider. Unknown metadata
remains unknown. Image captions now sit below the preview and wrap within its
width rather than inheriting the narrow run-step icon column.

For an existing supported Qwen: **Settings > Local models > Installed > Details >
Prepare image support**, then **Reload** on the running card and confirm
**Images on** (**Images enabled** in Details). See
[compatibility and actual validation](MODEL-COMPATIBILITY.md).

### Mia's later context failure

The later report had a different cause: Mia read the intended picture, then
opened four unrelated workspace renders in a single tool group. Preparation of
the next request failed locally because historical memory always demanded 1,700
tokens even when current input could fit without that optional summary.

Historical memory now yields to mandatory input and up to 1,024 useful response
tokens, respecting smaller configured ceilings. Complete call/result groups,
current user input and image pixels remain intact. Memory can shrink to zero;
truly oversized mandatory input still fails accurately. The generic image-token
estimate was not lowered to conceal the problem.

Completed handoffs preserve explicitly named image references separately from
other artifacts. A small instruction is reconstructed for each request from the
current attempt or explicit Continue chain, surviving context compaction. It
directs the model to the supplied reference and implementation rather than an
unrelated render survey. Legacy packets and explicit multi-image comparisons
remain supported. Reference focus does not cross a new task, workspace or
delegated child, and does not grant permission or guarantee model compliance.

Original saved history is unchanged. The four extra images remain historical
evidence in the failed run. **Continue task** uses the existing ownership,
criteria and remaining allowance on the new build. Completion of the exact
reported website task has not been established. See
[Mia's root cause, replay and limits](MIA-CONTEXT-FIX-2026-09-22.md).

### Desktop and execution boundaries

The local launcher previously started Electron with a hidden native window.
The requested GUI now opens visibly; a second launch restores and focuses its
main window, including a hidden or minimized one. Hidden verification windows
are excluded. Testing used the actual `.cmd` chain, not only direct Electron.
See [launcher validation](LOCAL-LAUNCHER-FIX-2026-09-22.md).

Production pages/APIs require the desktop session and exact loopback Host/Origin.
`next dev` has explicit local browser behavior; an unauthenticated production
browser is intentionally not equivalent to the desktop client. UI tests must use
session helpers instead of disabling authentication. See [HTTP perimeter](HTTP-PERIMETER.md).

Windows commands use Job Objects to end ordinary descendants at completion,
Stop, timeout or owner loss. Missing termination proof preserves uncertainty and
the operation's workspace lock. This is process lifetime management, not an OS
sandbox. Do not clear uncertain operations to unblock work or infer termination
from one vanished PID. See [command lifetime](COMMAND-LIFETIME.md).

## Continue on another computer

### Clone, dependencies and development

1. Clone the existing GitLab repository outside the installed app, fetch its
   published branch/tag, inspect status and release notes, then use a dedicated
   follow-up branch. Preserve destination changes rather than resetting blindly.
2. Install architecture-matching Node.js **22.13+** and npm; Node 24 LTS was used
   here. Install Git. Run `npm ci`; do not copy `node_modules`, Electron binaries
   or `.next*` output between machines/architectures. The lockfile is authoritative.
3. Read this guide, README, [testing](TESTING.md) and [releasing](RELEASING.md).
   Ignored local `AGENTS.md`/`HANDOFF.md` files are not portable prerequisites;
   honor actual destination project instructions.
4. Run isolated mock checks first. Configure accounts/models on the destination
   before optional live tests. A copied model name does not install its weights.

From the repository root in PowerShell:

```powershell
npm ci
npm test
npm run typecheck
npm run dev -- --port 3210
```

For a new checkout, first run `git clone https://gitlab-master.nvidia.com/istanek/sparkai.git`
and `cd sparkai`. For an existing checkout, fetch `origin` with tags, preserve any
local changes, and update `main` with `git pull --ff-only`. Create a separate work
branch before subsequent feature changes. The immutable `v1.0.4` tag reproduces
the installer source; current `main` also includes final publication documentation.

Use 3210 or an available loopback port; 3000 belonged to another application on
the original host. Browser development lacks the desktop credential bridge used
for Google setup. For a normal source desktop build use `npm run build`, then
`npx electron .`.

The current local-fix launcher expects a separate output directory:

```powershell
$env:SPARK_BUILD_DIR = '.next-preview'
npm run build
Remove-Item Env:SPARK_BUILD_DIR
node scripts/start-local-fix.mjs --check
.\Start-Local-Fix.cmd
```

Paths are relative to the checkout. `--check` establishes that the build and
Electron files exist; actual visibility is a separate native check. Older notes
describe the superseded `.next-mailfix` directory. Do not rebuild output serving
a running app. Close installed Spark before the local launcher, or the existing
single-instance lock can focus the older app. Source/local launches reuse the
Spark user profile unless `SPARK_CHAT_PROFILE` selects a different one.

For tests use a new private temporary `SPARK_CHAT_PROFILE`, preferably through
the checked-in scripts, and remove environment overrides afterward. Never stop
the user's model or another app for test cleanup. UI scripts optionally accept
`SPARK_PLAYWRIGHT_MODULE` pointing to the destination's own Playwright `index.mjs`.

### Accounts, model files and settings

Installers include the app runtime; Node.js is unnecessary just to run the
packaged app. Choose x64 for Intel/AMD Windows, ARM64 for Windows on ARM; x64 is
not 32-bit x86. Personal history, credentials, external skills and model weights
are not distributed with the application.

Re-enter provider credentials in Settings. Google requires the desired APIs
enabled, a Desktop OAuth client, browser consent, selected services and saved
per-bot access. OS-encrypted tokens are tied to their original user/machine
environment; a copied credential file is not a portable login. Reconnect on the
destination rather than committing credentials or assuming decryption will work.

**Bots & tasks transfer** carries configuration, icons and teammate mappings,
not chats, memory, credentials, weights, workspace files or skills. Imported
tasks start paused and need valid model/folder/account mappings. Re-save
account-dependent schedules after reconnecting. Schedules require the app and
computer awake; there is no OS wake service or always-on cloud worker.

Local vision needs a compatible native runtime and managed model/projector pair,
or an explicitly configured compatible server. CUDA requires a suitable NVIDIA
environment. Recheck memory, offloading, backend and context on the destination.
The verified 27B Qwen weights are approximately 16.46 GB; its F16 projector is
927,607,488 bytes. File sizes are not RAM/VRAM requirements or speed guarantees.
Copying only a GGUF does not preserve its managed snapshot provenance. Unknown
hardware estimates remain unknown, and a smaller model may be appropriate.

## Verified behavior and open work

| Evidence | Established result | Limit |
| --- | --- | --- |
| Final source regressions | 511/511 PASS on native Windows x64; TypeScript and production builds passed. | Mock/regression checks do not guarantee every model task succeeds. |
| Packaged x64 1.0.4 | Fresh profile outside checkout; protected HTTP, native Google vault, PDF, DOCX/text and mock chat PASS. UI capture inspected. | No live paid inference or interactive installer wizard test. |
| Both release architectures | Exact payload manifests, ten matching native libraries each, locked canvas/sharp bytes and NSIS integrity PASS. | ARM64 execution is structural-only; reviewed shared x86 NSIS helper is not a loaded ARM64 library. |
| Published release assets | All five uploads downloaded and SHA-256 matched; tag and release links verified. | User accounts, profiles and models are not transferred by installing. |
| Local projector preparation | Exact pinned 927,607,488-byte F16 component verified; repeating preparation transferred zero bytes; weights reused. | One specific model/runtime pairing. |
| Actual local vision | Qwen3.8-27B-UD-Q4_K_M with llama.cpp `b11065-ce8caa6e6` reported vision and identified a red circle and white digit 7. | Simple synthetic image, not broad comprehension or a website task. |
| Reported Mia state replay | Original failure reproduced from a read-only copy; corrected 32,768-token preparation had 1,019 output tokens and the intended reference. | Preparation succeeds; exact website completion unverified. |
| Four-image provider diagnostic | Local provider accepted input and reported 9,915 input tokens. | It returned tool markup as prose; no tool ran and visual-analysis success was not established. |
| Actual latest local launcher | `.next-contextfix` starts a visible native window; second launch restores the same hidden window. | Source/local build, not final installer payload. |
| Genuine Gmail task | Correct 11/11 messages plus four bodies, 31 seconds, three model requests/two tools, no search loop. | Final prose omitted source URLs, failing its strict citation assertion. An earlier live run included a source. |
| Genuine Gmail paging | Production tool returned 5 + 5 + 1 messages with actual cursors and 11 unique matching IDs. | Direct tool paging; not proof the model independently paged. |
| Earlier packaged x64 rc.1 task | Local Qwen created a program passing eight original assertions; native HTTP, verifier and Job Object tests passed. | Historical model task; separate 1.0.4 packaged smoke is recorded above. |

Detailed evidence lives in the dated documents linked above. Raw `tests/.tmp`
proofs are ignored and are not clean-clone prerequisites. Do not commit private
proof data to make a different machine resemble the original test environment.

Follow-up priorities and known limits:

1. Retest Mia end to end: explicit reference, approved transfer, actual website
   changes, functional checks, and Continue after a controlled failure. Verify
   that unrelated render inspection does not replace implementation.
2. The earlier damaged music visualizer still failed actual recovery tests.
   The guard now stops honestly as `needs_review`; successful smaller coding
   tasks do not erase that result.
3. Gmail citations remain model-dependent. Keep correct retrieval and coverage
   separate from final-prose quality; missing required URLs are not a pass.
4. Native Windows ARM64 execution, native ARM64 command lifetime and interactive
   install/uninstall over a real existing profile need matching-host/user tests.
   ARM packaging and PE/dependency inspection do not prove native execution.
5. No new paid image-generation test, physical native image-paste test or macOS
   binary is established here. The earlier native clipboard test was skipped
   because no image was present; synthetic upload coverage is separate. Windows
   packages remain unsigned test distributions.
6. Universal semantic completion, a write-capable specialist DAG, currency/rate
   accounting and general reconciliation of uncertain operations are not
   implemented. Read the implementation limits before extending the proposal.

## Release and maintenance workflow

The current release work is authorized; finish it against the reviewed combined
source. Read [RELEASING.md](RELEASING.md), keep package/lock versions synchronized,
merge tested changes into `main`, and preserve other work and immutable old tags.

```powershell
npm test
npm run typecheck
node scripts/audit-source.mjs
npm run dist -- --arch=x64
npm run dist -- --arch=arm64
```

The release script builds `.next-release`, bundles standalone output, stages a
runtime allowlist, verifies architecture-matching locked dependency integrity,
audits private data/credentials and writes installers, payload manifests and
`SHA256SUMS.txt` under `dist`. Do not ship raw Next output or a developer profile.
`--skip-build` is only for packaging retries with unchanged source. Never label
old compiled output as validation of new source.

During this release, Windows blocked electron-builder's final NSIS cache rename.
The downloaded archive and all 22 extracted files were compared byte-for-byte
with an existing valid cache before completing its directory and metadata.
Repackaging reused only this release's unchanged, audited source/stage. No
dependency integrity or payload checks were disabled. A stale `extracting`
marker is not sufficient evidence of a valid cache; verify files before reuse.

Run `scripts/audit-release-architecture.mjs` and packaged x64 smoke from a copy
outside the checkout with an empty isolated profile. Exercise native PDF/image
dependencies, imports, fixture chat and credential bridge; distinguish fixtures
from actual inference. Record native versus structural architecture checks.
Upload installers/manifests/checksums through existing GitLab release storage,
then download the published bytes again and compare hashes. Installers do not
belong in Git history. Only successful publication permits release links/status
to be marked available. CI jobs are manual and need provisioned runners; macOS
packages must be built and tested on a Mac.

## Current code map and debugging

| Area | Starting points |
| --- | --- |
| Desktop, profile, session and launch | `electron/main.js`, `electron/http-session.js`, `scripts/start-local-fix.mjs`, `Start-Local-Fix.cmd` |
| Chat activity, settings and receipts | `app/page.tsx`, `lib/chatView.ts` (per-conversation view reducer), `lib/chatTurns.ts` (turn mapping), `app/RunReceiptView.tsx`, `app/TaskOversight.tsx`, `app/StageAttachments.tsx` |
| Runs, context and providers | `lib/llm.ts` (loop skeleton), `lib/runLoopState.ts`, `lib/runLoopTurn.ts`, `lib/runLoopDispatch.ts`, `lib/runLoopHandoff.ts`, `lib/runLoopCompletion.ts`, `lib/runs.ts`, `lib/context.ts`, `lib/outputBudget.ts`, `lib/modelContext.ts`, `lib/provider.ts`, `lib/toolTypes.ts`, `lib/llamaToolSchema.ts` |
| Persistent tasks and recovery | `lib/taskSchema.ts`, `lib/taskCoordinator.ts`, `lib/taskUsageContext.ts`, `lib/runBudget.ts`, `lib/runProgress.ts`, `lib/runRecovery.ts` |
| Handoffs and specialists | `lib/handoffContext.ts`, `lib/handoffReference.ts`, `lib/handoffContinuation.ts`, `lib/botRouting.ts`, `lib/delegation.ts` |
| Checks, approvals and uncertain actions | `lib/artifactVerification.ts`, `lib/verification.ts`, `lib/toolApprovals.ts`, `lib/commandSafety.ts`, `lib/toolOperations.ts`, `lib/execution.ts` |
| Google and mail projection | `lib/googleWorkspace.ts`, `lib/googleCredentialStore.ts`, `lib/googleWorkspaceTools.ts`, `lib/googleWorkspacePolicy.ts`, `lib/googleObservation.ts`, `app/AccountsSettings.tsx` |
| Local models and image preparation | `lib/modelLibrary.ts`, `lib/modelVision.ts`, `lib/modelFiles.ts`, `lib/localModels.ts`, `lib/offlineModels.ts`, `lib/imageInput.ts`, `lib/imageEvidence.ts`, `app/LocalModels.tsx` |
| Settings > Local models page | `app/LocalModelsPage.tsx` (views, facts), `app/RunningModelCard.tsx`, `app/InstalledModels.tsx`, `app/ModelLibrary.tsx` (Get models, review, Advanced), `app/ServerContextWindow.tsx` (immediate save via `app/api/local-models/window/route.ts`, which also reads the facts and whether the local connection exists), `app/api/local-models/speed/route.ts` (the running model's Diagnostics speed medians at the Reasoning level its next run starts at, else across its runs, saying which), `app/localModels.css` |
| HTTP and Windows commands | `proxy.ts`, `lib/httpPerimeter.ts`, `lib/windowsJob.ts`, `lib/workspace.ts`, `lib/powershellChains.ts`, `lib/backgroundCommands.ts`, `electron/html-verifier.js` |
| Durable history and memory | `lib/db.ts`, `lib/agentMemory.ts`, `lib/observations.ts`, `lib/historicalArguments.ts` |
| Diagnostics | `lib/log.ts` (JSON lines under `<profile>/logs/`), `scripts/llama-grammar-check.mjs`, `scripts/jev-judgments-report.mjs` (stored Jev decisions, read-only, for threshold labelling) |
| Packaging/audits | `scripts/release.mjs`, `scripts/bundle.mjs`, `scripts/release-audit.mjs`, `scripts/audit-release-architecture.mjs`, `scripts/audit-source.mjs` |

For a new failure capture exact source/package version, bot/model, endpoint,
actual loaded context and image capability, sanitized run export, last tool
group and terminal error. Distinguish local preparation, provider rejection,
output truncation, failed verification and shared task exhaustion. Cumulative
prompt usage is not the last request's context. A receipt's last successful
context estimate can precede the request that failed to prepare. Do not infer
GPU exhaustion or an architecture mismatch from a generic failure label.

Useful isolated scripts include `ui-local-models-page.mjs` (every Local models
view, light/dark at 1440 and 1024 wide, the running card in each server state,
focus rings and focus after view switches, 720×520 and 380 wide), `ui-settings-footer.mjs`
(every Settings section at 1024×600, 1280×680 and 1440×900 in light and dark, plus
1024×800, 800×600 and 720×520: the footer stays in view and takes the click, the
section list scrolls inside the card; `SPARK_SETTINGS_BASELINE` pointing at an
earlier build's `geometry.json` also checks that nothing else moved), `ui-model-images.mjs`, `ui-run-activity.mjs`,
`ui-local-launcher.mjs`, `ui-http-perimeter.mjs` and `ui-packaged.mjs`. Read their
inputs before running. Live model/mail scripts are opt-in and require configured
services; do not copy private credentials or proof data into test fixtures.

Engineering contracts:

- Runs are server-owned; tab changes or UI disconnection do not stop them.
  Explicit Stop remains scoped to its run and owned processes.
- Bots have their own chats, models, notes and journals; SOUL/USER, workspaces
  and user permissions remain shared. Bots are not OS sandboxes.
- Confirmed handoffs recheck recipient/model/grants. Decline keeps the current
  bot and suppresses repeated takeover prompts. Workers remain bounded,
  read-only and nonrecursive.
- Preserve evidence, complete call/result pairs, provenance, current file hashes
  and truthful error/truncation/unknown states. Never execute incomplete tool
  arguments or write an archived placeholder as source code.
- Keep credentials, config secrets, chat databases, personal notes, workspace
  files and model weights out of source and payloads. Audit the intended index.
  Regressions use temporary storage and local mocks.
- Capture only the test app via `webContents.capturePage`, never the user's
  desktop. Do not replace the clipboard or terminate foreign processes for tests.
- Stage intended files only. Preserve concurrent work and old release history.
  Passing tests do not guarantee that every model completes a creative task.
- TypeSafe/Jev remains optional semantic evidence, never authorization. For an
  integration change, read the installed `typesafe-ai/SKILL.md` and relevant
  vendor docs. Keep measurements, arithmetic and deterministic policy in code.
- The separate retail demo checkout remains reference material, not this app's
  source. Work here does not require modifying it.

## Historical implementation and validation archive

The following record is retained for provenance. It describes earlier stages,
versions, authorization and test counts, not the current release state or the
instructions for continuing work. Use the current guide above first.

<details>
<summary>Earlier handoff snapshots, before final 1.0.4 publication work</summary>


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
| Tool execution and approvals | `lib/tools.ts`, `lib/execution.ts`, `lib/toolApprovals.ts`, `lib/workspace.ts`, `lib/agentScheduling.ts` (a bot's own schedules, user-confirmed) |
| SQLite, identity and memory | `lib/db.ts`, `lib/agentMemory.ts`, `lib/learning.ts` |
| Bots, workers, scheduler and task review | `lib/bots.ts`, `lib/delegation.ts`, `lib/scheduledTasks.ts`, `lib/cronSchedule.ts`, `lib/taskReview.ts` |
| Bot/task transfer and icons | `lib/botTransfer.ts`, `lib/botTransferValidation.ts`, `lib/botIconGeneration.ts`, `lib/botImage.ts` |
| Jev and result presentation | `lib/typesafe.ts`, `lib/reviewEvidence.ts`, `lib/reviewPresentation.ts`, `app/RunReceiptView.tsx` |
| Model catalogs, local files and server setup | `lib/modelLibrary.ts`, `lib/offlineModels.ts`, `lib/localModels.ts`, `lib/nativeRuntime.ts`, `lib/ollamaDiscovery.ts` |
| Skills/MCP and managed development tools | `lib/skills.ts`, `lib/skillCompatibility.ts`, `lib/skillInstall.ts`, `lib/mcpRuntime.ts`, `lib/mcpSetup.ts`, `lib/developmentRuntime.ts` |
| Google accounts and read tools | `app/AccountsSettings.tsx`, `app/api/accounts/route.ts`, `lib/googleWorkspace.ts`, `lib/googleCredentialStore.ts`, `lib/googleWorkspaceTools.ts`, `lib/googleWorkspacePolicy.ts` |
| Dictation and the speech runtime | `lib/speechRuntime.ts` (which build, which model), `lib/speechInstall.ts` (download and verify into the profile), `lib/transcribe.ts` (run whisper-cli), `app/recordAudio.ts` + `public/dictation-worklet.js` (the microphone), `app/Dictation.tsx`, `app/SpeechSettings.tsx` |
| Reading an answer aloud | `lib/speak.ts` (the provider: Windows' synthesiser, or a program with `{text_path}`/`{output_path}`/`{voice}`), `app/SpeakButton.tsx`, `app/api/speech/speak/route.ts`; the silence detector that ends a recording is `lib/endpointing.ts` |
| What the app's own window may ask the OS for | `electron/app-permissions.js` (clipboard write and audio, nothing else), applied by `electron/http-session.js` and `scripts/ui-shell.cjs` |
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
- Since `feature/keys-at-rest` the desktop app keeps saved keys in the profile's
  `config.secrets.json` (safeStorage/DPAPI, `lib/secretStore.ts`), not in
  `config.env`, which keeps a `saved-encrypted:NAME` marker per key so that
  1.0.6 or a start that cannot open the store copies the marker instead of
  blanking (deleting) the key; the first start moves plain ones there. It
  decrypts for any process of the same OS user: treat it like `config.env`,
  never print or commit it. Its key is the profile's `Local State`: never delete
  that file in a real profile. 1.0.6 and older cannot read it. A save that
  cannot read the store is refused; one whose encryption fails keeps the
  stored keys' markers and writes only new or changed keys in plain text. To
  remove a key by hand write `NAME=`; a deleted line brings the key back.
  The Local models window, which saves on its own, writes no key at all (only
  a key the single-endpoint form moves into a connection), so it never blanks a
  marker and still saves while another program holds the store.
  `scripts/ui-keys-at-rest.mjs` checks it. The opt-in live scripts
  `scripts/jev-eval.mjs` and `scripts/ui-real-services.mjs` do not open the
  store: they take a marked key from the environment (`TYPESAFE_API_KEY`,
  `LLM_<ID>_KEY`) and stop, naming the variable, when it is missing.
- Since `feature/agent-browser` (merged 2026-10-02) the desktop app gives the
  agent a `browser` tool ([BROWSER.md](BROWSER.md)): offscreen sessions on
  in-memory partitions in main, without the app's session header, cookies
  or keys, and starting no process of its own. Not verified: whether
  Chromium's renderer processes inherit the main process environment, which
  holds the decrypted keys after start (only a renderer exploit could read
  it; page scripts cannot). Ask mode asks before a
  request with an external effect leaves; Auto mode sends it and the result
  lists it. Its schema costs about 478 estimated tokens per request where the
  bridge exists, which on a 16k window means more compaction (BROWSER.md, "What
  it costs on small windows"); the local window floor leaves it out. Node
  tests, `npm run dev` and the replay offer no browser unless a stand-in
  bridge is preloaded. `scripts/ui-agent-browser.mjs`, `ui-browser.mjs` and
  `ui-http-perimeter.mjs` refuse to run beside a developer `.env.local`; run
  them from a tree without one (`git archive` into `tests/.tmp/<name>`, with
  that tree's own `.next-check/standalone` and `node_modules/electron/dist`
  copied in, since they launch `<root>/node_modules/electron/dist/electron.exe`).
  The others do not refuse, and quietly run against the author's endpoints and
  model folder instead, so the whole suite belongs in that copy. `node_modules`
  can be a directory junction, but build `.next-check` in the real tree first:
  Turbopack rejects a junction that leaves the project root. Run each script
  with `--experimental-strip-types --import ./tests/register.mjs`, as
  `scripts/test.mjs` does; without the loader `lib/db.ts` will not import.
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

</details>
