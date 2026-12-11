# Relay AI 3.0.0

Relay AI 3.0.0 is about a team that works together where you can see it. Teammates that each write a file of their
own work at the same time, a teammate can run the tests or a build for one task, and the team view and a new
Session panel show who does what, on which model. The team also knows more about itself: a run is told its model,
window and time, the bot that delegates is told its teammates' models and how their earlier tasks ended, and
teammates on one task can read each other's notes. Work that runs without you has one switch, with a pause, **Stop
everything** and an hourly limit, and every change of a bot is kept and can be taken back.

## The team at work

- **Teammates with files of their own work at the same time.** A teammate that is given files to write can write
  nothing else, and no two teammates of a batch get the same file. In 2.9.0 they still took turns, so three
  reviewers that wrote a report each worked one after another. They now start together, and each write reserves
  only the one file it writes. How many requests reach one model at once is unchanged: teammates on one model of a
  server that answers one request at a time still wait for it.
- **A teammate can run commands for one task.** The bot that delegates can let a teammate run commands for one
  task, to run the tests, a build or a script and report what happened. Such a teammate still edits no file, its
  commands ask for approval exactly as the bot's own would (in Ask mode a card waits in the task's own chat and
  says that a teammate asks), it needs commands among its own tools, and it has the working folder to itself while
  it works: the teammates after it wait for their turn. One task either writes files or runs commands, not both.
- **More than three teammates at once, on a connection set to serve them.** Three delegated teammates at once
  remains the limit. Where you have said that a connection serves several requests at once
  (`LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS` of two or more in the configuration file), that many of its
  teammates can work at the same time, eight at most. The app never widens this by what it measures or guesses
  about a server: on one local model more teammates only wait longer.
- **Teammates on one task can read each other's work.** A teammate asked for research or advice, and one that
  writes assigned files, is told who else works on the task and can read the team board: what the others noted,
  which pages and files they read, and the answer of one that has finished. Nothing new is written for the board,
  it shows nothing of another task, and a teammate whose chat holds Gmail, Drive or Calendar content is left out
  of it.
- **The bot that delegates knows its team.** Its run is told each teammate's model and connection, which model
  must load first or is not offered by its connection, and which teammates wait for the same model and therefore
  answer one after another. Once a teammate has ended five delegated tasks within thirty days on the model it has
  now, the bot also reads how they ended: how many came back with a result and how many did not. It is a count of
  endings, not a judgment of the work.
- **A run is told what it runs on.** Every run, a teammate's included, is told the model that answers, its
  connection, the context window it works in and the working time of its attempt, or that it has no time limit. A
  bot asked which model it is can answer truthfully.

## The team view and the chat window

- **The team view shows subagents.** In the **Team** tab of the side panel the card of the bot that delegates
  counts its subagents, for example "4 subagents · 2 working · 2 done". The count is of the tasks it handed out,
  so a teammate with two tasks counts twice. Every card names the model and connection its bot works on, and each
  teammate's card lists its tasks with what the teammate may do (**Read only**, **Runs commands**, **Writes files**
  or **Writes code**), how long it has run and, for a teammate that waits for one that runs commands, **Waiting
  for its turn**.
- **A Session panel beside the chat.** While the side panel is closed, a narrow **Session** panel takes its place:
  the bot, model and folder the chat works with, how full the model's window was at the last request, the team of
  the current task with what each teammate is doing, the plan, and the files the task wrote or edited (click one
  to review it). Its arrow hides it to a strip at the edge, and a window too narrow for both keeps the chat.
- **The working folder is chosen under the message box.** The folder's name there is one button. Its menu shows
  the whole path, opens the folder's files (**Show files**) and chooses another folder, from the ones recent tasks
  worked in or anywhere on the computer. A chat keeps the folder it started in, so a new choice applies to new
  chats, and the chat says so while the two differ. The folder button at the bottom of the sidebar is gone;
  **Workspace browser** opens with **Show files**.
- **The header no longer has the activity overview.** The oval that listed working tasks, new results and
  approvals is removed, and the chat's title uses its room. The header's **Team** button opens the team view of
  the open chat's task, a chat that is working has a dot in the chat list, and the bot menu says for each bot
  whether it is working or needs attention.

## Work without you

- **One switch.** The top of the **Tasks** panel says whether scheduled work is on and how many model requests it
  has made in the last hour. **Pause** holds everything that would start by itself until you choose **Resume**; a
  run that is already going finishes. **Stop everything** stops every running task and chat and pauses, after
  asking once more.
- **An hourly limit of model requests.** Scheduled tasks and the teammates they call share a limit of 300 model
  requests an hour (**Model requests per hour without you** in Settings > Agent > Advanced settings; 0 removes
  it). When they reach it, the run that asks for one more stops and says why, you are notified, and scheduled
  tasks wait until the hour has room. The number is a brake on a run that loops where nobody watches, not a
  measured need. Chats you start are never counted or held.
- **You are told what waits for you.** A scheduled run that waits for an approval notifies you even while the app
  is in front, because its card is in a chat you do not have open and it waits only 15 minutes. A schedule that
  paused itself notifies you too.
- **Any bot's tasks.** A task belongs to one bot, and any bot can have tasks. The Tasks panel lists the tasks of
  the bot you have selected; **Show the tasks of all bots** lists everyone's, each with its bot's name, and says
  how many more there are while it is off. A new task belongs to the bot chosen in the **Bot** field of its
  editor, which also brings that bot's own connection and model, and editing a task can move it to another bot.

## Bots

- **A bot's changes are kept and can be taken back.** Every saved change of a bot leaves a version: one you made,
  one a bot made through its tools, and one an import made. The **History** tab of the bot's settings lists them,
  the newest first, with who made each and what it changed. **Restore** brings a version back: its name,
  instructions, model, teammates and tools. It does not change computer access, and it is saved as a version of
  its own, so a restore can be taken back too. The newest 50 versions of each bot are kept.
- **Asking a bot to change a teammate.** A request to change a teammate's specialty ("change Elon's specialty to
  general research") now reaches the bot tools, and so does the Czech "změň". Say "bot" once or name the
  specialty; a bot's name alone is not enough, and without the tools the bot answers that it cannot.
- **What is kept of a deleted chat.** A row of numbers for each of its runs: which bot and model worked in which
  role, how the run ended, when, and how many requests and tokens it used. No title, message, file name or other
  text, and nothing that leads back to the chat. The count of how a teammate's tasks ended would otherwise vanish
  with every chat you tidy away. Nothing is kept of a chat you delete together with what the bots learned from
  it, and **Keep outcome counts of deleted chats** in Settings > Agent turns the record off and deletes what it
  holds.

## Thinking and empty responses

- **Low and Medium limit thinking on a server that cannot.** A connection's **Reasoning** setting (Settings >
  Connections) says how much its models think. On a server of your own that takes no thinking budget, Low and
  Medium are limits the app keeps: when a model's thinking passes 1,024 or 2,048 tokens before it has said or done
  anything, the app ends that request and asks again without thinking, and the chat shows the step as "Thinking
  limit reached". Auto, High and Max think as long as the model wants. The limit bounds time, not difficulty: on
  a problem that needs the long thought the shorter answer can be wrong, and a model may give none at all when
  asked again. The run then ends as "Needs attention" with its closing summary and says that the thinking was
  ended at its limit.
- **The app's own records are no longer taken for calls.** A run keeps records of what the app did for it: a
  recovered response, Jev's review, what was learned. The model read them as tool calls it had made, and could
  make such a call again. A server that silently drops a call to a tool nobody offered then returned an empty
  response, and a continued chat ended as "Needs attention" after two of them. The model now reads these records
  as notes of the app.
- **Output a server discarded is recovered.** When a server of your own counted generated tokens that it returned
  neither as thinking, text nor a call, the model is told that its output was discarded and which tools it has,
  and is asked again. An answer that announces a step and stops, because the call that followed was dropped, is
  recovered once in the same way.

## Checks of a task's result

- **A project's scripts run only where the task changed a file.** After a task, the app runs the `typecheck`,
  `test` and `build` scripts of the projects its result belongs to. Once a task has written files of its own,
  those are the projects it changed a file of: a repository the task only reads, such as one it reviews, is not
  tested. In 2.9.0 a review whose checks named a file of the reviewed repository ran that repository's scripts at
  every verification. A task that changed none of the named files verifies what exists, as before, and a script
  that a requirement names runs in any case.
- **A script that does not finish in time is not a failed check.** A project script that reaches its automatic
  limit (45 seconds, 60 for a build) is listed under **Run details > Verification limits** as not finished, with
  the advice to run it as a command with a time that fits. It proves nothing: a requirement that rests on it
  stays unproven. In 2.9.0 a test suite slower than the limit failed every verification, and the task had no way
  to remove the check.

## For developers

- **What a run is told.** `runIdentity` and `runTime` in `lib/prompt/runContext.ts` are the run's own facts. The
  owner's team card is `teamCard` in `lib/team/teamCard.ts`; its record is `withRecord`, read by
  `delegatedRunEndings` in `lib/storage/db.ts` (`TEAM_RECORD_DAYS`, `TEAM_RECORD_FROM`). A delegated run's list of
  the others is `teamRoster` in `lib/team/teamBoard.ts`. What is fixed for a run is in its stored run context
  block; what changes during it is a note.
- **The team board** is the tool `team_board` (`lib/team/teamBoard.ts`), a reading of rows the app already keeps.
  Its result counts as outside content (`UNTRUSTED_RESULT_TOOLS`).
- **Delegation.** `widthProblem` and `widthLine` in `lib/team/delegationWidth.ts` decide and describe a batch wider
  than three. `asCommandWorker` in `lib/team/workerPolicy.ts` gives a consultation `run_command` when its task
  says `commands: true`; the owner signed off on loosening that module on 2026-12-10. `workspaceTurns` in
  `lib/team/delegation.ts` orders a batch, and `fileScope` in `lib/tools/toolOperations.ts` is the lease a
  specialist's write takes on its one file. The table `delegated_work` records whether a delegated run reads,
  runs commands or writes files.
- **Team view and Session panel.** `subagentSummary` in `lib/client/teamActivityPresentation.ts` and
  `lib/team/teamActivitySnapshot.ts`; `app/SessionPanel.tsx` with `lib/client/sessionPanel.ts`;
  `app/WorkspacePicker.tsx` and `app/WorkingFolder.tsx`.
- **Work without the user.** `lib/team/autonomy.ts` holds the pause (`autonomyPaused`) and `stopEverything`;
  `unattendedRequestsSince` in `lib/team/taskCoordinator.ts` counts the hour against the setting
  `unattendedRequestsPerHour`; the bar is `app/AutonomyBar.tsx`. `needsAttention` in `lib/platform/attention.ts` is
  the one channel for what waits for the user.
- **Bot versions.** `writeBotProfiles` in `lib/team/bots.ts` is the one writer of the roster and keeps a version of
  each bot it changed (`bot_profile_versions`); `restoreBotVersion` brings one back through the same checks as a
  save. `lib/team/botBuilding.ts` decides when the bot tools join a chat.
- **Outcomes.** A deleted chat's runs are kept as counts in `team_outcome_archive` (setting `keepTeamOutcomes`).
  `scripts/team-outcomes-report.mjs` reports how each bot and model did from a database you name, and the agent
  benchmark has a team suite (`node scripts/agent-benchmark.mjs --suite team --mock`).
- **Thinking and records.** `enforcedThinkingLimit` in `lib/models/reasoning.ts`; `RUN_RECORDS` in
  `lib/tools/toolRegistry.ts` names the app's own records and `appRecordNote` in `lib/prompt/appRecords.ts` renders
  them as notes; `discardedOutputTokens` and `DISCARDED_AFTER_TEXT_FROM` recognize output a server discarded.
- **Verification.** `projectCheckScope` and `producedPaths` in `lib/review/artifactVerification.ts` say what a task
  changed, and `planProjectChecks` in `lib/review/projectChecks.ts` takes that as its scope.
- [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map. [AUTONOMY.md](../AUTONOMY.md) describes delegation,
  the team board, work without the user and the writer lease; [HARNESS.md](../HARNESS.md) the run context, the
  team card with its measurements and the recovery of empty responses;
  [TEAM-ACTIVITY-PANEL.md](../TEAM-ACTIVITY-PANEL.md) the team view; [TEAM-OUTCOMES.md](../TEAM-OUTCOMES.md) the
  report; [CODING-VERIFICATION.md](../CODING-VERIFICATION.md) the project checks.

## Models and platforms

Model quality still matters, and so does the server. More teammates at once are faster only where their models
answer at once: on one local model that answers one request at a time they still take turns, and several large
local models loaded together can exhaust a computer's memory. The record of how a teammate's tasks ended is a count
of endings; whether a bot chooses better with it has not been measured, and a model that thinks at length decides
by what a teammate is for. The hourly limit covers scheduled work only, not a chat you start and leave.

This release provides Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer. The
desktop checks ran on the ARM64 build. The x64 installer is cross-built and checked for its architecture there;
running it on an Intel/AMD computer remains the test that counts. macOS and Linux packages are built separately, on
those systems, and are added to the release once they have been checked there; until then the latest packages are
2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for macOS on Intel. Windows installers are
unsigned.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **3.0.0**
in Settings > About after launching.

Use the [tester guide](TESTING-3.0.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
