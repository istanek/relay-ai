# Relay AI 3.3.0

Relay AI 3.3.0 has a new interface for the whole app: the window, Settings, Tasks, the Team view, the portable
Fixer and the Chrome extension's popup were redrawn. Under it is the work since 3.2.0. A task can continue in one
chat, run only when new mail arrived and be allowed single commands, and a bot can open a new chat or come back to
its own. A lesson a bot keeps from a run says when it applies and rests on nothing a web page said, and a
corrected fact is no longer lost. Jev's decision model is downloaded in Local models, and Relay starts and stops it
itself. After the update the Chrome extension has to be reloaded.

## The new interface

- **Relay has a new interface.** The window, Settings, Tasks, the Team view, the portable Fixer and the Chrome
  extension's popup were redrawn, and the app has a new icon and start screen. What a control does is as before
  unless an entry here says otherwise; the entries below say what moved and what it is called now.
- **The sidebar is one list.** **New chat**, **Search** (Ctrl K), **Tasks** and **Agents**, then **Recent chats**,
  with **Settings** at the foot. A chat is renamed or deleted from **•••** beside it, where the pencil and × were.
  In a window narrower than 900 px the list opens as a drawer.
- **The header holds the working folder, the chat's name, Team, the agent, the model and Chat options.** The
  working folder moved there from under the message box. **Team** is there once the chat has a task. **Chat
  options** (•••) has **Hide session panel** or **Show session panel**, **Agent settings** and, once the chat has
  started, **Export chat to Obsidian**.
- **Session stands beside the chat.** The **Session** panel shows the model and its connection, the working
  folder, how much of the model's window is used, the team of the task, the plan and the changed files. It stands
  beside the chat whenever the side panel (**Team**, **Browser**, **Files**) is closed and the window has room for
  both, on an empty chat too. **Hide session panel** now hides it for that chat, also for its next tasks; another
  chat shows it again, and so does **Chat options → Show session panel**, which in a window without room for both
  shows it in place of the chat. Hiding it used to be remembered for every chat, with a narrow strip at the edge
  to bring it back.
- **The Team view stays closed when you send a request.** Every request opened the side panel on Team. It now
  stays as you left it: closed until you press **Team** in the header, and open on Team for the next request when
  you had it open. A file or page the agent shows while it works is kept for its tab and does not open the panel
  either. A chat you open again, whose last run has ended, still opens by itself what that run left to show, on
  the panel's **Files** tab: the web page the run verified; otherwise the last Markdown document or picture it
  wrote (a generated image is one, a screenshot its browser saved is not), or the last file of any kind it wrote
  when such a screenshot was its last change; otherwise the last output it declared; otherwise the last picture
  it looked at. A run that left none of these opens nothing. The file takes Session's place where the window has
  room for the chat and the panel; in a narrower window the chat stays and the file waits under **Files**. A
  panel that only this opened closes with the next request; one in which you picked a tab or a file, or edited
  the document, stays open, on Team. **Open Team with chats and new tasks**, at the foot of the Team view, opens
  the panel on Team by itself with every request and with a chat that has an earlier one; the file then waits
  under **Files**.
- **One menu for what you attach.** **Add source** in the message box offers **Attach files**, **Chrome**,
  **Screenshot** and **Share screen**; once a browser is paired, **Chrome** there says **Paired · idle**. While a
  screen or a Chrome tab is shared, a bar under the header has **Details**, **Stop control** while control is on,
  and **Stop sharing**; the preview and the permission to control the window or the tab are under **Details**.
  When a browser has just been paired and the pairing dialog has closed, the same bar says "Chrome paired. Ask
  about your current page in chat." It goes when a tab connects and when you open **Chrome**, **Screenshot** or
  **Share screen**, change the model, stop the task or leave the chat. The sentence used to stand beside the
  message box for as long as the page knew of a paired browser. **Approvals: ask** or **auto** is inside the
  message box.
- **A new chat shows where you left off.** A new chat greets with "What would you like to prepare?" above the
  message box. The three start suggestions (**Explore a topic**, **Build something**, **Work with a file**) stand
  under the message box, as before: a press writes the opening words of a request into the box and sends nothing.
  Below them, **Pick up where you left off** lists up to three recent chats of the selected agent in which a task
  ran, one that waits for your approval first. Both go away when you type or attach a file. Without a usable
  model the greeting says what is missing and offers **Try again**, **Choose model** or **Change model**,
  **Connect a service** or **Connections**, and **Run locally**; the suggestions stand there too.
- **The approval card has three answers.** **Stop task**, **Reject and stop** and **Approve once**. **Approve and
  stop asking** is replaced by **Change approvals for all agents…**, then **Switch to Auto…**, then **Approve and
  enable Auto for all**. **Approve and allow for this task**, on the card of a scheduled task's command (below),
  is a button on the card itself, in a row of its own above the three answers, with what it allows written beside
  it; nothing has to be opened to reach it. A waiting card stands between the conversation and the message box:
  the conversation scrolls above it, and the message box stays under it and works as in any running chat, with
  **Queue**, **Send now** and **Stop**. Where the card has more to show than fits, its details scroll and its
  answers stay in view. In a window too narrow for two panes the chat with its card is shown in place of Session
  or the side panel.
- **Settings fills the window and can be searched.** Its sections are listed on the left in four groups, with
  **Search settings** and **Back to chat**. **Jev, X & search** is now **Answer checks** and **Search**.
  **Accounts and MCP** is **Google Workspace** and **MCP servers**. The transfer of bots and tasks is **Import &
  export**, which also holds the portable Fixer. Backups, restore and the changes Relay made by itself moved from
  Diagnostics to **Backup & restore**. **Save settings** saves and leaves Settings open, and **Done** closes it. A
  section with unsaved changes is marked, what you typed stays while you look at another section, and leaving
  Settings with unsaved changes asks whether to save or discard them. **Google Workspace**, **Voice**,
  **Obsidian** and, in **Local models**, the measured speed and the engine line read their state again each time
  you return to them, and leave what you changed and did not save.
- **Tasks is a table.** One row for a task with its status, next run and last result; **More** opens its
  instructions, schedule controls, allowed commands and recent runs. **New task** and **Edit task** open the editor
  as a dialog that asks before it discards changes. Pause and Resume are **Pause all schedules** and **Resume all
  schedules**.
- **Team is a map.** The Team view draws the agents of a task with arrows for assigned tasks, handoffs, delivered
  results and shared context, grouped **By task** or **By agent**. A finished task can be played again with
  **Replay**, or **Step through** when the system asks for reduced motion. **Show timeline** gives the list in
  time order. A card shows an agent's portrait, name and state and, on a third line, the model it runs on with its
  connection, as the Session panel names it; a name too long for the card is cut at its edge, and a card for
  which neither is known has no such line. The role, the delegated runs and the whole model name are in the
  details of the selected card. The side panel's third tab is called **Files**.
- **An answer shows its files and its evidence.** A file a run delivered is a row under the answer with one button
  to look at it, named for the kind of file (**Preview**, **Changes**, **Source**, **Review** or **PDF details**),
  and **Open ↗** for a web page, an image or a PDF. Of several files the first is shown and the rest are under **N
  more files**, with **Reference material** apart. The counts of checks and sources under an answer open that part
  of Run details.
- **Deleting a chat says what goes.** The dialog says what happens to the chat, its notes, its backup copies and
  its files; the two choices are under **Also remove notes or backup copies…**. The Undo bar has **Options** with
  **Delete now**.
- **A request that is being routed says in its card why it waits.** While Relay chooses who handles a request,
  the card under the message box, with **Cancel routing**, says "Choosing who handles this task…" and counts the
  seconds from the fifth, as in 3.2.0. From the eighth second its heading now also says why the answer is late:
  "Choosing who handles this task… its model is still loading or busy." That sentence stood in the line of hints
  under the message box, which is not shown while a request is routed.
- **Get models puts the model to begin with first.** Under **Recommended for this computer** the marked model now
  stands first in the list: **Recommended** when its check is a complete fit, and **Starter pick · verify fit**
  while no check is one and Relay can name a model to begin with. Without a complete fit the list also says "No
  confirmed fit. Check memory and disk space before downloading."
- **Two names changed.** A bot's **History** tab is **Versions**, and a PDF opens with **PDF details**, which was
  **PDF document**.
- **What a bot tells you names the places as they are now.** The messages the app and its tools hand a bot, which
  it repeats to you, send to "Settings > Google Workspace", "Settings → MCP servers" and "Settings > Search", to
  "Add source > Chrome > Pair Chrome browser" for a pairing, to "under More on the task in Tasks" for a task's
  allowed commands, and to "Local models > Advanced" for the engine a decision model needs.

## Chats and answers

- **Answers are written for a person.** A bot's report of what it found could read like a row of identifiers and
  file references. The app now asks every bot to answer in whole sentences, with the outcome and what it means
  first and the cause after it, to explain an uncommon term, and to give file paths, line numbers and names after
  the explanation, not in place of it. It is one rule at the end of the text every model reads, so a bot's own
  instructions and your profile still apply. How well a given model keeps to it has not been measured.
- **File names and identifiers stand out in answers.** Inline code in an answer had only a faint grey background
  and was easy to miss in a sentence. Its text is now coloured and it has a thin outline, in every theme: a dark
  rust orange on the light theme and a light orange on the dark and black ones, the warm colours of the new
  interface. A code block is not coloured this way and keeps its own syntax colours.
- **A bot that runs a command writes its answer once.** A command a bot ran without saying which files it
  delivers left that open, and the app found out only when the bot answered: the answer was withdrawn, the bot
  declared the files and wrote the same answer again. The command's result now tells the bot at once, so it
  declares them before it answers, and the results of the tools it uses next remind it until it has. The check
  that holds an answer is unchanged: a bot that does not follow the note is stopped as before.
- **A bot no longer sends you to a calendar setting that does not exist.** Asked for a calendar that is not
  enabled for agents, the Google Calendar tool told the bot that it has to be enabled in Settings first, and the
  bot passed that on. Settings has no control that enables a calendar: an account is connected with its primary
  calendar. The tool's refusal now ends "Only the primary calendar is read." Which calendars are read is
  unchanged.

## The team at work

- **A question no longer starts a coding run.** In a chat with a coding team, a message with a word such as
  "fix", "change", "make" or "opravit" anywhere in it started a coding run, with its contract and verification, so
  "Does this make sense?" and "Could you tell me why the fix failed?" did. A sentence now has to ask for the work:
  "Add a dark mode", "Can you fix the header?", "Můžeš to opravit?". A question that is not such a request, and a
  word that only names a thing or is denied ("the fix failed", "don't change anything"), leave the message an
  ordinary one.
- **A teammate that stands still is stopped.** A delegated teammate whose run gave no sign of life held its whole
  batch until you stopped it by hand. The app now stops it by itself, after 15 minutes of silence between steps or
  45 minutes inside one step, and the bot that gave it the task reads that the task is not done and can do it
  itself or give it to another teammate. A teammate that waits for your approval, for its turn in the folder, for
  a busy model or for teammates of its own is not stopped, and neither is one that is slow but still working.
- **A coding task is told what a project test needs.** In a task for a coding team, a requirement about how a
  program behaves (not a web page) can only be proven by the project's own test script. When the bot named that
  test and the project had none it could run, it was told only that none was available, could do nothing about
  it, and the task ended for your review. It is now told why: the project has no test script, or its dependencies
  are not installed, or Node.js is not set up, and that the test can be used once that is fixed, which it can ask
  its coding teammate to do. A project without a `package.json`, such as a Python project, still has no such test.
- **A missing Node.js or Python says what to do.** On a computer without Node.js or Python, a command that needed
  one failed with the shell's own "not recognized", and a verification said only that it was unavailable. The
  command's result and the verification's notes now say how to get it. On Windows an agent that can prepare it
  does so with your approval, and one that cannot, such as a coding teammate, tells you that it has to be prepared
  first, which a bot does in a chat that is not a coding task. On macOS and Linux Relay installs neither: the
  agent tells you that it has to be installed and on PATH. The app still looks only in its own installation and
  on PATH, and does not lend commands the Node it runs on. **Settings → Diagnostics**, under **Experience · last
  30 days**, counts the runs in which a command did not find one.
- **Teammates never write one file at the same time, however its name is spelled.** A teammate that writes files
  reserves the file it is writing. On Windows `Notes.md` and `notes.md` already counted as one file; on a Mac,
  where they are one file too, they counted as two, so teammates of two chats working in one folder could write
  it together. The name's case and accents are now compared the same way on every system. On Linux, where such
  names are different files, the two take turns.

## Work without you

- **A bot can open a new chat.** A bot asked to make a new chat said it could not: the only tool that opens one,
  the one that schedules a task, joined a chat only when it spoke of later or recurring work. It now also joins
  when a chat asks for a new chat, and a task can start "now". You confirm it with **Create task** on the
  schedule's card, and within seconds a chat named "Task:" and the task's name appears under **Recent chats** and
  starts its work by itself, as a scheduled run under the rules of work without you. Relay stays in the chat you
  are in.
- **A task can continue in one chat, and a bot can come back to its own.** Every run of a task opened a chat of
  its own, so a standing goal started from its instructions each time. A repeating task now has **Continue in one
  chat** in its editor: each run works in the task's one chat, with its earlier runs above it, as a task of its
  own. A bot asked to look again later schedules a task for its own chat; you confirm it on a card that says **in
  this chat**, and the run starts there by itself. A time from now ("in two hours", "za dvě minuty") or a named
  day now brings the scheduling tool into a chat, as "tomorrow" and "every morning" did. A scheduled run now
  counts what earlier runs in its chat read: after a web page, search results or an MCP result there, its commands
  and installs wait for your approval, unless **Run commands without waiting for me** is on for the task. When the
  bot of a task that continues in one chat finds its goal reached, it tells you with a notification and a line
  under **More** on the task in Tasks; the task runs on until you pause it there.
- **A scheduled run in a chat that exists is not held to the task before it.** A bot's follow-up in its own chat,
  and each run of a task that continues in one chat, is a task of its own. It starts as a new message of yours
  does: with the whole conversation above it, and without the earlier task's plan, requirements and check results,
  so it is not checked against what the chat's earlier task had to deliver. Continue, pressed by you or made by
  the scheduler for a run that ended unfinished, still continues the chat's last run and checks it against that
  task's original requirements. A task that was left unfinished in the chat is therefore over once a scheduled run
  starts there: the chat no longer holds its plan and requirements (the **Session** panel shows no **Plan** of it;
  the details of the earlier answer still list what that run recorded), and Continue then continues the scheduled
  run. To take the earlier task up again, ask for it in a new message.
- **A task can run only when new mail arrived.** A repeating task's condition can now be a Gmail search, beside a
  folder and a web page. At each scheduled time the app asks Gmail which messages match and arrived since the last
  check, in the accounts the task's bot may read mail of. It reads their identifiers only. When none is new the
  run is skipped; when some are, the run is told how many and reads the mail itself. It is the first time the app
  asks Gmail outside a run of a bot (owner's sign-off, 2026-12-18).
- **A scheduled task can be allowed single commands.** A scheduled run that has read a web page, search results
  or an MCP result waits for you before every command, and the only way round that was the task's switch **Run
  commands without waiting for me, even after reading the web or an MCP server**, which gives the protection up
  for the whole task. In Auto mode the card of such a command now has one more answer, on the card itself: the
  button **Approve and allow for this task**, with what it does written beside it. The task's later runs then run
  that exact command without waiting, and nothing else, and they are told which commands those are. The command
  stays bound to the files it names in the task's folder and waits again when one changes. All of a task's
  allowed commands wait again once a run that had read outside content writes a script, or a file that decides
  what a command runs (git's own files, a package manager's settings or lock file, a `.env` file), until you lift
  that hold. A bot that schedules a task can ask for such commands on the card you confirm: **Create task** allows
  none, **Create task and allow N commands** allows the ones you left ticked. They are listed under **More** on
  the task in Tasks, in **Allowed commands**, where **Remove** takes one off the list and **Lift the hold** ends a
  hold. Commands that always ask, a chat with Gmail, Drive or Calendar content and Ask mode ask as before.
- **A scheduled run is not handed what a web page could have written into its bot's memory.** Every run is given
  short excerpts of the bot's two most relevant earlier runs. An excerpt of a run that had read a web page, search
  results or an MCP result can repeat what was written there, and it reached a scheduled run with nothing marking
  it. A scheduled run, and a helper working for one, is now given excerpts only of runs that could not repeat
  outside text, so its memory gives it no reason to wait for you; notes and learned procedures are given as
  always. One case waits: a task or a follow-up that runs in a chat where an earlier run was given such an
  excerpt, since that chat already holds what the run answered from it. Its commands and installs wait for your
  approval, unless **Run commands without waiting for me** is on for the task. Chats you start yourself are not
  affected.
- **A scheduled run does not continue by itself in a chat that has gone on.** With **Let a scheduled run continue
  once by itself** on, a run that ended unfinished went on in its chat even when something else had started there
  since. After a message of yours it ran, with nobody watching, as a continuation of your request; where another
  task had run in the chat meanwhile it continued that task instead of its own; and after your own Continue it
  continued the task once more. Such a run now stays as it ended, and Tasks counts it so. Continue in the chat is
  unchanged.

## What Relay learns from its own runs

- **A bot also learns from a run Jev was undecided about.** With Jev on, a completed run was learned from only
  when Jev supported its answer. Jev reaches no conclusion about many answers, so in the owner's trial one
  completed run in four taught anything, and a bot with Jev on learned less than one without it. A run Jev could
  not decide is now learned from like a run without Jev. A run Jev found a problem in still teaches nothing. A
  lesson rests on an exact quote of what a tool returned and is marked to be rechecked before it is used.
- **A lesson says when it applies.** After a run a bot may keep up to three lessons. A lesson about how to work is
  now kept with the situation it applies to, on the line "Applies when:" of the note, and is not kept without one.
  A way of working of several steps is kept as the run's learned procedure. A later run reads a procedure when its
  situation arises, provided the run it came from passed its checks, and a lesson that only repeats such a
  procedure is no longer kept beside it; beside a procedure that stayed a proposal the lesson is kept. Recall
  reads a note by its situation first. Notes written before this stay as they are. The rules are in
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **A lesson is not learned from text from outside.** After a run, a lesson could rest on what a fetched page, a
  web search or an MCP server had said, written in the model's own words, and stay in the bot's memory as its own
  finding. Such results are no longer shown to the lesson check at all, so they support no lesson, retire no note
  and are no evidence of a learned procedure. The line of the lesson check in the chat says how many results were
  left out ("2 results from outside the conversation not learned from"). A run whose every result came from
  outside is not put to the lesson check and has no such line. A result of another tool that repeats such text,
  such as the output of a command, is not covered.
- **A page read again from the chat's records is not learned from either.** What a bot read on the web, in a
  search or from an MCP server is not shown to the lesson check. When the bot read such a result a second time,
  from the record the app keeps of it (`obs_recall`), from the chat's history or from a search of past chats, the
  same words were shown and could become a note. Such a recall is now left out and counted with the results from
  outside, also when it was made in another chat or is a recall of a recall. A recall of a command's output or of
  a file is learned from as before, on every page of a search of the chat's history: which messages a page shows
  is read from the chat's record. Where the app's records do not say what a recall returned, it is left out as
  well: a recall of a recall past the fourth in a row, a recall whose earlier record was deleted, and a page of
  the chat's history after one of its messages was changed.
- **The lesson check says what it left out.** Its line in the chat counts the lessons the model proposed that did
  not become a note, by why: already known, without a situation, not supported by its quote and so on. A lesson
  that a note of the bot already says in nearly the same words is no longer kept a second time, and what a failed
  call printed is kept as an observed failure whatever the model calls its lesson. A quote is also found in its
  evidence when it differs only in how it is written or named: a real line break or quotation mark where a
  command's stored output has an escape, another result of the run than the one named, and, for a lesson in the
  model's own words, two exact parts joined by "...". All of this comes from a trial of the lesson check on a real
  model, described in [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **A quote that says nothing supports no lesson.** A lesson, and a note the lesson check retires, each rest on an
  exact quote of at least eight characters from a result of the run. The length was counted on the quote as the
  model wrote it. A quote made only of the signs for line breaks reads as nothing and was found in any result, so
  the check could keep a lesson and set a note aside with no evidence at all. Such a quote is also refused where a
  result is written with the same signs in a row, as a command's output with blank lines is, and where a result
  holds another result and so writes the signs of those signs, as one that is read again from the chat's records
  does: the length is now counted on the quote as it reads, with those signs read as the spacing they stand for
  until none is left to read, before anything is compared, for a whole quote and for each part of a quote with
  "...".
- **A corrected fact is no longer lost as a repeat.** When a run found that something a bot had noted had changed,
  say the development server's port from 3210 to 3211, the lesson check left the new note out, because it shared
  nearly all its words with the old one, and set the old note aside, because the run contradicted it. The bot was
  left with neither, and the line in the chat still said that the check had saved something. A lesson that names
  another number or version than a note, or denies what the note says, is now kept. When the check also retires
  the old note, the new one takes its place in one step, whatever its words, and the old one can be restored in
  Settings → Identity & memory. In a full memory the retired note makes the room for it. That step is the whole of
  the check's answer or none of it: when any lesson of the answer cannot be written, because the bot's memory is
  full, nothing is retired, and the line in the chat says so, for example "1 contradicted note not retired,
  because a lesson could not be written; 2 proposed lessons left out (2 not written: memory is full)". A corrected
  note is then written beside the old one where there is room, or counted as not written; it is never called
  already known by the note it corrects. A lesson whose name a note already has that says something else, as when
  the bot rewrote a learned note, is written beside it under another name and holds nothing back. When the check
  does not keep the new note at all, for example because its quote is not in the run's results or its text is one
  a note cannot hold, the old note is still set aside, because the run contradicted it, and the line in the chat
  counts both. A note that the check retires and proposes again in the same words stays as it was, whatever the
  note is called. A real repeat is still left out. An opposite said with another word, such as "enabled" and
  "disabled", and a number or a denial that the old note also has at another place, are kept only when the check
  also retires the old note.
- **The lesson check counts what it saved when the memory file cannot be written.** A bot's notes are also written
  to the file `MEMORY.md`. When that file could not be written after a lesson was saved, the lesson check's line
  in the chat said that nothing was saved, although the note was in the bot's memory. The line now counts what was
  saved and retired, and the file is written again with the next change of memory.
- **Notes that say nearly the same can be merged.** Of notes that say the same, the daily upkeep of a bot's memory
  set aside only those that repeat another word for word. With **Let the memory upkeep merge similar notes with
  the bot's model** on (Settings → Agent → Advanced settings; off unless you turn it on, and it needs **Let Relay
  adjust itself from experience** above it, which is on unless you turned it off), Relay sends one request a day
  to the model of one bot, the one with the most such pairs, about up to five pairs of notes the bot wrote that
  share at least half of their words. A pair that says the same becomes one note made only of sentences of the
  two, and both go to Settings → Identity & memory → **Memory**, under **Set aside by Relay**, where **Restore**
  puts them back; where one of the two already says everything, it stays and only the other is set aside. It is
  the first request Relay sends to a model by itself: it counts toward the hourly limit of work without you, waits
  behind your chats, does not run while work without you is paused, and never asks a model that would have to load
  first, so a model on an Ollama server on this computer or your network is not asked at all. How well a given
  model does this has not been measured.
- **Forgetting a chat also forgets a note merged from its notes.** A merged note has every chat it came from on
  record. Deleting any of those chats with **Also forget what was learned here** removes the merged note too: from
  the bot's memory, from the memory files, from a copy in the project's shared knowledge, and from the backups
  when you remove the chat from them. That holds after the note was rewritten too, also by you in Settings →
  Identity & memory, because nothing says how much of the merged text the new words keep; the delete dialog counts
  the note before anything is removed. What the other chats taught is not lost with it: their own notes return
  from Settings → Identity & memory to the bot's notes, or stay in that list while a note of the same name exists
  or the memory is full. They also stay there when the merged note was changed after the merge, by you or by a
  later run: returned by themselves they would bring back a sentence the change had corrected, and **Restore**
  puts each back when you want it. A note merged before this record existed is found through the notes that were
  set aside for it; where one of them was restored, deleted from the list or already forgotten, the merged note is
  not found by that note's chat. The details are in [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **Relay keeps the request at which a response went wrong.** When a model spends its whole response limit on
  thinking, its thinking is ended at the app's thinking limit, an answer or a tool call is cut off at the limit,
  or an answer is held back because the task was not finished, the run goes on as before. Relay now also keeps the
  request that led there: the whole request as it was sent, with the keys it knows masked, as a file in its own
  folder on this computer. Only a request to an OpenAI-compatible connection is kept, none to Anthropic or native
  Ollama, and none over 1.5 million characters. It keeps the newest 40 and none longer than 30 days, a deleted
  chat takes its own with it, and none is kept of a chat with Google sources. Keeping one sends nothing anywhere.
  These are the cases on which a change of the app's own settings can later be tried before it is made, and a
  developer can send one again with `scripts/request-replay.mjs`. Turning off **Let Relay adjust itself from
  experience** (Settings → **Agent** → **Advanced settings**) removes them within a day. The details are in
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md).
- **A request sent while the switch is off is never kept, and a kept request is the one the response answered.**
  Whether Relay may keep a request is asked when the request is sent, not when its file is written seconds later.
  Turning **Let Relay adjust itself from experience** off drops at once what Relay holds in memory for this, and
  the requests kept until then are removed within a day, also when the switch is on again by then; the switch's
  description in Settings says so. A kept request always carries the bot, connection and model it was sent for:
  after a bot on an OpenAI-compatible connection hands a task to a bot on Anthropic or native Ollama, no file is
  written for a response of the second bot, because requests to those two are not kept.

## Jev

- **The choice of who answers Jev is called Decision model.** In Settings → **Answer checks**, the section 3.2.0
  called Jev, X & search, the field **Jev service** is now **Decision model**. A model on this computer is not
  Jev: it answers Jev's questions, as TypeSafe's does. The choices (**TypeSafe**, **This computer**) and what they
  do are unchanged.
- **Jev no longer flags the notice of a task you confirmed.** When a bot scheduled work and you confirmed it on
  its card, its answer only said so, and Jev's final review read that as an answer that does not address the
  request: the chat showed **Review needed**. Such an answer is no longer sent to the final review and shows
  **Jev: Not checked**; the work itself is reviewed when the task runs. This holds only for a run that did nothing
  but schedule: when the same run also searched, read or wrote a file, ran a command, or had an action fail, its
  answer is reviewed like any other. Beside the schedule only what the bot did not do as work may stand: the
  run's own bookkeeping, such as its plan; the frame the app itself takes at the start of a turn in a chat that
  shares a screen or a Chrome tab; and the verification the harness runs by itself before the review. A look at
  the screen, a picture or a verification the bot calls itself is other work. A schedule you declined is reviewed
  as before.
- **A review's correction is told once.** When Jev's review of an answer finds a concrete problem, the bot is told
  what to reconcile and writes a complete replacement. That instruction reached the model twice in one request: on
  the answer it withdrew and again in the note of the next request. It is told once now, by the note, which also
  keeps to the room the model's window has.

## Local models and the decision model

- **Relay runs a decision model itself.** Until now Jev could be answered on this computer only by a llama-server
  you started yourself and whose address you gave. A decision model, such as NVIDIA Nemotron 3.5 Decision, is now
  downloaded or imported in Local models like any model, shown under Installed in a section of its own, **Decision
  model**, and started with **Run** in a server of its own beside the chat model; its row then says **Running for
  Jev** and has **Stop**. With **Decision model** set to **This computer** in Settings → Answer checks and **Local
  service address** left empty, Jev uses it: Relay starts it once after the app starts and whenever Jev needs it,
  and stops it after ten minutes without a question. A question that finds it still loading waits for it; when it
  is not ready in time or cannot start, the review goes to TypeSafe if its key is set, as for any local service
  that does not answer. It needs llama.cpp b13335 or newer: an older engine that Relay installed is not started,
  and the row says which build is in use (**Update the engine** is under Local models → Advanced → Runtime). It
  also needs about 9 GB of memory next to the chat model, which Relay does not check before starting it.
- **Relay does not lose a decision model it started, starts none while it closes, and its row says what is being
  done.** A stop reaches a start wherever it waits, also in its first moments, while the engine is still being set
  up or a port found, and waits until the server has really ended; the row says **Stopping…** meanwhile, whoever
  stops the model: you, the ten minutes without a question, or **Run** on another decision model. When the server
  of a running model has not ended in time, the model is still shown as running and Relay starts no second one
  beside it. After **Stop**, or the ten minutes, its row says that it did not stop, with **Stop** to press again,
  until the server has ended; **Run** on another decision model says on its own row that it was not started; and a
  question that comes then is answered by the model that still runs. Once Relay has begun to close it starts no
  decision model: not for the question of a run that is still finishing, not for **Run**, not by itself; such a
  question is treated as one the local model did not answer. The row says **Starting…** from the first moment of a
  start, also of one Relay began by itself, and **Run** on a model that is already being started joins that start.
  Why a start failed is shown on the row of the model that was to run. The reason goes when a decision model is
  next started or stopped, by you or by Relay itself, so with several decision models a question that starts one
  ends the note on the row of another; a reason about a server that had not ended goes with that server at the
  latest. A model's file cannot be deleted in the first moments of its start, or while its server is still ending.
  All of this was tried with simulated servers only, not with a real model, and the row was not looked at in the
  running app.
- **A model that thinks although asked not to no longer loses the app's own short requests.** Titles, the choice
  of a bot for a request, summaries and the lessons after a run are asked with thinking switched off. A server
  that ignores that switch (GLM-5.3-Flash behind vLLM, in the owner's trial) spent the whole answer on thinking:
  the lesson request after a run came back empty eleven times of twelve, so such a bot learned next to nothing,
  and a routing answer kept to its format once in five. When an answer to such a request reports thinking, the app
  now names the lowest effort beside the switch for that model from then on, and asks once more for an answer that
  was cut with nothing said. On that server thinking fell from 97 to 241 tokens a request to 20 to 75, and eleven
  of twelve lesson requests were answered. A server that honours the switch is asked as before.
- **The engine line says why the newest build is unknown.** The engine line in Settings → Local models →
  Advanced, under **Runtime**, said "newest build unknown offline" whenever GitHub could not be asked, also with
  the network up: GitHub refuses an address after sixty requests in an hour, which a shared office address reaches
  quickly. The line now says what happened (rate limited and when it resets, not reached, or no build for this
  machine, with the CUDA version the newest builds need and the one this machine supports) and has **Check
  again**, which reads **Checking…** while it asks. A check that just failed is not repeated for a minute by
  itself. An engine this app installed for a CUDA version also shows that builds for it run here: a newer build
  for the same CUDA is offered even when the driver reports a lower version, and it replaces the engine in use
  only after it has listed a CUDA device.

## After you update

- **The Chrome extension is 0.3.9: reload it after this update.** The Relay Tab extension (Chrome lists it as
  **Relay AI - Paired Chrome browser**) has the redesigned popup, and while a tab is shared the popup offers
  **Stop sharing**, which ends the share from Chrome and keeps the pairing. Download the extension again
  (**Download extension** in the Chrome pairing dialog), replace the files in its folder and choose **Reload** for
  it in `chrome://extensions`. A browser that still runs 0.3.8 goes on reading pages, and Relay shows **Reload
  Relay Tab in chrome://extensions (expected 0.3.9, running 0.3.8)** when its tab connects, with **Download
  extension** beside it. With the new files and no Reload, **Stop sharing** in the popup answers that the
  extension could not respond and the tab stays shared; Relay's notice names the cause. Not tried in a real
  Chrome.

## For developers

- **The redesign.** Commit `840a18e8` redrew the interface. Its styles are `app/relay.css`, `app/interface.css`,
  `app/settingsDesign.css`, `app/workDesign.css` and `app/focusedChat.css` over `app/spark.css`; the Fixer is
  `app/portable/`, the popup `extensions/relay-tab/popup.html`, `popup.css` and `popup.js`, the start screen
  `electron/splash.html`. `tests/control-names.test.mjs` and `tests/settings-section-names.test.mjs` hold the
  names of controls; the desktop checks that read the look are `scripts/ui-design.mjs`, `scripts/ui-splash.mjs`,
  `scripts/ui-black-theme.mjs`, `tests/ui-focused-chat.mjs` and `tests/ui-focused-fixer.mjs`.
- **The sidebar and the header.** `app/ChatHistory.tsx` is the list, with the ••• menu and the rename form; the
  drawer is `app/ResizableChatLayout.tsx` with the `(max-width: 899px)` rules of `app/relay.css`, and Ctrl K opens
  `app/ChatSearch.tsx`. The header is the `sp-topbar` of `app/page.tsx`: `app/WorkspacePicker.tsx`, the Team
  button, `app/BotMenu.tsx`, `app/ModelPicker.tsx` and `ChatOptions` in `app/ChatStart.tsx`.
- **Session and the side panel.** `lib/client/taskPanelState.ts` decides both: `sessionShown`, `panelShown` and
  `closeTaskPanel` for Session (`sessionHidden` lives in the chat's panel state, no longer in localStorage), and
  `teamView.opensOnTask`, `fresh`, `startTaskPanel`, `observeTaskPanel` and `previewTaskPanel` for the panel of a
  new attempt; the reducer is `lib/client/chatView.ts`. The choice is `teamViewOnTask` in the setting
  `ui.preferences` (`lib/storage/uiPreferences.ts`; `SPARK_TEAM_VIEW_ON_TASK=open` turns it on for a profile with
  no choice, which the desktop checks use), and its checkbox is `app/TeamViewPreference.tsx`.
  `app/ResizableReviewLayout.tsx` measures whether Session and the chat both fit. Tests:
  `tests/chat-view.test.mjs`, `tests/session-panel.test.mjs`, `tests/ui-preferences.test.mjs`; desktop check
  `scripts/ui-team-view-default.mjs`.
- **Sources, the start of a chat and the approval mode.** `app/SourceMenu.tsx` (`SourcePopover`) is drawn by
  `app/ScreenShare.tsx` into the message box through a portal, and the bar under the header is `rs-screen-actions`
  there. `ChatStart` and `ResumeWork` in `app/ChatStart.tsx` stand around the message box. `app/ApprovalMode.tsx`
  switches the mode over `/api/tool-approvals`.
- **Settings.** `app/SettingsNavigation.tsx` holds the sections, their four groups and the search, and its
  `SettingsPane` keeps a visited section mounted; `app/AgentSettings.tsx` holds the footer, the leave bar and the
  unsaved marks (`unsavedSections` in `lib/client/settingsDraft.ts`, the section editors' drafts through
  `app/SettingsDrafts.tsx`). **Backup & restore** is `<DiagnosticsSettings recovery />` with
  `app/SelfAdjustments.tsx`. Desktop checks: `scripts/ui-settings-footer.mjs`, `scripts/ui-settings-transfer.mjs`.
- **The approval card.** `app/ToolApproval.tsx`, with `AutoDecision` for the three steps to Auto;
  `canStopAskingForApproval` and `canAllowForTask` in `lib/tools/toolApprovalPolicy.ts` say which card offers
  what. `app/page.tsx` draws the card in `sp-composer-wrap`, after the conversation and before the message box;
  `app/relay.css` gives it its limit (`max-height: min(50dvh, 520px)`), lets its details (`rs-decision`) scroll,
  keeps its footer in view and keeps the conversation a share of the panel. **Approve and allow for this task**
  is the row `rs-allow-task`, between the details and the footer, with `allowNote` as its sentence. A handoff, a
  schedule and a browser request keep their own names for the second and third answer. Tests:
  `tests/approvals.test.mjs`, `tests/approvals-auto-mode.test.mjs` and `tests/approval-card.test.mjs`, which reads
  the card's place and the row at the source; the desktop checks that look at them in the window are
  `scripts/ui-task-allowed-commands.mjs`, `scripts/ui-coding-orchestration.mjs` and `tests/ui-focused-chat.mjs`.
- **The Team map.** `app/TeamActivityView.tsx`, `app/TeamMap.tsx` and `app/TeamMotion.tsx` (`useTeamMotion`) over
  `lib/client/teamMapLayout.ts`, `lib/client/teamTransfers.ts` and `lib/client/teamActivityPresentation.ts`; the
  panel's tab names are in `app/TaskPanel.tsx`. A card's model line is `teamModelLabel`, the label the Session
  panel uses, and the layout keeps room for it (`MODEL_LINE`). Tests: `tests/team-map-layout.test.mjs`,
  `tests/team-transfers.test.mjs`; desktop checks `tests/ui-team-panel.mjs` and
  `scripts/ui-team-assignment-replay.mjs`.
- **Tasks.** `app/TasksPanel.tsx` (`TaskRow`), `app/TaskEditor.tsx` (a `<dialog>` with `useTaskDialog`) and
  `app/AutonomyBar.tsx`, styled by `app/tasks.css`. Desktop checks: `scripts/ui-bots-cron.mjs`,
  `scripts/ui-autonomy.mjs`.
- **Under an answer, and deleting a chat.** `RunFiles`, `fileRow` and `EvidenceLinks` in `app/RunReceiptView.tsx`
  read the run's receipt (`declaredArtifactsFromRun`, `websiteArtifactsFromRun` and `recordedOpenPaths` in
  `lib/client/chatTurns.ts`); `OpenFileButton` and `PdfPreview` are in `app/ArtifactPreview.tsx`. The delete
  dialog and the Undo bar are in `app/page.tsx`, over `lib/storage/undoableDelete.ts`. The tab **Versions** is
  still `history` in `app/BotSettings.tsx`.
- **What the redesign had left out and has again.** One module holds each rule, with a test:
  `lib/client/startSuggestions.ts` (`START_SUGGESTIONS`, `suggestsStart`) with `app/StartSuggestions.tsx` for the
  start suggestions of an empty chat (`tests/start-suggestions.test.mjs`); `routingProgressText` in
  `lib/client/routingConfirmation.ts`, which `app/RoutingProgress.tsx` reads, for why a task that is being routed
  waits (`ROUTING_COUNTED_AFTER_S` 5, `ROUTING_REASON_AFTER_S` 8; `tests/routing-confirmation.test.mjs`);
  `chromePairedConfirmed` in `lib/client/chromePairing.ts` for the confirmation after a pairing, which `stop()` in
  `app/ScreenShare.tsx` takes down (`tests/chrome-pairing-confirmation.test.mjs`); `starterPick` in
  `lib/client/starterPick.ts` for the model Get models marks and the words of the mark
  (`tests/model-recommendations.test.mjs`); `stopOffered` in `lib/client/runStop.ts`, by which neither a delegated
  session nor the view of a handoff's history has the panels' Stop (`tests/run-stop-ui.test.mjs`);
  `app/useReadWhenShown.ts` with `followRead` in `lib/client/settingsDraft.ts`, by which Google Workspace, Voice,
  Obsidian and, in Local models, the measured speed and the engine line read again each time the section is shown
  and leave what was changed and not saved (`tests/settings-shown-again.test.mjs`); and `observeTaskPanel` with
  `leftOpen` in `lib/client/taskPanelState.ts`, by which a chat that is opened again opens what `artifactFromRun`
  in `lib/client/chatTurns.ts` finds for its last run, and a panel that only this opened closes with the next
  request (`tests/chat-view.test.mjs`). `artifactFromRun` takes the run's verified web page, else its last written
  Markdown document or picture, not counting what its browser saved (failing one, and with a browser screenshot
  as the last change, its own last written file), else its last declared output, else the last picture it looked
  at.
- **Texts a model reads that name places.** The results and errors of the MCP, Google, search and Chrome tools,
  the two errors of a bot without Google access and the Google sentence of the prompt head
  (`lib/integrations/googleWorkspacePolicy.ts`), and two sentences about a task's allowed commands
  (`lib/tools/toolApprovals.ts`, `lib/tools/untrustedContent.ts`) name the sections and menus of the new
  interface; only the name of the place changed. The refusal of `calendar_list_events` in
  `lib/integrations/googleWorkspaceTools.ts` ends with what is read: the primary calendar, or the calendars
  enabled for the account where its stored list holds others. `tests/settings-section-names.test.mjs` and
  `tests/control-names.test.mjs` hold the names, `tests/google-tools.test.mjs` the refusal.
- **The Chrome extension.** `extensions/relay-tab/manifest.json` is 0.3.9. The popup follows the worker's state
  every second and sends `disconnect`, which `background.js` answers through `client.disconnect()` in `client.js`:
  it stops the share and keeps the stored pairing. Relay compares the version the extension reports with the
  bundled one in `electron/chrome-tab-bridge.js` (`olderExtension`) and words the notice in
  `lib/integrations/chromeReadEnd.ts` (`chromeExtensionOutdatedBanner`). Tests:
  `tests/chrome-tab-popup.test.mjs`, `tests/chrome-tab-extension.test.mjs`, `tests/chrome-tab-bridge.test.mjs`,
  `tests/chrome-extension-package.test.mjs`.
- **The closing rule of the prompt.** The last rule of `systemPrompt` in `lib/prompt/prompts.ts` was rewritten. It
  is sent with every head (`contextWire` in `lib/prompt/assembly.ts`), after the bot's identity and the user's
  profile: this changes text every model reads and has no setting. `tests/prompt-diet.test.mjs` pins that every
  head has the rule once and ends with it.
- **Inline code.** One rule and one variable in `app/interface.css`: `.sp-reply :not(pre) > code` and
  `--sp-code-ink`. No test or desktop check covers it.
- **Undeclared outputs.** `undeclaredOutputsNote` in `lib/agent/runLoopDispatch.ts` adds the field
  `undeclaredOutputs` to the stored result of a `run_command` or `mcp_call` that gave no outputs
  (`UNDECLARED_OUTPUTS_HINT` in `lib/review/artifactRegistry.ts`) and to later results of other tools while the
  scope stays open (`UNDECLARED_OUTPUTS_REMINDER`). It is said only where an answer would be held: the speaker's
  role verifies its files and `verify_task` is among its tools. The "Declared output scope" check in
  `lib/review/verification.ts` is unchanged. `tests/undeclared-outputs-hint.test.mjs` has six cases.
- **A coding request.** `codingFollowUpAction` in `lib/team/codingRequest.ts` reads a later message sentence by
  sentence (`asksForWork`); it stays a local pattern with no model call, asked by `send` in `app/page.tsx` and by
  `app/api/chat/route.ts`. The first message of a chat that has a team starts a coding run whatever it says, as
  before. `tests/coding-request.test.mjs` holds the messages that start no run and the requests that start one, in
  English and Czech; `scripts/ui-coding-orchestration.mjs` follows both in the desktop app.
- **A stalled teammate.** `stalledFor` in `lib/team/stalledTeammate.ts` is the rule (`STALL_MS` 15 minutes,
  `STALL_IN_STEP_MS` 45 minutes; the first moves up only where `LLM_FIRST_BYTE_SECONDS` makes the model stream's
  own silence limit longer than ten minutes). `stopStalledTeammates` in `lib/team/delegation.ts` looks every 30
  seconds while a batch works, reading `run_activity.last_signal` and `task_approvals`; a coding worker is not
  watched. The stopped run's result carries the field `stalled`, and the guard `stalled-teammate` is counted in
  `run_guards` for the experience book. `tests/stalled-teammate.test.mjs` has six cases.
- **Project checks and a missing runtime.** The refusal of an unknown project check in `lib/harness/contract.ts`
  ends with `projectCheckHelp` from `lib/review/projectChecks.ts`; discovery is unchanged.
  `lib/tools/missingRuntime.ts` recognises the shells' own not-found sentences and words what is said
  (`missingRuntimeGuidance` for a command's result, `runtimeNotSetUp` for a verification's note); `runtimeGuidance`
  in `lib/tools/tools.ts` adds it to the result of `run_command` and records the guard `missing-runtime`. The
  lookup itself is unchanged. Tests: `tests/project-check-help.test.mjs`, `tests/missing-runtime.test.mjs`.
- **The writer's lease.** `fileScope` in `lib/tools/toolOperations.ts` folds the part of a path below the
  workspace with `fileSpelling` (Unicode form NFD, upper then lower case, NFD again) before it becomes the lease
  in `workspace_write_owners`. "Accents" means the form an accented letter is stored in; a letter with and without
  its accent stay two names. `tests/parallel-writers.test.mjs` has the cases.
- **Scheduling from a chat.** `NEW_CHAT` and `FROM_NOW` in `lib/tools/onDemandTools.ts` bring `schedule_task` into
  a chat, beside `LATER`; `startTime` in `lib/team/agentScheduling.ts` accepts `start_at: "now"`, and
  `in_this_chat` there is a bot's follow-up in its own chat. The tool's description in `lib/tools/tools.ts` and
  its rule in `lib/prompt/prompts.ts` say so to the model. Tests: `tests/on-demand-tools.test.mjs`,
  `tests/schedule-task-tool.test.mjs`; desktop check `scripts/ui-schedule-task.mjs`.
- **A task in one chat.** `scheduled_tasks` gained `same_chat`, `chat_id` and `goal_reached`. `taskChat` and
  `claimTask` in `lib/team/scheduledTasks.ts` choose the chat, and `beginTaskInChat` in
  `lib/team/taskCoordinator.ts` starts each occurrence as a task of its own: it clears the chat's plan, contract
  and saved verification (`agent_state`), as a message of the user's does, while a Continue keeps the plan and
  the contract. `EARLIER_IN_CHAT` in `lib/tools/untrustedContent.ts` is the outside-content rule, and
  `report_goal_reached` (`GOAL_TOOL` in `lib/team/taskTypes.ts`, kind `goal_reached` in
  `lib/platform/attention.ts`) the goal report. `continuation` in `lib/team/scheduledTasks.ts` returns null when
  the ended run is no longer the newest of its chat. Tests: `tests/task-same-chat.test.mjs`,
  `tests/task-same-chat-contract.test.mjs`, `tests/earlier-run-in-chat.test.mjs`, `tests/goal-reached.test.mjs`,
  `tests/scheduled-continue.test.mjs`.
- **The mail condition.** `lib/team/mailTrigger.ts` (`checkMailTrigger`: at most 50 ids an account, a 15 minute
  margin, a search of up to 500 characters without a date operator) is the third kind in
  `lib/team/taskTrigger.ts`. The accounts come from `googleTaskMailAccounts` in
  `lib/integrations/googleWorkspacePolicy.ts`: those pinned to the task when it was last saved and still granted
  to its bot for Gmail, so access granted later needs the task saved again. Tests: `tests/mail-trigger.test.mjs`,
  `tests/google-policy.test.mjs`.
- **Memory excerpts of an unattended run.** `conversationHead` in `lib/prompt/promptHead.ts` hands a run that a
  schedule started, or a worker below one, journal excerpts only of runs for which `repeatsNothingOutside` holds
  (`journalExcerpts` in `lib/memory/agentMemory.ts`). Which run was given which excerpts is the table
  `memory_excerpts`, and the case that still waits is `MEMORY_EXCERPT` in `lib/tools/untrustedContent.ts`. Tests:
  `tests/memory-excerpt-outside.test.mjs`, `tests/memory-excerpts.test.mjs`.
- **Commands allowed for a task.** The rule is `allowedForTask` in `lib/tools/untrustedContent.ts`; the files a
  command is bound to are in `lib/tools/taskCommands.ts` (`commandFiles`, `changedFile`, `steersCommands`), and
  the answers in `lib/tools/toolApprovals.ts` (`allowForTask`, `offeredCommands`, `holdAllowedCommands`). The
  tables are `task_allowed_commands` (at most 40 for a task) and `task_command_holds`; a schedule card offers at
  most 5 commands of 300 characters, and a run is told up to 12 of its commands. The list in Tasks is
  `app/TaskAllowedCommands.tsx`. Tests: `tests/task-allowed-commands.test.mjs`, `tests/task-commands.test.mjs`;
  desktop check `scripts/ui-task-allowed-commands.mjs`.
- **Lessons.** `lib/memory/lessonShape.ts` holds the rules of a lesson (`lessonCue`, `coveredByProcedure`,
  `coveredByNote`, `coveredByMethodNote`, `saysOtherwise`); `judgeLesson`, `planAnswer` and `keepAnswer` in
  `lib/memory/learning.ts` apply them, and `reviseAgentMemories` in `lib/memory/agentMemory.ts` writes an answer's
  lessons and retirements as one change, which is counted also when `MEMORY.md` cannot be written after it.
  `lib/memory/learningEvidence.ts` says what a lesson may quote: `outsideResults` leaves out the results of tools
  with `outsideText: "always"` and the recalls of them (`recalledOutside`, through `lib/tools/recalledResults.ts`),
  and `quoteSupported` reads a quote (`QUOTE_CHARS` 8, `QUOTE_PART` 12). `leftOutDetail` in
  `lib/memory/runLearning.ts` words the line in the chat. In `lib/agent/execution.ts` a completed run whose last
  review route is `not_verified` is now learned from. Tests: `tests/lesson-shape.test.mjs`,
  `tests/learning.test.mjs`, `tests/outside-lessons.test.mjs`.
- **Merging notes.** `lib/memory/memoryMerge.ts` (`mergePlans`, `memoryMergeIfDue`; `MERGE_CLOSE` 0.5) runs on the
  scheduler's tick after the daily pass of `lib/memory/memoryUpkeep.ts`. Its request is one row of the table
  `upkeep_requests` under the purpose `memory_maintenance`, which the hourly limit counts; the switch is the
  harness setting `mergeSimilarNotes`. The table `agent_memory_sources` records every chat a merged note came from
  (`recordMergedNote` and `mergedFrom` in `lib/storage/db.ts`), for the live database and for a backup being
  cleaned (`lib/storage/dbBackup.ts`). Tests: `tests/memory-merge.test.mjs`, `tests/memory-merge-forget.test.mjs`.
- **Recorded moments.** `request()` in `lib/models/provider.ts` notes each run's last chat request as it goes out,
  while `adjustFromExperience` is on (`noteSentRequest` in `lib/models/sentRequest.ts`: in memory only, under the
  caller's record of that one model call). The two guards mark it (`recordOutputRecovery` in
  `lib/agent/runLoopTurn.ts`, `handleBlocked` in `lib/agent/runLoopCompletion.ts`), and the scheduler's tick
  writes it (`keepRecordedMoments` in `lib/review/recordedMoments.ts`) as one `recorded-request-v1` file in the
  folder `moments` of the agent's home. There is no table: the bounds are `MOMENTS_KEPT` 40 and `MOMENT_DAYS` 30,
  and the setting `adjust.off_at` holds when the switch went off. `scripts/request-replay.mjs` sends a file again.
  Tests: `tests/recorded-moments.test.mjs`, `tests/recorded-moments-switch.test.mjs`,
  `tests/recorded-moments-call.test.mjs`, `tests/request-replay.test.mjs`.
- **Jev.** `reviewAnswerWithJev` in `lib/agent/runLoopCompletion.ts` no longer writes the review recovery block
  onto the withdrawn answer's row; `tellInNote` in `lib/agent/llm.ts` writes it into the next request once, as
  the short `BRIEF_REPAIR` when the full text would leave fewer than 128 tokens for the response
  (`tests/review-recovery-note.test.mjs`). `scheduledTaskApplicability` in `lib/review/reviewApplicability.ts`
  reads the run's own tool rows before the final review: beside a `schedule_task` that created a task it lets
  stand the run's bookkeeping and the two calls the run makes for itself, known by their ids, the app's frame
  (`screen_context`) and the harness's `verify_task` (`verify`, `resume_verify`, `inspect_verify`), unless one of
  them failed (`tests/run-loop-completion.test.mjs`). The label **Decision model** is in
  `app/JevServiceFields.tsx`; the setting is still `jevService`.
- **The decision server.** `lib/review/jevLocalServer.ts` starts and stops the second llama-server
  (`startDecisionServer`, `stopDecisionServer`, and `keepDecisionServer` on the scheduler's tick;
  `JEV_LOCAL_IDLE_MS`, `JEV_LOCAL_LOAD_TIMEOUT_MS`) and registers itself in `lib/review/jevManaged.ts`, which
  `askTypeSafe` in `lib/review/typesafe.ts` asks for the address when `jevService` is "local" and `jevLocalUrl` is
  empty. It keeps a server's process id until the process is known to have ended and stops through `endProcess`
  in `lib/models/serverProcess.ts`, which the chat model's server uses too; the quit hook
  `__sparkChatStopDecisionModel`, awaited by `before-quit` in `electron/main.js`, sets `closed` before it stops
  the server. A decision model is a GGUF whose header names a decision type (`lib/models/modelMemoryMetadata.ts`).
  The row is `app/DecisionModelControl.tsx` with `lib/client/decisionModelRow.ts`, over `decision_start` and
  `decision_stop` of `app/api/local-models/route.ts`. Tests: `tests/decision-model.test.mjs`, with simulated
  servers; desktop check `scripts/ui-local-models-page.mjs`.
- **Thinking switched off.** `completion` in `lib/models/provider.ts` reads
  `usage.completion_tokens_details.reasoning_tokens` of an answer to a request with thinking off; from 16 tokens
  on (`OFF_IGNORED_TOKENS`) the model joins the set `offNeedsEffort`, so every later Off request to that model at
  that address carries the lowest effort (`offWithEffort`), and an answer cut with nothing said is asked for once
  more. The set is kept in memory only, so after a restart the first such answer finds the model again; it is
  logged once a model as `provider.off_ignored`. `tests/thinking-off.test.mjs` covers both, and a model that
  honours the switch.
- **The engine line.** In `lib/models/nativeRuntime.ts`, `latestRuntime(signal, fresh)` records why a read of the
  llama.cpp release list gave nothing and lets a failed read stand for `CATALOG_RETRY` (60 s) unless `fresh`;
  `usableCuda` raises the usable CUDA version to the one a managed engine was built for. The line is `EngineBuild`
  in `app/ModelLibrary.tsx`, over `GET /api/model-library?runtime=1` with `&fresh=1` for Check again.
  `tests/runtime-update.test.mjs`.
- **A quit while the app starts.** The redesign made an app page that fails to load open the window that reports a
  failed start; 3.2.0 only logged such a load. A quit that arrived while the page was still loading closed the
  window under it, the load was reported as failed (`ERR_FAILED`), and that window opened after the quit had asked
  the windows there were to close: the process stayed until someone closed it. No published version did this.
  `before-quit` in `electron/main.js` now sets `quitRequested` first, and from then on startup opens no window,
  neither the app's nor the one that reports a failed start; the log has `app.start_cut_short` for such a start.
  It showed as `scripts/ui-portable-lifecycle.mjs`, which closes a relaunched app at once, running into the
  runner's 15-minute limit in a whole run of the desktop suite before the release build. Tried with the real
  shell over a stand-in server: with a server that stays up, as Relay's does, and a page that takes 800 ms, 24 of
  24 launches closed during the load never exited before the repair; with it all of 150 launches exited, closed
  at once or up to 1.5 seconds later. Relay over its own server was not tried. The check now ends an app that has
  not exited after 20 seconds and says so. `tests/quit-during-startup.test.mjs`.
- [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map, and the
  [component diagram](../images/relay-ai-architecture-2026-12.md) shows this release. [FEATURES.md](../FEATURES.md)
  describes the interface as it is now; [AUTONOMY.md](../AUTONOMY.md) the task in one chat, the mail condition,
  the commands allowed for a task and the teammate that stands still;
  [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md) the lesson check, the merging of notes and the recorded moments;
  [JEV-EVIDENCE-WORKFLOW.md](../JEV-EVIDENCE-WORKFLOW.md) the decision model Relay runs and the answer that is not
  reviewed; [TEAM-ACTIVITY-PANEL.md](../TEAM-ACTIVITY-PANEL.md) the Team map;
  [CODING-ORCHESTRATION.md](../CODING-ORCHESTRATION.md) what starts a coding run.

## Models and platforms

Model quality still matters. The redesign and its repairs were checked by the desktop checks with a scripted model:
the 66 checks of the suite, the checks that take a release stage and the smoke test of the unpacked ARM64 program
passed on this release's build. The owner saw the redesign running from its own branch before it was joined here.
This joined build was not tried by the owner in the app before the release, and neither were the repairs made
after the join, among them the approval card between the conversation and the message box, the model on a card of
the Team map and the start suggestions of an empty chat. The scripts that need a real model, a real account,
Linux, a release stage or a packaged x64 program were updated by reading and not run. With a real model: the rules of the lesson check about quotes, known lessons and what it leaves out
come from a trial on one; the note that tells a bot to declare a command's files was tried with GLM-5.3-Flash on
two servers, where recorded requests sent again checked completion first in 8 of 8 on each; and the request with
thinking switched off was measured on GLM-5.3-Flash behind vLLM. Not tried with a real model or service: whether a
model asked for a new chat uses the scheduling tool that way; the mail condition with a real Gmail account and
the calendar tool's refusal with a real Google account; the commands allowed for a task, which the desktop check
follows with a scripted model; a teammate that really hangs, and its card in the Team view; the starts and stops
of the decision model, which were tried with simulated servers only and whose row was not looked at in the
running app; and the extension 0.3.9 in a real Chrome. How well a given model keeps to the rule about answers
written for a person, for which no request was sent to a model, and how well it merges two notes has not been
measured.

This release provides Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer. The
desktop checks ran on the ARM64 build. The x64 installer is cross-built and checked for its architecture there;
running it on an Intel/AMD computer remains the test that counts. macOS and Linux packages are built separately,
on those systems, and are added to the release once they have been checked there; until then the latest packages
are 2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for macOS on Intel. Windows installers are
unsigned.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **3.3.0**
in Settings > About after launching.

The Relay Tab Chrome extension is 0.3.9 and has to be reloaded after this update: download it again, replace the
files in its folder and choose **Reload** for **Relay AI - Paired Chrome browser** in `chrome://extensions`. A
browser that still runs 0.3.8 goes on reading pages; with the new files and no Reload, **Stop sharing** in the
popup answers that the extension could not respond.

What is off until you turn it on: the Team view no longer opens by itself unless you tick **Open Team with chats
and new tasks**; a task continues in one chat only with **Continue in one chat** on in its editor; a task waits
for new mail only when its **Run** condition says so; a command is allowed for a task only once you allow it on a
card; notes are merged only with **Let the memory upkeep merge similar notes with the bot's model** on; and Jev
keeps using TypeSafe, and Relay starts no decision model by itself, until **Decision model** is **This computer**
with no address. One thing is on unless you turned its switch off: with **Let Relay adjust itself from
experience** on, Relay keeps the request at which a response went wrong, on this computer.

Use the [tester guide](TESTING-3.3.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
