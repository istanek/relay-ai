# Testing Relay AI 3.5.0

Check that Settings > About shows **3.5.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

The sections follow the [release notes](RELEASE-3.5.0.md). The interface says "agent" where this guide says "bot". Each
section says what was tried before the release and what was not. Please report what you saw, also where it matches
the guide.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.5.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## The chat while a bot works

Tried in the app with a scripted model. Needs a model that calls tools and a chat with a working folder.

1. Set **Approvals: auto** and ask for something with many steps, such as "Run five short commands one after another
   that show the date, the computer's name, the free disk space, the running programs and the network name. Tell me
   after each two what you found."
2. While the bot works there is one line that says what goes on now, such as **Running a command** or **Thinking**, and
   the number of steps. The commands themselves are not on the screen.
3. Click the line. The steps are there, with the bot's thinking, in the order they happened. The line stays open while
   the bot goes on, and closes when you click it again.
4. When the bot writes to you between two pieces of work, its words stay, and the next work has a line of its own.
5. When the task is done, the steps are in one line under the answer and in **Run details**, and the thinking is in
   **Run activity**.

## Downloading models

In Settings > **Local models** > **Get models**. Tried in the app against a simulated server, and once with a real model
of 105 MB from Hugging Face. **Not tried: a large model over hours.** If you have the disk space, take one of 10 GB or
more.

1. Choose a model and open **Review download**. At the top there is a button **← Get models**: it leads back. So does
   the **Get models** tab.
2. Start the download. Beside **Cancel download** there is **Pause**. Press it after a while.
3. The download is now listed as "… is not finished", with how much is kept, "You paused this download." and the buttons
   **Continue** and **Remove**. Press **Continue**: it goes on from that size and not from zero.
4. While it runs, switch the network off for half a minute and on again. The row says "The connection was lost. Trying
   again…" and then goes on by itself.
5. Switch the network off for more than two minutes. The download ends, what has arrived is kept, and **Continue** goes on
   once the network is back.
6. Close Relay while the download runs and start it again. The download waits with "Relay was closed during the
   download." and does not start by itself. Press **Continue**.
7. When it is finished, the model is under **Installed** and runs. Before that Relay checks the whole file, which can
   take a minute with a large one.
8. Start another download, pause it and press **Remove**: it disappears, and so do its files in the model library folder.
9. A download that takes longer than an hour is not ended.

A download that 3.4.0 left unfinished cannot be continued; it has to start again.

## A result nobody checked

Tried with a scripted model. With a real one your run is the first.

1. Ask a bot: "Write three ideas for a weekend trip into trip.txt." Such a small task usually ends without any check.
2. Open the line of steps under the answer. The last ones include **Result not verified**, with the text "No check ran on
   the files of this task (trip.txt), so nothing shows that they are right."
3. Ask for a small web page and let the bot check it. When a check ran, the step is not there.

## Exact words of a request

Tried with a scripted model. With a real one your run is the first.

1. Ask a bot that codes: "Write `greet.py` with exactly this function: `async def greet(name: str) -> str`. It returns
   Hello and the name. Write down the requirements first and verify the result."
2. The finished file has the function with `async`, and so does the list of requirements in **Run details**. If the bot
   left it out at first, the result of its step names the missing words, and the bot corrects the list.

## A refused web search

Tried against the real DuckDuckGo from a computer that it refuses.

1. In Settings > **Search** choose **DuckDuckGo · no key** and save. Ask a bot to search the web for something well known.
2. Either you get results, or the bot tells you that the search was refused and that another provider can be chosen. It
   must not say that nothing was found.
3. Set your provider back.

## A model that thinks although thinking is off

Needs a model on an OpenAI-compatible connection whose server goes on thinking when thinking is switched off. It was
found on GLM-5.3-Flash behind vLLM and tried with simulated servers only. Without such a server there is nothing to
try.

1. Give a bot on that connection a task that uses tools and on which the model thinks long.
2. The run goes on to its tool calls and does not end after two responses that only thought. The log has a line
   `provider.off_thinking_limit` with `"ended":true`.

## Linux and macOS: Python under the name `python3`

For whoever runs Relay from source or builds a package there: 3.5.0 has no packages for these systems yet. On a computer
that has `python3` and no `python`, ask a bot to run `python --version`. The command fails, and the bot goes on with
`python3` and does not tell you to install Python. Tried with a stand-in for Python only.

## What this guide leaves out

Some changes show nothing on demand. The step **About the checks** with "The requirements were written down only after …
actions" appears when a bot writes the requirements after five or more actions, which you cannot order it to do; report
it when you see it. Commands start faster only on a Windows computer with many PowerShell modules and no cache of them.
The Terminal-Bench adapter and the repaired tests are for developers. Automated tests cover these.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. For a download add
the model's name, its size and what the row said. Where a section names a log line, add the last such lines from
`logs\spark-chat.log` in Relay's profile folder, which is `%APPDATA%\spark-chat` on Windows. Keep API keys and unrelated
private data out of the report.
