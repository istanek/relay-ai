# Testing Relay AI 3.2.0

Check that Settings > About shows **3.2.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.2.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## Jev on this computer

Needs a llama-server on this computer that serves a decision model at `/v1/systemone`. Relay does not download the
model and does not start or manage the server, and the model file is not part of this release.

The owner's trial used NVIDIA Nemotron 3.5 Decision 8B converted to GGUF (Q8_0, about 9 GB) on llama.cpp b13335;
older builds refused the file. The server was started with

```
llama-server -m NVIDIA-Nemotron-3.5-Decision-8B-Q8_0.gguf --host 127.0.0.1 --port 8091 -ngl 99 -c 32768 -ub 32768
```

where `-ub` has to hold a whole request, because the model reads it in one batch.

1. Open **Settings → Jev, X & search**, set **Jev service** to **This computer**, give the server's address in
   **Local service address** (`http://127.0.0.1:8091/v1` for the command above), turn Jev on and save. No TypeSafe
   key is needed.
2. The diagnostics report in Settings > Diagnostics shows **Jev** as **on · local decision model**. Ask a
   question a bot answers from a source it read: the answer is reviewed as before, by the local model.
3. Stop the local server and ask again. Without a TypeSafe key the review is unavailable, nothing leaves the
   computer and the run still completes.
4. Set a TypeSafe key and ask again with the server still stopped. The review comes from TypeSafe, and it carries
   the note "Jev's service on this computer did not answer, so TypeSafe reviewed this answer."
5. Set **Jev service** back to **TypeSafe**: reviews are as in 3.1.0.

An address that is not on this computer (127.0.0.1, localhost or [::1]) is refused when you save.

On Jev's labelled set the local model agreed on 28 of 30 scored tasks (TypeSafe 30 of 30) and answered in under a
second on the owner's computer. Both misses were tasks whose command ended with exit code 0 but wrote an error.
Please report an answer the local model let through that TypeSafe marks, or the other way round.

## A task that is told its last report

Open **Tasks** and create a task whose **Schedule** is **Repeat at an interval** or **Cron (calendar schedule)**.
A task that runs **Once** does not have the switch.

- **The switch.** Turn on **Tell each run what the last one reported**. The task's card then says **Told its last
  report**.
- **What a run is told.** Give the task instructions whose answer can differ from run to run, such as "Name three
  things worth knowing about Prague, one sentence each", and press **Run now** twice. The second run is given the
  first run's answer and is asked to report what is new. Whether it repeats itself depends on the model: please
  report which model you used and what the second run answered.
- **After outside content.** Leave **Run commands without waiting for me** off and use Auto mode. Give the task
  instructions that read a public web page and press **Run now**. When that run has finished, change the
  instructions to run a harmless command, such as `echo relay-test`, and press **Run now** again. The second run
  reads no page, and its command still waits for your approval: the card says **Approval required even in Auto
  mode** and names the previous run's report as the reason.
- **The task's own switch.** With **Run commands without waiting for me** on, the same second run does not wait.

## A run nobody answered

Use the waiting run of the section above, or any scheduled run that waits for an approval, and do not answer it.
After 15 minutes the run stops without the action. Its chat says **Nobody answered its approval**, with what
**Continue task** does. Press **Continue task**: the run starts again as a run you started, so in Auto mode the
action goes ahead unless it is one that always asks, and in Ask mode it asks again.

## What is kept of a deleted chat

Needs **Keep outcome counts of deleted chats** on (Settings > Agent), which is the default.

1. Note the numbers of a bot in **Settings > Diagnostics > Experience**.
2. Delete a chat with a finished run of that bot, without deleting what the bots learned from it.
3. Open the experience book again: the run still counts, with what it met on the way.

A chat deleted together with what the bots learned from it leaves nothing, and turning the setting off deletes the
counts kept so far.

## The change of thinking after an update

The change of a model's thinking (**Settings > Diagnostics > Changes Relay made by itself**) counts only the runs
since this version was installed. A model that spent whole answers on thinking under 3.1.0 is therefore not
changed for those runs: the count starts again with 3.2.0. The experience book still shows all thirty days.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys
and unrelated private data out of the report.
