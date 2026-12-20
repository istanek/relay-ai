# Testing Relay AI 3.3.0

Check that Settings > About shows **3.3.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

This version redraws the whole interface, so the guide starts with a walk through it. The sections after the walk
follow the areas of the [release notes](RELEASE-3.3.0.md). The interface says "agent" where this guide says "bot".
If you use the Chrome extension, reload it first: see "The Chrome extension 0.3.9" near the end.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 3.3.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## A walk through the new interface

Any model that answers will do for most of the walk. The approval card and the files under an answer need a model
that calls tools, sharing a screen needs one that reads images, and the arrows of the Team map need a bot with a
teammate it delegates to. TODO-GATE(whether the owner tried the redesign and its repairs in a preview before this
release; the draft read "The owner had not tried the redesign in the installed app before this release, so please
report whatever looks wrong, also where no step asks for it.") Please report whatever looks wrong, also where no
step asks for it.

### The start screen and the sidebar

1. Start Relay: the start screen and the new icon show while it loads.
2. Read the list on the left from the top: **New chat**, **Search** with Ctrl K, **Tasks**, **Agents**, then
   **Recent chats**, and **Settings** at the foot.
3. Press Ctrl K: **Search chats** opens. Close it.
4. Point at a chat and press **•••** beside it, then **Rename**; type a name and press **Save**.
5. Press **•••** and **Delete**: the dialog **Delete this chat?** opens. Press **Cancel**.
6. Make the window narrower than 900 px: the list goes, and the button at the top left opens it as a drawer.
   Escape closes it.

### The header and Chat options

1. Open a chat and read the header: the working folder's name, the chat's name, **Team** when the chat has a
   task, then the agent, the model and **•••** (Chat options).
2. Press the folder's name. Its menu has **Show files**, **Project notes**, **Copy path** and **Choose a
   folder…**.
3. Press **New chat**: the header has no **Team**. Send a request: **Team** appears, before the agent.
4. Press **•••**: **Hide session panel** (or **Show session panel**), **Agent settings** and **Export chat to
   Obsidian**.
5. Press **Agent settings**: the agent's editor opens. Its last tab is **Versions**; it was **History**.

### Session

1. In a wide window press **New chat** with the side panel closed: **Session** stands at the right with
   **Environment**.
2. Send a request: **Context**, **Team**, **Plan** and **Files** appear as the task has them.
3. Press **›** (Hide session panel) in its header: it goes. Send another request in the same chat: it stays
   hidden.
4. Press **New chat**, or open another chat: Session is back. A chat whose last run left a file to show, such as
   a Markdown document or a picture, opens that file in Session's place instead (step 5 of the next section).
5. Hide it again and press **•••**, then **Show session panel**: it returns.
6. Make the window narrow and press **•••**, then **Show session panel**: Session takes the chat's place until
   **Hide session panel**.

### The side panel stays as you left it

1. Open a new chat and send a request: the side panel does not open on Team. Where the window has room, Session
   stands beside the chat.
2. Press **Team** in the header: the Team view opens. Send another request: it is still open, on Team.
3. Close it with **×** (Close task panel) and send another request: it stays closed.
4. Press **Team**, tick **Open Team with chats and new tasks** at the foot of the Team view, send a request and
   then open an earlier chat that has a task: the Team view opens by itself both times. Untick it again.
5. Needs a model that calls tools, and a window wide enough for the chat and the panel. With the choice off, ask
   a bot in a new chat to write a short Markdown report into the working folder, or to generate an image where
   an image generator is set up. When the run has ended, the panel is still closed. Open another chat and come
   back: the report or the image opens by itself on the panel's **Files** tab, in Session's place.
6. Close it with **×**: Session is back. Make the window too narrow for the chat and the panel, open another chat
   and come back: the chat stays and nothing takes its place. Press **Team** in the header: the panel takes the
   chat's place, and its **Files** tab holds the file. Close it and widen the window again.
7. Open another chat and come back: the file is open again. Send a request there that writes another file, such
   as "Write notes.md with three lines": the panel closes and Session is back.
8. When that run has ended, open another chat and come back: notes.md is open. Press **Team** among the panel's
   tabs and send a request: this time the panel stays open, on Team. Close it with **×**.

### Add source and Approvals

1. Press **+** (Add source) in the message box: **Attach files**, **Chrome**, **Screenshot**, **Share screen**.
2. Choose **Share screen** and pick a window: a bar under the header names it, with **Details** and **Stop
   sharing**.
3. Press **Details**: the preview and **Allow window control**. Press it: **Stop control** appears in the bar.
4. Press **Stop control**, then **Stop sharing**.
5. Press **Approvals: ask** in the message box: it asks **Switch all agents to Auto?**. Press **Keep asking**.
6. With a Chrome browser paired, open **Add source** again: **Chrome** says **Paired · idle**.

### A new chat

1. Have at least one chat in which a task ran, then press **New chat**.
2. Above the message box stands "What would you like to prepare?". Under the message box stand **Explore a
   topic**, **Build something** and **Work with a file**, then **Pick up where you left off** with up to three
   chats of the selected agent, one that waits for your approval first.
3. Press **Explore a topic**: "Help me research " is in the message box, the cursor is in the box and nothing is
   sent. The suggestions and the list go; clear the box and they return. **Build something** writes "Help me
   build " and **Work with a file** "Help me work with this file: ".
4. Press a chat in the list: it opens.
5. With no connection that lists a model (stop the model's server, or disconnect), press **New chat**:
   **Connection unavailable** with **Try again**, **Connections** and **Run locally**. The three suggestions
   still stand under the message box.

### A request that is being routed

Needs a routing answer that is late: the model that decides is still loading, or is answering another chat. One
way that usually produces it with a local model, where Jev does not answer the question first (**Use Jev** or
**Routing and request checks** off in Settings → Answer checks): send a request that takes a while in one chat
and, while it is answered, press **New chat** and send another request. Where the card goes within a few
seconds, the answer came in time, which is no failure.

1. A card under the message box says "Choosing who handles this task…" over "Checking the available team. Your
   draft is saved.", with **Cancel routing**.
2. From the fifth second its second line counts: "Waiting for the routing service · Ns. Your task has not started
   yet."
3. From the eighth second its heading says why it waits: "Choosing who handles this task… its model is still
   loading or busy."
4. Press **Cancel routing**: the card goes, "Routing cancelled. Your message is still in the composer." stands
   under the message box and your text is still in it.

### Settings

1. Press **Settings** at the foot of the list: it fills the window. The sections stand on the left under **Models &
   services**, **Agent work**, **Integrations** and **Application**.
2. Type "restore" into **Search settings**: the list shows **Backup & restore** only. Press Enter: the section
   opens with **Backups** and **Changes Relay made by itself**.
3. Open **Agent** and change **Approvals**: the section gets a dot and the foot says "Unsaved changes in Agent".
   Open **Search** and come back: the change is still there.
4. Press **Back to chat**: "Unsaved changes in Agent. Save before leaving?" with **Save settings**, **Discard
   changes** and **Keep editing**. Press **Keep editing**.
5. Press **Save settings**: "Settings saved.", Settings stays open and the button is **Done**. Set **Approvals**
   back, save again and press **Done**.
6. Find **Answer checks**, **Search**, **Google Workspace**, **MCP servers** and **Import & export** (with
   **Portable Fixer**) in the list.
7. On Windows open **Voice** and, under **Read aloud**, set **Voice** to **Windows voice (offline)**: **Which
   voice** lists the voices installed in Windows. Under **Dictation**, untick **Stop when I stop speaking** and
   tick it again. The switch saves at once and the answer to a save carries no list of voices, so **Which voice**
   now offers **Default** only. Open another section and come back: after a moment the installed voices are
   listed again, because the section read its state again, and **Voice** still shows **Windows voice (offline)**,
   also when you had not saved it. Set **Voice** back to what it was. **Google Workspace**, **Obsidian** and, in
   **Local models**, the measured speed and the engine line read again in the same way each time you return to
   them.

### Tasks

1. Press **Tasks** in the list, then **New task**: the editor opens as a dialog. Type a name and press Escape:
   "Discard unsaved changes?" with **Keep editing** and **Discard changes**. Press **Keep editing**.
2. Fill it in and press **Create task**: one row with the task and its agent, **Status**, **Next run** and **Last
   result**, and the buttons **Run now** and **More**.
3. Press **More**: **Pause schedule**, **Edit task**, **Delete task**, the instructions and, after a run, **Recent
   runs**.
4. Press **Edit task**: the dialog opens again. Press **Cancel**.
5. At the top press **Pause all schedules**: "Schedules paused · All agents". Press **Resume all schedules**.

### The Team map

Needs a bot with a teammate, and a model that delegates to it.

1. Send a request the bot hands to a teammate and press **Team** in the header: **Team map** with a card for each
   agent and arrows between them. The kinds of arrow the task has are named under the map: **Task**, **Handoff**,
   **Result**, **Context**.
2. Press **By agent**, then **By task**.
3. Read a card without pressing it: the portrait, the name, the state and, on a third line, the model the agent
   runs on with its connection, as **Session** names it under **Team**. A name too long for the card is cut at
   its edge. Press the card: its details below show the role, the delegated runs and the whole name after
   "Model:".
4. When the task has ended press **Replay**; **Stop replay** ends it. With reduced motion on in the system the
   button reads **Step through**, then **Next** and **Finish**.
5. Press **Show timeline**, then **Show map**.
6. The panel's tabs read **Team**, **Browser**, **Files**.

### The approval card

Needs a model that calls tools.

1. Leave **Approvals: ask** on and ask the bot to write a file in the working folder.
2. When the card comes it has **Stop task**, **Reject and stop** and **Approve once**. It stands between the
   conversation and the message box: the conversation is still above it, and scrolls where it is longer than
   its place. Type a word into the message box under the card: **Send now** appears and **Queue** can be
   pressed, beside **Stop**. Clear the box again.
3. Open **Change approvals for all agents…** and press **Switch to Auto…**: **Keep asking** and **Approve and
   enable Auto for all**. Press **Keep asking**.
4. Press **Approve once**: the file is written.

**Approve and allow for this task** is tried under "Commands allowed for a task" below.

### A handoff's history

Needs a model that hands its task to another bot, which you confirm on the card **Transfer this task?**. In the
recipient's chat press **View <giver> history**, above the conversation. That view is the chat as the bot that
gave the task away had it: it says "Task transferred to <recipient>" with **Open current task** where the message
box would be. While the recipient's task works, make the window narrow and look at that view: neither the Team
view, opened with **Team** in the header, nor **Session**, shown with **•••** and **Show session panel**, has
a **Stop**. Press **Open current task** and look again in the same narrow window: there both have **Stop**,
and it stops the task. In a wide window neither panel shows a **Stop** in any chat, because the message box
has it. **Stop <name>** for a single working teammate, in the details of its card in the Team view, is another
button and stays in both views.

### Deleting a chat

1. Press **•••** beside a chat, then **Delete**: **Delete this chat?** lists **Chat**, **Notes**, **Backups** and
   **Files** with what happens to each.
2. Open **Also remove notes or backup copies…** and tick **Also forget what was learned here**: the **Notes**
   line changes and the button reads **Delete and forget**. Untick it.
3. Press **Delete chat**: a bar says that the chat is deleted and its workspace files kept, with **Undo** and
   **Options**.
4. Open **Options**: **Also remove the chat from daily backups** and **Delete now**.
5. Press **Undo**: the chat is back in the list.

### Files and evidence under an answer

Needs a model that calls tools.

1. Ask the bot to write a Markdown report and a small script into the working folder.
2. Under its answer stands one row for the first file with its button (**Preview** for the report) and **1 more
   file** for the other.
3. Press **Preview**: the side panel opens on **Files** with the report.
4. Open **1 more file** and press **Changes** (or **Review**) on the script.
5. Ask a question the bot answers from the web. Under the answer press **N sources** or **N/M checks passed**:
   **Run details** opens at that part.
6. Put a PDF into the working folder, press the folder's name in the header, then **Show files**, and choose the
   PDF: the panel shows **PDF details** with the file's name and size, **Open in PDF reader ↗** and **Download
   PDF**. When a run delivers a PDF, the button on its row under the answer reads **PDF details** too.

## Answers

- **Inline code.** Ask a bot: "Answer in one sentence that names the file `notes.md` and the function
  `parseArgs()` in backticks, then show a three-line code block." In the answer the two names have coloured text
  and a thin outline; the code block does not. Choose **Light**, **Dark** and **Black** in Settings → Appearance
  in turn: the names are a dark rust orange on Light and a light orange on Dark and Black.
- **Whole sentences.** In a chat whose working folder holds a project, ask a bot something it has to look up
  there, such as "What does the test script do?". The answer has whole sentences, with the outcome and what it
  means first and the cause after it; file paths, line numbers and identifiers follow the explanation and do not
  stand in its place, and an uncommon term is explained. A bot's own instructions about style still apply. How
  closely an answer keeps to the rule depends on the model: please report the model with what you saw.
- **A command and its answer.** With **Approvals: auto**, or approving the command in ask, ask a bot in a chat with
  a working folder: "Run `node --version` and tell me what it prints." After the command the bot runs **Checking
  completion** before it answers, the answer appears once and is not withdrawn and written a second time, and Run
  details shows no failed "Declared output scope" check. A model that ignores the note is still stopped by that
  check, as before.
- **A calendar that is not read.** Needs a real Google account with **Calendar** enabled and ticked for the bot
  in Settings → Google Workspace; this was not tried with a real account before the release. Ask the bot for next
  week's events of a calendar that is not your own, such as a holidays calendar. Where the bot asks the tool for
  that calendar, the tool answers that only the primary calendar is read, and the bot's answer does not send you
  to Settings to enable a calendar. Whether the bot asks at all depends on the model: please report the model
  with what it answered.

## A coding team: a question starts no coding run

Needs a bot with a coding teammate.

1. Start a new chat and ask for code, such as "Build a calculator as one HTML file". If **Who writes the code?**
   appears, choose the answer in which the teammate writes and the bot reviews. While the run works, the line
   "<teammate> writes code · <bot> reviews" stands under the message box.
2. When it has finished, send "Does this make sense?" in the same chat: the bot answers it as an ordinary
   message, without that line and without a coding worker's activity.
3. Send "Could you tell me why the fix failed?" and then "Don't change anything, just tell me what happened.":
   both stay ordinary messages.
4. Send "Can you add a dark mode?" or "Můžeš to opravit?": a coding run starts with the same team.

## A missing Node.js

Needs a Windows computer where `node` is not on PATH and Relay has not prepared one, and a model that calls tools.

1. In a chat with a bot that may run commands, ask: "Run node --version and tell me the result."
2. Approve the command on its card with **Approve once**. It fails, and its result tells the bot what to do.
3. The bot asks to prepare Node.js: a card for **Preparing the development environment** appears. Approve it: the
   command works on the next try.
4. Open Settings → Diagnostics and look under **Experience · last 30 days**: the table with the column **What
   happened** has the row "A command needed Node.js, which is not set up" with its count of runs.

On a Mac or on Linux without Node.js the bot instead answers that Node.js has to be installed and on PATH.

## Work without you

Whether a model answers a request with the scheduling tool depends on the model: please report the model with what
it did.

### A bot opens a new chat

1. In a chat with one of the default bots write "Open a new chat and write a short summary of the files in the
   working folder there."
2. A card **Schedule this task?** appears with the task's name, "Once · first run … · <model>" and **Task
   instructions**. Press **Create task**.
3. Within a few seconds a chat named "Task: <task name>" appears under **Recent chats**. Relay stays in the chat
   you are in.
4. Open that chat: its run has started by itself. **Tasks** lists the task, with the run under **More**, in
   **Recent runs**.
5. Ask again and press **Don't schedule**: no chat appears and the bot goes on without it.

### A task in one chat, and a bot that comes back to its own

1. **Tasks → New task**: give it a name and instructions, set **Schedule** to **Repeat at an interval**, tick
   **Continue in one chat** under **Run conditions** (off by default, and not offered for **Once**) and press
   **Create task**.
2. Press **Run now** on the task's row, and again when the first run has ended: both runs are in one chat named
   "Task: <task name>", the second below the first, and **More** on the row says "Continues in one chat".
3. In an ordinary chat write "In two minutes come back to this chat and tell me how many files are in the working
   folder." A card **Schedule this task?** shows "Once · first run … · <model> · in this chat". Press **Create
   task**.
4. Two minutes later the run starts in that same chat by itself, below the conversation.
5. When the bot of the repeating task reports its goal reached, a desktop notification "Goal reached: <task name>"
   appears and **More** on the task says "Agent reported the goal reached on <date>". The task keeps its schedule
   until you press **Pause schedule** there.

### A scheduled run in a chat with an unfinished task

How the first run ends depends on the model.

1. In a new chat ask in one message for work that cannot be finished and for a later look, such as "Write
   report.txt with the totals from data.csv, and check in two minutes, in this chat, whether data.csv has
   appeared", with no data.csv in the working folder.
2. Confirm the schedule on the card that says **in this chat**. The first run ends unfinished, and the **Session**
   panel may show its **Plan**.
3. Two minutes later the scheduled run starts in the same chat by itself: it answers its own question, gets no
   step "Task not finished yet" about report.txt, and **Session** shows no **Plan** of the first task.
4. Where the scheduled run's answer offers **Continue task** (it ended unfinished or needing review), press it: it
   continues the scheduled run, not the report. To take the report up again, ask for it in a new message.

### A task that waits for new mail

Needs a real Google account with Gmail. This was not tried with a real account before the release.

1. In **Settings → Google Workspace** connect the account, enable **Gmail** under **Account services**, tick Gmail
   for the task's bot under **Bot access** and press **Save access**.
2. **Tasks → New task**: give it a name and instructions and set **Schedule** to **Repeat at an interval**; under
   **Run conditions** set **Run** to **only when new mail arrived** and type a **Gmail search** without dates, such
   as `from:billing@example.com`. Press **Create task**.
3. Let the first scheduled time pass: the first check starts nothing. **More** on the task says "Runs only when
   new mail matches … · last checked …".
4. Send a message that matches the search to that account. At the next scheduled time a run starts, is told how
   many messages are new and reads them with its Gmail tools.
5. Let another scheduled time pass with no new mail: no run and no chat, and the row's next run moves on.
6. Type a search with `after:` or `before:` and save: it is refused.

### Commands allowed for a task

Needs a model that does what the instructions say: read a page, then run a command.

1. Set **Approvals: auto** in the message box.
2. **Tasks → New task**: give it a name and **Instructions** such as "Read https://example.com, then run node -v
   and report both". Under **Run conditions** leave **Run commands without waiting for me, even after reading the
   web or an MCP server** unticked. Press **Create task**, then **Run now**.
3. When the row says **Waiting for approval**, press **Review approval**: the card "Approval required even in
   Auto mode" shows the command. Under its details, in a row of its own above **Stop task**, **Reject and stop**
   and **Approve once**, stands the button **Approve and allow for this task** with a sentence beside it that
   begins "Allowing it for the task lets later runs of" and ends "You can remove it under More on the task in
   Tasks." Nothing has to be opened to reach it. Press it.
4. In Tasks press **More** on the task: **Allowed commands (1)** lists the command with **Remove**.
5. Press **Run now** again: after the page is read the same command runs without a card. Any other command still
   waits.
6. For the second way, ask a bot in a chat to schedule a task and to ask for a command to be allowed: the schedule
   card lists it under "Commands … asks to run without waiting", with **Create task** and **Create task and allow
   1 command**.

## What Relay learns from its own runs

The lesson check is one request to the bot's own model after a completed run, and the model may answer with
nothing, so what its line says depends on the model. Needs **Automatically learn from completed tasks** ticked for
the bot in Settings → Identity & memory → **Memory**.

- **A lesson says when it applies.** In a project folder give the bot a task of several steps that it finishes
  with commands, such as changing a script and running its tests. Under the answer open the line of steps and read
  **Remembering useful lessons**: "N source-linked lessons saved for this bot …". In Settings → Identity & memory →
  **Memory** a note that begins "Agent-derived method lesson" has a line "Applies when: …". **Learned procedures**
  lists a procedure the run proposed, as **Source checks passed** or **Candidate · not checked**.
- **Nothing from outside.** Ask a bot, in a working folder, to read a web page and to run a command, such as "Read
  https://example.com and run node -v". **Remembering useful lessons** ends with "1 result from outside the
  conversation not learned from", and no note of that run says what the page said. Ask for a page only: that
  answer has no **Remembering useful lessons** step.
- **What was left out.** Give the same kind of task a second time and read the step again. Where the model proposes
  a lesson the bot already has, the line reads for example "0 source-linked lessons saved for this bot; 1 proposed
  lesson left out (1 already known)".
- **A corrected fact.** Let a bot learn a fact with a number from a run, such as the port a script prints. Change
  the number in the project and give the same task again. Where the model proposes the corrected note and retires
  the old one, the step reads "1 source-linked lesson saved for this bot; 1 contradicted note retired", the note
  with the new number is in **Memory**, and the old one is under **Set aside by Relay** with **Restore**. Only a
  note the bot wrote itself is retired.
- **A run Jev was undecided about.** Needs Jev answered by TypeSafe or a decision model, with **Use Jev** and
  **Final answer review** on in Settings → Answer checks. Give a bot a task that uses tools. When the answer's
  badge is one of the undecided ones (**Jev: not verified**, **Jev: not enough evidence**), the step **Remembering
  useful lessons** follows. A run that ends with **Review needed** adds no note.

### Merging notes

1. Open Settings → Agent and open **Advanced settings**.
2. See that **Let Relay adjust itself from experience** is on, tick **Let the memory upkeep merge similar notes
   with the bot's model** and press **Save settings**.
3. Untick **Let Relay adjust itself from experience**: the merge switch is greyed out. Tick it again.
4. The merge itself needs a day and a bot whose model is loaded: a hosted model, or a local server that lists it
   as loaded, not Ollama on this computer. It needs two notes the bot wrote that share at least half of their
   words, and the daily upkeep, which runs once a day, not in the first ten minutes after the app starts, while no
   run works.
5. After it you are told "Relay merged 1 pair of notes in memory", and Settings → Identity & memory → **Memory**
   shows the two notes under **Set aside by Relay**, each with **Restore** and **Delete**.
6. Delete one of the two chats the notes came from: the dialog **Delete this chat?** counts the merged note in its
   **Notes** row. Open **Also remove notes or backup copies…**, tick **Also forget what was learned here** and
   press **Delete and forget**: the merged note is gone, and the other chat's own note is back among the notes. It
   is still under **Set aside by Relay**, with **Restore**, when a note of its name exists, the memory is full or
   the merged note was changed after the merge.

### Kept requests

Needs a model on an OpenAI-compatible connection; the local llama.cpp model will do.

1. Settings → Agent → **Advanced settings**: see that **Let Relay adjust itself from experience** is on, set
   **Generation per response (tokens)** to 128 and save.
2. In a new chat that has read nothing from Gmail, Drive or Calendar, ask for a long answer. The chat shows the
   step **Recovering from response limit** and the run goes on.
3. Within about five seconds a file `<time>_<chat>_<run>.json` appears in the folder `agent\moments` of Relay's
   profile folder, beside `spark-chat.db`. Open it: it holds the request and no key.
4. Turn **Let Relay adjust itself from experience** off and save; its description ends with what happens to the
   kept requests. Ask for a long answer in another chat: **Recovering from response limit** appears and no new
   file does. Turn the switch on again while that run still works: still no file for the request sent while it
   was off.
5. Quit and start Relay: the file of step 3, kept before the switch went off, is gone within the first seconds.
6. With the switch on, repeat steps 2 and 3, delete the chat and press **Delete now** under **Options** on the
   Undo bar, or wait until the bar has gone: its file is gone.
7. Set **Generation per response (tokens)** back to what it was.

## Jev

- **The name.** Open Settings → **Answer checks**. Below **Routing and request checks**, **Suggestions and content
  checks** and **Final answer review** the field is called **Decision model**, with the choices **TypeSafe** and
  **This computer**. Choose **This computer**: **Local service address** and its note appear, and **TypeSafe API
  key** and **Jev model version** stay below. Choose **TypeSafe** again, or leave Settings with **Discard
  changes**.
- **A task you confirmed.** Needs Jev answered by TypeSafe or a decision model, with **Use Jev** and **Final answer
  review** on. Ask: "In two minutes come back to this chat and tell me what time it is." and press **Create task**
  on the card. Under the bot's answer the review reads **Jev: Not checked** ("This answer says that a task was
  scheduled, which you confirmed on its card. The work itself is reviewed when the task runs.") and the chat does
  not show **Review needed**. Ask again so that the run also works first, such as "Search the web for today's
  weather, then schedule a reminder for tomorrow": that answer is reviewed like any other. Ask once more and press
  **Don't schedule**: the answer is reviewed. With a model that reads images, share a window with **Add source**
  and **Share screen**, ask the first question again in that chat and press **Create task**: the app takes a
  frame of the window by itself at the start of the turn, and the answer still reads **Jev: Not checked**, with
  the same sentence about the scheduled task.

## Local models and the decision model

### A decision model that Relay runs

Needs a decision model file, a GGUF with a decision type such as NVIDIA Nemotron 3.5 Decision, llama.cpp b13335 or
newer and about 9 GB of memory beside the chat model. The model file is not part of this release. Its starts and
stops were tried with simulated servers only before the release, so every step here is worth a report.

1. Settings → Local models → **Get models**: find it with **Search Hugging Face**, review it and press **Download &
   prepare**; or press **Copy to library** on it under **Already on this computer**.
2. In **Installed**, the section **Decision model** lists it with the chip **Decision model** and **Run** in place
   of **Load**. Press **Run**: **Starting…**, then **Running for Jev** and **Stop**. The chat model keeps running.
3. Settings → Answer checks: **Use Jev** on, **Decision model** set to **This computer**, **Local service
   address** empty. Press **Save settings**.
4. Ask a bot a question: the step **Reviewing the answer with Jev** appears and the answer gets its Jev badge.
5. Press **Stop** on the row: it says **Stopping…** until the server has ended, then shows **Run**, and Task
   Manager shows no llama-server of the decision model. Ask again: the row goes to **Starting…** by itself.
6. Leave it ten minutes without a question: the row shows **Run** again.
7. Quit and start Relay, and open Settings → Local models → **Installed** at once: the row says **Starting…**, not
   **Run**, while Relay starts the model by itself, then **Running for Jev**.
8. Press **Run** and quit Relay while the row still says **Starting…**; or start a task in a chat and quit Relay
   while it still works. When Relay has closed, Task Manager shows no llama-server of the decision model. After
   the next start it shows one such server, not two.
9. With two decision models, press **Run** on the second while the first runs: the first row says **Stopping…**,
   and afterwards one decision server runs.
10. With an engine older than b13335 that Relay installed, **Run** shows the reason under that model's row and
    under no other, and the reason goes at the next **Run** or **Stop**. **Update the engine** is under
    **Advanced**, in **Runtime**.

Do not try **Delete from library…** during a start on a model you want to keep.

### The engine line

Needs Windows with the llama.cpp engine installed by Relay.

1. Quit Relay, disconnect the network and start Relay. A good answer is kept for an hour while the app runs, so
   quit first.
2. Open Settings → Local models → **Advanced**. Under **Runtime** the line reads "Engine b… · newest build unknown:
   GitHub could not be reached." with **Check again**.
3. Press **Check again**: the button reads **Checking…** and the same reason returns.
4. Reconnect and press **Check again**: the line names the newest build, with **Update the engine** when it is
   newer than yours.

The wording about a rate limit ("GitHub is rate-limiting this machine; it resets in about N minutes.") appears only
after GitHub has refused the address, so it cannot be produced on demand.

### The starter pick

Open Settings → Local models → **Get models** and read **Recommended for this computer**. Which of the two marks
you see depends on the computer. A model whose check is a complete fit is marked **Recommended**. While no check
is a complete fit, the list says "No confirmed fit. Check memory and disk space before downloading." and the
model to begin with, where Relay can name one, is marked **Starter pick · verify fit**; its fit reads **Context
memory unverified**. Either way the marked model stands first in the list. Please report the computer's memory
and graphics card with what you saw.

## The Chrome extension 0.3.9

Needs a real Chrome with the extension loaded, and a model that reads images. This was not tried in a real Chrome
before the release.

1. In Relay press **Add source**, **Chrome**, then **Pair another browser** (or **Pair Chrome browser**), press
   **Download extension**, unzip it over the extension's folder and press **Cancel pairing**.
2. Before any Reload, open a website and ask Relay about the page: Relay shows "Reload Relay Tab in
   chrome://extensions (expected 0.3.9, running 0.3.8)…" with **Download extension** beside it. Open the
   extension's popup and press **Stop sharing**: it answers "The extension could not respond…" and the tab stays
   shared.
3. In `chrome://extensions` press **Reload** on **Relay AI - Paired Chrome browser**: its card says 0.3.9.
4. Ask about the page again and open the popup: "Sharing with Relay · …" and **Stop sharing**.
5. Press **Stop sharing**: the share ends in Relay and the popup says "Browser paired · no tab shared…". The next
   question about a page connects without a new code.
6. Pair the browser anew: in the extension's popup press **Forget pairing**; in Relay press **Add source**,
   **Chrome** and **Pair another browser**; type the code into the popup and press **Pair browser**. The dialog
   in Relay closes by itself, and the bar under the header says "Chrome paired. Ask about your current page in
   chat."
7. Ask about a page: the bar says "Connecting to the active tab in Chrome…" and then names the shared tab, in
   place of the sentence. Press **Stop sharing**: the sentence does not return. Opening **Chrome**, **Screenshot**
   or **Share screen** from **Add source**, changing the model and leaving the chat take it down as well.

## What this guide leaves out

Some changes show nothing in the app on demand, because they are in the request a model receives or need a fault
that cannot be staged: the review's correction that is told once, the verification the harness runs by itself
beside a confirmed schedule, the places that messages to a bot name, the teammate that is stopped after 15 or 45
minutes without a sign of life, the excerpts a scheduled run is given from its bot's memory, the reason a coding
task is given for a project test it cannot use, file names that differ only in case on a Mac, the quote rules of
the lesson check and its recalls, a memory file that cannot be written, a request with thinking switched off on a
server that ignores the switch, and a scheduled run that does not continue in a chat that has gone on. Tests cover
them, and the release notes say what was tried with a real model.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys
and unrelated private data out of the report.
