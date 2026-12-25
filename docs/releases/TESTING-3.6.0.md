# Testing Relay AI 3.6.0

Check that Settings > About shows **3.6.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

The sections follow the [release notes](RELEASE-3.6.0.md). The interface says "agent" where this guide says "bot". Each
section says what was tried before the release and what was not. Please report what you saw, also where it matches
the guide.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.6.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## Chats that go on after Relay was closed

Tried in the app with a scripted model, closed and ended by force, and once by force with a small real model on this
computer (Qwen3 4B). With a large model, a cloud model and a restart of Windows your run is the first.

1. Set **Approvals: auto** and give a bot some minutes of work with files, such as "Write five recipes into the folder
   recipes, one file each, and then a file that lists them."
2. When the first two files are there, close Relay. Start it again and press nothing.
3. Within a moment the chat shows **Continued** and the bot writes what is missing. With a model on this computer it
   first waits, up to ten minutes, until the model is loaded; that needs **Load the last local model when Relay AI
   starts** in Settings > Local models > Installed.
4. The files that were there before are not written again without a reason.
5. Give it another task, press **Stop**, close Relay and start it again. The stopped task stays stopped.
6. Switch off **Let chats go on after Relay was closed** in Settings > Agent > Advanced settings and repeat steps 1 and
   2. The chat waits for **Continue**.

A chat also waits for you when it was cut off more than a day ago, when Relay stopped unexpectedly for the second time
in the same task, when a command was running at the moment Relay died (nobody knows what it did), when a message you
wrote was not delivered, and while work without you is paused.

## A connection that drops

Tried with simulated servers. With a real network and a real sleep your run is the first.

1. While a bot works on a model of the network or the cloud, switch the network off for a minute.
2. The chat says **Waiting for the model connection** with the reason. When the network is back, the bot goes on where
   it was, and nothing that was done is done again.
3. Let the computer sleep during a task and wake it up. The bot goes on.
4. During such a wait press **Stop**. The task ends at once.
5. With the network off, send the first message of a new chat. It says within half a minute that the model cannot be
   reached; it does not wait for ten minutes.

## A local model that stops

Tried with simulated servers, and once with a small real model (Qwen3 4B): its server was ended in the middle of an
answer, Relay loaded the model again and the answer was finished.

1. Let a bot work on a model on this computer. In the Task Manager end `llama-server.exe`.
2. The chat says that the model stopped and is loaded again, and the bot goes on.
3. End it a second time within half an hour. It is not loaded again, and the chat offers **Continue**. **Load** in
   Settings > Local models works while the chat waits, also for another model.

## The page of agents

Tried in the app.

1. Choose **Agents** on the left. Each row has the bot's model, what it may do, what it is doing now and **Settings**;
   **New agent** is at the top.
2. The name of the agent in the header opens a menu that chooses an agent. **Manage agents** there leads to the page.
3. Make the window narrow. The headings Agents and Tasks stay clear of the button that opens the chat list.

## A local model that is loading, and one that cannot run

Tried in the app; the unknown model type with a real file of 95 billion parameters.

1. With **Load the last local model when Relay AI starts** switched on, start Relay. A new chat says **Your local
   model is loading** with its name, and the message box is ready when the model is.
2. In Get models choose a GGUF file made for another program. **Review download** says that the installed llama.cpp does
   not know its model type before anything is downloaded. Report the model's name if it says so about a model that does
   run.

## Longer work

1. Settings > Agent > Advanced settings: in a new installation one run may take 7,200 seconds. An installation where
   the Agent settings were saved before keeps its value, and **Restore recommended limits** sets the new ones.
2. Give a bot work for more than fifteen minutes. It is not stopped after a quarter of an hour.

## Requirements in time

Tried with a real model (gpt-oss 20B) on two small tasks. In most runs the bot wrote the requirements down before it
changed anything, so the reminder stayed silent, and that is right. The reminder is part of what the bot reads; you do
not see it in the chat.

1. Ask for several files with exact names in an exact folder.
2. **Run details** of the finished task lists the requirements with these names and the folder.

## A bot that wrote nothing

Seen and tried with a small real model (Qwen3 4B). You cannot order a bot to fail, so report it when you see it: a task
in which no file could be written ends as **Review needed** with "No file was written" and the names of the files, and
not as a finished task.

## What this guide leaves out

A company network that refuses a request with a web page is said to be that and not a wrong key; you can see it only on
such a network. The download of llama.cpp has no limit of half an hour any more. Automated tests cover these.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. For a chat that
should have gone on, or a model that should have been loaded again, add the last lines with
`chat.continued_after_restart` or `local_model` from `logs\spark-chat.log` in Relay's profile folder, which is
`%APPDATA%\spark-chat` on Windows. Keep API keys and unrelated private data out of the report.
