# Team outcomes: how bots and models did

`scripts/team-outcomes-report.mjs` reads a profile database you name and reports how each bot and model did, by
the role it worked in and the kind of task. It is a measuring stick for changes to how a team is staffed: nothing in
the app reads it, and it recommends nothing. The decisions about routing that Jev makes have their own report
([JEV-OUTCOME-MEASUREMENT.md](JEV-OUTCOME-MEASUREMENT.md)); this one starts from the runs.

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
- Deleting a chat deletes its runs, so history the user tidied is not in the numbers.

## What the report holds

Bot IDs and names, connection IDs, model names, counts and times. It holds no prompt, answer, title, objective,
file path or error text, and no run or task ID.

## Tests

`tests/team-outcomes.test.mjs` builds a profile database with owners, consultations, a specialist and a coding
worker, reads it through a read-only connection and checks the groups, the staffing table, that nothing private is in
the report and that reading creates no table. `tests/team-benchmark.test.mjs` reads the same rows from runs the
application really made ([AGENT-BENCHMARK.md](AGENT-BENCHMARK.md), the team suite).
