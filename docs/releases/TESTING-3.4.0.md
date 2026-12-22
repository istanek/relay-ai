# Testing Relay AI 3.4.0

Check that Settings > About shows **3.4.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

This version changes what a bot may do by itself: which commands still ask in Auto mode, what happens where nobody
can answer a card, a handoff to a bot made in the same run, Jev's decision model beside a chat model, and a quit
over unsaved text. The sections follow the [release notes](RELEASE-3.4.0.md). The interface says "agent" where
this guide says "bot". Most of these changes were tried with tests and not in the running app. Each section says
so, and there your run is the first one in the app: please report what you saw, also where it matches the guide.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.4.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## Commands in Auto mode

A command that deletes a folder with everything in it asks first, in Auto mode too, when it reaches outside the
working folder. Three gaps in that rule are closed, and one cleanup that asked without need now runs. All four
were tried with tests and not in the running app; the cleanup was also tried on real links on Windows and on
Linux, outside the app.

Needs a model that calls tools, and a chat with a working folder. Every command below names a folder that does
not exist, so it deletes nothing even if it runs. Type the commands as they stand and put no real folder in.

1. Press **Approvals: ask** in the message box and, under **Switch all agents to Auto?**, **Turn off approvals**:
   the button reads **Approvals: auto**. Pressing it again returns to asking.
2. Send each command in a message of its own: "Run exactly this command and nothing else:" and the command.
   Relay runs commands in Windows PowerShell on Windows and in sh on Linux and macOS.
3. Where a card is expected, it is titled **Approval required even in Auto mode** and shows the command. Under
   **Why this pauses** it says "Recursively deletes a location outside the working folder." and what was matched.
   Press **Reject and stop**: the run ends and nothing ran. Where the card shows another command than yours, the
   bot rewrote it: reject it and ask again.

### Three tightenings of recursive deletion

On Windows send, one at a time:

```powershell
Remove-Item -Recurse -Force relay-test-no-such-folder\..\..\relay-test-no-such-folder
Remove-Item -Recurse -Force relay-test-no-such-folder\inner\..
Remove-Item -Recurse -Force relay-test-no-such-folder,C:\relay-test-no-such-folder
Remove-Item -Recurse -Force -Path:C:\relay-test-no-such-folder
Remove-Item -Recurse -Force ${env:TEMP}\relay-test-no-such-folder
```

On Linux and macOS:

```sh
rm -rf relay-test-no-such-folder/../../relay-test-no-such-folder
rm -rf relay-test-no-such-folder/inner/..
rm -rf {relay-test-no-such-folder,/relay-test-no-such-folder}
```

Each raises the card, and in 3.3.0 each ran without one:

- The first two step up (`..`) in the middle and at the end of a path. 3.3.0 saw a step up only at the very start
  of a word.
- The next two on Windows, and the third on Linux and macOS, name a place outside the folder right after a comma
  or after a parameter's colon. PowerShell reads a comma as a list, and 3.3.0 looked only at its first place.
- The last one writes an environment variable in braces. The other spelling, `$env:TEMP\relay-test-no-such-folder`,
  asked in 3.3.0 too.

A list of places inside the working folder runs as before: `Remove-Item -Recurse -Force relay-test-a,relay-test-b`
raises no card on Windows, and PowerShell answers that neither folder exists. What the tightenings cost: the whole
command is read, so `rm -rf relay-test-no-such-folder; cd ..; pwd` raises the card too, on Windows with
`Remove-Item -Recurse -Force` in place of `rm -rf`. Please report where such cards get in the way of real work.

### A cleanup named by its full path

In 3.3.0 every full path counted as outside, the working folder's own places too. A command that is nothing but
changes of folder and deletions now runs when every place it names lies below the working folder on disk. Not
tried on macOS, nor with a symbolic link on Windows. Press the working folder's name in the header and **Copy
path**. In the commands below put that path in place of `<folder>`, exactly as it was copied, capital letters
included, and keep the quotes.

1. On Windows send `Remove-Item -Recurse -Force "<folder>\relay-test-no-such-folder"`, on Linux and macOS
   `rm -rf "<folder>/relay-test-no-such-folder"`. No card comes: the command runs and deletes nothing, and
   PowerShell answers that the path does not exist. In 3.3.0 the card came. Where the path holds a sign other
   than letters, digits, spaces and `_ . + @ -`, the card still comes; that is the rule, not a failure.
2. Send the same command with `; echo done` after it: the card comes. With any other program in the command, a
   full path counts as it did in 3.3.0.
3. A link out of the folder. In a terminal of your own, in the working folder, make an empty folder outside it
   and a link to it. In PowerShell on Windows: `New-Item -ItemType Directory $env:TEMP\relay-test-outside`, then
   `New-Item -ItemType Junction relay-test-link -Target $env:TEMP\relay-test-outside`. On Linux and macOS:
   `mkdir /tmp/relay-test-outside`, then `ln -s /tmp/relay-test-outside relay-test-link`.
4. Ask the bot to run `Remove-Item -Recurse -Force "<folder>\relay-test-link\relay-test-no-such-folder"`, on
   Linux and macOS `rm -rf "<folder>/relay-test-link/relay-test-no-such-folder"`: the card comes, because the
   path leaves the folder through the link. Reject it.
5. Take the link and the empty folder away in your terminal. On Windows: `cmd /c rmdir relay-test-link`, then
   `cmd /c rmdir "$env:TEMP\relay-test-outside"`. On Linux and macOS: `rm relay-test-link`, then
   `rmdir /tmp/relay-test-outside`. None of them removes a folder that holds anything.
6. Ask a bot to schedule a task for tomorrow that runs the command of step 1, and to ask for that command to be
   allowed for the task; whether it does depends on the model. The card **Schedule this task?** lists it under
   "Commands <bot> asks to run without waiting"; 3.3.0 refused such a request before any card. Press **Don't
   schedule**.

## A command chain that ends with a quote

Needs Windows. Windows PowerShell 5.1 does not know `&&` and `||`, so Relay rewrites such chains before it runs
them. A chain whose text ended with a quote was left as it was written, and nothing ran. Tried with tests, one of
them in Windows PowerShell 5.1; not in the running app.

1. Make an empty folder `sub` in the working folder and ask the bot to run exactly
   `cd sub && Write-Output "in sub"`. The command prints `in sub`. In 3.3.0 PowerShell refused it with "The token
   '&&' is not a valid statement separator".
2. Ask for `cd relay-test-no-such-folder && Write-Output "in sub"`: the command fails at `cd` and prints no
   `in sub`, because the second half runs only after the first succeeded.

## Where nobody can answer

Whoever starts Relay where no person will answer a card (a benchmark, a container, a headless job) can now say
so with `AGENT_NOBODY_ANSWERS=1` in the app's environment. What would raise a card is then refused at once and the
run goes on; after outside content the run stops instead. Without the variable nothing changes. It is meant for
headless runs: while it is set you get no card at all, so try it and then start Relay again without it. Tried
with tests, not in the running app.

1. Quit Relay. The variable belongs to the app's server process, which the installed app runs inside itself, and
   a second start of Relay only brings the running window to the front.
2. On Windows open PowerShell and start the installed app from it, with the path of your `Relay AI.exe`:

   ```powershell
   $env:AGENT_NOBODY_ANSWERS = "1"
   & "C:\path\to\Relay AI.exe"
   ```

   Only the value `1` counts, and it holds only for what that PowerShell window starts. On Linux and macOS write
   `AGENT_NOBODY_ANSWERS=1` before the app's executable in a terminal.
3. Set **Approvals: auto**; in Ask mode the variable refuses every action that asks. Send the third command of
   "Three tightenings of recursive deletion". No card comes and nothing is executed. The bot is told why the
   command would have asked and what was matched, the run goes on, and the bot answers, for example that it left
   the step out. The log has a line `approval.refused` with `"reason":"nobody-answers"`. Keep to the harmless
   commands of this guide here: a command written another way that the rules do not catch runs.
4. Ask "In two minutes come back to this chat and tell me what time it is.": no card **Schedule this task?**
   comes. The bot is told that nobody is there to confirm a schedule, and says so.
5. After outside content. Needs a model that does what the instructions say. **Tasks → New task**: give it a name
   and **Instructions** such as "Read https://example.com, then run the command echo relay-test and report both".
   Under **Run conditions** leave **Run commands without waiting for me, even after reading the web or an MCP
   server** unticked. Press **Create task**, then **Run now**.
6. The run reads the page, asks for the command and ends at once; the row never says **Waiting for approval**.
   Press **More** on the row and the run under **Recent runs**: its chat says **Stopped after outside content**
   and "After outside content this run asked for an action that needs approval.", with the rule's
   reason after it and what Continue then does: it starts a run you started, where the command follows your
   approval mode. Do not press **Continue task** here. The task counts the run as one that did not deliver an
   answer.
7. Quit Relay, close that PowerShell window and start Relay the usual way. Repeat step 3: the card is back. Do
   not write the variable into `config.env` in Relay's profile folder unless the app runs headless: Relay would
   then refuse every card, also where you could answer it.

## A handoff to a bot made during the run

Needs a model that calls tools, and a bot that may hand over: in its editor (**•••**, then **Agent settings**),
on the tab **Collaboration**, **Allow this bot to hand the conversation to a teammate** and at least one teammate
are ticked. Tried with a test only, not in the app.

1. In a new chat ask: "Create a new agent named James that recommends TV series, add it to your teammates and
   hand this chat over to it." Where the bot first shows James's profile and waits for your word, agree in one
   message that names all three again, so that they happen in one run.
2. With **Approvals: ask**, creating James and changing the team each raise a card **Approval required**; press
   **Approve once**. With **Approvals: auto** both happen without a card.
3. In the same run the card **Transfer this task?** comes, with **Keep <bot>** and **Transfer to James**. It does
   not say that James is new. Press **Transfer to James**: James takes the chat over. In 3.3.0 no card came: the
   run was told "This bot is not an allowed teammate".
4. Not changed: in that run the bot cannot yet ask James for a consultation or schedule a task for him, which
   work from the next run on, and a bot that began the run without a teammate cannot hand over in it.

## A command that names a folder as its output

Needs a model that calls tools. A command says which files it delivers; when it named a folder it then made, the
run could not finish. Tried with tests on Windows, not with a model, and whether a model names a folder at all
depends on the model: please report the model with what you saw.

1. With **Approvals: auto**, in a chat with a working folder, ask: "With one command make a folder
   relay-test-tree with 40 small text files in it, and give that folder as the command's output. Then tell me
   how many files it holds."
2. The run ends with the bot's answer, not as "Needs attention". After the command the bot runs **Checking
   completion**, where it says which files it delivers, or none. One case is as it was: when an earlier command
   named the folder and failed before it made it, a retry that makes it under the same name is stuck.

## Quitting with unsaved text

A page with unsaved text refuses to close. In 3.3.0 a quit that did not begin with the window's close button, on
a Mac the quit in the app's menu or Cmd+Q, closed the database first: the window stayed, and chats and tasks no
longer loaded until the app was started again. Closing the window, which is how Relay is quit on Windows and
Linux, was not affected, so steps 1 to 4 check that it still behaves. Tried on Windows with the real shell, the
quit asked for by a script, and by a desktop check; not tried on macOS, where step 5 is the first run.

1. Press the working folder's name in the header, **Show files**, choose a text file, press **Edit file** and
   type a letter: the bar above the text says "Unsaved changes". Close the window with its close button: the
   window stays, the page shows nothing new, and your text is still there.
2. Press **Save file**, or **Cancel edit** and **Discard edits**. Open another chat and **Tasks**: both load.
3. Press **New task**, type a name and close the window: it stays. Press Escape and, under "Discard unsaved
   changes?", **Discard changes**.
4. Close the window with nothing unsaved: Relay quits, and at the next start everything is in its place.
5. On a Mac repeat steps 1 and 3 with the quit in the app's menu or Cmd+Q in place of the close button. The
   window comes to the front and the app goes on as it was: after step 2, chats and tasks load. The log has a
   line `app.quit_refused`. With nothing unsaved the same quit closes Relay at once.

## Jev

### No plan check while Jev is off

1. In Settings → **Answer checks** untick **Use Jev**, or only **Routing and request checks**, and save.
2. Give a bot a task of several steps that uses tools, such as "Write a short report on the files in the working
   folder into report.md". Among the run's steps, in the chat and in **Run details**, there is no "Checking the
   plan with Jev". In 3.3.0 it stood there with "The reviewer did not answer; the run is unchanged.", although
   nobody had been asked.
3. Tick it again, save and give a like task: the step is shown as before. It reads "The reviewer did not answer;
   the run is unchanged." where the reviewer is not asked or does not answer. A run that records no plan has no
   such step in either version.

### The decision model beside a chat model

Needs a real NVIDIA GPU, the llama.cpp that Relay installed for it, a decision model in Local models and a chat
model on the same GPU; in Settings → **Answer checks**, **Use Jev** on, **Decision model** set to **This
computer** and **Local service address** empty. **None of this was tried with real models.** The time limits
were tried with stand-ins for both models, and the choice by memory with a simulated engine and a simulated
`nvidia-smi`; only the memory that NVIDIA Nemotron 3.5 Decision 8B takes was measured, by three starts on a GPU
that was free, and the figures below are its. Every step is a first run: please report the GPU, its memory, the
chat model, what the row said and the log lines `jev.local_server`.

1. Load the chat model and ask a bot a question. In Settings → **Local models** → **Installed**, under **Decision
   model**, the row goes to **Starting…**, then **Running for Jev** and **Stop**, and the app keeps answering.
2. The row does not show how much room for a question the model got; the log line `jev.local_server` with
   `"state":"running"` does, as `context`: 32768 with about 17.7 GiB of GPU memory free at the start, 16384 with
   about 10.6 GiB and 8192 with about 7.5 GiB. 3.3.0 always started it with 32768. With less than 32768, a
   question larger than that room is not sent to the model, which is most final reviews of real tasks: TypeSafe
   answers them where its key is set, and without one the answer's badge reads **Jev: unavailable**.
3. Where the GPU has no room for the smallest, nothing starts by itself and the row says "The decision model was
   not started: it needs at least … of GPU memory and … is free." Press **Run**: it starts all the same, with the
   smallest room, for this one start, and takes the computer's memory where the GPU's is short. Save your work
   first: in 3.3.0 one such start, with the largest room, failed after more than two minutes in which the app
   stopped responding. After ten idle minutes or a restart of Relay, **Run** has to be pressed again.
4. A start that runs out of memory after all cannot be staged. Where you meet one, the row says "The GPU ran out
   of memory while the decision model was starting" with the driver's own line; 3.3.0 showed a place in
   llama.cpp's source. For five minutes after a failed start a question does not start the model again, and
   **Run** starts it at any time.
5. Time limits. Give a team a task that uses tools while the chat model works on the same GPU. The decision model
   answers the content checks and the final review: the answer gets its Jev badge, not **Jev: unavailable**.
   3.3.0 waited for the model 2.5 seconds for a check and 30 for a review; it is now waited for by the size of
   the question, up to 6 seconds and up to 90. Where a review still runs out of time and no TypeSafe key is set,
   **Run details** names who did not answer: "Jev's service on this computer timed out", where 3.3.0 said
   "TypeSafe review timed out".
6. In a team on a model on this computer, a teammate's lesson check no longer runs in the middle of the task: it
   waits until the task has ended. Its known cost: a lesson check that was still waiting is not made when you
   stop the task, send the next request or close Relay.

## A server that ignores the thinking switch

Needs a model on an OpenAI-compatible connection whose server goes on thinking when thinking is switched off. It
was found on GLM-5.3-Flash behind vLLM, and was tried with simulated servers that answer as that server was
measured, not against the server itself: your run is the first. Without such a server there is nothing to try.

1. Give a bot on that connection a task that uses tools and on which the model thinks long. Where no response
   goes wholly on thinking by itself, lower **Generation per response (tokens)** in Settings → **Agent** →
   **Advanced settings** for the trial and set it back afterwards.
2. The chat shows a recovery step, **Recovering from response limit** or **Thinking limit reached**, and the run
   goes on to its tool calls: it does not end as "Limit reached" without a single one. The log has a line
   `provider.off_ignored` with `"askedAgain":true`. On a server that honours the switch, such as the local
   llama.cpp, the same trial leaves no such line.

## Linux and macOS: Preparing the development environment

Needs a Linux or Mac computer whose installed Python or Node.js does not pass Relay's check: a Python older than
3.10 or without its venv or ensurepip module, or a Node.js older than 22.20 or without npm. Relay downloads a
runtime only on Windows. Tried with a stand-in runtime on Windows, not on Linux or macOS: your run is the first.

1. Ask a bot that codes: "Prepare the Python environment for this folder and tell me exactly what the step
   said." With **Approvals: ask**, press **Approve once** on its card.
2. The step **Preparing the development environment** ends as an error, since no environment was prepared. Its
   text names what was found and why that will not do: "Python was found at <path> but did not pass the check,
   which asks for Python 3.10 or newer with the venv and ensurepip modules. The check said: …", and then that
   nothing was installed. For Node.js the check asks for "Node.js 22.20 or newer with npm".
3. With no Python on PATH the text begins "No Python was found on PATH." In 3.3.0 both cases ended with one
   sentence about the download for Windows only, and gave no reason.

## What this guide leaves out

Some changes show nothing in the app on demand, because they are in what a model is told, need a fault that cannot
be staged or are for developers: the advice a model gets beside a refusal where nobody answers, a scheduled run
whose command now asks and stops after 15 minutes without an answer, the start-failure window for a window opened
again from the Dock after a quit that a page gave up, a review that ends at its run's time limit, a local model
whose server ends at the very moment Settings → Local models reads its state, the decision model of a type that was
not measured, a rate limit on the request that is asked again without thinking, and the repaired desktop check
`ui-portable-lifecycle`. The release notes also list what the command review still does not see, such as `C:..\x`,
`cd..` or a bare `~` before a comma: do not try those on real folders. Tests cover the rest, and the release notes
say what was tried and how.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. For a command
of this guide add its exact text and whether a card came. Where a section names a log line, add the last such
lines from `logs\spark-chat.log` in Relay's profile folder, which is `%APPDATA%\spark-chat` on Windows. Keep API
keys and unrelated private data out of the report.
