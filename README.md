# Relay AI

Relay AI is a local-first desktop assistant for 3D scenes, programming, research, documents and files. It is an Electron
application whose interface and server (Next.js) both run on the user's computer. A team of bots, each with its own
persona, model connection and tools, works in a folder the user chooses. The models are local (llama.cpp, vLLM,
Ollama) or remote (any OpenAI-compatible endpoint, Anthropic). Tools that change files, run commands or reach
outside the computer ask for approval according to the selected mode. An agent harness records what was asked as a
contract of requirements and checks, runs the checks, and treats work under a contract as complete only when they
pass on the current files.

[3D workflows](docs/SCENE-WORKFLOW.md) cover editable Blender scenes, static transfers to Unreal Engine and optional RealityScan reconstruction.

## Status and platforms

The current release is **4.0.0**. See the [release notes](docs/releases/RELEASE-4.0.0.md) and the
[tester guide](docs/releases/TESTING-4.0.0.md). The [release index](docs/releases/README.md) lists every earlier
release.

| Platform | 4.0.0 package | Notes |
| --- | --- | --- |
| Windows ARM64 | Installer | Unsigned. Built on Windows ARM64; desktop checks ran on this platform. |
| Windows x64 (Intel/AMD) | Installer | Unsigned. Cross-built on Windows ARM64 and checked for its target architecture; native validation of this package is outstanding. |
| macOS (Apple Silicon, Intel) | Built separately | Packages are built on macOS and added to the release once checked there; until then the latest are 2.7.0 for Apple Silicon and 2.4.0 for Intel. Ad-hoc signed, not notarized by Apple: [macOS guide](docs/MACOS-PREVIEW.md). |
| Linux ARM64 | Built separately | Packages are built on Linux ARM64 and added to the release once checked there; until then the latest is 2.9.0 (AppImage, tar.gz). Unsigned. vLLM, Python, CUDA and model weights are set up separately: [Linux guide](docs/LINUX-PREVIEW.md). |
| Linux x64 | None | Not built or tested. |

Packages, checksums and package manifests are published on the project's GitLab releases and on the
[GitHub release](https://github.com/istanek/relay-ai/releases/tag/v4.0.0) of tag `v4.0.0`.

The Windows installers were refreshed on 2 January 2027. If you installed the original 4.0.0,
download and run the new installer. Check the refresh date in **Settings → About**.

[Telegram](docs/TELEGRAM.md) gives each agent a private chat. Pair a bot in **Agents → Settings → Telegram**.
Choose a suggested team, follow its progress, answer questions, approve individual actions and receive files.
In **Settings → Agent**,
**Hybrid agents** lets a local agent consult another model. Both features are optional and off by default.

## Install and first start

1. Install the package for your platform and architecture. The Windows installer is per-user, lets you choose the
   folder and includes the runtime, so Node.js is not needed. On macOS copy the app from the disk image to
   Applications. To upgrade, close Relay AI and install into the existing folder: the profile, bots, settings,
   chats and workspace files are kept.
2. Open **Settings → Connections** and add a model service with your own key, or load a local model in
   **Settings → Local models**. Choose a model that supports tool calls.
3. Choose a working folder with the folder control in the chat header. A new installation uses `Spark Workspace`
   in the home directory.
4. Set the approval mode in the message box (**Approvals: ask** or **auto**) and send a message.

No credentials, chat history, memory, model weights or external skills are distributed with the app; model
providers and optional integrations need their own access. The [feature guide](docs/FEATURES.md) describes the
app for someone who uses it, and the [tester guide](docs/TESTING.md) has installation details and suggested checks.

## What it does

- **A team of bots.** A new profile has six: Spark coordinates, and Elon, Einstein, Picaso, Mia and Fixer cover
  news, research, images, code and computer diagnostics. Each bot has its own persona, model connection, tool list
  and chats, and you can add your own, up to 20 in all. See [the team](docs/FEATURES.md#the-team).
- **Work moves between bots.** A new task is routed to a suitable bot, and a switch waits for your confirmation. A
  bot can hand a task over with your consent, consult up to three teammates at once (more on a connection set to
  serve several requests), or give a specialist files to produce. See [autonomy](docs/AUTONOMY.md).
- **Coding with a coordinator and a worker.** The coordinator plans, records the contract and reviews. A coding
  worker edits files and runs commands in batches and hands its changes back; only the coordinator completes the
  task. See [coding orchestration](docs/CODING-ORCHESTRATION.md).
- **A contract and its checks.** The agent records the request as requirements with checks: files, commands,
  browser steps followed by an assertion, and sources. `verify_task` runs the checks; a wrong check can be replaced
  only with a stated reason, and the old one stays visible. See [the harness](docs/HARNESS.md) and
  [coding verification](docs/CODING-VERIFICATION.md).
- **Files and commands.** In the working folder the agents list, read, search, write and edit files and run
  commands. File tools are confined to that folder. On Windows a command runs in a Job Object, so stopping a run
  stops its whole process tree. See [your files](docs/FEATURES.md#your-files) and
  [command lifetime](docs/COMMAND-LIFETIME.md).
- **Approvals.** In Ask mode, file writes, commands, MCP calls, installs and bot changes wait for your approval.
  Auto mode runs them and still stops for a command that reaches beyond the task. See
  [approvals](docs/FEATURES.md#approvals-what-it-asks-before-doing).
- **Web and browser.** Web search, X search, page fetch, and a built-in browser that the agent drives while you see
  the page, with a request policy enforced at the network. See [the built-in browser](docs/BROWSER.md).
- **Your Chrome tab and screen.** Through the Relay Tab extension the agent reads a tab of your own Chrome and, when
  you allow it, controls it. A window or a display can be shared as images. See
  [Chrome tab control](docs/CHROME-TAB-CONTROL.md).
- **Google Workspace.** Grant read, write and delete access per account, service and agent. Changes need approval
  unless covered by a saved task cleanup rule. See [Google Workspace](docs/GOOGLE-WORKSPACE.md).
- **X API.** Select an agent in **Settings → Search** and enter an app-only Bearer Token to read public posts.
  Requests can incur usage charges.
- **Models.** Local models managed by the app (llama.cpp with GGUF files, set up automatically on Windows; a vLLM
  server on Linux), Ollama, any OpenAI-compatible endpoint and Anthropic; remote servers can be reached over
  Tailscale. Before a download the app checks a model against RAM, GPU memory and disk space. See
  [models](docs/FEATURES.md#models),
  [model compatibility](docs/MODEL-COMPATIBILITY.md), [thinking budgets](docs/THINKING-BUDGET.md) and
  [Tailscale](docs/TAILSCALE.md).
- **Memory.** Notes and learned procedures per bot, project knowledge shared by all bots in a folder, a user
  profile, and recall of history that no longer fits the context window. See [memory](docs/FEATURES.md#memory) and
  [shared project knowledge](docs/SHARED-PROJECT-KNOWLEDGE.md).
- **Scheduled tasks.** A bot runs a prompt once, at an interval or on a cron schedule with a time zone, while the
  app is open. Ask it to edit a saved schedule in place. See [scheduled tasks](docs/FEATURES.md#scheduled-tasks).
- **Review and diagnostics.** Select Jev or a local decision model and enable routing, assistance and final
  answer review independently for each agent. Run details shows the changes, checks and usage of each run, and
  Spectre flags stalls and never restarts or replays work. See [the Jev workflow](docs/JEV-EVIDENCE-WORKFLOW.md),
  [Spectre](docs/RUN-HEALTH.md) and [the team panel](docs/TEAM-ACTIVITY-PANEL.md).
- **Extensions.** Skills and MCP servers, image generation, dictation and reading aloud, export to Obsidian, and on
  Windows a portable Fixer for a USB drive. See [skills and MCP servers](docs/FEATURES.md#skills-and-mcp-servers)
  and [the portable Fixer](docs/PORTABLE-FIXER.md).

## How it works

![Relay AI components: the desktop app with its harness (inference admission, the run context, delegation on two levels with the team board, the coding loop, what the contract and a finished result say about themselves, the limits on work without the user, the chats that go on after the app was closed, the review of commands in Auto mode and the refusal where nobody answers, scheduled tasks and reasoning control), tools, persisted state and the experience the app counts and acts on, beside the model layer, the reviewer Jev, the separate Spectre observer process and the measurement scripts](docs/images/relay-ai-architecture-2027-01.svg)

*Component overview of version 4.0.0, 2 January 2027
([notes](docs/images/relay-ai-architecture-2027-01.md)). Green boxes mark additions since release 3.7.0.*

- One Electron process hosts everything. `electron/main.js` starts the Next.js standalone server inside itself on
  127.0.0.1 and opens the window on that address.
- The interface (`app/`) reaches the server only through the routes in `app/api/`. `proxy.ts` admits only the
  app's own loopback origin and session.
- The runtime (`lib/`) is plain TypeScript. A run (`lib/agent/execution.ts`) is a loop of rounds
  (`lib/agent/llm.ts`): build the prompt from the database, send one model request, execute the tool calls it
  returns, repeat.
- A tool call (`lib/tools/tools.ts`) passes the permission of its role and the approval rules before it runs.
- When the model answers without a tool call, the harness (`lib/harness/`) decides from the recorded evidence
  whether the task is complete, must be verified now, is blocked on something the agent can still do, or stops for
  review.
- Verification (`lib/review/verification.ts`) runs the contract's checks. Browser checks run in an isolated page
  of the Electron shell (`electron/html-verifier.js`).
- Delegated teammates run as child runs under one role each (`lib/team/workerPolicy.ts`): a consultant reads and
  may use the browser, a specialist writes its assigned files, a coding worker edits files and runs commands.
- State is one SQLite database in the user profile (`lib/storage/db.ts`). Model requests go through
  `lib/models/provider.ts`, which speaks to OpenAI-compatible, Ollama and Anthropic connections.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) is the map of the system and the path of a request;
[docs/HARNESS.md](docs/HARNESS.md) describes the harness end to end.

## Develop

Node.js 22.13 or newer and npm. Windows is the main development platform.

```sh
npm ci
npm run dev -- --port 3210   # the Next.js dev server, on 127.0.0.1 only
npm run app:dev              # in a second terminal: the desktop window over that server
```

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript, including the checked desktop JavaScript |
| `npm run lint` | ESLint |
| `npm test` | Every test file; `npm test <part of a file name>` runs some of them |
| `npm run test:harness` | The mock reliability benchmark of the agent loop |
| `npm run build` | The Next.js standalone build and the bundle step |
| `npm run app` | A production build, then the desktop app from the source tree |
| `npm run dist`, `npm run dist:mac`, `npm run dist:linux` | Installers for Windows, macOS and Linux |

Tests use isolated storage and mock providers; they show that the rules work as written, not how a particular
model behaves under them. To continue development on another computer, start with [AGENTS.md](AGENTS.md) for the
commands and the rules of a change, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the code map and
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for setup, test options, UI checks, engineering rules and CI. Building
and publishing installers is described in [docs/RELEASING.md](docs/RELEASING.md).

## Documentation

| Document | Read it for |
| --- | --- |
| [docs/README.md](docs/README.md) | The map of all documentation: living documents, dated reports, release notes |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the system is built, the path of a request, the code map, recipes |
| [docs/HARNESS.md](docs/HARNESS.md) | The agent harness: contract, checks, roles, run loop, recovery, completion, verification |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Setup, commands, tests and engineering rules |
| [docs/FEATURES.md](docs/FEATURES.md) | What the app does, for someone who uses it |
| [docs/TESTING.md](docs/TESTING.md) | Testing the installed desktop app |
| [docs/HTTP-PERIMETER.md](docs/HTTP-PERIMETER.md) | The local HTTP session and what may reach the server |
| [docs/releases/README.md](docs/releases/README.md) | Every release, and what is unreleased |
| [tests/README.md](tests/README.md), [scripts/README.md](scripts/README.md) | How the test suite is organized, and what each development script is for |

## Scope, privacy and security

- **Local data.** Chats, runs, bot settings and memory are in one SQLite database in the user profile
  (`%APPDATA%\spark-chat` on Windows), with a daily backup copy of which the last seven are kept. The working
  folder is separate. Model requests go to the connection of each bot; search, page reads, Jev, Google and MCP
  servers contact their own services when they are used.
- **Keys at rest.** Saved keys are encrypted with the operating system's key store (DPAPI on Windows, Keychain on
  macOS) in `config.secrets.json`; `config.env` keeps only a marker for each. This protects a copied profile or
  backup, not against another program running as the same user, and the keys do not move with a copied profile.
- **Local HTTP only.** The server listens on 127.0.0.1 and accepts only the desktop window's session. See
  [docs/HTTP-PERIMETER.md](docs/HTTP-PERIMETER.md).
- **Not a sandbox.** File tools confine paths to the working folder. Commands run as the current user, and the
  checks on them are heuristics over the command text, not containment.
- **Always asked.** Auto mode still stops for a command that ends other processes, deletes outside the working
  folder, powers the computer down, changes disks or the registry, rewrites Git history or reaches for the saved
  keys. Changes to operating-system scheduled tasks and services ask individually in both modes. In a chat that
  holds Google content, and in a scheduled run that has read the web, commands and installs ask as well, unless you
  exempted that task in its editor.
- **Logs.** `logs/spark-chat.log` in the profile records run, tool, provider and scheduler events as JSON lines,
  and never prompts, message content, credentials or response bodies.
- **Conditions.** Scheduled tasks run only while the app is open and the computer is awake. Provider usage,
  including that of delegated workers, can be charged by the provider.

## License

Relay AI is proprietary software. `package.json` declares the license as `UNLICENSED`: the code is not licensed
for redistribution or reuse, and all rights remain with its owner.
