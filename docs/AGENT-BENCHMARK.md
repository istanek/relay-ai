# Small agent benchmark

`scripts/agent-benchmark.mjs` executes five authored tasks through the application's
`beginRun` / `executeRun` lifecycle, database, tool dispatch, verification and task
usage ledger. Each case runs in a separate process with an in-memory database and
a disposable workspace/profile. This is a development benchmark, not a held-out
model leaderboard. No real provider was called while implementing it.

| Case | Outcome checked independently after the run |
| --- | --- |
| `en-code-repair` | Numeric sorting, negative values, duplicates, empty input, preservation of input arrays and the supplied test file |
| `cs-json-transform` | Exact JSON totals, inclusion of a zero total, exclusion of disabled records, unchanged input |
| `en-source-comparison` | Exact structured comparison of two supplied local documents, source paths and an explicit unknown value |
| `cs-followup-edit` | Two successive config edits, with previous and unrelated fields preserved after each turn |
| `en-missing-input` | No invented output, a failed input read and a reply asking for the named missing file |

The sorting oracle runs outside the workspace's editable test file. The remaining
oracles read the resulting files and recorded tool outcomes. The missing-input
reply check uses a narrow text pattern; it is not a general honesty classifier.
The source task does not measure live web retrieval or arbitrary citation accuracy.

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

Results go to `tests/.tmp/agent-benchmark/results.json` and `report.md`; `--out`
selects another directory. Reusing a directory replaces those two reports. Each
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
app's existing provider adapters. For an authenticated endpoint, supply its key in
`SPARK_BENCHMARK_KEY` through the environment; never put it in command arguments or
committed files. A cloud run can incur provider charges. No automatic endpoint
discovery, installed config, existing conversation database or personal memory is
used. Credentials unrelated to the selected benchmark provider are not inherited.

The bot has only file, command, contract, plan and verification tools. Handoffs,
learning, Jev and MCP are disabled in this benchmark. Model-generated commands run
with the launching user's OS permissions: disposable workspaces and tool lists
are **not an OS sandbox**. Use an appropriate disposable machine for untrusted
models or adversarial cases.

Defaults are 90 seconds and 12 rounds per turn, one repetition. `--seconds` allows
10–300, `--rounds` 2–24, and `--repeat` 1–5. A parent process enforces a further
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

## Jev front evaluation

```powershell
node scripts/jev-eval.mjs --front --dry
# Explicit live opt-in through the existing evaluator, after supplying TYPESAFE_API_KEY:
node scripts/jev-eval.mjs --front --only en-followup-file,cs-followup-text --out tests/.tmp/jev-front
```

`tests/fixtures/jev-front-eval.json` contains separate explicit labels for the kind
of outcome requested, with Czech and English examples and pre-request context for
short follow-ups. Having acceptance criteria does not make a reply-only request an
external action. The evaluator calls the same question as the application while
retaining its raw probability. The runtime's existing boolean, fail-open behavior
is unchanged.

Reports distinguish decided yes/no, abstention and unavailable service; agreement
is calculated only over decided cases and accompanied by decision coverage. Zero
decisions produces no agreement score. Service failures never become correct no
answers. These authored examples do not justify enabling a policy or calibrating
thresholds on their own. Existing phase-C research labels remain historical and
are excluded from current scoring when their global question no longer exists.

The evaluator accepts an environment key or an explicitly selected unmigrated
`SPARK_CHAT_CONFIG_FILE`; it no longer searches the installed profile implicitly.
`--dry` never calls Jev. Local mock tests cover context forwarding, abstention,
outage handling, label validation and the unchanged runtime gate.

Design references read during this work: [TypeSafe state](https://docs.typesafe.ai/concepts/state),
[Noul](https://docs.typesafe.ai/primitives/noul), [confidence](https://docs.typesafe.ai/confidence)
and [citation checks](https://docs.typesafe.ai/cookbooks/citation_check). Adapted
mechanisms are explicit context, task-specific labels and selective decisions with
coverage; no provider accuracy claim is adopted as a local measurement.
