# Testing Relay AI 3.0.0

Check that Settings > About shows **3.0.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.0.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## Teammates that write at the same time

Needs a bot with three teammates on models that answer at the same time: hosted models, or models on different
servers. Ask the bot for three reports, one from each teammate, each in a file of its own, such as "Have three
teammates each review this folder from a different angle and write the review to reviews/<name>.md".

What to look for:

- **They start together.** In the **Team** tab the three cards show their tasks as working within the same few
  seconds, each with **Writes files**. A teammate that waits until another has finished is the fault 3.0.0
  removes.
- **Each writes its own file and nothing else.** The three files exist, and no teammate changed another's.
- **One model still takes turns.** Three teammates on one model of a local server that answers one request at a
  time work one after another; that is the server, not the app.

## A teammate that runs commands

Needs a teammate that has commands among its own tools, and a folder with a project whose tests take under a
minute. Ask the bot: "Have <teammate> run the project's tests and report the result; let it run commands."

- **The card says so.** The teammate's task shows **Runs commands**. It edits no file.
- **Approvals are yours.** In Ask mode an approval card waits above the message box of the task's own chat and
  says that a teammate asks; in Auto mode the command runs, and a command that always asks still asks.
- **It has the folder to itself.** Ask in one request for a teammate that runs the tests and, after it, another
  that writes a file: the second shows **Waiting for its turn** while the first runs its commands.
- **Not both in one task.** A task that asks one teammate to run commands and to write a file is refused before
  anything starts; the bot then gives the two parts to two tasks.
- **A teammate without commands gets none.** Ask the same of a teammate whose tools have no commands: it answers
  without running anything.

## The team view

During either task above, open the **Team** tab with the header's **Team** button.

- **Subagents.** The card of the bot that delegates shows a line such as "4 subagents · 2 working · 2 done". It
  counts the tasks handed out, so a teammate with two tasks counts twice.
- **Models.** Every card names the model and the connection its bot works on.
- **Tasks.** Each teammate's card lists its tasks with what it may do and how long each has run.

## The Session panel and the working folder

1. Close the side panel. A narrow **Session** panel stands beside the chat with **Environment**, **Context**,
   **Team**, **Plan** and **Files**.
2. Start a task that writes a file. **Context** shows how full the model's window was at the last request, and
   **Files** lists the file; clicking it opens the review.
3. Hide the panel with its arrow, show it again from the strip at the edge, then narrow the window: the chat
   stays, the panel gives way.
4. Under the message box, press the button named after the working folder. Its menu shows the whole path,
   **Show files**, the recent folders and **Another folder**.
5. Choose another folder while a chat is open. The open chat keeps its folder and says so; a new chat uses the
   new one.

Also check that the sidebar has no folder button any more and that the header has no activity oval: a chat that
is working has a dot in the chat list.

## Work without you: pause, Stop everything and the hourly limit

Needs a scheduled task that takes a few model requests. Open **Tasks**.

- **The bar.** The top of the panel says that scheduled work is on and how many model requests it made in the
  last hour.
- **Pause.** Press **Pause** and schedule the task a minute ahead: it does not start until you press **Resume**.
  A run that was already going when you paused finishes.
- **Stop everything.** With a task and a chat both running, press **Stop everything** and confirm: both stop, and
  scheduled work is paused.
- **The limit.** When the bar shows no requests in the last hour, set **Model requests per hour without you**
  (Settings > Agent > Advanced settings) to 3 and let the task run. The run that asks for one request more stops
  and says why, Windows shows a notification, and no scheduled task starts until the hour has room. A chat you
  start meanwhile works as usual. Set the limit back afterwards (300 is the default, 0 removes it).

## A scheduled run that waits for you

Needs Ask mode, or a scheduled task whose work includes a command that always asks. Schedule it a few minutes
ahead and keep Relay AI in front, in another chat.

- Windows shows a notification that the run waits for an approval, although the app is in front.
- The card is in the task's chat and waits 15 minutes; after that the run stops.

## Tasks of every bot

- With one bot selected, **Tasks** lists that bot's tasks and says how many more the other bots have.
- **Show the tasks of all bots** lists everyone's, each with its bot's name.
- **New task** has a **Bot** field. Choose another bot: the task is created for it, with that bot's connection
  and model.
- Edit a task and change its bot: the task moves.

## A bot's history

1. Open a bot's settings, change its specialty and save.
2. Open the **History** tab. The newest entry names you as the author and says what changed.
3. In a chat, ask the main bot to change a teammate: "Change <teammate>'s specialty to general research." The bot
   does it through its tools, and the History tab of that teammate shows a version whose author is the bot.
4. Press **Restore** on the version before it. The specialty is back, and the restore is the newest entry.

What to look for:

- **Computer access is never restored.** A version from a time when the bot had other computer access brings
  everything back but that.
- **A name alone is not enough.** "Change Elon to general research", without the word "bot" or "specialty", does
  not bring the bot tools into the chat, and the bot answers that it cannot.

## A thinking limit the app keeps

Needs a server of your own that cannot limit thinking itself (an OpenAI-compatible server that takes no thinking
budget) and a model that thinks at length. Set the connection's **Reasoning** to Low in Settings > Connections.

- **A simple request** is answered quickly. A model that follows the low effort hardly thinks, and the limit is
  never reached.
- **A request that needs a long thought,** such as a puzzle, shows the step "Thinking limit reached" and then an
  answer given without thinking. That answer can be wrong: the limit bounds time, not difficulty.
- **A run that gets no answer after the cut** ends as "Needs attention" and its reason says that the thinking was
  ended at its limit.
- With Auto, High or Max nothing is cut.

## A review of a repository the task only reads

Needs a working folder that holds a project in a folder of its own, such as a cloned repository, with a `test`
script in its `package.json`. Ask a bot to review the project and write the review to a new file outside the
project's folder, such as `reviews/review.md`.

- **The project's scripts do not run.** The run has no check named "Existing project test". Where the task's own
  checks name a file of the project, Run details > **Verification limits** says that the existing project scripts
  were not run because the task changed no file of the project.
- **They run once the task changes the project.** Ask the bot to fix something in the project: its `typecheck`,
  `test` and `build` scripts run as checks again.
- **A slow script is not a failure.** Where a project's tests take longer than 45 seconds, the script is listed
  under Verification limits as not finished, and the checks do not show it as failed.

## More than three teammates at once

Needs a connection whose server answers several requests at once, and four or more teammates on it. Close Relay
AI, add the line `LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS=5` to the profile's `config.env` (on Windows
`%APPDATA%\spark-chat\config.env`; the ID is the part between `LLM_` and `_URL` on the connection's own line) and
start it again. Ask the bot to give five short research questions to teammates on that connection, all at once.

- All five start in one batch and work together.
- Without the line the same request runs in batches of three at most.

## What is kept of a deleted chat

In Settings > Agent, **Keep outcome counts of deleted chats** is on. Delete a chat that held a finished task. The
chat and its messages are gone; what stays is a row of numbers for each of its runs, which the app shows nowhere
(`scripts/team-outcomes-report.mjs` reads it from a database you name). Turn the setting off to delete what was
kept.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys
and unrelated private data out of the report.
