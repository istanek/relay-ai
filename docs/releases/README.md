# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. For how the application works
now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased

The source is ahead of 3.2.0 by the changes below. A change made after a release is listed here until the next one.

- **A review's correction is told once.** When Jev's review of an answer finds a concrete problem, the bot is told
  what to reconcile and writes a complete replacement. That instruction reached the model twice in one request: on
  the answer it withdrew and again in the note of the next request. It is told once now, by the note, which also
  keeps to the room the model's window has.
- **A question no longer starts a coding run.** In a chat with a coding team, a message with a word such as "fix",
  "change", "make" or "opravit" anywhere in it started a coding run, with its contract and verification, so "Does
  this make sense?" and "Could you tell me why the fix failed?" did. A sentence now has to ask for the work: "Add a
  dark mode", "Can you fix the header?", "Můžeš to opravit?". A question that is not such a request, and a word that
  only names a thing or is denied ("the fix failed", "don't change anything"), leave the message an ordinary one.
- **Answers are written for a person.** A bot's report of what it found could read like a row of identifiers and
  file references. The app now asks every bot to answer in whole sentences, with the outcome and what it means
  first and the cause after it, to explain an uncommon term, and to give file paths, line numbers and names after
  the explanation, not in place of it. It is one sentence of the text every model reads, so a bot's own instructions
  and your profile still apply. How well a given model keeps to it has not been measured.
- **A bot can open a new chat.** A bot asked to make a new chat said it could not: the only tool that opens one,
  the one that schedules a task, joined a chat only when it spoke of later or recurring work. It now also joins
  when a chat asks for a new chat, and a task can start "now". You confirm it on the schedule's card, and within
  seconds a chat named after the task opens and starts its work by itself, as a scheduled run under the rules of
  work without you.
- **A task can continue in one chat, and a bot can come back to its own.** Every run of a task opened a chat of its
  own, so a standing goal started from its instructions each time. A repeating task now has **Continue in one chat**
  in its editor: each run works in the task's one chat, with its earlier runs above it, as a task of its own. A bot
  asked to look again later schedules a task for its own chat; you confirm it on a card that says **in this chat**,
  and the run starts there by itself. A time from now ("in two hours", "za dvě minuty") or a named day now brings the
  scheduling tool into a chat, as "tomorrow" and "every morning" did. A scheduled run now counts what earlier runs in its chat read: after a web
  page, search results or an MCP result there, its commands and installs wait for your approval. When the bot of a
  task that continues in one chat finds its goal reached, it tells you with a notification and a line on the task's
  card; the task runs on until you pause it.
- **A task can run only when new mail arrived.** A repeating task's condition can now be a Gmail search, beside a
  folder and a web page. At each scheduled time the app asks Gmail which messages match and arrived since the last
  check, in the accounts the task's bot may read mail of. It reads their identifiers only. When none is new the
  run is skipped; when some are, the run is told how many and reads the mail itself. It is the first time the app
  asks Gmail outside a run of a bot (owner's sign-off, 2026-12-18).
- **A bot that runs a command writes its answer once.** A command a bot ran without saying which files it delivers
  left that open, and the app found out only when the bot answered: the answer was withdrawn, the bot declared the
  files and wrote the same answer again. The command's result now tells the bot at once, so it declares them before
  it answers, and the results of the tools it uses next remind it until it has. The check that holds an answer is
  unchanged: a bot that does not follow the note is stopped as before.
- **A teammate that stands still is stopped.** A delegated teammate whose run gave no sign of life held its whole
  batch until you stopped it by hand. The app now stops it by itself, after 15 minutes of silence between steps or 45
  minutes inside one step, and the bot that gave it the task reads that the task is not done and can do it itself or
  give it to another teammate. A teammate that waits for your approval, for its turn in the folder, for a busy model
  or for teammates of its own is not stopped, and neither is one that is slow but still working.
- **A scheduled run is not handed what a web page could have written into its bot's memory.** Every run is given
  short excerpts of the bot's two most relevant earlier runs. An excerpt of a run that had read a web page, search
  results or an MCP result can repeat what was written there, and it reached a scheduled run with nothing marking
  it. A scheduled run, and a helper working for one, is now given excerpts only of runs that could not repeat
  outside text, so its memory gives it no reason to wait for you; notes and learned procedures are given as always.
  One case waits: a task or a follow-up that runs in a chat where an earlier run was given such an excerpt, since
  that chat already holds what the run answered from it. Its commands and installs wait for your approval, unless
  **Run commands without waiting for me** is on for the task. Chats you start yourself are not affected.
- **A coding task is told what a project test needs.** In a task for a coding team, a requirement about how a
  program behaves (not a web page) can only be proven by the project's own test script. When the bot named that
  test and the project had none it could run, it was told only that none was available, could do nothing about it,
  and the task ended for your review. It is now told why: the project has no test script, or its dependencies are
  not installed, or Node.js is not set up, and that the test can be used once that is fixed, which it can ask its
  coding teammate to do. A project without a `package.json`, such as a Python project, still has no such test.
- **A missing Node.js or Python says what to do.** On a computer without Node.js or Python, a command that needed
  one failed with the shell's own "not recognized", and a verification said only that it was unavailable. The
  command's result and the verification's notes now say how to get it: an agent that can prepare it does so with
  your approval, and one that cannot, such as a coding teammate, tells you that it has to be prepared first. The
  app still looks only in its own installation and on PATH, and does not lend commands the Node it runs on.
  **Settings → Diagnostics → Experience** counts the runs in which this happened.
- **Teammates never write one file at the same time, however its name is spelled.** A teammate that writes files
  reserves the file it is writing. On Windows `Notes.md` and `notes.md` already counted as one file; on a Mac, where
  they are one file too, they counted as two, so teammates of two chats working in one folder could write it
  together. The name's case and accents are now compared the same way on every system. On Linux, where such names
  are different files, the two take turns.
- **Notes that say nearly the same can be merged.** The daily upkeep of a bot's memory set aside only notes that
  repeat another word for word. With **Let the memory upkeep merge similar notes with the bot's model** on (Settings →
  Agent → Advanced settings; off unless you turn it on), Relay asks the bot's own model once a day about pairs of
  the bot's notes that share most of their words. A pair that says the same becomes one note made only of sentences
  of the two, and both go to Settings → Identity & memory, where Restore puts them back. It is the first request
  Relay sends to a model by itself: it counts toward the hourly limit of work without you, waits behind your chats,
  and never asks a model that would have to load first. How well a given model does this has not been measured.
- **Forgetting a chat also forgets a note merged from its notes.** A note made of two notes from different chats
  kept only the newer chat as its source. Deleting the other chat with **Also forget what was learned here** removed
  that chat's own note and left its sentences in the merged one: in the bot's memory, in the memory files, in a copy
  in the project's shared knowledge and in the backups. A merged note now has every chat it came from on record,
  and forgetting any of them removes it, also from the backups when you remove the chat from them. That holds after
  the note was rewritten too, also by you in Settings → Identity & memory, because nothing says how much of the
  merged text the new words keep; the delete dialog counts the note before anything is removed. What the other
  chats taught is not lost with it: their own notes return from Settings → Identity & memory to the bot's notes, or
  stay in that list while a note of the same name exists or the memory is full. They also stay there when the
  merged note was changed after the merge, by you or by a later run: returned by themselves they would bring back
  a sentence the change had corrected, and **Restore** puts each back when you want it. A note merged before this
  change is found through the notes that were set aside for it; where one of them was restored, deleted from the
  list or already forgotten, the merged note is not found by that note's chat. The details are in
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **The choice of who answers Jev is called Decision model.** Settings → Jev, X & search showed it as **Jev service**.
  A model on this computer is not Jev: it answers Jev's questions, as TypeSafe's does. The choices (**TypeSafe**,
  **This computer**) and what they do are unchanged.
- **A model that thinks although asked not to no longer loses the app's own short requests.** Titles, the choice of
  a bot for a request, summaries and the lessons after a run are asked with thinking switched off. A server that
  ignores that switch (GLM-5.3-Flash behind vLLM, in the owner's trial) spent the whole answer on thinking: the
  lesson request after a run came back empty eleven times of twelve, so such a bot learned next to nothing, and a
  routing answer kept to its format once in five. When an answer to such a request reports thinking, the app now
  names the lowest effort beside the switch for that model from then on, and asks once more for an answer that was
  cut with nothing said. On that server thinking fell from 97 to 241 tokens a request to 20 to 75, and eleven of
  twelve lesson requests were answered. A server that honours the switch is asked as before.
- **Relay runs a decision model itself.** Until now Jev could be answered on this computer only by a llama-server
  you started yourself and whose address you gave. A decision model, such as NVIDIA Nemotron 3.5 Decision, is now
  downloaded or imported in Local models like any model, shown there as a **Decision model**, and started with
  **Run** in a server of its own beside the chat model. With **Decision model** set to **This computer** and no
  address, Jev uses it: Relay starts it when Jev needs it and stops it after ten minutes without a question. A
  question that finds it still loading waits for it; when it is not ready in time or cannot start, the review goes
  to TypeSafe if its key is set, as for any local service that does not answer. It needs llama.cpp b13335 or newer
  and about 9 GB of memory next to the chat model, which Relay does not check before starting it.
- **Jev no longer flags the notice of a task you confirmed.** When a bot scheduled work and you confirmed it on its
  card, its answer only said so, and Jev's final review read that as an answer that does not address the request:
  the chat showed **Review needed**. Such an answer is no longer sent to the final review and shows **Jev: Not
  checked**; the work itself is reviewed when the task runs. This holds only for a run that did nothing but schedule:
  when the same run also searched, read or wrote a file, ran a command, or had an action fail, its answer is reviewed
  like any other. A schedule you declined is reviewed as before.
- **File names and identifiers stand out in answers.** Inline code in an answer had only a faint grey background
  and was easy to miss in a sentence. It is now tinted orange and outlined, in every theme (a darker orange on the
  light one, for contrast). Code blocks are unchanged.
- **A bot also learns from a run Jev was undecided about.** With Jev on, a completed run was learned from only
  when Jev supported its answer. Jev reaches no conclusion about many answers, so in the owner's trial one
  completed run in four taught anything, and a bot with Jev on learned less than one without it. A run Jev could
  not decide is now learned from like a run without Jev. A run Jev found a problem in still teaches nothing. A
  lesson rests on an exact quote of what a tool returned and is marked to be rechecked before it is used.
- **The engine line says why the newest build is unknown.** Local models > Get models > Advanced said "newest build
  unknown offline" whenever GitHub could not be asked, also with the network up: GitHub refuses an address after
  sixty requests in an hour, which a shared office address reaches quickly. The line now says what happened (rate
  limited and when it resets, not reached, or no build for this machine, with the CUDA version the newest builds
  need and the one this machine supports) and has **Check again**, which reads **Checking…** while it asks. A check
  that just failed is not repeated for a minute by itself. An engine this app installed for a CUDA version also
  shows that builds for it run here: a newer build for the same CUDA is offered even when the driver reports a lower
  version, and it replaces the engine in use only after it has listed a CUDA device.
- **The Team view stays closed when you send a request.** Every request opened the side panel on Team. It now
  stays as you left it: closed until you press **Team** in the header, and open on Team for the next request when you
  had it open. A file or page the agent shows is kept for its tab and does not open the panel either. **Open Team
  with chats and new tasks**, at the foot of the Team view, opens it by itself with every request and with a chat
  that has an earlier one.
- **A scheduled task can be allowed single commands.** A scheduled run that has read a web page, search results or
  an MCP result waits for you before every command, and the only way round that was the task's switch **Run commands
  without waiting for me**, which gives the protection up for the whole task. In Auto mode the card of such a command
  now has a third answer, **Approve and allow for this task**: the task's later runs then run that exact command
  without waiting, and nothing else, and they are told which commands those are. The command stays bound to the
  files it names in the task's folder and waits again when one changes. All of a task's allowed commands wait again
  once a run that had read outside content writes a script, until you lift that hold. A bot that schedules a task
  can ask for such commands on the card you confirm: **Create task** allows none, **Create task and allow N
  commands** allows the ones you left ticked. They are listed under the task in Tasks, where you remove them. Commands that always ask, a chat with Gmail, Drive or Calendar content and
  Ask mode ask as before.
- **A lesson says when it applies.** After a run a bot may keep up to three lessons. A lesson about how to work is
  now kept with the situation it applies to, on the line "Applies when:" of the note, and is not kept without one.
  A way of working of several steps is kept as the run's learned procedure, which a later run reads when its
  situation arises, and a lesson that only repeats such a procedure is no longer kept beside it. Recall reads a
  note by its situation first. Notes written before this stay as they are. The rules are in
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **A lesson is not learned from text from outside.** After a run, a lesson could rest on what a fetched page, a web
  search or an MCP server had said, written in the model's own words, and stay in the bot's memory as its own
  finding. Such results are no longer shown to the lesson check at all, so they support no lesson, retire no note
  and are no evidence of a learned procedure. The line of the lesson check in the chat says how many results were
  left out. A result of another tool that repeats such text, such as the output of a command, is not covered.
- **The lesson check says what it left out.** Its line in the chat counts the lessons the model proposed that did
  not become a note, by why: already known, without a situation, not supported by its quote and so on. A lesson that
  a note of the bot already says in nearly the same words is no longer kept a second time, and what a failed call
  printed is kept as an observed failure whatever the model calls its lesson. A quote is also found in its evidence
  when it differs only in how it is written or named: a real line break or quotation mark where a command's stored
  output has an escape, another result of the run than the one named, and, for a lesson in the model's own words,
  two exact parts joined by "...". All of this comes from a trial of the lesson check on a real model, described in
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **A corrected fact is no longer lost as a repeat.** When a run found that something a bot had noted had changed,
  say the development server's port from 3210 to 3211, the lesson check left the new note out, because it shared
  nearly all its words with the old one, and set the old note aside, because the run contradicted it. The bot was
  left with neither, and the line in the chat still said that the check had saved something. A lesson that names
  another number or version than a note, or denies what the note says, is now kept. When the check also retires the
  old note, the new one takes its place in one step, whatever its words, and the old one can be restored in
  Settings → Identity & memory. In a full memory the retired note makes the room for it. That step is the whole of
  the check's answer or none of it: when any lesson of the answer cannot be written, because the bot's memory is
  full, nothing is retired, and the line in the chat says so, for example
  "1 contradicted note not retired, because a lesson could not be written; 2 proposed lessons left out (2 not
  written: memory is full)". A corrected note is then written beside the old one where
  there is room, or counted as not written; it is never called already known by the note it corrects. A lesson
  whose name a note already has that says something else, as when the bot rewrote a learned note, is written
  beside it under another name and holds nothing back. When the check does not keep the new note at all, for
  example because its quote is not in the run's results or its text is one a note cannot hold, the old note is
  still set aside, because the run contradicted it, and the line in the chat counts both. A note that the check
  retires and proposes again in the same words stays as it was, whatever the note is called. A real repeat is still
  left out. An opposite said with another word, such as "enabled" and "disabled", and a number or a denial that the
  old note also has at another place, are kept only when the check also retires the old note.
- **The lesson check counts what it saved when the memory file cannot be written.** A bot's notes are also written
  to the file `MEMORY.md`. When that file could not be written after a lesson was saved, the lesson check's line in
  the chat said that nothing was saved, although the note was in the bot's memory. The line now counts what was
  saved and retired, and the file is written again with the next change of memory.
- **A quote that says nothing supports no lesson.** A lesson, and a note the lesson check retires, each rest on an
  exact quote of at least eight characters from a result of the run. The length was counted on the quote as the model
  wrote it. A quote made only of the signs for line breaks reads as nothing and was found in any result, so the check
  could keep a lesson and set a note aside with no evidence at all. Such a quote is also refused where a result is
  written with the same signs in a row, as a command's output with blank lines is, and where a result holds another
  result and so writes the signs of those signs, as one that is read again from the chat's records does: the length
  is now counted on the quote as it reads, with those signs read as the spacing they stand for until none is left
  to read, before anything is
  compared, for a whole quote and for each part of a quote with "...".
- **A page read again from the chat's records is not learned from either.** What a bot read on the web, in a search
  or from an MCP server is not shown to the lesson check. When the bot read such a result a second time, from the
  record the app keeps of it (`obs_recall`), from the chat's history or from a search of past chats, the same words
  were shown and could become a note. Such a recall is now left out and counted with the results from outside,
  also when it was made in another chat or is a recall of a recall. A recall of a command's output or of a file is
  learned from as before, on every page of a search of the chat's history: which messages a page shows is read from
  the chat's record. Where the app's records do not say what a recall returned, it is left out as well: a recall of
  a recall past the fourth in a row, a recall whose earlier record was deleted, and a page of the chat's history
  after one of its messages was changed.
- **Relay keeps the request at which a response went wrong.** When a model spends its whole response limit on
  thinking, an answer or a tool call is cut off at the limit, or an answer is held back because the task was not
  finished, the run goes on as before. Relay now also keeps
  the request that led there: the whole request as it was sent, with the keys it knows masked, as a file in its own
  folder on this computer. It keeps the newest 40 and none longer than 30 days, a deleted chat takes its own with
  it, and none is kept of a chat with Google sources. Keeping one sends nothing anywhere. These are the cases on
  which a change of the app's own settings can later be tried before it is made, and a developer can send one again
  with `scripts/request-replay.mjs`. Turning off **Let Relay adjust itself from experience** removes them within a
  day. The details are in [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **A request sent while the switch is off is never kept.** Whether Relay may keep such a request was asked only
  when the file was written, seconds after the response. A request sent while **Let Relay adjust itself from
  experience** was off was therefore kept when you turned the switch on before that, and turning the switch off and
  on again within a day left the requests kept before in place. The switch is now asked when the request is sent.
  Turning it off drops at once what Relay holds in memory for this, and the requests kept until then are removed
  within a day, also when the switch is on again by then. The switch's description in Settings says so.
- **A kept request is the one the response answered.** After a bot on an OpenAI-compatible connection handed a task
  to a bot on Anthropic or native Ollama, a response of the second bot that was lost, cut off or held back as
  unfinished kept a file that named that bot and its model and held the first bot's request. Requests to Anthropic
  and native Ollama are not kept, so no file is written there now, and a kept request always carries the bot,
  connection and model it was sent for.
- **A scheduled run in a chat that exists is not held to the task before it.** A bot's follow-up in its own chat,
  and each run of a task that continues in one chat, is a task of its own. It was still checked against what the
  chat's earlier task had to deliver: where that task had been left unfinished, a follow-up that only asked a
  question was told twice that the task was not finished and ended as **Review needed**, with the earlier task's
  requirements and plan shown as its own. Such a run now starts as a new message of yours does: with the whole
  conversation above it, and without the earlier task's plan, requirements and check results. Continue, pressed by
  you or made by the scheduler for a run that ended unfinished, still continues the chat's last run and checks it
  against that task's original requirements. A task that was left unfinished in the chat is therefore over once a
  scheduled run starts there: the chat no longer shows its plan and requirements, and Continue then continues the
  scheduled run. To take the earlier task up again, ask for it in a new message.
- **A scheduled run does not continue by itself in a chat that has gone on.** With **Let a scheduled run continue
  once by itself** on, a run that ended unfinished went on in its chat even when something else had started there
  since. After a message of yours it ran, with nobody watching, as a continuation of your request; where another
  task had run in the chat meanwhile it continued that task instead of its own; and after your own Continue it
  continued the task once more. Such a run now stays as it ended, and Tasks counts it so. Continue in the chat is
  unchanged.
- **Relay does not lose a decision model it started.** This entry and the two after it are about the decision
  model Relay runs itself, which is new since 3.2.0 (above): what they tell as earlier was in the source and in no
  release. A decision model stopped in the first moments of its start, while its engine was still being set up or
  a port found, by **Run** on another one or by closing the app, was started all the same and then ran with
  nothing in Relay knowing of it. And a **Stop** the model's server did not obey in time was taken as done. Either
  way the next **Run** started a second server beside the first, and both held the model in memory. A stop now
  reaches a start wherever it waits, and waits until the server has really ended; the row says **Stopping…**
  meanwhile, whoever stops the model: you, the ten minutes without a question, or **Run** on another decision
  model. When the server of a running model has not ended in time, the model is still shown as running and Relay
  starts no second one beside it. After **Stop**, or the ten minutes, its row says that it did not stop, with
  **Stop** to press again, until the server has ended; **Run** on another decision model says on its own row that
  it was not started; and a question that comes then is answered by the model that still runs. This was tried
  with simulated servers only, not with a real model.
- **Closing Relay no longer starts a decision model.** While Relay closes, a run that is still finishing may ask
  Jev once more. With **Decision model** set to **This computer**, that question started the decision model's
  server again right after Relay had stopped it, and the server then outlived the app: it kept the model in memory,
  and the next launch of Relay started a second one beside it. Once Relay has begun to close it starts no decision
  model: not for a question, not for **Run**, not by itself. Such a question is treated as one the local model did
  not answer. Tried with simulated servers only.
- **A decision model's row says what is being done, and a reason stands where it belongs.** While Relay started a
  decision model by itself and the engine was still being set up, the model's row showed **Run**, and pressing it
  began the start again instead of joining the one under way. The row now says **Starting…** from the first
  moment of a start, and **Run** on a model that is already being started joins that start. Why a start failed
  is shown on the row of the model that was to run: when **Run** on one model failed before its server was
  started, the reason also appeared on the row of the model that had run before. The reason now goes when a
  decision model is next started or stopped, by you or by Relay itself, and one about a server that had not ended
  goes with that server at the latest; the row used to keep it until its button was pressed again. With several
  decision models, a question that starts one therefore ends the note on the row of another. And a model's file
  can no longer be deleted in the first moments of its start, or while its server is still ending. Tried with
  simulated servers only; the row was not looked at in the running app.
- **Relay has a new interface.** The window, Settings, Tasks, the Team view, the portable Fixer and the Chrome
  extension's popup were redrawn, and the app has a new icon and start screen. What a control does is as before unless
  an entry here says otherwise; the entries below say what moved and what it is called now.
- **The sidebar is one list.** **New chat**, **Search** (Ctrl K), **Tasks** and **Agents**, then **Recent chats**,
  with **Settings** at the foot. A chat is renamed or deleted from **•••** beside it, where × was. In a window
  narrower than 900 px the list opens as a drawer.
- **The header holds the working folder, the chat's name, Team, the agent, the model and Chat options.** The working
  folder moved there from under the message box. **Chat options** (•••) has **Show session panel**, **Agent settings**
  and **Export chat to Obsidian**.
- **Session stands beside the chat.** A panel named **Session** shows the model and its connection, the working
  folder, how much of the model's window is used, the team of the task, the plan and the changed files. It stands
  beside the chat whenever the Team view is closed and the window has room for both, on an empty chat too. **Hide
  session panel** hides it for that chat, also for its next tasks; another chat shows it again, and so does **Chat
  options → Show session panel**.
- **One menu for what you attach.** **Add source** in the message box offers **Attach files**, **Chrome**,
  **Screenshot** and **Share screen**. While a screen or a Chrome tab is shared, the bar above the message box has
  **Details**, **Stop control** while control is on, and **Stop sharing**; the preview and the permission to control
  the window or the tab are under **Details**. **Approvals: ask** or **auto** is inside the message box.
- **A new chat shows where you left off.** Under "What would you like to prepare?" it lists up to three recent chats,
  one that waits for your approval first. Without a usable model it says what is missing and offers **Try again**,
  **Choose model**, **Connect a service** or **Run locally**.
- **Settings fills the window and can be searched.** Its sections are listed on the left in four groups, with **Search
  settings** and **Back to chat**. **Jev, X & search** is now **Answer checks** and **Search**. **Accounts and MCP**
  is **Google Workspace** and **MCP servers**. The transfer of bots and tasks is **Import & export**, which also holds
  the portable Fixer. Backups, restore and the changes Relay made by itself moved from Diagnostics to **Backup &
  restore**. **Save settings** saves and leaves Settings open, and **Done** closes it. A section with unsaved changes
  is marked, what you typed stays while you look at another section, and leaving Settings with unsaved changes asks
  whether to save or discard them.
- **The approval card has three answers.** **Stop task**, **Reject and stop** and **Approve once**. **Approve and stop
  asking** is replaced by **Change approvals for all agents…**, then **Switch to Auto…**, then **Approve and enable
  Auto for all**. **Approve and allow for this task** is under **Allow this command for future runs of this task…**.
  While a card waits it stands in place of the conversation and the message box.
- **Team is a map.** The Team view draws the agents of a task with arrows for assigned tasks, delivered results and
  shared context, grouped **By task** or **By agent**. A finished task can be played again with **Replay**, or **Step
  through** when the system asks for reduced motion. **Show timeline** gives the list in time order. A card shows an
  agent's portrait, name and state; its model, its role and its delegated runs are in the details of the selected
  card. The side panel's third tab is called **Files**.
- **Tasks is a table.** One row for a task with its status, next run and last result; **More** opens its instructions,
  schedule controls, allowed commands and recent runs. **New task** and **Edit task** open the editor as a dialog that
  asks before it discards changes. Pause and Resume are **Pause all schedules** and **Resume all schedules**.
- **Deleting a chat says what goes.** The dialog lists what is removed with the chat; the two choices are under **Also
  remove notes or backup copies…**. The Undo bar has **Options** with **Delete now**.
- **An answer shows its files and its evidence.** The files a run delivered are rows with **Preview**, **Changes** or
  **Open**, with **Reference material** apart. The counts of checks and sources under an answer open that part of Run
  details.
- **What the new interface no longer shows.** An empty chat has no start suggestions (**Explore a topic**, **Build
  something**, **Work with a file**). While a task is being routed the message box counts the seconds and no longer
  says that the model is still loading or busy. After a Chrome browser is paired, Relay does not say so by itself:
  **Add source** shows **Paired · idle** beside **Chrome**. **Local models → Get models** marks a model
  **Recommended** only when its check is a complete fit; the provisional starter pick is no longer shown. A bot's
  **History** tab is **Versions**, and a PDF opens with **PDF details**.
- **The Chrome extension is 0.3.9: reload it after this update.** The Relay Tab extension has the redesigned popup,
  and while a tab is shared the popup offers **Stop sharing**, which ends the share from Chrome and keeps the
  pairing. Download the extension again (**Download extension** in the Chrome pairing dialog), replace the files in
  its folder and choose **Reload** for it in `chrome://extensions`. A browser that still runs 0.3.8 goes on reading
  pages, and Relay shows **Reload Relay Tab in chrome://extensions (expected 0.3.9, running 0.3.8)** when its tab
  connects. With the new files and no Reload, **Stop sharing** in the popup answers that the extension could not
  respond and the tab stays shared; that notice names the cause. Not tried in a real Chrome.

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
| 3.2.0 | 2026-12-17 | A small release on top of 3.1.0. Jev can be answered by a decision model on this computer instead of TypeSafe, with TypeSafe answering when that server does not and a key is set. A repeating scheduled task can tell each run what its last run reported, with the rule after outside content carried along; a run that stopped because nobody answered its approval says so in its chat. What a run met on its way is kept with its outcome when its chat is deleted, and the change of a model's thinking counts only the runs of the present version. A failed scan of the model folder is always reported, and a reading can be stopped from its first request. | [notes](RELEASE-3.2.0.md), [tester guide](TESTING-3.2.0.md) |
| 3.1.0 | 2026-12-15 | Work that goes on by itself and an app that counts its own runs: a teammate can split its task among readers of its own, you can write to a bot while its teammates work, and one teammate can be stopped. A scheduled task can run only when a folder or a web page changed, a scheduled run that stopped can continue once, and a chat goes before scheduled work in a model's queue. The experience book counts what the runs came to; the app lowers a model's thinking by itself when that model keeps spending whole answers on it and looks after the bots' notes, each change reported and reversible. Jev's undecided answers hold no task, and a model in a subfolder of its download loads. | [notes](RELEASE-3.1.0.md), [tester guide](TESTING-3.1.0.md) |
| 3.0.0 | 2026-12-11 | A team that works together where you can see it: teammates with files of their own work at the same time, a teammate can run commands for one task, and the team view and a Session panel show who does what on which model. A run is told its model, window and time, the bot that delegates is told its teammates' models and how their tasks ended, and teammates read each other's notes on the team board. Work without you has a pause, Stop everything and an hourly limit, and every change of a bot is kept and can be taken back. Low and Medium bound thinking on a server that cannot, and a project's scripts run only where a task changed files. | [notes](RELEASE-3.0.0.md), [tester guide](TESTING-3.0.0.md) |
| 2.9.0 | 2026-12-02 | Scheduled tasks that run without you: calls to an MCP server and, by the user's switch on the task, commands no longer wait for an answer, and a task has one entry in the chat list. Model connections that say what they offer: a model its connection does not serve is refused before anything is sent, Continue offers one that is served, a router with several ports is one connection, the models of a llama.cpp router answer at the same time, and a model that is waking up is waited for. A coding request asks who leads it in the coder's own chat too. | [notes](RELEASE-2.9.0.md), [tester guide](TESTING-2.9.0.md) |
| 2.8.0 | 2026-11-25 | Coding tasks: a coding worker repairs what its own verification finds, a task that keeps failing the same checks stops, a wrong check is corrected before code changes, and the checks of a new page are written once the page exists. Checks: `fill` sets a slider, a date and a colour, a round trip counts as proof, and a requirement's kind can be corrected. | [notes](RELEASE-2.8.0.md), [tester guide](TESTING-2.8.0.md) |
| 2.7.0 | 2026-11-19 | After the live test of 2.6.0: browser checks press the navigation keys, one list for correcting checks, a notice for a request a broken connection cut off, and Linux vLLM context presets. Underneath, one registry of tool permissions, one place for how a run ends, and contract limits defined once. | [notes](RELEASE-2.7.0.md), [tester guide](TESTING-2.7.0.md) |
| 2.6.0 | 2026-11-12 | The harness rebuilt around a contract: fixed requirements, a ledger of checks that can be corrected with a reason, one completion decision, and a closing answer at a limit instead of a failed run. Specialists that write assigned files, several browser actions per call, and the source organized into folders with its documentation. | [notes](RELEASE-2.6.0.md), [tester guide](TESTING-2.6.0.md) |
| 2.5.0, repair update | 2026-11-09 | Replacement packages under the same version: a continued task keeps the user's instructions through compaction and delegation, development servers run as managed background commands, Linux vLLM shows startup progress and keeps diagnostics, and macOS ARM64 packages are added. | [notes](RELEASE-2.5.0-REPAIR-2026-11-09.md) |
| 2.5.0 | 2026-11-08 | Completing longer coding tasks with the coordinator in charge: workers hand back their changes and check results, the coordinator reviews and assigns the next batch. Managed vLLM on Linux ARM64. | [notes](RELEASE-2.5.0.md), [tester guide](TESTING-2.5.0.md) |
| 2.5.0-rc.1 | 2026-11-04 | Windows release candidate: task ownership, completion evidence, recovery, one active request per local model server, and a team view that follows the recorded work. Bot memory and shared project knowledge. | [notes](RELEASE-2.5.0-rc.1.md), [tester guide](TESTING-2.5.0-rc.1.md) |
| 2.4.0 | 2026-10-30 | The tabbed team workspace (Team, Browser, Code & files), the collaboration map and Spectre run diagnostics. | [notes](RELEASE-2.4.0.md) |
| 2.3.0 | 2026-10-23 | Jev review recovery and revised answers, visible coding workers and reviewers, browser-based acceptance checks, and a macOS Apple Silicon installer. | [notes](RELEASE-2.3.0.md) |
| 2.2.0 | 2026-10-22 | Work in the user's own Chrome tab, coordinated coding, longer tasks without repeated Continue, Stop and recovery after a lost connection. | [notes](RELEASE-2.2.0.md) |
| 2.2.0-preview.1 | not tagged | A preview of 2.2.0 without installers: Chrome tab control with Relay in front, audit fixes, safer handling of web pages, mail and MCP servers. | [notes](RELEASE-2.2.0-preview.1.md) |
| 2.1.0 | 2026-10-16 | Screenshots and a shared screen for Fixer, bounded advisory help from Jev, clearer model export and download failures. | [notes](RELEASE-2.1.0.md) |
| 2.0.0 | 2026-10-14 | The Focused chat interface in the main app and the standalone Fixer. | [notes](RELEASE-2.0.0.md) |
| 1.9.0 | 2026-10-14 | The application becomes Relay AI. A complete standalone Fixer export, chat search, and local models that load only when asked. | [notes](RELEASE-1.9.0.md) |
| 1.8.0 | 2026-10-13 | Fixer joins the default team, a suggested transfer lets the user keep the current bot and model, and remote models connect over Tailscale. | [notes](RELEASE-1.8.0.md), [tester checks](TESTING-1.8.0.md) |
| 1.7.0 | 2026-10-12 | Automatic routing of a task to a specialist, and coding as one visible sequence: plan, implement, review. | [notes](RELEASE-1.7.0.md) |
| 1.6.0 | 2026-10-11 | Answers are read aloud while they are written, Jev advises without rewriting the answer, and research reviews show the claim beside its source passage. | [notes](RELEASE-1.6.0.md), [earlier changes on main](RELEASE-1.6.0-HISTORY.md) |
| 1.5.0 | 2026-10-08 | An attachment in an earlier turn is shortened instead of the turn being dropped, ComfyUI is listed among the MCP servers, and the file picker offers every readable type. | [notes](RELEASE-1.5.0.md) |
| 1.4.2 | 2026-10-07 | The status line says what the model is doing, an expensive attachment says so before it is sent, and a restarted model server is not assumed to be the same one. | [notes](RELEASE-1.4.2.md) |
| 1.4.1 | 2026-10-06 | One fix: the engine section also shows for a llama.cpp build placed by hand. | [notes](RELEASE-1.4.1.md) |
| 1.4.0 | 2026-10-06 | Backups can be restored, the llama.cpp engine can be updated, and a failed edit says what is wrong. | [notes](RELEASE-1.4.0.md) |
| 1.3.0 | 2026-10-06 | The transcript shows the work as it happens, replies follow the user's language, conversations are backed up daily, and the summary of a long conversation is kept even when it is cut off. | [notes](RELEASE-1.3.0.md) |
| 1.2.0 | 2026-10-05 | A splash window at start, exports filed by bot, Spark can build a teammate, and approvals are answered where they are asked. | [notes](RELEASE-1.2.0.md) |
| 1.1.0 | 2026-10-02 | Prompt-cache reuse for local models, the server context window and reasoning budgets chosen in the app, messages typed while the agent works, saved keys encrypted at rest, a rebuilt Local models page and the built-in browser. | [notes](RELEASE-1.1.0.md) |
| 1.0.6 | 2026-09-23 | Tool groups per bot, a Diagnostics tab in Settings, and recurring schedules that survive a failed hour. | [notes](RELEASE-1.0.6.md) |
| 1.0.5 | 2026-09-23 | The agent loop split into modules, a measured Jev review, bots that schedule their own tasks, the default team, and commands that ask even in Auto mode. | [notes](RELEASE-1.0.5.md) |
| 1.0.4 | 2026-09-22 | Task recovery across handoff and Continue, Google Workspace and Gmail fixes, and local image support. | [notes](RELEASE-1.0.4.md) |
| 1.0.4-rc.1 | not tagged | The local candidate that preceded 1.0.4: persistent task identity and handoff continuation (Czech). | [notes](RELEASE-1.0.4-rc.1.md) |
| 1.0.3 | 2026-09-21 | Bounded X research, response limits that respect the saved setting, images for delegated workers, visible consultations and specialist suggestions. | [notes](RELEASE-1.0.3.md) |
| 1.0.2 | 2026-09-21 | Google Workspace accounts (Gmail, Drive, Calendar; read and search) and desktop fixes. | [notes](RELEASE-1.0.2.md) |
| 1.0.1 | 2026-09-21 | Bot workspaces with their own chats and models, cron schedules, export and import of bots and tasks, local-model fixes. | [notes](RELEASE-1.0.1.md) |
| 1.0.0 | 2026-09-21 | The first internal tester release. | [notes](RELEASE-1.0.0.md) |

Validation reports of individual releases are in [../reports/](../reports/); the release procedure is in
[RELEASING.md](../RELEASING.md).
