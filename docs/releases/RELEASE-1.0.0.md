# RTX Spark AI 1.0.0

First internal tester release of the personal agent desktop workspace.

## Included

- Chat with configurable model connections, saved conversations, memory and profiles.
- Workspace files, code editing, document/image previews and PDF/DOCX/text attachments.
- Research and tool execution with approval controls, Stop, run history and receipts.
- Optional skills, MCP tools, search, image generation and Jev review connections.
- Local scheduled tasks with persisted state, pause, Run now, cancellation and results.
- Built-in parallel read-only workers for research and review, with separate results
  and usage. The main agent performs authorized changes.

## Downloads and setup

Choose `windows-x64-setup.exe` for Intel/AMD or `windows-arm64-setup.exe` for Windows
on ARM. Windows installers include the application runtime; testers do not need
Node.js. Compare the download with `SHA256SUMS.txt` if verifying a transferred copy.

These Windows test installers are unsigned. Company policy or SmartScreen may
prevent opening them. Follow the approved internal test-app process.

Open Settings, add your own model connection and credentials, and select a test
workspace. No developer credentials, conversations, personal memory or downloaded
models are included. See the [tester guide](../TESTING.md) for suggested scenarios.

## macOS

Mac DMG/ZIP packages must be built on macOS. No Mac binary is included in this
release yet, and Windows validation does not establish macOS compatibility.

On the Mac, install Node.js 24 LTS, clone this repository, then run:

```sh
git checkout main
git pull --ff-only
bash scripts/build-macos.command
```

Build from the current `main` branch: the original `v1.0.0` source tag omitted
`lib/credentials.ts` because an ignore rule also matched this source helper. It
is restored on `main`. The Windows installers contain the compiled module and
are unaffected. A build from `main` includes subsequent development changes.

The script builds separate Apple Silicon and Intel packages into `dist/`. These
use ad-hoc signing, without Apple notarization. Validate them on the target Mac
before distribution. GitLab CI includes manual packaging jobs, but this project
does not currently have an assigned Windows or Mac runner.

## Boundaries

Schedules require the app to stay open and the computer awake. Workers can read
and research but cannot edit files or launch other workers. Model requests use
the tester's provider account. File tools confine paths; shell commands run as
the current user and are not an OS sandbox. Optional integrations and development
tools need their own setup. See [autonomy details](../AUTONOMY.md).

## Validation

The production build/bundle, TypeScript check, regression suite and focused release
checks passed. Packaged applications were copied outside the development checkout
and launched with isolated profiles and local mock inference. Both architectures
passed first launch, empty history/tasks, chat, native PDF rendering, DOCX and text
attachment checks. App-only captures were inspected.

The validation host was Windows ARM64: ARM64 ran natively, x64 through Windows
emulation. Native Intel/AMD hardware and the interactive installation/uninstallation
wizard have not yet been exercised. No real schedules, paid inference or developer
profile were used. Release payloads and the staged source were audited for private
data and known build credentials.
