# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. The 3.4.0 note was rewritten in
plain words after its release, on the owner's word; its detailed first version is in the tag `v3.4.0`. For how the
application works now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased

The source is at 3.5.0. A change made after a release is listed here until the next one.

- **A model of a type llama.cpp does not know.** Some GGUF files are made for another program and use a model type the
  installed llama.cpp does not know. The download review now says so before anything is downloaded, and asks you to
  confirm if you want the file anyway. When such a file is already here, a failed load names the type and what to do
  instead of "failed to load model" twice or "did not start answering in time".
- **A local model that is still loading.** When Relay starts with a model on your computer, a new chat says "Your local
  model is loading" and names it until the model is ready. It said "Connection unavailable" before, although nothing was
  wrong.
- **A page for your agents.** **Agents** on the left opens a page with every agent: its model, what it may do, what it is
  doing now, its settings and **New agent**. Until now it opened the same menu as the agent's name in the header. That
  menu only chooses an agent now, and **Agent settings** is no longer repeated under **•••**.
- **Work that survives a lost connection.** A bot in the middle of a task waits for its model server for up to ten minutes
  when the connection drops, the computer wakes up, or the server restarts or is overloaded, and then goes on where it
  was. The chat says what it waits for, and **Stop** ends the wait. Until now the task ended within seconds and waited for
  **Continue**. An answer that breaks off is asked for again up to three times, the final one too.
- **A local model that stops is loaded again.** When the model on your computer stops unexpectedly in the middle of a
  task, Relay loads it again and the bot goes on where it was, at most once in half an hour. Until now the task ended and
  the model stayed off until you loaded it. You can also load a model during a chat when none is running.
- **Chats go on after Relay was closed.** When Relay is closed, or stops unexpectedly, while a bot is working, the chat goes
  on by itself the next time Relay starts. Until now it waited for **Continue**. A task you stopped stays stopped. **Let
  chats go on after Relay was closed** in Settings → Agent → Advanced settings turns this off.
- **Two hours for one stretch of work.** A bot may now work for two hours before it has to stop and wait for **Continue**; it
  was 15 minutes, too short for a longer task on a local model. If you saved your settings in an earlier version, the old
  value stays: **Restore recommended limits** in Settings → Agent → Advanced settings sets the new one.
- **Requirements written down in time.** Before larger work a bot writes down what you asked for, and the result is checked
  against it. A bot that starts to work without that is now reminded after its third step, while the exact names and
  folders of your request can still be followed.
- **A bot that says it is done without having written anything.** When every attempt of a bot to write a file failed and it
  still reports the files as written, Relay sends it back to work. If nothing changes, the task ends as **Review
  needed** with the names of the missing files. It counted as done before.
- **A file where a folder should be.** A bot that by mistake makes a file with the name of a folder is told so when it
  tries to write into that folder, and what to do. The message it got before read as if the folder were there, and the
  bot went round in circles.
- **Slow connections.** The download of llama.cpp, the program that runs models on your computer, no longer ends after half
  an hour.
- **A narrow window.** The headings of the Agents and Tasks pages no longer lie under the button that opens the chat list.
- **A blocked network is not a wrong key.** When something on the way refuses the request with a web page, as a company
  network can do while the VPN is off, the chat says so and offers **Continue**. It said that the key was rejected.

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
| 3.5.0 | 2026-12-24 | A bot's work is one line in the chat that can be opened, and a long task no longer fills the screen with commands. Model downloads have no time limit, can be paused and go on where they stopped after a lost connection or a restart. A finished task says when no check ran on its files and when its requirements were written down only after the work. Exact words of a request that a bot left out of its requirements are named to it, a thought that goes on with thinking switched off is ended, and a refused web search is no longer read as "nothing found". | [notes](RELEASE-3.5.0.md), [tester guide](TESTING-3.5.0.md), [Czech checklist](TESTING-3.5.0-cs.md) |
| 3.4.0 | 2026-12-22 | What bots may do on their own. In Auto mode Relay asks first in a few more cases where a bot wants to delete a folder outside its working folder, and no longer asks about a cleanup inside it written with the full path. Relay can be told that nobody will answer its questions, and then skips such actions instead of waiting. A bot can hand the chat over to a bot it has just made. Jev's decision model on this computer gets the time and the GPU memory it needs beside a chat model. Quitting on a Mac with unsaved text no longer breaks the app, and a run no longer gets stuck after a command produced a folder. | [notes](RELEASE-3.4.0.md), [tester guide](TESTING-3.4.0.md), [Czech checklist](TESTING-3.4.0-cs.md) |
| 3.3.0 | 2026-12-20 | A new interface for the whole app: one sidebar list, a header with the working folder, Team, the agent and the model, a Session panel beside the chat, one menu for what you attach, Settings that fill the window and can be searched, Tasks as a table and the Team view as a map; the portable Fixer and the Chrome extension's popup were redrawn with it. Under it, work that goes on by itself: a bot can open a new chat or come back to its own, a task can continue in one chat, run only when new mail arrived and be allowed single commands. A lesson a bot keeps from a run says when it applies and rests on nothing a web page said, a corrected fact is no longer lost, and Relay keeps the request at which a response went wrong. Jev's decision model is downloaded in Local models, and Relay starts and stops it itself. | [notes](RELEASE-3.3.0.md), [tester guide](TESTING-3.3.0.md) |
| 3.2.0 | 2026-12-17 | A small release on top of 3.1.0. Jev can be answered by a decision model on this computer instead of TypeSafe, with TypeSafe answering when that server does not and a key is set. A repeating scheduled task can tell each run what its last run reported, with the rule after outside content carried along; a run that stopped because nobody answered its approval says so in its chat. What a run met on its way is kept with its outcome when its chat is deleted, and the change of a model's thinking counts only the runs of the present version. A failed scan of the model folder is always reported, and a reading can be stopped from its first request. | [notes](RELEASE-3.2.0.md), [tester guide](TESTING-3.2.0.md) |
| 3.1.0 | 2026-12-15 | Work that goes on by itself and an app that counts its own runs: a teammate can split its task among readers of its own, you can write to a bot while its teammates work, and one teammate can be stopped. A scheduled task can run only when a folder or a web page changed, a scheduled run that stopped can continue once, and a chat goes before scheduled work in a model's queue. The experience book counts what the runs came to; the app lowers a model's thinking by itself when that model keeps spending whole answers on it and looks after the bots' notes, each change reported and reversible. Jev's undecided answers hold no task, and a model in a subfolder of its download loads. | [notes](RELEASE-3.1.0.md), [tester guide](TESTING-3.1.0.md) |
| 3.0.0 | 2026-12-11 | A team that works together where you can see it: teammates with files of their own work at the same time, a teammate can run commands for one task, and the team view and a Session panel show who does what on which model. A run is told its model, window and time, the bot that delegates is told its teammates' models and how their tasks ended, and teammates read each other's notes on the team board. Work without you has a pause, Stop everything and an hourly limit, and every change of a bot is kept and can be taken back. Low and Medium bound thinking on a server that cannot, and a project's scripts run only where a task changed files. | [notes](RELEASE-3.0.0.md), [tester guide](TESTING-3.0.0.md) |
| 2.9.0 | 2026-12-02 | Scheduled tasks that run without you: calls to an MCP server and, by the user's switch on the task, commands no longer wait for an answer, and a task has one entry in the chat list. Model connections that say what they offer: a model its connection does not serve is refused before anything is sent, Continue offers one that is served, a router with several ports is one connection, the models of a llama.cpp router answer at the same time, and a model that is waking up is waited for. A coding request asks who leads it in the coder's own chat too. | [notes](RELEASE-2.9.0.md), [tester guide](TESTING-2.9.0.md) |
| 2.8.0 | 2026-11-25 | Coding tasks: a coding worker repairs what its own verification finds, a task that keeps failing the same checks stops, a wrong check is corrected before code changes, and the checks of a new page are written once the page exists. Checks: `fill` sets a slider, a date and a colour, a round trip counts as proof, and a requirement's kind can be corrected. | [notes](RELEASE-2.8.0.md), [tester guide](TESTING-2.8.0.md) |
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
