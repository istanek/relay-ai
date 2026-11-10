# File lifecycle and coding repair follow-up — 5 November 2026

This follows [outcome verification](OUTCOME-VERIFICATION-2026-11-05.md).
The final isolated production stage is `.release/relay-command-evidence-20261105`,
build directory `.next-command-evidence`, BUILD_ID `sFicaHpN9MiQDYgVs6KdQ`.
All 537 compared runtime inputs match the checkout. The initial preview-only
stage was `.release/relay-file-lifecycle-20261105`, `.next-lifecycle`, BUILD_ID
`Ea8FCn1yS5GqCHq0Dt_G5`. Installed settings and existing preview launchers remain
unchanged.

## Removed-file diagnosis and correction

The original ordinary-data test observed a workspace HTTP 400 without its file
parameter. A fresh actual Qwen run (`mw3p558zi7utwf`) reproduced it with narrowly
scoped diagnostics: `/api/workspace?file=build-audit.cjs&runId=...` failed with
ENOENT after the model removed its temporary helper. The run still produced
150 independently correct rows. This was a stale current-file preview, not a
workspace lock or failed agent task.

The workspace API now distinguishes a missing file (`404`, `file_missing`)
from invalid paths, binary reads and other failures. Current file shows that
the file is no longer on disk, disables editing and points to recorded Changes.
It does not restore files, guess that every deletion is intentional, retry an
agent action or alter run completion rules. Refresh can display a file that is
subsequently restored. Recorded before/after snapshots remain available.

`tests/live-file-lifecycle.mjs` exercises actual Electron and local Qwen with no
provider/route stubs and no seeded run history. The model writes a file, the
driver opens its actual recorded change in the UI, removes the file on disk,
refreshes Current file, inspects the historical diff, restores the file and
refreshes again. Run `mw3pbqoeanyv5i` passed all four states. Its first native
screenshot retained the preceding diff frame of the hidden window; DOM assertions
established the missing-file state. The driver now wakes the compositor before
storing a second capture. A fresh final-build run, `mw3q3h9vwas3o4`, passed all
four states plus an explicit enabled-composer assertion. Its screenshot was
visually inspected and shows the missing-file message and historical Changes
tab. Expected missing reads returned 404; no workspace 400/500 occurred.

Local evidence: `tests/.tmp/data-preview-diagnostic-20261105.jsonl`,
`tests/.tmp/file-lifecycle-live-20261105.json`,
`tests/.tmp/file-lifecycle-live-20261105-r2.json` and companions. Regression checks
passed 31 tests, zero failures, one skip; both TypeScript checks and changed-file
lint passed. Production build and bundling completed. These are focused checks,
not another full-suite execution.

## Actual coding protocol

`tests/live-coding-repair.mjs` copies the authored order-engine project into a
disposable workspace. It contains eleven broken production modules and a fixed
specification covering exact money arithmetic, cart merging, discounts, tax,
shipping, inventory, quoting, order transitions/refunds, reports, CSV and CLI.
The 125 acceptance cases include 100 parameterized quote examples; this is not
125 independent feature categories. Checks execute real functions and CLI
processes. No artificial sleeps are inserted to lengthen the workload.

The test first runs the original failing suite outside the agent. It then uses
the normal coding route with Spark as coordinator and the preset coding worker
Forge. Both are explicitly configured to the same local
`Qwen3.8-27B-UD-Q4_K_M`, thinking requested off. No cloud fallback or personal
profile is involved. The model receives the task and may use ordinary coding
tools. The driver does not supply solutions or send Continue.

The specification, package manifest and acceptance inputs are hashed before
launch and must remain byte-for-byte unchanged. At the end, the driver reruns
the original checks independently, checks the coordinator's real terminal
state, verifies that a worker actually ran and that the requested progress.md
exists. Source and SQLite/log evidence are retained privately even on failure.

The driver reloads the actual active desktop, samples the independent Spectre
observer and app resource use, and checks final composer usability. A separate
GPU observer began about three minutes into the first trial; its memory range is
not a startup-to-finish peak measurement. The allowed timeout is two hours,
which must not be reported as two hours of successful execution.

## Initial coding result

Coordinator `mw3pgzxsd9rik7` completed in **15m02s** (902.135 seconds from stored
start/end). Independent execution passed **125/125**, and all five immutable
inputs retained their original hashes. Both the coordinator and both worker
attempts used the same local Qwen. There were 143 model requests and 46 context
compactions across the three runs. The first worker ended `needs_review`; the
coordinator dispatched a repair without manual Continue. Intermediate results
included 111/125, a regression to 15/125, then 124/125 and 125/125. The final
coordinator inspected current sources and ran its own saved verification.

The requested progress.md existed at completion, but was only saved late: this
test does **not** establish reliable incremental model-written progress notes.
The source edits themselves were saved throughout the task. The driver's final
hash check, rather than the model's weaker file_contains descriptions, establishes
that the specification and acceptance files were unchanged.

Actual desktop reload took 2.262 seconds; the final composer was usable. There
were no page errors or HTTP failures. Of 61 observer samples, one was unavailable
during startup; subsequent samples were available. Probe latency ranged 5–2,113
ms. The observer's last sampled terminal state still lagged the DB by a few
seconds when the app closed; the next trial explicitly waits for the independent
terminal snapshot rather than claiming this initial snapshot proved it.

Sampled main-process memory was 204–291 MiB and renderer memory 130–306 MiB.
Device-wide GPU memory was 25,712–26,164 MiB in the late-started GPU sample.
These readings include other GPU clients and do not isolate the model's KV cache.
Focused tests and build preparation ran concurrently for part of the trial;
duration is observational, not a controlled latency benchmark.

Evidence: `tests/.tmp/coding-repair-20261105.jsonl`, `.summary.json`, GPU samples,
unchanged-input hashes, saved actual workspace, SQLite journal and independent
acceptance log. Private evidence is excluded from Git.

## Command results in worker handoff

The initial trial exposed an evidence gap even though it ultimately passed:
`codingWorkerEvidence` carried browser observations and verify_task results,
but not ordinary run_command outcomes. The first worker had real failing tests,
yet returned `verification: null`. The parent received a missing progress.md
error and a loop-stop message without the command's actual failed assertions.

The handoff now includes at most three recorded command receipts: the last
command and the two latest failed or unknown outcomes. It preserves exit code,
timeout/cancellation, a bounded stdout tail and stderr beginning, omitted
character counts and whether later writes/commands made the result stale.
Unknown or malformed results cannot become exit zero. Assistant prose and other
runs are excluded. These receipts do not replace the original contract, fresh
verification or source review, and introduce no new retries, model switches or
completion gates.

Five focused evidence tests and the coding orchestration regressions passed
**43/43** in total. Both type checks, lint and production build passed. The
complete suite then passed **3,238 tests, zero failures, seven skipped** (3,245
total) in 356.056 seconds. This automated regression suite supplements the
actual model/desktop trials; it is not presented as a live-model simulation.
The final live driver additionally compares every handed-back command receipt
with its actual worker's SQLite tool result and waits for Spectre's terminal
snapshot. The final-build coding result follows.

## Final-build coding result and limits

The second trial **did not complete the task**. Coordinator `mw3q4pk10ubsxe`
ended `needs_review` after **21m54s** (1,314.519 seconds from stored start/end).
Independent execution passed **124/125** original cases; all five immutable
input hashes still matched. The remaining pagination implementation treated
its second argument as a one-based page number instead of the specified
zero-based offset. The worker repeatedly investigated sorting instead. Both
worker attempts and the coordinator eventually reached the existing stagnation
guard. No manual Continue, test change or cloud fallback was supplied.

There were 157 requests and 56 compactions across the parent and two workers.
The requested progress.md was absent, and parent verify_task was not reached.
This is a failed outcome, not a passing run with a cosmetic warning. The same
task passed in the first trial but failed in the second; these two observations
do not establish reliable task completion or a causal model-quality comparison.
The handoff change only affects returned results, so it cannot explain the
initial worker's decisions before its first handback.

The actual handoff itself was checked against archived original tool rows:
**six command receipts matched exactly, including four nonzero exits**. Parent,
child and source message identities, exit codes and output excerpts were
verified. The first failed worker supplied the pagination assertion through this
new path. The live driver initially asserted task completion before its receipt
comparison, so that latter assertion was not reached in-process; a separate
read-only check of the real saved SQLite journal established the receipt result.
The driver now records this evidence before asserting overall success so future
failed tasks retain both independent outcomes. No provider output was simulated.

Spectre's independent terminal snapshot matched `needs_review`; its terminal
probe completed in 5 ms. There were 89 samples, with one unavailable startup
sample, then available observations. Probe latency was 7–108 ms. Actual initial
and 20-minute desktop reloads passed in 2.268 and 2.243 seconds, respectively;
the final composer was usable. No page errors or HTTP failures were recorded.
Sampled main-process memory was 204–291 MiB, renderer memory 129–316 MiB and
device-wide GPU memory 25,509–27,093 MiB. The GPU observer started shortly after
launch. The full automated regression suite ran concurrently during the first
six minutes; those external load timestamps are saved. These measurements do
not isolate KV cache or prove latency improvements.

Evidence: `tests/.tmp/coding-repair-evidence-20261105.jsonl`, `.summary.json`,
`.handoff.json`, `.external-load.jsonl`, GPU samples and the retained workspace,
SQLite journal and independent acceptance log. Live SQLite inspection should use
the same host context as the running Electron process: sandbox reads during this
trial showed stale WAL snapshots, while the host driver/archive supplied current
records. Diagnoses and final figures above use the host results.

The bounded handoff and removed-file preview corrections are validated. General
semantic completion, consistently maintained incremental progress and successful
hours-long coding remain unproven. Spectre is still an independent observer;
automatic continuation after backend process failure is not implemented. Prior
native ARM64/macOS CI attempts were billing-blocked, so this Windows x64 trial
does not imply native validation on those platforms. This checkpoint does not
justify a stable release, main merge or installer promotion.
