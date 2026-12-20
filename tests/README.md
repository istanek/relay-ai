# tests/

The test suite of Relay AI: `node:test` files named `<area>.test.mjs`, the support modules and fixtures they share,
and a few drivers that are run by hand. The tests import the application's TypeScript sources directly; nothing is
built first and no application window is opened.

## Running the suite

`npm test` runs [../scripts/test.mjs](../scripts/test.mjs). The runner lists this folder (not its subfolders), keeps
the names that end in `.test.mjs` and passes them to one
`node --experimental-strip-types --import ./tests/register.mjs --test` process, which runs each file in a process of
its own.

| Command | What runs |
|---|---|
| `npm test` | Every test file, four at a time; `SPARK_TEST_CONCURRENCY` sets another number |
| `npm test harness verification` | The files whose name contains either word (case does not matter); no match prints the available files and exits 1 |
| `npm test -- --name "<text>"` | The tests whose name matches, across the chosen files (`--test-name-pattern`) |
| `npm test -- --serial` | One file at a time, for a failure that only shows in parallel |
| `npm test -- --electron-node` | The same files on the Node inside Electron (`ELECTRON_RUN_AS_NODE=1`), the runtime the installed app's server uses |

The runner sets four variables unless they are already set: `SPARK_CHAT_DB=:memory:` (no test writes into
`data/spark-chat.db`), `SPARK_DEFAULT_TEAM=presets` (the neutral preset bots instead of the bundled team),
`SPARK_MCP_HIDDEN=*` (no built-in MCP servers in the fixtures' profile) and `SPARK_TEST_NODE` (the path of the Node
that started the runner, for tests that run project commands). To run one file without the runner, set the first
three yourself:

    SPARK_MCP_HIDDEN='*' SPARK_DEFAULT_TEAM=presets SPARK_CHAT_DB=:memory: \
      node --experimental-strip-types --import ./tests/register.mjs --test tests/<file>.test.mjs

The CI workflow `.github/workflows/verify.yml` runs `npm test`, or the same `node --test` command split into four
shards on Windows ARM. Type check, lint and the mock benchmark are separate commands
([../docs/DEVELOPMENT.md](../docs/DEVELOPMENT.md)).

## Support files

| File | What it provides |
|---|---|
| `helpers.mjs` | The shared helpers, listed below |
| `register.mjs`, `resolve.mjs` | The module loader. `register.mjs` installs `resolve.mjs`, which maps the `@/` alias to the repository root and retries a relative import that was not found with `.ts` appended, so the sources' extensionless imports load without a build |
| `fakeBrowser.mjs` | `installFakeBrowser`: a stand-in for the main process's browser bridge that follows the same request rules through the real code of `electron/browser-page.js` and `electron/browser-policy.js`; `el` builds a page element |
| `ggufFixture.mjs` | `ggufHeader` and `ggufModel` write minimal GGUF model files; `qwen3next`, `qwen35`, `laguna` and `llama` are metadata layouts of real model families |
| `prefixReplayKit.mjs` | A scripted two-run coding conversation, a provider that plays it, a controllable clock and a rendering of each request as a chat template lays it out; shared by the prompt-prefix tests and `scripts/prefix-replay.mjs` |
| `settings-request.mjs` | `withSettingsRevision`: adds the current settings revision to a fixture's save request |
| `fixtures/` | See below |

Exports of `helpers.mjs`:

- `tempWorkspace()`: a new folder under `tests/.tmp` with a `cleanup()`; it also removes leftover folders older
  than a day.
- `fakeProvider(handler)`: an OpenAI-compatible HTTP server on `127.0.0.1` that records every request body and lets
  the test script each response; `reply(response, { content, calls, thinking })` writes one streamed answer.
- `useProvider(url, extra)`: points the app's configuration at that server through environment variables, with an
  in-memory database, the preset team, and discovery, automatic learning and Jev turned off.
- `jevAnswers(body, values)`: an answer set of the reviewer Jev for one request.
- `buildReviewScenario(modules, scenario, workspace)`: stores a labelled review scenario
  (`fixtures/jev-eval.json`) as a run would have left it.
- `contractInput(old)`: converts a contract written in the earlier fixture format to the current tool input.
- `launchFolder`, `appWindow`, `buildDirectory`, `fixerRuntime`: for the Electron drivers in `scripts/`;
  `buildDirectory` refuses a build that is older than the source, and `fixerRuntime` makes the folder a check
  launches Fixer from.

`fixtures/` holds four kinds of files:

- **Authored cases:** `agent-benchmark.mjs` and `harness-regression.mjs` (the two suites of
  `scripts/agent-benchmark.mjs`), `scenarios/` (the real-model scenario baseline), `jev-eval.json`,
  `jev-front-eval.json`, `jev-quality-*.json` and `coding-intent.json` (labelled cases for Jev and routing).
- **Small real processes a test starts:** the `mcp-*.mjs` servers (with `env-report.mjs`), `scheduler-owner.mjs`,
  `task-process-owner.mjs`, `backup-removal-quit.mjs` and the `verification-termination-*.mjs` trio.
- **Stand-ins shared with the UI checks and drivers:** `fake-voice.mjs`, `chat-templates.mjs`,
  `local-model-runtime.mjs`, `ollama-search-fetch.mjs`, `electron-screen-permission.mjs`, `source-audit-check.cjs`
  and `order-engine/`, a small project with a specification and acceptance tests that a coding run has to repair.
- **`store-era/`:** a frozen copy of the key store (`secretStore.ts`) and the configuration writer
  (`configValues.ts`) as releases 1.1.0 to 2.1.0 shipped them. `keys-at-rest.test.mjs` starts such a release on a
  profile the current build wrote, and compares both files with the `v2.1.0` tag byte for byte, apart from their
  header comments and one import path (skipped when the clone has no such tag). Never edit them.

## Map of the test files

File names are given without `.test.mjs`. Section "Tests" of [../docs/HARNESS.md](../docs/HARNESS.md) lists the
harness files topic by topic; a reviewer of the harness reads the first six rows, starting with the files in bold.

| Area | Files | What they cover |
|---|---|---|
| Harness rules (`lib/harness`) | **`harness-contract`**, **`harness-completion`**, **`harness-context`**, `tool-validation` | The pure rules without a model: the task contract and its checks (stable IDs, frozen requirements, replaced checks), the completion decision case by case, token counting and budgets, tool-argument validation |
| Contract and checks inside a run | `contract-tool-answers`, `acceptance-coverage-verification`, `acceptance-command-syntax`, `run-context-contract`, `browser-acceptance`, `browser-probe-resources` | What the contract tools answer, which checks may prove a requirement, command checks, the browser check vocabulary |
| Completion in the run loop | **`run-loop-completion`**, `stagnation-completion`, `closing-summary`, `run-finish`, `run-finalization`, `run-outcome` | When an answer ends a run, when the harness verifies first, and the final status with its reason |
| Run loop (`lib/agent`) | **`harness`**, `run-loop-dispatch`, `run-loop-state`, `run-loop-trace`, `run-start-*`, `steering`, `durable-commands`, `queued-continuations`, `command-cancellation`, `lifecycle-admission`, `attempt-*`, `run-health`, `run-telemetry`, `run-export` | Whole runs through the fake provider: tool dispatch, Stop, steering, queued messages, admission, health and telemetry, the run export |
| Recovery inside a run | `empty-response-recovery`, `output-recovery`, `output-recovery-roles`, `run-recovery-progress`, `run-recovery-roles`, `progress-correction-delivery`, `provider-rate-limit`, `stream-abort` | Empty and cut-off responses, the progress guard, interrupted streams and rate limits |
| Verification (`lib/review`) | **`verification`**, `verification-*`, `project-checks`, `source-read-verification`, `source-verification`, `html-version-verification`, `task-artifacts`, `artifact-paths`, `completion-resource-freshness` | `verify_task`: check execution, scope, progress, Stop during a check, what invalidates a stored result |
| Research checks | `research-*`, `source-page-quality`, `source-paging`, `source-read-coverage` | Citation and source checks for research answers |
| Reviews and Jev | `final-review-*`, `designated-review-completion`, `consultation-*`, `review-*`, `jev-*`, `decision-model*`, `answer-revision` | Teammate reviews as evidence, the optional reviewer Jev: transport, usage, routing, recovery and presentation; how long each service is waited for and a review inside its run's time limit; the decision model the app runs itself, started by the GPU's memory |
| Coding orchestration (`lib/team`) | **`coding-orchestration`**, the other `coding-*`, `automatic-coding-routing`, `contextual-coding`, `closure-context` | The coordinator, worker and reviewer flow: routing, assignment, handback, budgets, final review |
| Team, delegation, scheduling (`lib/team`) | `bot-building`, `bot-routing*`, `bot-tools`, `bot-transfer-icons`, `default-bots`, `specialist-delegation`, `delegation-budget`, `delegated-*`, `handoff-*`, `task-lifecycle`, `task-routing`, `task-usage`, `team-collaboration`, `autonomy*`, `bots-cron`, `schedule-task-tool`, `scheduled-unattended`, `unlimited-*` | Bots and their tools, delegation and handoff, task routing and usage, scheduled and unattended runs |
| Tools (`lib/tools`) | The other `tool-*`, `workspace*`, `file-changes`, `edit-*`, `repeat-read`, `development-runtime`, `on-demand-tools`, `page-fetch`, `page-read-retry`, `page-renderer`, `search-*`, `x-search`, `image-generation-errors`, `windows-job`, `posix-termination` | File and command tools, the operation journal, background commands, web tools, process containment |
| Approvals | `approvals`, `approvals-auto-mode`, `approvals-browser`, `approval-mode-switch`, `untrusted-approvals` | Ask and Auto mode, what still asks in Auto, approvals after untrusted content |
| Prompt and context (`lib/prompt`) | `context-*`, `compaction`, `prefix-stability`, `prompt-cost`, `prompt-diet`, `reasoning-echo`, `run-evidence-context`, `run-recall-index`, `observation-*`, `attachment-*`, `final-context-budget`, `head-memory-budget`, `output-budget`, `output-reserve`, `response-language` | Prompt assembly, compaction, the byte-stable prompt head, what is recalled from earlier rounds, attachments |
| Models and providers (`lib/models`) | `provider`, `cloud-providers`, `reasoning`, `template-reasoning`, `model-*`, `local-model-*`, `local-window*`, `offline-models`, `native-runtime`, `runtime-update`, `vllm-*`, `inference-admission`, `turn-telemetry`, `discovery-*`, `tailscale` | Provider adapters and streaming, reasoning settings, local model discovery, loading and context windows, runtimes |
| Memory (`lib/memory`) | `agent-memory`, `bot-memory`, `learning`, `persistent-learning`, `learning-beside-jev`, `obsidian-learning`, `project-knowledge*` | Agent and bot memory, learning after a run and when it waits for its task, project knowledge |
| Storage (`lib/storage`) | `db-backup`, `db-restore`, `backup-chat-removal`, `deletion-outbox`, `held-deletions`, `undoable-delete`, `conversation-search`, `settings-concurrency`, `ui-preferences` | Backups and restore, deletion and its undo, search, concurrent settings saves |
| Security perimeter (`lib/security` and the policy modules) | `command-safety`, `powershell-chains`, `command-environment`, `http-perimeter`, `keys-at-rest`, `browser-policy`, `google-policy`, `mcp-url-credentials`, `app-permissions` | What may run without asking, what a command sees of the environment, the HTTP perimeter, keys at rest, the policy modules |
| Built-in browser | The other `browser-*` | The `browser` tool, its policy in `electron/` and `lib/integrations`, targets and the live view |
| Screen sharing and the Chrome tab | `chrome-*`, `screen-*`, `shared-screen-*`, `shared-window-control`, `window-catalog`, `window-input`, `monitor-capture` | The Chrome extension and its bridge, shared screens and windows, native input |
| Integrations (`lib/integrations`) | `google-*`, `gmail-run-progress`, `mcp-*`, `integrations`, `speak`, `speech-*`, `transcribe`, `portable-*`, `fixer-*`, `computer-diagnostics` | Google Workspace, MCP servers, speech, the portable Fixer |
| Desktop shell (`electron/`) | `app-navigation`, `desktop-platform`, `desktop-reopen`, `launch-environment`, `start-failure`, `quit-during-startup`, `quit-asks-the-window`, `session-record`, `spectre-supervisor`, `network-reset` | Navigation rules, platform differences, the environment a restart begins with, what the links of the start-failure window ask for, a quit during startup that opens no window and what takes the note of a quit back, a quit that asks the app window before it stops anything, the Spectre observer, the network reset |
| UI-side logic (`lib/client`, `app/`) | `chat-view`, `chat-turns`, `chat-render-sharing`, `conversation-client`, `conversation-list`, `composer-draft`, `response-presentation`, `team-activity*`, `bot-activity`, `markdown-links`, `settings-unsaved`, `accessibility`, `speak-player` | Client state and presentation functions, and source-level rules for the interface; windows are driven by `scripts/ui-*.mjs`, not here |
| Platform (`lib/platform`) | `log`, `line-diff`, `remove-tree`, `runtime-health` | Logging, diffs, safe tree removal, runtime health |
| Scripts | `agent-benchmark`, `harness-regression`, `ci-host`, `clean-local-builds`, `nsis-extraction`, `standalone-cleanup`, `release-stamp`, `portable-packaging`, `preview-startup`, `jev-eval`, `jev-quality`, `local-agent-ablation`, `bundle-bots` | The logic of scripts in [../scripts/](../scripts/README.md) |
| Meta tests | `architecture-budget`, `import-cycles`, `feature-guide`, `release`, `test-runner`, `repo-hygiene`, `desktop-lint`, `ui-checks` | The repository itself: no architecture metric worse than the baseline, no runtime import cycle in `lib/`, the feature guide bundled into the app equals `docs/FEATURES.md` and the release notes, the release audit refuses private data, `--electron-node` works, no Windows shortcut is tracked and every Electron a check launches starts in its own folder, lint and type check cover the desktop files, every UI check is in exactly one list |

## Files that are not tests

The runner never picks these up: their names do not end in `.test.mjs`, and `fixtures/` is a subfolder.

| Files | What they are |
|---|---|
| `live-coding-assignment.mjs`, `live-coding-repair.mjs`, `live-file-lifecycle.mjs`, `live-outcome-verification.mjs`, `live-history-recall-replay.mjs` | Hand-run drivers that put a real local model through the production code, or replay a captured transcript. `local-model-capture.mjs` and `order-engine-spec-audit.mjs` belong to the first two |
| `live-spectre*.mjs`, `live-soak-continue.mjs`, `summarize-soak.mjs`, `verify-soak-output.mjs`, `soak-gpu-observer.ps1`, `soak-prevent-sleep.ps1` | Hand-run drivers for the Spectre observer and for long runs in an isolated production app: a crash, a frozen observer, recovery, a soak with its observers and validators ([../docs/RUN-HEALTH.md](../docs/RUN-HEALTH.md)) |
| `ui-focused-chat.mjs`, `ui-focused-fixer.mjs`, `ui-long-run-receipt.mjs`, `ui-run-details-collapse.mjs`, `ui-run-health.mjs`, `ui-team-panel.mjs` | Electron UI checks of the same kind as `scripts/ui-*.mjs`; they need a build. The macOS release workflow runs `ui-team-panel.mjs` and `ui-run-health.mjs` |
| `check-agent-browser.mjs`, `sidebar-resize.mjs` | A hand-run check of an external browser executable against a local fixture and a disposable Chrome profile; a step that `scripts/ui-design.mjs` imports |

Like the `live-*` scripts in `scripts/`, the live drivers are kept so that the runs behind the dated reports in
[../docs/reports/](../docs/reports/) can be repeated; no automated check runs them.

## Conventions

- **One area per file**, named `<area>.test.mjs`.
- **In-memory database.** The database path comes from `SPARK_CHAT_DB`; a test that needs a file (backup, restore)
  points it at its own `tempWorkspace()`.
- **Loopback only.** The model endpoint is always a loopback address: `fakeProvider`, or a port nothing listens on
  when no request is expected. Fixture servers bind `127.0.0.1`. The tests prove that the rules work as written,
  not how a real model behaves under them.
- **Temporary files** live under `tests/.tmp`, which git ignores. A test removes its workspace with `cleanup()`;
  `tempWorkspace()` sweeps what an interrupted run left.
- **Platform.** Some tests run only on Windows (PowerShell commands, Windows jobs, window input, the portable
  launcher) and skip elsewhere; a few run only on POSIX systems and skip on Windows.
- **Windows renames.** A test that fails once with `EPERM` on a rename in `tests/.tmp` usually met another process
  holding the file for a moment: run the file again before debugging.
- **Never edit a test to make it pass** (rule 4 of [../AGENTS.md](../AGENTS.md)). When a decision changes behavior,
  the tests that encoded the old decision change with it and say why.
