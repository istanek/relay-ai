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
remain required. Explicit output declarations promote a helper to a deliverable;
a later worker cannot downgrade it. Changes and failed command evidence remain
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
