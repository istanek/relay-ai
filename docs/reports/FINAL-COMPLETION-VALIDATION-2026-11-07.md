# Final completion validation — 7 November 2026

The frozen candidate passed the original coding workload and the independent
recorded-plan completion audit. The natural task duration was **3560.916 seconds
(59 minutes 20.916 seconds)**. This is not a two-hour endurance pass, or a full
hour of successful execution. Manual review retains a documentation-consistency
finding below; this report does not declare general release readiness.

## Candidate and repair

- Branch: `feat/spectre-supervision`; base commit
  `bb3d280c382491c6891cc385411f9444ea72ce7c`, with the existing uncommitted changes.
- Frozen production build: `gJ3MQmXjnLFkC3tZ6Vs97`, in
  `.release/relay-final-plan-20261107`. All **542/542** runtime inputs match the
  checkout; confirmed again after the live trials.
- Completion now counts every unfinished recorded plan step, including a final
  `in_progress` step without a separate `pending` step. A bounded closing answer
  preserves the unfinished outcome and its precise reason, alongside the original
  stopping reason. No plan or artifact is automatically marked finished.
- The existing one-turn verified-work checkpoint explains how to reconcile
  completed work and dispatch genuine remaining file work. No new recovery loop,
  task budget or weaker acceptance criterion was added.
- Previously implemented source-recall retention and cooperative worker handbacks
  remain in this candidate. Their real behavior is measured below.

## Validation before live tests

Full validation run2: **3323 passed, zero failed, seven skipped**, 3330 total,
346.361 seconds. TypeScript, checked JavaScript, lint and production build passed.
The seven skips include Windows symlink privileges and platform-specific process
or permission scenarios; they are not test passes. `git diff --check` passed.

Run1 is retained: 3315 passed, eight failed, seven skipped. Seven failures exposed
a scripted context-budget fixture that left its final step open while expecting
completion; the fixture now explicitly finishes preparation, with its budget
assertions unchanged. The eighth exposed loss of the original stagnation reason;
the production fix now retains both reasons. All 81 focused regressions passed
before the full rerun. Earlier interrupted shell checks remain diagnostics, not
passed tests.

## Same-build actual-model trials

All three used the configured NVIDIA `azure/openai/gpt-6.1-sol`, High reasoning,
32k context, synthetic workspaces and original drivers. No live prompt/runtime/
workload edits, Continue, restarts, artificial waits or manual task steering.

| Trial | Natural duration | Result |
| --- | --- | --- |
| Missing-output worker handback | 395.384s | 14/14 checks; 3/3 protected files; owner continued across two batches; closed plan |
| Independent read-only reviewer | 245.173s | 26 requested files fully exposed; 38/38 files preserved; both owner and reviewer completed |
| Original 21-module coding workload | 3560.916s | 267/267 supplied cases; 53/53 independent audit-v2 groups; 7/7 protected inputs; closed owner plan |

The review diagnostic delivered a specific timestamp-validation finding from its
fixed review fixture, with explicit source-only limitations. Its successful
delivery does not imply that fixture is defect-free. It is separate from the
full implementation trial: the full trial used **owner source review**, not a
separate final reviewer bot. Its independent 53-group audit is executable checking.

## Full workload evidence

Root `mw67pvviium91g` ran from **09:40:06.942 to 10:39:27.858 UTC**. Baseline:
11/267 supplied cases and 10/53 audit-v2 groups. The task's original allowance
was 7200 seconds and 1000 shared requests; neither was enlarged during the run.

All 21 original modules changed; two shared helpers were added. README, incremental
progress log, extra regressions and an offline example were produced. Recorded
execution of the example passed, including sale **3744**, refund **1081**, and
remaining payment **2663** cents. The owner's final receipt passed **18/18** checks
and records exposure of all 23 current production source files. Source exposure
alone is not semantic correctness; supplied tests, added checks and the independent
audit are separate evidence. The owner's final answer accurately reported the
baseline, acceptance results, preserved files and example arithmetic.

Across the owner and eight workers: **421 recorded model rounds, 361 compactions**.
These are saved run statistics, not a claim about exact billable HTTP requests.

| Worker | Recorded rounds | Compactions | Outcome returned to owner |
| --- | ---: | ---: | --- |
| `mw67r4r8za6eie` | 49 | 37 | Explicit verification handback; 23/267 |
| `mw683ik8tgic9w` | 65 | 55 | Repeated-inspection stop; 136/267 |
| `mw68g03mhke7fa` | 65 | 61 | 64-turn cooperative checkpoint plus handback; 255/267 |
| `mw68q6md9cuz9n` | 60 | 56 | Explicit verification handback; 261/267 |
| `mw690hns0h0yzq` | 53 | 49 | Explicit verification handback; 265/267 |
| `mw69atpci17wvh` | 21 | 14 | Explicit verification handback; 267/267 |
| `mw69g3bxn2718y` | 43 | 37 | Documentation/example delivered; JSON manifest encoding defect retained |
| `mw69oeicluokn9` | 19 | 13 | Manifest repaired and verified; completed |

The owner used 46 recorded rounds and 39 compactions. It inspected and continued
after partial or unsuccessful child runs, including the BOM encoding defect in
the generated manifest. The final oversized `verify_task.outputs` call was
rejected, corrected by the model, and rechecked. Failures are retained in the
archive; they are not relabeled successful child runs. Repeated inspections and
compaction overhead remain significant efficiency weaknesses.

## Health, preservation and cleanup

- **238** UI probes, **5–79ms**, two actual active-run reloads, zero page errors;
  terminal composer enabled. No sampled unresponsive episode; maximum sample gap
  16.244s. These observations do not prove responsiveness between every sample.
- Independent Spectre observed terminal completion in **6.178s**.
- **355** passive GPU samples, **25873–26188MiB**, zero active local model slots
  and zero observer errors. Local Qwen stayed loaded and healthy. This cloud trial
  does **not** measure Qwen KV-cache efficiency or establish local-model accuracy.
- All seven original protected files match their initial SHA-256 hashes.
- All **14** recorded owned processes exited; workspace, SQLite and Spectre
  evidence are archived. Installed configuration hashes are unchanged.

## Manual-review limitation and next decision

The current structured owner plan has no unfinished steps and the final answer
contains no admitted unfinished task. This differs from the preceding 51m57s
trial, whose final plan remained `in_progress` and whose answer explicitly admitted
unfinished reconciliation; preserve that trial's failed strict completion audit.

However, the current `progress.md` ends with historical worker handbacks saying
coordinator review/verification remains. No final owner recap was appended to
that artifact, and its earlier “Remaining whole-task work” heading can mislead a
reader. The later structured plan and actual receipts establish completed review;
they do not automatically make that exported document coherent. Retain this as
a **documentation-consistency finding**, not a false claim that every delivered
artifact is polished. Do not edit the archived log to hide it or add another
generic runtime loop solely to make this benchmark report look clean.

The completion-state fix and autonomous continuation are supported by this trial.
Further delivery polish should use the existing final reporting path. Release
assessment must still distinguish this Windows/cloud evidence from native ARM64,
macOS and local-Qwen validation. No merge, commit, push, installer or publication
was performed for this candidate in this turn; no live trial remains active.

## Retained evidence

All prefixes below are under `tests/.tmp/`:

- `final-plan-validation-20261107-run1.json` and `...-run2.json`, with individual
  types/checkJs/lint/test logs.
- `final-plan-build-20261107.json` and `final-plan-runtime-equivalence-20261107.json`.
- `handback-final-plan-reference-20261107-run1.jsonl` and summary/health/closure/
  cleanup, SQLite, workspace and Spectre sidecars.
- `review-final-plan-reference-20261107-run1.jsonl` and the same evidence families.
- `coding-final-plan-reference-audit-v2-20261107-run1.jsonl`, its `.runner.json`,
  `.summary.txt`, `.health.json`, `.completion-audit.json`, `.final-decisions.txt`,
  `.final-receipts.json`, `.cleanup-verified.json`, `.sqlite`, `.workspace`,
  `.spectre.log` and `.gpu.jsonl`.

The original full driver SHA-256 is
`1f47d1f6451187beadcf2c5b5b810de91842d7d9cf5e39eba7e13d4fecba8877`;
independent audit-v2 is
`e4a8449ebf1eb51a57c3effc974f130cff7448991b8ae68476ec4e2288058af8`;
prompt is
`1b7e1e4fb7401c2cb5dd2c29be93e361f4f33a2fa7abb011e6e1b9afd50cdb36`.
