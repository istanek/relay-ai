# Release closure, 7 November 2026

## Latest measured result and release validation

The unchanged 21-module coding task **completed after 4,779.312 seconds
(79m39.312s)** on frozen build `hR150S69nxs8oLCBPniXj` (`fb0c689` runtime).
It passed **267/267 supplied cases and 53/53 independent audit groups**; all
seven protected inputs remained byte-for-byte unchanged. The owner closed all
five plan steps and its final 36/36 pinned checks passed. Ten worker batches
and the owner used **509 charged requests of 1,000** (498 chat, 11 closing
summaries), with **404 recorded compactions**. No Continue, prompt change,
test edit or restart was used.

Evidence prefix: `tests/.tmp/coding-plan-transition-reference-audit-v2-20261107-run1.jsonl`.
The model was NVIDIA Inference `azure/openai/gpt-6.1-sol`, 32k High. This is
an actual 79-minute task, not an hour of waiting after a short success. The
driver took 4,797.147 seconds including startup/cleanup. The archived SQLite,
workspace, failed intermediate checks, receipts and logs are retained. All 14
recorded owned processes exited; installed configuration stayed unchanged and
the separately loaded local Qwen remained healthy.

Correctness passed; uninterrupted responsiveness did **not**. Both real UI
reloads passed, 301 completed probes took 5–460ms, no page/HTTP errors occurred,
and the final composer was enabled. However independent Spectre recorded
**seven main-process unresponsiveness episodes, all recovered, longest 24,154ms**.
The completed probes do not include the gaps between samples. Several pauses
occurred after concurrent packaging had finished, so packaging alone cannot
explain them. Final observer availability took 541ms. GPU observation had 473
samples, 25,571–27,045MiB, no errors and at most one local inference slot; the
coding trial used a cloud model and a separate packaged local test ran during
this observation, so these are not cloud-model KV-cache measurements.

The owner needed three documentation batches to remove an obsolete pending
review statement from progress.md. Its final record attributes completed checks
correctly, the owner inspected it and verified after the final edit, and the
task closed automatically. The additional review/closure cost remains visible
in the record; worker checkpoints are not counted as successful whole tasks.

### Responsiveness correction and final validation

CPU profiling the actual archived journal identified repeated synchronous
filesystem/source inspections while recalculating context budgets. One unsent
request can calculate its reserve, prepare its messages, refit a draft and
calculate source-read capacity. Each pass previously rebuilt full and brief
closure evidence independently. The correction creates one lazy historical
evidence projection for these passes and discards it before inference. The next
request gets a fresh projection. Verification and completion never use this
projection as a substitute for checking current source bytes.

Reprocessing the same real archive and workspace in Electron 44.4.1/Node
24.21.0 took **26,572.233ms before and 1,217.671ms after** for three consecutive
preparation passes. All three prepared-message SHA-256 values match before and
after (`b65a344ff4c56063e36d4b4d7a0f93ed1f78122f213740d615b0eebae60b8bf5`),
as do the input reserve, source allowance and estimated token counts. This is
an offline performance diagnostic using real recorded data, **not another LLM
trial or a new 79-minute run**. The original archive was not modified. Proofs:
`tests/.tmp/context-replay-before-20261107-1794089538411/result.json` and
`tests/.tmp/context-replay-after-20261107-1794089588510/result.json`.

The correction is committed as `2e3ab48b0582b378dc2273be0581dceb4d500d37`.
Full regression validation passed: **3,332 passed, zero failed, seven skipped**
(3,339 total, 382.670 seconds); both type checks and lint passed. Lint reports
55 existing warnings and no errors. A preceding targeted invocation reached
the command runner's 30-second timeout; its incomplete log is retained and is
not counted as a completed test suite. The added regression changes actual
source bytes after taking a projection: fresh verification rejects the stale
evidence and the next request sees the changed file.

A fresh real-model read-only review on build `CYUVTO81MTwDzNSzysJyL` completed
in **165.071 seconds** (reviewer 136.923 seconds). The owner and reviewer closed
their plans, all 26 requested source files were covered completely, and all
38 input files remained unchanged. The owner used four rounds, the reviewer
16 rounds and seven compactions. A real UI reload passed, probes took at most
2ms, no page errors occurred, and independent Spectre recorded no unresponsive
episode. All seven recorded owned processes exited; installed configuration
stayed unchanged. Evidence prefix:
`tests/.tmp/review-planning-evidence-reference-20261107-run1.jsonl`.

That review used a prior archived generated project, not the 79-minute trial's
output. It returned a concrete timestamp-validation finding: the implementation
uses safe integers where the specification says nonnegative integers. This was
a source-review finding, not an executed counterexample; the read-only task
forbade commands. Passing the review workflow does not certify that generated
project as semantically perfect. Likewise the short review and recorded-data
performance comparison are not another hour-long endurance trial.

### Final packaged x64 validation

The final x64 package from clean `2e3ab48` passed actual desktop startup,
authenticated APIs, About/version/release notes, native Sharp image processing,
Chrome extension download, loaded images and static/animated WebGL assertions.
An actual disposable-profile upgrade from 2.5.0-rc.1 preserved its chat and bot
settings. No page errors occurred; the original executable was unchanged and
the owned copy/profile was removed. This launches both real packages; it does
not exercise the OS installation wizard. Proof:
`tests/.tmp/packaged-actual-1794090957669/proof.json`; About screenshot inspected.

The same final x64 package then passed a real local
`Qwen3.8-27B-UD-Q4_K_M` coding task in **40.752 seconds** (84 seconds for the
driver including copy/startup/cleanup). The original eight independent assertions
passed, both protected fixture hashes stayed unchanged, actual acceptance
passed and both mutating operations ended completed. Ten task usage records
matched ten charged requests; the owner used nine rounds and zero compactions.
Working/completed bot indicators and independent oversight were observed; there
were no page errors. The test used 32k context, thinking off, an isolated profile
and a copied bundle outside the checkout. It is a bounded package check, not a
long Qwen endurance trial. Proof:
`tests/.tmp/packaged-live-code-1794091030008/proof.json`. The recorded owned
temporary copy is absent and no process uses it; the pre-existing model was
not stopped.

### Final installers and delivery

Both installers and their architecture audit passed at **22:56:07 UTC**.
Each architecture contains 14 audited native binaries and two checked helpers.
Exact payload manifests cover 18,174 x64 and 18,173 ARM64 files; the NSIS decoder
extracted and hash-verified 18,258 and 18,257 files respectively, including the
portable export. This is static architecture/integrity evidence: native ARM64
execution remains deferred to the user's machine by explicit agreement. No paid
Actions retry was used.

The seven final artifacts were copied and byte-verified into `dist/2.5.0`.
Delivery proof: `.release/release-2.5.0-delivery-proof.json`. Both manifests name
clean source `2e3ab48b0582b378dc2273be0581dceb4d500d37`, build
`CYUVTO81MTwDzNSzysJyL`, source digest
`0cba893634cae037c744243cefdbd68a8359abf8651e9a202139473199ef1109`.

| Final installer | Bytes | SHA-256 |
| --- | ---: | --- |
| Windows x64 | 309240967 | `c8b83df5bd1e33fb202af6b15e1d0048f2caab3a3157747796a41438c9796a66` |
| Windows ARM64 | 289587577 | `10ac6f00ec4fa8ff8208eb893c9ae950279be303a5e4d55802e6a37d1025e5b7` |

The older 40b588e artifacts below were hash-checked and preserved at
`dist/2.5.0-pre-planning-fix-40b588e`; they are not the final delivery. Publication
uses the exact final source commit for tag `v2.5.0`; later evidence-only commits
do not imply a different installer build. The publishing helpers verify remote
asset sizes/digests and the tag against this delivery. Windows installers are
unsigned. No new macOS installer is included.

## Earlier checkpoints (historical)

The preceding candidate completed the original coding workload in 59m20.916s:
267/267 supplied cases, 53/53 independent audit groups and all seven protected
inputs unchanged. Its structured plan closed, but repeated source recovery was
expensive and the exported work log retained an obsolete pending-review summary.
See [the original measured result](FINAL-COMPLETION-VALIDATION-2026-11-07.md).

## Changes under validation

For implementation workers, the existing context planner lets complementary current-source exchanges
borrow the unused part of the soft output reserve. At 32k this can keep a
coherent source batch instead of repeatedly discarding it to reserve an 8k
answer. It retains a 4k reply allowance (or the smaller configured allowance),
the physical context ceiling, revision checks, explicit omission boundaries and
the same journal. It introduces no new cache, model, recovery loop or task limit.
Output-cutoff recovery keeps its full planned response reserve; owners and
read-only reviewers retain their previous allocation policy.

The existing owner reconciliation turn explicitly accounts for a user-requested
work log or status report. An obsolete final summary remains a documentation
obligation: the owner supplies actual review/check facts to a bounded update,
preserves earlier failures and reviews/verifies the update before completing.
This is model guidance, not a semantic proof that every report is correct; no
file is rewritten or task marked complete automatically. Unrequested work logs
are not created.

## Evidence

- A larger-source regression failed before the retention correction and passed
  afterwards. The complete source batch survives three planning exchanges and a
  SQLite reopen while retaining at least 4,096 reply tokens. A smaller initial
  fixture already passed before the change; it is not claimed as a reproduction.
- The first full-suite attempt exposed three regressions in broad application
  of the retention change: reviewer fixture retention, output recovery reserve
  and ordinary-owner compaction. The change was restricted to implementation
  workers outside output recovery. All 33 tests in the two affected files then
  passed, retaining the original assertions. The failed full log remains saved.
- Native ARM64 workflow `42406491924` could not start any job. GitHub reported
  failed recent account payments or a spending limit; there were no test steps
  or native results. This is an infrastructure block, not a platform pass.
- Clean full validation on `9d14784`: 3,324 passed, zero failed, seven skipped
  (3,331 total; 344.071 seconds). Both type checks and lint passed. The production
  dependency audit returned zero known vulnerabilities.
- Frozen production build `TJ083qIZTegB3Rjpl-1xj` passed; all 542 runtime inputs
  match source commit `9d14784`. No runtime changes during the trials below.

## Actual-model gates on candidate 9d14784

| Gate | Actual task duration | Checks | Recorded rounds / compactions | Result |
| --- | --- | --- | --- | --- |
| Local Qwen3.8-27B-UD-Q4_K_M, High, 32k, two batches | 291.203s | 14/14; 3/3 protected inputs unchanged | 22 / 2 | Passed |
| NVIDIA gpt-6.1-sol, High, 32k, same two-batch task | 447.711s | 14/14; 3/3 protected inputs unchanged | 46 / 16 | Passed |

Both owners continued automatically after the first worker returned actual
failed checks for the not-yet-written second batch. Neither test received a
Continue, prompt edit, runtime change or manual workspace repair. Each worker
made one explicit verification; final owner verification passed. Actual UI reload
passed during each run, with zero page errors; local probes were 0–38ms and
cloud probes 0–63ms. Both archives retain SQLite, workspace and Spectre events.
All 11 local and 13 cloud owned processes exited, installed configuration hashes
are unchanged and the pre-existing model remains healthy. The passive local GPU
observer was explicitly stopped after completion, using its recorded process
birth time and exact command ownership; no installed app/model was terminated.

These short tests overlapped, so their durations are not a controlled model
latency comparison. They establish two-batch handback, not hour-long endurance.
The same-build actual read-only reviewer gate failed after 215.342s: the owner
delivered a scoped answer, but the reviewer stopped after repeated inspections
with two unfinished plan steps (25 rounds,15 compactions). All26 requested source
paths were exposed completely and38/38 workspace inputs were preserved; those
facts do not make its unfinished review a pass. Actual UI had no page errors.
All13 owned processes exited. Installed configuration files changed concurrently
at19:55:17 UTC, so this trial does **not** establish configuration preservation;
the isolated host/driver record does not identify the author of that change.
The failed archive/prefix remains untouched.

The concrete recovery defect is reproduced: complete exact `history_recall`
results did not qualify for the source working set, whereas equivalent
`obs_recall` results did. The same retention test now exercises both public
paths. The history path failed before the repair and both pass afterwards,
including SQLite reopen and rejecting a historical revision after a newer read.
The correction admits only an exact complete one-page transcript matching a
successful read from this conversation; searches, partial pages and fabricated
transcripts do not establish coverage. It changes neither reviewer limits nor
the progress guard. Full revalidation, a fresh actual reviewer trial and the
original coding workload remain pending on this corrected candidate.

Candidate `df38714` passed clean full validation:3,325 passed,zero failed,seven
skipped (3,332 total;366.024s for tests),both typechecks and lint. The only runtime
file changed from9d14784 is lib/context.ts. The fresh reviewer uses the identical
driver,workload,prompt and assertions; the prior short handback tests remain
explicitly prior-build evidence. The upcoming full task exercises implementation
handoffs again on the corrected runtime. No new limits or progress exemptions
were added. Production build `history-closure` is being prepared.

Native ARM64 retry `42408104454` on `9d14784`, requested after the user restored
Actions, again had no test steps: GitHub returned the same payment/spending-limit
annotation. This remains missing native-platform evidence, not a code failure
or a passing native check. The user confirmed Actions credits are exhausted and
explicitly accepted proceeding without CI, with native ARM execution deferred to
their ARM machine. Do not dispatch further Actions runs. Cross-built ARM64
payload/architecture checks must be labelled separately from that pending native
execution. No version bump, release or main merge yet.

Raw local evidence uses the `release-closure` prefix in `tests/.tmp/`. Previous
trials, including failures, are retained under their original names. Installed
profiles and the loaded local model are outside the isolated test's ownership.

## Final-plan transition correction

Build `vzERMS6aipfYqRJRfA2Xf` matched all542 runtime files at `df38714`.
The unchanged real reviewer trial `review-history-closure-reference-20261107-run1`
also failed:183.101s overall,158.787s reviewer,18 reviewer rounds/10 compactions.
All26 source paths were exposed completely,38/38 inputs preserved,all13 owned
processes exited,installed configuration unchanged and the loaded model healthy.
The reviewer closed all three plan steps and delivered a concrete source finding,
but its last `update_plan` reached the stagnation threshold immediately before
its ordinary final answer. This remains a failed trial, not a retroactive pass.

The correction admits only the transition of the same existing nonempty pending
plan to all completed steps. The next response still uses ordinary completion
and verification gates; progress counters and shared limits are not reset.
Repeated, erased or renamed plans and a further unchanged inspection do not
renew the opportunity. A controlled regression failed before the fix; all44
focused tests now pass, including a failed artifact-verification case that must
remain `needs_review`. Typecheck passes. These are regression tests, not a real
model result. Fresh full validation and actual model trials remain pending.

## Candidate fb0c689: real reviewer passed; coding gate in progress

Full validation:3,331 passed,zero failed,seven skipped (3,338 total;377.041s),
both typechecks and lint passed. Frozen build `hR150S69nxs8oLCBPniXj` matched
542/542 runtime inputs. The unchanged actual reviewer gate completed in247.014s:
reviewer221.139s,24 rounds/17 compactions; owner4 rounds/zero compactions.
Both plans closed,26/26 source paths exposed,38/38 files preserved,actual reload
passed,zero page errors. All12 owned processes exited,configuration unchanged,
local model healthy and SQLite/workspace/Spectre archives retained.

The original21-module coding workload is now active under
`coding-plan-transition-reference-audit-v2-20261107-run1.jsonl`,same frozen build,
unchanged prompt/protected inputs/audit,32k High NVIDIA model,7200s/1000 requests.
No result is claimed yet. Installers may be prepared in parallel with version-only
metadata changes; publication requires inspecting this gate and packaged checks.
Concurrent packaging means this is not an isolated latency benchmark.

## Packaging checks and retained preparation failures

Preparing the first2.5.0 stage exposed a packaging-script defect: it injected
Next tracing roots already present in current configuration. A regression using
the actual Next config failed before and passed after the correction;11 release
stamp/staging tests,checkjs and lint pass. No agent runtime change was required.
Source07e1423's x64NSIS decoder verified18255 extracted files. The actual x64 app
passed startup/authenticated APIs/About2.5.0/nativeimages/Chromeextension/static
and animatedWebGL,plus an actual disposable-profile upgrade from2.5.0-rc.1:
chat and botsettings preserved,no pageerrors,owned profile/copyremoved. This
launches both real packages; it is not a test of the OS installation wizard.
Proof:tests/.tmp/packaged-actual-1794085180517/proof.json.

That metadata candidate still embedded RC release notes in About. ARM packaging
was ownership-checked and stopped; no installed application/model was stopped.
Source40b588e updates the About release text and the packaged live-test launcher
(which had selected the closing splash window). The initial local attempt
failed before inference,runIdnull,36s; its record is retained as a launcher
diagnostic,not a failed or successful model trial. Six feature-guide tests pass,
as do lint/checkjs. A fresh local test and clean final package stage are active.
The lineage proof compares542 runtime inputs: only package version metadata and
RELEASE_NOTES text differ from frozen hR150S69nxs8oLCBPniXj; FEATURE_GUIDE and
agent logic are identical. Final package audit and coding-gate results pending.

The next packaged local launch reached the real main window but its driver used
the previous always-visible bot navigation. It stopped before sending a prompt
(70 seconds, no run ID or inference). That diagnostic is retained as
`packaged-live-code-1794085554939`; it is not a model failure. The driver now
opens/closes the actual bot menu when selecting a bot or inspecting its status.
No response, fixture, task assertion or runtime behavior was changed.

The fresh actual packaged local trial passed: `packaged-live-code-1794085872977`,
run `mw6wfm64bbdh7z`, Qwen3.8-27B-UD-Q4_K_M, thinking off. The model task took
24.413 seconds; the driver including copy/startup/cleanup took75 seconds. All
eight independent assertions passed, both original fixture hashes were
preserved, recorded acceptance passed, both mutating operations completed, and
eight task-usage records matched eight charged requests (seven owner rounds).
Actual working/completed bot indicators and independent oversight were observed;
there were no UI page errors. The package ran outside the checkout using an
isolated profile, with no installed profile or model credentials reused. This
is the07e1423 package with identical agent logic, not a long local-model stress
test. Final40b588e desktop/upgrade checks separately verify the corrected About
text. Driver syntax, lint and checkjs passed after the menu correction.

Final source40b588e/build6bUWXnMY85JNKj5CuGI3g passed the actual x64 desktop
and upgrade test: `packaged-actual-1794086363288/proof.json`. This additionally
opens the About notes and asserts the real2.5.0 heading. Actual startup,
authenticated APIs, packaged native Sharp, downloadable Chrome extension0.3.8,
loaded image, static WebGL and changing animated WebGL all passed. Upgrading the
same disposable profile from2.5.0-rc.1 preserved its chat and bot settings.
There were zero page errors; the original executable was unchanged and the
owned copy/profile was removed. The OS installation wizard was not exercised.
The x64 NSIS decoder extracted and hash-verified18,255 files. ARM64 packaging
and the long coding trial are still pending at this checkpoint.

Both final installers and the architecture audit completed successfully at
21:41:03 UTC. Each architecture contains14 audited native binaries and two
checked helper executables. The packaged app manifests contain18,171 x64 and
18,170 ARM64 files; NSIS decoder checks cover18,255 and18,254 extracted files
respectively, including the portable-export payload. This is static ARM64
integrity evidence; `arm64NativeExecution` remains explicitly false.

Verified delivery: `dist/2.5.0`, source
`40b588ea96bb7018e344a3965e254ddd98c75ee1`, build
`6bUWXnMY85JNKj5CuGI3g`. Installers:

| Architecture | Bytes | SHA-256 |
| --- | ---: | --- |
| Windows x64 | 309280776 | `5003714b2cfb851702bf9bec0ad981b7d9714e116f306a94cf186596160a7d2b` |
| Windows ARM64 | 289626448 | `52d2e3ccc1f4a89965bcca5bd53f63f4b3e3a4fff63ea981c0641f77f254a328` |

The delivery proof verifies all seven copied artifacts against the audited
stage. No installer publication is claimed at this checkpoint; the unchanged
long coding task is still active with267/267 supplied assertions passing.
