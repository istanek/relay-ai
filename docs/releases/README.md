# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. For how the application works
now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased

The source is ahead of 2.7.0 by the changes below. A change made after a release is listed here until the next one.

- **A round trip proves a behavior.** The verifier looks at the page before each step that uses its controls, not
  only at the fresh page. A check that changes something and returns it ("press End, click Reset, read 50") now
  counts as proof that the last step works; before, it was set aside as already true before its steps. A state
  that only a reload brings back, and a value that no step changes, still do not count
  ([HARNESS.md](../HARNESS.md), "Already true before the steps").
- **A check fills a slider, a date and a colour.** `fill` in a browser check now takes the same fields as the
  browser tool's `fill`: the value of a range, date or colour input is set in one move and the page receives the
  `input` and `change` events. Before, such a step was refused and the check had to press keys instead, which is a
  different interaction: three presses of an arrow are three moves, not one move of 3
  ([HARNESS.md](../HARNESS.md), section 4, the steps).
- **A wrong check is settled by the coordinator, before code changes.** After a failed verification the coordinator
  is told to replace a check that is itself wrong before it dispatches the next batch, and the worker's assignment
  says that a check can be wrong too: when a check and the assignment or the user's request disagree, the worker
  hands both back. In a live run the coordinator named its wrong checks, dispatched first, and the worker rewrote a
  correct page to pass them ([HARNESS.md](../HARNESS.md), section 10, "Assignment").
- **A coding worker repairs what its own check finds.** A failed `verify_task` no longer ends the worker's batch.
  The worker fixes what belongs to its batch and verifies again; before, every failure went back to the coordinator
  and cost a review and a new batch. The batch ends when the checks pass, when the same checks fail twice in a row,
  or when the worker answers ([CODING-ORCHESTRATION.md](../CODING-ORCHESTRATION.md), "A batch ends").
- **A coding task that keeps failing the same checks stops.** When two batches in a row end with the same checks
  failing, the coordinator is warned; after three, no further worker starts until a check is corrected or the user
  writes something new. Continue does not start the count again ([HARNESS.md](../HARNESS.md), "Repair limit and
  dead-end detection").
- **A failed verification is not repeated on unchanged work.** Each verification is saved with a digest of what it
  ran on. An answer given after a failed `verify_task` used to run the same checks again whenever a required file
  did not exist yet or the task had source checks; now it does not, for every role
  ([HARNESS.md](../HARNESS.md), "Currency").
- **A coding coordinator is not pointed at a check it cannot write.** What a requirement still needs is said in
  the checks its contract takes: for a coding task the sentence no longer offers a command. In a live run the
  coordinator wrote the command check it was offered and lost a round to the refusal
  ([HARNESS.md](../HARNESS.md), "What can prove a requirement").
- **A requirement's kind can be corrected.** A requirement the agent recorded as a behavior, but which is about
  how a file is written ("the total is computed, not written as a constant"), could never be proven: nothing done
  with the page shows it, and a check of the file did not count for a behavior. The agent now corrects such a
  requirement to an artifact with a reason; the requirement's text stays fixed, and the correction is shown with the
  result. In three live runs the agent got around the old rule, the last time by adding an attribute to the page
  ([HARNESS.md](../HARNESS.md), section 3, `revise_checks`).
- **A page's checks are written once the page exists.** The coordinator of a coding task records what you asked
  for before it sends the work out, and writes its browser checks of a new page after the worker has returned and
  it has read the page. Before, it wrote them first and invented the page's ids and structure for them: in a live
  run the worker spent its whole batch on checks that were themselves wrong, and a page with every item struck
  through passed, because the coordinator had asked for an element a check could find. The checks are not right
  more often this way; the wrong ones no longer reach the worker or shape the page. A page that already exists is
  read first, and its checks may still come before the work ([HARNESS.md](../HARNESS.md), section 10, "When the
  checks are written").
- **The browser tool says when it set a value.** After `fill` on a slider, a date or a colour the reply reads
  "Set e1 (slider: Design) to '60'" instead of "Typed 2 characters into e1": the value is set in one move, and a
  reply about typing read as if the slider had not moved ([BROWSER.md](../BROWSER.md), "Typing").

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
| 2.7.0 | 2026-11-19 | After the live test of 2.6.0: browser checks press the navigation keys, one list for correcting checks, a notice for a request a broken connection cut off, and Linux vLLM context presets. Underneath, one registry of tool permissions, one place for how a run ends, and contract limits defined once. | [notes](RELEASE-2.7.0.md), [tester guide](TESTING-2.7.0.md) |
| 2.6.0 | 2026-11-12 | The harness rebuilt around a contract: fixed requirements, a ledger of checks that can be corrected with a reason, one completion decision, and a closing answer at a limit instead of a failed run. Specialists that write assigned files, several browser actions per call, and the source organized into folders with its documentation. | [notes](RELEASE-2.6.0.md), [tester guide](TESTING-2.6.0.md) |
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
