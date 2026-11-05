# Exact task inputs during compaction — 5 November 2026

This continues the failures recorded in
[the assignment investigation](CODING-ASSIGNMENT-2026-11-05.md). The target is
preserving exact recorded input, not raising request limits or declaring a
model-generated interpretation authoritative.

## Change

The existing context selector gives successful `read_file` results for exact
workspace paths named in the human task priority over unrelated older working
source. Coding workers obtain that reference from the durable original task,
not from a coordinator's rewritten assignment. No particular filename or file
extension is special. The source remains an ordinary tool result in its original
call/result group; its contents do not become system instructions.

Retention uses the existing journal, latest recorded file revision, and current
run/user-turn scope. It keeps complementary read ranges and does not resurrect
already omitted or packed evidence. A newer recorded write retires the older
revision. Exact originals remain available through the existing history and
observation recall tools when retention cannot fit.

Named input results together have an estimated-token ceiling of 4,096, or one
quarter of the normal input budget when that is smaller. Complete parallel
call/result groups are retained atomically: companion results do not consume
the named-input share, but the entire group still has to fit the physical
working-input ceiling. They may use part of
the soft output reservation, under the same physical admission rule that leaves
at least 1,024 tokens for a useful reply. Actual mandatory input can still prevent
retention. This is bounded priority, not a promise that arbitrarily large source
documents remain inline forever. Existing Stop, task ownership, verification,
request limits, provider and reasoning preferences are unchanged.

## First real trial and follow-up

The first candidate passed 16 focused tests and the full regression suite:
3,244 passed, zero failed, seven skipped, 3,251 total (570.773 seconds).
TypeScript, checkJs, targeted lint and production build passed. Its isolated
build is `Jg47j-rfp583z5P53yqJz`, in
`.release/relay-named-input-20261105` / `.next-named-input`; all 538 runtime inputs
matched that candidate.

The first real trial uses the unchanged, initially failing order-engine fixture,
local Qwen3.8-27B-UD-Q4_K_M, 32k context, explicit test-only Low reasoning, and
Spark plus the configured coding worker. The original tests and specification
are immutable. Requests, journal, UI reloads, independent Spectre observations
and GPU samples are captured privately. This is a real Electron/model/tool run.

That trial exposed a remaining gap: the coordinator's exact specification left
context while constructing its larger contract, despite fitting within the
named-input size allowance. The first candidate still required this historical
input to fit below the soft reply reserve. The follow-up uses the physical
working-input ceiling instead, while retaining the fixed input share. A new
focused test exercises that boundary.

The first complete task ended `needs_review` after 1,183.459 seconds: 116 model
requests and 48 compactions across Spark and two serial worker attempts. The
second worker was dispatched automatically. Original acceptance tests passed
125/125, but the external specification audit passed only 29/32 groups: unsafe
cart quantities/prices, duplicate zero-price quantity overflow and invalid unused
stock entries remained incorrect. All five original input hashes matched and
progress.md was absent. This is not a successful full-task run.

An additional contract failure was concrete: the coordinator represented
"test file unchanged" as `file_contains` with the file's SHA-256 as the expected
literal text. The actual test file stayed unchanged, but naturally did not contain
its own hash. The existing browser-only check correction refused that correction.
Neither the checks nor the source specification were weakened to turn this green.

The exact specification stayed visible in all 77 first-worker requests after its
read, while the coordinator retained it for only five requests. Captured requests
also showed another loss: exact command assertions disappeared after compaction
and reappeared after rerunning the same failing command. The follow-up therefore
reuses the existing bounded command receipt in the durable context checkpoint,
including its brief projection. It preserves the latest failure's exact stderr
prefix, stdout tail, exit status, original message ID, omitted-character counts
and staleness after later edits/commands. A later successful command is identified
separately; it does not by itself prove the earlier failure repaired. This does
not create a second command journal or replace current verification.

The first combined follow-up passed 43/43 focused checks and the full suite:
3,246 passed, zero failed, seven skipped, 3,253 total (338.068 seconds).
Production build `cMfREFaWd4-QkcKjgmdYS` in
`.release/relay-input-and-failure-v2-20261105` / `.next-input-failure`
matched all 538 runtime inputs. TypeScript and checkJs passed; targeted lint
had zero errors and two existing unused-variable warnings in the evidence test.

Its real full-task trial exposed a batch-accounting gap: explicitly preserving
package.json could consume the named-input allowance with a large companion
test-file read. A worker's combined specification/test read could itself exceed
that allowance even though the specification alone fit. Charging only the named
results to their share, while still charging the **whole atomic exchange** to
the physical input ceiling, fixes that discrepancy without increasing the
context window. The resulting 44 focused checks pass, including two parallel
read batches, repeated 32k compaction and SQLite reopen. Final production/live
validation of this last adjustment is recorded below. Short focused
test runs overlapped the first live trial; elapsed times are not an isolated
performance benchmark.

The combined follow-up completed its real trial in 842.606 seconds with
75 requests and 26 compactions. Its worker finished in 501.106 seconds and
passed the original 125/125 tests, with progress.md present and all five original
inputs unchanged. The coordinator then repeated already-complete source reads
and ended needs_review before its own verify_task. Each returned read marked
sourceInspection.complete=true; the existing bounded correction explicitly
directed it away from repeated inspection. External audit was only 22/32:
safe-integer validation, unused inventory validation, empty-cart option
validation and refunds in delivered state still failed. Do not call this a
successful task or an accuracy improvement over the first trial.

The exact failure checkpoint survived all 51 worker requests after it first
appeared; every retained receipt matched its original journal. The source-share
bug remained visible: only 6/17 coordinator requests after its first SPEC read,
and 4/55 worker requests after its first read, retained the exact specification.
This directly motivated the batch-accounting adjustment. One overlong contract
response hit its output ceiling and recovered automatically; an invalid
behavior/file-presence contract was rejected and then corrected by the model.

Runtime checks for that diagnostic trial: initial reload 2.233 seconds, usable
final composer, terminal Spectre agreement after 7.214 seconds, 57 probes at
6–57 ms, no page/HTTP errors, 87 GPU samples at 26,226–26,763 MiB device-wide,
at most one active model slot, and three journal-matching handback command
receipts. The final build/full suite were prepared during part of this run;
do not treat its elapsed time as a clean performance comparison.
Evidence prefix: `tests/.tmp/coding-input-failure-full-low-20261105.jsonl`.

## Final grouped-input candidate

The final production build is `besxHRf9L4CFBgSeD0uzx`, in
`.release/relay-input-groups-20261105` / `.next-input-groups`, with all 538
runtime inputs matching the checkout. Its full regression suite passed 3,247
tests, zero failed, seven skipped, 3,254 total (325.188 seconds). The 44 focused
checks, TypeScript and production build pass; targeted lint has zero errors
and the same two existing test warnings. The unchanged checkJs inputs passed
earlier in this turn.

A fresh whole-task trial uses the same original broken fixture, same model,
32k context and explicit Low setting. No build/regression suite overlaps it.
Evidence prefix: `tests/.tmp/coding-input-groups-full-low-20261105.jsonl`.
The trial ended `needs_review` in 700.403 seconds: 68 total requests and 26
compactions across the owner and two serial workers. The first worker completed
in 514.980 seconds, the second in 34.879 seconds. Original tests passed 125/125;
the external specification audit passed 31/32 groups. Inspection isolated the
remaining delivery validation defect: `zone in BASE` admits inherited names
such as `toString`, although the specification allows only EU/US/OTHER. All five
original inputs were unchanged. progress.md existed but was written late, so
this does not prove incremental progress preservation.

Captured requests retained exact SPEC.md in all 18 owner and 43 first-worker
requests after their first read. All 37 first-worker failure checkpoints matched
the original command journal. The second worker only reran the baseline tests.
Both workers passed their own 10/10 verification checks, but the owner repeated
already-complete source inspection and never ran its own verify_task. That is a
separate phase-transition failure; successful input retention did not complete
the task. The external audit also remains independent of the original suite.

Actual desktop/runtime checks: reload 2.381 seconds, usable final composer,
terminal Spectre status agreement, 48 probes at 6–77 ms, zero page/HTTP errors,
73 GPU samples at 26,169–26,855 MiB device-wide, at most one active model slot.
Four handed-back command receipts, including two failures, matched the journal.

## Inspection-to-verification transition

The next candidate moves the existing owner verify_task dispatch to the end of
a completed source-inspection phase, rather than waiting for the model to emit
a final answer. Only the configured coding owner is eligible, after worker
settlement and current source coverage. Real tool results return to the normal
loop; this does not mark a task completed, change criteria, substitute worker
checks, or disable final completion/review gates.

Automatic attempts are bounded by the actual contract/artifact/project-input
fingerprint. Unchanged failures are not rerun, including refusals without a
verification receipt. Changed implementation can be checked again. Queued user
input, Stop, step interruption, insufficient remaining allowance and closing
time defer the transition. Owned resources settle first; source coverage is
rechecked after shutdown, and worker-pinned project input checks remain intact.
Explicit, final-answer, inspection and resume verification share the existing
dispatch/journal/approval path.

### First transition trial and correction

Build `FHK-4usZ2xBkJtPDztTnt` matched 538 runtime inputs. The original whole
project trial ended needs_review after 768.720 seconds, 59 requests and 35
compactions across the owner and two workers. Workers ended after 206.778 and
134.957 seconds; the second made no repair. Only 6/125 original tests and 17/32
external audit groups passed. Inputs stayed unchanged; progress.md was missing.
Exact SPEC.md survived 20/20 owner, 21/21 first-worker and 13/13 second-worker
requests after reading. Command failures matched the journal in 16/16 and 7/7
applicable worker requests. This is an unsuccessful task, not a quality gain.

The new boundary did execute real owner checks, but exposed another defect:
the existing verification-input fingerprint counted every read receipt ID for
source_read criteria. Unrelated duplicate reads therefore restarted identical
failed tests five times. The follow-up reuses sourceReadEvidence's actual
read-only version/coverage result for that fingerprint. New IDs alone no longer
change it; newly covered source pages/current versions can. No recorded verdict
is created by fingerprinting. A regression test exercises failure, unrelated
reread, new relevant source coverage and successful re-verification.

Desktop checks for this diagnostic trial: reload 2.227 seconds, final composer
usable, terminal Spectre agreement, 53 probes at 6–55 ms, no page/HTTP errors,
80 GPU samples at 26,086–26,651 MiB device-wide, one active slot maximum, two
journal-matching failed command handbacks. A short targeted test overlapped its
end; do not use elapsed time as an isolated performance benchmark.
Evidence: `tests/.tmp/coding-inspection-transition-full-low-20261105.jsonl`.

The first regression pass was 3,249 passed, one failed, seven skipped. The sole
failure assumed that omitting an explicit model verify_task left no owner
verification; the new inspection transition correctly invalidates that premise.
That test now removes the saved verification at the recorded-only closing gate,
still proving missing evidence cannot be promoted or execute fresh checks there.
All 21 completion cases passed afterward. The follow-up's clean full run and
live-model replay are recorded below when complete.

### Evidence-based retry candidate

Production build `p6kNgm01WJQ-uSc53BEd5` in
`.release/relay-inspection-evidence-20261105` / `.next-inspection-evidence`
matches all 538 runtime inputs. Types and targeted lint pass. The controlled
live replay starts from the archived grouped-input trial's generated workspace,
replacing only src/shipping.mjs with its original broken fixture version.
Original inputs/tests are unchanged; baseline is 124/125, with one real failure.
This is a near-complete repair/closure protocol, not a fresh whole-project pass.
Private provenance: `tests/.tmp/coding-inspection-nearcomplete-source.provenance.json`.

The clean full regression run passed 3,251 tests, zero failed, seven skipped
(3,258 total, 339.323 seconds). The production build, TypeScript and targeted
lint passed. No production files changed during the following live trials.

The controlled replay completed both owner and worker: 324.370 seconds overall,
19 model requests and four compactions. The worker repaired shipping in 38.286
seconds. All 125 original cases and all 32 independent audit groups passed;
all five protected inputs remained byte-identical. After reading the changed
source, the owner executed exactly one `inspect_verify_*` check (4/4 passed)
and delivered its final answer. It did not require Continue or a forged result.
Exact SPEC.md survived all 13 owner and four worker requests after reading it.

This replay is **not a clean pass of the full test driver**: its final assertion
requires a failed command receipt in the worker handback. The worker repaired
the one broken module before its first test command, so no such receipt exists.
The external baseline independently recorded 124/125 beforehand. Do not invent
a missing worker baseline or use this run to claim failure-context recovery.
The progress artifact was inherited from the starting workspace; its presence
also does not prove incremental logging in this short replay.

There was another visible limitation: the owner submitted six invalid contracts
and one overlong, unexecuted contract response before recovering and dispatching
the worker. Successful closure does not make that setup latency acceptable.
The errors concerned unsuitable behavior checks, missing file_contains text,
and missing source_read counts. This remains evidence for simplifying the
model-facing validation feedback, not for weakening acceptance requirements.

Desktop evidence: active reload 2.242 seconds, final composer usable, terminal
Spectre agreement, 23 probes at 6–52 ms, no page/HTTP errors. Thirty-six GPU
samples measured 25,993–26,275 MiB device-wide, one active model slot maximum.
Evidence: `tests/.tmp/coding-inspection-evidence-replay-low-20261105.jsonl`.

A fresh original-project run on the same immutable production candidate started
at 0/125. It completed the owner and worker in 847.657 seconds overall (worker
573.982 seconds), with 79 requests and 36 compactions. All 125 original tests
passed; the independent audit passed 31/32 groups. The remaining generated-code
defect is inventory lookup accepting inherited names such as `constructor` as
available stock. That contradicts the specification's unknown-SKU requirement.
This is **not a full quality pass**, despite the app's completed status and the
passing original suite. The external audit correctly fails the driver. Acceptance
coverage links and source exposure cannot establish complete semantic correctness.

All protected inputs remained unchanged. The worker created progress.md near
the end, so incremental checkpointing remains unproven. Exact SPEC.md survived
all 25 owner and 52 worker requests after reading; command failure excerpts
survived all 49 subsequent worker requests and matched the journal. Three
handback command receipts, including two failures, matched their original rows.

After several redundant reads, the owner attempted verify_task and received the
precise missing-source error: tests/acceptance.mjs lines 1–39 had not been read
after the worker. It then read that range. One automatic inspection verification
passed 21/21 checks and the owner completed. The automatic transition did not
rerun unchanged successful checks or bypass missing source coverage.

Desktop measurements: reload 2.223 seconds, usable final composer, terminal
Spectre agreement, 58 probes at 5–43 ms, zero page/HTTP errors, 86 GPU samples at
25,930–26,191 MiB device-wide and one active slot maximum. No build or regression
suite overlapped this live run. Evidence:
`tests/.tmp/coding-inspection-evidence-full-low-20261105.jsonl`.

### Owner checkpoint visibility

Inspection of those captured requests found that the existing closure checkpoint
included owner-source status only when an independent final reviewer had been
requested. Ordinary coding tasks therefore lacked the compact list of missing
source pages until an explicit rejected verify_task. The checkpoint now reports
the existing codingReviewState for coding owners without final reviewers too,
in both full and brief context. This adds no reviewer, execution controller or
weaker completion rule. It reports current/missing source exposure, not approval.

The orchestration regression first failed with the missing checkpoint, then
passed with the fix; all 87 focused orchestration/evidence/completion checks,
TypeScript and targeted lint pass. Production build `BZS-OUftfZwDZFSo7u-wp` in
`.release/relay-owner-checkpoint-20261105` / `.next-owner-checkpoint` matches all
538 runtime inputs. The full suite and live follow-up results follow below.

The live driver has an explicit `RELAY_CODING_BASELINE=specification` protocol
for this next recorded-output repair: the old suite must pass at the start and
the independent audit must fail. Both baselines are saved before the model runs.
It still requires actual command handbacks, completion, immutable inputs, the
original suite and all independent audit groups to pass afterward. It does not
require an old-suite failure that never existed. The ordinary 0/125 protocol
and its failed-command handback requirement remain unchanged. The new prompt
reports the actual inherited-name counterexample; this is a follow-up repair,
not evidence the previous whole-task run discovered that defect itself.

The final full regression suite passed 3,251 tests, zero failed, seven skipped
(3,258 total; 328.822 seconds). No application runtime files changed afterward.

The first recorded-output follow-up completed in 238.697 seconds (worker 55.916),
26 requests and nine compactions. Qwen repaired the inherited-name lookup, added
a separate five-case regression, ran that regression and the original 125 cases,
updated progress.md and returned. All original input hashes matched. Captured
owner requests showed the new checkpoint narrowing its missing-source list to
tests/acceptance.mjs lines 30–47, then `current`. The owner still attempted one
premature explicit verification; after the missing read, one automatic
verification passed and the owner completed.

The newly added baseline-audit protocol exposed a **test-driver cache defect**:
auditing before and after in the same Node process reused the baseline's ESM
module graph. It incorrectly reported the same inventory failure on the repaired
output. The original failed driver log is preserved. Rechecking the archived
actual bytes in a fresh process passed all 32/32 groups. Both baseline and final
audits now run in separate Node processes, including transitive imports; no
acceptance assertion was removed. A clean live repeat uses the same starting
workspace/prompt and unchanged application build.

That diagnostic follow-up had six rejected contract calls before dispatch,
confirming the remaining contract-interface issue. Its health observations were
reload 2.249 seconds, usable final composer, terminal Spectre convergence in
5.672 seconds, 17 probes at 6–56 ms, zero page/HTTP errors, 27 GPU samples at
25,841–25,986 MiB device-wide and one active slot maximum. The full regression
suite overlapped its initial portion, so elapsed time is not an isolated
performance comparison. Exact full SPEC.md was retained in 7/7 worker requests
after reading; the owner read only a relevant range, so no full-document retention
claim applies to that owner. Evidence:
`tests/.tmp/coding-owner-checkpoint-followup-low-20261105.jsonl` and its
`.fresh-spec-audit.json`.

### Clean confirmation on the final candidate

The clean recorded-output repair passed the complete driver protocol on the
unchanged `BZS-OUftfZwDZFSo7u-wp` application build. Both independent audits ran
in separate Node processes. The baseline had 125/125 original cases and 31/32
audit groups; afterward, 125/125 original cases and 32/32 audit groups passed.
The five original input hashes were unchanged. The worker added and ran a
focused regression, repaired the actual previously generated inventory module,
updated progress.md and returned an actual command receipt matching the journal.

Owner `mw404okhp9mcq1` and worker `mw4062ujmz4hay` both completed. Overall runtime
was 173.629 seconds (worker 66.550 seconds), with 19 model requests and four
compactions. There were two rejected initial contract calls before recovery;
contract feedback remains a source of avoidable latency. Both verification
calls (worker and owner) passed, with no verification tool errors. The owner
checkpoint narrowed its missing-source ranges to `current`, then ordinary
automatic verification ran. No manual Continue, cloud fallback or simulated
model output was used. Exact full SPEC.md remained in 9/9 owner and 7/7 worker
requests after reading. This successful repair does not test recovery from a
failed worker command, because its actual command succeeded.

Real desktop measurements: active reload 2.229 seconds, enabled final composer,
matching terminal Spectre status, 13 probes at 6–50 ms, zero page/HTTP errors.
Nineteen samples measured 25,841–25,975 MiB device-wide GPU use and at most one
processing model slot. No full regression or build overlapped this confirmation.
The local Qwen model used test-only Low thinking in an isolated profile; installed
settings were unchanged. These figures do not measure private KV cache per bot.

Evidence prefix:
`tests/.tmp/coding-owner-checkpoint-confirmation-low-20261105.jsonl`.
The event log records the independently hashed driver
`7f74e3b778ad04bf01fc8f66d4b54d529334ccd77fba51f62a49110ab27af028`.
The successful follow-up begins with the actual reported counterexample and a
mostly working previous output. It is neither a new whole-project success nor
proof of autonomous defect discovery or successful hour-long execution.

For comparison, the **first trial's** runtime checks were: active Electron
reload 2.246 seconds, final composer enabled,
Spectre terminal status matched, 80 probes at 6–51 ms, no page/HTTP errors. There
were 119 GPU samples at 25,958–26,744 MiB device-wide and at most one processing
llama.cpp slot. These are not measurements of per-agent private KV allocations.

Private first-trial evidence prefix:
`tests/.tmp/coding-named-input-full-low-20261105.jsonl`.
No successful continuous one-to-two-hour coding run or native ARM64/macOS test
is claimed. Stable release readiness remains unproven.
