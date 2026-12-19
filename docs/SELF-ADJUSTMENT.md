# Self-adjustment: what Relay changes by itself, and how it goes back

Relay keeps an [experience book](EXPERIENCE-BOOK.md): what the recorded runs came to and what they met on the way.
This document is about the first thing that acts on it. It says what Relay may change without being asked, what it
reads to decide, how you are told, and the three ways a change goes back.

The owner's rule for changes Relay makes to itself has four tiers (decided 10 December 2026):

| Tier | What may change | How |
|---|---|---|
| By itself | Memory and procedures, the default routing estimate, who is put on a task, how deep a model thinks | At once, with a way back |
| By itself after a trial | The model for a role, the list of teammates, the wording of a persona | A trial on the regression set, a notice, and an automatic return when it gets worse |
| Only with your consent | A new bot, tools that run commands or write files, anything that adds power | A card with the evidence |
| Never | The security modules, approvals, limits, its own permissions | Rule 3 of [AGENTS.md](../AGENTS.md) |

What is built so far is two changes of the first tier: the depth a model thinks at, and the upkeep of the bots'
memory, with a step of that upkeep that asks a model and is off unless you turn it on.

## The change: a model thinks one step lower

**What is read.** For each model on each connection, its ten newest runs whose guards were counted, its own tasks
and the tasks it did as a teammate apart: thinking that is wasted on a teammate's small task may be what an owner's
planning needs. A run counts against the model when one of its responses spent its whole limit on thinking and said nothing: the guard
`output-recovery`, case `reasoning`. The run itself recovers, by asking again without thinking, but the response it
lost is paid in full, often minutes on a local model, and the next run starts at the same depth and loses one again.

Only the runs since Relay became the version it is now are read (`versionSince` in
`lib/storage/harnessSettings.ts`): what a run met under an earlier version may be what the update fixed. In the
owner's own profile eight unfinished runs of one evening, of a fault that was fixed the next day, still stood
against a bot a week later. The time is noted at the first reading after an update; a profile that has seen no
change of version leaves nothing out.

**When it acts.** The guard acted in at least three of those runs, and there are at least five of them.

**What it does.** New runs of that model in that kind of work, its own tasks or its work as a teammate, think one
step lower:

| Your choice for the model | Runs use |
|---|---|
| Auto, On, High or Max, which think without a cap | Medium |
| Medium | Low |
| Low or Off | Nothing changes |

It never chooses Off: whether a model thinks at all stays your choice. What Medium and Low send is what they send
when you pick them ([THINKING-BUDGET.md](THINKING-BUDGET.md)): on a local llama.cpp server that caps thinking per
request, a thinking budget of 2,048 or 1,024 tokens; on another OpenAI-compatible server, a limit of that size that
the app enforces itself; on Ollama, OpenAI and xAI models, that reasoning level. It is not done for a hosted API
that gets no reasoning parameter unless you pick one, and not for Anthropic, where thinking is always off.

**Your setting is not rewritten.** The change is a record laid over it. The model menu and the connection keep
showing what you chose. The record applies only while your choice is still the one it was made over, and a run that
uses it logs its Reasoning source as `experience`.

**You are told.** Each change raises a notification (the same channel as a schedule that paused itself): "Thinking
of *model* as a teammate: Medium instead of Auto", or "on its own tasks", with the count it was made on.

## How a change goes back

1. **You undo it.** **Settings → Diagnostics → Changes Relay made by itself** lists every change with **Undo**.
   After Undo your own setting applies again and Relay does not make that change again.
2. **You choose a level yourself.** Picking any other level for the model, or for its connection when the model
   has none of its own, ends the record at the next reading. Your choice is used at once.
3. **Relay takes it back.** The runs since a change are counted against the runs it was made on. It is taken back,
   with a notification, when
   - at least two runs since ended badly and their share is at least a quarter above the share before the change.
     A run ended badly when it failed, ran out of budget, ended needing attention, got a concern from Jev, or had
     saved checks that failed. A run you stopped, or one the app's end interrupted, is not counted as bad;
   - or the change did not help at its lowest step: of at least five runs since, at least three, and three in ten,
     still spent a whole response thinking at Low. At Medium the same finding goes one step further, to Low.

A change that did no harm in twenty runs is kept and no longer watched. It still has Undo.

One record a model and kind of work: while a record exists, whatever its state, Relay changes nothing else about
that model's thinking in that work by itself. A record made before the two kinds of work were told apart covers
both. **Forget** removes a record that no longer applies and lets Relay decide afresh.

## What a lesson after a run is kept as

After a run, one bounded request to the bot's own model asks what the run taught (`lib/memory/learning.ts`;
automatic learning, a switch for each bot). A lesson is kept only with an exact quote from a tool result of that
run. Two more rules shape what is kept (`lib/memory/lessonShape.ts`). They follow the experience library of
[Harness²](https://github.com/google-research/harness2), which stores each lesson as a cue, the lesson, its evidence
and a confidence. The confidence was tried here too and taken out again; the trial below says why.

| Rule | What it does |
|---|---|
| A cue | A lesson about how to work (kind `method`) names the shape of situation it applies to, as a pattern that can occur in another task. It is the line `Applies when:` of the note. A method lesson without a cue is not kept. A cue does not count when it only repeats the lesson's topic or text, is shorter than 12 or longer than 160 characters, or takes more than 600 characters together with the lesson. Recall reads a note cue first. |
| A procedure before a note | The request tells the model to keep a way of working of several steps as the run's one procedure. A method lesson of the same answer is not kept when at least 60% of its words are in a procedure that a later run can read, which is one whose source run passed its checks. Beside a procedure that stayed a proposal the lesson is kept, because no run is given a proposal. |

- A workspace fact, a correction of yours and a note about the team need no cue. A cue they have is kept.
- A note the app writes in its own words has no cue: an observed failure, and what was read in a browser, in a file
  or in the record of the checks. The model's wording is not kept there.
- The request also says that an empty answer is expected, that a workspace lesson states the fact itself, and that
  a lesson too general to change anything or too specific to apply again is left out. The app does not check
  whether a model keeps to that.
- Nothing here is tried by running a task again. A lesson stays a hypothesis, and its first words say "recheck
  before reuse". Trying a change on a recorded task before keeping it belongs to the second tier, which is not
  built.
- Notes written before this have no cue and stay as they are.

**Text from outside is no evidence.** A result that is text from outside the conversation is not shown to the lesson
check at all: a fetched page, a web or X search, an MCP server's answer, another Chrome tab, the team board, and the
result of any tool the registry does not know (`outsideEvidence` in `lib/memory/learningEvidence.ts`, by the tool's
own entry in `lib/tools/toolRegistry.ts`). So it supports no lesson, retires no note and is no evidence of a
procedure, in the model's words or as a quote, and an error of such a tool is its text too. The record of the lesson
check in the chat says how many results were left out. Until this, a lesson could rest on such a result in the
model's own words.

- A browser result is kept as an observation in the app's own words, as before, and Jev's review was never evidence.
- A chat with Google sources is not learned from at all, as before.
- Not covered: a result of another tool that repeats outside text, such as the output of a command the model ran
  after it read a page. The app's rule for actions after outside content (`lib/tools/untrustedContent.ts`) is about
  the whole task; the lesson check looks at each result's own tool.

**What is left out is said.** The record of the lesson check in the chat counts the lessons the model proposed that did
not become a note, by why: already known, without a situation, said by the procedure, not supported by its quote, of
a kind its evidence does not allow, not well-formed. A check that keeps less than it did can be seen there.

**A trial with a real model, 18 December 2026.** Twelve finished runs of the owner's were put to the lesson check with
the request as it was in 3.2.0 and with the request above, by one model on two servers (the trial's files are not in
the repository). On each server the newer request proposed fewer lessons (13 against 22, and 18 against 25), left
fewer notes at the end (4 against 10, and 7 against 8) and more often answered with nothing (5 against 2 of 12, and 4
against 0). The runs it answered with nothing were a reminder, a one-line command and the fourth repeat of one task.
Every method lesson came with a cue (17 of 17), so none was lost for want of one. Two faults showed, and both are
changed since:

- A failure that the model called a method lesson was dropped, because a lesson's kind has to go with its evidence,
  and the observed failure went with it. What a failed call printed is now kept as an observed failure whatever the
  model calls the lesson; its words and its cue are still not kept.
- The same lesson came back as another note from a later run of the same kind of task. A lesson is now left out when
  four fifths of its longer words are in a note the bot already has, a method lesson also when three fifths are in a
  method note it has, and the request says not to repeat an existing note in any wording or language. The same lesson
  in another language is still not seen by the app.

The same twelve runs were put to the check again after these two changes. Notes at the end: 5 against 4 on the first
server, 9 against 7 on the second. The observed failure was kept where the case arose, one lesson was left out as
known, and one pair of the same method in two languages remained. The record of what was left out then showed the
largest loss: 6 and 4 proposed lessons, of 11 and 15, whose quote was not found in its evidence. Read against the
evidence of those runs, the ten were right and written or named differently: five joined two exact parts with "...",
two had a real line break or quotation mark where the command's stored output has an escape, and three quoted
another result of the run than the one they named. So the quote check changed (`quoteSupported` and `quoteRun` in
`lib/memory/learningEvidence.ts`):

| A quote may differ from its evidence by | Where |
|---|---|
| Letter case and spacing | Everywhere, as before |
| A JSON escape against the character it stands for | Everywhere |
| An elision, "..." or "…", between parts of twelve characters or more that are each in the evidence, in order | Only where the quote supports a lesson in the model's own words, or a procedure |
| Which result it names | A lesson rests on the result of the run that holds its quote |

Its words still have to be the evidence's own, in order. Where the quote becomes the note's text (an observed
failure, a file, checks or browser observation) and where it retires a note, it has to be one run of the evidence,
because what an elision leaves out can be the word that turns the sentence round; of a quote with an elision the
longest part that is there is kept.

A third pass over the same runs, with the quote check as above: the lessons left out as unsupported fell from 6 and
4 to 1 and 1, and the notes at the end were 6 and 7. What remained was one method kept three times on the second
server, twice in English and once in Czech. The two in English shared 0.62 of their longer words, under the four
fifths; that is where the three fifths for a method lesson against a method note come from, and that rule has not
met a model.

The trial also showed what did not work. The lesson check at first asked the model how sure each lesson was and wrote
the word into the note. The model said high in 24 of 31 lessons and nothing in the app read the word, so it was taken
out again: the request no longer asks for it and a note does not carry it. And no procedure of those runs was a
checked one, so "a procedure before a note" did not act once.

The tests are in `tests/lesson-shape.test.mjs` and `tests/outside-lessons.test.mjs`.

## The upkeep of memory: notes are set aside, never deleted

A bot keeps up to a hundred notes for a workspace and a hundred for all chats. Until this existed nobody looked
after them: a scope filled with repeats and with notes no run was ever given, and a full scope refuses the next
lesson. Once a day, in a moment when no run is working, Relay goes through them (`lib/memory/memoryUpkeep.ts`). It
makes no model request.

| Rule | What is set aside |
|---|---|
| A repeat | Of notes of one bot that say the same (compared without case, spacing and closing punctuation), all but one. Kept is your own note, else one shared with the project, else the newest. A note for all chats also stands for the same note of a workspace. |
| An unused note in a scope that is filling up | From 70 notes in a scope: notes written, and last supplied to a run, more than 60 days ago, the longest unused first, until the scope is under 70. |

- **Never** a note you wrote, and never a note with a copy in the project's shared knowledge.
- **Nothing is deleted.** A note is moved to an archive as it was. **Settings → Identity & memory → Memory** lists
  what was set aside for the bot, each with the reason, **Restore** and **Delete**. Restore puts the note back with
  its words, dates and source chat; it is refused, and the note stays set aside, while a note of the same name
  exists or the scope is full, so it never overwrites anything.
- **Five notes a pass at most**, repeats first, so one pass cannot empty a memory.
- **You are told** by a notification that says how many notes and why, and no word of any note.
- Forgetting what a chat taught, when you delete the chat, also forgets the notes of it that were set aside, and a
  note that was merged from one of its notes (below).
- The lesson check after a run could already retire a note of the agent's that the run's own evidence
  contradicted, and deleted it. It now sets the note aside the same way, with the reason "what a later run found
  contradicted it", so that this change of memory can be taken back too. That check has its own switch (automatic
  learning, for each bot) and is not part of the daily pass.

What it cannot do: retire a note a newer one contradicts. "Supplied to a run" is read from the runs that are still
kept: a note last supplied in a chat you deleted looks unused.

## Merging notes that say nearly the same: one request to the bot's model, off unless turned on

Two notes that say the same in different words are not a repeat by the rule above, and both keep a place. Telling
that they say the same needs a reading, so this step is the first request Relay sends to a model by itself, outside
any run (`lib/memory/memoryMerge.ts`). It is yours to turn on: **Settings → Agent → Advanced settings → Let the
memory upkeep merge similar notes with the bot's model** (`mergeSimilarNotes`). It also needs **Let Relay adjust
itself from experience**, the switch of the upkeep itself.

- **Which notes.** Notes the agent wrote that have no copy in the project's shared knowledge. Two of one bot and one
  scope are a pair when they share at least half of their words: the words both have, over the words either has.
  Two lessons kept after a run are a pair only when their first lines name the same kind, and a lesson never pairs
  with a note that is none.
  The measure and the half are a choice, not a finding. A note is in one pair a pass.
- **One request a pass.** After the daily pass, for the bot and scope with the most pairs whose model can answer
  now: one bounded request without tools, to that bot's own connection and model, with the two texts of each pair
  and nothing else. A merge is one of the pass's five changes, so a day on which the rules moved five notes asks
  nothing.
- **Only the notes' own sentences.** The model answers with the text that could stand for both notes. Every sentence
  of it must be a sentence of one of the two, apart from case, spacing and closing punctuation, and what is saved is
  put together from the notes' own sentences. A sentence the answer leaves out must share half of its words with a
  sentence it keeps; otherwise a fact was dropped. An answer that fails either test, is longer than a note may be,
  or names a pair it was not asked about, changes nothing.
- **Nothing is deleted.** Both notes go to the archive with the reason "merged" and the note that stands for them.
  Where one of the two already says it all, that note stays as it is and only the other is set aside. Otherwise a
  new note replaces both, named after both ("newer / older"), so **Restore** puts each note back under its own name;
  to take a merge back, restore both and forget the note that replaced them.
- **A pair is asked about once.** A pair the model left alone, or whose answer was refused, is not asked about again
  until one of its notes changes. A request that failed, or an answer that is not what was asked for, is asked again
  on a later day.
- **When it does not ask.** The switch off, the upkeep's switch off, work without you paused or its hour full, a run
  working, a bot without a connection and model of its own, and a model that would have to load first. A server on
  this machine or network is asked only when it lists the model and does not list it as sleeping, unloaded or
  loading. An Ollama server is never asked: its list names what is installed, not what is loaded. A server that
  lists a model it has not loaded without saying so cannot be told apart.
- **How it is counted.** The request waits behind every request someone is waiting for, as a scheduled run's does,
  and counts toward the hourly limit of work without you. It is recorded without a run, as `memory_maintenance`,
  with the connection, the model, the tokens the server reported and how it failed; no prompt and no answer
  (`upkeep_requests`, `lib/team/taskCoordinator.ts`; `withUpkeepUsage`, `lib/team/taskUsageContext.ts`).
- **You are told** by a notification that says how many pairs, and no word of any note.

Not measured: whether a given model copies sentences word for word often enough for this to merge anything, and
whether half of the words picks the right pairs. No request to a real model was made for it.

## Forgetting a chat whose note was merged

Deleting a chat with **Also forget what was learned here** promises that nothing it taught can be read again. A note
has one source chat, and the note made of two took the newer note's. Forgetting the other chat removed that chat's
own note from the archive and left its sentences in the merged note: in the bot's memory, in the memory files, in a
copy in the project's shared knowledge and in the backups (review of 2026-12-18).

- **A merged note belongs to every chat it came from.** The chats of both notes are kept on record for the new
  note, and with them the chats those notes were themselves merged from (`agent_memory_sources` in
  `lib/storage/db.ts`). The record is by the note, so it holds while the note is set aside and after it is
  restored, and for as long as the note exists: also after the note is rewritten, because nothing says how much of
  the merged text the new text keeps. A note that was kept as it was, because it already said it all, holds no word
  of the other and stays its own chat's.
- **Also when you rewrote the note yourself.** **Edit** in Settings → Identity & memory keeps the note and its
  record and makes it your note, with no source chat. Forgetting any of the chats it was merged from still removes
  it, with the words you typed: a corrected word leaves the chats' sentences in it, and Relay cannot tell that from
  a note you wrote anew, so in doubt it forgets. The delete dialog counts the note, and names it when it is among
  the first five, before anything is removed, and a chat deleted without the tick takes nothing along. The notes
  that were set aside for it then stay set aside (below). A note that was never merged differs: once you rewrote
  it, it is no chat's, and no chat's deletion removes it (below).
- **Forgetting any of those chats removes it**: from memory or from the notes set aside, with its copy in the
  project's shared knowledge, from the memory files, and from every backup the chat is also removed from. The
  delete dialog counts it for each of its chats. A chat deleted without forgetting is taken off the record, as a
  note's own source is cleared: what it taught stays.
- **What the other chats taught comes back, as it was before the merge.** Their own notes were set aside for the
  merged one and hold no word of the forgotten chat. They return to memory as **Restore** would put them, with
  their words, dates and source chat, the newest first, and stay set aside while a note of the same name exists or
  the scope is full. A note that was set aside because another already said it all returns the same way when that
  other is forgotten with its chat. This happens only when the forgotten note was in use, in memory or through the
  note it was merged into: a merged note that the upkeep had itself set aside as unused, as a repeat or as
  contradicted stood for nothing, and the notes behind it stay in the list, where **Restore** still works.
- **Not after the merged note was changed.** A merged note that was written again after the merge, by you with
  **Edit** or by a run in a later chat, may have corrected what the notes behind it say, and Relay keeps no copy of
  what it said before the change. Returned by themselves, those notes would put the corrected sentence back into
  the bot's memory and its memory files without a word to you. So the merged note is forgotten as it was last
  written, and the notes behind it stay set aside: the bot's memory then holds nothing of them until you press
  **Restore**, which puts each back as it was before the merge. This is the same whoever changed the note, also
  when the chat you forget is the one that did, because an earlier change cannot be told from the last one. Until
  merged notes were forgotten with their chats, no note that was set aside returned by itself; after a change that
  is still so. Where a merged note was merged again, a note returns only while every note between it and memory is
  as the merge wrote it. A changed note is told by its date of change: a note the merge made was written in the
  moment the others were set aside for it, and a note that was kept as it was is older (`returningNotes` in
  `lib/storage/db.ts`). A backup the chat is removed from is treated the same, by its own dates.
- **A run's journal does not list a merged note** among the run's lessons, although the note names a message of that
  run as its source: a journal written again after the merge would otherwise keep the other chat's sentences.
- **Notes merged before the record existed** (merging was in the source for one day before it, and in no release)
  get their record from the archive, once, the first time a version that keeps the record opens the database. A
  backup made before is cleaned by what its own archive says. A note set aside as merged names the note that stands
  for it. That note is taken for a merged one when it was written or changed no earlier than the other was set
  aside: a note kept as it was is older. What the archive cannot tell:
  - The chat of a note that is no longer set aside, because it was restored, deleted from the list, or forgotten
    with its chat before this existed. The merged note is not found by that chat and keeps its sentences.
  - A note that was kept as it was and changed afterwards looks like a merged note that was changed. It is taken
    for a merged one, so forgetting the chat of the note set aside for it removes it.

What this does not reach, as before: a note that was never merged has one source, the chat that wrote it last. One
that a later run rewrote under the same name has only that run's chat, and one that you rewrote in Settings has
none, so forgetting the chat it first came from leaves it, with whatever the new text kept of the old. And what a
run in another chat was given from memory stays in that chat, where the model may have repeated it.

## The switch, and what stops it

**Settings → Agent → Advanced settings → Let Relay adjust itself from experience** (`adjustFromExperience`), on
unless you turn it off. Off, nothing is changed and no record applies; the records stay, and apply again when it is
turned back on.

While work without you is paused (the Tasks panel), nothing new is changed, no change goes a step further and memory
is not gone through. A change that made runs worse is still taken back.

The book is read on the scheduler's tick: a minute after the app starts, then every ten minutes. Memory is gone
through once a day, never in the first ten minutes after the app starts; the date is stored, so a restart does not
repeat it.

## Recorded moments: the request a guard acted on

The experience book counts that a guard of the run loop acted. A recorded moment is the case itself: the request the
run had sent when a guard acted on the response to it (`lib/review/recordedMoments.ts`). It is the first
step toward the second tier, trying a change before it is made: `scripts/request-replay.mjs` can send a moment again,
as it was and with a change ([AGENT-BENCHMARK.md](AGENT-BENCHMARK.md)). Nothing in the app tries anything yet, and
keeping a moment sends no request.

| | |
|---|---|
| Which responses | Those the output recovery acted on: the limit spent on thinking (`reasoning`), an answer cut off (`prose`), a tool call cut off (`tool`), a thought ended at the app's thinking limit (`thinking-limit`). And an answer the app held back because the task was not finished (`completion-blocked`). Only on connections of the OpenAI-compatible kind, which is what the replay sends to. |
| What is kept | The request as it went over the wire (messages, persona, tools, model, limits), with the keys Relay knows masked, and which run, chat, bot, connection, model and guard it is of. Never a header, so never a key, and never the response. |
| Where | One file a moment in the folder `moments` of the agent's home, in the format of `scripts/request-recorder.mjs`. Not in the database. |
| How many | The newest 40, none older than 30 days, and none of a request over 1.5 million characters. |
| When it goes | With its chat when the chat is deleted. With its run when an exchange is taken back, at the next daily pass at the latest. Those kept until then within a day of turning the switch off, also when it is on again by then. |
| When none is kept | Of a request sent while **Let Relay adjust itself from experience** is off, and for a chat with Google sources. |

The run loop only marks the request, which is held in memory with the last request of four runs
(`lib/models/sentRequest.ts`). The scheduler's tick writes the file within seconds, so a moment marked just before
the app closes is lost.

**The switch is asked when the request is sent.** The provider hands a request over only while the switch is on
(`lib/models/provider.ts`). A request that went out while it was off is not held in memory, so no later tick can
write it, whatever the switch says by then. Saving the settings with the switch off lets go at once of everything
held, the last request of each run and the marked ones, and stores the time (`saveHarnessSettings` in
`lib/storage/harnessSettings.ts`, the setting `adjust.off_at`). The daily pass, which is also the first tick after
the app starts, removes the moments of requests sent up to that time: all of them while the switch is off, and those
from before it once the switch is on again. Turning the switch off and on again between two passes therefore
removes what was kept all the same, and the app closing before the pass does not lose it. It is the same switch as
for the changes above, on unless you turn it off.

**A moment is of one model call.** The provider holds a request under the record the run loop keeps of that one call
(its telemetry, `ModelCall` in `lib/models/sentRequest.ts`), and a guard names the call whose response it acted
on. It finds the request of that call or nothing. After a handoff from a bot on an OpenAI-compatible connection to a
bot on Anthropic or native Ollama, whose requests are not held, the run still holds the sender's last request. A
guard that acts on the recipient's response does not take it, and no file is written: a moment never names one bot
and holds another's request. The requests the app makes beside a run's turns (a summary for the prompt, a title, a
lesson) are not held and replace nothing.

The tests are in `tests/recorded-moments.test.mjs`, `tests/recorded-moments-switch.test.mjs` (the switch) and
`tests/recorded-moments-call.test.mjs` (the call).

## What it cannot do

- It reads counts, not causes. A model that got hard tasks spends more responses thinking; lowering its cap bounds
  the time, not the difficulty, and a capped model can answer sooner and wrongly. That is why the runs after a
  change are watched, and why every number here is a choice rather than a test of significance.
- A run is counted for the model it started on, also when a handoff inside it moved the work to another bot's model.
- Delegated work is one kind: a coding worker, a teammate that writes files and one that only reads share a level.
- Runs from before guards were counted, and runs of chats deleted before 2026-12-15, have outcomes only and are
  not read. A run of a chat deleted since then is kept with what it met and counts like any other
  ([TEAM-OUTCOMES.md](TEAM-OUTCOMES.md), "Runs of deleted chats").
- A version is known by its number. A preview build that carries the number of the release before it is the same
  version, so what was fixed between two builds of one number still counts until the number changes.
- Nothing here touches a limit, an approval, a permission or a security module, and no change adds power.

## Where the code is

| Concern | Module |
|---|---|
| The record: its shape, states and limit, without storage | `lib/storage/selfAdjustments.ts` |
| Reading and writing the list, the switch | `lib/storage/harnessSettings.ts` |
| Deciding a change, counting the runs since, taking it back, the notices, Undo and Forget | `lib/review/selfAdjust.ts` |
| The level a run uses | `lib/models/modelReasoning.ts` (`runReasoning`) |
| The scheduler's call | `lib/team/scheduledTasks.ts` (`tickTasks`) |
| The upkeep of memory: its rules and the daily pass | `lib/memory/memoryUpkeep.ts` |
| The upkeep's model step: pairs, the request, what an answer may change | `lib/memory/memoryMerge.ts` |
| A request the app makes outside a run: its queue class and its record | `lib/team/taskUsageContext.ts` (`withUpkeepUsage`), `lib/team/taskCoordinator.ts` (`upkeep_requests`) |
| The archive: setting a note aside, restoring, deleting | `lib/memory/agentMemory.ts` (`agent_memory_archive`), `app/MemoryArchive.tsx`, the memory route |
| What a chat taught and forgetting it, in the database and in a backup; the chats a merged note came from | `lib/storage/db.ts` (`conversationLessons`, `lessonForgets`, `agent_memory_sources`), `lib/storage/dbBackup.ts` (`removalPlan`) |
| The list and the switch in Settings | `app/SelfAdjustments.tsx`, `app/UnattendedWorkSettings.tsx`; Undo and Forget go through the tasks route, with Pause and Stop everything |

The records are stored with the settings (`self.adjustments`), so every backup holds them. They hold names, levels
and counts, and no text of any task.

## Tests

`tests/self-adjust.test.mjs`: the steps and that Off is never chosen; when a change is made and when the counts are
too thin; where nothing is changed (no step left, a server whose parameter is not known, a connection that is gone);
one record a model; the runs since a change and only they; the automatic return on worse runs, with what counts as a
bad run; the further step and the return at the lowest one; kept after twenty runs; the user's later choice ending
the record; the pause; the stored list; and, through a real database, the change from recorded runs to the level the
next run uses, the notice, Undo and Forget through the route, the automatic return, the switch, and the tick.

`tests/memory-upkeep.test.mjs`: what counts as the same words; which note of a repeat is kept; a note for all chats
against a workspace's; the unused rule at, under and over seventy notes; five notes a pass; a note set aside and
restored unchanged; that only an agent's unshared note can be set aside; Restore refused instead of overwriting; a
source chat deleted meanwhile, and a chat forgotten on purpose; the recall records; the pass, its notice and the
memory file; the daily tick with a working run, the pause and the switch; and the Settings route.

`tests/memory-merge.test.mjs`, with a scripted model: the measure and the sentences; which notes pair; what an answer
for a pair amounts to (a note kept, a merge in the notes' own wording, a word of the model's own, a dropped fact, too
long, empty); a merge with its archive rows, notification, recorded request and Restore; the same input twice; a pair
asked about once; an answer that is no JSON and a request the server fails; a note changed while the model answered;
five pairs a pass and what the day's rules leave; the switch, the pause and the full hour; a model that would have to
load, a bot without a model, a working run, a server that is down; another bot's pairs; the tick; the settings route.
`tests/upkeep-requests.test.mjs`: the record of such a request, its count in the hour, and its place in the queue.

`tests/memory-merge-forget.test.mjs`, through the route that deletes a chat: the merge by a scripted model and the
older chat forgotten; the older and the newer chat of a merged note; a note merged twice, for each of its three
chats; what the delete dialog is told; a note kept as it was; the copy in project knowledge and the memory files; a
run's journal written again after the merge; a merged note set aside, and set aside and restored; a note that
cannot return over a note of its name or into a full scope; nothing forgotten without the tick, in the app and in a
backup; a chat deleted without forgetting, and the other chat forgotten after it, with a backup that held both; a
merged note rewritten later, by a run in another chat and by the user in Settings (a word corrected, and words of
the user's own); a sentence corrected in the merged note by the user and by a later run, which does not return
with the notes behind it, in the app and in a backup, and Restore afterwards; a note merged twice with a changed
note on the way to memory; the chat that made the change forgotten, for a merged note and for a note kept as it
was; a backup made with the record and one made before it, cleaned and restored; and notes merged before the
record existed, once and twice, with what cannot be told apart.
