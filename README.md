# Relay AI

A personal agent desktop workspace for programming, research, documents and local files.
The app combines chat, tool execution, saved history and memory, skills/MCP connections,
scheduled tasks, coding specialists, and parallel read-only research/review workers. Jev review is optional;
its judgments are evidence, not authorization or a guarantee of correctness.

## Test the desktop app

See [the tester guide](docs/TESTING.md). Windows installers include the app and its
runtime; Node.js is not required to launch it. Choose x64 for Intel/AMD PCs or ARM64
for Windows on ARM. macOS builds target Apple Silicon and Intel separately and must
be produced on a Mac or a macOS CI runner.

What the app can do, for someone who is going to use it:
[the feature guide](docs/FEATURES.md).

Relay **2.5.0**, updated packages dated **9 November 2026**:
[repair release notes](docs/releases/RELEASE-2.5.0-REPAIR-2026-11-09.md),
[original 2.5.0 notes](docs/releases/RELEASE-2.5.0.md),
[focused tester guide](docs/releases/TESTING-2.5.0.md), and
[repair validation](docs/reports/REPAIR-VALIDATION-2026-11-09.md).
Download Windows **ARM64** or **x64 (Intel/AMD)** installers, checksums and payload
manifests, the **Linux ARM64 AppImage/tar.gz**, or **macOS ARM64 DMG/ZIP** for
Apple Silicon from the
[GitLab release](https://gitlab-master.nvidia.com/istanek/relay-ai/-/releases/v2.5.0)
or [GitHub release](https://github.com/istanek/relay-ai/releases/tag/v2.5.0).
Windows ARM64 packages are cross-built and checked for their target architecture;
native Windows ARM64 desktop validation remains outstanding. Linux ARM64 was
checked natively on Omarchy/Hyprland on RTX Spark, including real Nemotron 3.5
Lightning/vLLM text and tool calls, UI Stop and saved-setting restart checks.
See [Linux setup](docs/LINUX-PREVIEW.md): the Python/CUDA/vLLM runtime and
checkpoint are configured separately, not bundled. Linux x64 remains untested.
macOS ARM64 was checked on an Apple Silicon Mac: actual UI/native modules,
Keychain persistence across restart, a bounded coding task with a real model,
and Stop followed by a new task. The model for this test ran on the Windows
host over a loopback SSH tunnel; this is not a Mac GPU benchmark. macOS Intel
is not built or validated in this update. The previous macOS 2.4.0 release
remains available separately and does not contain these repairs.
Close Relay AI before upgrading, then use the installer for your computer's
architecture and keep the existing installation folder. Your profile, bots,
settings, chats and workspace files are retained. Windows installers are
unsigned. Mac packages are ad-hoc signed and not notarized by Apple; saving
encrypted keys requires normal macOS Keychain permission.

All replacement packages use runtime source
`25d0930d6c21ce094a07be136755770dba132c3e`. Their build identifiers are:

| Package | Build identifier |
| --- | --- |
| Windows x64 / ARM64 | `vViY7qi-qstsX_oVaIbqJ` |
| Linux ARM64 | `PQ8nhlDTmgG5oOL-A1ZaE` |
| macOS ARM64 | `y-RsKMCdXV9ydp7Soc2nk` |

The original `v2.5.0` tag is retained. Its automatic source archive predates
these repairs; use the runtime commit above or current `main` for repaired source.

### Updated 2.5.0 packages — 9 November

- Coding continuations retain the user's original requirements and later
  corrections through delegation and context compaction. Completion checks
  distinguish working behavior from a successful build alone.
- Development servers use managed background commands with recorded shutdown.
  The final actual Windows coding test verified repair, HTTP checks and cleanup
  through Spark → Mia → Spark without clicking Continue.
- Linux Local models includes Hugging Face search/download and vLLM controls.
  Startup displays loading progress and retains bounded failure diagnostics;
  Advanced accepts a compatible compiler pair and CUDA location. Model weights,
  Python, CUDA and vLLM are configured separately from the app.
- Linux's persistent profile keeps encrypted connections across app restarts.
  Native window controls and the Relay desktop icon are included.

Read the [measured repair validation](docs/reports/REPAIR-VALIDATION-2026-11-09.md)
for the exact builds, live tests and remaining platform limits. These packages
still report **2.5.0**: install the dated replacement to receive the repairs.

### New in 2.4.0: Team workspace and Spectre

The resizable workspace has **Team**, **Browser** and **Code & files** tabs.
Team shows actual assignments, live worker status, returned results and retrieved
context. Selecting an agent exposes its task and source chats. Background browser
and file previews preserve your selected tab; unsaved file edits are protected.
After a worker reaches its limit, unambiguous sequential work by the same bot
reuses its card. **Previous attempts** retains earlier chats; concurrent work stays
separate. See [Team activity](docs/TEAM-ACTIVITY-PANEL.md).

The initial **Spectre** is the passive run-diagnostics view in **Run details**. It distinguishes
model waiting/output, tool execution, review, approvals, working children and
terminal states. It can flag prolonged silence, repeated steps without new
evidence and uncertain action outcomes. Silence alone does not prove failure, and
generated text alone does not prove progress. Spectre reads recorded state while
the view is open. It does **not** restart bots, reset limits, retry actions or make
background model calls. New worker attempts are decisions by the coordinator,
subject to the existing limits and permissions. See [Spectre](docs/RUN-HEALTH.md).

Advanced connection options now preserve focus and stay open while you type or
paste a URL. Settings conflict recovery and routing cancellation have readable
buttons in dark/black themes. Connections identify their service and mark local
addresses: **Ollama** on port 11434 and **llama.cpp** on port 8080 are separate
services. **Local models** manages downloaded models and the local runtime:
llama.cpp on Windows and vLLM on supported Linux systems.

Bounded, interruptible web-read retries honor Retry-After. Windows model publication
handles transient sharing conflicts without overwriting unrelated files. Expanded
mock reliability checks cover process cleanup, dispatch and tool policy; these
reports do not measure live-model quality. Existing Chrome sharing, Jev recovery,
revised-answer history, verified previews and macOS packaging fixes remain included.

### Architecture in 2.5.0

This diagram shows the coordinator, specialists, local inference queue and
independent Spectre observer. See the measured validation above for tested scope.

![Relay AI development architecture: coordinator and specialists, local inference queue, implementation and verification loop, persisted context, advisory Jev and a separate Spectre observer](docs/images/relay-ai-architecture-spectre-en.png)

The desktop main process still hosts the backend. **Spectre now also runs a
separate read-only observer**, checking app responsiveness and bounded run-state
snapshots even when Run details is closed. The app can restart that observer;
Spectre does not automatically restart the app or resume interrupted tasks.

The harness shares a **local inference queue** across bots: one active model
request per loopback server by default, with explicit configuration overrides.
This does not guarantee VRAM fit or change default cloud concurrency. Coding work
returns to the owner for source inspection and ordinary verification; failed
checks feed repairs under the existing progress, Stop and permission controls.
Bounded context retention carries original requirements, current source evidence,
recorded failures and review checkpoints. **Jev remains advisory.**

See [Spectre and its limits](docs/RUN-HEALTH.md),
[local inference admission](docs/reports/LOCAL-INFERENCE-BUDGET-2026-11-04.md),
[context and verification changes](docs/reports/CODING-INPUT-RETENTION-2026-11-05.md), and
[diagram notes](docs/images/relay-ai-architecture-spectre-en.md).

### New in source after 2.4.0: bot memory and shared project knowledge

Finished runs have a **Memory** footer showing what each participating bot
actually saved. Bots can recall relevant prior notes and source-linked learned
procedures; procedures still require fresh checks when reused. In a bot's
**Instructions → Memory & history**, **Shared project knowledge** lets you add
conventions for every bot working in the same folder or explicitly share a bot's
workspace note. Personal bot notes remain separate. This source update does not
change an already installed 2.4.0 application.

See [persistent learning](docs/reports/PERSISTENT-MEMORY-2026-11-01.md),
[shared knowledge and forgetting](docs/SHARED-PROJECT-KNOWLEDGE.md), and
[real runtime evaluation](docs/reports/MEMORY-EVALUATION-2026-11-02.md).

### Task limits

Long tasks can run without a fixed request or time limit. Existing saved limits
are retained: to change them, open **Settings → Agent → Advanced settings**, choose
**Remove request and time limits**, review **Apply the request limit to unfinished
tasks too**, and save. This sets task requests and run time to `0` (unlimited),
and attempt rounds to `0` (Auto); it does not restart a stopped task or remove
model context limits and approval requirements. Delegated consultation workers
currently have a separate five-minute time limit. Creating a new worker attempt
does not reset the parent task's allowance.

Use **Chrome** to connect your browser tab, **Screenshot** for a single image, or
the **Share screen** icon for a window or display. After updating the Relay Tab
extension files, choose **Reload** in `chrome://extensions`; saved pairing can
be kept. See the [Chrome tab guide](docs/CHROME-TAB-CONTROL.md).

Windows x64 and ARM64 payloads are checked separately. An architecture/payload
audit does not prove native execution on the other architecture. macOS packages
are built on native Mac hosts; validation details accompany the release.

Fixer joins the default team with read-only computer diagnostics and individually
approved repairs. Task-transfer suggestions let you keep the current bot/model,
and **Settings > Connections > Tailscale** connects to remote model servers.

Continuing development on another computer: start with
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

Open **Settings → Connections** to configure your own model service and credentials.
Choose a working folder at the bottom of the sidebar. New installations use
`Spark Workspace` in the current user's home directory. No developer credentials,
chat history, personal memory, models or external skills are distributed.

Keys you save (connections, Jev, search, Hugging Face, MCP servers) are encrypted
with the operating system's key store (DPAPI on Windows, Keychain on macOS) in
`config.secrets.json` in your profile (a key in an MCP server's address or
arguments in `config.secrets.mcp.json`); `config.env` keeps only a
`saved-encrypted:NAME` marker for each. This protects a copied profile or backup
and the file read as text, not against another program running as you, which can
ask the OS to decrypt them; a model's command that reaches for these files or that
decryption asks for your approval even in Auto mode. Keys do not move with a
copied profile, and do not delete the profile's `Local State` file: it holds the
key that opens them. To remove a key by hand, leave `NAME=` empty rather than
deleting the line. Version 1.0.6 and older cannot read them: in 1.0.6 enter
again only the keys you need there; the others are kept and come back when you
return to this version. MCP servers that need a token or environment values do
not start or authenticate in 1.0.6, and a scheduled task that runs there on a
connection with a saved key fails and, after three failures in a row, stays
paused until you resume it. Settings → Diagnostics says how keys are kept.

Model providers and optional integrations require their own access. Local model
setup supports llama.cpp on Windows x64/ARM64 and vLLM on compatible Linux
systems; the Linux ARM64 flow is validated on RTX Spark. Other systems can use
an existing local or remote inference server. Managed Node/Python development runtimes currently
target Windows; on macOS install the needed development tools separately.

### Ollama web search

In **Settings → Jev, X & search → Web search**, choose **Ollama**, enter an
[Ollama account API key](https://ollama.com/settings/keys), optionally use
**Test Ollama search**, then **Save settings**. Search works independently of
the selected chat model. It uses Ollama's hosted search service and sends the
search query to ollama.com; a local Ollama server alone does not provide it.
The connection test sends one sample query without saving the draft. The key is
stored server-side and never returned in settings responses or sent to the chat model.

For environment configuration use `SEARCH_PROVIDER=ollama` and
`SEARCH_OLLAMA_KEY=...`. See the [Ollama web search API documentation](https://docs.ollama.com/capabilities/web-search).

### Google Workspace

**Settings > Accounts and MCP** combines Google account setup and existing MCP
servers. Connect a Google account using your own Desktop OAuth client, choose
Gmail, Drive and Calendar, then grant access to specific bots. The desktop app
opens Google sign-in in your browser and encrypts credentials using OS storage.

Agents can search Gmail, read threads, search Drive, read Google Docs/plain text,
and read calendar events. They can prepare reply text in chat; sending, mailbox
drafts and Google document edits are not included yet. Account-derived chats use
the selected bot's model and retain their sources in local history. See the
[Google Workspace setup and behavior guide](docs/GOOGLE-WORKSPACE.md).

Available from **1.0.2**. Update an older installed app to use these controls;
pulling source alone does not update its executable.

### Agent improvements in 1.0.3

X research uses bounded provider passes and a shared run allowance, leaving time
for a useful summary. Response generation respects saved limits where context
capacity permits, with complete incremental coding steps and bounded recovery.
Workers can receive and view actual image pixels. Their live consultations appear
under the receiving bot, with links back to the parent task. Recognized requests
can suggest a suitable specialist before starting; the user confirms the switch
or keeps the current bot. See the [release notes](docs/releases/RELEASE-1.0.3.md).

### Desktop improvements in 1.0.2

Local template-based models receive correctly ordered system instructions,
including a fix for Qwen's "System message must be at the beginning" rejection.
Downloaded run records retain the provider's terminal error. Clipboard images
can be pasted as attachments; prose blocks keep Copy without code-review controls.
Bot settings keep Save visible in smaller windows, working/completed indicators
reflect the latest task, and selected text remains readable in both themes.

Each bot has separate memory notes, an automatic-learning switch and a task
journal. Optional Obsidian backups retain bot-specific history. Google-derived
conversations keep source permissions and use metadata-only journals; their
content is excluded from automatic memory and history backups. See the
[release notes](docs/releases/RELEASE-1.0.2.md) for the X search and packaging changes.

The current development branch adds a collapsed **Memory** footer to each run,
showing what each participating bot actually saved, including working procedures.
Recall follows the current request; optional meaning-based selection, evidence
checks, Archive/Restore and validation are described in
[persistent bot memory](docs/reports/PERSISTENT-MEMORY-2026-11-01.md).

### Local models

On **Linux**, Local models manages a Hugging Face/Safetensors library and a
configured **vLLM** server. Get models supports search and downloads; Installed
shows startup progress and server controls. Advanced holds the runtime,
compiler/CUDA settings and diagnostics. Follow [the Linux setup guide](docs/LINUX-PREVIEW.md)
for the separate Python/CUDA/vLLM prerequisites and the tested RTX Spark setup.

#### Windows: llama.cpp and GGUF

**Settings > Local models** has three views under one row that stays in place
while the page scrolls (in a very short window it scrolls with the page). The
model menu's **Local · llama.cpp** group opens it with **Manage local models**.
**Installed**, the default once anything is installed, starts with what runs
now: the model and its port, the only **Reload** and **Stop**, the **Server
context window** with one line on what limits it (**What limits it** opens the
full table), and the model's measured speed (the medians Diagnostics shows).
With no model running, the card shows only the window the next Load starts
with. The window saves as soon as it changes, here or on the Local · llama.cpp
connection, and applies at the next Load; Reload is highlighted while the
running server still has the old one. The window is kept on that connection:
changing it before the first Load adds the connection, as the first Load
would, and the model menu lists it as unavailable until a model loads. Each
save also writes `LLAMA_MAX_CTX` in config.env as a copy of the window, which
older versions of the app start the model with.
Each installed model has one action (**Load**, or **Running**) and **Details**
with image support, the file and Delete. **Get models** shows transfers and
their results, two recommendations, Hugging Face search and GGUF files already
on this computer; **Review download** is a step in place with the memory and
disk check. **Advanced** holds the llama-server path, the Hugging Face token,
the library folder and the transfer history.

Loading a downloaded GGUF also adds its **Local · llama.cpp** connection to the
model picker, or reuses an existing OpenAI-compatible connection at that address.
Other connections and unsaved Settings edits are preserved. On older builds,
if a model says **Serving** but is missing from the picker, add a **llama.cpp**
connection in **Settings > Connections** (default `http://127.0.0.1:8080/v1`),
save, then refresh the model picker. The default Ollama connection uses a different
port and does not list models loaded by llama.cpp.

The last successfully loaded model is restored when the app starts. **Stop**
disables that restoration until another successful **Load**. Reload waits for
the previous server to exit, and Stop also cancels loading. A model is shown as
serving only after it answers with the expected model; startup and later failures
remain visible in Local models. Restoration preserves the selected chat provider
and never downloads a missing runtime or replaces a server started elsewhere.

llama.cpp turns the tool schemas into a grammar, and some builds reject the
catalog before generating a token (`Failed to initialize samplers: failed to
parse grammar`). The app therefore sends a detected llama.cpp server a projection
without counted bounds; the bounds stay enforced in code. If a model still
rejects it, run `node scripts/llama-grammar-check.mjs http://127.0.0.1:8080/v1`
from a source checkout to see which tool the loaded model refuses; the script is
not part of the installed app.

### Hugging Face model suitability

Before downloading a model, **Settings > Local models** checks the selected
variant against RAM, GPU memory and free disk space. Complete shard sets and,
where supported, context-cache memory are included. Oversized variants are marked
**Not recommended for this computer**, with smaller alternatives and an explicit
download-anyway choice. Unknown hardware/metadata remains unverified. This is a
memory estimate, not a speed benchmark; see [checks and limits](docs/MODEL-COMPATIBILITY.md).

## Bot workspaces and cron

Select a bot in the header menu or **Your team**. The sidebar shows that bot's conversations;
**Tasks** opens its schedules. The settings icon beside the bot configures its
name, emoji/initials or generated avatar, color, personality, model connection and allowed
teammates. **+ Bot** adds a profile. The model picker changes the selected bot's
model, without changing other bots. Existing chats belong to Spark.

Bots can hand a conversation to an allowed teammate, with a visible transfer and
an avatar on every reply. They can also request parallel research/reviews from
named teammates and arbitrate their returned evidence. Teammates use their own
configured models; defaults inherit the current model. Workspace, the SOUL/USER
profile and tool approvals remain shared. Memory notes, learning preferences and
journals belong to individual bots. See [autonomy and bot behavior](docs/AUTONOMY.md).

Click **+ Task**, create a task, and choose **Cron (calendar schedule)** for a
five-field expression such as `0 9 * * 1-5` (weekdays at 09:00). Choose its time
zone and check the upcoming dates. Clicking a schedule above the chat opens its
editor. App and computer must remain running; this does not install an OS service.

**Bot settings > Profile > Change avatar** creates a preview with the configured image
service. Select **Use this icon**, then save the bot. Only a small 96 x 96 PNG is
stored; existing avatar display sizes stay the same.

**Settings > Bots & tasks transfer** exports/imports all bot and schedule
configuration, including icons and teammate links. Import checks destination
models, local folders and shared dependencies, explains fixes, and offers model
and folder mappings. Copies are the default; updating matching IDs preserves
history. Explicit confirmation is required and all imported tasks stay paused.
Keys, chats, memory, model weights, skill files and workspace files are excluded.

## Develop

Continuing on another computer or with another coding agent? Start with
[AGENTS.md](AGENTS.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the code map and the
request path, and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for setup and engineering rules.

Use Node.js 22.13+ (Node 24 LTS recommended) and npm:

```sh
npm ci
npm run dev -- --port 3210
```

The dev server listens on `http://127.0.0.1:3210` only: its development perimeter has no secret
([HTTP-PERIMETER.md](docs/HTTP-PERIMETER.md)), so keep `-H 127.0.0.1` in the `dev` script.

Configuration is optional through the app's Settings, or copy `.env.example` to
`.env.local` for local development. Never commit credentials or user databases.

```sh
npm test
npm run typecheck
npm run build
npx electron .
```

The installed app does not run on the `node` that runs these commands: its server
runs on Electron's own Node (24.21 in Electron 44.4), and the two behave
differently in places (on 24, `fs.rmSync` with `recursive` deletes what a junction
inside the folder points to). A git worktree whose `node_modules` is a junction to
the main checkout's is such a folder: remove the junction itself (`rmdir
node_modules`) before deleting the worktree, or a tool on Node 24 empties the shared
`node_modules`. `npm test -- --electron-node` runs the suite on
Electron's Node; use it before a release. `npm run typecheck` also checks the
desktop JavaScript listed in `tsconfig.checkjs.json`, and `npm run lint` applies
the promise rules to `electron/` and `extensions/`.

Tests use isolated storage and mock providers; they do not establish the quality of
a particular external model. The Electron UI checks open the real app on fixtures
through Playwright, a devDependency (only its `_electron`, so no browser download).
Build once, then run them in turn against that build:
`SPARK_BUILD_DIR=.next-check npm run build`, then
`SPARK_BUILD_DIR=.next-check npm run test:ui`. Name checks to run only those
(`npm run test:ui -- chat`); `npm run test:ui -- --list` shows which run by
default, which only when named, and which need a packaged EXE or other input.
Run them, and the real-Chrome `scripts/check-chrome-*.mjs`, outside a coding
agent's sandbox: sandboxed Chromium cannot reach `%APPDATA%` and leaves folders
with garbage names in its working folder. Every check therefore starts Electron
in a folder of its own run, usually the profile (pass `cwd: launchFolder(...)` from
`tests/helpers.mjs` to `_electron.launch`; `tests/repo-hygiene.test.mjs` fails a
launch whose cwd is not such a folder), the test shell
(`scripts/ui-shell.cjs`) runs without spellcheck, and the Chrome checks run from
their own `tests/.tmp` run folder.
The GitLab pipeline has a `verify` job (lint, suite, type check) for a Windows
ARM64 runner. No runner is registered yet, so it is manual: start it from the
pipeline once one is (docs/WINDOWS-ARM64-RUNNER.md).
The GitHub **Verify harness** workflow can also be started with
`platform=windows-11-arm`; it partitions the complete suite across four native
ARM64 jobs. These Node/native checks are separate from desktop UI validation.

### Logs

The app writes JSON lines to `logs/spark-chat.log` beside its database, on
Windows `%APPDATA%\spark-chat\logs\`. Entries cover run start and end, tool
failures, provider rejections and fallbacks, approvals, scheduler claims and
local model lifecycle. Prompts, message text, command lines and provider
response bodies are never written; known credential shapes in the remaining
fields are masked. The file rotates at 5 MiB with three archives kept.
`SPARK_LOG_LEVEL` (`debug` adds one line per provider request; `info` is the
default; `warn`, `error`) and `SPARK_LOG_DIR` (an empty value disables the
file) adjust it.

## Build installers

```sh
# On Windows: separate x64 and ARM64 installers
npm run dist

# On macOS: separate Apple Silicon and Intel DMG/ZIP packages
npm run dist:mac

# Build only one architecture
npm run dist -- --arch=x64
npm run dist:mac -- --arch=arm64
```

The release process builds into `.next-release`, stages an explicit set of runtime
files, installs the target architecture's locked native dependencies with integrity
verification, checks for private data/known build credentials, then writes artifacts,
file manifests and `SHA256SUMS.txt` to `dist/`. It leaves the normal `.next` app build
and user profiles intact. `--skip-build` reuses a release build for retrying
packaging, and is refused unless that build's stamp names this version and the same
runtime sources. Each manifest records the commit and BUILD_ID it was built from;
[releasing](docs/RELEASING.md) describes the versioned prepare/deliver scripts.

Nothing removes local builds by itself: preview stages in `.release`, `.next-*`
builds, old installers and test folders stay until deleted, at about 1 GB per
stage. `npm run clean:builds` lists what could go and how much space it would free,
and deletes nothing; `npm run clean:builds -- --delete` deletes exactly that list.
It always keeps `.release/chrome-browser-build`, `.next-preview` (which
`Start-Local-Fix.cmd` runs, however long ago it was built), the newest release
stage, every file directly in `.release` (handoff ZIPs, proofs), every proof JSON,
folders with a `.git`, and anything changed in the last three days. The header of
`scripts/clean-local-builds.mjs` has the full rules.

Windows test packages are unsigned; Mac previews use ad-hoc signing without Apple
notarization. Trusted publisher signing/notarization for wider deployment
requires the relevant publisher credentials and a macOS build host for Apple.
The supplied GitLab pipeline has manual Windows/macOS packaging jobs; configure
runner tags and prerequisites before using them. See [release notes](docs/RELEASING.md).

On your Mac, clone/download this repository, install Node.js 24 LTS if needed,
then run `bash scripts/build-macos.command` from the repository folder. It installs
dependencies, runs checks, builds both Mac variants and opens the output folder.

## Scope

- Scheduled tasks require the app/server running and an awake computer.
- Workers use the selected teammate's model and share the workspace, can only
  read/search, and return findings to the main agent, which performs authorized changes.
- File tools enforce workspace paths. Shell commands run as the current user;
  they are not an OS sandbox. Choose the approval mode appropriate to the task.
- In **Auto** approval mode a command that ends other processes, deletes outside
  the working folder, powers the computer down, changes disks or the registry, or
  rewrites Git history still pauses for a one-time approval, with the matched text
  shown. This is a heuristic over the command text, not a sandbox; ordinary build,
  test and in-workspace cleanup commands keep running unattended.
- Recognizable OS scheduled-task and service mutations require individual approval
  in both approval modes, including commands in runnable workspace files. Managed
  background commands are the supported way to run a server during a task; this
  command inspection does not contain arbitrary programs or broker calls.
- Provider usage, including workers, can incur charges. No paid service access,
  downloaded models, external browser CLI or third-party skill is bundled.

See [autonomy behavior and limits](docs/AUTONOMY.md) and
[research provenance](docs/reports/RESEARCH-NOTES-2026-09-19.md). This repository is currently
`UNLICENSED`; no public redistribution license is granted.

The [original Google Workspace proposal](docs/reports/GOOGLE-WORKSPACE-PROPOSAL-2026-09-21.md)
records the broader design and later phases beyond the first implementation.
