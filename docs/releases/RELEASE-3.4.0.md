# Relay AI 3.4.0

This release is mostly about what bots may do on their own. In Auto mode, Relay now asks you first in a few more
cases where a bot wants to delete a folder outside its working folder, and it no longer asks about one harmless kind
of cleanup. If you run Relay where nobody can answer its questions, you can now tell it so, and it skips such
actions instead of waiting. Jev's decision model on this computer now fits beside a large chat model on the same
GPU. There are smaller fixes too: quitting with unsaved text, a run that got stuck, clearer messages. The interface
is the same as in 3.3.0, and nothing has to be set again after the update.

## Commands in Auto mode

- **Relay asks before deleting outside the working folder in more cases.** In Auto mode a bot runs commands without
  asking, but deleting a folder with everything in it outside the working folder always needs your approval. A few
  unusual ways of writing such a folder got past this check: a path that climbs to a parent folder somewhere in its
  middle, a list of folders separated by commas, or one way of writing the Windows temporary folder. These ask now.
  Now and then Relay may also ask about a command that is in fact harmless, such as a build step that goes back to
  the parent folder. A few rare ways of writing a path are still not recognised (listed under **For developers**).
- **Cleaning up inside the working folder no longer asks when the folder is written in full.** Deleting a folder
  such as `build` inside the working folder never needed approval, but when the command spelled out the folder's
  full path, Relay treated it as outside and asked. Such a command now runs without asking, as long as it only
  changes folders and deletes, is written plainly (no variables or wildcards), and every folder it names really lies
  inside the working folder. Relay checks this on disk, including links that lead elsewhere. A command that also does
  anything else still asks. This is the one place where this release asks less than before.
- **On Windows, some chained commands that did nothing now run.** A command made of several steps whose text ended
  with a quotation mark was rejected by Windows PowerShell with an error, and nothing ran. It now runs.
- **Scheduled tasks: check commands that delete folders.** A scheduled task whose command now needs approval waits
  15 minutes for an answer and then stops. A new scheduled task that lists such a command among its allowed commands
  is refused. A cleanup inside the working folder written with its full path can now be one of a task's allowed
  commands.

## Work without you

- **You can tell Relay that nobody will answer its questions.** When a bot wants to do something that needs your
  approval, Relay shows an approval card and waits: up to 24 hours, or 15 minutes in a scheduled run. On a computer
  nobody watches, such as a test machine, that wait is wasted. Start Relay with `AGENT_NOBODY_ANSWERS=1` set, and it
  refuses such an action at once instead: nothing is run, the bot is told why, and it goes on without that step or
  finds another way. Requests to schedule a task, to hand the chat to another bot or to use the browser are refused
  the same way. This lets nothing more run than before, and without the setting nothing changes. Use it with Auto
  mode: in Ask mode it refuses everything that would ask.
- **In that mode, a run that has read outside content stops instead of trying another way.** When such a run has
  read a web page, or content from Gmail, Drive or Calendar, and then wants to do something that is held because of
  that content, the run ends there, since the page might have asked for it. The chat says "Stopped after outside
  content", why, and what **Continue** will do. A scheduled task that keeps ending this way pauses itself (a
  repeating one after three such runs in a row) until you allow the command or exempt the task. Runs you start
  yourself are not affected by this pause.

## Bots and teams

- **A bot can hand the chat over to a bot it has just made.** When a bot created a new bot and added it to its team,
  it could not hand the chat over to it in the same run: Relay answered "This bot is not an allowed teammate". It can
  now. You still confirm every handoff, and the card does not say that the bot is new. A bot made during a run can be
  asked for advice or given a scheduled task only from the next run on.

## Runs and models

- **A run no longer gets stuck after a command produced a folder.** When a command said it would deliver a whole
  folder, such as an unpacked archive or a build, the run could not finish afterwards. Now the run is asked to name
  the files it delivers instead. One rare case remains: a retry of a command that failed before it made the folder.
- **Runs recover on servers that ignore "thinking off".** When a model spends a whole answer thinking, Relay asks
  again with thinking switched off. Some servers ignore that switch (GLM-5.3-Flash behind vLLM, for one), and such
  runs ended with "Limit reached". Relay now notices this, asks with the lowest thinking effort instead and
  remembers it for that model. This can use up to two more requests of the task's allowance.
- **On Linux and macOS, preparing the development environment says what is wrong.** When the installed Python or
  Node.js was not good enough, the message only said that automatic download works on Windows only. It now names
  what it found and what it needs: Python 3.10 or newer with venv and ensurepip, or Node.js 22.20 or newer with npm.
- **A local model that stopped is no longer shown as running.** Settings → Local models could show "Running" next
  to "stopped unexpectedly" for up to ten seconds. It now shows the failure only.

## Jev and the decision model

- **No "Checking the plan with Jev" when Jev is off.** The step appeared, with "The reviewer did not answer", even
  with Jev switched off. It no longer does. With Jev on, nothing changes.
- **The decision model on this computer gets the time it needs.** Beside a large chat model on the same GPU it is
  much slower than TypeSafe, and 3.3.0 often gave up on it too early. It now gets time by the size of the question:
  up to 6 seconds for a check and up to 90 seconds for a final review. If it does not answer in time and you have a
  TypeSafe key, TypeSafe answers as before; that question then counts as one more request of the task, and for a
  content check a masked excerpt of the page or file (at most 4,000 bytes) goes to TypeSafe. A review never runs past
  the run's time limit: Relay gives it up three seconds before, and the run finishes with "Jev: unavailable". A
  review that timed out now says which service did not answer.
- **Lesson checks wait until the task is done.** With Jev's decision model on this computer, a check of a lesson on
  a local model no longer runs in the middle of a task, where it took the GPU from Jev. It waits until the task has
  ended. A check that is still waiting is dropped when you stop the task, when the next request starts or when you
  close Relay.
- **The decision model is started to fit the GPU memory you have.** With the llama.cpp that Relay installed for an
  NVIDIA GPU, Relay now checks how much GPU memory is free before it starts the decision model, and starts it smaller
  when needed. NVIDIA Nemotron 3.5 Decision 8B needs about 17.7 GiB at full size, 10.6 or 7.5 GiB when smaller. In
  3.3.0 it always started at full size, and when the GPU was short it could make the app stop responding for minutes.
  A question too large for the smaller size goes to TypeSafe, or gets no answer without a TypeSafe key. With no room
  at all, Relay does not start the model by itself: its row in Local models says how much memory is missing, and
  **Run** starts it anyway. A start that runs out of memory now says "The GPU ran out of memory". After any failed
  start, Relay waits five minutes before it starts the model by itself again; until then questions go to TypeSafe.
- **A clearer message when the decision model is not running.** A review said "Jev's local service is not set" even
  when it was set. It now says "Jev's service on this computer is not running" and whether the GPU had no room, the
  model could not be started, or it was not ready in time.

## Quitting the app

- **Quitting with unsaved text no longer breaks the app on a Mac.** On macOS, quitting with Cmd+Q while the code
  editor or the task editor held unsaved text left a window that could no longer load chats or tasks until Relay was
  started again. Now the quit stops and the app keeps working. Closing the window, which is how you quit on Windows
  and Linux, was never affected. In a rare related case, a window reopened from the Dock that failed to load now
  shows the start-failure window instead of vanishing. Tried on Windows only, not yet on a Mac.

## After you update

- **Nothing has to be reloaded or set.** The Relay Tab Chrome extension stays 0.3.9.
- **If you have scheduled tasks that delete folders, check that they still run** (see **Commands in Auto mode**).
- **What stays off until you turn it on.** Relay refuses approvals at once only when it was started with
  `AGENT_NOBODY_ANSWERS=1`. Jev keeps using TypeSafe, and Relay starts no decision model by itself, until
  **Decision model** is set to **This computer**.

## How this release was tested

Most changes were checked with automated tests that run the app's own tools with a scripted model, and the app's
desktop checks passed on this build. None of the changes was tried by hand in the running app with a real model
before the release; the [tester guide](TESTING-3.4.0.md) marks each such place. Not tried at all: the decision model
beside a real chat model on one GPU, a server that ignores the thinking switch, Relay started with
`AGENT_NOBODY_ANSWERS=1` in Terminal-Bench, and macOS. Model quality still matters.

## Platforms

Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer and unsigned. The desktop checks
ran on the ARM64 build; the x64 installer is checked for its architecture, and running it on an Intel/AMD computer
remains the test that counts. macOS and Linux packages are built separately and added once they have been checked;
until then the latest are 2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for macOS on Intel.

## Installation and feedback

Close Relay AI, run the installer for your Windows (x64 for Intel/AMD, ARM64 for Windows on ARM) and keep the same
installation folder. Your chats, bots, settings and workspace stay. After starting, check that Settings > About
shows **3.4.0**.

When you report a problem, include the full run record exported from Run details, the model and provider of each
bot, your Windows architecture, and what you expected against what happened.

## For developers

- `AGENT_NOBODY_ANSWERS=1` belongs to the app's server process; only the value `1` counts, blanks around it aside.
  The log has `approval.nobody_answers_unheeded` (set to another value) and `approval.refused` with the reason
  `nobody-answers`, and `stopped` where the run ended. `scripts/agent-benchmark-core.mjs` sets it for the tasks,
  team and recorded suites, not for the reliability suite; `scripts/test.mjs` and `scripts/ui-checks.mjs` do not
  pass it on. A Terminal-Bench adapter has to set it itself.
- The exact rules of the command review and of work where nobody answers, with what each costs, are in
  [AUTONOMY.md](../AUTONOMY.md), section 4; the waits and memory sizes of the decision model are in
  [HARNESS.md](../HARNESS.md). The main code: `lib/security/commandSafety.ts`, `lib/tools/workspace.ts`,
  `lib/tools/toolApprovals.ts`, `lib/tools/failures.ts`, `lib/review/jevLocalLimit.ts`,
  `lib/review/jevLocalServer.ts`. [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map, and the [component
  diagram](../images/relay-ai-architecture-2026-12.md) shows this release.
- New log lines: `provider.off_ignored`, `jev.local_server` with `context` and the state `no_room`,
  `run.learning_finished` with `waitedMs`, `app.quit_refused`, `app.quit_unanswered`, `app.window_load_failed`.
  `JEV_LOCAL_RETRY_MS` sets the pause after a failed start of the decision model (300,000 ms unless set).
- Tests: the first command of a process compiles the Windows command host, and Microsoft Defender may hold its
  first load for seconds (once 9.2 s), so the first command after a start can be slow, as in 3.3.0. Two timing tests
  in `tests/workspace.test.mjs` and `tests/steering.test.mjs` now run one command first.
  `ui-local-startup-preference` takes a model-server port of its own, `ui-portable-lifecycle` ends an app it could
  not close within 20 seconds, and `ui-quit-unsaved` runs by name, not with the suite.
- Known and left open: the command review still does not see `..` after a drive's colon (`C:..\x`), glued to a word
  (`cd..`) or followed by `$` or `*`, nor a bare `~` right before a comma, a closing brace or a quote. The reason of
  a run stopped after outside content holds what the rule matched, which can be words of the command, and reaches
  the log, the task's last error and a notification. The advice beside a refusal is chosen by the error's words.
- These notes were rewritten in plain words after the release; the detailed version as first published is in the
  tag `v3.4.0`.
