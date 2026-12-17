# Team outcomes: how bots and models did

`scripts/team-outcomes-report.mjs` reads a profile database you name and reports how each bot and model did, by
the role it worked in and the kind of task. It is a measuring stick for changes to how a team is staffed: nothing in
the app reads it, and it recommends nothing. The decisions about routing that Jev makes have their own report
([JEV-OUTCOME-MEASUREMENT.md](JEV-OUTCOME-MEASUREMENT.md)); this one starts from the runs. The experience book
([EXPERIENCE-BOOK.md](EXPERIENCE-BOOK.md)) reads the same rows and adds what each run met on the way.

## Run it

```powershell
node scripts/team-outcomes-report.mjs --db C:/test/profile/spark-chat.db --out C:/test/team-outcomes.json
```

- The database is always named with `--db`; the command never looks for an installed profile. It opens the file
  read-only and reads in one transaction. It calls no model or service and creates no table.
- It prints a table for reading. `--out` also writes the full report as JSON, and `--json` prints the JSON instead
  of the table.
- `--since` is a Unix timestamp in milliseconds. `--limit` is a number of tasks (default 1,000, at most 10,000): the
  newest tasks, each with all of its runs, so a task is never counted by half. `truncated` says that older tasks
  were left out.
- A database from before tasks were recorded returns `measurementAvailable: false`, not zero runs.

## What a row is

`teamRunRows` (`scripts/team-outcomes-core.mjs`) returns one row per recorded run of a task.

| Field | Values | Read from |
| --- | --- | --- |
| Bot | ID and name | The bot recorded with the run (`runs.bot_snapshot`), else the chat's bot |
| Connection, model | As the run used them | `runs.endpoint`, `runs.model` |
| Role | `owner` | The task's own run (no parent) |
| | `implementation` | A coding worker batch (`coding_workers`) |
| | `specialist` | A delegated run whose receipt lists a file it wrote |
| | `consultation` | A delegated run that wrote no file; a browser screenshot is not one |
| | `worker` | A child run recorded in neither table |
| Kind | `coding` | A coding team was bound to the task (`coding_tasks`) |
| | `artifact` | The task recorded a contract |
| | `answer` | It recorded none |

## What is counted

**By bot, connection, model, role and kind** (`groups`): the runs and how they ended; for an owner the verified
completions and the runs whose checks failed; for a coding worker the batches the coordinator verified and those
that failed its verification; scheduled runs; files written; requests and tokens from the task ledger; and the
total and median time of the runs that ended.

**By kind and staffing** (`staffing`): each task counted once, as `solo`, `consultations`, `specialists` or
`coding_team` by the workers it had. Per group: tasks, those whose latest own run completed, those verified, those
still running, worker runs, and the median requests and wall time of a task.

Verified is `recordedVerifiedCompletion` of the task's latest own run, the same definition as in the Jev report:
saved declared checks that all passed inside that run under the contract the verification was saved for, with no
unsupported completion, semantic concern, unrecovered failure or unsettled operation. Only an owner run can be
verified. A worker hands back: its row says how it ended, and for a coding worker what the coordinator's
verification of its batch found.

## What it does not say

- An association is not a cause. Tasks are not handed out at random, so a bot that gets the hard ones looks worse,
  and a team that was called in for a hard task looks worse than a bot that did an easy one alone.
- Verified means the saved declared checks, not that the whole task is right or that the files are unchanged today.
- A specialist that failed before its first write is counted as a consultation.
- Kind is the recorded workflow, not a judgment of what the request was about.
- Missing usage is unknown, not zero. Token sums are partial when `requestsWithCompleteUsage` is below `requests`.
- Runs of deleted chats are counted from what the app kept of them at deletion (below). A chat deleted together
  with what the bots learned from it, with that record switched off, or before it existed, is not in the numbers.

## Runs of deleted chats

Deleting a chat deletes its runs. A user who tidies trial chats away then had nothing left to measure a team by, so
since 2026-12-06 the app keeps how those runs went, as counts, in the table `team_outcome_archive` of the profile
database (`archiveTeamOutcomes` in `lib/storage/db.ts`, called by `deleteConversation` inside the deletion).

- **What a kept row is.** One run: its bot (ID and name), connection and model, the role and kind of task, how it
  ended and when, whether an owner's saved checks passed or a coding batch was verified, how many files a
  specialist wrote, and its requests and tokens. The same fields as a row of the report, computed by the same
  function (`experienceRows` with `conversations`, then `archivableOutcomes`, in
  `lib/review/jevOutcomeEvaluation.ts`).
- **What the run met.** Since 2026-12-15 (the owner's decision of that day) a kept row also says what its run met
  on the way, for the experience book ([EXPERIENCE-BOOK.md](EXPERIENCE-BOOK.md)): the guards of the run loop that
  acted and how often, the tool calls that failed by tool and failure class, how many calls went to tools the run
  was not given, and its counts of retried requests, cut-off responses and compaction steps (`keptDifficulties`,
  the column `met`). Until then that left with the chat, and a profile whose chats are deleted had nothing but
  outcomes to learn from. A row kept before has its outcome only.
- **What it is not.** No ID of the chat, the task or the run, no title, request, answer, file path, error or other
  text. Each kept task gets a number of the archive's own, so a row cannot be led back to what was said. Of what
  a run met only names that the app's code defines are kept: a guard, a failure class, a tool of the app's own.
  A tool of a server the user installed is kept as "other", and a name a model called for a tool the run was not
  given is not kept at all, only how many such calls there were. Jev's verdict on the answer is not kept. What
  a row says is checked again when it is read, so a row holds no more than the reading accepts.
- **When nothing is kept.** A chat deleted together with what the bots learned from it (the choice in the delete
  dialog) leaves no counts either. Nor does any deletion while **Keep outcome counts of deleted chats** is off in
  Settings (`keepTeamOutcomes`); it is on unless turned off, and turning it off deletes the counts kept so far
  (`clearTeamOutcomeArchive`). If the counting fails, the chat is deleted and nothing of it is kept.
- **How much.** At most 20,000 runs (`TEAM_OUTCOME_ARCHIVE_RUNS`); the oldest go first. A backup made before a
  deletion holds the chat, not its counts.
- **In the report.** `readTeamOutcomes` adds the kept rows (`archivedTeamRows`) to those of the chats that still
  exist; `archivedRuns` says how many they are. `--since` counts for both; `--limit` is for the chats that exist.

The archive is there so that a change to routing or to a team can be argued from what happened, not only from the
chats a user happened to keep. Since 2026-12-10 the app reads it in one place: an owner's team card states how the
tasks delegated to each teammate ended in the last 30 days, counted from the delegated runs of the chats that exist
and from the kept ones (`delegatedRunEndings` in `lib/storage/db.ts`; [HARNESS.md](HARNESS.md), "How a teammate's
delegated tasks ended"). The card counts the same runs as delegated that the report does, and only how they ended.

## What the report holds

Bot IDs and names, connection IDs, model names, counts and times. It holds no prompt, answer, title, objective,
file path or error text, and no run or task ID. The archive of deleted chats holds the same and, for the experience
book, what its runs met as names and counts (above).

## Tests

`tests/team-outcomes.test.mjs` builds a profile database with owners, consultations, a specialist and a coding
worker, reads it through a read-only connection and checks the groups, the staffing table, that nothing private is in
the report and that reading creates no table. It also deletes chats and checks that the report keeps its numbers, that
nothing kept names the chat, and when nothing is kept at all; `tests/experience-book.test.mjs` checks what is kept of
what a run met, through the app's own deletion too. `tests/team-benchmark.test.mjs` reads the same rows from runs the
application really made ([AGENT-BENCHMARK.md](AGENT-BENCHMARK.md), the team suite).
