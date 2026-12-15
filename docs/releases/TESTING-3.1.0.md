# Testing Relay AI 3.1.0

Check that Settings > About shows **3.1.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.1.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## A teammate that splits its task

Needs a bot with two teammates on hosted models, one of which has `delegate_tasks` among its own tools. Ask the
bot for a comparison that needs several sources, such as "Have <teammate> compare three databases for a small
desktop app from their official documentation and write the comparison to comparison.md; let it split the reading
among teammates of its own. Have <other teammate> write a short summary of the result to summary.md."

What to look for:

- **Two levels in the Team view.** The teammate that was allowed to split its task has a card on the first level
  that says **Specialist** and **Writes files**. Below it are the cards of its readers, each with **Reads for**
  and its name, or **Reads a part for itself**.
- **Ten pages.** Open a reader's chat with **Open worker chat**. Its assignment ends with the sentence that it may
  open at most ten pages. A reader that asks for an eleventh gets a refusal that asks it to report from what it
  has read, and then answers.
- **The file is written by the teammate, not by a reader.** `comparison.md` exists and no reader wrote a file.
- **No commands on that path.** A task that asks one teammate to split its work and to run commands is refused
  before anything starts.
- **One Stop for all.** **Stop** in the chat ends every run of the tree.

## Writing to a bot while its teammates work, and stopping one

Use the task above, or any task with two or more teammates that work for a few minutes.

1. While the teammates work, write "Who is working on what?" and send it without **Send now**. The bot answers at
   once, with what each teammate is doing and for how long, and the teammates go on.
2. In the **Team** tab, press the **Stop** button of one working teammate; it carries the teammate's name. Its
   card ends as stopped, the others go on, and the bot's result for that teammate says that the user stopped it.
3. Ask the bot to stop another teammate by the title of its task. It does, and that teammate ends as stopped.
4. When the others have finished, the bot takes their results and completes the task.

While its teammates work the bot reads but does not write files, run commands or start another batch.

## A scheduled task with a condition

Open **Tasks** and create a repeating task with a short interval.

- **A folder.** Set **Run** to **only when a folder changed** and name a folder of the task's workspace. At the
  next scheduled times nothing starts, with no chat and no model request. Add a file to the folder: the next
  occurrence runs, and the run is told which file. Files that were there when you saved start nothing.
- **A web page.** Set **Run** to **only when a web page changed** and give the address of a public page that
  rarely changes. The first reading starts nothing. A later occurrence runs only after the page's text changed.
  An address that cannot be read starts nothing, and the task's card says why.
- **Run now** starts a run either way.

## A scheduled run that continues once

Turn on **Let a scheduled run continue once by itself** (Settings > Agent > Advanced settings). Start a scheduled
task that takes a few minutes and close Relay AI while it runs. After the next start the run goes on in the same
chat, once. A run you stopped does not continue, and nothing continues while work without you is paused.

## Your chat before scheduled work

Needs a local server that answers one request at a time and a scheduled task on its model. While the scheduled
task waits for the model, send a message in a chat on the same model: the chat's request is answered before the
task's next one. A request that is being answered is not interrupted.

## The experience book and what Relay changes by itself

- **The book.** **Settings > Diagnostics > Experience** lists each bot on each model with how its runs of the last
  30 days ended and what they met. Runs from before this version show their outcome only.
- **A change of thinking.** It needs a model that spends whole answers on thinking in three of its ten newest
  runs, so it may never happen on your computer. When it does, Windows shows a notification, and **Settings >
  Diagnostics > Changes Relay made by itself** lists the change with **Undo**. The model menu keeps showing your
  own choice.
- **Notes set aside.** No sooner than ten minutes after the start, and once a day, notes of a bot that repeat
  another are set aside. **Settings > Identity & memory > Memory** lists them under the bot's notes with
  **Restore** and **Delete**. A note you wrote yourself is never moved.
- **The switch.** With **Let Relay adjust itself from experience** off (Settings > Agent > Advanced settings)
  neither happens.

## Jev

Needs Jev enabled.

- Ask a question whose answer rests on an image you attach, such as "What is in this picture?". The answer shows
  **Jev: Not checked** and is not marked **Review needed**.
- A task that completes while Jev could not decide shows **Jev: not verified** and has no button to address a
  review.

## Local models

- **A split model.** A model downloaded in several files is listed once, under its name without a part number and
  with the size of all its parts. Choose **Reload** once after the update. **Load** works for a model whose files
  are in a subfolder of its download.
- **The memory fit.** On a computer whose GPU has memory set aside beside RAM, a model that fits installed memory
  is no longer "Not recommended for this computer".

## A web search

Needs Ollama's search as the search provider. Ask for something that needs a search and open Run details: a
search result carries a short excerpt of each page, not its whole text, and the run's input tokens stay far below
what the same request used in 3.0.0.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys
and unrelated private data out of the report.
