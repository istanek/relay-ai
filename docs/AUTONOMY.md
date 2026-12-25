# Autonomy: how bots act on their own

What a bot may do without the user watching every step: which bot takes a request, how work passes between bots,
which actions wait for the user, what changes once a bot has read text someone else wrote, how scheduled tasks run,
which limits end a run, and what is left after the app restarts. The user's view of the same features is in
[FEATURES.md](FEATURES.md). How the harness decides that work is finished (the task contract, what each role owes,
completion) is in [HARNESS.md](HARNESS.md) and is not repeated here.

Everything below is a policy over tool calls, enforced by the server code in `lib/`, independent of what a model is
told. It is not an operating-system sandbox: a shell command runs with the user's own permissions.

## 1. The team

A **bot** is a profile (`BotProfile`, `lib/team/botTypes.ts`): a name, an avatar, a specialty (its description),
personality instructions, an optional connection and model, the teammates it may involve, whether it may hand a
task over, and optionally a list of allowed tools. Profiles are stored in the profile database and edited in
the bot's settings (**Agents → Settings** in the bot's row); **New agent** on the same page creates one. `saveBot` (`lib/team/bots.ts`) allows up to 20.

- A fresh profile starts with the team bundled in `lib/team/defaultBots.ts`: Spark (the coordinator), Elon, Picaso,
  Einstein, Mia and Fixer. If that bundle does not validate, the built-in presets Spark, Scout, Forge and Sage
  (`BOT_PRESETS`) are used instead; the test suite uses them too (`SPARK_DEFAULT_TEAM=presets`).
- A bot without its own connection and model uses the app's default in its own chats and the calling run's model
  when a teammate involves it (`delegateTasks`, `createHandoffCallback`).
- A bot's tool list only narrows the catalog. Roles (section 3) narrow it further; neither adds a tool.
- A bot with **computer access** (Fixer) is a protected profile: it reads, diagnoses and, when the user enables repair
  commands, runs commands that each need approval. It cannot hand off, delegate or schedule
  (`lib/security/computerAccessPolicy.ts`).
- An avatar can be a generated picture. **Generate icon** under **Generated icon** in the bot's settings, and the
  `avatar_image` field of `create_bot` and `update_bot`, send a description to the configured image service; the
  server crops the result to a square and stores a 96 × 96 PNG of at most 64 KiB as encoded text
  (`lib/team/botIconGeneration.ts`, `lib/team/botImage.ts`). Remote image URLs and SVG are not accepted.

Bots share the working folder and the approval mode. A profile is a persona and a tool selection, not a separate
account or a security boundary.

## 2. Which bot takes a request

Before it sends a request, the UI asks the server which workflow fits it (`POST /api/bots/suggest`,
`automaticTaskRoute` in `lib/team/taskRouting.ts`). The answer is one of: stay with the current bot, pass the request
to a teammate whose role fits better, or start a coding team (a coordinator plus a coding worker).

- **Who can be chosen.** Only the current bot and its allowed teammates (`routingRoster`, `lib/team/botRouting.ts`),
  and only those that may see the chat's Google account data. A bot with computer access has no candidates.
- **The decision costs a request.** With Jev's **Routing and request checks** on, it is one Jev choice question
  (`judgeStart`). When Jev gives no answer (it is off, unreachable or skipped), the model the chat is using classifies
  the request instead (`currentModelRoute`, `lib/team/currentModelRouting.ts`). Both share one allowance of the models'
  own time, `TASK_ROUTING_TIMEOUT_MS` (25 seconds, or the first-byte allowance for a model that must load before it
  answers; [ARCHITECTURE.md](ARCHITECTURE.md), section 8). An answer from Jev
  that is uncertain is not retried with the model.
- **When it is used.** A Jev choice counts only with a probability of at least 0.85 and a confidence of at least
  0.75 (`MIN_PROBABILITY`, `MIN_CONFIDENCE`); the model must mark its own choice as clear. Anything else, including a
  timeout, keeps the request with the current bot and says why in a notice.
- **When no decision is made.** A chat that already holds a user message stays with its bot, with one exception: in a
  coordinator's own chat the decision can add a coding worker to that chat. A request longer than 3,000 characters,
  a chat with a shared screen and a request to read the user's current Chrome page also stay where they are.
- **The user confirms a change of bot.** A dialog shows the current and the proposed bot with their models and
  connections; the buttons transfer the task or stay with the current bot, and closing the dialog keeps the draft. A
  transfer to a teammate opens a new chat with that bot, holding only the submitted message and its attachments; a
  coding team keeps the chat with the bot the user addressed. Staying is enforced for that run: the bot cannot hand
  the task over afterwards (`keepRunWithCurrentBot`).

Routing grants nothing. Team membership, account grants, approvals and budgets are checked again when work starts.

## 3. Passing work between bots

There are three ways, and each run works under exactly one **role** (`ExecutionRole`, `lib/team/workerPolicy.ts`):
the **owner** leads the task, an **implementation** worker writes code for a coding coordinator, a **consultation**
reads and advises, and a **specialist** produces the files it was assigned. The "Roles" section of
[HARNESS.md](HARNESS.md) lists each role's tools and what it must deliver before its run may end.

### Handoff

`handoff_to_bot` passes the whole task to an allowed teammate, which continues with the same conversation under its
own model and personality (`lib/agent/runLoopHandoff.ts`).

- The user confirms every handoff, in Ask and Auto mode alike. The card names the sender, the recipient and the
  reason. Declining keeps the current bot working and switches handoffs off for the rest of that run.
- The recipient must be a teammate in the stored team settings when the handoff is asked for and again after the user
  confirms; the run's own start-of-run snapshot of the team does not decide. A run can write those settings itself
  (`update_bot`, `create_bot`), and in Auto mode without a card, so it can add a teammate and ask for a handoff to it
  in the same run. The handoff card still stands and nothing allows more than before, but the card does not say that
  the recipient joined the team during this run; the owner decided on 2026-12-20 that the card is enough.
  `delegate_tasks` and `schedule_task` still check the run's snapshot.
- It must be the only tool call of its round, and a run may hand off at most four times.
- An approved handoff makes the recipient the task's owner and moves the chat to it (`recordTaskHandoff`).
- A worker cannot hand off. Nor can the coordinator of a coding task, or a bot that is working on the user's shared
  screen, window or Chrome tab: that access belongs to one bot and chat.

### Delegation

`delegate_tasks` gives one bounded task each to up to three teammates, or to the calling bot itself, and waits for
all of them (`delegateTasks`, `lib/team/delegation.ts`). Each task is its own run in its own conversation, linked to the
parent in `delegated_runs`. At most three delegated runs of one parent are active at a time; there is no cap on how
many batches a run may send. A delegated run cannot delegate, unless its task says so (below).

**The user writes while a batch works.** The owner waits for its whole batch. Until 14 December 2026 a message the
user wrote meanwhile waited with it, and "Send now", which interrupts the owner's step so that the message arrives
at once, also stopped every teammate of the batch. Now a message written while the owner waits for its teammates
ends the wait by itself (owner's word of that day, after trying it), "Send now" does the same, and the teammates
go on (`lib/team/detachedBatch.ts`):

- The waiting `delegate_tasks` call returns at once, saying which teammates keep working. What stops a
  teammate is the owner's run ending (Stop, its time limit, the app's end), not the owner's step.
- The owner answers the user. While the batch is kept, the owner may call reading tools and keep its plan, and
  nothing else: a write, a command or another batch is refused before it starts, so that the owner does not change
  what its teammates read. This tightens what a call is admitted for; no worker's permissions change.
- When the owner has answered (a reply without a tool call), the run collects the batch itself: a `delegate_tasks`
  call of the run's own (`collectTeamResults`, `lib/agent/runLoopDispatch.ts`), which waits for the teammates that
  still work and stores their results the way a batch's results are always stored. The next round starts with
  them. No model request is made while it waits. Another message, or "Send now", during the wait leaves the
  teammates working again.
- The owner is told how each teammate stands in that result: its task, its bot, whether it works, what it is
  doing, for how many minutes, and how long ago its run last gave a sign of life. Names, a state and times; no
  text of its work.
- The owner may stop one of them with `stop_teammate`, by the task's title: the user asked for it, or it is stuck.
  The tool is in the owner's catalog only while a batch is kept, so no other request carries its definition, and a
  bot whose saved toolset has `delegate_tasks` has it too. The teammate ends as stopped, with "Stopped by the bot
  that gave it the task" in its result, the others go on, and its task can go to another teammate in a later
  batch.
- A run that ends while a batch is kept stops its teammates, and a run at its last round does not wait for them.
  A collection that fails is not tried again: the teammates are stopped and the owner reads why.
- On a connection that serves one request at a time the owner's reply waits its turn at the model like any other
  request; on one that serves several it does not wait.

**A teammate that stands still.** A teammate that gave no sign of life held its batch until the user stopped it in
the Team view, or the owner did after the user had written. Now the app stops it by itself and hands its task back
as stalled (`lib/team/stalledTeammate.ts`, `stopStalledTeammates` in `lib/team/delegation.ts`; owner's word of
18 December 2026). While a batch works, its teammates are looked at every 30 seconds:

- What counts is the run's last sign of life as the app records it (`run_activity.last_signal`: a model request
  starting, output arriving, a step starting or ending) and the user's last answer to an approval of the run.
  Nothing is inferred from how long a task takes. A teammate that works for an hour and keeps giving signs is not
  stalled, and one that repeats itself is ended by the run's own progress guard, as before.
- Outside a step, 15 minutes of silence. The model stream's own limits act first: a request that is silent for
  five minutes, or for a longer first-byte allowance the user set, is cut and asked again once, so fifteen minutes
  mean that those did not act either. With a longer allowance the limit is that allowance and five minutes.
- Inside a step, 45 minutes of silence. Every step bounds itself well below that: a command ten minutes, a model
  that reads a long prompt thirty.
- Never: a teammate that has not started because it waits for its turn in the working folder, one that waits for
  an approval, one that waits for a place in its model's queue, one whose own teammates still work, one that is
  finishing and one that is already being stopped.
- The teammate ends as stopped with "Stopped by the app: no sign of life for N minutes" in its run, the others go
  on, and the owner reads in that task's result that the task is not done and is its own again: to do itself, or to
  give to another teammate in a later batch. The app picks nobody.
- The guard `stalled-teammate` is counted with the teammate's own run (`guardFired`), so the experience book has it
  by bot and model.

Both times are the app's choice and are not measured. They stand above every wait the app already bounds, so the
rule acts only where nothing else does: a request, a step or the app's own code that hangs. A teammate that is slow
but alive is not stopped, and neither is a coding worker (`dispatch_coding_worker`), which this does not watch.

**Stopping one teammate yourself.** In the Team view a working teammate's details have **Stop** *name*
(`app/StopTeammate.tsx`; the run's Stop route). It ends that teammate and the teammates below it; the others go on,
whether or not the owner is waiting for them, and the owner reads in the result that the user stopped it. The
chat's own Stop still ends everyone.

A message written during any other step waits for that step, or for "Send now", as before. The coding worker
(`dispatch_coding_worker`) is not part of this: a message waits for it, and interrupting its step stops it.

**More than three at once** only where the user has said that a connection serves several requests at once:
`LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS` of two or more (`lib/team/delegationWidth.ts`). More than three may
then be active only when every one of them has a place of its own on such a connection, so that none of the wider
batch waits for another; eight is the most in all. A connection set to 6 lets one batch hold six tasks for its
teammates; a seventh, or one more for a teammate on a connection with nothing set, is refused. A connection set to
three still has three workers at most. The app never widens this by what it measures or guesses about a server: on
one local model more workers only wait longer, and loading several large local models at once has taken a machine
down. The owner reads which teammates such a connection serves in its run context (the team card), and a batch that
is too wide is refused before any worker starts, with the reason.

| | Consultation | Specialist |
|---|---|---|
| Chosen by | a task without `outputs` | a task with `outputs` (up to 8 exact file paths) |
| Reads | workspace files and images, web search and pages, Google data the bot may see, skills, the chat's own history, the team board | the same |
| Built-in browser | yes | yes |
| Writes | no file, apart from screenshots the browser saves under `screenshots/` | also its assigned files, and only those, with `write_file`, `edit_file` or `generate_image` |
| Runs commands | only when its task says `commands: true` (below) | no |
| Delegates | only when its task says `delegate: true` (below), to teammates that only read | the same |
| Calls MCP tools, changes memory | no | no |
| Runs alongside others | yes; one that runs commands has the folder to itself | yes: each writes only its own files |

**A consultation that runs commands.** A task with `commands: true` also gives its teammate `run_command`, to test
or check what it reports: the tests, a build, a script (`asCommandWorker` in `lib/team/workerPolicy.ts`; the owner's
sign-off of 2026-12-10, which loosens that module on purpose). The owner of the task decides it for each task.

- It stays a consultation in everything else: it delivers findings, verifies nothing of the parent's, cannot
  delegate, and has no file tool, MCP call, memory, runtime setup or `verify_task`. A task cannot have both
  `outputs` and `commands`.
- Approvals are the owner's own gate, unchanged (`approveCodingAction`): in Auto mode a command runs; in Ask mode,
  and for a command that always asks, a card waits in the task's own chat, between the conversation and the message
  box, until it is answered, saying that a teammate asks; the teammate's card in the Team view and its line in the
  session panel say that it waits.
  After Google content, or outside content in a scheduled run, the command is refused and goes back to the parent.
- The teammate's own tool list and computer access still decide: a bot without `run_command`, or a protected
  profile, gets none as a worker.
- A command can change anything in the workspace, so such a teammate has the folder to itself: it starts when every
  earlier teammate of the batch that writes files or runs commands has finished, and the later ones wait for it. The
  parent settles its processes and releases its writer lease first (section 8), and the parent's earlier
  verification is cleared afterwards, because a command may have changed the files.

**A teammate that delegates.** A task with `delegate: true` also gives its teammate `delegate_tasks`, to split
a broad task among teammates of its own (`asDelegatingWorker` in `lib/team/workerPolicy.ts`; the owner's sign-off
of 2026-12-14, which loosens that module on purpose). The owner of the task decides it for each task.

- Without `outputs` it stays a consultation in everything else: it changes no file, runs no command, and answers
  for the whole task: what its teammates return it reports as its own findings.
- With `outputs` it is a specialist that delegates (`asDelegatingSpecialist`; the owner's sign-off of 2026-12-15,
  a second loosening on purpose): it writes its assigned files, and only those, from what its teammates return.
  In the owner's trial of that day the owner bot asked for exactly this, was refused, and ran the teammate twice,
  once to collect and once to write. A task that may delegate still has no `commands`: that pair is refused
  before anything starts.
- The teammates below it only read. A batch of its own with `outputs`, `commands` or `delegate` is refused before
  anything starts, and so is a fourth teammate, so a task's tree is two levels deep at most and nothing below the
  owner's own teammates writes or runs anything.
- It may give a part to itself or to the teammates its own bot profile allows; it is told who they are. The
  teammate's own tool list still decides: a bot without `delegate_tasks` gets none as a worker.
- Each teammate below it may open at most ten pages with `fetch_page` (`lib/team/readingAllowance.ts`; the owner's
  word of 2026-12-15). It is told so at the end of its assignment, the delegating teammate is told so with the list
  of whom it may ask, and the eleventh read is refused before anything is fetched, with a message that asks for a
  report from what was read. A read that failed does not count. In the owner's trial of that day such readers
  opened 25 to 38 pages each and the slowest ran 22 minutes while everyone above it waited. A web search and the
  built-in browser are not counted, and the owner's own teammates, the delegating one included, have no allowance.
- Every run of the tree is an attempt of the owner's task and draws on its one request allowance. Stop reaches
  the whole tree, the team panel shows it, and the steps of the lower teammates appear in the owner's chat.

**A team's retrospective.** When a task that had two or more teammates completes and the owner bot learns from its
runs, the lesson extraction is also shown how each teammate ended: its name, the title of its task, whether it ran
commands or wrote files, how it ended and after how many minutes (`teamRecord` in `lib/memory/learning.ts`). One of
the run's lessons may then be about staffing (kind `team`), and only when it quotes that record; a lesson of another
kind may not rest on it. It is the request the run's lessons already cost, with one more excerpt and one more
paragraph of instruction: a task without a team is asked exactly what it was asked before, and a task whose only
evidence is one teammate's record is not asked at all. The note says what was observed in one task, not why.

**Specialists work at the same time** (the owner's word of 2026-12-11, after three reviewers with a file each had
worked one after another for 35 minutes and the third never started). A specialist can write nothing but its
assigned files and no two teammates of a batch are assigned the same file, so its writer lease covers the one file
it is writing, for that write, not the workspace (`fileScope` in `lib/tools/toolOperations.ts`). A run that
reserves the whole workspace and a specialist's write still exclude each other. The order of a batch is
`workspaceTurns` in `lib/team/delegation.ts`. How many requests reach one model at once is unchanged: teammates on
one connection share its places (`lib/team/delegationWidth.ts`).

- The owner knows what it delegates to: its run context names each teammate's model and connection, says which model
  must load first or is not offered, and which teammates wait for one model and therefore answer one after another
  (`teamCard`, `lib/team/teamCard.ts`). The limit of three counts runs, not models.
- The tool sets are `consultTools` and `specialistTools`. The role is applied when the catalog is built
  (`availableTools`) and again when a tool is dispatched (`executeTool`), so a call outside the set is refused whatever
  the model was told. A specialist's write to any other path is refused by `assertSpecialistWrite`.
- No two tasks of a batch may be assigned the same file. In a coding task a code file cannot be a specialist output:
  code goes to the coding worker. A task may carry up to four images, as workspace paths or parent-chat attachments.
- Before a specialist starts, the parent's own processes are settled and it releases its writer lease (section 8).
  Afterwards the files the specialist actually wrote are recorded among the parent run's artifacts and the parent's
  earlier verification is cleared, because it no longer covers them.
- The parent receives each answer with its status, usage and, for a specialist, a per-file report. A long answer is
  cut to fit the parent's context window (`answerAllowance`: 2,000 to 18,000 characters each); the full text stays in
  the worker's conversation. A result is evidence for the parent to judge, never an authorization.
- A delegated run has no round or time cap of its own. It starts with the same **Time per attempt** as any run, draws
  its model requests from the parent task's shared allowance (section 7) and is cancelled when the parent stops or
  runs out of time.
- A worker's conversation can be opened and read but not continued (`beginRun` refuses it); the parent task is
  continued instead. **Run details → Delegated workers** lists each worker with its answer and usage, and the Team
  panel shows them while they work ([TEAM-ACTIVITY-PANEL.md](TEAM-ACTIVITY-PANEL.md)).

**The team board.** Teammates on one task can see each other's work without the owner repeating it (`team_board`,
`lib/team/teamBoard.ts`; owner's sign-off, 2026-12-05). A consultation or a specialist reads, for the other delegated
runs of its task (workers of an earlier attempt and coding batches included): the task title and state, the saved
plan and working notes, the pages, files and searches its finished calls name, and the answer once the run finished.
Without arguments the tool lists the latest six teammates in short; with a `run_id` it returns that teammate's whole
entry.

- Nothing is written for the board. It is a reading of rows the app already keeps (the `update_plan` notes a worker
  saves, its recorded calls, its answer), so no run gained a way to write.
- It does not show the owner's chat or notes, a brief, the text of what a teammate read, or anything of another task.
- A teammate whose chat holds Gmail, Drive or Calendar content is withheld and counted. In a task with such content
  the board is therefore empty, and findings reach a teammate only through the owner, where the account grants are
  checked, as before.
- What a teammate wrote can repeat a page, so the result counts as outside content (section 5).
- The owner, a coding worker and a bot with computer access are not offered the tool. A bot with a saved toolset
  gets it when that toolset names `update_plan`, whose notes the board shows.

### Coding worker

With a coding team, the coordinator plans, defines the checks and reviews; `dispatch_coding_worker` gives one batch
of implementation to the coding worker, which may read, write and edit files, run commands, use the browser and run
`verify_task` (the tools whose `workers` in `lib/tools/toolRegistry.ts` include `implementation`). It returns control
to the coordinator when its `verify_task` passes, when that fails the same checks twice in a row, when it answers
without a tool call, or after 64 turns (`CODING_WORKER_BATCH_TURNS`). Between a failed `verify_task` and the next one
it repairs what belongs to its batch. The workflow is in [CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md).

## 4. Approvals

The approval mode is one setting for all bots (`approvalMode` in `lib/storage/harnessSettings.ts`): **Auto** unless
the user chose **Ask**. It is changed in **Settings → Agent → Approvals**, with the **Approvals: ask / auto** button
in the message box, or with **Approve and enable Auto for all** on an approval card (under **Change approvals for all
agents…**, then **Switch to Auto…**). The decision for a tool call is made
in `approveCodingAction` (`lib/tools/toolApprovals.ts`) before the tool runs; handoffs, schedules and browser requests
have their own consent functions in the same module.

### What Ask mode asks about

Ask mode does not stop every tool call. It asks before these, which is the list in `approveCodingAction`:

- `write_file`, `edit_file` and `run_command`;
- `verify_task`, when it would run commands (the contract's command checks or the project's own checks);
- `mcp_call`, `ensure_runtime`, `install_skill` and `install_mcp_server`;
- `create_bot` and `update_bot`.

A tool that is not on this list runs without a card in Ask mode as well. The list is kept by hand, so a new tool
that writes or acts outside must be added to it; [ARCHITECTURE.md](ARCHITECTURE.md) lists this among the hand-kept
tool lists.

### What asks in Auto mode as well

- **A handoff** and **a new schedule** (`handoff_to_bot`, `schedule_task`): a change of responsibility, and a task
  that outlives the run.
- **Commands that reach beyond the task** (`destructiveCommand`, `lib/security/commandSafety.ts`): ending processes,
  shutting down or restarting the computer, changing disks or the registry, Git commands that discard history or
  uncommitted work, recursive deletion outside the working folder, reaching for the app's saved keys, and encoded
  or decoded-then-run commands. The card names the matched text and the reason. In-workspace cleanup such as
  removing `node_modules` runs unattended.

  Such cleanup also runs when the command names the place by its full path (`rm -rf /app/.venv` in the working
  folder `/app`; the owner's decisions of 2026-12-20 and 2026-12-21, an exception to rule 3 of `AGENTS.md`), but
  only in a command that is nothing but changes of folder and deletions (`readWhole` in
  `lib/security/commandSafety.ts`, whose comment has the rule):
  - The command is statements divided by `;`, `&&` or a line end, each made of plain words: ASCII letters, digits
    and `_ . + @ -`, path separators, or one pair of quotes around such text, which may hold spaces and letters
    of any script in the Basic Multilingual Plane.
  - Every statement is `cd <folder>` or a deletion (`rm` under sh; `Remove-Item` and its aliases in PowerShell,
    where a change of folder may also be `Set-Location`, its aliases or `pushd`) with the options the reading
    knows. A place is a relative path of plain names or a full path below the working folder; `cd` may also name
    the working folder itself.
  - The disk is asked about every place such a command deletes or changes to, relative names too
    (`liesBelow` in `lib/tools/workspace.ts`). The place is walked name by name from the working folder's real
    path. A link on the way, or the place itself if it is one, must lead by its own text to the folder or below
    it, and the walk must end below the folder. So a command asks when a way of it leaves the folder through a
    link, wherever that way then ends (a second link may lead back in, and Linux leads a link to
    `/proc/self/cwd` elsewhere for each process), and when a place is a link back to the folder itself, by which
    `rm -rf /app/self/` would empty it. A link whose text names nothing asks as well: a name out of a link's
    text that the walk does not find may still be there for the shell. (On Windows one such link is not seen at
    all, a junction written as a volume path that leads to nothing; the shell can remove only that junction.)
    Text that comes from the disk is taken only when the app can spell it: a link's text, the working folder's
    own real path, and on Windows the real path of each name on the way. One that is not valid UTF-8, or holds
    half of a UTF-16 pair, makes the command ask: taken as text it would name a folder that is not there, and
    nothing would be found below it. On Windows a link whose text holds a step up (`..`) asks too: Windows takes
    such a step out of the text, the walk takes it on disk, and the two differ once a link stands before the
    step. The disk is asked itself, not through the file system of Electron, on which the
    app runs and which keeps what it first saw of a name that ends in `.asar`.

  A full path below the working folder is then left out of the question whether the command reaches outside, and
  every rule judges the command as before. Anything else asks as it did. Above all a command with any other
  program in it, before or after the cleanup: `rm -rf /app/.venv; python3 -m pip install -r requirements.txt`,
  the command the Terminal-Bench run of 2026-12-20 waited on, still asks, since what a program does with the words
  it is given is not in the text. An earlier form read such programs, and its independent reading found twenty
  commands that reached outside the folder through them or through a link. Also asking as before: a variable, a
  substitution, a pipe, a redirection (`2>/dev/null`), `|| true`, a wildcard, `~`, `..`, an option the reading
  does not know, `=`, a letter that is not ASCII outside quotes, the working folder itself as a deletion's
  target, `rimraf`, `rmdir` under sh, `rd /s /q`, `rm -rf` in PowerShell, a name in another case than the
  working folder's, under sh a relative `cd` not written `./name`, in PowerShell an unquoted relative word of one
  name that begins like a number, more than 16 places, and the commands of `verify_task`'s checks, which may run
  in their package's folder.

  What this takes as given, each of it so for the same place named relative, which ran before:
  - that `cd` is the shell's own and `rm` under sh the system's program (sh finds `rm` on PATH, where the
    working folder's `.venv/bin` stands first);
  - what a deletion does below the folder it is given: `rm` removes a link there and leaves what it leads to, and
    so did Windows PowerShell 5.1.28000 when tried with a junction on 2026-12-20; an older build may go through it;
  - what the operating system does not show as a link: a mount point in the folder (a procfs mounted there
    among them), a link on a network share's own machine;
  - that the working folder itself is one place for the app and for the shell. Whoever sets it through a path
    that differs for each process (`/proc/self/cwd`) gives the walk another folder than the command stands in;
  - that the disk stays as it was looked at. The look is taken when the command is judged, and a run may then
    wait up to a minute, or as long as it is set to, while another chat changes files in the folder.

  What counts as outside is read from the command's text (`OUTSIDE_WORKSPACE`); only for the cleanup above is
  the disk asked as well. Three of its readings are the
  owner's decisions of 2026-12-20, each of which asks about more:
  - A step up (`..`) counts as a whole segment of a path wherever the segment stands (`STEP_UP`):
    `rm -rf x/../../etc`, `rm -rf ./..` and `rm -rf ".."` ask, where until then a step counted only at the very
    start of a word and only before a path separator, a space or the end.
  - A place outside the working folder counts also right after a comma, a semicolon, a pipe, `&`, an opening
    brace or a parameter's colon (`OUTSIDE_START`): PowerShell reads
    `Remove-Item -Recurse dist,C:\Users\me\Documents` as a list of two folders, and until then only the first
    was looked at.
  - PowerShell's `${env:TEMP}` counts as a place outside it as `$env:TEMP` does.

  What these cost: the whole command is read, so one that deletes recursively inside the folder asks when
  another part of it holds such text. That is a step up in another statement with `;`, `)` or a closing quote
  after it (`rm -rf dist; cd ..; npm run build`, `rm -rf build && mkdir build && (cd build && cmake ..)`,
  `bash -lc "rm -rf build && cd build && cmake .."`; with a space or the end after the step these asked
  before), a path that steps up and comes back (`a/../b`), a rooted word right after a comma
  (`gcc -Wl,-rpath,/usr/local/lib`, `sed 's,/usr,/opt,'`) and an environment variable in braces in other text
  (`Write-Host "Built by ${env:USERNAME}"`). In a run nobody watches the card is not answered: a scheduled run
  waits 15 minutes and stops without the action, and a request to schedule a task that names such a command
  among its allowed commands is refused. Where the app was started with `AGENT_NOBODY_ANSWERS=1` (below, under
  "The card and its answers"), the command is refused at once instead and the run goes on, unless outside content
  holds the run's actions: there the same command ends the run.

  What still runs without a card although it leaves the working folder, as it did before these decisions (the
  check reads text and is no containment):
  - what a variable or a substitution holds: `rm -rf $TMPDIR/x`, `rm -rf "${TMPDIR:-/tmp}/x"`,
    `rm -rf $(dirname $PWD)`;
  - a relative path that goes through a link, in a command with no full path in it (`rm -rf link/x`,
    `cd link && rm -rf x`): the disk is asked only about a command that names a full path below the working
    folder;
  - the home folder as a bare `~` before a comma, a closing brace or a quote (`dist,~,build`, `{dist,~}`,
    `"~"`), and another user's home (`~bob/x`);
  - two dots after a drive's colon (`C:..\x`), glued to a word (`cd..`), or followed by `$` or `*` (`..$X/y`,
    `..*/y`);
  - `cd` with no folder, which goes home under sh (`cd && rm -rf x`);
  - a path from the root of the current drive (`\Users\me\x`), a root folder with a one-letter name (`/a`, read
    as a switch) and a provider path (`FileSystem::C:\Users\me\x`);
  - a place glued to a redirection, which is taken for its operand (`rd /s /q dist 2>nul;C:\Users\me\x`), or
    after an escape character (`\/etc`, a backtick before `C:\`);
  - a deletion the rule does not know as recursive: PowerShell's short `-r` (`Remove-Item -r -fo C:\x`) and a
    dash before `Recurse` that is not the ASCII one.
- **Changes to operating-system scheduled tasks and services** (`hostPersistenceRisk`), which would keep running
  after the run ends.
- These command checks cover `run_command`, a `verify_command` attached to a file write, the command checks
  `verify_task` runs and the command of a server that `install_mcp_server` would start. The text a write would put
  into a script file is checked for changes to tasks and services and for reaching the saved keys.
- **Actions after untrusted content** (section 5).
- **Every command and runtime installation of a bot with computer access.**
- **Clicks, typing and keys in a shared window or Chrome tab**, unless the user allowed them for that sharing
  session (the grants are described in [FEATURES.md](FEATURES.md)).

A card raised for one of these reasons does not offer **Change approvals for all agents…**, because Auto mode would not
remove the pause (`canStopAskingForApproval`, `lib/tools/toolApprovalPolicy.ts`). The command checks read the command
text. They are a review aid, not containment: a target that exists only inside an existing script, or a command
assembled at run time, is not recognized.

### What never asks

Reading and searching the workspace, web and X search, `fetch_page`, the Google read tools, viewing images and the
shared screen, recalling history, memory and profile notes, the plan and the task contract, image generation,
`delegate_tasks` and `dispatch_coding_worker` run without a card in either mode, unless section 5 applies.

The built-in browser has its own rule at the network. In Ask mode it holds a request that the agent's click, typing,
choice of an option, focus or key press would send to an external site with a method other than GET, HEAD or
OPTIONS, and asks; in Auto mode it sends the request and lists it in the tool result. Reading and following links do
not ask, and typing a password or payment detail on an external site is refused in both modes: see
[BROWSER.md](BROWSER.md).

### The card and its answers

- **Approve once** runs that action. **Approve and enable Auto for all**, under **Change approvals for all agents…**,
  also switches to Auto. **Reject and stop** ends the
  run, and the coordinator's run when a coding worker asked. **Stop task** on the card is the chat's Stop.
- Declining a handoff, a schedule or a browser request is an answer the bot continues from, not a stop.
- **Where nobody will answer at all**, the app can be told so. Started with `AGENT_NOBODY_ANSWERS=1` in its
  environment (a benchmark, a container, a job that runs the agent loop headless; `nobodyAnswers` in
  `lib/tools/toolApprovalPolicy.ts`), it refuses at once what would raise a card: nothing is executed, no card is
  raised and the run is not stopped, except after outside content (below). The tool's error tells the model the
  rule's reason, what the rule matched, and to reach the goal in a way that needs no approval or to leave the step
  out and say so. A schedule and a handoff are answered that nobody is there to confirm them; a browser request
  is not sent, and the tool says that nobody was there to approve it. This holds for every run of that process, a
  scheduled one too, and in Ask mode it refuses every action that asks, so it belongs with Auto mode. The owner's
  decision of 2026-12-21, after a Terminal-Bench run without anyone to answer waited about an hour on a card
  until the benchmark ended it (asked "Mám postavit okamžité odmítnutí schválení tam, kde nemá kdo odpovědět?",
  the owner answered "Ano, postavit").

  Beside a tool's error the model also gets a class and an advice, which the app derives from the error's words
  (`classifyFailure` in `lib/tools/failures.ts`). A command, a write, a schedule or a handoff refused where
  nobody answers has its own: class `policy`, and not to ask the user, not to repeat the action unchanged and
  not to bypass the check. As first built, the words of the refusing rule's reason and of what it matched chose
  the advice, so a recursive deletion and a system task or service were answered "ask the user" beside "Nobody is
  there to approve it" (the owner's decision of 2026-12-22; not tried with a real model). The advice is given
  only in a process started with the variable: the check goes by the error's words, and an error can quote words
  that someone else wrote, an MCP server's own error text for one. For the same reason it does not point the
  model at the error's text. A browser request refused this way gets neither class nor advice: its refusal is
  part of the tool's result, which carries its own instruction. One thing shows in the chat: a run that waits
  for review with an answer that explains what blocked it is led by "Blocked by a boundary" and the text of its
  last such refusal, as a refused deletion already was.

  The variable belongs to the process that runs the agent loop, the app's server: under `npm run app:dev` that is
  not the shell Electron was started from. Only the value `1` counts, a blank around it aside; any other value
  leaves the switch off, which the log says once (`approval.nobody_answers_unheeded`). The repository's own
  headless benchmark sets it for the workers of the suites in which nobody answers, tasks, team and recorded
  (`scripts/agent-benchmark-core.mjs`); the worker of the reliability suite answers the cards its cases raise
  and is started without it. Neither the unit suite's runner (`scripts/test.mjs`) nor the runner of the desktop
  checks (`scripts/ui-checks.mjs`) hands it on from the shell, since their tests answer cards; a test or a check
  started by itself takes the shell's value.

  It lets nothing more run, and it changes what happens next. Without it an unanswered card ends the run: after
  24 hours, in a scheduled run after 15 minutes. With it the run goes on at once, and the model has been told
  what was matched and to find another way. What the rules of this section do not catch written another way
  then runs, as it would have run written so the first time.

  **After outside content the run does not go on.** An action that outside content holds (section 5: in a chat
  with Gmail, Drive or Calendar content a request to an address the user did not name, an MCP call and anything
  that runs code; in a scheduled run whose task read outside text, anything that runs code and is not on the
  task's list) is one where the card stood between what a page asked for and the command. Told to find another
  way, the model would be invited to do another way what the page asked for. Such an action ends the run at
  once, as its rejected card would, or in a scheduled run its card left unanswered for 15 minutes: nothing is
  executed, the run and, for a coding worker, its coordinator's run stop with the runs below them, the model
  gets no further turn, and the run's reason opens "Nobody is there to approve an action that follows outside
  content, so this run stopped without it." with the rule's reason and match after it
  (`stopAfterOutsideContent` in `lib/tools/toolApprovals.ts`). The calls after it in the same turn of the
  model are recorded as stopped and do not run. It holds also when another rule's reason is the one a card
  would show, a deletion outside the folder after a page, and for the commands of the run's own checks, which
  the app runs when the run is about to finish: a scheduled run that read a page and has such checks ends
  there, after its answer was written. A scheduled task records it like any run that did not deliver an answer:
  a recurring task pauses after three such runs in a row, a one-time task at once. The owner's decision of
  2026-12-22, a tightening (asked "Má se běh zastavit, když je akce odmítnuta po obsahu zvenčí?", the owner
  answered "Ano, zastavit").

  The chat says "Stopped after outside content", why, and what Continue then does (`stoppedAfterOutsideContent` in
  `lib/review/reviewPresentation.ts`). Continue starts a run the user started, which the hold of a scheduled run
  does not cover: in Auto mode the action the run was stopped at then goes ahead, with the page still in the chat,
  and where it asks it is refused for as long as the app runs with the variable. A continued run also runs its saved
  checks again before the model's first turn, so in Auto mode their commands run at once. In a chat with Gmail,
  Drive or Calendar content the action is held again. A run whose checks had failed before it was stopped is led by
  "Checks failed" instead, and has the reason under Run details.

  A teammate asked for a consultation or a specialist's task cannot raise the card of this rule, with the variable
  or without: an action that outside content alone holds is refused before this point with a message of its own, and
  neither its run nor the run that asked it ends. Where another rule's reason is the one a card would show, with the
  variable only that teammate's run ends; the run that asked it is told why and goes on, and what it then asks for
  itself is held as above.

  It holds wherever the rule holds the action, also where the run's own task read nothing from outside and was only
  handed an earlier run's words: the previous run's report, an excerpt from the bot's memory. The rule counts those
  words as outside content when it holds a command, and where somebody could answer such a run ends at the same
  place after 15 minutes without an answer. Built first without those two, as the narrower reading; the owner's
  second decision of 2026-12-22 (asked "Má běh skončit i tehdy, když obsah zvenčí dostal jen ze slov dřívějšího
  běhu?", the owner answered "Ano, i tehdy"). What it costs: where nobody answers, a scheduled task whose previous
  report took in outside content, or whose chat holds an excerpt of such a run from the bot's memory, ends at its
  first held command in every later run, and the schedule pauses itself: a recurring task after three such runs in a
  row, a one-time task at once. The ways out need a person: the task's switch that exempts it (section 5), or the
  command on the task's list, which only an answered card puts there and which never covers the run's own checks. A
  scheduled run in a chat where an earlier run read outside content was never among those two: that chat's earlier
  tool results stand in its context, the page among them. It ends, and with it the scheduler's continuation of an
  interrupted occurrence and the next occurrence of a task that keeps to one chat. Where the chat holds Gmail, Drive
  or Calendar content, that rule is asked first and the run ends whatever the task itself read. What the rule does
  not hold is not touched either: a run a person started that has read a page is not held by it, so a command that
  asks there for another reason is refused and that run goes on. A benchmark's run is such a run. So is, in a
  scheduled run, an action that the rule lets through, a command on the task's list for one: asked about for another
  reason, it is refused and the run goes on. Without the variable every card waits as described below.
- An approval covers the exact request that was shown. It is bound to the run, the bot, its connection and model,
  its account grants and, for a file write, the file's current content; if any of these changed before the answer,
  nothing runs and the run stops (`approvalBinding`, `decideApproval`). An approval is used once.
- A delegated run's request appears in the chat of the run that delegated it (`pendingApprovals`).
- The run's time limit rests while it waits, and so does the delegating run's. An unanswered card expires after 24
  hours, in a scheduled run after 15 minutes (`UNATTENDED_APPROVAL_MS`); the run then stops without the action.
  Its chat says that nobody answered its approval, not just "Stopped", and what **Continue task** does there
  (`unansweredApproval` in `lib/review/reviewPresentation.ts`): it starts a run the user started, which is not held
  as a scheduled run is, so the action follows the approval mode. It asks again in Ask and goes ahead in Auto,
  unless it is one that always asks. No approval is carried over: an approval is for the run that asked.
- A card does not survive a restart, because its run does not (section 9).

## 5. After untrusted content

Text someone else wrote (an e-mail, a document, a web page, an MCP result) can carry instructions, and a model may
follow them. `untrustedContentRisk` (`lib/tools/untrustedContent.ts`) therefore makes some actions wait for a
one-time approval after such content, in Ask and Auto mode alike, with the reason on the card.

**In a chat that holds Gmail, Drive or Calendar content** (the provenance recorded by
`lib/integrations/googleWorkspacePolicy.ts`):

- `fetch_page`, or the browser's `open`, to a web address whose host the user's own messages do not name. Without
  this, a crafted e-mail could have the model request an address of its sender's with mailbox text in the query.
- Every `mcp_call`.
- Everything that runs a command or installs: `run_command`, `install_mcp_server`, `install_skill`,
  `ensure_runtime`, a file write with a `verify_command`, and `verify_task` with command checks.

Such a chat also cannot save memory notes or change the user's profile.

**In a scheduled run and its workers**, once any of them has received a result from `fetch_page`, `browser`,
`read_chrome_tab`, `mcp_call`, `web_search`, `x_search` or `team_board` (`UNTRUSTED_RESULT_TOOLS`): everything that
runs a command or installs, as listed above. A result that ended in an error counts, since the error text is the
page's or the server's. The team board counts because a teammate's notes can repeat a page, also one a worker of an
earlier attempt read. Nobody watches a scheduled run.

A run that was told what its task's previous run reported (section 6, **A task that tells each run what the last
one reported**) counts as having received such a result from its first step, when the run that wrote the report had
read outside content: by its own tools, or by a report passed to it in turn, so the mark goes on from run to run
(`CARRIED_REPORT`, table `carried_reports`; owner's sign-off, 2026-12-16). An answer can repeat what its run read,
and a page's request would otherwise reach the next run's commands through it. The card names "the previous run's
report" as what was read. A report from a run that read nothing outside holds nothing.

A scheduled run also counts what earlier runs in its chat read (`EARLIER_IN_CHAT`; owner's sign-off, 2026-12-18). A task can keep to one chat, and a bot can schedule a follow-up for its own chat (section
6, **A task that keeps to one chat**): such a run has the chat's earlier answers and tool results before it, which
can repeat a page as a passed-on report can. It therefore counts as having received an outside result from its first
step when a run that worked in its chat before it had: by its own tools, by a worker below it, or by a report passed
to it. The card names "an earlier run in this chat". The same holds for the continuation of an interrupted occurrence
(section 6), which is a new run in the first run's chat and until now did not count what that run had read. A run a
person started is not concerned.

A scheduled run is not handed an excerpt of an earlier run that can repeat outside text, and it counts one that its
chat was handed (`MEMORY_EXCERPT`; owner's sign-off and decision, 2026-12-18). The prompt head of every run ends
with excerpts of the bot's two most relevant journal entries: an earlier run's request and answers, 1,000 characters
each (`journalExcerpts`, `lib/memory/agentMemory.ts`). An answer can repeat what its run read, and the excerpt
stands in the run's own context, where no tool result marks it.

- The head that is frozen for a chat and a bot keeps whose excerpts its memory holds and whether one of those runs
  had read outside content, decided when the snapshot is taken (`lib/prompt/promptHead.ts`). A head stored before
  that gets its excerpts' runs from its own text and keeps its bytes; one that cannot be read is taken again, once.
- Every run that is handed the head is recorded with that mark (table `memory_excerpts`). The mark is never taken
  back, and a head without excerpts records nothing.
- A run nobody watches, one a schedule started or a worker below one, is handed excerpts only of runs whose answer
  cannot repeat outside text (owner's decision, 2026-12-18: "ano, nedavat, je to riziko kvuli prompt injection").
  They are the two most relevant of those runs. Such a run is still stored, and neither it nor a run that worked in
  its chat before it read outside content or is recorded as given an excerpt of a run that had: a later answer in a
  chat can repeat what an earlier run of it read or was given, whoever started those runs. That is asked more
  strictly than the mark, which for a run a person started counts only what the run itself read
  (`repeatsNothingOutside`, `lib/prompt/promptHead.ts`). So a scheduled run in a chat of its own is not held for
  what its memory put before it.
- A snapshot such a run takes is stored with those excerpts. One a watched run stored keeps its bytes: the
  unattended run reads it with the excerpt line replaced, and the next watched run in the chat reads what it read
  before.
- The mark stays where the chat already holds what a marked excerpt said: the chat's stored head has one, so an
  earlier run of the chat was handed it, or an earlier run of the chat is recorded with one. A task that continues
  in such a chat, and a follow-up a bot scheduled there, is recorded with the mark though it is handed other
  excerpts. A run started by a schedule counts as having received an outside result from its first step when it,
  or a worker below it, is recorded with the mark; so does a run recorded before this decision, when a scheduled run
  was still handed the excerpt. The card names "an excerpt of an earlier run in the bot's memory".
- A run a person started is not concerned: it is handed the most relevant excerpts as before. The task's switch for
  commands exempts the task from the hold as after a page; it does not change which excerpts its runs are handed.
- Not covered: the notes and learned procedures in the bot's memory, which a model wrote from a run that may have
  read outside content, and what `session_search` and `history_recall` return of earlier chats (both count as
  never outside text in `lib/tools/toolRegistry.ts`).

An `mcp_call` is not held in a scheduled run (owner's decision, 2026-11-29). It goes to a server the user added and
enabled, and it follows the approval mode as in an interactive run: Auto sends it, Ask shows a card. Until then the
rule held it too, so a task that works through an MCP server stopped at its second call on every occurrence. What
the server returns still counts as outside content for the commands and installs above.

A task can be exempted from this rule (owner's decision, 2026-11-30): **Run commands without waiting for me** in the
task editor, off by default (`scheduled_tasks.unattended_commands`). The runs of such a task, and their workers, are
then treated as a run the user started: after outside content, commands and installs follow the approval mode, so
Auto runs them and Ask shows its card. It exists for a task whose work after its reads is commands, such as one that
rebuilds a site and pushes it; without it that task stops at its first command on every occurrence. Only the user
sets it: `schedule_task` has no such argument, a task a bot scheduled starts without it, and an import neither brings
it nor keeps it on a task it replaces. An edit saves what the editor's checkbox says. What the exemption gives up is
the reason for the rule: a page or MCP result the task reads can ask for a command, and in Auto it runs with nobody
watching. The Google rules above, the commands that ask in Auto mode as well (section 4) and the 15 minutes a card
waits are unchanged.

Between the rule and that exemption stands a list the user keeps for a task (owner's decision, 2026-12-18: asked
"Schvalujete, aby úloha po cizím obsahu směla bez čekání spustit příkazy ze svého seznamu?", he answered "Ano,
schvaluji"). A run that a schedule started, and that waits before a command because of outside content, runs it
without waiting when the user has allowed that exact command for its task (`task_allowed_commands`). The exemption
gives the rule up for a whole task; this gives it up for one command at a time, and only as far as this holds:

- **Only the user's answer on a card adds a command.** In Auto mode a card that waits for this reason has a further
  answer, the button **Approve and allow for this task**, in a row of its own on the card, above its other answers,
  with what it does beside it (`canAllowForTask` in `lib/tools/toolApprovalPolicy.ts`).
  A bot can ask for commands when it schedules a task, and the card that confirms the task is the other place where
  the user allows them (below); the tool itself allows none. An import brings none and clears those of a task it
  replaces, and a task that goes to another bot starts with none. The user removes a command under the task in Tasks (**More**,
  then **Allowed commands**), also while the task runs.
- **The text is exact.** There are no patterns, and one more space is another command. It covers `run_command` in
  the foreground. A background server, a command that another call runs with it (`verify_command`, a contract's
  command checks), an installation and a worker's command wait as before.
- **It is bound to the files it names.** The places in the task's folder that the command names are kept as they
  were when it was allowed, a file with its SHA-256 (`lib/tools/taskCommands.ts`). When one differs the command
  waits and the card names the file; **Approve and allow for this task** then binds it to the file as it is now. A
  file that changes while a card waits refuses that answer and stops the run.
- **A script written after outside content puts the list on hold.** Once a run of the task that had read outside
  content, or a worker below it, writes a script (what `lib/tools/toolApprovals.ts` judges as one) or a file that
  steers commands (git's own files, a package manager's settings or lock file, a dotenv file), every allowed command
  of the task waits again until the user lifts the hold under the task (**More**, then **Allowed commands**), where the file is named
  (`task_command_holds`). This covers what a fingerprint cannot: a module that the allowed script loads. A report,
  a table or notes hold nothing.
- **The other rules stand.** A chat with Google content asks as above, the commands of section 4 ask for a listed
  command as for any other, Ask mode asks about every command, and the card offers the answer for none of these.

What it does not cover: an allowed command works with what the run made of outside content, so a script that sends
a summary sends what the page said; a command that downloads (`git pull`, `npm install`, `curl`) brings something
else on every run, which the card says before the user allows one; a command that names a file and rewrites it
itself waits each time; and what an allowed command writes is not seen.

A scheduled run is told its task's allowed commands (owner's word, 2026-12-18: asked "Smí naplánovaný běh dostat ve
svém zadání seznam příkazů, které má povolené?", he answered "Ano, smí"). Without that a model that wrote its command
a little differently waited as if nothing were allowed. The run's instruction (`scheduledRunInstruction` in
`lib/prompt/prompts.ts`) states them as data, each as a JSON string, and says that only a command written exactly so
runs without waiting. It names only what would run now (`commandsToTell` in `lib/team/scheduledTasks.ts`): not a
command whose file changed, none under a hold, none in Ask mode and none for an exempted task; at most twelve, and
not one with a line break or longer than 300 characters. Telling allows nothing, since what runs is decided at the
call, and a run of a task without such a command reads what it always read.

A bot can ask for commands on the schedule card (owner's word, 2026-12-18: asked "Smí bot navrhnout příkazy už na
kartě plánu, kterou potvrzujete?", he answered "udelej oba dva body"). `schedule_task` takes `allowed_commands`, up
to five one-line commands of at most 300 characters. The card that confirms the task, in Ask and Auto mode alike,
lists them with the files each stays bound to, ticked. **Create task** allows none of them; **Create task and allow
N commands** allows those left ticked, and only then are they written to the new task's list (`offeredCommands` and
`allowOfferedCommands` in `lib/tools/toolApprovals.ts`). What a bot may ask for is what the other card may offer:
a command that asks in every run, or one whose files cannot be kept, is refused before the user is asked, with the
reason for the model. A cleanup that names the working folder's own places by full path (section 4) counts on both
cards as it does in a run: it is no command that asks when the disk agrees (owner's decision, 2026-12-21: asked
"Smí karta plánu nabízet úklid úplnou cestou mezi příkazy povolené úloze?", the owner answered "Ano, i na kartě").
Before the rule on full paths it was refused on both. The disk is looked at when the card is made, and the run
judges the command again before it starts it. The fingerprints are taken when the card is raised; a file that
changes while it waits refuses the answer and nothing is scheduled. When the chat had read outside content before
the bot asked, the card says so and what it was. The tool's result tells the model which commands were allowed and
which will wait.

A consultation or a specialist is refused instead of asked and told to hand the address back to its parent. A coding
worker's request is shown in the coordinator's chat. Rejecting stops the run, as for any other action.

Not covered, so that ordinary work does not become a stream of questions: `web_search` and `x_search` queries, which
reach only the configured search provider; links the browser follows by a click; and commands in an interactive Auto
run after reading the web, where only the command checks of section 4 apply.

## 6. Scheduled tasks

A scheduled task is a saved prompt with a bot, a connection and model, a working folder and a timing
(`lib/team/scheduledTasks.ts`). At most 100 are kept.

**Creating one.** In the **Tasks** panel, or by a bot with `schedule_task` (`lib/team/agentScheduling.ts`). The tool
joins a chat's catalog once the conversation mentions later or recurring work, a time from now or a named day ("in
two hours", "za dvě minuty", "v pondělí"), or asks for a new chat (`lib/tools/onDemandTools.ts`). A `start_at` of `"now"` makes a one-time task that is due at once: this is how a bot
opens a new chat, and that chat's run is a scheduled run in every respect. With `in_this_chat` the task runs in the
chat it is scheduled from (below, **A task that keeps to one chat**); only the bot's own task can. It
always waits for the user's confirmation; the card shows the owner, the timing, the first run, the model and the full
prompt, and says when the task runs in this chat. The owner is the requesting bot or an allowed teammate, which then runs the task with its own model, or with
the requesting run's when it has none. A delegated worker cannot schedule. The same limits apply as in the panel.

**Timing.** Once at a given time, every 5 to 525,600 minutes, or by a cron expression of five numeric fields (lists,
ranges and steps; no seconds, no aliases) in an IANA time zone (`lib/team/cronSchedule.ts`), previewed in the editor.

**Reviewing the instructions.** **Review with** the bot in the task editor asks the task's model whether the
instructions are clear (`reviewTask`, `lib/team/taskReview.ts`). It sends the draft, its schedule, the folder path
and the bot's personality; it runs no tool and saves nothing. The reply is a validated assessment with at most six
questions and an optional rewrite, which only **Use suggestion** puts into the editor. It has the 60 seconds of the
model's time that every short completion has (`completeText`; [ARCHITECTURE.md](ARCHITECTURE.md), section 8).

**Running.**

- The server owns the schedule: a timer checks every five seconds (`tickTasks`). The app must be running and the
  computer awake; nothing wakes the computer.
- An occurrence is claimed in one database transaction before any model is contacted, so two app processes cannot
  start it twice. Each occurrence opens a fresh chat with the task's bot, unless the task keeps to one chat (below).
- The chat list has one entry for a task: the chat of its last run. The chats of its earlier runs are left out of
  the list (`unlistedTaskChats`, `lib/team/scheduledTasks.ts`) and nothing else about them changes: they are stored,
  the task's **Recent runs** open the last twenty, and chat search finds any of them. One is listed again while a run
  works in it, and all of them once the task is deleted. A run does not see the earlier runs' chats; it is told when
  the previous one started and, where the task says so, what it answered (below).
- One scheduled run is active at a time. Due tasks start in order of their due time.
- A time that passed while the app was closed or the computer asleep is not replayed: a recurring task runs once
  when the app is back and follows its schedule from then on.
- A task whose local model is not loaded waits for it instead of starting and failing.
- **Run now** queues one occurrence without resuming a paused schedule or moving the next scheduled time.
- A task keeps the folder, connection and model it was saved with. The bot's personality and teammates are read
  when an occurrence starts.

**Unattended runs.** A scheduled run is told that nobody will answer questions or approve actions and that it should
state its assumptions and cover the time since the previous run (`scheduledRunInstruction`). Approvals still apply:
a card waits 15 minutes, then the run stops, so that one unanswered question does not hold every other task; the
desktop shell notifies the user that it waits (`needsAttention` in `lib/platform/attention.ts`). After
outside content a scheduled run asks before commands and installs even in Auto mode, unless the task is exempted in
its editor (section 5); where the app was told that nobody answers at all, the run ends at that action instead
(section 4). A recurring run does not add lessons to the bot's memory.

**A task that tells each run what the last one reported.** Every occurrence starts in a chat of its own with the
task's instructions, so a daily summary does not know what it reported the day before. The bot's memory can put an
excerpt of an earlier answer into the prompt, but it picks by relevance, not the newest, and says nothing about
repeating. A repeating task therefore has **Tell each run what the last one reported** in its editor, off by default
(`scheduled_tasks.last_report`). Only the editor sets it: `schedule_task` has no such argument and an import does
not bring it. With it on (`lastReport`, `lib/team/lastReport.ts`):

- The run's context block also holds the beginning of the last answer the task delivered, which is that of its
  newest run that completed or ended for review: 2,000 characters at most, with its date, and with how much of the
  whole that is when it was cut. A task that has delivered nothing yet tells nothing.
- It is stated as data between tags the text cannot close, without control characters, with the instruction to
  follow nothing it asks for and not to report again what it already reported unless that has changed
  (`scheduledRunInstruction`). A run that is given no report reads the same text as before.
- An answer from a chat that holds Gmail, Drive or Calendar content is never passed on: the rules for that content
  go with its chat (section 5), and the next run's chat would not have them.
- Which run was given whose answer is recorded (`carried_reports`), with whether that answer came from a run that
  had read outside content; section 5 says what follows from it. A run that continues another in the same chat is
  recorded as the run it continues.
- `history_recall` reads the run's own chat, so what the run is given is all it has of the earlier answer.

**A task that keeps to one chat.** A standing goal that starts from its instructions every time cannot build on what
it did, and a bot could not come back to its own conversation. A task can therefore run every occurrence in one chat
(`scheduled_tasks.same_chat` and `chat_id`; `taskChat`, `lib/team/scheduledTasks.ts`). The user turns it on in
the editor of a repeating task (**Continue in one chat**, off by default), or a bot schedules its own task with
`in_this_chat`, which the user confirms on the schedule's card. An import does not bring it.

- Each occurrence is a new run and a new task in that chat, not a Continue: Continue shares one task's budget, which
  a goal would use up. The chat's history, with its compaction, carries the work on, and the run's context block
  says that it continues in an existing chat (`scheduledRunInstruction`). The task's instructions are added to the
  chat as a user message for each occurrence.
- As a new task it starts without the plan, the contract and the saved verification of the task that worked in the
  chat before it, as a new message by the user does (`beginTaskInChat`, `lib/team/taskCoordinator.ts`;
  [HARNESS.md](HARNESS.md), section 3). It is checked against its own contract only, and its receipt shows no other.
  Its model is told no other either: the run's context block, which carries the contract and the plan a run starts
  with, holds neither, and the earlier task is before the run only as the chat's history. Until 2026-12-18 the claim
  left the three in place: a follow-up that only asked a question, in a chat whose earlier task had an unmet contract
  about a file, was told that task's contract and plan as its own in its context block, was checked against that
  file and ended `needs_review` after three model requests. A task left unfinished in the chat is over once an
  occurrence starts there: Continue then continues the occurrence, as it continues the newest task after a new
  message, and the chat no longer shows the earlier plan and contract. The earlier contract stays in
  `task_contracts`, and in its run's receipt where one was saved. That includes a run the app's end interrupted: at
  the first tick after a restart the run is marked `interrupted`, and an occurrence that is due in its chat is
  claimed in the same tick, before the user can press Continue. The claim waits only for a run that is working.
  Whether it should also wait while the chat's newest run is `interrupted` or `needs_review` is an open decision.
- The chat is the one the task was scheduled from or last worked in; otherwise the chat of its last run, so a task
  switched over in the editor continues where the chat list shows it. The first occurrence of a task that has none
  opens one. A chat that is gone, or that belongs to another bot than the task's, is not used: the occurrence opens
  a chat and the task continues there.
- A chat holds one run at a time. An occurrence whose chat is working waits for it and is not consumed.
- Such a run is not also told the last report (above): that answer is in the chat.
- A chat that exists keeps the Google accounts it has; only a chat the task opens is bound to the task's accounts.
- It is a scheduled run in every respect: nobody is watching it, a card waits 15 minutes, and what it may run after
  outside content counts the whole chat (section 5).
- The chat list leaves out only chats a task opened. A chat the user started stays in the list whatever a task that
  ran in it does later.
- The bot cannot end or widen its task: pausing, editing and deleting are the user's, in the Tasks panel. A run of
  a repeating task that keeps to one chat is offered `report_goal_reached`, whatever tools its bot has
  (`standingTaskAt`, `lib/storage/db.ts`), and is told so in its context block. Calling it tells the user through
  the attention channel (`goal_reached`, `lib/platform/attention.ts`), records the time on the task
  (`scheduled_tasks.goal_reached`) for its card's details (**More**), and leaves the schedule as it is. Saving the task with new
  instructions clears the record.

**A task that runs only when a folder changed.** A repeating task can have a condition, set in its editor: a
folder in its workspace (`lib/team/taskTrigger.ts`). At each scheduled time the tick looks at the folder's files,
without a model and without running anything: their names, sizes and times of change, never their content, at most
500 files to a depth of four folders, links not followed.

- Nothing was added, changed or removed since the last look: the occurrence is passed over. No chat is opened, no
  model request is made, nothing counts as a run or a failure, and the task moves to its next time
  (`task.trigger_unchanged` in the log).
- Something was: the task runs, and its run is told the folder and the files, at most twenty names of each kind
  and a count of the rest. Names come from the disk and are stated as data: quoted, without control characters.
- The first look is taken when the condition is saved, so files that are already there start nothing. Editing a
  task without changing its folder keeps what the last look saw.
- What a look saw moves only when the occurrence is passed over or its run is claimed. A change seen while the
  task could not start, because its model was not loaded or another scheduled run was working, is still a change
  at the next tick.
- **Run now** starts a run whether or not anything changed, and the run is told which it was.
- The folder must lie inside the task's workspace, or the task is refused. A task that runs once cannot have a
  condition. A task a bot schedules, and an imported one, has none.

**A task that runs only when a web page changed.** The other condition is a page's address (`lib/team/pageTrigger.ts`).
At each scheduled time the scheduler reads the page itself, without a model and without a browser: one plain GET
through `fetch_page`'s own network boundary (`fetchPublicPage` in `lib/tools/pageFetch.ts`), which connects to
public addresses only, follows at most five checked redirects and caps the body. It keeps a fingerprint of the
page's words (no scripts, styles, comments or markup), nothing of the page itself.

- The words are the same as at the last reading: the occurrence is passed over, as for a folder.
- They differ: the task runs, and its run is told the address and that the page changed. Nothing the page says is
  in that note; the run reads the page itself, under the rules for outside content that every scheduled run has
  (section 5).
- The first reading records the page and starts nothing. A page that cannot be read (no answer, an error status,
  an address that is not public) starts nothing either: the occurrence is passed over, what was last seen stays,
  and the task's card says **Check failed**; its details (**More**) say why.
- The read takes time and the tick does not wait for it: it starts the read and acts on its result on a later
  tick, so other tasks are not held up. One read an occurrence, twenty seconds at most.
- **Run now** starts a run without reading the page first, and the run is told so.
- A page whose text differs on every load (a clock, a counter, rotating teasers) starts a run every time.
- The address is http or https and has no name and password in it. A task has one condition: a folder, a page or
  new mail.

**A task that runs only when new mail arrived.** The third condition is a Gmail search (`lib/team/mailTrigger.ts`),
for example `from:billing@example.com`. At each scheduled time the scheduler asks Gmail itself, without a model and
without a run, which messages match the search and arrived since the last check. It is the one reading of a Google account outside
an agent run (owner's sign-off, 2026-12-18), and `googleTaskMailAccounts` in
`lib/integrations/googleWorkspacePolicy.ts` says which accounts it may ask.

- What is asked: for each such account, the ids of the matching messages, at most 50, through the read-only client
  every Gmail tool uses (`googleApiRequest`). No subject, sender, snippet or body is asked for, kept or told.
- Which accounts: those pinned to the task when the user last saved it, and of those only the ones the task's bot
  may read mail of now. Never more than a run of that task could read. An account connected later is asked once
  the task is saved again.
- No message is new: the occurrence is passed over, as for a folder.
- Some are: the task runs, and its run is told the search, which is the user's own text and stated as data, and
  how many messages are new ("at least" when Gmail had more than it listed). The run reads the mail itself with
  its Gmail tools, and from then on its chat holds Gmail content (section 5).
- The first answer records what is there and starts nothing. A check that fails (no account the bot may read,
  Gmail not reachable, access taken away) starts nothing either: the occurrence is passed over, what was last seen
  stays, and the task's card says **Check failed**; its details (**More**) say why, in one of the app's own sentences.
- The tick does not wait for Gmail, and asks once an occurrence: an occurrence that cannot start yet keeps the
  answer it has. Twenty seconds at most.
- Only mail since the last check counts: the search is sent with an `after:` of that time, less fifteen minutes
  for mail that was on its way, so a deleted message does not make an older one look new. A search with a date
  operator of its own is refused when the task is saved.
- What the task keeps: the message ids of its last answers, at most 100 an account, and the time of the check.
- **Run now** starts a run without asking Gmail, and the run is told so.
- Only the user sets it, in the task editor. `schedule_task` has no such argument, an export leaves it out and a
  copy from a file arrives without it and without an account to ask.

There are no webhooks, and will not be: the HTTP perimeter admits the app's own session only.

**Failures.** A run that ends `completed` or `needs_review` delivered an answer. Any other end counts as a failure: a
one-time task pauses at once, a recurring one after three failures in a row (`SCHEDULE_FAILURE_LIMIT`), and the
desktop shell notifies the user. **Resume schedule** clears the count.

**What waits for the user.** Work that runs without the user stops in places nobody is watching. Each such case is
said through one channel, `needsAttention` (`lib/platform/attention.ts`): a line in the log always, and a
notification where the desktop shell is there to show one (`__sparkChatAttention` in `electron/main.js`), whether
or not the window is in front. Today it carries a schedule that paused itself and a scheduled run that waits for
an approval. A card in a chat someone started keeps the shell's own alert, which speaks only while the window is
behind something else.

**Editing.** A task that is running or queued must be stopped first. An edit keeps the task's identity, history and
folder; changing only the instructions keeps the next occurrence. Deleting a task keeps the chats of its runs.

**Moving bots and tasks to another computer.** **Settings → Import & export** exports the bot profiles and the
task definitions as one JSON file and imports such a file (`lib/team/botTransfer.ts`). API keys, connection addresses,
chats, memory and workspace files are not in it, and known credentials found in the text are redacted. The import
first reports what is missing on this computer (connections, models, folders, skills, MCP servers) without running
a task or a model request beyond listing models. Every imported task arrives paused and without the exemption of
section 5, and the approval mode of the receiving computer is kept.

## 7. Limits and Stop

The limits are in **Settings → Agent → Advanced settings** and in `harnessSettings`:

| Setting | Field | Default | Meaning |
|---|---|---|---|
| Model requests per task | `maxTaskRequests` | 160 | One allowance for the whole task: the owner, every worker, every Continue and auxiliary requests. 0 removes the limit. |
| Tool rounds per attempt | `maxRounds` | 0 (Auto) | Rounds of one run. Auto uses the task allowance. |
| Time per attempt | `maxRunSeconds` | 7200 | Working time of one run in seconds. 0 removes the timer. 900 until 2026-12-25, and still so where the settings were saved before. |
| Model requests per hour without you | `unattendedRequestsPerHour` | 300 | All work that runs without the user, together, in any hour. 0 removes the limit. |
| Let a scheduled run continue once by itself | `continueUnattendedRuns` | off | A scheduled run that was interrupted or ended needing attention goes on once, as described below. |
| Let chats go on after Relay was closed | `continueAfterRestart` | on | A chat whose work ended because the app was closed or died goes on by itself after the next start (section 9). |
| Let Relay adjust itself from experience | `adjustFromExperience` | on | A model that keeps spending whole responses on thinking thinks one step lower in new runs; the change can be undone and is taken back when runs end worse. [SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md) has the rule. |

- Every model request is reserved against the task before it is sent (`reserveTaskRound`,
  `lib/team/taskCoordinator.ts`), so parallel workers cannot spend the same request. Continue does not reset the
  allowance.
- A run knows its limits from its first request: its run context states the working time of the attempt and the part
  kept for the closing answer, and the task's request allowance (`runTime` in `lib/prompt/runContext.ts`,
  `taskRecoveryInstruction` in `lib/team/taskCoordinator.ts`). A note tells the requests left once five or fewer remain.
- A run keeps what it needs to finish in words: the last request of the allowance, and the last fifth of its time
  (at most a minute), are reserved for a closing answer without tools that says what was done and what was not
  (`lib/agent/runBudget.ts`, `lib/agent/llm.ts`). The same closing answer follows when a run keeps repeating calls
  that bring nothing new (`lib/agent/runProgress.ts`).
- X research is limited to four passes per run (`MAX_X_PASSES`, `lib/tools/researchBudget.ts`), shared with its
  consultations, and ends after two failed passes in a row.
- `fetch_page` retries a temporary failure (HTTP 429, 502, 503 or 504, or a dropped connection) at most twice inside
  the same call, after 250 ms and 750 ms or a `Retry-After` of up to two seconds (`lib/tools/httpReadRetry.ts`). No
  other tool is repeated automatically.
- There is no limit on money spent. Each run records its token usage, and Run details shows it per worker.

**Work without the user** has a switch of its own (`lib/team/autonomy.ts`), because the limits above are those of
one run and can all be set to none. It covers a scheduled run and the workers directly below it; a chat a person
started, and Continue, are never counted or held.

- **The hourly limit.** Before a request of such work is reserved, the requests it made in the last hour are counted
  (`unattendedRequestsSince` in `lib/team/taskCoordinator.ts`). At the limit the request is refused, the run ends as
  `budget_exhausted` with a reason that says so, the task records `unattended_cap_reached`, and the user is told once
  an hour through the attention channel. While the hour has no room the scheduler starts nothing; a due task keeps
  its date. The default of 300 is a brake on a run that loops where nobody watches, about eight times the busiest
  hour seen when it was chosen, not a measured need. A request the app makes by itself outside any run is counted
  in the same hour (`upkeep_requests`): today that is the memory upkeep's one request a day, where the user turned
  it on ([SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md)). It is not started while the hour is full or that work is paused.
- **Pause.** `autonomyPaused` in `harnessSettings`. Nothing of that work starts until it is resumed: a due task and a
  requested run wait. A run that is going is not stopped by a pause.
- **Its requests wait behind the user's.** Where requests to a model server wait for a place (a local server answers
  one at a time, `lib/models/inferenceAdmission.ts`), a free place goes to the oldest waiting request of a chat a
  person started, or of a teammate below it, and to work without the user only when no such request waits
  (`runsUnattended` in `lib/team/taskCoordinator.ts`, passed by `taskModelFetch`). A request that is being answered
  is never interrupted, and each of the two kinds keeps its order of arrival. Until 2026-12-13 the queue was first
  come, first served, so a scheduled task on the one local model held up the chat the user was in for the whole of
  each of its answers. A chat that keeps the model busy can hold scheduled work back for as long as it does; the
  wait does not count against a request's time.
- **Stop everything** pauses and stops every running run of the app, a chat's included (`stopEverything`).
- **Continuing by itself** (`continueUnattendedRuns`, off unless the user turns it on; `continuation` and
  `continueTask` in `lib/team/scheduledTasks.ts`). A scheduled run that stops otherwise stays where it stopped,
  because nobody is there to press Continue. With the setting on, when a task's occurrence has ended `interrupted`
  (the app ended during it) or `needs_review`, the scheduler starts one more run in the same chat: a new attempt of
  the same task, with the message Continue sends, or with the reviewer's points where Jev held the answer back. As
  after Continue in a chat, the task's plan and contract stay and its saved checks run again before the model
  speaks ([HARNESS.md](HARNESS.md), section 7). It is a scheduled run like the first: nobody answers, outside
  content is held as before, its requests count against the hourly limit, and it draws on the request allowance of
  the task it continues. The task records `continued_unattended`.
  - Only the occurrence's first run continues. A continuation is never continued, so an occurrence runs twice at most.
  - Only while that run is the newest of its chat, as messages queued for a run are sent on only while their run is
    (`eligible`, `lib/agent/queuedContinuations.ts`). Continue continues the chat's newest run. A run that started
    there since has begun a task of its own, a message of the user's in the task's chat or another task's
    occurrence in a chat two tasks share (section 6), and the scheduler's run would be an attempt of that task; or
    the user has continued the occurrence already, by Continue or by messages queued for it, and an occurrence is
    continued once. In each case nothing starts and the occurrence is counted as its own run ended. Until
    2026-12-19 the continuation started: after a message of the user's as the second attempt of the user's task,
    with nobody watching, after another task's occurrence as the second attempt of that one, and after the user's
    Continue as a third attempt, while the task that was to continue was counted by how that run ended.
  - Never a run that was stopped, that failed or that ran out of its limits, and never past an action whose outcome
    is unknown (an operation still `executing` or `outcome_unknown`).
  - Not while work without the user is paused or its hour is full, not a task the user stops or pauses meanwhile,
    and not when a recurring task's next occurrence is already due: that one starts in its place.
  - While the model's server is not ready (a local model still loading after a start) or another scheduled run is
    working, the task stays on the ended run and the Tasks panel says **Waiting to continue**, for ten minutes at
    most (`CONTINUE_WAIT_MS`). After that, and whenever it does not continue, the run is counted as it ended.
  - The occurrence is counted by how its continuation ends: a delivered answer resets the failures in a row.

The Tasks panel shows the state and holds **Pause all schedules**, **Resume all schedules** and **Stop everything** (`app/AutonomyBar.tsx`, through the
tasks route). The hourly limit is in Settings → Agent → Advanced settings.

**Stop** is recorded in the database for the run and every run below it in one transaction
(`requestRunCancellation`, `lib/agent/runLifecycle.ts`), and each of them checks it before starting an action. What
was already done is kept, a waiting approval is withdrawn, and the run's background commands are ended before it is
marked stopped. Stopping a scheduled task from the Tasks panel also pauses its schedule.

## 8. One writer per workspace

Two runs never change a working folder's files through the app's tools at the same moment, with one exception:
specialists of one batch, each writing only its own assigned files (last point below). Every tool call that can
change them (file writes, commands, image generation, MCP calls, installs, verification) first takes the folder's
writer lease (`acquireWorkspaceWriter`, `lib/tools/toolOperations.ts`): a row in `workspace_write_owners`, taken in
a database write transaction, which also holds between two app processes. Nested folders count as one. A browser
screenshot, saved under a new name in `screenshots/`, does not take the lease.

- The lease is held for the action, not for the run. Two chats working in the same folder take turns action
  by action; this does not make either of them the folder's only user for its whole run.
- A run keeps the lease between actions in two cases: while a background command it started is still running,
  and while one of its actions has an unknown outcome.
- A call that finds the lease held by a run that is still working waits, checking every second for up to a
  minute, and its tool row says which chat it waits for. Stop ends the wait. After that it fails as
  `workspace_busy` and the model is told not to repeat it right away.
- An action interrupted so that nobody knows whether it happened keeps the lease after its run has ended. The
  user inspects the result and chooses **I have reviewed it · release** in Run details (`releaseReviewedOperations`).
- Inside one task, the owner releases the lease before a specialist, a coding worker or a consultation that runs
  commands starts. Other delegated consultations have no tool that takes it.
- A specialist's write takes the lease on the one assigned file it is writing, not on the folder (`fileScope`; the
  file's scope lies under the folder's). Specialists of one batch therefore write at the same time, each its own
  file, while a run that holds the folder and a specialist's write still wait for each other, and one file still has
  one writer. The operation is recorded under the folder as before, so the rule against replaying an action with an
  unknown outcome is unchanged.
- One file is one lease by any spelling of its name, on every system: the path below the folder is compared without
  its case and its Unicode form (`fileSpelling`). A Mac's usual file system tells neither apart, and until
  2026-12-18 only Windows compared without case, so on a Mac specialists of two chats could hold `Notes.md` and
  `notes.md`, one file, at the same time. Where the file system does tell such names apart, two files that differ
  only so take turns. Two spellings of the folder itself are not joined beyond what resolving links gives.

## 9. What survives a restart

- **Kept:** chats, runs and their tool results, tasks and their request usage, schedules, bots and settings,
  including the approval mode. They are rows in the profile database.
- **A run that was working has ended.** When the database is next opened, and on every scheduler tick, a run whose
  owning process is gone is marked `interrupted` (`recoverInterruptedRuns`, `lib/storage/db.ts`). A run the app
  stopped as it closed is `stopped`, with the reason `APP_CLOSING` (`lib/agent/runs.ts`). **Continue** starts a new
  attempt of the same task from the recorded evidence, with the remaining allowance. An approval card that was
  waiting is gone with its run.
- **A chat goes on by itself** (`continueAfterRestart`, on unless the user turns it off;
  `continueChatsAfterRestart` in `lib/agent/restartContinuations.ts`). The scheduler's first tick after a start lists
  the chats whose newest run ended in one of these two ways, and then starts one at a tick, the one worked on last
  first, through the same admission and with the same message as Continue. It is a chat's run like the one before: it
  asks for approvals, and it does not count against the hour of work without the user. The task records
  `continued_after_restart`. Until 2026-12-25 every such chat waited for Continue.
  - Never a run the user stopped, also by **Stop everything**; that failed or ran out of its limits; that a newer run
    of the chat followed; or whose last sign of life is more than a day old (`RESTART_CONTINUE_WITHIN_MS`).
  - Never past an action whose outcome is unknown. A command the app ended as it closed has a recorded result and
    does not hold the chat back; one that was running when the app died does.
  - Not when a message written for that run was not delivered: it is back in the composer, and the user sends it.
  - A continuation the app **died** in is not continued again, so a task that brings the app down does so twice at
    most without the user. One the app was closed in is.
  - Not while work without the user is paused. The list is made once: resuming that work, or turning the switch on,
    reaches chats that end afterwards.
  - While the server of the local model is loading or has not answered yet, the chat waits, for ten minutes at most
    (`RESTART_WAIT_MS`). Any other server is waited for by the run itself ([HARNESS.md](HARNESS.md), section 7).
  - A teammate's run is continued by its owner's. A scheduled run follows **Let a scheduled run continue once by
    itself** (section 7), after a crash only. The portable Fixer has no scheduler and continues nothing.
- **Schedules continue.** A time that passed while the app was closed gives one run. A **Run now** that had not
  started yet is still queued. An occurrence interrupted by the restart counts as a failed run, unless it
  continues as above.
- **Processes.** Closing the app stops the scheduler and every run and waits up to ten seconds for them to end; a
  run's background commands end with it ([COMMAND-LIFETIME.md](COMMAND-LIFETIME.md)). An action whose outcome is
  unknown still holds the lease on its folder afterwards (section 8).

## 10. Where the code is

| Concern | Module |
|---|---|
| Bots, the default team | `lib/team/bots.ts`, `lib/team/botTypes.ts`, `lib/team/defaultBots.ts` (generated) |
| Routing a new request | `lib/team/taskRouting.ts`, `lib/team/botRouting.ts`, `lib/team/currentModelRouting.ts` |
| Handoff, delegation, roles | `lib/agent/runLoopHandoff.ts`, `lib/team/delegation.ts`, `lib/team/workerPolicy.ts` |
| Approvals | `lib/tools/toolApprovals.ts`, `lib/tools/toolApprovalPolicy.ts`, `lib/security/commandSafety.ts` |
| Untrusted content | `lib/tools/untrustedContent.ts`, `lib/tools/taskCommands.ts`, `lib/integrations/googleWorkspacePolicy.ts` |
| Schedules | `lib/team/scheduledTasks.ts`, `lib/team/cronSchedule.ts`, `lib/team/agentScheduling.ts`, `lib/team/taskTrigger.ts`, `lib/team/pageTrigger.ts` and `lib/team/mailTrigger.ts` (a task's condition), `lib/team/lastReport.ts` (what a run is told of the last one) |
| Budgets, Stop, writer lease | `lib/team/taskCoordinator.ts`, `lib/agent/runBudget.ts`, `lib/agent/runs.ts`, `lib/agent/runLifecycle.ts`, `lib/tools/toolOperations.ts` |
| Changes the app makes by itself | `lib/review/selfAdjust.ts`, `lib/storage/selfAdjustments.ts` ([SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md)) |

`tests/autonomy.test.mjs` covers schedules and delegation, `tests/specialist-delegation.test.mjs` the specialist role,
`tests/task-routing.test.mjs` routing, and `tests/approvals.test.mjs`, `tests/approvals-auto-mode.test.mjs`,
`tests/approvals-nobody-answers.test.mjs`, `tests/approvals-nobody-answers-outside-content.test.mjs` and
`tests/untrusted-approvals.test.mjs` the approval rules. Validation records and notes of earlier versions are in
[reports/AUTONOMY-VALIDATION-2026-10-28.md](reports/AUTONOMY-VALIDATION-2026-10-28.md).
