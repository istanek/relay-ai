# Relay AI 3.4.0

Relay AI 3.4.0 is about what a bot may do by itself. The review of commands in Auto mode closes three gaps through
which a recursive deletion reached outside the working folder without a card, and lets one cleanup run that asked
without need. Whoever starts the app where nobody can answer a card can say so: what would raise a card is then
refused at once instead of waiting, and ends the run when it follows outside content. A bot can hand a chat over to
a bot it made in the same run. Jev's decision model on this computer gets the time and the memory that fit beside a
chat model on the same GPU. A quit over unsaved text no longer leaves a dead app behind. The interface is that of
3.3.0, and nothing has to be reloaded after the update.

## Commands in Auto mode

- **In Auto mode, a recursive deletion that steps up out of the working folder asks also when the step stands in the
  middle or at the end of a path.** A command that deletes a folder with everything in it asks first when it reaches
  outside the working folder. A step up (`..`) was seen only at the very start of a word and only before a path
  separator, a space or the end: `rm -rf ../other` asked, and `rm -rf x/../../etc`, `rm -rf ./..`, `rm -rf ".."` and
  `rm -rf ..;echo done` ran without a card. They ask now (the owner's decision of 2026-12-20). Two dots that are no
  step, as in `1..40`, `main..feature` or an ellipsis, change nothing. More asks than has to: a path that steps up
  and comes back (`a/../b`), since the command's text does not say where `a` leads, and a command that deletes inside
  the folder and steps up in another statement with `;`, `)` or a closing quote after the step, as in `rm -rf build;
  mkdir build; cd build; cmake ..; make`, `rm -rf build && mkdir build && (cd build && cmake ..)` and `bash -lc "rm
  -rf build && cd build && cmake .."` (with a space or the end after the step these asked before). Also two dots that
  stand between quotes or separators in other text of a command that deletes recursively, as in `sed 's/../x/'` or
  `'a'..'z'`. Where a command's deletion now counts as reaching outside and a later statement of it trips another
  rule, the card names the deletion, which comes first (`rm -rf x/..; pkill node`); until now it named the later
  rule. Still not seen: two dots after a drive's colon (`C:..\x`), glued to a word (`cd..`) or followed by `$` or
  `*`. For work nobody watches, this entry and the two below mean a card nobody answers: a scheduled run whose
  command now asks waits 15 minutes and stops without it (where the app was started with `AGENT_NOBODY_ANSWERS=1`,
  under **Work without you** below, the command is refused at once and the run goes on, or ends where outside content
  holds its actions), and a request to schedule a task that names such a command among its allowed commands is
  refused. `docs/AUTONOMY.md` lists what the three cost and what still runs without a card. Compared on generated
  commands: nothing that asked before runs without asking now. Tried with tests, not in the running app.
- **In Auto mode, a recursive deletion asks about a place outside the working folder also when it stands right after
  a comma.** A command that deletes a folder with everything in it asks first when it names a place outside the
  working folder. A place written right after a comma was not looked at, and PowerShell, which runs commands on
  Windows, reads a comma as a list: `Remove-Item -Recurse -Force dist,C:\Users\me\Documents` deleted both folders
  without a card. The same held for `rm -rf {dist,/etc}`, for `cmd /c "rd /s /q dist;C:\x"` and for PowerShell's
  `-Path:C:\x`. All of these ask now (the owner's decision of 2026-12-20). The gap was as old as the rule, 3.3.0
  included; no case of it is known. A list of places inside the working folder (`Remove-Item -Recurse a,b,c`) runs as
  before. Still not seen: the home folder written as a bare `~` right before a comma, a closing brace or a quote
  (`dist,~,build`, `{dist,~}`, `"~"`), which runs as it did. A place counts the same way right after a pipe or `&`.
  More asks than has to: a word that starts like a full path right after a comma, a semicolon, a pipe, `&`, an
  opening brace or a parameter's colon in other text beside a recursive deletion, such as `sed 's,/usr,/opt,'` or
  `gcc -Wl,-rpath,/usr/local/lib`. Compared on generated commands: nothing that asked before runs without asking now.
  Tried with tests, not in the running app.
- **In Auto mode, a recursive deletion under `${env:TEMP}` asks as one under `$env:TEMP` does.** PowerShell
  writes an environment variable either way. Only the second spelling counted as a place outside the working
  folder, so `Remove-Item -Recurse ${env:TEMP}\x` ran without a card. Both ask now (the owner's decision of
  2026-12-20). Another variable in braces changes nothing. More asks than has to, as with `$env:` before: such
  a variable in other text beside a recursive deletion (`Write-Host "Built by ${env:USERNAME}"`). Tried with
  tests, not in the running app.
- **In Auto mode, a cleanup of the working folder named by its full path no longer asks.** In the working folder
  `/app`, `rm -rf .venv` ran and `rm -rf /app/.venv` raised the card for a deletion outside the working folder:
  every full path counted as outside, the folder's own places included. A Terminal-Bench run of 2026-12-20, with
  nobody to answer, waited on such a card until it was killed. A command that is nothing but changes of folder and
  deletions, written in plain words (`rm -rf /app/build /app/dist`, `cd /app && rm -rf .venv`, `Remove-Item -Recurse
  -Force C:\work\proj\build`), now runs when every place it names lies below the working folder on disk too: a way
  that leaves the folder through a link, wherever it then ends, or a link back to the folder itself makes it ask.
  The owner's decisions of 2026-12-20 and 2026-12-21, the one exception to the rule that this review is only
  tightened; `docs/AUTONOMY.md` has the rule and what it takes as given. What still asks: a command with any other
  program in it, so the benchmark's own `rm -rf /app/.venv; python3 -m pip install ...` asks as before, and a run
  nobody watches waits on it unless the app was started with `AGENT_NOBODY_ANSWERS=1` (under **Work without you**
  below), which refuses it at once and lets the run go on, or ends a run whose actions outside content holds; a
  variable, a pipe, a redirection, a wildcard, `..`; `rimraf`; the commands of `verify_task`'s checks. Such a
  cleanup may now also be offered among a schedule card's allowed commands and for a task's list on a card raised
  after outside content (the owner's decision of 2026-12-21), where it was refused as a command that asks in every
  run; the run judges it again before it starts it. Three earlier forms of this change were read independently,
  found to let commands reach outside the folder, and are not merged. This one was read independently in several
  rounds. They found no command that the reading of the text lets out, and holes in the look at the disk, each
  closed since: a link out and a second one back in, a folder beside the working folder whose name differs only as
  Windows tells letters apart, a link to `/proc/self/cwd`, a name ending in `.asar` under Electron, and a name the
  app cannot spell (not valid UTF-8, or half of a UTF-16 pair). Tried: generated commands against the rules before
  it; real junctions on Windows under Node and under the Node inside Electron; real symbolic links on Linux (Ubuntu
  in WSL, dash, GNU rm), where the commands were also run for real by a second session; bash in POSIX mode and
  Windows PowerShell 5.1 with the deletion replaced by a note. Not tried: macOS, a symbolic link on Windows (the
  rule for a step up in its text rests on reading alone), and the running app.
- **On Windows, a command chain that ends with a quote runs.** Windows PowerShell 5.1 does not know `&&` and
  `||`, so Relay rewrites such chains before it runs them. A chain whose text ended with a quote, as in
  `cd sub && Write-Output "in sub"` or one that ends with a quoted path, was left as it was written, and
  PowerShell refused it ("The token '&&' is not a valid statement separator"): nothing ran. Such a chain is
  rewritten like any other now. The fault was older than 3.3.0 and failed on the safe side, since the command did
  not run at all. Tried with tests, one of them in Windows PowerShell 5.1; not in the running app.

## Work without you

- **Where nobody can answer, an approval is refused at once instead of waiting.** A run of Relay's agent loop with no
  person present (Terminal-Bench, 2026-12-20) raised an approval card for a command and waited on it for about an
  hour, until the benchmark ended it; a card waits 24 hours, in a scheduled run 15 minutes. Whoever starts the app
  where nobody will answer can now say so with `AGENT_NOBODY_ANSWERS=1` in its environment. What would raise a card
  is then refused at once: nothing is executed, the model is told the reason and what was matched, and the run goes
  on, so it can do the step another way or leave it out. A schedule and a handoff are answered that nobody is there
  to confirm them, and a browser request is not sent. The owner's decision of 2026-12-21; `docs/AUTONOMY.md`, section
  4, has the rule and what it costs: a run that an unanswered card used to end, a scheduled one after 15 minutes, now
  goes on, told what was matched. It lets nothing more run, and without the variable nothing changes. Use it with
  Auto mode: in Ask mode it refuses every action that asks. The variable belongs to the app's server process. Only
  the value `1` counts, a blank around it aside (cmd's `set AGENT_NOBODY_ANSWERS=1 && ...` stores one). Any other
  value leaves the switch off, and the log says so once, when the first card is raised
  (`approval.nobody_answers_unheeded`). Each refusal is in the log as `approval.refused` with the reason
  `nobody-answers`, and with `stopped` where the run ended. The repository's own headless benchmark sets it for the
  workers of its tasks, team and recorded suites; the reliability suite's worker answers the cards its cases raise
  and runs without it. Beside the refusal of a command, a write, a schedule or a handoff the model gets an advice
  that agrees with it: not to ask the user, not to repeat the action unchanged, not to bypass the check. The app
  chooses such an advice by an error's words, and the words of the refusing rule's reason would have chosen "Use an
  authorized path or ask the user" for a command like Terminal-Bench's `rm -rf /app/.venv; python3 -m pip install
  ...` (the owner's decision of 2026-12-22; what a model does with the advice was not tried). It is given only where
  the app runs with the variable, and it does not point at the error's text, which can hold words someone else wrote,
  an MCP server's for one. In the chat, a run that waits for review with an answer that explains what blocked it is
  led by "Blocked by a boundary" and the text of its last such refusal. After outside content the run does not go on:
  an action that is held because of what the run has read (a command in a scheduled run that read a page; in a chat
  with Gmail, Drive or Calendar content a command, an MCP call or a request to an address you did not name) ends the
  run at once, as a rejected card does, instead of telling the model to find another way to do what a page may have
  asked for. So do the commands of the run's own checks, which the app runs when the run is about to finish. A
  teammate asked for a consultation or a specialist's task is the exception: an action of its own that outside
  content alone holds is refused with a message of its own, as in 3.3.0, and no run ends. Where another rule's reason
  is the one a card would show, a deletion outside the folder after a page, that teammate's run ends and the run that
  asked it does not. The chat says "Stopped after outside content", why, and what Continue then does: it starts a run
  you started, where an action that a scheduled run was held at follows your approval mode, and is refused where it
  asks while the app still runs with the variable; in a chat with Gmail, Drive or Calendar content the action is held
  again. A run whose checks had failed before it was stopped is led by "Checks failed" instead. A scheduled task
  records a run that did not deliver. The owner's decision of 2026-12-22, a tightening. A scheduled run in a chat
  where an earlier run read a page ends too, the continuation of an interrupted occurrence among them. So does a run
  that was only handed an earlier run's words about such content (its task's previous report, an excerpt from
  memory), the owner's second decision of that day: where nobody answers, a scheduled task whose previous report took
  in outside content, or whose chat holds an excerpt of such a run from memory, ends at its first held command in
  every later run and pauses itself, a recurring task after three such runs in a row, until a person exempts the task
  or allows the command on a card. A run a person started that read a page is not held by that rule, so nothing
  changes for it, a benchmark's run included. Tried with tests on Windows and on Linux. Not in Terminal-Bench, whose
  adapter has to set the variable, and not in the running app. The row of the action the run was stopped at, and the
  rows of the calls after it in the same turn, stay in the chat for a run that continues the task, and carry an
  advice of their own: the run was stopped at this action, nothing was executed, and it is not a refusal to work
  around, since the app decides again whether the action may run when the task is continued. Like the advice beside a
  refusal, it is given only where the app runs with the variable. Tried with a test, not with a model.

## The team at work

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

## Runs and models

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
- **On Linux and macOS, "Preparing the development environment" says what it found and why that will not do.** The
  step checks an installed Python or Node.js and downloads one only on Windows. When the installed one failed the
  check, the reason was dropped and the step ended with "Automatic runtime download currently supports Windows only.
  Configure a working Python/Node installation.", the same as with nothing installed: in Terminal-Bench on
  2026-12-20 a Linux container with python3 was told so. The step now names the runtime it found, what the check
  asks for (Python 3.10 or newer with the venv and ensurepip modules; Node.js 22.20 or newer with npm) and the last
  line of what the check said; with none on PATH it says that first. The step still ends as an error, since no
  environment was prepared. Tried with a stand-in runtime on Windows, not in a Linux container.
- **A local model that stopped is no longer shown as running beside its failure.** When the app's own llama.cpp
  server ended while Settings → Local models was reading its state, one answer said that the server was running, and
  the page showed "Running" and "Serving" with the model's name next to "stopped unexpectedly" until its next check
  of the server, up to ten seconds later. The state is now read once more when the server has ended during the read.
  The desktop check of the local model connection found it on an earlier build of this release, three times in a row;
  the code was the same in 3.3.0, where the check happened to pass. Tried with tests, with that desktop check and
  with a stand-in server process on Windows; not with a real model.

## Jev and the decision model

- **With Jev off, a run shows no "Checking the plan with Jev".** When a run recorded its plan, the activity showed
  that step with "The reviewer did not answer; the run is unchanged." also with Jev switched off, or with its
  checks before the work switched off: nobody had been asked. In Terminal-Bench on 2026-12-20 it stood in 9 of 11
  runs, all with Jev off. The step is no longer shown when Jev or its checks before the work are switched off.
  With Jev on it is shown as before, also where the reviewer is not asked (a chat with content from a connected
  account, for one), and reads "did not answer" there. It never changed a run, and does not now.
- **Jev's decision model on this computer gets the time its questions need, beside a chat model on the same GPU.** In
  3.3.0 it was waited for as long as TypeSafe: 2.5 seconds for a check before or during the work and 30 seconds for
  the final review. TypeSafe answers in under a second whatever the size; a decision model reads every token on your
  GPU, and reads the task's evidence once for each question of a review. Beside a large chat model it lost content
  checks of a few thousand tokens at 2.5 seconds and every larger review at 30. It is now waited for by the size of
  the question, at the speed it read beside a generating chat model (1,200 tokens a second, or its own recent speed
  when that was slower): up to 6 seconds for a check and up to 90 seconds for a review. TypeSafe's limits are
  unchanged, and with a TypeSafe key it still answers when the decision model does not, so one question is waited for
  at most 8.5 seconds and a review 2 minutes (11 seconds and 2.5 minutes when the model has to be started first), and
  a review never past its run's time limit: a run whose answer is written now completes with "Jev: unavailable" where
  the limit used to stop the review and the run with it. This holds with TypeSafe alone too, on every run that has a
  time limit: the wait for a review ends three seconds before the limit, and for a teammate's run before the earliest
  limit among its own and those of the runs that delegated it. What that costs: a review whose answer would have come
  in the run's last three seconds is given up, and one that would be asked in its last three and a half is not asked,
  where 3.3.0 asked and TypeSafe usually answered in under a second. A run without a time limit is waited for as
  before. Tried with a test that runs a whole run of six seconds whose review never answers; not with a real service.
  Suggestions, content checks and the ranking of search results, which gave up by a timer of their own without asking
  TypeSafe, now follow the same rule. What that costs: with a TypeSafe key, such a question that the decision model
  does not answer in time takes two requests of the task's allowance where it took one, the second being TypeSafe's,
  and its content then goes to TypeSafe: for a content check a masked excerpt of at most 4,000 bytes of a page or a
  file. With Jev on and its decision model set to this computer, a teammate's lesson check on a model on this
  computer no longer runs in the middle of the task, where it took the GPU from Jev's checks and from the review of
  the task's answer: it waits until the task has ended, and such checks then run one after another. With Jev answered
  by TypeSafe, or a lesson asked of a model elsewhere, it starts at once as before. What that costs: a lesson check
  that was still waiting is not made when the task is stopped, when the next request comes or when Relay is closed. A
  review that ran out of time now says who did not answer: "Jev's service on this computer timed out", where it said
  "TypeSafe review timed out" of both. Tried with stand-ins for both models; not yet with a real decision model
  beside a real chat model.
- **The decision model is started by the GPU's memory, and a start that failed says why.** The decision model runs in
  a server of its own beside the chat model whenever the GPU has room for both. With the llama.cpp that Relay
  installed for an NVIDIA GPU, Relay now asks how much GPU memory is free before each start, and starts the model
  with as much room for a question as that memory allows. NVIDIA Nemotron 3.5 Decision 8B takes about 17.7 GiB with
  room for a question of 32,768 tokens, 10.6 GiB with 16,384 and 7.5 GiB with 8,192, measured by three starts on 20
  December 2026; its file is 4.8 GiB. With about 17.7 GiB of GPU memory free it runs with the largest, as in 3.3.0.
  **With less it now runs with a smaller one**: beside a very large chat model, and also alone on a GPU of 12 or 16
  GiB. In 3.3.0 it was started with the largest whatever the memory, and where the GPU was short Windows gave it the
  computer's memory in the GPU's place: beside a 95B chat model on a GPU of 72 GiB it ran that way, and one such
  start failed after more than two minutes in which the app stopped responding. A question that is larger than the
  room the model runs with is not sent to it: it goes to TypeSafe, or has no answer without its key. With the largest
  room that is none. With 16,384 or 8,192 tokens it is most final reviews of real tasks; the checks before and during
  the work fit the smallest, except the routing question of a team of eleven or more. When there is no room for the
  smallest, nothing is started by itself and the model's row says how much is missing; **Run** starts it all the
  same, with the smallest, for that one start: after ten idle minutes or a restart of Relay it has to be pressed
  again. A model that was started with less room keeps it until it is stopped. For another decision model the file
  and 1 GiB are counted, or a fifth of the file where that is more, a low guess, and only the largest room is known
  for it: where that does not fit, nothing is started by itself and **Run** starts it with the largest. A start that
  runs out of memory after all says **The GPU ran out of memory**, where it showed the place in llama.cpp's source at
  which the driver gave up. After a start that failed, a question no longer starts the model again at once: for five
  minutes it goes to TypeSafe, or gets no answer without its key, and **Run** starts the model at any time. The
  memory was measured with real starts on a GPU that was free; the choice of the room and the refusal were tried with
  a simulated engine and a simulated `nvidia-smi`, not yet beside a real chat model, and the model's answers with a
  smaller room were not compared with its answers with the largest.

- **A review asked while the decision model is not running says so.** In 3.3.0 a review that found Relay's own
  decision model installed and not running, because it was not ready in time or its start had failed, recorded "Jev's
  local service is not set." although the service was set: without a TypeSafe key as the review's detail in Run
  details, with one as the reason in the log line of the fallback to TypeSafe. It now reads "Jev's service on this
  computer is not running." and says of which kind the failure was: the GPU has no room for the decision model, the
  model could not be started, or it was not ready in time for the question. The start's own reason is not repeated
  there, because it can hold a path of this computer and a review's detail travels to the chat's model with later
  requests; it stays on the model's row and in the log. With no decision model installed the detail says that the
  local service is not set, as before. Tried with tests, not with a real model.

## Quitting the app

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

## After you update

- **Nothing has to be reloaded or set.** The Relay Tab Chrome extension stays 0.3.9. `AGENT_NOBODY_ANSWERS` is
  off unless whoever starts the app sets it, and without it every card waits as in 3.3.0.
- **Auto mode asks in a few more places and in one place less.** The three entries on recursive deletion under
  **Commands in Auto mode** list the commands that now raise a card and the ones that raise one without need. A
  scheduled task whose command now asks waits 15 minutes on its card and stops without it. A cleanup of the working
  folder written with its full path no longer asks.

## For developers

- **The desktop check `ui-portable-lifecycle` ends an app it could not close, once.** After a failed step the check
  closed the app without a time limit, a second time when the step had already ended it; it now ends it within 20
  seconds on every path. `tests/quit-during-startup.test.mjs` compares the lines it guards with their indentation,
  so a line that is commented out or moved into a nested block fails it.
- **`AGENT_NOBODY_ANSWERS` in the repository's own runners.** `scripts/agent-benchmark-core.mjs` sets it for the
  workers of the tasks, team and recorded suites and not for the reliability suite, whose worker answers the cards
  its cases raise. In those suites a case whose model reaches for an action that asks now gets the refusal and goes
  on, where its worker waited on the card until the scenario's time was up, so such a case can end otherwise than it
  did in 3.3.0; `docs/AGENT-BENCHMARK.md` says so. `scripts/test.mjs` and `scripts/ui-checks.mjs` do not hand it on
  from the shell, since their tests answer cards; a test or a check started by itself takes the shell's value.
  `lib/tools/failures.ts` reads the variable a second time, because importing `lib/tools/toolApprovalPolicy.ts` would
  add it to the largest import cycle, which the architecture baseline does not let grow;
  `tests/approvals-nobody-answers.test.mjs` holds the two readings together.
- **Where the rules are.** `readWhole` in `lib/security/commandSafety.ts` reads a cleanup written in plain words, and
  `liesBelow` in `lib/tools/workspace.ts` looks at the disk for it. The refusal where nobody answers is in
  `lib/tools/toolApprovals.ts`: in `approveCodingAction` for an action that asks, where the stop after outside
  content is called too (`stopAfterOutsideContent`), and in `askConsent` for a schedule, a handoff and a browser
  request, whose words for the model are in `lib/team/agentScheduling.ts`, in `transferRefused` in
  `lib/agent/runLoopHandoff.ts` and in `lib/integrations/browserTool.ts`; the advice beside a refusal is in
  `classifyFailure` in `lib/tools/failures.ts`; what the chat says of a stopped run is in
  `lib/review/reviewPresentation.ts`. `docs/AUTONOMY.md`, section 4, has each rule, the owner's decision behind it
  and what it costs.

- **Where the decision model's rules are.** `lib/review/jevLocalLimit.ts`, a new module, has how long a decision
  model on this computer is waited for (`localJevLimit`) and the size of a request's largest question
  (`localJevLargestQuestion`); `askTypeSafe` in `lib/review/typesafe.ts` applies both, and `reviewDeadline` in
  `lib/agent/runLoopState.ts` ends the wait for a review. `roomFor` in `lib/review/jevLocalServer.ts` chooses the
  context by `gpuMemoryNow` in `lib/models/modelHardware.ts`; the log line `jev.local_server` carries the `context`
  at `starting` and `running` and has a new state `no_room`, written when **Run** starts the model where the GPU has
  no room. `JEV_LOCAL_RETRY_MS` sets the pause after a failed start, 300,000 ms unless set, beside
  `JEV_LOCAL_IDLE_MS` and `JEV_LOCAL_LOAD_TIMEOUT_MS`. `besideJev` in `lib/memory/runLearning.ts` holds a learning
  step for its task, and `run.learning_finished` says how long it waited (`waitedMs`). The watch of a request sent
  with thinking off is in `streamCompatible` in `lib/models/provider.ts` (log line `provider.off_ignored`), and
  `withdrawFolderOutputs` in `lib/review/artifactRegistry.ts` takes back a folder named as an output.
  `docs/HARNESS.md` has the waits and which questions the decision model takes.

- **Under a debugger a page that does not answer still holds a quit, now with nothing stopped, and the log says so.**
  As the app is run, Chromium closes such a page after about a second and the quit goes on. With a debugger attached,
  as Playwright and the desktop checks have, the page held the quit in 3.3.0 after the cleanup had run; it holds it
  now before anything is stopped. Electron usually reports it after five seconds: the log gets `app.quit_unanswered`,
  the window comes to the front and the quit still waits, since the page may answer. `afterCleanup` on that line or
  on `app.quit_refused` marks a window that a Dock click opened while the cleanup ran; `docs/HARNESS.md` has both
  rows. The desktop check `ui-quit-unsaved` drives the refusal and the quit after it, not a page that does not
  answer, and is run by name, not with the suite (`BY_NAME` in `scripts/ui-checks.mjs`);
  `tests/quit-asks-the-window.test.mjs` reads `electron/main.js` as text and fails when the order in the
  `before-quit` handler changes. Tried on Windows over a stand-in page, where the line came at five seconds in 4 of
  4, and on the check's fixture in 2 of 3; not on macOS.

- **The desktop check `ui-local-startup-preference` gives its app a model-server port of its own.** It asserts at its
  end that no local model started during its fixture, and its app looked for its model server on the default port
  8080, where another program's llama.cpp server with a model loaded counted as a model that runs: the check failed
  whenever one was up, also in this release's desktop suite. It now takes a free port, as `ui-local-model-connection`
  does; the assertion is unchanged. `tests/local-model-lifecycle.test.mjs` also tries the bound of the wait for a
  server's exit.

- **Two tests run one command before the one they time.** The first command of a process compiles the Windows command
  host into a new DLL, and Microsoft Defender may hold that DLL's first load for a cloud lookup: in 13 fresh
  processes the worker of `tests/workspace.test.mjs`'s cancellation test started after 1.7 to 3.2 seconds, and once
  after 9.2, past the 8 seconds the test allowed. That test and "Send now stops a running tool" in
  `tests/steering.test.mjs`, which sends Send now after 1.5 seconds and failed alone 3 times in 12, each failed in a
  whole run of this release's suite; both now run one command first and keep their windows. For the app it means that
  the first command after a start can take that long on such a computer, as in 3.3.0.

- [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map, and the [component
  diagram](../images/relay-ai-architecture-2026-12.md) shows this release. [AUTONOMY.md](../AUTONOMY.md), section 4,
  has the rules of work where nobody answers, and [HARNESS.md](../HARNESS.md) the waits of a decision model on this
  computer.
- **Known and left open.** The reason of a run that ended after outside content carries what the rule matched,
  which for some command rules holds words of the command; as the run's error it reaches the log, the task's last
  error and a notification, where a command's text was kept out of the log before. A call of the stopped turn is
  counted by the experience book as refused by a boundary, where a call stopped with a rejected card is not
  counted. The advice beside a refusal is chosen by the error's words, also for a failed command whose own text
  quotes the refusal's sentence, in a process started with the variable. The command review still does not see
  two dots after a drive's colon (`C:..\x`), glued to a word (`cd..`) or followed by `$` or `*`, nor a bare
  `~` right before a comma, a closing brace or a quote.

## Models and platforms

Model quality still matters. Most changes of this release are in what the app allows and in what it tells a model,
and were checked with unit tests that run the app's own tools and its run loop with a scripted model. The changes to
the command review were also compared on generated commands against the rules before them, and the cleanup by full
paths was tried on real links on Windows, under Node and under the Node inside Electron, and on Linux. The refusal
where nobody answers, its advice and the stop after outside content were each read by independent readers whose
findings a second reader checked, and what they found was repaired before the release. The desktop checks of the
suite, the checks that take a release stage and the smoke test of the unpacked ARM64 program passed on this release's
build, with a scripted model; on an earlier build of this release the check of the local model connection failed
three times in a row, and its repair is under **Runs and models**. In the running app with a real model none of these
changes was tried before the release; the entries above say so one by one, and the tester guide marks each such
place. Not tried at all: the decision model beside a real chat model on one GPU, the server that ignores the thinking
switch itself, Terminal-Bench with `AGENT_NOBODY_ANSWERS=1`, a symbolic link on Windows, and macOS, the quit
included.

This release provides Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer. The
desktop checks ran on the ARM64 build. The x64 installer is cross-built and checked for its architecture there;
running it on an Intel/AMD computer remains the test that counts. macOS and Linux packages are built separately,
on those systems, and are added to the release once they have been checked there; until then the latest packages
are 2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for macOS on Intel. Windows installers are
unsigned.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **3.4.0**
in Settings > About after launching.

What is off until you turn it on: the app refuses approvals at once only when it was started with
`AGENT_NOBODY_ANSWERS=1`; Jev keeps using TypeSafe, and Relay starts no decision model by itself, until
**Decision model** is **This computer** with no address. What changed without a switch: the commands that ask in
Auto mode, the handoff to a bot made in the run, the quit over unsaved text and the waiting times of a decision
model on this computer.

Use the [tester guide](TESTING-3.4.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
