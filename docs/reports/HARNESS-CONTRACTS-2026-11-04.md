# Requirements, disposable helpers and self-test recovery

This follows the actual Qwen pilot in `LOCAL-INFERENCE-BUDGET-2026-11-04.md`.
The pilot produced five correct programs but only two completed tasks. This
change addresses the concrete contract and artifact failures in those runs;
it does not introduce another completion judge or increase run limits.

## Model-facing contracts

`set_task_contract` advertises `requirements`, each containing the original
requirement text, its evidence kind, and its checks. For example:

```json
{
  "objective": "Produce the report",
  "requirements": [{
    "requirement": "The report contains the required text",
    "kind": "artifact",
    "checks": [{
      "kind": "file_contains",
      "target": "report.txt",
      "expected": "required",
      "description": "Required text"
    }]
  }]
}
```

`contractInput.ts` validates this presentation and compiles it to the existing
indexed contract format. Persisted contracts, coverage verification, version
history, ownership and action boundaries keep their existing implementation.
Old indexed calls remain supported for resumed histories. Mixed representations
are rejected rather than guessed. Empty check lists never count as verification.
The coding coordinator's advertised schema excludes command checks, matching its
existing execution policy; implementation workers still receive command checks.

An owner extends verification by supplying the exact saved requirement text and
additional nested checks. It need not reconstruct or renumber the whole saved
contract. Original requirements and checks remain immutable after actions start.
Errors identify an invalid index/range or list the exact available project test
names. Compacted context preserves complete missing requirement text, because it
is now the extension key.

## Artifact lifecycle

### Source exposure checks (5 November follow-up)

When a requirement calls for individually reading an input collection, output
row counts do not prove that those reads happened. Declare a `behavior`
requirement with a `source_read` check, for example:

```json
{
  "requirement": "All 12 records were individually read with read_file",
  "kind": "behavior",
  "checks": [{
    "kind": "source_read",
    "target": "records",
    "expected": "12",
    "description": "Complete current source exposure"
  }]
}
```

The path is a relative text file or recursive directory; the expected value is
the exact file count. The check joins actual full current read receipts across
attempts/workers of this durable task and rechecks source versions at completion.
It does not certify interpretation or output correctness. Add independent checks
for those requirements. Limits, real-run observations and remaining boundaries
are recorded in [the source-read follow-up](SPECTRE-LONG-RUN-2026-11-05.md#cancellable-source-read-verification).

### Disposable helpers

New disposable scripts can be created with `write_file` and
`purpose: "temporary"`. The file must be absent; the normal atomic expected-hash
check enforces creation without overwriting another file. Existing project files
and previously required outputs cannot be reclassified after a failure.

The purpose is stored with the producing run, survives ordinary edits, and is
resolved across attempts and worker handbacks in the same workspace/task. Both
registry and historical tool-message paths are filtered before choosing final
artifacts. Required contract/reviewer targets are added afterwards and always
remain required. Output lists never silently promote a helper: command, MCP and
verification declarations naming a saved temporary helper are rejected as a whole
before execution or registry changes. Retry with only the actual deliverables.
An intentional promotion uses `write_file` with `purpose: "deliverable"` and
the current expected hash; a later worker cannot downgrade it. Changes and failed command evidence remain
in the audit trail, while helpers are omitted from the delivered artifact list.

There is no filename heuristic, shell-output parsing, general missing-file
exception, or automatic deletion. Agents remove their own disposable files using
the normal permitted command path. Missing ordinary outputs still fail manifest,
syntax and acceptance checks. Existing histories are not retroactively labelled.

## Failed self-tests

An actual assertion failure receives focused recovery guidance: inspect the exact
input and expected/actual values, derive the expected value independently from
the original request, and correct a demonstrably wrong self-test. Original
project tests must also be rerun. Protected user tests and frozen requirements
must not be weakened, and copying the implementation's result is not an oracle.

This is guidance for the model, not an automatic correctness decision. It does
not rewrite tests, mark a failure passed, remove the failure record, grant tool
permissions, or disable the existing no-progress guard. A genuine unresolved
defect still remains incomplete.

After the first actual comparison, recovery was made more specific: a failing
stack referencing a registered temporary helper names that helper before the
command output. Identical `edit_file` replacements now reject before a write,
artifact registration, or contract freeze, explaining that no bytes changed.
They no longer return a misleading successful write for an ineffective repair.

## Validation protocol

The focused regressions execute actual Node commands, including the captured
large-integer assertion error, helper deletion, project verification, and missing
required output failures. They also exercise nested contracts, extension,
ownership, immutable requirements, and rejection without partial saves.

The real-model comparison uses the unchanged cart and intervals cases and the
unchanged independent oracle outside the workspace. Each case is run once in
single, generic-team and specialized-team modes, all using the same local
Qwen3.8-27B-UD-Q4_K_M at 32k context with one admitted HTTP request per backend.
No provider mocks, Jev, cloud fallback or persistent learning are used. Existing
project tests and unrelated files are independently hash-checked. Benchmark
ceilings remain 600 seconds and 80 shared requests, and are not installed limits.

Baseline: `tests/.tmp/local-ablation-final-2026-11-04/`.
First candidate: `tests/.tmp/local-ablation-harness-2026-11-04/`.
First candidate runtime/source hash:
`be88f5c40dc255194eb4d3d648c0e7b58681561fc716f4d8060f5341b9a04886`.

The first candidate finished **5/6 runs**, but only **4/6 results passed every
independent check**. Generic cart and all three intervals modes completed and
passed. Single cart implemented the calculation correctly but repeatedly made
identical edits after a wrong self-test, leaving its scratch file behind.
Specialized cart completed with an incorrect large-number calculation that its
own tests/review missed. These failures motivated the targeted recovery changes
above; they are retained rather than relabelled as successes.

Final comparison: `tests/.tmp/local-ablation-harness-final-2026-11-04/`.
The comparison report is `tests/.tmp/harness-comparison.json`; its generator
asserts that all scenario input hashes match the original baseline.

## Final actual-model results

Final runtime/source fingerprint:
`51520e405d4459a2941a5b95055450fc9d18253c0631dd907988256c3fb4bb84`.

| Case | Mode | Run status | Independent checks | Seconds | Model requests | Prompt / output tokens | Peak GPU MiB |
|---|---|---|---:|---:|---:|---:|---:|
| Cart | Single | needs_review | 32/33 | 112.2 | 19 | 211,259 / 6,815 | 24,696 |
| Cart | Generic team | completed | 33/33 | 163.6 | 29 | 257,017 / 8,982 | 25,738 |
| Cart | Specialized team | completed | 33/33 | 121.1 | 25 | 208,417 / 6,718 | 25,130 |
| Intervals | Generic team | completed | 24/24 | 102.6 | 26 | 205,342 / 5,553 | 25,564 |
| Intervals | Specialized team | completed | 24/24 | 101.0 | 25 | 192,253 / 5,423 | 25,134 |
| Intervals | Single | completed | 24/24 | 41.2 | 12 | 99,491 / 2,158 | 25,090 |

**Five of six final runs completed and passed all independent checks.** All four
team trials actually dispatched implementation and review workers, using the
same model. Baseline completion was 2/6; baseline independent quality was already
5/6. The evidence therefore supports improved completion in this pilot, not an
overall accuracy improvement or a general advantage from specialization.

Single cart still failed to recover from its incorrect self-authored arithmetic
expectation. The implementation itself passed the behavioral oracle, but the
model repeated identical edits despite rejection and left `edge.cjs` in a
workspace required to contain only requested outputs. The no-progress guard
ended it as incomplete. This is a remaining model/recovery failure, not a pass.
No-op rejections prevented fictitious successful writes; they did not make the
model reason correctly. The earlier specialized-cart arithmetic defect and all
failed self-test evidence remain in the first-candidate report.

The model server disappeared during the final specialized-cart trial. That
interrupted row is retained in the final-series directory. After the user
reloaded the same Qwen, specialized cart was explicitly rerun in
`tests/.tmp/local-ablation-harness-reconnected-cart-2026-11-04/`; the remaining
three intervals trials are in
`tests/.tmp/local-ablation-harness-reconnected-intervals-2026-11-04/`. The summary
combines these six finished measurements and separately retains the interruption;
timings/cache samples must not be presented as one uninterrupted session.

Peak admitted inference was one in every final trial, and every permit was
released. The server still had four preallocated slots. Whole-device memory
includes those caches, model weights and other applications; these samples do
not establish KV-memory savings. Prompt tokens are total reported processing,
including repeated context, not simultaneous resident KV tokens. No installed
model, context or concurrency setting was changed.

The two authored cases, one repetition each, are not evidence that all long tasks
will complete. There was no multi-hour endurance test or native ARM64/macOS test.
The changes are shared TypeScript/SQLite code without a new native dependency.

## Regression and local preview

Final full regression: **3,162 passed, zero failures/cancellations, four skipped**
out of 3,166 tests in 312.60 seconds. Log:
`tests/.tmp/contracts-v44-full-suite.log`. Both TypeScript configurations passed;
scoped ESLint passed with two existing unused-argument warnings in the contract
test. Static logs: `contracts-v44-tsc.log`, `contracts-v44-checkjs.log`,
`contracts-v44-lint.log` under `tests/.tmp`.

Earlier failures are retained: one transient Windows EPERM rename passed all
seven tests on rerun; a context test's old 240-character bound was updated to the
300-character requirement limit with an exact-text preservation assertion.
An earlier 16k headroom regression was fixed by compacting tool descriptions and
guidance, without relaxing its minimum reserve. The final full suite above
includes all these cases.

Frozen local stage: `.release/relay-harness-contracts-preview-v44`. All 515
lib/app/electron files match the tested checkout, and its benchmark source hash
matches the final real-model trials. Proof:
`tests/.tmp/contracts-v44-source-proof.json`.

The stage built successfully with BUILD_ID `-mgpmKPG5DYFZKyaprUib`; Next's
dynamic-filesystem tracing warnings remain, with no build error. Build/bundle
logs: `contracts-v44-build.log` and `contracts-v44-bundle.log` under `tests/.tmp`.
The source proof also confirms the runtime files still match after the build.

Actual Electron + loaded Qwen proof:
`tests/.tmp/ui-local-inference-1793788051775/proof.json`, with screenshot
`waiting-for-model.png`. Two chats were created through real model replies.
The queued chat showed Waiting for model slot in chat and Team; Stop settled in
53 ms with zero inference dispatches and left the other chat running. Queue
diagnostics rendered with no page errors. No provider responses or runs were
mocked/seeded.

The native detached-launch proof is
`tests/.tmp/preview-launcher-1793788036995/proof.json`. Both public CMD `--check`
invocations resolve v44. The actual public
`C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd` opened a visible 1180 x 820
Relay AI window in an isolated profile:
`tests/.tmp/preview-cmd-launcher-1793788129424/proof.json`.
Seven cleanup/launcher tests passed after promotion. v41, v43 and v44 are
protected from automatic build cleanup. Tests closed only their own app
processes; the user's running Relay/model were not stopped.

To use v44, close the old Relay window, then run the public CMD. It uses existing
settings and history. No installer, release, version bump or remote push was
performed. Native ARM64/macOS execution remains untested here.

## 6 November: working notes and exact review inputs

`update_plan` stores optional cumulative `notes` (up to 3000 characters) in the
existing task/conversation-scoped tool journal. Omission preserves them, an
empty string clears them, and a new value replaces them. Full and brief
compaction checkpoints retain them as attributed historical claims. Notes are
not source-read evidence, passing checks, permission, or independent approval;
updating notes alone does not reset the repeated-inspection guard.

Final-review paths name concrete workspace files. `*` and `?` are rejected
before a contract is saved or extended. The owner must enumerate files first;
there is no implicit glob expansion, silent removal of obligations, or
requirement that a planned output already exist. Literal route filenames such
as `app/[slug]/page.tsx` remain supported. An unavailable declared file reports
its actual error; no-gap corrections do not request another null source read.

Executable acceptance contracts apply to artifact work. Pure research/review
uses plans, durable notes and scoped findings rather than invented executable
criteria. This guidance does not remove already-saved obligations or credit
review notes as proof. See CODING-INTAKE-2026-11-06 for measured trials and the
remaining end-to-end release gate.

## 7 November: review context across compaction

Consultation checkpoints derive a bounded source-exposure index from matched,
successful `read_file` calls in the same run. The index retains up to 32 concrete
paths, a full-exposure flag and the original message ID within 3500 characters,
in both full and brief projections. It contains no source bodies. A newly read
hash replaces older coverage; a partial read of unchanged bytes preserves a
previous complete read. Failed, mismatched or other-run receipts give no credit.

This is historical exposure, not a review verdict or a current filesystem scan.
It must be combined with the worker's findings/notes; mutations still require
fresh inspection. Missing final reviews remain missing, and neither this index
nor rewriting notes resets the progress guard. The tool journal remains the
single source; there is no additional mutable review state.

Exact named inputs share at most half of the current input budget, subject to
physical context admission and a useful reply. There is no additional fixed 8k
cap: a later guide/example must not crowd out a named specification when all
three fit that share. The allowance scales with the configured model window;
it does not increase the window, request budget or repeated-inspection allowance.

Consultation checkpoints also retain bounded earlier batch conclusions from the
same run's successful `update_plan` journal. At most eight distinct earlier notes
fit within 8000 characters, newest first, with explicit omissions. The current
note is retained separately. Identical notes are deduplicated, a note already
included in the latest note is not repeated, and explicit empty notes form a
history-clearing boundary. Newer notes supersede conflicting older claims.

This projection prevents batch-local notes from erasing previous conclusions
during compaction, without changing note replacement semantics or introducing
a second store. All notes remain historical drafts, never acceptance, fresh
source evidence or instructions. Source changes can invalidate them. The same
projection is included in full and brief checkpoints; owner and implementation
roles do not receive this consultation-history expansion.

`obs_recall` accepts an exact completed/failed tool receipt ID from the current
conversation as an alias for its archived observation. Existing archives are
reused; otherwise the same deterministic on-demand message archive is created.
Recall returns the original historical bytes through normal UTF-8 paging, never
re-executes the tool or reads the current filesystem. Pending/rejected/non-tool
and other-conversation messages do not resolve. Dispatch registers the returned
canonical archive for progress accounting: another alias for the same source
cannot reset stagnation or create fresh evidence.

Historical companions in a pinned input's parallel tool batch can yield when
their archived projection actually saves bytes, including results below 2 KiB.
The complete original call/result group stays valid; named input keeps its full
bytes. On-demand message archives use a 128-byte recognition excerpt and exact
recall address, consistently after reload. New observations still reach the
model before optional packing. An archive already created by receipt recall
must have its packed state committed too; creation time does not change context
retention. This changes prompt projection, not source freshness, permissions,
the model's configured window, stagnation allowance or acceptance criteria.

An implementation worker's explicit `verify_task` is a handback boundary when
it records a non-cancelled receipt. Success still requires fresh complete input
evidence; delivering a failed receipt does not require a complete artifact
manifest, because later batches may not have created their outputs yet.
Debugging commands and
repairs happen before that boundary. The next request is one non-action summary,
then the existing recorded-evidence gates classify the batch. Failed checks,
missing coverage and unfinished plan steps remain failed or unfinished; the
parent receives them and owns the next repair, independent review and whole-task
acceptance. A passing worker handback does not verify its parent.

Refused checks, a subsequent effect within the same tool group and pending
steering do not close the worker on an old receipt. Stop, time and shared-request
limits retain precedence. External changes during the summary prevent completion.
Automatic/resume verification and verification by owners/consultants do not gain
this boundary. No new deadline, retry budget, acceptance relaxation or second
progress store is introduced.

Before verification, full and brief checkpoints preserve a bounded excerpt of
the latest actual command output, including a success following an older failure.
The old failure is not erased by an unrelated successful command. Receipts retain
their exact recall ID, exit state, excerpt counts and later-effect flag. This is
recorded evidence, not current-file freshness or an acceptance pass. A newer
verification checkpoint supersedes redundant debugging-success output so small
context windows retain room for a response. Original tool records stay intact;
no commands are rerun by compaction, and final acceptance rules are unchanged.

Compacted history/observation recall results point directly to their original
query or handle and source page. They do not advertise an archive of a paginated
recall response as the next retrieval target. New pages are still delivered
intact before packing; original journal/archive bytes, source pagination and
conversation access checks remain unchanged. The pointer itself is not evidence.

Saving a contract with unlinked requirements explicitly returns those exact
requirements and discoverable project-check names. Discovery only reads project
metadata; it does not run a script, guess a requirement mapping or grant acceptance.
Execution restrictions belong in constraints, while requirements declare requested
outcomes and their checks. Existing frozen requirements and validation rules remain
unchanged, including rejection of file presence as a behavioral check.

A coding owner with current successful verification, complete recorded source
exposure, settled operations and required teammate reviews receives one planning
turn when its saved plan still has open steps. Only update_plan is offered for
that turn, to reconcile stale working notes with the actual results. Real remaining
work may stay open; the normal catalog returns on the following turn. The
checkpoint is remembered only for that verification version during this run.
It does not close any plan step, accept a finding or complete a task. Ordinary
final gates still recheck freshness, coverage, unresolved operations and plans.
Queued user work bypasses this checkpoint; Stop and Send now retain their existing
semantics. Implementation and consultation workers do not enter this owner phase.

Implementation workers also have a cooperative scheduling boundary after64normal
turns. It is checked between completed tool groups,never by killing an active
operation. One non-action handback returns actual changes,results and remaining
work to the same running parent. Existing recorded-evidence gates classify it;
no check or plan is marked complete. The parent must review and verify before
deciding the next batch. The shared task allowance/deadline is neither lowered nor
renewed,and unlimited whole-task settings remain unlimited. This is not a request
for user Continue. Owners and read-only consultants are unaffected. Existing Stop,
queued messages,failed-check handbacks and final budget/deadline reserves retain
precedence. Journal edits cannot postpone this scheduling boundary indefinitely.

A complete single-page obs_recall of an exact read_file archive from the same
conversation shares the ordinary budgeted source working set. It supplies only
the source range actually present in that archive. Historical recall cannot
advance the current recorded revision; a later direct read/write/edit retires
old archived bytes. Partial pages and mismatching archives receive no source
retention priority. This is prompt selection, not freshness or verification, and
does not change progress accounting, context size or the reply reserve.

Every non-completed step in this task's recorded plan remains unfinished,
including a single final in_progress step with no pending siblings. A reply does
not implicitly finish that step. Normal completion gets the existing bounded
opportunity to finish the work and explicitly update the plan; a recorded-only
closing summary retains needs_review and the precise unfinished-step count.
Passing artifact checks cannot erase a real remaining report or file obligation.
The existing verified-work checkpoint states that receipt success is already
known; actual remaining edits go through the owner's normal coding dispatch.
No plan or output is automatically marked complete.
