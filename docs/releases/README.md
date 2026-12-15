# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. For how the application works
now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased

The source is ahead of 3.0.0 by the changes below. A change made after a release is listed here until the next one.

- **A note that a run's findings retire can be put back.** The lesson check after a run deleted a note of the
  agent's that the run's own evidence contradicted. It now sets the note aside, in the same list as the daily
  upkeep's (**Settings → Identity & memory → Memory**), with **Restore**.
- **A bot can learn who suited which part of a team task.** When a task with two or more teammates completes,
  the bot's lesson check also reads how each teammate ended (who, on which part, how, after how long) and may keep
  one note about staffing. No extra model request is made, and the note is one task's observation.
- **A teammate can split its task among teammates of its own.** The bot that delegates can mark a task so that
  its teammate may give parts of it to up to three teammates, who only read and advise; nobody below them
  delegates. The teammate reports what they found as its own result, or writes the file it was asked for from it;
  it runs no commands. Each of the teammates below it may open at most ten web pages. Every run counts against the
  task's one request allowance, Stop reaches all of them and the team panel shows the whole tree. Until now a
  delegated run could never delegate.
- **One teammate can be stopped.** The Team view has a **Stop** button for a single working teammate: its work
  ends, the others go on, and the bot that gave it the task can give it to somebody else. A bot whose teammates
  work beside it is told how each of them stands (what it is doing, for how long, when it last gave a sign of
  life) and can stop one of them itself when you ask. Until now the only Stop ended everyone.
- **A scheduled task can run only when a web page changed.** The task editor's condition is now a choice: every
  scheduled time, only when a folder changed, or only when a web page changed. For a page the app reads it itself
  at each scheduled time, without a model and without a browser, and compares its text with the last reading; the
  run starts only when the text changed, and reads the page itself. Only public addresses, and a page that cannot
  be read starts nothing.
- **A web search no longer fills the conversation with whole pages.** Ollama's search returns the whole text of
  every page it finds, and Relay handed all of it to the model: one search result averaged 250,000 characters in the
  owner's runs and the largest was 1.1 million, sent again with every later request of the run. A result now
  carries at most 2,000 characters of its text; the page is read with fetch_page as before. In a trial of
  2026-12-15 three teammates that searched the web used 2.3 to 2.7 million input tokens each.
- **The team view calls a teammate that writes files a specialist.** Its card said **Consultation** beside
  **Writes files**; it now says **Specialist**. A teammate that only reads, or runs commands to check, is still a
  consultation.
- **Relay looks after the bots' notes.** Once a day, when nothing is running, notes the agent wrote that repeat
  another note are set aside, and, once a memory holds 70 of its 100 notes, notes no run was given for 60 days. A
  note you wrote and a note shared with the project are never moved, at most five notes a day are, and nothing is
  deleted: **Settings → Identity & memory → Memory** lists what was set aside, each with **Restore** and **Delete**.
  Until now a note could only leave memory by being deleted, so a full memory refused new lessons until you made
  room by hand. No model request is made. [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md) has the rules.
- **Relay adjusts a model's thinking from experience.** The first change the app makes by itself from the
  experience book. When a response spent its whole limit on thinking in at least three of a model's ten newest
  runs, counted apart for its own tasks and for its work as a teammate, new runs of that kind think one step lower: Medium where your choice thinks without a cap, then Low, never
  Off. You get a notification, your own setting is not rewritten, and **Settings → Diagnostics → Changes Relay made
  by itself** lists each change with **Undo**. Relay takes a change back by itself when the runs after it end worse
  or when it did not help. **Let Relay adjust itself from experience** in Settings → Agent → Advanced settings is on
  unless you turn it off. A run that uses such a level logs its Reasoning source as `experience`.
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md) has the rule and its numbers.
- **A scheduled task can run only when a folder changed.** A repeating task has a new option in its editor, **Run
  only when a folder changed**, with a folder of its workspace. At each scheduled time the app looks at the folder's
  files (names, sizes and times of change, never content). When nothing was added, changed or removed, the
  occurrence is skipped with no chat and no model request; when something was, the run is told which files. Files
  that are there when the task is saved start nothing, and **Run now** starts a run either way.
- **You can write to a bot while its teammates work.** A bot that had given tasks to teammates and was waiting for
  them could only be reached by **Send now**, which stopped the teammates and threw their work away; a message
  without it waited for all of them. Now a message written while the bot waits reaches it at once and the
  teammates go on: the bot answers, then takes their results and carries on. While they work the bot reads but
  does not write, run commands or start another batch. **Stop** still stops everyone.
- **A model in a subfolder of its download loads.** In 2.9.0 and 3.0.0, **Load** failed with "dirname is not
  defined" for every model whose files are in a subfolder of the repository they were downloaded from, as the two
  files of a split model often are (found with Qwen4-35B-A3B-UD-Q4_K_XL on 13 December 2026). A model beside its
  download record loaded as before. The source was right: the production build had dropped the import from one call,
  so no test of the source could see it. The code no longer has the shape the build got wrong, and every release
  build is now read for a name that nothing binds before anything is packaged from it
  (`scripts/check-built-references.mjs`); the builds of 2.9.0 and 3.0.0 fail that check on this one name and on
  nothing else.
- **Image support for a repository with DFlash drafters.** A repository that ships DFlash drafters beside a model's
  weights (`unsloth/Qwen4-35B-A3B-GGUF` has them in its `MTP` folder) counted them as the weights of a second model,
  so **Prepare image support** refused to pair the repository's image component: "different model families". The
  drafters are now known as companion files, like MTP and DSpark ones, and are not offered as models to download.
- **The memory fit counts GPU memory set aside beside RAM, whatever its size.** On an RTX Spark N1X under Windows
  the GPU reports the memory set aside for it, which Windows does not count as RAM. The fit check added it to RAM
  only while it was under half of RAM, as on the 64 GiB computer (16 GiB set aside). A 128 GiB computer with 72 GiB
  set aside and 54.4 GiB of RAM was therefore planned with 70% of 54.4 GiB, and a 34 GiB model that loads with room
  to spare was "Not recommended for this computer". The app now reads how much memory is installed and counts what
  is installed beside RAM: that computer plans with 88.5 GiB.
- **A split model goes by its name, not by its first file's.** A model downloaded in several files was listed,
  served and selected under its first file's name, part number included
  ("Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002"), and with the size of that first file only. It now goes by the name
  without the part number and shows the size of all its parts. The name is also the one the local server is started
  with, so after an update choose **Reload** once: the bot is then set to the shorter name. A bot or a task still
  set to the longer name keeps working, because a local server with one model answers under any name.
- **An agent that keeps writing one file whole is told so.** In a task of 11 December 2026 a brief asked for a
  length of "~3-5 kB", and two teammates brought their file down to it by writing all of it again, 32 and 24 times,
  which took 21 of the task's 24 minutes; every write succeeded, and its result named the bytes they steered by. From
  the third whole write of one file in one run, the result of that write now says how many times the run has written
  the file, that every such write sends the complete file again, that `edit_file` changes part of it (said only when
  the run is offered it), and that a file which already meets the task is left as it is. The write is never refused
  or changed. Run details shows it on the step ("whole write 3 of this file in this run"). Whether models follow
  the hint is not measured yet.
- **The experience book.** **Settings > Diagnostics > Experience** counts the last 30 days of task runs for each
  bot on each model: how they ended, how many tasks took more than one attempt, and what the runs met on the way
  (guards that acted, tool calls that failed and were not made good, calls to a tool the bot is not given). Counts
  that reach five runs and three in ten of them are said as sentences. To make that possible, every guard of the
  run loop that acts is now counted with its run (table `run_guards`: names and numbers, no text), where it used
  to leave a log line only. `scripts/experience-report.mjs` prints the same book for a database you name. Nothing
  in the app decides by the counts yet; see `docs/EXPERIENCE-BOOK.md`.
- **Your chat goes before a scheduled task in the model's queue.** Where requests to a model wait for a place, as on
  a local server that answers one at a time, a free place now goes to a waiting request of a chat you started, or
  of a teammate below it, before a waiting request of a scheduled task or its teammates. In 3.0.0 the queue was
  first come, first served, so a scheduled task on the one local model held up the chat you were in. A request that
  is being answered is never interrupted.
- **A scheduled run can continue once by itself.** A scheduled run that stopped stayed where it stopped: nobody is
  there to press Continue. With **Let a scheduled run continue once by itself** on (Settings > Agent > Advanced
  settings; off unless you turn it on), a run that the app's end interrupted, or that ended needing attention,
  goes on in the same chat once for each occurrence, as the same task and within its request allowance. It never
  continues after an action whose outcome is unknown, never a run that was stopped, failed or ran out of its
  limits, and not while work without you is paused or its hour is full. The Tasks panel says **Waiting to
  continue** while it waits for a local model that is still loading, ten minutes at most.
- **Review needed only when Jev says there is a problem.** After a task, Jev's final review marked it **Review
  needed**, with a button to continue and address the review, also when Jev had not decided anything: an answer it
  left undecided counted once 70 % of its probability was on the problem side. A review often reads only part of a
  long run's evidence, and its doubt held back answers nothing was wrong with. An undecided answer now holds no
  task: the task completes with the badge **Jev: not verified**, and on a task whose own checks passed the review
  step is no longer a warning. **Review needed** remains for a problem Jev decided on (an unsupported completion
  claim, an unmet requirement, a request not addressed) and for an answer that explains why the work could not be
  done. Runs reviewed before the change read as they ended.
- **Measuring tools for developers.** The agent benchmark can run with the model's thinking on and reports what
  the thinking cost (`--reasoning`); `scripts/agent-benchmark-compare.mjs` compares two reports and says by its exit
  code whether the second is worse; `scripts/recorded-case.mjs` makes a benchmark case from an exported run, and the
  suite `recorded` runs such cases; `scripts/request-recorder.mjs` and `scripts/request-replay.mjs` record a model
  request and send it again with one change. Scripts, tests and documents only (`docs/AGENT-BENCHMARK.md`); nothing
  the app runs changes.
- **An answer about a picture is not sent to Jev.** Jev reads text only. When you attached an image and asked what
  it shows, Jev was given the file's name and no pixel, and could flag a correct description as a claim without
  supporting evidence: the chat was marked **Review needed**. An answer that rests on pictures alone, ones attached
  to the request or opened by the bot, is no longer sent and shows **Jev: Not checked**, as an answer that rests on
  the shared screen already did. A request that also carries a document, and a run with any result in text, is
  still reviewed.

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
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
