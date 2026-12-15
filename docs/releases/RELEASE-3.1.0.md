# Relay AI 3.1.0

Relay AI 3.1.0 is about work that goes on by itself and an app that counts what its own runs came to. A teammate
can split its task among readers of its own, you can write to a bot while its teammates work, and one teammate can
be stopped without ending the others. A scheduled task can run only when a folder or a web page changed, a
scheduled run that stopped can continue once by itself, and your chat goes before scheduled work in a model's
queue. The app keeps an experience book of its runs, lowers a model's thinking by itself when that model keeps
spending whole answers on it, and looks after the bots' notes, with every such change reported and reversible.

## The team

- **A teammate can split its task among teammates of its own.** The bot that delegates can mark a task so that
  its teammate may give parts of it to up to three teammates, who only read and advise; nobody below them
  delegates, so a task has two levels at most. The teammate reports what they found as its own result, or writes
  the file it was asked for from it; it runs no commands. Each of the teammates below it may open at most ten web
  pages: it is told so with its part, and a further page is refused with a request to report from what was read. A
  search and the built-in browser are not counted. Every run counts against the task's one request allowance,
  **Stop** reaches all of them and the team view shows the whole tree. Until now a delegated run could never
  delegate.
- **You can write to a bot while its teammates work.** A bot that had given tasks to teammates and was waiting for
  them could only be reached by **Send now**, which stopped the teammates and threw their work away; a message
  without it waited for all of them. Now a message written while the bot waits reaches it at once and the
  teammates go on: the bot answers, then takes their results and carries on. While they work the bot reads but
  does not write, run commands or start another batch. **Stop** still stops everyone.
- **One teammate can be stopped.** The Team view has a **Stop** button for a single working teammate: its work
  ends, the others go on, and the bot that gave it the task can give it to somebody else. A bot whose teammates
  work beside it is told how each of them stands (what it is doing, for how long, when it last gave a sign of
  life) and can stop one of them itself when you ask. Until now the only Stop ended everyone. Nothing is given to
  another teammate by itself.
- **The team view shows the second level.** The teammates of a teammate have cards of their own, a level below
  it, and each says whom it reads for: **Reads for** and the teammate's name, or **Reads a part for itself** where
  a teammate gave a part to itself. A teammate that writes its assigned files is called a **Specialist**; its card
  said **Consultation** beside **Writes files**. A teammate that only reads, or runs commands to check, is still a
  consultation.
- **A bot can learn who suited which part of a team task.** When a task with two or more teammates completes,
  the bot's lesson check also reads how each teammate ended (who, on which part, how, after how long) and may keep
  one note about staffing. No extra model request is made, and the note is one task's observation.
- **A web search no longer fills the conversation with whole pages.** Ollama's search returns the whole text of
  every page it finds, and Relay handed all of it to the model: one search result averaged 250,000 characters in
  the owner's runs and the largest was 1.1 million, sent again with every later request of the run. A result now
  carries at most 2,000 characters of its text; the page is read with `fetch_page` as before.
- **An agent that keeps writing one file whole is told so.** From the third whole write of one file in one run,
  the result of that write says how many times the run has written the file, that every such write sends the
  complete file again, that `edit_file` changes part of it (said only when the run is offered it), and that a
  file which already meets the task is left as it is. The write is never refused or changed. Run details shows it
  on the step. In a task of 11 December 2026 two teammates had written their file whole 32 and 24 times to bring
  it down to a length the brief asked for, which took 21 of the task's 24 minutes.

## Work without you

- **A scheduled task can run only when a folder changed.** A repeating task has a **Run** field in its editor:
  at every scheduled time, only when a folder changed, or only when a web page changed. For a folder of the task's
  workspace the app looks at the folder's files at each scheduled time (names, sizes and times of change, never
  content). When nothing was added, changed or removed, the occurrence is skipped with no chat and no model
  request; when something was, the run is told which files. Files that are there when the task is saved start
  nothing, and **Run now** starts a run either way.
- **A scheduled task can run only when a web page changed.** For a page the app reads it itself at each
  scheduled time, without a model and without a browser, and compares its text with the last reading; the run
  starts only when the text changed, and reads the page itself. Only public addresses. The first reading starts
  nothing, a page that cannot be read starts nothing and the task's card says why, and a page whose text differs
  on every load starts a run every time.
- **A scheduled run can continue once by itself.** A scheduled run that stopped stayed where it stopped: nobody
  is there to press Continue. With **Let a scheduled run continue once by itself** on (Settings > Agent >
  Advanced settings; off unless you turn it on), a run that the app's end interrupted, or that ended needing
  attention, goes on in the same chat once for each occurrence, as the same task and within its request
  allowance. It never continues after an action whose outcome is unknown, never a run that was stopped, failed or
  ran out of its limits, and not while work without you is paused or its hour is full. The Tasks panel says
  **Waiting to continue** while it waits for a local model that is still loading, ten minutes at most.
- **Your chat goes before a scheduled task in the model's queue.** Where requests to a model wait for a place,
  as on a local server that answers one at a time, a free place now goes to a waiting request of a chat you
  started, or of a teammate below it, before a waiting request of a scheduled task or its teammates. In 3.0.0 the
  queue was first come, first served, so a scheduled task on the one local model held up the chat you were in. A
  request that is being answered is never interrupted.

## What Relay learns from its own runs

- **The experience book.** **Settings > Diagnostics > Experience** counts the last 30 days of task runs for each
  bot on each model: how they ended, how many tasks took more than one attempt, and what the runs met on the way
  (guards that acted, tool calls that failed and were not made good, calls to a tool the bot is not given). Counts
  that reach five runs and three in ten of them are said as sentences. They are counts of what was recorded, not
  causes: a bot that gets the hard tasks looks worse. What a run met is counted from the first start of this
  version on.
- **Relay adjusts a model's thinking from experience.** The one thing the app decides by these counts. When a
  response spent its whole limit on thinking in at least three of a model's ten newest runs, counted apart for
  its own tasks and for its work as a teammate, new runs of that kind think one step lower: Medium where your
  choice thinks without a cap, then Low, never Off. You get a notification, your own setting is not rewritten, and
  **Settings > Diagnostics > Changes Relay made by itself** lists each change with **Undo**. Relay takes a change
  back by itself when the runs after it end worse or when it did not help.
- **Relay looks after the bots' notes.** Once a day, when nothing is running, notes the agent wrote that repeat
  another note are set aside, and, once a memory holds 70 of its 100 notes, notes no run was given for 60 days. A
  note you wrote and a note shared with the project are never moved, at most five notes a day are, and nothing is
  deleted: **Settings > Identity & memory > Memory** lists what was set aside, each with **Restore** and
  **Delete**, and you are notified. Until now a note could only leave memory by being deleted, so a full memory
  refused new lessons until you made room by hand. No model request is made.
- **A note that a run's findings retire can be put back.** The lesson check after a run deleted a note of the
  agent's that the run's own evidence contradicted. It now sets the note aside, in the same list, with
  **Restore**.
- **One switch.** **Let Relay adjust itself from experience** (Settings > Agent > Advanced settings) is on unless
  you turn it off. Off, the app lowers no model's thinking and sets no note aside by its daily upkeep. Nothing here
  changes permissions, approvals or limits, and nothing new is changed while work without you is paused.

## Jev

- **Review needed only when Jev says there is a problem.** After a task, Jev's final review marked it **Review
  needed** also when Jev had not decided anything: an answer it left undecided counted once 70 % of its
  probability was on the problem side. An undecided answer now holds no task: the task completes with the badge
  **Jev: not verified**, and on a task whose own checks passed the review step is no longer a warning. **Review
  needed** remains for a problem Jev decided on (an unsupported completion claim, an unmet requirement, a request
  not addressed) and for an answer that explains why the work could not be done.
- **An answer about a picture is not sent to Jev.** Jev reads text only. When you attached an image and asked
  what it shows, Jev was given the file's name and no pixel, and could flag a correct description as a claim
  without supporting evidence. An answer that rests on pictures alone, ones attached to the request or opened by
  the bot, is no longer sent and shows **Jev: Not checked**. A request that also carries a document, and a run with
  any result in text, is still reviewed.

## Local models

- **A model in a subfolder of its download loads.** In 2.9.0 and 3.0.0, **Load** failed with "dirname is not
  defined" for every model whose files are in a subfolder of the repository they were downloaded from, as the two
  files of a split model often are. The source was right: the production build had dropped the import from one
  call, so no test of the source could see it. The code no longer has the shape the build got wrong, and every
  release build is now read for a name that nothing binds before anything is packaged from it.
- **A split model goes by its name, not by its first file's.** A model downloaded in several files was listed,
  served and selected under its first file's name, part number included, and with the size of that first file
  only. It now goes by the name without the part number and shows the size of all its parts. The name is also the
  one the local server is started with, so after the update choose **Reload** once: the bot is then set to the
  shorter name. A bot or a task still set to the longer name keeps working.
- **The memory fit counts GPU memory set aside beside RAM, whatever its size.** On a computer whose GPU reports
  memory set aside for it that Windows does not count as RAM, the fit check added it to RAM only while it was
  under half of RAM. A 128 GiB computer with 72 GiB set aside was therefore planned with 70 % of its 54.4 GiB of
  RAM, and a 34 GiB model that loads with room to spare was "Not recommended for this computer". The app now reads
  how much memory is installed and counts what is installed beside RAM.
- **Image support for a repository with DFlash drafters.** A repository that ships DFlash drafters beside a
  model's weights counted them as the weights of a second model, so **Prepare image support** refused to pair the
  repository's image component. The drafters are now known as companion files and are not offered as models to
  download.

## For developers

- **Delegation on two levels.** `asDelegatingWorker` and `asDelegatingSpecialist` in `lib/team/workerPolicy.ts`
  give a teammate `delegate_tasks` when its task says `delegate: true`; the owner signed off on loosening that
  module on 2026-12-14 and, for a teammate that also writes its file, on 2026-12-15. `delegatingTasks` and
  `runTeammate` in `lib/team/delegation.ts` refuse what the second level may not do and start each role.
  `lib/team/readingAllowance.ts` holds a reader's pages (`READER_PAGES`).
- **A batch that goes on beside its owner.** `lib/team/detachedBatch.ts` keeps the batch a message reached;
  `teammateStates` says how each teammate stands and `stopTeammate` in `lib/team/delegation.ts` ends one. The
  owner's tool for it is offered only while such a batch is working.
- **Team view.** `lib/team/teamActivitySnapshot.ts` reads the whole tree and names a file-writing teammate a
  specialist; `cardKeys` and `readerRole` in `lib/client/teamActivityPresentation.ts` make the second level's
  cards.
- **Conditions of a task.** `lib/team/taskTrigger.ts` and `lib/team/pageTrigger.ts`; the page is read with
  `fetchPublicPage` in `lib/tools/pageFetch.ts`, the network boundary `fetch_page` has. The setting
  `continueUnattendedRuns` lets a scheduled run continue once. `lib/models/inferenceAdmission.ts` orders the
  queue.
- **Experience.** `lib/review/experienceBook.ts` reads the table `run_guards` (names and numbers, no text), and
  `scripts/experience-report.mjs` prints the same book for a database you name. `lib/review/selfAdjust.ts` with
  `lib/storage/selfAdjustments.ts` makes and keeps the app's own changes, `lib/memory/memoryUpkeep.ts` sets notes
  aside, and the setting `adjustFromExperience` is the switch. `teamRecord` in `lib/memory/learning.ts` is what a
  team lesson may quote.
- **Search.** `SNIPPET_CHARS` in `lib/tools/search.ts` bounds what a result hands on.
- **Measuring tools.** The agent benchmark can run with the model's thinking on and reports what the thinking
  cost (`--reasoning`); `scripts/agent-benchmark-compare.mjs` compares two reports and says by its exit code
  whether the second is worse; `scripts/recorded-case.mjs` makes a benchmark case from an exported run, and the
  suite `recorded` runs such cases; `scripts/request-recorder.mjs` and `scripts/request-replay.mjs` record a model
  request and send it again with one change.
- **Builds.** `scripts/check-built-references.mjs` reads a build for a name that nothing binds; `bundle.mjs` runs
  it, and a build with one gets no stamp.
- [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map, and the
  [component diagram](../images/relay-ai-architecture-2026-12.md) shows this release. [AUTONOMY.md](../AUTONOMY.md)
  describes the two levels, the batch beside its owner, the conditions and the continuation;
  [EXPERIENCE-BOOK.md](../EXPERIENCE-BOOK.md) the book; [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md) the app's own
  changes and their numbers; [TEAM-ACTIVITY-PANEL.md](../TEAM-ACTIVITY-PANEL.md) the team view;
  [AGENT-BENCHMARK.md](../AGENT-BENCHMARK.md) the measuring tools.

## Models and platforms

Model quality still matters. The numbers in this release are choices, not measurements of need: ten pages for a
teammate's reader, three runs in ten for a change of thinking, five notes a day. In the owner's trials a task
with two levels took 39 minutes and 6.4 million input tokens while each reader opened 25 to 38 pages, and under
three minutes with ten pages each, but the second trial also ran on other models, so the share of the page limit
is not known. Counts in the experience book are not causes. Whether a model follows the hint about whole writes,
and whether a bot staffs better with its team lesson, has not been measured. Stopping one teammate, the web page
condition, the change of thinking and the upkeep of notes were tried with scripted models and in tests; the
owner's trials with real models covered the two levels, the page limit and writing to a bot while its teammates
work.

This release provides Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer. The
desktop checks ran on the ARM64 build. The x64 installer is cross-built and checked for its architecture there;
running it on an Intel/AMD computer remains the test that counts. macOS and Linux packages are built separately,
on those systems, and are added to the release once they have been checked there; until then the latest packages
are 2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for macOS on Intel. Windows installers are
unsigned.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **3.1.0**
in Settings > About after launching. Where a bot uses a model that was downloaded in several files, choose
**Reload** once. If you do not want the app to change anything by itself, turn **Let Relay adjust itself from
experience** off before the first day's upkeep, which runs no sooner than ten minutes after the start.

Use the [tester guide](TESTING-3.1.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
