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

What is built so far is one change of the first tier: the depth a model thinks at.

## The change: a model thinks one step lower

**What is read.** For each model on each connection, its ten newest runs whose guards were counted. A run counts
against the model when one of its responses spent its whole limit on thinking and said nothing: the guard
`output-recovery`, case `reasoning`. The run itself recovers, by asking again without thinking, but the response it
lost is paid in full, often minutes on a local model, and the next run starts at the same depth and loses one again.

**When it acts.** The guard acted in at least three of those runs, and there are at least five of them.

**What it does.** New runs of that model think one step lower:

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
of *model*: Medium instead of Auto", with the count it was made on.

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

One record a model: while a record exists, whatever its state, Relay changes nothing else about that model's
thinking by itself. **Forget** removes a record that no longer applies and lets Relay decide afresh.

## The switch, and what stops it

**Settings → Agent → Advanced settings → Let Relay adjust itself from experience** (`adjustFromExperience`), on
unless you turn it off. Off, nothing is changed and no record applies; the records stay, and apply again when it is
turned back on.

While work without you is paused (the Tasks panel), nothing new is changed and no change goes a step further. A
change that made runs worse is still taken back.

The book is read on the scheduler's tick: a minute after the app starts, then every ten minutes.

## What it cannot do

- It reads counts, not causes. A model that got hard tasks spends more responses thinking; lowering its cap bounds
  the time, not the difficulty, and a capped model can answer sooner and wrongly. That is why the runs after a
  change are watched, and why every number here is a choice rather than a test of significance.
- A run is counted for the model it started on, also when a handoff inside it moved the work to another bot's model.
- A change is per model and connection, not per role: a model that thinks too long as a teammate and usefully as an
  owner gets one level for both.
- Runs from before guards were counted, and the runs kept of deleted chats, have outcomes only and are not read.
- Nothing here touches a limit, an approval, a permission or a security module, and no change adds power.

## Where the code is

| Concern | Module |
|---|---|
| The record: its shape, states and limit, without storage | `lib/storage/selfAdjustments.ts` |
| Reading and writing the list, the switch | `lib/storage/harnessSettings.ts` |
| Deciding a change, counting the runs since, taking it back, the notices, Undo and Forget | `lib/review/selfAdjust.ts` |
| The level a run uses | `lib/models/modelReasoning.ts` (`runReasoning`) |
| The scheduler's call | `lib/team/scheduledTasks.ts` (`tickTasks`) |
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
