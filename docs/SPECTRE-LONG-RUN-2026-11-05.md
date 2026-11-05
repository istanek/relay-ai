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

The driver uses a disposable profile/workspace and no cloud providers. Proof
modes default to a ten-minute stop deadline; `RELAY_SOAK_MS` can explicitly extend
it up to two hours. Without a proof flag, the original one-to-two-hour observation
mode remains unchanged. All modes record actual elapsed time; finishing early
never counts as an hour of testing. `RELAY_SOAK_ITEMS` sets the workload size.

The first full automated run found a 16k-context regression: verbose new tool
descriptions left too little reply headroom. The schema was shortened; the
original test and its minimum reserve were retained and passed. Focused checks
also cover pagination, changed bytes, Continue versus a new task, cancellation,
ambiguous journal identities, workspace boundaries and deferred closure context.

At the source-read checkpoint, the complete Windows x64 automated suite passed **3,215 tests**, with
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

## Listing larger workspaces

The old `list_files` tool returned at most 500 entries and suggested narrowing
the path. A flat directory with more than 500 files could not be fully enumerated
that way. The tool now supplies bounded asynchronous pages with `next_cursor`,
`truncated` and a per-page `returned` entry count. The cursor also retains `listed`
(entries returned so far) and `first_path`, so normal history compaction does not
force the model to reconstruct a running total or re-list the first page.
Old saved cursors still navigate but omit cumulative fields they did not retain.
These fields describe traversal progress, not an immutable directory total or
trusted completion evidence. Keep the same path and depth
and pass `next_cursor` as `cursor`. A null cursor means this traversal ended.
Pages are capped at 500 entries and normally 6,000 bytes of entry JSON; a single
long filename can exceed the byte target so traversal can still make progress.

The cursor is scoped to the workspace, directory and depth. Listing skips
discovered symlinks/junctions and generated dependency folders, preserves an
explicitly selected junction workspace, and checks resolved containment before
traversing each directory. Cancellation is checked between asynchronous reads.
These are live directory pages, not a frozen snapshot: changes before the cursor
require a fresh listing. They do not certify source reads or task completion.
The workspace browser's existing synchronous listing API is unchanged.

Before the live-driven cumulative-progress correction below, the complete Windows x64 suite passed **3,221 tests**,
with zero failures and seven skipped (3,228 total), in 321 seconds. Both TypeScript
configurations and changed-file lint passed. The production build completed via
the full bundling path; build `pNT2lAu2rC01Yjsr0G_p2` matches 536 checked runtime,
extension, public and package inputs in the checkout, including both changed
runtime source files. Logs and input hashes are recorded in
`tests/.tmp/listing-final-full-suite.log` and
`tests/.tmp/listing-runtime-equivalence.json`.

`tests/workspace-listing.test.mjs` checks full enumeration of 1,203 real files,
recursive order across page boundaries, bounded results, empty/end pages,
cursor scope, traversal protection, cancellation and a junction workspace.
The same cases also run on Electron's Node. The existing 16k context-head check
retains its minimum response reserve; no limit was weakened to accommodate the
new schema.

The live driver additionally supports `--listing-proof` (650 files by default).
It asks the actual local model to follow pages through the desktop app, compares
every recorded filename against the generated directory, rejects a terminal
command workaround, and checks the reported count and endpoint filenames.
Its output archive distinguishes an actual pass from merely starting the test.

The first actual 650-file run returned all files in eight pages but failed as a
task: after history compaction the model lost its running count, repeated pages
and reached the unchanged stagnation guard (`needs_review`, 168 seconds).
This motivated the cumulative cursor metadata above; increasing retry allowances
would only prolong that loop. The failed record remains in
`tests/.tmp/listing-proof-live.jsonl` and its archives.

The corrected production build `vLgQZwJZwJp5qBQZ9rAjU` passed the same real
650-file task in **63 seconds**, eight `list_files` calls, with no command
workaround or repeated pages. The test compared all recorded filenames to the
actual generated directory and checked the final count and first/last names.
Settings worked and the active chat reopened after reload with a visible Stop
control and the original single run. Evidence:
`tests/.tmp/listing-progress-retry-live.jsonl` and its SQLite/app/observer archives.
All 536 compared runtime inputs match this build.

An intervening launch failed its Settings assertion before starting a model
task (`tests/.tmp/listing-progress-live.jsonl`). The hidden-window driver could
click server-rendered controls before client hydration; it now waits for the real
client endpoint load before its first click and captures page/HTTP errors. The
successful repeat above uses that readiness check. This does not convert the
failed launch into a successful test.

Final regression after that correction: **3,222 passed, zero failed, seven
skipped** (3,229 total), 317 seconds; both TypeScript configurations and changed
file lint passed. Log: `tests/.tmp/listing-progress-full-suite.log`.
The same fully bundled build also passed the 12-input source/output proof in
32 seconds, including interactive Settings and reopening its running chat.
Evidence: `tests/.tmp/source-proof-interactive-live.jsonl` and archives.

The long-run sampler now reads persisted status through a read-only SQLite
connection and probes the real task HTTP route for independent supervision.
It no longer downloads the entire growing conversation every 15 seconds. The
task route still assembles its normal operation/attempt data; this is not a new
constant-cost monitoring endpoint.

### Desktop-test boundary found during the larger run

An attempted UI reload during the 3,000-input run exposed missing static assets
in the earlier `.next-source-proof/standalone` directory. Its backend and model
task kept running, but scripts/styles returned 404 and the chat could not be
opened interactively. The presence of the server-rendered New chat button was
not sufficient evidence of a working UI. This limits the earlier source-proof
runs to their actual backend/model/verification coverage; they do not establish
successful interactive desktop behavior.

The newer isolated `.next-listing` stage was built through the complete
`npm run build` path, including `bundle.mjs`. Actual Electron checks opened and
closed Settings and opened it again after reload. A separate actual observer
freeze was reported unavailable, replaced after exit, and resumed observation.
The proof driver now refuses a build with missing bundled static assets,
exercises Settings, and requires the active chat to reopen with a visible Stop
control and the same single run. A page reload check that fails is not counted
as a pass just because the backend finishes.

### 3,000-input real-model result

The isolated Qwen3.8-27B-UD-Q4_K_M task `mw382ufe93gn1d` ran from 07:26:53
to 08:27:46 UTC on 5 November: **60 minutes 53 seconds**, one attempt, no manual
Continue or injected repair instructions. It reached `completed` with a passing
recorded `source_read` check for all 3,000 inputs. A separate comparison against
the input generator confirmed exactly 3,000 CSV rows: no missing identities,
duplicates, wrong values or wrong classifications. The model found and inserted
a temporarily missing service-1500 row during its own final checks. It also
recovered from two edit errors and one command error. Those historical errors
remain recorded; success means the final result passed, not that every step did.

The sampler recorded 244 samples, no probe errors and no unavailable-observer
sample. Main-process RSS ranged from 192 to 308 MiB; the final sample was 290 MiB.
The app recorded 227 model rounds, 3,227 tool calls and 202 context compactions;
one output recovery and one stream recovery occurred. This was a single-agent
local-model workload, not a simultaneous multi-agent test.
Whole-card GPU use measured from 07:47:54 UTC onward ranged from 24,869 to 24,961
MiB out of 32,607 MiB. That is a partial-window measurement of the whole RTX 5090,
not isolated model/KV usage or a multiple-worker quality comparison. The observer
sample can trail the authoritative run state by its polling interval.

This run used the older `A5UZ4GeuBrQL7O0LRyoAP` build. The missing-static-assets
boundary above applies: it establishes long backend/model/verification behavior,
not long interactive-UI behavior, and does not test the new paginated listing.
The test's two explicitly requested contract checks prove input exposure and
output existence; exact derived output correctness was additionally checked
outside the app. This is not evidence that arbitrary weak contracts prove every
user requirement, nor that the earlier failed 6,000-input workload now passes.

Local evidence: `tests/.tmp/source-proof-3000-live.jsonl`, its SQLite/CSV archives,
`tests/.tmp/source-proof-3000-summary.json` and the independent progress/GPU log.
The CSV SHA-256 is
`d9a8d9256724a310dd92634a06577dd0533f2850ea37969874ef697721acc82b`.

### Collapsed desktop history during long runs

The subsequent 4,000-input interactive test exposed unnecessary DOM growth:
`RunReceiptView` mounted its entire tool history even while native `<details>`
was closed. The visible live steps were accompanied by a second, hidden list.
At 21 minutes a real CDP measurement counted 25,223 DOM nodes and 3,073 list
items. Main-process memory and task probes remained responsive; this observation
does not by itself establish a JavaScript heap leak.

Receipt content is now mounted only while expanded, using the existing disclosure
state. Collapsing releases its rows; notices, artifacts and the durable run record
remain available. No task execution, completion or retention rules changed.

`tests/ui-long-run-receipt.mjs` reopens a copy of the **actual completed 3,000-input
SQLite archive**, with model connections disabled, in real Electron. The old
build fails the collapsed-row check with 3,229 hidden tool rows. New production
build `sz7mCzpTdr-pBjOVydz5N` passes: 492 DOM elements initially, 17,122 expanded
with all 3,229 tools, and 496 after collapsing with zero mounted tool rows.
Keyboard reopening, focus restoration, page reload and unchanged stored tool
counts pass. No fabricated messages or provider responses are used. Both type
checks and changed-file lint pass.

Evidence: `tests/.tmp/long-run-receipt-before-proof.json` (expected reproduction
failure) and `tests/.tmp/long-run-receipt-proof.json` (fixed desktop pass).
The 4,000-input task used its original build: do not attribute a
later UI change to that long-run result. DOM counts establish removed render work,
not a guaranteed proportional reduction in process RSS. Concurrent local build
and archive-replay checks mean its resource samples are not an isolated benchmark.

### 4,000-input interactive test: failed output completion

Run `mw3aonsze6670h` ended `needs_review` after **51 minutes 25 seconds** with
only the CSV header, so its independent completion assertion **failed**. The
model planned to read all sources before classifying/writing them, completed
4,000 distinct record reads, then paged historical results 62 times and repeated
previous pages. The unchanged stagnation guard stopped it after correction.
The single command inspected CSV counts; it did not generate the missing data.
This is not a passed long-task result, despite successful reads and responsive UI.

Actual interactive Settings and the initial active-chat reload passed. A second
reload at 45 minutes reopened the same run in 2,554 ms with Stop available and
still one attempt. At termination the composer was usable and Stop disappeared;
that UI observation does not turn `needs_review` into task completion. Across
206 samples there were no probe errors or unavailable-observer samples. Main RSS
ranged from 202 to 406 MiB, renderer RSS 129 to 753 MiB, whole-card GPU use
24,909–25,056 MiB. Probe times were 4–932 ms. These are mixed-workload observations,
not an isolated performance or multiple-agent quality benchmark.

Evidence: `tests/.tmp/source-proof-4000-interactive-live.jsonl` plus its SQLite,
CSV, app and observer archives; `source-proof-4000-summary.json`,
`source-proof-4000-late-reload.json` and `source-proof-4000-finished-ui.json`.

The next correction revises the existing output-budget guidance: large
file-producing tasks should read, derive and persist small batches, including
processed/next IDs, before collecting further inputs. It changes neither the
test request nor acceptance thresholds, tool permissions, stop behavior or
stagnation limits. It is **not yet validated by a repeated live task**. An initial
longer addition to the core prompt reduced 16k response headroom below the
regression minimum and was rejected. Replacing/shortening existing guidance
instead preserves that headroom; 36 focused context/output-recovery tests pass.

### Read progress before the first artifact

The shorter 240-record repeat with guidance alone ended `needs_review` after
19m04s with no output: 374 record reads covered only 80 distinct records. It
reproduced alternating rereads of compacted groups. Inspection of its actual SQLite checkpoint
showed that pure file-reading work was absent from the durable evidence projection:
that projection was emitted only after writes, delegation, browser activity or
verification. The extractive memory retained filenames but no collection summary.

`recordedRunEvidence` now derives bounded historical read metadata from matching,
successful tool receipts: calls, distinct complete paths and reads since a
recorded write. Four or more reads retain that metadata and recent read identities
in the existing compaction checkpoint, even before the first artifact. The same
metadata is available through the existing run recall index. Source bodies are
not pinned, counts do not certify full exposure or correct interpretation, and
no additional state machine, database or acceptance exemption is introduced.
The existing guidance asks authorized file-producing tasks to persist derived
batches before further collection. The normal current-input reservation is unchanged.

Production build `gufpPx5yNTZdVosQTzpkh` in the isolated read-progress stage matches
536 runtime inputs. Both TypeScript checks pass; changed-file lint has no errors
(two pre-existing unused destructured variables in the evidence tests). All 72
focused evidence/context/output tests pass. The full suite passes 3,224 tests
with zero failures and seven skips (3,231 total). Live completion on this build
was initially pending; the real short-task result follows. These code checks
alone do not establish successful long-task recovery.

The new live run `mw3dfrqbe92x45` actually retains `fileReadProgress` at compaction.
Before collecting all inputs it created `audit_progress.csv`; at 10:01:11 UTC
an independent read found 50 unique rows, all with correct values/classifications.
That is evidence of interleaved persistence, not yet full task completion.
Evidence: `source-proof-240-read-progress-live.jsonl` and
`source-proof-240-read-progress-partial.json` under `tests/.tmp/`.

The same run subsequently **completed in 13m03s** with all 240 independently
checked rows correct, no duplicates or missing rows. It repaired five missing
intermediate rows and completed its last batch without operator instructions.
Recorded input reads include 15 later rereads during its own repair, not a claim
that every successful run reads every file exactly once. There were 47 model
rounds, 307 tool calls, 14 compactions, one stream recovery and one output
recovery. Initial interactive Settings and active-chat reload (2,302 ms) passed
with one attempt. Across 53 samples the task probe took 4–71 ms with no errors
or unavailable-observer samples. Main RSS was 199–281 MiB, renderer 129–235 MiB.
CSV SHA-256: `12c3abb50660aa5a5cc2b207c6a7efefa08d5ef1f7a0f2603ec4fff287dbf375`.

A same-request 4,000-input repeat on this build (`mw3dxrzgn1y6z8`) **failed after
5m03s**, with 15 distinct source records read and one CSV row saved. Qwen returned
7,846 output tokens, including 7,845 reasoning tokens, with `finish_reason=stop`
and no answer or tool call. The loop immediately raised "The model returned no
answer." No compaction had occurred: this failure is separate from the earlier
read-progress loss. The initial oversized tool batch had recovered, and the
completed source reads had renewed the existing recovery allowance.

The driver archived the actual database before its final UI assertion, which
also failed because it checked the visible SSR composer before client hydration.
That assertion is not evidence of a locked conversation. It now waits for the
actual enabled composer before checking final usability. The same driver also
checks a late reload after 45 minutes. Evidence for this failed run remains in
`source-proof-4000-read-progress-live.jsonl` and its SQLite/CSV/app/observer files.

### Empty normal-stop responses

The next correction treats a response with normal `stop`, no answer text and no
tool calls as an unusable completion. It uses the existing stream-recovery
allowance: one retry per actual progress episode, preserving completed actions,
task scope and the shared request budget. A reasoning-only empty response lowers
reasoning for this run using the existing output-recovery function. Persisted
generation settings remain unchanged. Repeated emptiness without progress ends
with an accurate error; filtering, Stop, closing and output cutoffs retain their
own semantics. This adds no new autonomous task restart or retry controller.

Four new controlled-provider regressions exercise preserved writes, allowance
renewal only after intervening tool progress, consecutive empty responses,
filtering and cancellation during recovery. All 91 focused tests and both type
checks and changed-file lint pass. The complete suite passes 3,228 tests with
zero failures and seven skips (3,235 total; 334.6 seconds).

Production build `YvS1NpBNKCDTye3vBz2iw` in the isolated empty-response stage
matches all 536 compared runtime inputs. A real 12-input task
(`mw3egzki4umoci`) passed in 32 seconds: all CSV values independently correct,
active-chat reload with one attempt and a usable final composer after actual
hydration. It does not claim to have naturally triggered the empty-response
case. Evidence: `source-proof-12-empty-response-live.jsonl` and its archives.
A same-request 4,000-input task (`mw3ej5wtbtz2bl`) started at 10:27 UTC with a
two-hour maximum, independent file/GPU sampling and late/final UI checks. Its
result is pending. The short passes are not hour-long or simultaneous
multi-agent validation.
