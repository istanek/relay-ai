# scripts/

Development tooling for Relay AI: build and release steps, benchmarks, checks that drive the real desktop app, and
drivers that repeat a recorded run. A script runs from the repository root as `node scripts/<name>.mjs`, by hand or
through an npm script; most start with a comment that gives the arguments and says what the script leaves alone.

A script that loads the application's TypeScript modules (`lib/`, `app/api/`) in its own process runs as
`node --experimental-strip-types --import ./tests/register.mjs scripts/<name>.mjs`. The flag lets Node import `.ts`
files (newer Node 22 releases do so without it). The loader ([../tests/register.mjs](../tests/register.mjs),
[../tests/resolve.mjs](../tests/resolve.mjs)) resolves the `@/` alias and the extensionless imports between the
sources, which Node alone does not. This applies to `prefix-replay.mjs`, `reasoning-long-run.mjs`,
`verify-real-mcp.mjs` and to those `check-*`, `jev-*`, `live-*`, `local-*`, `native-*` and `ui-*` scripts that call
`lib/` directly; most of their headers say so, and without the loader such a script stops with
`ERR_MODULE_NOT_FOUND` for a path under `lib/`. Some add the loader themselves: `bundle-bots`, `jev-eval`,
`jev-quality`, `jev-outcomes-report` and `llama-grammar-check` start again with the flags, `agent-benchmark` and
`local-agent-ablation` pass them to their workers.

## Part of the normal workflow

These are the scripts that `package.json`, the CI pipelines (`.gitlab-ci.yml`, `.github/workflows/`), the test
suite or the launcher in the repository root call. Everything in the later sections is run by hand.

| Script | Called by | What it does |
|---|---|---|
| `test.mjs` | `npm test`; `verify.yml` | Runs `tests/*.test.mjs`, four files at a time ([../tests/README.md](../tests/README.md)) |
| `dev-app.mjs` | `npm run app:dev` | Opens the Electron window over a running dev server (`SPARK_CHAT_DEV_URL`, default `http://127.0.0.1:3210`) |
| `bundle.mjs` | `npm run build`; `release.mjs` | After `next build`: removes non-runtime entries from the standalone output (`standalone-cleanup.mjs`) and copies the static assets and `public/` into it |
| `agent-benchmark.mjs` | `npm run test:harness`; `verify.yml` | The scripted agent benchmark: the reliability suite and the task suite, each case in its own process and profile ([../docs/AGENT-BENCHMARK.md](../docs/AGENT-BENCHMARK.md)) |
| `ui-checks.mjs` | `npm run test:ui`; `release-macos.yml` | Runs the UI checks one after another against one build (section "UI checks") |
| `ui-packaged.mjs` | `release-macos.yml` | Drives a packaged app on a fresh profile; takes the executable's path |
| `release.mjs` | `npm run dist`, `dist:mac`, `dist:linux`; the packaging jobs of both pipelines | Builds, stages, audits and packages the installers per architecture; writes `manifest-<platform>-<arch>.json` and `SHA256SUMS.txt` |
| `check-built-references.mjs` | `bundle.mjs`, at the end of every production build; by hand with `--build-dir=<folder>` | Reads a production build's server code and fails when it reads a name that nothing binds: an import the build lost, which the source and every test of the source cannot show |
| `release-audit.mjs` | `npm run release:audit -- <staged app folder>`; imported by `release.mjs` and the staging scripts | Refuses links, private or development files, known credential values and private keys in a staged app |
| `audit-release-architecture.mjs` | GitLab `windows-preview` | Read-only audit of the built Windows installers: executable and native-module architecture, payload manifest, locked native packages, checksums |
| `check-ci-host.mjs` | GitLab `verify` and packaging jobs; `release-macos.yml`; `build-macos.command` | Read-only host checks (Node version, platform, architecture; with `--native-modules` the installed native modules); writes `tests/.tmp/ci-host-proof.json` |
| `probe-process-owner.mjs` | `verify.yml` on Windows runners | Times the process-birth probe of `lib/platform/processOwner.ts` against two PowerShell queries and prints JSON |
| `architecture-metrics.mjs` | `tests/architecture-budget.test.mjs`; by hand | Measures the architecture metrics against `architecture-baseline.json` (section "Architecture") |
| `make-icon.mjs` | `npm run icon` | Draws the app icon into `build/icon.ico`, `build/icon.png` and `public/icon.png` |
| `clean-local-builds.mjs` | `npm run clean:builds` | Lists what local builds left on disk and how much space it holds; `--delete` removes exactly what the listing shows |
| `start-local-fix.mjs` | `Start-Local-Fix.cmd` in the repository root | Opens the build in `.next-preview` (or `SPARK_BUILD_DIR`) on the user's own profile and waits until that process confirms its build and a visible window; `--check` only checks that the build exists |

The release procedure in [../docs/RELEASING.md](../docs/RELEASING.md) adds `bundle-feature-guide.mjs`,
`prepare-release-stage.mjs`, `deliver-release.mjs` and `publish-gitlab-release.mjs`, run by hand in that order.

## Build and generated files

What the build step runs, and the generators of files that are committed and must not be edited by hand
(rule 6 of [../AGENTS.md](../AGENTS.md)). `bundle.mjs` and `make-icon.mjs` are in the table above.

| Script | What it does | Needs |
|---|---|---|
| `standalone-cleanup.mjs` | Exports `cleanStandalone`, which `bundle.mjs` uses to remove non-runtime entries from Next's standalone output | Imported only |
| `bundle-feature-guide.mjs` | Turns `docs/FEATURES.md` and the current version's release notes into `lib/client/featureGuide.ts`; `tests/feature-guide.test.mjs` fails when it was not re-run | Node only |
| `bundle-bots.mjs` | Turns an exported bot configuration into `lib/team/defaultBots.ts`, dropping tasks, connections and model choices | The export file, which is not in the repository |
| `make-fixer-icon.mjs` | Builds `build/fixer-icon.png`, `build/fixer-icon.ico` and `lib/integrations/portableAvatar.ts` from `build/fixer-avatar.png` | Node only |
| `make-light-wallpaper.mjs` | Builds `public/backgrounds/spark-light.webp` from a key visual | The source image, which is not in the repository |

## Release, packaging and audits

The release flow of [../docs/RELEASING.md](../docs/RELEASING.md): stage a commit, build, package, audit, deliver and
publish. `release.mjs`, `release-audit.mjs`, `audit-release-architecture.mjs`, `check-ci-host.mjs` and
`probe-process-owner.mjs` are in the first table. The last four rows package the portable Fixer
([../docs/PORTABLE-FIXER.md](../docs/PORTABLE-FIXER.md)).

| Script | What it does | Needs |
|---|---|---|
| `prepare-release-stage.mjs` | Copies the tracked files into a fresh stage under `.release/`, records the commit and file hashes, refuses uncommitted runtime changes unless `--allow-dirty` | A git checkout with `node_modules` |
| `release-stamp.mjs` | Exports the build identity (commit plus a digest of the runtime inputs) that `release.mjs` writes beside the build and into every manifest | Imported only |
| `nsis-extraction.mjs` | Exports the 7-Zip filter setting for the Windows installer and the audit that extracts the installer archive and compares every file with the unpacked app | Imported only |
| `deliver-release.mjs` | Copies a stage's Windows installers to `dist/<version>` when every manifest names the stage's commit and build, and writes a delivery proof; never overwrites | A built stage that passed `audit-release-architecture.mjs` |
| `publish-gitlab-release.mjs` | Uploads `dist/<version>` to the GitLab package registry, downloads every file again to compare its SHA-256 and creates the release for the tag; `--dry` uploads nothing | The Git credential stored for the GitLab host; network |
| `audit-source.mjs` | Checks the git index for private paths, known credential values and private keys | A git checkout |
| `audit-linux-package.mjs` | Compares the unpacked Linux payload in `dist/` with its manifest (`--arch`, `--dist`) | A Linux build in `dist/` |
| `check-packaged-app.mjs` | Smoke of a packaged app without model or dialog mocks; `--exe <executable>`, optionally `--upgrade-from <previous executable>` | A packaged app; Playwright |
| `build-macos.command` | Double-clickable macOS build: host check, `npm ci`, lint, tests, type check, `npm run dist:mac`, signature and architecture checks | A Mac |
| `prepare-portable-export.mjs` | Exports the step `release.mjs` runs to prepare the same-architecture portable export recipe inside the installer | Imported only |
| `portable-fixer.mjs`, `portable-fixer-icon.mjs` | Package a portable Fixer folder from a source checkout, a build and an unpacked runtime (`--source`, `--build-dir`, `--runtime`, `--output`, `--arch`); the second rebrands a copy of the Electron executable | A build and an unpacked Electron runtime |
| `portable-local-launcher.ps1` | Shipped in the portable export as `prepare-local.ps1`: copies the app from the portable drive to a local folder before Electron starts | Windows PowerShell |
| `portable-windows-integration.ps1` | Shipped as `windows-integration.ps1`: registers or uninstalls the Fixer's shortcuts and its entry in Windows' installed apps | Windows PowerShell |

## Architecture

| Script | What it does | Needs |
|---|---|---|
| `architecture-metrics.mjs`, `architecture-baseline.json` | Read-only measurement of how `lib/`, `app/` and `electron/` are organized (function sizes, import cycles, database fan-in, broken document links and more); `--json` prints JSON, `--write-baseline` saves the committed baseline, and `tests/architecture-budget.test.mjs` fails when a metric rises above it ([../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)) | git; the `typescript` package |
| `architecture-ui-fixture.mjs` | Not a metric: the fixture driver that `ui-architecture-integration.mjs` runs inside a release stage | A release stage |

## Agent benchmark and scripted replays

Deterministic runs of the agent loop against a scripted provider. No real model is called unless `agent-benchmark.mjs`
is given `--real` with an explicit endpoint. `agent-benchmark.mjs` itself is in the first table.

| Script | What it does | Needs |
|---|---|---|
| `agent-benchmark-core.mjs`, `agent-benchmark-report.mjs` | Configuration, the isolated worker environment and grading; the JUnit and Markdown reports | Imported only |
| `recorded-case.mjs`, `recorded-case-core.mjs` | Makes a benchmark case from a run export: the request, the contract's checks and the files the run read whole, written to a folder outside the repository; `agent-benchmark.mjs --suite recorded --cases <folder>` runs such cases | A run export |
| `request-recorder.mjs` | A proxy on this computer between the app and a model server that saves each chat request's body as it went on the wire, to a folder outside the repository; never a header or an answer's text | A model server |
| `request-replay.mjs`, `request-replay-core.mjs` | Sends one recorded request again, several times as it was and several times per variant (a field set, text added, a tool dropped), and counts what the model decided each time | A recording and a model server; a key in `SPARK_REPLAY_KEY` |
| `agent-benchmark-compare.mjs` | Compares two reports of the benchmark over the same cases: exit 0 when the second is not worse, 1 when a case passes less often, 2 when the two cannot be compared | Two `results.json` files |
| `agent-benchmark-worker.mjs`, `harness-regression-worker.mjs` | One case of the task suite or of the reliability suite, in a disposable process and profile | Started only by `agent-benchmark.mjs` |
| `prefix-replay.mjs` | Drives a scripted multi-round run through the real chat route and reports, per request, how much of the prompt equals the previous request and what broke the prefix first | The loader flags |
| `reasoning-long-run.mjs` | Plays one long run of a thinking model through prompt assembly, with and without its reasoning sent back, and reports what a llama.cpp cache would reuse | The loader flags |

## UI checks

`ui-checks.mjs` runs the checks (`npm run test:ui`, `-- <part of a name>` for some, `-- --list` for the lists). Each
check it runs opens the real app on fixtures: a fake provider from `tests/helpers.mjs`, a temporary profile and
workspace, no key. A check either starts the real `electron/main.js` or starts the built standalone server and shows
it in the bare test window `ui-shell.cjs`; `ui-standalone-session.mjs` gives that window and the check's own requests
the desktop session the server requires. These checks need a build (`SPARK_BUILD_DIR=<dir> npm run build`), Electron
and Playwright. `ui-checks.mjs` keeps three lists, and `tests/ui-checks.test.mjs` fails when a `ui-*.mjs` file is in
none. The checks without a mark are the suite, which `npm run test:ui` runs whole. A new check that has passed only on
its own waits in `BY_NAME`, runs only when named, is marked (n) here, and joins the suite once a group run is green.
(s) is never run by `ui-checks.mjs`, because it needs what the last column says, and its header gives the command.

| Feature | Checks | Extra needs of the (s) checks |
|---|---|---|
| Chat basics: keys, file actions and receipts, drafts, New chat, copy, search, paste, deleting chats | `ui-smoke`, `ui-session`, `ui-conversation-reset`, `ui-copy-search`, `ui-desktop-feedback`, `ui-real-local`, `ui-chat-search`, `ui-delete-last-chat` (s), `ui-delete-cancelled-image` (s) | A release stage |
| Appearance, layout and speed: themes, pinned models, the Settings footer in small windows, scrolling and streaming on a long chat, splash, startup, the window that reports a failed start, a quit that a page with unsaved text refuses, a chat that goes on after the app was closed or killed | `ui-black-theme`, `ui-light-wallpaper`, `ui-design`, `ui-settings-footer`, `ui-scroll-perf`, `ui-stick-to-bottom`, `ui-splash`, `ui-start-failure`, `ui-quit-unsaved` (n), `ui-restart-continue` (n), `ui-startup-perf`, `ui-native-window-scroll` (s) | `--allow-own-window-input`: sends native input to its own window |
| Settings, bots and scheduled tasks: the page of all agents, transfer of settings and bots, the bundled team, Diagnostics, tool groups, cron tasks, bot icons, the no-limit setting | `ui-agents-page` (n), `ui-settings-transfer`, `ui-bot-transfer`, `ui-default-team`, `ui-diagnostics-tools`, `ui-bots-cron`, `ui-schedule-task`, `ui-autonomy`, `ui-bot-icon`, `ui-unlimited-settings` (s) | A release stage |
| Connections and the model menu: model search, the Reasoning control, the Ollama search key, the response limit, advanced options, Tailscale | `ui-model-picker`, `ui-model-reasoning`, `ui-reasoning-setting`, `ui-ollama-search`, `ui-output-budget`, `ui-connection-advanced`, `ui-tailscale`, `ui-real-services` (s) | Real services through `SPARK_REAL_CONFIG`; a request can be charged |
| Local models: loading a fixture model, the context window, the Local models page, hardware fit, image support, the startup preference | `ui-local-model-connection`, `ui-local-models-page`, `ui-model-fit`, `ui-model-images`, `ui-local-startup-preference`, `ui-local-inference` (s) | A release stage and a loaded local model |
| A run in the window: steering, collapsed rounds, tool rows and receipts, attachments, artifacts, code review, file changes, workspace recovery | `ui-steering`, `ui-run-activity`, `ui-tool-robustness`, `ui-attachment-files`, `ui-artifacts`, `ui-code-review`, `ui-file-changes`, `ui-workspace-recovery`, `ui-task-view-consolidation` (s), `ui-architecture-integration` (s) | A release stage |
| Team, routing and handoff: worker chats, handoff views, routing confirmation, coding orchestration with mock workers | `ui-delegated-routing`, `ui-handoff-views`, `ui-routing-confirmation`, `ui-coding-orchestration`, `ui-coding-browser`, `ui-team-assignment-replay` (s) | A release stage and one recorded task, read from a database without writing to it |
| Built-in browser ([../docs/BROWSER.md](../docs/BROWSER.md)): the model-facing `browser` tool with its approval cards; the main-process sessions at the bridge level | `ui-agent-browser`, `ui-browser` | |
| Jev review: review states and source checks, usage display, a recorded revision | `ui-jev-review`, `ui-jev-usage`, `ui-jev-revision-recorded` (s) | A release stage and `--allow-recorded-run` |
| Security: the desktop session and refused HTTP requests, keys encrypted at rest, what a model's command sees of the environment | `ui-http-perimeter`, `ui-keys-at-rest`, `ui-command-environment` | |
| Integrations and speech: Google accounts and grants, MCP setup, dictation with a synthetic microphone, read-aloud with a fake voice | `ui-google-accounts`, `ui-mcp-setup`, `ui-dictation`, `ui-read-aloud` | |
| Launchers and the packaged app | `ui-local-launcher`, `ui-preview-launcher` (s), `ui-packaged` (s), `ui-packaged-live-code` (s) | A source folder and build; a packaged executable; `--run --exe` and a live local endpoint |
| Fixer and the portable export | `ui-fixer`, `ui-portable-lifecycle`, `ui-portable-app-export` (s), `ui-portable-connection` (s), `ui-portable-fixer` (s), `ui-portable-uninstall` (s) | The packaged app (`--exe`); `--source` and `--portable-bundle` folders; a prepared portable folder; a native Windows dialog |
| Screen sharing and the Chrome tab | `ui-chrome-tab`, `ui-chrome-browser-pairing` (s), `ui-chrome-primary` (s), `ui-screen-controls` (s), `ui-shared-screen` (s), `ui-screen-permission` (s) | A release stage; a fresh Chrome profile; the operating system's screen-capture permission |

## Browser, verifier and Chrome extension in real processes

These run the production HTML verifier (`electron/html-verifier.js`), the built-in browser sessions or the Chrome
tab extension (`extensions/relay-tab`) in real Chromium on local fixture pages. No model is called, no personal
profile is opened and no pointer moves on the desktop. The `native-*` and `check-browser-*` scripts need Electron and
Playwright; the `check-chrome-*` scripts need an installed Chrome, whose path is an optional argument.
[../docs/HARNESS.md](../docs/HARNESS.md) describes the browser checks they exercise,
[../docs/CHROME-TAB-CONTROL.md](../docs/CHROME-TAB-CONTROL.md) the extension.

| Script | What it checks |
|---|---|
| `native-browser-scenarios.mjs` | The verifier's browser checks on fixture pages in isolated windows |
| `native-responsive-verification.mjs`, `native-cart-acceptance.mjs` | The verifier on a responsive dialog fixture; on a delivered cart page and defective copies of it (the page's path is an argument) |
| `native-verification-stop-resume.mjs`, `native-browser-stop-evidence.mjs` | Stop during a verification and during a browser action that posts to a loopback server: the operation journal and the next attempt |
| `native-browser-geometry.mjs`, `native-browser-progress.mjs`, `native-browser-custom-controls.mjs` | Trusted input and snapshots of the built-in browser: scrolled, fixed and covered elements; the progress reducer; custom controls |
| `check-browser-acceptance.mjs` (shell: `browser-acceptance-shell.cjs`) | WebGL with a software renderer, images and recorded pages (`--recorded-html`); writes `tests/.tmp/browser-acceptance-proof.json` |
| `check-browser-evidence-boundaries.mjs` (shell: `browser-evidence-boundaries-shell.cjs`) | What counts as interaction evidence when only CSS changes, and verification on a fresh page |
| `check-browser-viewport.mjs` (shell: `browser-viewport-shell.cjs`) | Viewport sizes, page actions and storage in the built-in browser |
| `browser-hold-probe.mjs` | A bare Electron probe of the request-holding mechanics the browser's approval boundary rests on; started with the Electron binary, holds 11 minutes unless `HOLD_MS` is set |
| `check-chrome-lifecycle.mjs` | The extension's service-worker lifecycle, popup and debugger integration in a new Chrome profile; `--quick` or a soak |
| `check-chrome-extension-origin.mjs`, `check-chrome-watcher.mjs` | The request headers a Manifest V3 extension sends; the extension's watcher in an isolated worker |
| `chrome-mv3-fixture.mjs`, `owned-chrome-pairing.mjs` | Helpers of `ui-chrome-browser-pairing.mjs` and `ui-chrome-primary.mjs` |

## Opt-in integration checks

Checks of things the unit tests replace with fixtures: real downloads, real package managers, a real MCP process, a
real Linux desktop. Each works in an isolated folder and calls no model, except the vLLM rows.

| Script | What it checks | Needs |
|---|---|---|
| `check-development-runtimes.mjs` | Installing the official Python and Node runtimes into an isolated agent folder, then pip, npm, reuse and an existing environment left intact | Windows; network; the loader flags |
| `check-native-runtime.mjs` | Downloading the official llama.cpp runtime and its executable's architecture | Network; the loader flags |
| `check-mcp-launchers.mjs` | Registering MCP servers that start through `npx` and `uvx`, from local fixture packages | `npx` and `uvx`; the loader flags |
| `verify-real-mcp.mjs` | A real MCP server process changes a verified file: the stored verification is dropped, a weakened contract is refused and the recheck fails | The loader flags |
| `google-desktop-smoke.mjs` | The real main process, hidden: the Google credential vault, the accounts API and the browser allowlist | A build; Electron |
| `check-linux-appimage.mjs`, `check-linux-connection-persistence.mjs` | The AppImage starts and keeps its state across a restart; saved connections survive a restart with the desktop keyring | A Linux desktop and the AppImage ([../docs/LINUX-PREVIEW.md](../docs/LINUX-PREVIEW.md)) |
| `start-linux-preview.sh` | Not a check: starts an AppImage with a given profile folder and default workspace | The AppImage |
| `check-linux-library-window.mjs`, `check-linux-stop.mjs`, `check-linux-vllm-managed.mjs` | A model download and local vLLM inference from the packaged app; Stop during a real generation; a vLLM server the app manages, or with `--external-only` one it must leave alone | A Linux desktop with a GPU runtime for vLLM |

## Live runs against real models

The `live-*` and `scenario-*` scripts run real tasks in the real desktop app against real models, and several repeat
one past incident from an exported run or a recorded profile. They are kept as reproducible evidence for the dated
reports in [../docs/reports/](../docs/reports/) and are not part of any automated check: no npm script, CI job or
test calls them. A script that calls a model refuses to start without an explicit opt-in (a variable such as
`SPARK_LIVE_MEMORY=1`, a `--run` or `--live` flag, or an endpoint and model on the command line); the one exception
is marked. Most need a release stage as their first argument and the owner's own model connections: they copy the
installed profile's `config.env`, its encrypted key store and the key that opens it into an isolated test profile,
never chats or memories, and write only there.

| Scripts | What the run exercises | Needs |
|---|---|---|
| `live-small-code.mjs` (inputs and assertions: `live-code-fixture.mjs`), `live-recovery.mjs` | A small coding task written by a local model, optionally with a follow-up question in English or Czech; recovery rehearsed on a copy of a recorded failed task | `--run`; a local endpoint; the loader flags |
| `live-context-recall.mjs`, `live-context-image-batch.mjs` | A vision model on the real tools and prompt assembly: a full read after a short one, four images compared, an earlier image recalled; a batch of eight images, on a stage's own code | `--endpoint` and `--model`; the second also a stage |
| `live-context-repair.mjs`, `live-provider-recovery.mjs` | Replays of an exported failed run: repair of the failed input; two interrupted provider streams | A stage, the run export, the installed connections |
| `live-compound-routing.mjs`, `live-compound-handoff.mjs` | A compound request: the routing judgment alone, then the whole task with its handoff in the app | The first has no opt-in guard: set `SPARK_LIVE_MODEL_URL`, or it calls a built-in default address. The second: `SPARK_LIVE_COMPOUND=1`, the installed connections |
| `live-html-conflict.mjs` | A file edited outside the app after the model read it | `SPARK_LIVE_HTML_CONFLICT=1`; an endpoint in `SPARK_LIVE_MODEL_URL` |
| `live-run-evidence.mjs`, `live-run-completion.mjs`, `live-team-phases.mjs`, `live-coding-activity.mjs`, `live-architecture-lifecycle.mjs`, `live-attempt-budget.mjs` | One task each in the production app: run evidence, completion controls after a reload, team phases, coding activity, a transport loss and reload, a long chain of reads in one attempt | A stage, the installed connections |
| `live-contextual-coding.mjs` | A discussion that becomes a coding task, Stop, a typed Continue, then a browser-control workflow | `--run --stage --project`; an endpoint in `RELAY_TEST_URL` |
| `live-cart-review.mjs` | An implementation worker, the final consultant and the native verifier on one seeded defect, for two model choices | A stage, the installed connections |
| `live-team-repair.mjs`, `live-task-resume.mjs`, `live-task-repair.mjs`, `live-model-capability.mjs` | One series on a reported failed team task: its reproduction, the same task resumed on a newer stage, a repair as a new task (a wrapper around `live-task-resume.mjs`), a model comparison in a copied profile | `SPARK_LIVE_TEAM_REPAIR=1`; a stage; the previous step's output |
| `live-jev-evidence.mjs`, `live-jev-recovery.mjs` | The reviewer Jev with a chat model and the native browser; Jev's judgment of prepared candidate answers | A stage and the installed connections; `--live` and `TYPESAFE_API_KEY` for the second |
| `live-memory-learning.mjs`, `live-project-memory.mjs` | Learning and project memory through the UI | `SPARK_LIVE_MEMORY=1`; a stage, the installed connections |
| `live-mail-summary.mjs`, `live-settings-google.mjs` | Reading Gmail with a local model; the Google settings | `SPARK_LIVE_GOOGLE_READ=1`; the owner's Google sign-in; a loopback model |
| `live-stop-image.mjs` | One real image request cancelled through the UI | `SPARK_LIVE_STOP_IMAGE=1`; a stage, the installed connections |
| `scenario-baseline.mjs` | End-to-end scenarios from `tests/fixtures/scenarios/`, each judged by an independent check that never reads the harness's verdict | `--run --stage --label`; the installed connections |
| `scenario-checks-selftest.mjs`, `scenario-recheck.mjs`, `scenario-report.mjs` | Calibrate the independent checks on known inputs; re-judge stored runs with the current checks; summarize runs as Markdown | Chrome for the page checks; no model |

## Checks on recorded evidence, and shared drivers

Scripts that finish or re-examine a run another script recorded under `tests/.tmp`, and the small modules the
drivers share. None calls a model.

| Script | What it does | Needs |
|---|---|---|
| `check-html-conflict-browser.mjs` | Finishes the browser assertions on a preserved `live-html-conflict.mjs` run | `SPARK_HTML_CONFLICT_PROOF=<proof.json>` |
| `check-coding-activity-accessibility.mjs` | Replays the finished run of `live-coding-activity.mjs` in the app and checks how its activity is exposed | A stage and the earlier proof |
| `check-pdf-download.mjs` | Replays a finished PDF answer in the production app from its final message and a copy of the PDF | A stage, a source database, a run ID, the PDF |
| `check-command-stop-ui.mjs` | Stop against a delayed chat request in the real app: the late request loses to the stored Stop | `--stage`, `--build-dir`, `SPARK_PLAYWRIGHT_MODULE` |
| `check-repair-participants.mjs`, `repair-participant-evidence.mjs` | Read-only validation of which participants did the recorded work of a finished repair run | A test profile, workspace, run ID and receipt |
| `independent-coffee-artifact.mjs`, `coffee-repair-checks.mjs`, `coffee-repair-fixture.mjs` | Independent Chrome checks of the page produced in the team-repair series, its behavioral expectations and its scaffolding | Chrome; used by `live-task-resume.mjs` and `live-model-capability.mjs` |
| `bot-menu-driver.mjs`, `browser-json-api.mjs`, `desktop-api.mjs` | Shared drivers: choosing a bot in the header menu and opening its settings on the Agents page, same-origin JSON requests from the page, authenticated requests to a test-owned app | Imported only |

## Jev evaluation

Measurement of the optional reviewer Jev ([../docs/JEV-OUTCOME-MEASUREMENT.md](../docs/JEV-OUTCOME-MEASUREMENT.md)).
Dry runs call nothing; a live run needs `TYPESAFE_API_KEY` in the environment and never searches the installed
profile for a key.

| Script | What it does | Needs |
|---|---|---|
| `jev-eval.mjs`, `jev-eval-front.mjs` | Runs the labelled tasks of `tests/fixtures/jev-eval.json` through the real reviewer and measures how the thresholds route them; `--front` evaluates the start-of-run question; the second file is its scoring | `--dry`, or a Jev key |
| `jev-quality.mjs`, `jev-quality-core.mjs` | A quality smoke of routing, review and assistance on authored cases; `--dry` by default, `--live` opts in | `--dry`, or a Jev key |
| `jev-judgments-report.mjs` | Counts what the reviewer decided in a chat database, optionally as CSV to label by hand; prints no message content | A database path (by default the desktop profile's), opened read-only |
| `jev-outcomes-report.mjs` | A read-only outcome report from `--db <history.db>`, or the evaluation of a `--shadow` proposal file | An explicit input file |
| `experience-report.mjs` | The experience book of `--db <history.db>`: how each bot did on each model and what its runs met (guards that acted, failed tool calls, tools a bot lacks); see `docs/EXPERIENCE-BOOK.md` | An explicit database, opened read-only |

## Local model and provider tools

Diagnostics run by hand against a local llama.cpp server or, for `probe-reasoning.mjs`, against providers whose keys
are given in `PROBE_*` variables. Nothing here reads the app's profile.

| Script | What it does | Needs |
|---|---|---|
| `local-agent-ablation.mjs` with `local-agent-ablation-cases.mjs`, `local-agent-ablation-oracle.mjs`, `local-agent-ablation-worker.mjs` | A coding pilot that compares the modes `single`, `generic` and `specialized` on a local model: a fresh profile per trial and an independent oracle that runs after the model has finished | A local server (`RELAY_LOCAL_TEST_URL`) |
| `local-inference-smoke.mjs`, `inference-resource-sampler.mjs` | Requests to a loaded local model through the provider layer and its admission queue; the second samples whole-device resources for it and for the ablation | A loaded local model; the loader flags |
| `llama-grammar-check.mjs` | Finds which tool schemas a llama.cpp server rejects before generating a token | A llama.cpp server |
| `probe-reasoning.mjs` | One short request per model and reasoning variant: status, time to first token, reasoning and answer size; `--self-test` runs offline | Keys in `PROBE_*` variables |
| `probe-reasoning-budget.mjs` | Which request field caps thinking on a local llama-server and what each budget costs; starts the server itself or attaches with `--url` | A llama-server binary and a model file |
| `speed-summary.mjs` | A per-round speed summary of an app log; reads only numbers and IDs | A `spark-chat.log` |
| `import-existing-models.mjs` | Imports models found outside the library through the running app's own API, keeping the source files | The running app's loopback URL |

## Conventions

- **Exit code.** A script exits non-zero when a check fails (an assertion or an uncaught error); most print a line
  starting with `PASS` on success. `agent-benchmark.mjs` and `ui-checks.mjs` exit 1 when a case or a check failed.
- **Where they write.** Evidence (proof JSON, logs, screenshots, temporary profiles and workspaces) goes under
  `tests/.tmp/`, which git ignores. Release output goes to `dist/`, stages to `.release/`.
- **A stage** is a copy of the tracked files under `.release/<name>`, made by `prepare-release-stage.mjs` and built
  there. A script that takes one tests that source, not the working tree.
- **Isolation.** A script that starts the app gives it its own profile, database and workspace, and most first
  delete the key, token and app configuration variables they inherited from the terminal. Screenshots are of the
  app's own window, never of the desktop.
- **Shared helpers** come from [../tests/helpers.mjs](../tests/helpers.mjs): `tempWorkspace`, `fakeProvider`,
  `launchFolder`, `appWindow`, `buildDirectory`, which refuses a build older than the source it was built from, and
  `fixerRuntime`, the folder a check launches Fixer from: Fixer drops every `SPARK_*` variable when it starts,
  `SPARK_BUILD_DIR` among them, so it needs a folder whose `.next` is a link to the build.
- **Environment variables that recur.** `SPARK_BUILD_DIR`: the build folder (`.next` by default), read by
  `next.config.ts`, `bundle.mjs` and `electron/main.js`. `SPARK_CHAT_PROFILE`: the profile folder of the app a
  script starts. `SPARK_CHAT_DB`, `SPARK_CHAT_CONFIG_FILE`, `SPARK_AGENT_HOME`: the database, configuration file
  and agent home of an isolated run. `SPARK_PLAYWRIGHT_MODULE`: the path of `playwright/index.mjs`; `ui-checks.mjs`
  sets it to the installed package when unset. `SPARK_UI_URL`, `SPARK_UI_PROFILE`, `SPARK_HTTP_TOKEN`,
  `SPARK_HTTP_ORIGIN`: what `ui-shell.cjs` loads and the session it injects. `SPARK_DEFAULT_TEAM=presets` and
  `SPARK_MCP_HIDDEN=*`: preset bots and no built-in MCP servers, as in the test suite. `SPARK_RELEASE_OUT`: another
  output folder for `release.mjs`.
- **Tested scripts.** Several scripts have a test file of their own in `tests/`, among them `agent-benchmark`,
  `check-ci-host`, `clean-local-builds`, `nsis-extraction`, `release-stamp`, `standalone-cleanup` and `ui-checks`.
