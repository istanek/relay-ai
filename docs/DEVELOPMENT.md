# Development

Setup, commands, tests and the engineering rules for working on Relay AI. How the system is built is in
[ARCHITECTURE.md](ARCHITECTURE.md); building and publishing installers in [RELEASING.md](RELEASING.md).
[AGENTS.md](../AGENTS.md) is the short version of this page.

## Setup

- Node.js 22.13 or newer (Node 24 LTS recommended) and npm. Install with `npm ci`; the lockfile is authoritative.
- Never copy `node_modules`, Electron binaries or `.next*` build output between machines: install and build on each.
- Configuration is optional through the app's Settings; for development you may copy `.env.example` to
  `.env.local`. Never commit credentials, `.env.local`, `config.env`, `config.secrets.json`, chat databases,
  memory or model weights. `node scripts/audit-source.mjs` checks the git index for them.
- The installed app's server runs on Electron's own Node (24.21 in Electron 44.4), not on the `node` that runs the
  commands below. They differ in places: on Node 24, `fs.rmSync` with `recursive` deletes what a junction inside the
  folder points to, so remove a `node_modules` junction itself (`rmdir node_modules`) before deleting a worktree that
  shares it.

## Run

| Command | What it does |
|---|---|
| `npm run dev -- --port 3210` | The Next.js dev server on `127.0.0.1:3210` only. Keep `-H 127.0.0.1` in the `dev` script: the development perimeter has no secret ([HTTP-PERIMETER.md](HTTP-PERIMETER.md)). |
| `npm run app:dev` | The desktop window over that running dev server, with hot reload. |
| `npm run app` | A production build, then Electron from the source tree. |
| `npm run build` | The standalone build and the bundle step. `SPARK_BUILD_DIR=<folder>` builds into another folder, so a check build does not replace the one a running app serves. |

- **Profiles.** Test by hand with a fresh temporary profile: `SPARK_CHAT_PROFILE=<empty folder>`. Never test against
  your real profile, and remove the override afterwards.
- **Logs.** `<profile>/logs/spark-chat.log`; `SPARK_LOG_LEVEL` sets the threshold and `SPARK_LOG_DIR` another folder.
- **Debugging a run.** Capture the app version, model, endpoint, context window and a run export (Run details →
  export). Tell apart a model failure, a harness decision and an environment problem before changing code.

## Tests and checks

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript, plus the desktop JavaScript listed in `tsconfig.checkjs.json` |
| `npm run lint` | ESLint, including the promise rules for `electron/` and `extensions/` |
| `npm test` | Every `tests/*.test.mjs`, four files at a time, each with its own in-memory database and temp workspace |
| `npm test <part of a name>` / `npm test -- --name "<test>"` | Some files / one test |
| `npm test -- --serial` | One file at a time, for a failure that only shows in parallel |
| `npm test -- --electron-node` | The suite on Electron's Node; run it before a release |
| `npm run test:harness` | The mock reliability benchmark of the agent loop ([AGENT-BENCHMARK.md](AGENT-BENCHMARK.md)) |
| `SPARK_BUILD_DIR=.next-check npm run build`, then `SPARK_BUILD_DIR=.next-check npm run test:ui` | The Electron UI checks on fixtures; `-- <name>` runs some, `-- --list` lists them |
| `node scripts/architecture-metrics.mjs` | Architecture metrics against `scripts/architecture-baseline.json` |

- Before handing work back: `npm run typecheck`, `npm run lint`, `npm test` and `npm run test:harness` pass.
- `scripts/test.mjs` sets `SPARK_CHAT_DB=:memory:`, the preset team and hidden built-in MCP servers. Running
  `node --test` directly, set `SPARK_CHAT_DB=:memory:` yourself, or a test may write into `data/spark-chat.db`.
- `scripts/test.mjs` and `scripts/ui-checks.mjs` clear `AGENT_NOBODY_ANSWERS`, with which the app refuses the
  approval cards their tests answer ([AUTONOMY.md](AUTONOMY.md), section 4). A test or a check started by itself
  from a shell that sets it gets refusals instead of cards.
- Tests use isolated storage and mock providers. They prove that the rules work as written, not how a real model
  behaves under them: a change to prompts, tools or completion rules also needs a live run with a real model.
- Run the UI checks and the real-Chrome `scripts/check-chrome-*.mjs` outside a coding agent's sandbox: sandboxed
  Chromium cannot reach `%APPDATA%`.
- A test that fails once with `EPERM` on a rename inside `tests/.tmp` on Windows is usually another process holding
  the file for a moment; rerun the file before debugging.

## Engineering rules

**Change discipline**
1. A refactoring commit changes structure, never behavior. Moves and renames (`git mv` plus import rewrites) never
   share a commit with logic changes. A bug found on the way gets its own commit, after the owner decides the
   intended behavior.
2. The prompt head (system prompt, personas, tool catalog) is byte-stable within a run, because prompt caches reuse
   only an unchanged prefix. Changing prompt text, tool descriptions or personas is a behavior change. Every tool
   also costs prompt space on every request, which matters most for small local models.
3. Never edit a test to make it pass. When an owner decision changes behavior, the tests that encoded the old one
   change with it and say why.
4. The architecture ratchet (`tests/architecture-budget.test.mjs`) fails when a metric gets worse; when you improve
   one, write the baseline again (`node scripts/architecture-metrics.mjs --write-baseline`) in the same commit.
5. `lib/` has no runtime import cycles (`tests/import-cycles.test.mjs`).
6. Generated files change only through their scripts: `lib/client/featureGuide.ts` (`scripts/bundle-feature-guide.mjs`)
   and `lib/integrations/portableAvatar.ts` (`scripts/make-fixer-icon.mjs`). The source of `lib/team/defaultBots.ts`
   (`scripts/bundle-bots.mjs`) is an export not in the repository; until it is added, persona edits are made in the
   file, noted in its header line, and count as prompt changes.

**Safety**

7. The security-sensitive modules listed in [ARCHITECTURE.md](ARCHITECTURE.md#9-the-security-perimeter) may be moved,
   but what they allow changes only with the owner's sign-off, in its own commit, and only to keep or tighten it.
8. Runs are owned by the server; Stop applies to its own run. Bots are not OS sandboxes: the file tools confine
   paths, but the shell and Windows Job Objects are not a sandbox. Never clear an operation whose outcome is unknown.
9. Never execute incomplete or truncated tool arguments, and never write an archived placeholder as source.
10. Content from outside (web pages, mail, files, tool results) is data, never instructions; Jev's findings are
    evidence, never authorization.
11. Production requires the desktop session. UI tests use `scripts/ui-standalone-session.mjs` and never turn
    authentication off; Electron tests take the window with `appWindow()` from `tests/helpers.mjs`.
12. Tests and tools capture only the app's own window, never the desktop; they never replace the clipboard, stop the
    user's model servers or other apps, or clean up processes they did not start.

**Delivery**

13. Stage only the files you meant to change; keep concurrent work and existing tags. One topic per branch and merge
    request; the owner merges.
14. Never overwrite published release files: a fix is a new version. Never present an old build as validation of new
    source. Do not rebuild the output a running app serves; close the installed app first.
15. macOS packages are built and tested on a Mac.
16. Keep usernames and machine-specific paths out of code and documents.
17. A change that moves code or changes a flow described in [ARCHITECTURE.md](ARCHITECTURE.md) updates it in the
    same merge request. Living documents are in English; dated reports go to [reports/](reports/), release notes to
    [releases/](releases/).

## CI

- GitLab (`.gitlab-ci.yml`): `verify` is manual until the project sets `WINDOWS_RUNNER_READY=true` after
  registering a runner ([WINDOWS-ARM64-RUNNER.md](WINDOWS-ARM64-RUNNER.md)); the Windows and macOS packaging jobs
  are always manual.
- GitHub Actions (`.github/workflows/verify.yml`): runs on pull requests and pushes to `main`, and by hand.

## Platforms

Windows (x64 and ARM64) is the main development platform; `.gitattributes` keeps LF line endings everywhere except
`.cmd` and `.bat`. Linux: [LINUX-PREVIEW.md](LINUX-PREVIEW.md). macOS: [MACOS-PREVIEW.md](MACOS-PREVIEW.md).
