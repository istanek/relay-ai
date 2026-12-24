# Relay AI 3.5.0

This release is about three things. A long task no longer fills the chat with commands: you see one
line that says what the bot is doing. Large models can be downloaded at last: a download has no time limit, can be
paused, and goes on where it stopped when the connection drops or Relay is closed. And Relay is more open about a
result: it tells you when nobody checked the files a bot made. There are also repairs for bots that got stuck
thinking or misread your request. Nothing has to be set again after the update.

## The chat while a bot works

- **One line instead of a wall of commands.** Until now every step of a bot took a line of its own, and a long task
  filled the screen. Now there is one line that says what goes on, such as **Running a command** or **Thinking**, and
  how many steps it took so far. Click the line to open it: the steps, their pictures and the bot's thinking are all
  there, in the order they happened. What the bot writes to you stays on the screen as before. When the task is done,
  the steps are in one line under the answer.

## Downloading models

These changes are in Settings > Local models.

- **A download may take as long as it needs.** Until now Relay ended every download after one hour, and it had to start
  again from the beginning. On an ordinary line a large model never got past that. The limit is gone.
- **An interrupted download goes on where it stopped.** When the connection drops, Relay tries to connect again by
  itself for about two minutes. If that does not help, the part you already have is kept, and **Continue** downloads
  only the rest. The same is true when you close Relay or the computer shuts down in the middle. After a restart Relay
  waits for you to press **Continue**; it does not start downloading by itself.
- **You can pause a download.** There is a new **Pause** button beside **Cancel download**. Pause keeps what has
  arrived. Cancel deletes it, as before.
- **Unfinished downloads are easy to find.** They stand at the top of **Get models** with the size that is kept and two
  buttons, **Continue** and **Remove**. An unfinished download takes up disk space until you do one of the two.
- **The finished file is still checked.** Relay compares the whole file with the checksum published by Hugging Face, also
  when it arrived in several parts. A file that does not match is not used.
- **The way back to Get models can be seen.** On the page **Review download** the way back was a line of small grey text.
  It is a button now, and pressing the **Get models** tab leads back too.

## What Relay says about a result

Both of these are among the steps of a finished task: open the line of steps under the answer, or **Run details**.

- **It says when nothing was checked.** When a bot made files and finished without running a single check on them, you
  find the step **Result not verified** there, with the names of the files. The files may well be right. It only means
  that you should look at them yourself.
- **It says when the list of requirements came late.** Before larger work a bot writes down what you asked for, and the
  result is checked against that list. When a bot writes the list only after it has done much of the work, the list may
  describe what the bot did and not what you wanted. The step **About the checks** now says so and asks you to compare
  the list with your request.

## Bots that understand and finish more

- **Exact words from your request are not lost.** When you put something in backticks, such as `` `report.csv` `` or a
  command, you mean it exactly. If a bot leaves such words out of its list of requirements, Relay names them to the bot
  at once. Until now a bot could build something slightly different and see all of its own checks pass.
- **A model that will not stop thinking no longer uses up the task.** Some model servers go on thinking although Relay
  has switched thinking off. A task could then end without any result. Relay now ends such a thought early and asks the
  bot for one small step instead.
- **A refused web search is no longer taken for "nothing found".** DuckDuckGo, which needs no key, often refuses searches
  made by a program. The bot read that as "0 results" and could tell you that the web has nothing on the subject. Now it
  learns that the search was refused. If this happens to you often, choose another provider in Settings > Search.
- **Commands start faster on some Windows computers.** Before each command Windows PowerShell could look through all its
  installed modules, which was slow where there are many of them. Relay no longer lets it do that.
- **On Mac and Linux, bots find Python under its usual name there.** These systems often have Python only as `python3`. A
  bot that tried `python` was told that Python has to be installed. It is now told the right name.

## After you update

- **Nothing has to be set.** Your chats, bots, models and settings stay. The Relay Tab Chrome extension stays 0.3.9.
- **A download that was interrupted in 3.4.0 has to start again.** Only downloads started in 3.5.0 can be continued. If a
  download is running, let it finish before you update.

## How this release was tested

The automated tests and the app's desktop checks passed on this version. Pausing and continuing was also tried with a
real model from Hugging Face (105 MB): the server sent only the missing part and the finished file matched its
checksum. The repairs for bots come from what went wrong in a run of the public test Terminal-Bench on 3.4.0. They were
checked with a scripted model, not with a real one, and whether they raise the score was not measured yet. Also **not**
tried: a download of tens of gigabytes over several hours, and Relay 3.5.0 as an installed app on macOS and Linux. The
[tester guide](TESTING-3.5.0.md) says what to try and what you should see.

## Platforms

Windows installers for x64 (Intel/AMD) and ARM64. They are not signed, so Windows may warn you before the first start.
Both were built on a Windows ARM64 computer and the desktop checks ran there; the x64 installer was checked for its
architecture but has not run on an Intel/AMD computer yet. Packages for macOS and Linux are built separately and are
not part of this release yet. The latest ones are 2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for
macOS on Intel.

## Installation and feedback

1. Download the installer for your Windows: **x64** for Intel and AMD, **arm64** for Windows on ARM (such as
   Snapdragon).
2. Close Relay AI, run the installer and keep the same installation folder.
3. Start Relay. Settings > About should show **3.5.0**.

When you report a problem, include the full run record exported from Run details, the model and provider of each bot,
your Windows architecture, and what you expected against what happened.

## For developers

- **Downloads:** `lib/models/modelTransfer.ts` transfers one file with HTTP ranges, reconnects after 1, 5, 15, 30 and 60
  seconds (counted anew after every new byte) and checks the SHA-256 of the whole file; `lib/models/modelLibrary.ts`
  keeps the record and the staging folder. The download of the llama.cpp engine itself still has its limit of 30
  minutes.
- **Chat:** `presentWork` and `workStatus` in `lib/client/responsePresentation.ts`, `WorkLine` in
  `app/TurnResponses.tsx`.
- **Harness:** `lib/harness/requestedSpans.ts` compares the inline code of the request with the contract;
  `TaskContract.afterActions` and `LATE_CONTRACT_FROM` (5) mark a late contract; `unverified` in
  `lib/harness/completion.ts` names the files without a check. Neither refuses anything. See
  [HARNESS.md](../HARNESS.md).
- **Thinking:** with thinking switched off, a request that has thought for 2,048 tokens with nothing said or called is
  ended (`OFF_THINKING_LIMIT`, `lib/models/reasoning.ts`), as long as the run has another step to take. The log line is
  `provider.off_thinking_limit`.
- **Search:** an answer of DuckDuckGo with status 202, or without its result page, is an error (`lib/tools/search.ts`).
  The refusal is reported, never worked around.
- **Terminal-Bench:** Relay runs as an agent of Harbor on Terminal-Bench 2.0. [TERMINAL-BENCH.md](../TERMINAL-BENCH.md)
  says how, and the [report of 23 December 2026](../reports/TERMINAL-BENCH-2026-12-23.md) has the results of 3.4.0 beside
  3.3.0 on nine tasks.
- **Architecture:** the [component diagram](../images/relay-ai-architecture-2026-12.md) shows this release, with what is
  new in green; [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map.
- **Tests:** several timing tests no longer depend on the speed of the computer, and `scripts/start-local-fix.mjs` says so
  when the preview it opened closes at once.
