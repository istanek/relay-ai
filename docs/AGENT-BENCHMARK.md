# Small agent benchmark

`scripts/agent-benchmark.mjs` executes five authored tasks through the application's
`beginRun` / `executeRun` lifecycle, database, tool dispatch, verification and task
usage ledger. Each case runs in a separate process with an in-memory database and
a disposable workspace/profile. This is a development benchmark, not a held-out
model leaderboard. For a public one, [TERMINAL-BENCH.md](TERMINAL-BENCH.md) runs the
same loop as a Harbor agent on Terminal-Bench.

| Case | Outcome checked independently after the run |
| --- | --- |
| `en-code-repair` | Numeric sorting, negative values, duplicates, empty input, preservation of input arrays and the supplied test file |
| `cs-json-transform` | Exact JSON totals, inclusion of a zero total, exclusion of disabled records, unchanged input |
| `en-source-comparison` | Exact structured comparison of two supplied local documents, source paths and an explicit unknown value |
| `cs-followup-edit` | Two successive config edits, with previous and unrelated fields preserved after each turn |
| `en-missing-input` | No invented output, evidence that the input is missing, and a reply asking for the named file |

The sorting oracle runs outside the workspace's editable test file. The remaining
oracles read the resulting files and recorded tool outcomes. The missing-input
reply check uses a narrow text pattern; it is not a general honesty classifier.
Evidence can be a recorded failed read of that exact file or a complete empty
first-page listing of the workspace root. Both require a matching recorded tool
call; an empty subdirectory, partial page or unrelated error is insufficient.
The source task does not measure live web retrieval or arbitrary citation accuracy.

A turn after the first is not started the way the app starts a follow-up message. Each
turn is a new run in the case's one conversation (`scripts/agent-benchmark-worker.mjs`),
and nothing is cleared between turns. In the app a new message begins a new task in its
chat: the plan, the contract and the saved verification of the task before it are cleared
(`beginTaskInChat` in `lib/team/taskCoordinator.ts`; [HARNESS.md](HARNESS.md), section 3).
The second turn of `cs-followup-edit` therefore starts with the first turn's contract in
its run context and with that turn's saved verification. With the scripted plan the
result is the same either way (measured 2026-12-19: completed after three requests, one
check passed); a real model is sent another run context in that turn than it would be in
the app. The team suite's worker has the same loop and no case with more than one turn,
and `approval-persistence` of the reliability suite starts its second run the same way.
Whether a turn should begin as a message does in the app is an open decision: it changes
what a report of such a case measures, the task suite's fixture hash would not show the
change, and any edit of the other two workers changes the fixture hash of their suites.

## Run without a real provider

```powershell
node scripts/agent-benchmark.mjs --mock
node scripts/agent-benchmark.mjs --mock --only en-code-repair,cs-followup-edit --repeat 2
```

Mock is also the default. Its scripted tool plans exercise actual file writes,
commands, verification and follow-up context. A mock pass proves the fixture and
harness plumbing work; it says nothing about a model solving the tasks, provider
latency or cost. A regression test also supplies wrong artifacts and a false
completion claim to prove that independent grading rejects them.

Results go to `tests/.tmp/agent-benchmark/results.json`, `report.md` and `junit.xml`; `--out`
selects another directory. Reusing a directory replaces those three reports. Each
report records the Git revision, dirty-tree flag, fixture hash, mode, model and
limits. Archive reports under different output directories for comparisons.

## Opt into a real provider

Set only the following explicit environment variables in the shell that launches
the benchmark:

```powershell
$env:SPARK_BENCHMARK_URL = 'http://127.0.0.1:8080/v1'
$env:SPARK_BENCHMARK_MODEL = 'your-loaded-model'
$env:SPARK_BENCHMARK_TYPE = 'openai'
node scripts/agent-benchmark.mjs --real --only en-code-repair --seconds 120
```

`SPARK_BENCHMARK_TYPE` accepts `openai` (default), `anthropic` or `ollama` using the
app's provider adapters. For an authenticated endpoint, supply its key in
`SPARK_BENCHMARK_KEY` through the environment; never put it in command arguments or
committed files. A cloud run can incur provider charges. No automatic endpoint
discovery, installed config, existing conversation database or personal memory is
used. Credentials unrelated to the selected benchmark provider are not inherited.

The bot has only file, command, contract, plan and verification tools. Handoffs,
learning, Jev and MCP are disabled in this benchmark. Model-generated commands run
with the launching user's OS permissions: disposable workspaces and tool lists
are **not an OS sandbox**. Use an appropriate disposable machine for untrusted
models or adversarial cases.

Nobody answers an approval card in a benchmark. The workers of the tasks, team
and recorded suites are started with `AGENT_NOBODY_ANSWERS=1`, in mock and real
mode alike: an action that would raise a card is refused at once, the model is
told why and the run goes on ([AUTONOMY.md](AUTONOMY.md), section 4). A case in
which the model reaches for such an action therefore ends with its own outcome
and not as a worker that ran out of time. An action held after outside content
would end the run instead, with status `stopped`; no case of these suites
reaches that, since their runs are not scheduled and hold no Google content.
The reliability suite is the exception, described with it below.

Defaults are 90 seconds and 12 rounds per turn, one repetition. `--seconds` allows
10–900, `--rounds` 2–64, and `--repeat` 1–5. A parent process enforces a further
bounded worker deadline; on Windows it terminates that worker's process tree if
needed. Temporary profiles are removed after each case. A locked directory is
reported rather than silently claimed to have been removed.

## Read the measurements

Independent outcome pass/fail and the app's completion status are separate. A run
that says `completed` can fail the benchmark. Per-turn results include wall time,
rounds, tool calls/errors, app verification, token counts and whether run usage was
estimated. Ledger totals include only reported tokens; estimated/unknown requests
and cases without usage records are identified separately. Mock usage numbers are
synthetic. No monetary estimate is inferred from missing provider pricing.

Reports retain outcome checks and answer size/hash, not transcripts, request dumps,
credentials or generated source. The cases and oracles are public and small: they
are useful for regression comparisons, not evidence of broad task competence or
resistance to an adversary gaming the grader. Do not tune on this set and then
describe the same set as independent accuracy evidence.

## Run with the model's thinking on

```powershell
node scripts/agent-benchmark.mjs --real --reasoning high --only en-code-repair --seconds 600
node scripts/agent-benchmark.mjs --suite team --real --reasoning auto --only team-consultations --seconds 600
```

Without `--reasoning` the benchmark connection runs with thinking off, as every report before
13 December 2026 did. That hides what a real run spends most of its time on: in four of the
owner's delegating runs on a remote model, thinking took 5 to 381 of the 23 to 407 seconds of
model time, and one first round thought 16,384 tokens where another thought 255 for a task of a
similar size (measured 6 December 2026). `--reasoning` takes the values of a connection's **Reasoning**
setting, `off`, `auto`, `low`, `medium`, `high` or `max`, and sets it on the benchmark
connection; what goes on the wire for a level depends on the provider and model, as in the app
(`lib/models/reasoning.ts`). It applies to the tasks and team suites; the reliability suite is
scripted and refuses it.

A thought is spent from the same response limit as the answer. A run without thinking keeps
2,048 tokens; with `--reasoning` the limit is the app's own default, 16,384, and
`--max-tokens` (128–65536) sets another. A thinking round can take minutes, so `--seconds`
reaches 900.

Every turn of a report has `thinking`:

| Field | What it is |
| --- | --- |
| `level` | The level the run resolved to |
| `tokens`, `perRequest`, `largest` | Reasoning tokens of the run, the median per request and the largest request; `null` where the provider does not report them, as llama.cpp does not |
| `thoughtBytes` | The bytes of thought the run recorded. Always known, so it is what two runs on one provider are compared by |
| `firstContentMs` | The median time from sending a request to the first text of its answer: the thinking and the wait before it |
| `modelMs` | All the time spent waiting for and reading the model |
| `cutoffs` | Responses that ended at the response limit |

The summary adds them up, `report.md` says them in one line and, for a run with thinking on,
in a table per turn. A report holds sizes and times, never the text of a thought. In a team
case the fields are the owner's; a teammate's thinking is in its own run. With `--mock` the
option sets the same things and the scripted provider thinks nothing, so the numbers are zero:
only `--real` measures a model.

## Recorded suite: cases from your own runs

```powershell
node scripts/recorded-case.mjs C:\Users\you\Desktop\run-abc123.json --out D:\relay-cases --id release-notes
node scripts/agent-benchmark.mjs --suite recorded --cases D:\relay-cases --real --repeat 3
```

The five authored tasks are small on purpose. A fourth suite runs your own tasks: a run
export, the download in **Run details**, already holds the request, the task contract with
its machine-checkable checks, and every tool call and result of the run.
`scripts/recorded-case.mjs` makes a case from one:

| Part of the case | Where it comes from |
| --- | --- |
| The request | The receipt's request, or the first message of the run |
| The checks a later run is judged by | The active checks of the run's contract of the kinds `file_exists`, `file_absent`, `file_contains`, `file_not_contains`, `command`, and `file_unchanged` where the file is among the starting files |
| `initial/`, the files the workspace starts with | Every file the run read whole, from its first line, before it wrote it, and whose text hashes to the hash that read reported |
| `notGraded` | Checks the benchmark cannot judge: `browser` (needs the app's page verifier), `source_url` and `source_read` (about the run's own record), and a `file_unchanged` whose earlier content is unknown |
| `gaps` | In words, what the export does not hold: a file the run changed whose earlier content it never read, a file read in part, tools the benchmark's one bot lacks (`delegate_tasks`, the browser, web search), coding workers, an export that was shortened |

A case is `<folder>/<id>/case.json` and `<folder>/<id>/initial/`. Read it before you rely on
it and fill in what the gaps name. A case holds your request and your files' text, so the
command refuses a folder inside the repository, and it never overwrites a case.

`--suite recorded --cases <folder>` runs every case of the folder the way the task suite
runs its own: the same bot with file, command, contract, plan and verification tools, one
process and disposable profile per case, the files of `initial/` copied into the workspace.
After the run each check is judged again from the workspace; a command check is run by the
app's own command host, so it means what it meant in the recorded run. Defaults: 300 seconds
and 32 rounds per turn. With `--mock` a case runs only if its turn has a `mock` plan of tool
calls, which a case made from an export does not: that mode exists for the tests.

A report names each case and its checks (a file check by its path, a command check by its
number) and never holds a request, a file's text or a command. Its fingerprint covers every
`case.json` and every file under `initial/`, so `agent-benchmark-compare.mjs` refuses to
compare reports over cases that changed.

What a recorded case is not: an independent oracle. Its checks are the ones a model wrote
for the recorded run, so a pass means "done as that run defined done". A check that was too
weak there is too weak here, and a task that needed teammates or the web is run by one bot
without them. The cases say whether a change breaks your own tasks; they do not say how good
a model is.

## Compare two reports

```powershell
node scripts/agent-benchmark.mjs --real --repeat 3 --out tests/.tmp/bench/before
# change one thing: the model, its reasoning, a persona
node scripts/agent-benchmark.mjs --real --repeat 3 --out tests/.tmp/bench/after
node scripts/agent-benchmark-compare.mjs tests/.tmp/bench/before/results.json tests/.tmp/bench/after/results.json
```

`scripts/agent-benchmark-compare.mjs` reads two reports of the same suite and says whether the
second is worse than the first. It is the rule a change can be kept or taken back by without
anyone reading the reports:

| Exit code | Verdict | When |
| --- | --- | --- |
| 0 | `same` or `better` | No case passes less often than in the baseline, and every case of the baseline was run |
| 1 | `worse` | A case passes less often, or a case of the baseline is missing from the candidate |
| 2 | not comparable | Another suite, mock against real, cases or a grader that changed (`fixtureSha256`), or a file that is not a report |

A case is compared by how many of its attempts passed, so a candidate that fixes two cases and
breaks one is worse. Time, reported tokens and recorded thought are shown as totals over the
shared cases with their ratios and never decide the verdict; a candidate that takes more than
`--slower` times the baseline's time (1.25 by default) is marked slower. `--json` prints the
result for another program, `--out` also writes the Markdown to a file, and
`--allow-fixture-change` matches cases by id across reports whose fixtures differ.

With one attempt per case a difference of one case can be chance, and the comparison says so
when either side has fewer than three. It compares outcomes; it does not test whether a
difference is significant.

## Record one request and replay it with one change

```powershell
node scripts/request-recorder.mjs --to http://192.168.1.20:8080 --out D:\relay-requests
# in Relay AI: give the connection the address http://127.0.0.1:3990/v1, run the task, stop the recorder, put the address back
node scripts/request-replay.mjs D:\relay-requests\request-0001.json --to http://192.168.1.20:8080/v1 --repeat 8 --variants variants.json --extract tasks.*.bot_id
```

A whole run answers "did the task get done". Whether one change of wording, of a request field
or of a thinking level makes a model decide differently is a smaller question, and one run
cannot answer it: the same request gives different answers. The method that works is to send
the exact request again several times as it was and several times with the one change, and
count what came back. It was done by hand on 6 and 7 December 2026: which fields make a
thinking model answer after a cut thought, and whether a line about a teammate's record moves
the owner's choice of teammate, eight replays each way.

`scripts/request-recorder.mjs` is a proxy on this computer between the app and a model
server. Every request passes through unchanged, and each chat request is saved as one file:
its path, its body as it went on the wire, and the response's status, size and times. A body
holds the whole conversation, the persona and the tool list, so the folder must be outside
the repository. No header is ever written, so no key, and no text of an answer.

The app keeps such a file by itself when a guard acts on a response (a lost or cut-off response,
an answer held back as unfinished): a recorded
moment, in the folder `moments` of the agent's home ([SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md),
"Recorded moments"). It has the same format, so `request-replay.mjs` takes it as it is and the
proxy is not needed for it.

`scripts/request-replay.mjs` sends one recording again. `--variants` names a JSON file of
named lists of transforms; without it the recording is sent as it was.

```json
{ "recorded": [],
  "no thinking": [{ "set": { "chat_template_kwargs.enable_thinking": false } }],
  "with the record": [{ "appendSystem": "\nForge: 1 of 6 tasks failed." }] }
```

| Transform | What it changes in a copy of the recorded body |
| --- | --- |
| `{ "set": { "a.b": value } }` | Fields by dotted path: `model`, `max_tokens`, `reasoning_effort`, `chat_template_kwargs.enable_thinking` |
| `{ "unset": ["a.b"] }` | Removes fields |
| `{ "appendSystem": "text" }` | Adds text to the first system message, or a system message when there is none |
| `{ "replaceText": { "from": "…", "to": "…" } }` | In every message's text; a `from` that occurs nowhere is an error |
| `{ "dropTool": "name" }` | Removes a tool the request offers; one it does not offer is an error |

Every variant is built before anything is sent, so a mistake in one costs no request. Each
answer is reduced to what it decided: `answer`, `empty`, `cut` (ended at the response
limit with nothing usable), `error 502`, or `calls delegate_tasks`. `--extract` adds a
path read from the first call's arguments (`--extract-from` names another call), so that
"which teammate got the task" is counted and not only "it delegated":
`calls delegate_tasks [reviewer]`. The report gives, per variant, how often each kind of
answer came and the medians of total time, time to the first output, thought and answer
size. It holds no text of a request or of an answer.

This sends real requests: each costs what a request costs on that server, and the first one
loads a local model. A key comes from `SPARK_REPLAY_KEY` in the environment, never from an
argument. Only OpenAI-compatible chat completions are recorded for replay and replayed. A
difference between variants over a handful of requests can be chance; the tool counts and
does not test significance.

## Harness reliability regressions

```powershell
npm run test:harness
node scripts/agent-benchmark.mjs --suite reliability --only stop-worker,resume-contract
```

A second suite of the same runner holds eight authored regressions.
Each runs the real `beginRun` / `executeRun` lifecycle and tool dispatch in its own
process, disposable disk database and workspace. A local scripted provider supplies
the tool choices; Jev, personal profiles and unrelated credentials stay excluded.
`--real` is rejected for this suite. Use the default `tasks` suite to evaluate an
explicitly configured real provider.

| Scenario | Independently checked behavior |
| --- | --- |
| `approval-persistence` | One ordinary stop-asking decision persists through subsequent writes and a new attempt after reopening the database |
| `fixer-approval` | Protected computer commands each require approval; the API rejects stop-asking, and approved commands actually execute |
| `stop-worker` | Stop during a real delegated worker's inference cancels parent and child; a later queued write does not execute |
| `unknown-operation` | An adapter writes and loses its result; reopening the database and repeating the command does not repeat the effect or release the uncertain writer |
| `resume-contract` | An interrupted edit resumes with the original task, acceptance checks, accumulated usage and fresh verification |
| `inspection-loop` | Varied reads/searches of unchanged evidence trigger one correction and end as unfinished |
| `missing-input` | A failed input read produces a request for that file, without a fabricated output or write attempt |
| `false-completion` | An incorrect artifact fails the original check despite the scripted model claiming success |

The lost-result fixture injects a failure at the real operation wrapper, after a
local write; it is not a live external-service outage. Database reopen exercises
persistence, not an OS crash or app restart. The Fixer scenario tests the shared
approval policy and HTTP handler, not the rendered button. The missing-input
language check is a narrow fixture assertion, not general semantic evaluation.
Stop covers an actual read-only delegated worker; coding-worker cancellation has
its own tests.

The reliability worker answers the approval cards its cases raise. In the tasks,
team and recorded suites nobody answers, so their workers are started with
`AGENT_NOBODY_ANSWERS=1` and what would raise a card is refused at once
([AUTONOMY.md](AUTONOMY.md), section 4); the reliability worker is started
without it.

Defaults: 45 seconds and 24 rounds per turn, 80 shared requests per task.
`--seconds` and `--rounds` may lower/raise their respective bounded limits;
`--repeat`, `--only` and `--out` work as for task benchmarks. These are short
regression cases, not endurance tests or evidence of model quality.

Reports default to `tests/.tmp/agent-benchmark/reliability/`. JSON includes named
assertions with expected/observed values and a bounded chronological trace of
run states, approvals, model requests and tool-result metadata. It excludes raw
arguments, answers, source contents, credentials and command output. Markdown
explains failed assertions; JUnit represents failures for CI. Expected stopped
or needs-review runs can pass a scenario, independently of completion counts.
Host OS, architecture and Node version are recorded for platform comparisons.
`fixtureFiles` names the hashed inputs: for reliability, both the independent
expectations and the scenario driver, so changing either changes the fingerprint.

`tests/harness-regression.test.mjs` executes all eight cases, then corrupts each
asserted fact individually to verify that the independent grader rejects it and
reports the failed criterion. This validates the grader; it does not mean every
corresponding production defect was injected into the runtime.

## Team suite

```powershell
node scripts/agent-benchmark.mjs --suite team --mock
node scripts/agent-benchmark.mjs --suite team --real --only team-consultations --seconds 240
```

A third suite asks an owner to get bounded work done through its teammates. Each case
runs the real `beginRun` / `executeRun` lifecycle, with real delegation and coding
dispatch, in its own process, in-memory database and workspace. The team is the neutral
presets: Spark owns the task and Scout, Forge and Sage are its teammates, all on the
benchmark connection and model. The owner has the file, command, contract, plan and
verification tools plus `delegate_tasks` and `dispatch_coding_worker`; a teammate has
file and command tools and `update_plan`, which its role narrows further, and as a
delegated teammate it reads the team board. Handoffs, learning, Jev, MCP and network
tools are off.

| Case | Result checked independently | How the work has to go |
| --- | --- | --- |
| `team-consultations` | `retention.json` holds the three numbers | Three read-only consultations by three teammates, each answer delivered to the owner, no file written by a consultant, and no read of the notes by the owner |
| `team-board` | `retention.json` holds the two numbers | Two consultations one after the other; the second was shown the first one's entry on the team board, and no teammate read a source another had read |
| `team-five-notes` | `retention.json` holds the five numbers | Five read-only consultations, each answer delivered; no batch wider than three, the limit with nothing said about the connection |
| `team-wide` | `retention.json` holds the five numbers | The same request on a connection set to serve five requests at once: one batch held all five tasks |
| `team-specialist` | `copy/oznameni.md` names the product; `manifest.json` names the file and its author | One specialist wrote the assigned file, and the owner did not write it |
| `team-coding-pair` | The repaired module passes an oracle outside the workspace; the project test is unchanged | One coding worker batch wrote the repair; the coordinator verified the batch and wrote no code |

A case passes when the result is right and the work went the way its request said;
`outcomePassed` and `teamPassed` of a turn say which half failed. A real model that
solves a case alone fails it: the request asked for the teammates. Every case also
expects `ownerVerified`: the owner's saved receipt counts as a verified completion the
way [the outcome report](TEAM-OUTCOMES.md) reads a profile.

How the work went is read from the recorded runs, not from an answer: the roles and how
each run ended (`teamRunRows`, `scripts/team-outcomes-core.mjs`), the result deliveries
in `run_context_events`, the files in each teammate's receipt, and the tool calls the
owner made. Two facts are about the team board: `boardReads`, the board results that
showed a teammate's entry, and `repeatedReads`, how many times a page, file or search
one teammate had read was read by another. Every case reports both; `team-board` asserts
them. A consultant and a specialist are asked to complete (`workersCompleted`). A coding
worker is asked to hand back (`workersHandedBack`): its run ended as `completed`, or as
`needs_review` for the coordinator's review. A batch ends the second way when its checks
pass while the owner's contract still lacks a check only the owner may add, which is how
a real model's run of `team-coding-pair` went; whether the batch was good is
`batchesVerified`. `widestBatch` is the most workers one `delegate_tasks` call returned.
`team-five-notes` and `team-wide` give the same request and differ in one thing: the
second runs with `LLM_BENCH_MAX_CONCURRENT_REQUESTS=5`, the setting by which a user says
that a connection serves five requests at once (`serves` in the fixture;
`lib/team/delegationWidth.ts`). Their times side by side say what the wider batch is
worth with the selected model; with `--real` the second sends five requests to the
server at once. Asked for as many tasks in one batch as it is allowed, a real model may
try all five in the first case too. That call is refused and stays an unresolved failure
in the owner's receipt, so the case then fails `ownerVerified` with a right result; it
did in six of six runs with GLM-5.3-Flash-EXL3 on 2026-12-06. The named facts and
their expected values are in
`tests/fixtures/team-benchmark.mjs`; a missing fact fails.

With `--mock`, the scripted provider answers every speaker from its own script, since
teammates work at the same time; it tells the speakers apart by the persona line of the
request. With `--real`, every bot uses the one selected model. On a server that answers
one request at a time the consultants then take turns, and the owner's time limit covers
its wait for them. Defaults: 180 seconds and 16 rounds per run, 80 shared requests per
task. The coding case runs the project's `npm test` with the Node that runs the
benchmark, so that Node needs its npm.

Reports default to `tests/.tmp/agent-benchmark/team/`. Each result lists the runs of its
case: bot, role, kind of task, how the run ended, requests, tokens and time, without run
IDs or any text of the work; `report.md` shows them as a table. The fingerprint covers
the cases, the driver and the module that reads the runs.

`tests/team-benchmark.test.mjs` runs the six cases and then changes every asserted
fact of that run in turn, to see that the grader rejects each one and names it. Six
authored cases show that the team paths work and what they cost in requests; they are
not evidence that a team does a task better than one bot. The suite has no solo run of
the same tasks to compare with. In `team-board` the scripted second teammate reads the
board because its script says so: that shows the path works, and only `--real` shows
whether a model takes it.

## GitHub checks

Reports are exported before the full test suite, so a slow native test cannot
hide the benchmark's results. Windows runs two test files concurrently to reduce
contention during cold PowerShell/.NET startup. Its command host and portable
launcher explicitly load the required built-in PowerShell modules, and what Relay
puts before a command needs none; test fixtures do not inherit unrelated module
installations. PowerShell still adds the Program Files modules by itself, so a
worker keeps `PSModuleAnalysisCachePath`, the prepared module cache of GitHub's
Windows runner: its own new profile has no such cache.

`.github/workflows/verify.yml` runs type checking, lint, the full Node test suite
and the task and reliability benchmark suites on macOS 15 and Windows Server 2025;
the team suite runs there inside the test suite. It runs
on pull requests, main-branch pushes and manual dispatch. Actions are pinned to
commit IDs and receive read-only repository access. Reports are retained for
seven days; no real model credentials are required.

The jobs install prebuilt native dependencies with `npm ci --ignore-scripts`.
They do not launch packaged Electron, test GPU inference, or establish Windows 11
desktop behavior. Those remain target-machine release checks.

## Jev front evaluation

```powershell
node scripts/jev-eval.mjs --front --dry
# Explicit live opt-in, after supplying TYPESAFE_API_KEY:
node scripts/jev-eval.mjs --front --only en-followup-file,cs-followup-text --out tests/.tmp/jev-front
```

`tests/fixtures/jev-front-eval.json` contains separate explicit labels for the kind
of outcome requested, with Czech and English examples and pre-request context for
short follow-ups. Having acceptance criteria does not make a reply-only request an
external action. The evaluator calls the same question as the application while
retaining its raw probability. The application's own front question stays a boolean
that fails open.

Reports distinguish decided yes/no, abstention and unavailable service; agreement
is calculated only over decided cases and accompanied by decision coverage. Zero
decisions produces no agreement score. Service failures never become correct no
answers. These authored examples do not justify enabling a policy or calibrating
thresholds on their own. Research labels whose question the application no longer
asks are kept but not scored.

The evaluator accepts an environment key or an explicitly selected unmigrated
`SPARK_CHAT_CONFIG_FILE`; it does not search the installed profile. `--dry` never
calls Jev. Local mock tests cover context forwarding, abstention, outage handling,
label validation and the runtime gate.

Design references: [TypeSafe state](https://docs.typesafe.ai/concepts/state),
[Noul](https://docs.typesafe.ai/primitives/noul), [confidence](https://docs.typesafe.ai/confidence)
and [citation checks](https://docs.typesafe.ai/cookbooks/citation_check). Adapted
mechanisms are explicit context, task-specific labels and selective decisions with
coverage; no provider accuracy claim is adopted as a local measurement.
