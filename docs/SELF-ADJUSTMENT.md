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
- Forgetting what a chat taught, when you delete the chat, also forgets the notes of it that were set aside.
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
  Two lessons kept after a run are a pair only when their first lines name the same kind and the same confidence,
  and a lesson never pairs with a note that is none.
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

## The switch, and what stops it

**Settings → Agent → Advanced settings → Let Relay adjust itself from experience** (`adjustFromExperience`), on
unless you turn it off. Off, nothing is changed and no record applies; the records stay, and apply again when it is
turned back on.

While work without you is paused (the Tasks panel), nothing new is changed, no change goes a step further and memory
is not gone through. A change that made runs worse is still taken back.

The book is read on the scheduler's tick: a minute after the app starts, then every ten minutes. Memory is gone
through once a day, never in the first ten minutes after the app starts; the date is stored, so a restart does not
repeat it.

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
