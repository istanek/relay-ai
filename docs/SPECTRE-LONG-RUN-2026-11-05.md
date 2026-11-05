# Spectre and long-running task: observed results

These are observations from an isolated Windows x64 production Electron build and the local Qwen3.8 27B Q4 model, not a general reliability guarantee. The disposable workspace and profile contained synthetic data. The run used a 32,768-token model context, a 1,000-request test allowance and a two-hour test deadline; these test limits are separate from the user's saved settings.

## Long run

A task asked the agent to inspect 6,000 synthetic service records individually, apply stated thresholds and produce and verify a CSV, without substituting a script for the analysis. The uninterrupted attempt ran for 76 minutes 23 seconds and read all 6,000 records. The independent Spectre observer remained available across 305 samples, with no sampling errors. GPU memory ranged from approximately 24,802 to 24,829 MiB. These figures characterize this workload and machine, not other models or configurations.

The attempt did **not** complete: two oversized generated tool calls exceeded the model's per-response output budget. Neither incomplete call was executed; the run ended `budget_exhausted` with no CSV. This is not a passing end-to-end task.

An explicit continuation of a disposable copy of that run produced a CSV, but it violated the original no-generated-analysis-script requirement. Independent verification found all 6,000 rows invalid. The run stopped `needs_review` after repeated ineffective inspections. The resulting file is not an accepted output.

These failures motivated smaller bounded output-recovery actions and explicit preservation of the original request in a continuation packet. Those changes improve context and recovery opportunities; they do not guarantee that a model follows the original request or produces a correct answer. Incomplete tool calls remain unexecuted. Long requests and document attachments require exact history recall; recalled image references are not image inspection.

A further continuation with the original request preserved stopped after 47 seconds: the model attempted more than 32 tool calls in a single response. No calls in that oversized response executed. The harness now discards the entire response and makes one bounded request for a smaller batch; repeated oversized responses still stop without executing partial actions. Automated regression checks cover the action boundary, but do not by themselves demonstrate that the model can finish this task.

The next real continuation produced 31 correct CSV rows, then stopped `needs_review` after repeated batches could not fit their source results in the remaining context; 5,969 rows remained missing. A further bounded pre-dispatch recovery now asks for a single read when the planned batch cannot fit useful results. It does not perform any action from the discarded response. If the model still cannot progress, the task remains unfinished. Also, this captured task has no original acceptance contract: after an action was admitted, the existing freeze prevents inventing a replacement contract. This limitation is not resolved by the batch recovery.

A subsequent real continuation exercised both the oversized-tool and source-batch recovery paths, then ran for 25 minutes 6 seconds. It produced 52 independently validated rows, with 5,948 missing. The model accurately reported that the task was unfinished, but the application incorrectly recorded `completed`: the original task's recorded plan still had three incomplete steps and the general-purpose bot had no artifact contract. Completion now checks the latest recorded plan belonging to the same durable task, offers one opportunity to continue when later steps are still pending, and preserves `needs_review` if they remain pending. A sole in-progress final step may be completed by the answer itself. This is a negative-evidence safeguard, not proof that marking a plan complete establishes correctness. Tasks without a recorded plan still require their own evidence and verification; the missing-contract limitation remains.

In the next live run, the model saved checks described as `total lines = 6001` and `unique services in audit.csv = 6000`, but their PowerShell commands only printed counts and returned exit code 0. On an isolated copy of that real run and its partial CSV, the corrected verifier executed both actual commands and rejected the observed 473 lines and 472 unique services. The guard detects contradictory single-integer output against an explicitly stated count; arbitrary descriptions, multiple-value output and requirements without exact numerical claims are not automatically proven correct by this safeguard.

## Final one-hour live run

On Windows x64, an isolated production Electron build at `88f598c` ran against the local Qwen3.8 27B Q4 for **60 minutes 12 seconds**. The test then sent Stop and recorded `stopped`; that is an intentional stop, not task completion. The later scalar-count verifier correction was separately exercised with real PowerShell against a captured copy; it was not part of this one-hour build.

The task requested 6,000 individually inspected service records. Its final CSV contained **2,413 unique rows**, with **3,587 missing**, **4 incorrect**, no duplicate rows and no malformed rows. The run journal contains no successful `read_file` result for **9** of the records present in that output; four of those rows were wrong. This shows that the model sometimes inferred data contrary to the request. A recorded plan and a command that counts unique output rows do not prove that every input was actually read or classified correctly. Machine-checkable input provenance and independent domain checks remain open work; this run is a failure of task acceptance, even though the process stayed alive.

Across 240 samples there were no sampling errors and no reported observer outage; the first sample had no observer result yet. GPU memory ranged from 24,799 to 24,843 MiB and sampled GPU temperature from 54.86 to 82.26 °C. The application's main process and the test renderer grew in the recorded samples; the test repeatedly fetched the full conversation, so these measurements alone do not establish a leak. The test used a 32,768-token context and a test-only shared allowance of 1,000 model requests. No cloud model or personal profile was used.

The complete local Windows x64 automated suite passed 3,207 tests with 7 skipped on `a26c39c`; the later string-only normalization change passed its focused real-command check. One earlier Windows run had a transient file-rename lock failure; the same scenario subsequently passed five real repetitions. Native Windows ARM64 and macOS automated suites passed for earlier revisions. An ARM64 run on `21c5d5d` had one SQLite fixture lock failure; the fixture was adjusted and passed five real Windows x64 repetitions, but GitHub did not start later runners because account payment or spending-limit approval was required. Therefore the latest revisions have not been revalidated on native ARM64 or macOS.

## Recovery boundary

A separate real Electron test killed the desktop process during model work, then reopened the profile. The interrupted run was recorded as interrupted and was not automatically replayed. The same test confirmed that a user's accepted Stop remains stopped after a hard crash. Automatic backend task restart and full isolation of the backend from the desktop process are not implemented; see [SPECTRE-RECOVERY-BOUNDARY.md](./SPECTRE-RECOVERY-BOUNDARY.md).

Native Windows ARM64 and macOS automated suites exercise platform-specific code, but the 76-minute desktop/model run above was performed only on Windows x64. Automated tests and subprocess fault injection do not substitute for an equivalent long live-model run on those platforms.
## Initial source-read follow-up (superseded by the implementation below)

The archived transcript was checked against a reconstructed copy of the exact
synthetic inputs from the soak generator. The run recorded reads of 2,412
distinct service paths, all with matching current hashes and full source pages.
The remaining 3,588 files did not have matching recorded exposure. This is source exposure, not proof
that any record was classified correctly.

The model's contract linked the per-record `read_file` requirement to a CSV
uniqueness count. A passing count is not evidence that individual sources were
read. Coverage now conservatively reports such an explicit per-file `read_file`
obligation as unverified. This narrow guard does not interpret arbitrary
natural-language requirements; even a correct task with such a requirement
cannot yet receive a passing coverage badge. Other model-authored mappings can
still be semantically wrong and need independent review.

An experimental full source-exposure check over the captured 6,000-file run
correctly detected incomplete coverage, but took about 15.6 seconds in a
synchronous implementation. It was not included: running it synchronously
in the application could block progress and make Stop unresponsive. The
remaining implementation needs cancellable, nonblocking processing; exact
task-attempt and workspace ownership; evidence provenance; full-page and
current-hash checks; and freshness at completion. Actual classification
correctness additionally requires its own independent check.

A later real five-file task with the same model finished in about 30 seconds:
it read the five records and produced the expected CSV. It did not create a task
contract or call the verifier. Accordingly it did not exercise the new guard,
and it demonstrates that the guard cannot cover tasks with no such contract.

A second real five-file task explicitly requested the contract and reached the
new guard: the shell check passed, while the per-file obligation was marked
unverified. The model had in fact read all five files, but repeatedly extended
and reran the checks in an attempt to overcome the limitation. It reached
`needs_review` after 5 minutes 16 seconds. This confirms a false-positive
completion was prevented, while also exposing an avoidable retry loop and the
fact that genuinely completed source reads cannot yet be certified by this
guard. A more explicit limitation message was added after this run; its effect
was checked in another isolated production Electron run with the same local
model and five-file prompt. That run recorded one verification attempt after
the contract, explained the unsupported check and ended `needs_review` in 75
seconds. It still could not certify the five reads that did actually happen;
this is an honest limitation, not completion of the source-verification work.

## Cancellable source-read verification

The next implementation replaces that temporary unsupported-check guard with
`source_read`, an explicit acceptance check for a workspace-relative text file
or recursive directory and an exact expected file count. It collects actual
`read_file` receipts from attempts and workers of the same durable task and
workspace. It requires the matching earlier tool call, a successful result,
the current full-file hash and complete current lines/fragments. Duplicate call
or result identities, partial pages, changed inputs and another task's reads
cannot establish coverage. Continue can reuse the same task's evidence.

The filesystem scan is asynchronous and journal inspection yields between
bounded pages. The captured 6,000-record run was checked against the exact
reconstructed synthetic inputs: 2,412 complete reads, 3,588 missing. Two measured
scans took 4.4 and 5.0 seconds; concurrent 20 ms heartbeats had maximum intervals
of 28 and 26 ms. Separate real-filesystem cancellation checks settled in less
than 1 ms after their timer requested cancellation. This is an in-process cancellation
measurement, not a measurement of the desktop Stop button or an OS-wide latency
guarantee.

A passing receipt includes a digest of the checked input collection. Async
completion and continuation gates rescan current source evidence and compare
that digest; reading a new source version does not validate outputs checked
against an older version. Compaction reports deferred source freshness as
unknown, not failed, rather than asking for redundant verification on every
checkpoint. This adds no model judge and does not increase request limits.

The short real Electron/Qwen test completed three times in roughly 45 seconds.
Each used an isolated profile, 12 synthetic service inputs and the real local
Qwen3.8 27B Q4 endpoint. The first build was followed by two runs of final build
`A5UZ4GeuBrQL7O0LRyoAP`. The final repeat used the checked-in test driver and
independently asserted every CSV row against the source generator, a completed
run and a passing recorded `source_read` result. All 12 rows matched. This is a
passing small end-to-end test, **not** a successful repeat of the 6,000-input
hour-long workload. The prior failed long runs above remain failures.

Local evidence: `tests/.tmp/source-proof-live.jsonl`,
`tests/.tmp/source-proof-final-live.jsonl` and
`tests/.tmp/source-proof-driver-live.jsonl`, with their SQLite and CSV archives.
To repeat the short test against a built desktop checkout and an idle model at
`127.0.0.1:8080`, select that build with `SPARK_BUILD_DIR`, then run:

```powershell
node --experimental-strip-types --import ./tests/register.mjs tests/live-spectre-soak.mjs --source-proof
```

The driver uses a disposable profile/workspace, no cloud providers, and a
ten-minute test stop deadline. Without `--source-proof`, the original one-to-two
hour observation mode remains unchanged. Both modes record actual elapsed time;
finishing early never counts as an hour of testing.

The first full automated run found a 16k-context regression: verbose new tool
descriptions left too little reply headroom. The schema was shortened; the
original test and its minimum reserve were retained and passed. Focused checks
also cover pagination, changed bytes, Continue versus a new task, cancellation,
ambiguous journal identities, workspace boundaries and deferred closure context.

The final complete Windows x64 automated suite passed **3,215 tests**, with
**zero failures** and seven skipped (3,222 total), in 559 seconds. Both TypeScript
checks and lint of the changed source/test files passed. The production build
passed; all eleven changed runtime files matched the live-tested stage byte for
byte. Full-suite log: `tests/.tmp/source-read-final-suite.log`. Automated fixtures
and the captured-journal replay are distinct from the three real-model desktop
runs above.

Remaining boundaries: `source_read` proves recorded source exposure, not model
comprehension, semantic adequacy of model-authored criteria or correctness of
derived results. Those need separate checks. It is opt-in through the contract;
ordinary tasks without one do not gain this proof automatically. Collections
are bounded to 10,000 text files, 20,000 directory entries, 32 MiB in total and
2 MiB per file; symlinks/junctions and binary inputs fail explicitly. This change
does not move the backend out of Electron, implement autonomous crash restart,
or establish new native ARM64/macOS validation.
