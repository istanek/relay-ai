# The experience book: what the runs came to, and what they met

The experience book is one reading of the recorded runs that says two things: how each bot did on each model in
each role, and what the runs met on the way (a response that had to be recovered, a tool call that failed, a tool
the bot does not have). It is the place where the experience of the agents with Relay itself is added up. Until it
existed that was done by hand, from the log, after something had already gone wrong.

It counts and compares. It never says why and it recommends nothing. What the app decides by it is said at the end.

## Where to read it

- **Settings > Diagnostics > Experience** shows the book of the last 30 days, of the newest 500 tasks at most
  (`experienceMonth` in `lib/agent/diagnostics.ts`, `app/ExperienceView.tsx`). It is part of the Diagnostics
  report, so **Copy report** copies it too.
- **`scripts/experience-report.mjs`** prints the book of a database you name:

  ```powershell
  node scripts/experience-report.mjs --db C:/test/profile/spark-chat.db --days 30 --out C:/test/experience.json
  ```

  The database is always named with `--db`; the command never looks for an installed profile. It opens the file
  read-only, reads in one transaction, calls no model and creates no table. `--days` or `--since` (a Unix
  timestamp in milliseconds) sets where the book starts, `--limit` the number of tasks (default 1,000, the newest,
  each whole). It prints a page for reading; `--json` prints the JSON, `--out` also writes it to a file.

## What is read

`experienceRows` in `lib/review/jevOutcomeEvaluation.ts` returns the rows of the team outcome report
([TEAM-OUTCOMES.md](TEAM-OUTCOMES.md): one row per recorded run of a task, with its bot, connection, model, role,
kind and how it ended) and adds to each what its run met:

| Field | What it is | Read from |
| --- | --- | --- |
| `difficulties.guards` | The guards of the run loop that acted, as `guard` or `guard:case`, and how often | `run_guards`, written by `guardFired` in `lib/storage/db.ts` |
| `difficulties.toolFailures` | Tool calls that failed, by tool and failure class: how many, and how many no later call of the run made good | The run's receipt (`failures`) |
| `difficulties.unknownTools` | Calls to a tool the run was not given, by the name the model called | The receipt's failures that say "Unknown tool" |
| `difficulties.retries`, `cutoffs`, `compactions` | Extra model requests, responses cut off at the output limit and compaction steps | The run's speed record (`RunStats.speed`) |
| `semantic` | Jev's verdict on the run's answer, where it gave one | The receipt's review |

- **Guards.** Each time a guard of the run loop acts, `guardFired` writes the log line it always wrote and adds one
  to the run's count in the table `run_guards` (run, guard, case, hits). A case is the kind of a cut-off response
  (`reasoning`, `prose`, `tool`, `thinking-limit`, `thinking-off`) or the cause of a recovered or unusable one (`empty`, `dropped`,
  `discarded`, `text_call` and so on). The rows go with the run. One guard acts from outside a run:
  `stalled-teammate`, when the app stops a delegated teammate that gave no sign of life
  (`lib/team/stalledTeammate.ts`). It is counted with the teammate's run, not its owner's, with the case `request`
  or `step` for where the run stood.
- **Unknown is not zero.** Guards are counted from the first start of a version that has the table
  (`run_guard_tracking`). A run that started before has `guards: null`, and so has every run read from a database
  without the table. A run without a speed record has `null` for the three counts from it.
- **A call the user stopped** is not a failed call here. A failure whose class is not one of the known ones counts
  as `tool_error`, and a tool name that is not shaped like one counts as `other`.
- **Deleted chats.** The runs the app keeps of a deleted chat (`team_outcome_archive`) are in the book with their
  outcome and, since 2026-12-15, with what they met (the owner's decision of that day; until then that left with
  the chat, and in the owner's own profile 95 of the last 101 runs were of deleted chats, with not one guard left
  to count). Kept are the guards, the failed calls by tool and class with a tool that is not the app's own as
  "other", the number of calls to tools the run was not given without their names, and the three counts of the
  speed record; Jev's verdict is not ([TEAM-OUTCOMES.md](TEAM-OUTCOMES.md), "Runs of deleted chats"). A run kept
  before that has `difficulties: null`, and `keptRuns` says how many those are.

## What the book says

`experienceBook` in `lib/review/experienceBook.ts` is pure: rows in, counts out.

- **`groups`**, by bot, connection, model and role: the runs and how they ended; for a bot's own tasks the runs
  whose saved checks passed, its tasks and those that took more than one attempt (Continue); for a teammate the
  runs that came back with a result (completed, or handed to its parent for review); the runs Jev had a concern
  about; requests; the median time; the runs whose guards were counted and those in which a guard other than a
  routine one acted; failed tool calls, those not made good, and calls to tools the bot was not given.
- **`guards`**: for each guard and case, in how many runs it acted, how many times, and on which models, each with
  the counted runs of that model. Two guards are routine and are listed last, never observed: a coding worker
  handing its batch back at its turn limit or after its verification.
- **`tools`** and **`unknownTools`**: failed calls by tool with the classes they had, and calls to tools a run was
  not given, with the bots that made them.
- **`observations`**: the counts that cross the book's thresholds, each as one sentence. An observation needs 5
  runs (tasks, failed calls) and a share of 3 in 10 (`OBSERVE_FROM`, `OBSERVE_SHARE`); a bot is said to call a tool
  it is not given from 3 such calls (`OBSERVE_UNKNOWN_CALLS`). The kinds:
  - on a model through a connection, a guard acted in so many of its counted runs;
  - a bot's own tasks took more than one attempt, or its own runs ended without completing (a run the user stopped
    and a run still going are not counted against it);
  - a teammate's tasks did not come back with a result;
  - a bot called a tool it is not given;
  - a tool's failed calls were not made good, with the class they most often had.

## What it does not say

- An association is not a cause. Tasks are not handed out at random: a bot that gets the hard ones looks worse.
- A guard that acted is the app correcting course. It says where runs needed help, not that the model was at fault,
  and a run in which a guard acted may have ended well because of it.
- The thresholds are choices, not tests of significance. Five runs are few.
- The book counts its 30 days whatever version of Relay made the runs, so it can show what an update fixed. The
  rule that acts on it reads only the runs since the last update ([SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md)).
- "Not made good" means that no later call of the same run repeated the failed one with success. A run that reached
  its goal another way still counts the failure.
- It holds bot IDs and names, connection IDs, model names, tool names, guard names, failure classes, counts and
  times. No prompt, answer, title, path, argument or error text, and no run or task ID.

## What it is for

The book is step 3 of the plan toward a team that improves from its own experience. The steps that follow read it:
routing and staffing by what a bot did on a model, the upkeep of memory, and a report of what Relay itself should
change. Each of those is a change of its own with its own measurement; the book only has to count the same way for
all of them.

The first reader is built: a model that keeps spending whole responses on thinking thinks one step lower in new
runs, by a change Relay makes itself, announces, lists with Undo and takes back when the runs after it end worse
([SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md)). It reads the same rows as the book, `experienceRows`, and the guard
`output-recovery:reasoning`.

## Tests

`tests/run-guards.test.mjs`: a guard that acts is counted with its run, by guard and case, the count holds none of
the guard's facts, the log line is as before, a guard without a run ends nothing, and a run through the loop with a
scripted model keeps its recovery. `tests/experience-book.test.mjs`: a run's row from a real database, unknown
against zero, what is kept of a deleted chat's runs and what is not, the groups, every kind of observation at and
under its threshold, that nothing private is in the rows, the book or the page, and the report script on a
database it is given.
