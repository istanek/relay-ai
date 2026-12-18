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
memory.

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
run. Three more rules shape what is kept (`lib/memory/lessonShape.ts`). They follow the experience library of
[Harness²](https://github.com/google-research/harness2), which stores each lesson as a cue, the lesson, its evidence
and a confidence.

| Rule | What it does |
|---|---|
| A cue | A lesson about how to work (kind `method`) names the shape of situation it applies to, as a pattern that can occur in another task. It is the line `Applies when:` of the note. A method lesson without a cue is not kept. A cue does not count when it only repeats the lesson's topic or text, is shorter than 12 or longer than 160 characters, or takes more than 600 characters together with the lesson. Recall reads a note cue first. |
| A confidence | The model says `high`, `medium` or `low`, and the note's first line says it. The app only lowers it: `high` stands for a run whose acceptance checks all passed and is `medium` for any other. |
| A procedure before a note | The request tells the model to keep a way of working of several steps as the run's one procedure. A method lesson of the same answer is not kept when at least 60% of its words are in a procedure that a later run can read, which is one whose source run passed its checks. Beside a procedure that stayed a proposal the lesson is kept, because no run is given a proposal. |

- A workspace fact, a correction of yours and a note about the team need no cue. A cue they have is kept.
- A note the app writes in its own words has neither a cue nor a confidence: an observed failure, and what was read
  in a browser, in a file or in the record of the checks. The model's wording is not kept there.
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
- Forgetting what a chat taught, when you delete the chat, also forgets the notes of it that were set aside.
- The lesson check after a run could already retire a note of the agent's that the run's own evidence
  contradicted, and deleted it. It now sets the note aside the same way, with the reason "what a later run found
  contradicted it", so that this change of memory can be taken back too. That check has its own switch (automatic
  learning, for each bot) and is not part of the daily pass.

What it cannot do yet: merge notes that say nearly the same in different words, or retire a note a newer one
contradicts. Both need a model's reading. "Supplied to a run" is read from the runs that are still kept: a note
last supplied in a chat you deleted looks unused.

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
