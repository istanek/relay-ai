# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. For how the application works
now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased

The source is ahead of 3.3.0 by the changes below. A change made after a release is listed here until the next one.

- **A handoff to a bot made during the run is no longer refused.** A bot that created a new bot and added it to its
  teammates (a bot such as "James" made on the user's word) could not hand the chat over in the same run: the check
  read the team as it was when the run started and answered "This bot is not an allowed teammate". `handoff_to_bot`
  now reads the stored team, so a teammate added in the run is allowed at once and one removed is refused at once;
  the user still confirms every handoff. A run can write its own team settings (`update_bot`, `create_bot`), also in
  Auto mode without a card, so it can now add a teammate and ask for a handoff to it in one run; the card does not
  say the recipient is new, and the owner decided on 2026-12-20 that the card is enough. Not changed:
  `delegate_tasks` and `schedule_task` still check the run's snapshot of the team, so a bot made in the run cannot
  be asked for a consultation or given a scheduled task until the next run. A bot that began the run without
  teammates has no `handoff_to_bot` in that run. Tried with a test only, not in the app.
- **A quit no longer leaves a dead app behind unsaved text.** A page with unsaved text (the code editor, the task
  editor) refuses to close. In 3.3.0 a quit that did not begin with the window's close button (**Quit** in the macOS
  menu, Cmd+Q) ran its cleanup and closed the database before it asked the window: the window stayed, and from then
  on reading chats or tasks failed (the server answered 500) until the app was started again. Closing the window,
  which is how the app is quit on Windows and Linux, was not affected. A quit now asks the app window to close first
  and stops nothing until it has closed. When the page refuses, the quit ends there and the app goes on as it was;
  the page shows nothing, as when its close button is pressed over unsaved text, so the window comes to the front,
  and the log has `app.quit_refused`. With no unsaved text the window closes at once and the cleanup runs without
  it, as it does when the window is closed by its button. A page that does not answer at all is closed after about
  a second, as before, and the quit goes on. One case is as it was: a window opened again from the Dock while the
  cleanup runs can still refuse after it. Tried on Windows with the real shell over its own server from the 3.3.0
  build, the quit asked for by a script, with and without a debugger attached, and by the desktop check
  `ui-quit-unsaved` as Relay and as the Fixer; not tried on macOS.
- **A quit that a page gave up no longer hides a failed load.** A page with unsaved text (the code editor, the task
  editor) refuses to close, and a quit ends there. In 3.3.0 the shell went on as if it were quitting: a window opened
  again from the Dock whose page failed to load was destroyed, with only `app.start_cut_short` in the log. It now
  shows the start-failure window and logs `app.window_load_failed`. The case is rare: the app window has to be closed
  while a hidden window still keeps the app running. Tried with the real shell over a stand-in page on Windows, the
  Dock click driven by the `activate` event; not tried on macOS. What such a quit left behind in 3.3.0 is the entry
  above.
- **Jev's decision model on this computer gets the time its questions need, beside a chat model on the same GPU.**
  In 3.3.0 it was waited for as long as TypeSafe: 2.5 seconds for a check before or during the work and 30 seconds
  for the final review. TypeSafe answers in under a second whatever the size; a decision model reads every token on
  your GPU, and reads the task's evidence once for each question of a review. Beside a large chat model it lost
  content checks of a few thousand tokens at 2.5 seconds and every larger review at 30. It is now waited for by the
  size of the question, at the speed it read beside a generating chat model (1,200 tokens a second, or its own
  recent speed when that was slower): up to 6 seconds for a check and up to 90 seconds for a review. TypeSafe's
  limits are unchanged, and with a TypeSafe key it still answers when the decision model does not, so one question
  is waited for at most 8.5 seconds and a review 2 minutes (11 seconds and 2.5 minutes when the model has to be
  started first), and a review never past its run's time limit: a run whose answer is written now completes with
  "Jev: unavailable" where the limit used to stop the review and the run with it. Suggestions, content checks and
  the ranking of search results, which gave up by a timer of their own without asking TypeSafe, now follow the same
  rule. A teammate's lesson check on a model on this computer no longer runs in the middle of the task, where it
  took the GPU from Jev's checks and from the review of the task's answer: it waits until the task has ended, and
  such checks then run one after another. What that costs: a lesson check that was still waiting is not made when
  the task is stopped, when the next request comes or when Relay is closed. A review that ran out of time now says
  who did not answer: "Jev's service on this computer timed out", where it said "TypeSafe review timed out" of
  both. Tried with stand-ins for both models; not yet with a real decision model beside a real chat model.
- **The decision model is started by the GPU's memory, and a start that failed says why.** The decision model runs
  in a server of its own beside the chat model whenever the GPU has room for both. With the llama.cpp that Relay
  installed for an NVIDIA GPU, Relay now asks how much GPU memory is free before each start, and starts the model
  with as much room for a question as that memory allows. NVIDIA Nemotron 3.5 Decision 8B takes about 17.7 GiB with
  room for a question of 32,768 tokens, 10.6 GiB with 16,384 and 7.5 GiB with 8,192, measured by three starts on 20
  December 2026; its file is 4.8 GiB. With about 17.7 GiB of GPU memory free it runs with the largest, as in
  3.3.0. **With less it now runs with a smaller one**: beside a very large chat model, and also alone on a GPU of 12
  or 16 GiB. In 3.3.0 it was started with the largest whatever the memory, and
  where the GPU was short Windows gave it the computer's memory in the GPU's place: beside a 95B chat model on a GPU
  of 72 GiB it ran that way, and one such start failed after more than two minutes in which the app stopped
  responding. A question that is larger than the room the model runs with is not sent to it: it goes to TypeSafe, or
  has no answer without its key. With the largest room that is none; with 16,384 or 8,192 tokens it is most final
  reviews of real tasks, and the routing question of a team of eleven or more. When there is no room for the
  smallest, nothing is started by itself and the model's row says how much is missing; **Run** starts it all the
  same, with the smallest, for that one start: after ten idle minutes or a restart of Relay it has to be pressed
  again. A model that was started with less room keeps it until it is stopped. For another decision model the file
  and about 1 GiB are counted, a low guess, and only the largest room is known for it: where that does not fit,
  nothing is started by itself and **Run** starts it with the largest. A start that runs out of memory after all
  says **The GPU ran out of memory**, where it showed the place in llama.cpp's source at which the driver gave up.
  After a start
  that failed, a question no longer starts the model again at once: for five minutes it goes to TypeSafe, or gets no
  answer without its key, and **Run** starts the model at any time. The memory was measured with real starts on a
  GPU that was free; the choice of the room and the refusal were tried with a simulated engine and a simulated
  `nvidia-smi`, not yet beside a real chat model, and the model's answers with a smaller room were not compared
  with its answers with the largest.
- **For developers: the desktop check `ui-portable-lifecycle` ends an app it could not close, once.** After a failed
  step the check closed the app without a time limit, a second time when the step had already ended it; it now ends
  it within 20 seconds on every path. `tests/quit-during-startup.test.mjs` compares the lines it guards with their
  indentation, so a line that is commented out or moved into a nested block fails it.
- **A run is no longer stuck after a command named a folder as its output.** A command says which files it
  delivers. When it named a folder it was about to make, an unpacked archive or a build tree, the name was kept,
  and from then on the run could not finish: a folder of more than 32 files could not be listed, every other
  declaration of outputs was refused because of it, and the only way left was to delete the tree. In
  Terminal-Bench on 2026-12-20 a run whose task had passed ended as "Needs attention" after 75 requests. Such a
  name is now not kept (the owner's decision of 2026-12-20): the command's result says that it is a folder, and
  the run is asked, as after a command that named no outputs, to say which files it delivers, or none, before its
  answer is accepted. Until now every file of a named folder had to be listed; a run may now name some of them or
  none, as it always could by naming no outputs for the command. One case is left as it was: when an earlier
  command named the folder and failed before making it, a retry that makes it under the same name is stuck as
  before. Tried with tests on Windows, not with a model.
- **On Linux and macOS, "Preparing the development environment" says what it found and why that will not do.** The
  step checks an installed Python or Node.js and downloads one only on Windows. When the installed one failed the
  check, the reason was dropped and the step ended with "Automatic runtime download currently supports Windows only.
  Configure a working Python/Node installation.", the same as with nothing installed: in Terminal-Bench on
  2026-12-20 a Linux container with python3 was told so. The step now names the runtime it found, what the check
  asks for (Python 3.10 or newer with the venv and ensurepip modules; Node.js 22.20 or newer with npm) and the last
  line of what the check said; with none on PATH it says that first. The step still ends as an error, since no
  environment was prepared. Tried with a stand-in runtime on Windows, not in a Linux container.
- **With Jev off, a run shows no "Checking the plan with Jev".** When a run recorded its plan, the activity showed
  that step with "The reviewer did not answer; the run is unchanged." also with Jev switched off, or with its
  checks before the work switched off: nobody had been asked. In Terminal-Bench on 2026-12-20 it stood in 9 of 11
  runs, all with Jev off. The step is no longer shown when Jev or its checks before the work are switched off.
  With Jev on it is shown as before, also where the reviewer is not asked (a chat with content from a connected
  account, for one), and reads "did not answer" there. It never changed a run, and does not now.
- **A run recovers from a response spent on thinking also on a server that ignores the thinking switch.** When a
  response goes wholly on thinking, the run asks once more with thinking switched off. On an OpenAI-compatible
  connection to GLM-5.3-Flash behind vLLM the switch is ignored: in Terminal-Bench on 2026-12-20 three runs thought
  through a second whole response and ended as "Limit reached", two of them without one tool call. A run's own
  request with thinking off is now watched: when the server thinks all the same, the request is ended at its first
  thought and asked once more with the lowest effort beside the switch, and later requests to that model go out
  that way. Until now only a title, a summary or a lesson found such a server out (3.3.0), and a run that had
  asked for none of them never learned it. The same server as an Ollama-type connection was not affected: there
  the recovery lowers the effort, which that server honours. A server that honours the switch is asked as before.
  Asking again can cost two more of the task's requests, the second when the server refuses the effort and is
  asked a third time with the switch alone, so it is done only while the task has both beyond the request its
  closing turn needs: otherwise the response is read to its end as before, and a later request with room finds
  the model out. A rate limit or a refused credential on the request asked again is not taken as the server's
  word about the effort. Tried with simulated servers that answer as that server was measured, not against the
  server itself; the first request of a run still thinks as long as the connection's Reasoning choice lets it.
- **In Auto mode, a recursive deletion that steps up out of the working folder asks also when the step stands in
  the middle or at the end of a path.** A command that deletes a folder with everything in it asks first when it
  reaches outside the working folder. A step up (`..`) was seen only at the very start of a word and only before
  a path separator, a space or the end: `rm -rf ../other` asked, and `rm -rf x/../../etc`, `rm -rf ./..`,
  `rm -rf ".."` and `rm -rf ..;echo done` ran without a card. They ask now (the owner's decision of
  2026-12-20). Two dots that are no step, as in `1..40`, `main..feature` or an ellipsis, change nothing. More
  asks than has to: a path that steps up and comes back (`a/../b`), since the command's text does not say where
  `a` leads, and a command that deletes inside the folder and steps up in another statement with `;`, `)` or a
  closing quote after the step, as in `rm -rf build; mkdir build; cd build; cmake ..; make`,
  `rm -rf build && mkdir build && (cd build && cmake ..)` and
  `bash -lc "rm -rf build && cd build && cmake .."` (with a space or the end after the step these asked
  before). Still not seen: two dots after a drive's colon (`C:..\x`), glued to a word (`cd..`) or followed by
  `$` or `*`. For work nobody watches, this entry and the two below mean a card nobody answers: a scheduled run
  whose command now asks waits 15 minutes and stops without it (where the app was started with
  `AGENT_NOBODY_ANSWERS=1`, an entry below, the command is refused at once and the run goes on, or ends where
  outside content holds its actions), and a request to
  schedule a task that names such a command among its allowed commands is refused. `docs/AUTONOMY.md` lists what
  the three cost and what still runs without a card. Compared on generated commands: nothing that asked before
  runs without asking now. Tried with tests, not in the running app.
- **In Auto mode, a recursive deletion asks about a place outside the working folder also when it stands right
  after a comma.** A command that deletes a folder with everything in it asks first when it names a place outside
  the working folder. A place written right after a comma was not looked at, and PowerShell, which runs commands
  on Windows, reads a comma as a list: `Remove-Item -Recurse -Force dist,C:\Users\me\Documents` deleted both
  folders without a card. The same held for `rm -rf {dist,/etc}`, for `cmd /c "rd /s /q dist;C:\x"` and for
  PowerShell's `-Path:C:\x`. All of these ask now (the owner's decision of 2026-12-20). The gap was as old as
  the rule, 3.3.0 included; no case of it is known. A list of places inside the working folder
  (`Remove-Item -Recurse a,b,c`) runs as before. Still not seen: the home folder written as a bare `~` right
  before a comma, a closing brace or a quote (`dist,~,build`, `{dist,~}`, `"~"`), which runs as it did. More
  asks than has to: a word that starts like a full path right after a comma in other text beside a recursive
  deletion, such as `sed 's,/usr,/opt,'` or `gcc -Wl,-rpath,/usr/local/lib`. Compared on generated commands:
  nothing that asked before runs without asking now. Tried with tests, not in the running app.
- **In Auto mode, a recursive deletion under `${env:TEMP}` asks as one under `$env:TEMP` does.** PowerShell
  writes an environment variable either way. Only the second spelling counted as a place outside the working
  folder, so `Remove-Item -Recurse ${env:TEMP}\x` ran without a card. Both ask now (the owner's decision of
  2026-12-20). Another variable in braces changes nothing. More asks than has to, as with `$env:` before: such
  a variable in other text beside a recursive deletion (`Write-Host "Built by ${env:USERNAME}"`). Tried with
  tests, not in the running app.
- **Where nobody can answer, an approval is refused at once instead of waiting.** A run of Relay's agent loop with
  no person present (Terminal-Bench, 2026-12-20) raised an approval card for a command and waited on it for about
  an hour, until the benchmark ended it; a card waits 24 hours, in a scheduled run 15 minutes. Whoever starts the
  app where nobody will answer can now say so with `AGENT_NOBODY_ANSWERS=1` in its environment. What would raise a
  card is then refused at once: nothing is executed, the model is told the reason and what was matched, and the
  run goes on, so it can do the step another way or leave it out. A schedule and a handoff are answered that
  nobody is there to confirm them, and a browser request is not sent. The owner's decision of 2026-12-21;
  `docs/AUTONOMY.md`, section 4, has the rule and what it costs: a run that an unanswered card used to end, a
  scheduled one after 15 minutes, now goes on, told what was matched. It lets nothing more run, and without the
  variable nothing changes. Use it with Auto mode: in Ask mode it refuses every action that asks. The variable
  belongs to the app's server process and only the value `1` counts. The repository's own headless benchmark
  sets it for the workers of its tasks, team and recorded suites; the reliability suite's worker answers the
  cards its cases raise and runs without it. Beside the refusal of a command, a write, a schedule or a handoff
  the model gets an advice that agrees with it: not to ask the user, not to repeat the action unchanged, not to
  bypass the check. The app chooses such an advice by an error's words, and the words of the refusing rule's
  reason would have chosen "Use an authorized path or ask the user" for a command like Terminal-Bench's
  `rm -rf /app/.venv; python3 -m pip install ...` (the owner's decision of 2026-12-22; what a model does with the
  advice was not tried). It is given only where the app runs with the variable, and it does not point at the
  error's text, which can hold words someone else wrote, an MCP server's for one. In the chat, a run that waits
  for review with an answer that explains what blocked it is led by "Blocked by a boundary" and the text of its
  last such refusal. After outside content the run does not go on: an action that is held because of what the
  run has read (a command in a scheduled run that read a page; in a chat with Gmail, Drive or Calendar content a
  command, an MCP call or a request to an address you did not name) ends the run at once, as a rejected card
  does, instead of telling the model to find another way to do what a page may have asked for. So do the
  commands of the run's own checks, which the app runs when the run is about to finish. The chat says "Stopped
  after outside content", why, and what Continue then does: it starts a run you started, where an action that a
  scheduled run was held at follows your approval mode. A scheduled task records a run that did not deliver.
  The owner's decision of 2026-12-22, a tightening. A scheduled run in a chat where an earlier run read a page
  ends too, the continuation of an interrupted occurrence among them. So does a run that was only handed an
  earlier run's words about such content (its task's previous report, an excerpt from memory), the owner's
  second decision of that day: where nobody answers, a scheduled task whose report or memory once took in
  outside content ends at its first held command until that command is on the task's list or the task is
  exempted. A run a person started that read a page is not held by that rule, so nothing changes for it, a
  benchmark's run included. Tried with tests on Windows and on Linux. Not in Terminal-Bench, whose adapter has
  to set the variable, and not in the running app.
- **On Windows, a command chain that ends with a quote runs.** Windows PowerShell 5.1 does not know `&&` and
  `||`, so Relay rewrites such chains before it runs them. A chain whose text ended with a quote, as in
  `cd sub && Write-Output "in sub"` or one that ends with a quoted path, was left as it was written, and
  PowerShell refused it ("The token '&&' is not a valid statement separator"): nothing ran. Such a chain is
  rewritten like any other now. The fault was older than 3.3.0 and failed on the safe side, since the command did
  not run at all. Tried with tests, one of them in Windows PowerShell 5.1; not in the running app.
- **In Auto mode, a cleanup of the working folder named by its full path no longer asks.** In the working folder
  `/app`, `rm -rf .venv` ran and `rm -rf /app/.venv` raised the card for a deletion outside the working folder:
  every full path counted as outside, the folder's own places included. A Terminal-Bench run of 2026-12-20, with
  nobody to answer, waited on such a card until it was killed. A command that is nothing but changes of folder and
  deletions, written in plain words (`rm -rf /app/build /app/dist`, `cd /app && rm -rf .venv`,
  `Remove-Item -Recurse -Force C:\work\proj\build`), now runs when every place it names lies below the working
  folder on disk too: a way that leaves the folder through a link, wherever it then ends, or a link back to the
  folder itself makes it ask. The owner's decisions of 2026-12-20 and 2026-12-21,
  the one exception to the rule that this review is only tightened; `docs/AUTONOMY.md` has the rule and what it
  takes as given. What still asks: a command with any other program in it, so the benchmark's own
  `rm -rf /app/.venv; python3 -m pip install ...` asks as before, and a run nobody watches waits on it unless the
  app was started with `AGENT_NOBODY_ANSWERS=1` (an entry above), which refuses it at once and lets the run go
  on; a variable, a pipe, a redirection, a wildcard, `..`; `rimraf`; the commands of `verify_task`'s checks. Such a
  cleanup may now also be offered among a schedule card's allowed commands and for a task's list on a card raised
  after outside content (the owner's decision of 2026-12-21), where it was refused as a command that asks in every
  run; the run judges it again before it starts it. Three earlier forms of this change were read independently,
  found to let commands reach outside the folder, and are not merged. This one was read independently in several
  rounds. They found no command that the reading of the text lets out, and holes in the look at the disk, each
  closed since: a link out and a second one back in, a folder beside the working folder whose name differs only
  as Windows tells letters apart, a link to `/proc/self/cwd`, a name ending in `.asar` under Electron, and a
  name the app cannot spell (not valid UTF-8, or half of a UTF-16 pair). Tried: generated commands against the
  rules before it; real junctions on Windows under Node and under the Node inside Electron; real symbolic links
  on Linux (Ubuntu in WSL, dash, GNU rm), where the commands were also run for real by a second session; bash in
  POSIX mode and Windows PowerShell 5.1 with the deletion replaced by a note. Not tried: macOS, a symbolic link
  on Windows (the rule for a step up in its text rests on reading alone), and the running app.

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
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
