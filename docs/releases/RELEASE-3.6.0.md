# Relay AI 3.6.0

This release is about work that gets finished. A bot no longer gives up when the connection drops, the computer sleeps
or the model on your computer stops: it waits and goes on. When you close Relay in the middle of a task, the chat goes
on by itself the next time you start it. A bot may also work much longer before it has to stop and ask. Beside that
there is a page where you find all your agents, and Relay says plainly when a model is still loading.

One thing works differently after the update and you may want to know about it: see
[After you update](#after-you-update).

## Work that gets finished

- **A lost connection no longer ends a task.** When the connection to a model drops, the computer wakes up from sleep,
  or the model's server restarts or is too busy, the bot waits for up to ten minutes and then goes on where it was.
  The chat says what it is waiting for, and **Stop** ends the wait. Until now the task ended within seconds and waited
  for you to press **Continue**. When an answer breaks off in the middle, Relay asks for it again.
- **Chats go on after Relay was closed.** You can close Relay while a bot is working, or the computer can restart for an
  update. The next time Relay starts, the chat goes on by itself from the saved progress. Until now it waited for
  **Continue**. A task that you stopped yourself stays stopped.
- **A model on your computer that stops is loaded again.** When the program that runs your local model ends
  unexpectedly in the middle of a task, Relay loads the model again and the bot goes on. It does this at most once in
  half an hour, so a model that keeps failing does not keep your computer busy.
- **Two hours instead of fifteen minutes.** After a certain time a bot has to stop and wait for **Continue**. It was a
  quarter of an hour, too little for a longer task on a local model. It is two hours now.
- **What you asked for is written down in time.** Before larger work a bot should write down your requirements, and the
  result is checked against them. When a bot starts without that, Relay now reminds it after its third step, while the
  exact names and folders of your request can still be followed.
- **"Done" has to be true.** When every attempt of a bot to write a file failed and it still tells you the files are
  there, Relay sends it back to work. If nothing changes, the task ends as **Review needed** and names the missing
  files. This happened with a small local model during the tests of this release; the task counted as finished before.
- **A file where a folder should be.** A bot sometimes makes a file with the name of a folder by mistake. It is now told
  what is wrong and how to repair it. Before, the message misled it and it went round in circles.

## Your agents

- **A page for your agents.** **Agents** on the left opens a page with all of them: which model each one uses, what it
  may do, what it is doing right now, its settings and **New agent**. Until now the same menu opened there as at the
  top of the chat. The menu at the top now only chooses an agent.

## Models on your computer

- **"Your local model is loading."** When Relay starts together with a local model, the chat says that the model is
  loading and which one it is, until it is ready. It used to say **Connection unavailable** although nothing was wrong.
- **You learn before the download that a model will not run.** Some model files are made for another program, and the
  one Relay uses (llama.cpp) cannot open them. Relay now says so before it downloads anything. For a file that is
  already on your computer it names the reason instead of a general "failed to load".
- **llama.cpp may download as long as it needs.** The download of the program itself ended after half an hour. Models
  had no limit since 3.5.0 already.

## Smaller things

- **A blocked network is not a wrong key.** When a company network refuses a request, for example while the VPN is off,
  Relay says that and offers **Continue**. It used to say that your key was rejected.
- **A narrow window.** The headings of the pages Agents and Tasks no longer lie under the menu button.

## After you update

- **Chats that were cut off go on by themselves.** This is on from the start. When Relay was closed in the middle of a
  task, the task goes on at the next start, with the same permissions the chat had, and it uses your model or your
  paid service again. If you want to decide each time, switch off **Let chats go on after Relay was closed** in
  Settings > Agent > Advanced settings. Only chats cut off in the last 24 hours go on.
- **Your own time limit stays.** If you ever saved the Agent settings, the old limit of fifteen minutes (900 seconds) is
  kept, because Relay cannot know whether you chose it. **Restore recommended limits** in Settings > Agent > Advanced
  settings sets the new ones.
- Your chats, bots, models and settings stay. The Relay Tab Chrome extension stays 0.3.9.

## How this release was tested

The automated tests and the app's desktop checks passed on this version. What is new for unfinished work was also tried
with real open models on the processor of one Windows computer:

- **A model that stops** (Qwen3 4B): its program was ended in the middle of an answer. Relay loaded the model again
  and the answer was finished.
- **Relay that ends** (Qwen3 4B): the whole app was ended by force in the middle of a task. After the next start the
  model was loaded and the chat finished by itself.
- **The reminder of the requirements** (gpt-oss 20B): in four short runs the bot started without writing down your
  requirements, and each time it did so right after the reminder. Without the reminder that happened after
  five and seven steps, or not at all. Whether the results get better cannot be told from so few runs: with the
  reminder, too, some ended with a wrong file.

**Not** tried: a real network failure over several minutes, a computer that really went to sleep, and Relay 3.6.0 as
an installed app on macOS and Linux. Whether these changes raise the score in the public test Terminal-Bench was not
measured yet. The [tester guide](TESTING-3.6.0.md) says what to try and what you should see.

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
3. Start Relay. Settings > About should show **3.6.0**.

When you report a problem, include the full run record exported from Run details, the model and provider of each bot,
your Windows architecture, and what you expected against what happened.

## For developers

- **A model server that is away:** `throughOutage` in `lib/models/modelOutage.ts` waits for it, 600 seconds unless
  `LLM_CONNECTION_WAIT_SECONDS` says otherwise, and sends the same request again. A run that has not done anything yet
  waits at most 30 seconds, and only for a network that is down. The log line is `provider.outage_wait`.
- **A local model that ends by itself:** `reloadCrashedModel` in `lib/models/localModels.ts`, at most once in 30
  minutes; the log line is `local_model.reload`. A server the app did not start is left alone.
- **Chats after a restart:** `lib/agent/restartContinuations.ts`, from the scheduler's tick, one chat at a time,
  through the ordinary chat admission. The setting is `continueAfterRestart`, on by default; the log line is
  `chat.continued_after_restart`. Section 9 of [AUTONOMY.md](../AUTONOMY.md) has the rules.
- **Harness:** `CONTRACT_REQUEST` in `lib/review/taskContractTools.ts` comes with the result of the third action of a
  run without a contract; `filesNeverWritten` in `lib/review/artifactVerification.ts` finds a run whose every write
  failed. See [HARNESS.md](../HARNESS.md).
- **A file where a folder is needed:** `makeFolderFor` in `lib/tools/workspace.ts` names it in the error of the write.
- **Limits:** `RECOMMENDED_RUN_SECONDS` (7200) in `lib/agent/outputBudget.ts` is the default time of a run.
- **Terminal-Bench:** the repairs of 3.5.0 and 3.6.0 were not measured with it yet. The
  [report of 23 December 2026](../reports/TERMINAL-BENCH-2026-12-23.md) lists what became of each finding.
- **Architecture:** the [component diagram](../images/relay-ai-architecture-2026-12.md) shows this release, with what is
  new in green; [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map.
