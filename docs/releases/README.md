# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. For how the application works
now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased (after 2.5.0)

The source is ahead of the published 2.5.0 packages (the repair update of 9 November 2026); `package.json` still
says 2.5.0. What the source contains that those packages do not:

- **Harness core in `lib/harness/`.** The rules that decide when a task is finished are pure modules: the check
  vocabulary (`checks.ts`), the task contract (`contract.ts`), the completion decision (`completion.ts`), token
  budgets (`tokenBudget.ts`) and tool-argument validation (`arguments.ts`).
- **Check ledger and `revise_checks`.** Requirements are fixed once work starts, and checks are a ledger:
  `revise_checks` adds a check or replaces a wrong one with a stated reason, and the replaced check stays visible as
  superseded.
- **Specialist role.** `delegate_tasks` with `outputs` runs a teammate as a specialist that writes exactly the named
  files; without `outputs` the teammate is a consultant that reads, researches and uses the browser, and changes no
  file.
- **Browser calls.** One `browser` call can carry several actions (`steps`) and can name an element by a CSS
  `selector`; a browser check that passes although it was already true before its steps ran says so.
- **Closing turn.** A model response that is still unusable after its one recovery closes the run with one answer
  without tools, judged on the recorded evidence, instead of failing the run.
- **Verification reports.** A failed check is named by its contract id, a browser check whose page never answered
  says which phase timed out, and a specialist's work is counted by the files it wrote.
- **Teammates in the chat.** A teammate's approval request appears in the chat that delegated it, the chat shows what
  a teammate is writing on its step, and a tool call a model writes as text is folded away instead of shown as the
  answer.
- **Session record.** Every way the desktop app can end is written to the log, and a session that was killed is
  reported by the next start.
- **Architecture ratchet.** `scripts/architecture-metrics.mjs` measures the structure of the source (function
  length, import cycles, SQL outside the data layer, hand-written tool lists, broken documentation links) and
  `tests/architecture-budget.test.mjs` fails when a metric gets worse than `scripts/architecture-baseline.json`.
- **Folder layout of `lib/`.** The runtime modules moved from one flat folder into folders by area (`agent`, `tools`,
  `team`, `models`, `review`, `prompt`, `memory`, `integrations`, `storage`, `security`, `platform`, `client`, next to
  `harness`); only `lib/types.ts` stays in the root.

The current design is described in [HARNESS.md](../HARNESS.md) and [ARCHITECTURE.md](../ARCHITECTURE.md).

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
| 2.5.0, repair update | 2026-11-09 | Replacement packages under the same version: a continued task keeps the user's instructions through compaction and delegation, development servers run as managed background commands, Linux vLLM shows startup progress and keeps diagnostics, and macOS ARM64 packages are added. | [notes](RELEASE-2.5.0-REPAIR-2026-11-09.md) |
| 2.5.0 | 2026-11-08 | Completing longer coding tasks with the coordinator in charge: workers hand back their changes and check results, the coordinator reviews and assigns the next batch. Managed vLLM on Linux ARM64. | [notes](RELEASE-2.5.0.md), [tester guide](TESTING-2.5.0.md) |
| 2.5.0-rc.1 | 2026-11-04 | Windows release candidate: task ownership, completion evidence, recovery, one active request per local model server, and a team view that follows the recorded work. Bot memory and shared project knowledge. | [notes](RELEASE-2.5.0-rc.1.md), [tester guide](TESTING-2.5.0-rc.1.md) |
| 2.4.0 | 2026-10-30 | The tabbed team workspace (Team, Browser, Code & files), the collaboration map and Spectre run diagnostics. | [notes](RELEASE-2.4.0.md) |
| 2.3.0 | 2026-10-23 | Jev review recovery and revised answers, visible coding workers and reviewers, browser-based acceptance checks, and a macOS Apple Silicon installer. | [notes](RELEASE-2.3.0.md) |
| 2.2.0 | 2026-10-22 | Work in the user's own Chrome tab, coordinated coding, longer tasks without repeated Continue, Stop and recovery after a lost connection. | [notes](RELEASE-2.2.0.md) |
| 2.2.0-preview.1 | not tagged | A preview of 2.2.0 without installers: Chrome tab control with Relay in front, audit fixes, safer handling of web pages, mail and MCP servers. | [notes](RELEASE-2.2.0-preview.1.md) |
| 2.1.0 | 2026-10-16 | Screenshots and a shared screen for Fixer, bounded advisory help from Jev, clearer model export and download failures. | [notes](RELEASE-2.1.0.md) |
| 2.0.0 | 2026-10-14 | The Focused chat interface in the main app and the standalone Fixer. | [notes](RELEASE-2.0.0.md) |
| 1.9.0 | 2026-10-14 | The application becomes Relay AI. A complete standalone Fixer export, chat search, and local models that load only when asked. | [notes](RELEASE-1.9.0.md) |
| 1.8.0 | 2026-10-13 | Fixer joins the default team, a suggested transfer lets the user keep the current bot and model, and remote models connect over Tailscale. | [notes](RELEASE-1.8.0.md), [tester checks](TESTING-1.8.0.md) |
| 1.7.0 | 2026-10-12 | Automatic routing of a task to a specialist, and coding as one visible sequence: plan, implement, review. | [notes](RELEASE-1.7.0.md) |
| 1.6.0 | 2026-10-11 | Answers are read aloud while they are written, Jev advises without rewriting the answer, and research reviews show the claim beside its source passage. | [notes](RELEASE-1.6.0.md), [earlier changes on main](RELEASE-1.6.0-HISTORY.md) |
| 1.5.0 | 2026-10-08 | An attachment in an earlier turn is shortened instead of the turn being dropped, ComfyUI is listed among the MCP servers, and the file picker offers every readable type. | [notes](RELEASE-1.5.0.md) |
| 1.4.2 | 2026-10-07 | The status line says what the model is doing, an expensive attachment says so before it is sent, and a restarted model server is not assumed to be the same one. | [notes](RELEASE-1.4.2.md) |
| 1.4.1 | 2026-10-06 | One fix: the engine section also shows for a llama.cpp build placed by hand. | [notes](RELEASE-1.4.1.md) |
| 1.4.0 | 2026-10-06 | Backups can be restored, the llama.cpp engine can be updated, and a failed edit says what is wrong. | [notes](RELEASE-1.4.0.md) |
| 1.3.0 | 2026-10-06 | The transcript shows the work as it happens, replies follow the user's language, conversations are backed up daily, and the summary of a long conversation is kept even when it is cut off. | [notes](RELEASE-1.3.0.md) |
| 1.2.0 | 2026-10-05 | A splash window at start, exports filed by bot, Spark can build a teammate, and approvals are answered where they are asked. | [notes](RELEASE-1.2.0.md) |
| 1.1.0 | 2026-10-02 | Prompt-cache reuse for local models, the server context window and reasoning budgets chosen in the app, messages typed while the agent works, saved keys encrypted at rest, a rebuilt Local models page and the built-in browser. | [notes](RELEASE-1.1.0.md) |
| 1.0.6 | 2026-09-23 | Tool groups per bot, a Diagnostics tab in Settings, and recurring schedules that survive a failed hour. | [notes](RELEASE-1.0.6.md) |
| 1.0.5 | 2026-09-23 | The agent loop split into modules, a measured Jev review, bots that schedule their own tasks, the default team, and commands that ask even in Auto mode. | [notes](RELEASE-1.0.5.md) |
| 1.0.4 | 2026-09-22 | Task recovery across handoff and Continue, Google Workspace and Gmail fixes, and local image support. | [notes](RELEASE-1.0.4.md) |
| 1.0.4-rc.1 | not tagged | The local candidate that preceded 1.0.4: persistent task identity and handoff continuation (Czech). | [notes](RELEASE-1.0.4-rc.1.md) |
| 1.0.3 | 2026-09-21 | Bounded X research, response limits that respect the saved setting, images for delegated workers, visible consultations and specialist suggestions. | [notes](RELEASE-1.0.3.md) |
| 1.0.2 | 2026-09-21 | Google Workspace accounts (Gmail, Drive, Calendar; read and search) and desktop fixes. | [notes](RELEASE-1.0.2.md) |
| 1.0.1 | 2026-09-21 | Bot workspaces with their own chats and models, cron schedules, export and import of bots and tasks, local-model fixes. | [notes](RELEASE-1.0.1.md) |
| 1.0.0 | 2026-09-21 | The first internal tester release. | [notes](RELEASE-1.0.0.md) |

Validation reports of individual releases are in [../reports/](../reports/); the release procedure is in
[RELEASING.md](../RELEASING.md).
