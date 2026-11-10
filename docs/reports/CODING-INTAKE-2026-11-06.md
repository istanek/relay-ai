# Coding intake and retained requirements — 6 November 2026

## 7 November — final-plan candidate passes actual task and recorded closure

See [FINAL-COMPLETION-VALIDATION-2026-11-07.md](FINAL-COMPLETION-VALIDATION-2026-11-07.md)
for the consolidated measured result and retained limitations. Build
`gJ3MQmXjnLFkC3tZ6Vs97` completed naturally in3560.916s(59m20.916s),with267/267
supplied cases,53/53 audit-v2 groups,7/7 protected inputs and a fully completed
structured owner plan. Owner plus eight workers used421 recorded rounds and361
compactions; no Continue,steering or artificial waiting. Both focused live gates
also passed. All14 full-trial owned processes exited; installed configuration and
loaded Qwen were preserved. No live trial remains active.

The owner handled repeated-inspection stops, bounded handbacks, a generated JSON
BOM defect and an invalid oversized verification call without ending the task.
The final answer accurately reported the actual checks and delivered example.
Manual review nevertheless retains stale pending-review wording in the exported
progress log: the worker-era notes were not followed by an owner recap. Functional
and recorded-plan pass does not imply perfect delivery prose or release readiness.
Preserve this finding and all earlier failures; no benchmark/archive edits.

## 7 November — complete functional result, remaining completion-status defect

The recalled-source full trial (`coding-recall-working-set-reference-audit-v2-20261107-run1.jsonl`)
completed naturally after3117.070s(51m57.070s). It repaired all21 original modules,
added two helpers, passed267/267 supplied cases and53/53 independent audit-v2
groups, and preserved7/7 protected inputs. Total365 recorded model rounds and
319 compactions. Six worker batches returned automatically; two scheduling
boundaries,two explicit verification handbacks,and two repeated-inspection stops
were all handled by the owner without Continue. Those child stops remain recorded.
UI208 probes5–51ms,two live reloads,no page errors,terminal composer enabled;
Spectre observed completed within7.181s. GPU312 passive samples25781–26394MiB,
zero active local model slots; this cloud trial does not measure Qwen KV use.
All14 owned PIDs exited and installed config/model remained intact.

The automated driver passed, but manual inspection found a strict completion
failure: the final answer admitted that progress.md still needed its closing
status reconciled, and the owner's last plan step remained in_progress. No
separate reviewer bot ran in this trial; source review was by the owner. The
independent53-group audit and prior standalone reviewer gate are separate evidence.
Do not label this an unqualified end-to-end success, an hour-long success, or a
release-ready result.

The completion fence incorrectly treated an in_progress-only tail as finished.
Regression tests reproduced this in both normal and stagnation closure. A small
candidate now requires explicit completion of every recorded plan step and gives
the already-existing reconciliation turn concrete guidance for any real remaining
file work. Passing code checks cannot silently complete that work. The original
trial remains frozen; validation and separate actual-model tests must establish
the corrected candidate's behavior.

## 7 November 08:11 UTC — recalled-source candidate clears focused live gates

The full unchanged validation rerun passed: 3322 passed, zero failed, seven
skipped (3329 total, 368.188s); types/checkJs/lint passed. Frozen production build
`9zRNrFGLqC_U47YtR_ZVO` matches all 542 runtime inputs. The first validation's
Windows EPERM atomic-rename failure remains recorded. Unchanged HTML checks
passed alone and under the second suite's load, but the lock holder remains
unknown; this intermittent filesystem issue is not claimed fixed.

The actual-model handback gate completed in 506.036s: 14/14 checks, 3/3 protected
inputs, 49 recorded model rounds, 18 compactions. The parent independently checked
a partial first batch, assigned the remainder, and completed without intervention.
UI: 102 probes at 0–6ms, one reload, no errors. All 12 owned processes exited.

The same-build read-only review completed in 313.684s: both owner and reviewer
completed, 28 rounds, 14 compactions, full exposure of 26 requested files and
38/38 files preserved. The final response reported a static literal timestamp
contract mismatch and its limitations. This is successful review delivery, not
a claim that the fixture has no defects. UI: 64 probes at 1–7ms, one reload,
no errors, enabled terminal composer; all 12 owned processes exited. Both tests
preserved installed configuration and left the loaded local Qwen healthy.

Evidence prefixes in `tests/.tmp/`: `handback-recall-working-set-reference-20261107-run1.jsonl`
and `review-recall-working-set-reference-20261107-run1.jsonl`, with summaries,
health/cleanup records, SQLite, workspace and Spectre archives. These short gates
do not establish hour-long reliability or local-model correctness/KV behavior.

The full unchanged original trial is now active under
`coding-recall-working-set-reference-audit-v2-20261107-run1.jsonl`, root
`mw64fan3qpcalw`, started08:07:54UTC. Same cloud model/High/32k, 21 modules,
7200s deadline/1000 shared requests, baseline11/267 public and10/53 audit-v2,
seven protected inputs. Runtime and trial inputs remain frozen through outcome.

## 7 November 07:32 UTC — review exposed asymmetric source retention

The scheduling build's read-only gate failed: owner completed in 330.790 seconds,
reviewer needs_review in 290.607 seconds (28 rounds, 19 compactions). All 26 named
sources were fully inspected and all 38 files preserved. The reviewer delivered
a static finding and uncertainty, but repeated retrieval invoked the existing
stagnation guard before normal closure. The parent retained that limitation.
UI stayed responsive; all isolated owned processes exited. The failed result and
its archived evidence remain under `review-worker-scheduling-reference-20261107-run1.jsonl`.

The journal shows repeated retrieval of recently omitted helper sources. Direct
read_file sources had budgeted working-set retention; equivalent obs_recall
sources did not. A focused regression reproduced eviction after small plan/list
exchanges, then passed with matching retention of exact complete archived reads.
Historical recalls cannot advance the recorded file revision or retain obsolete
bytes over a later direct read/write/edit. Partial pages are not promoted into
full source. This changes context selection only, not approval, source freshness,
progress classification, verification or task limits. All 29 source-context tests
passed; a new full validation and frozen build are running before new live gates.

## 7 November 07:20 UTC — scheduling candidate passes focused live handback

Final regression validation passed: 3,321 passed, zero failed, seven skipped;
types/checkJs/lint passed. Build `mAhuXhczMKg_5gTUO3QJ9` has 542/542 matching
runtime inputs. The earlier validation failures remain recorded in the handoff.

The unchanged actual-model two-batch fixture completed in 541.124 seconds:
14/14 acceptance checks, 3/3 protected inputs preserved, 49 recorded model
rounds, 17 compactions. Its first worker explicitly returned incomplete work;
the parent verified it, dispatched the next batch, and completed automatically.
The 64-turn scheduling boundary was not needed in this short trial. It remains
covered by the controlled-provider regression and awaits the full live trial.
UI stayed responsive through a reload, cleanup removed only owned processes,
and installed configuration and the loaded local model were preserved.

Evidence: `tests/.tmp/handback-worker-scheduling-reference-20261107-run1.jsonl`
and its summary, cleanup record, archived SQLite/workspace and Spectre events.
The same-build read-only review is active. This focused pass is not proof of
hour-long reliability, native ARM compatibility, or local Qwen quality/KV use.

## 7 November 06:48 UTC — repeated journal writes stalled the second worker

The full closure-reconcile trial was deliberately stopped after1828.676s (30m29s).
Public checks136/267,audit-v2 38/53,seven protected inputs preserved. This is an
interrupted unsuccessful diagnostic,not a completed endurance trial or a measured
natural timeout. Runtime,prompt,model and protected workload stayed frozen.

The second worker repaired the remaining original modules:125/125base tests and
13/13self-added regression groups passed. It then repeatedly inspected/reran those
same results and appended new receipt notes to progress.md. At the intervention
decision,790seconds had passed since its last non-journal change:102tools,
24identical base-suite passes,seven progress-file edits,zero explicit verify_task.
Fresh journal bytes masked the repetition,so the parent remained waiting.

Evidence prefix `coding-closure-reconcile-reference-audit-v2-20261107-run1.jsonl`
contains the retained SQLite/workspace,independent checks,health,summary,
worker-repetition measurement,intervention and cleanup. Total199recorded requests,
161compactions;second worker140/130. UI122probes9–88ms,two actual reloads,zero
page/HTTPerrors;Stop released the composer and Spectre observed stopped. All13
owned processes gone06:43:29,installed configuration unchanged,local Qwen healthy.
Cloud-reference execution does not measure local-model KV memory.

The next candidate adds cooperative coding-worker scheduling: after64normal turns,
finish the current tool group and return a partial handback to the same parent.
The parent retains the original task and allowance,verifies actual evidence and
may assign remaining work without user Continue. No check/plan is automatically
passed;ordinary completion gates classify the result. This bounds a worker's
ability to retain control even when its own journal writes look like progress.
Owners and read-only reviewers do not receive this scheduling slice.

Two targeted protocol tests passed,including64actual isolated journal writes and
parent recovery through a genuinely failing then passing local project check.
The provider responses in that regression are controlled;full validation/build
and same-prompt real-model gates remain required before assessing this candidate.

## 7 November 06:12 UTC — closure-reconcile gates passed; full trial active

Candidate `44WZONdRxYNdTZHulXVTe`: types/checkJs/lint passed,full suite3319passed,
0failed,7skipped;542/542runtime inputs match the frozen stage. Actual focused
handback completed in430.547s,14/14checks,3/3protected inputs. Both workers explicitly
verified;owner used the new `verified-work-checkpoint` at06:01:26.803,reconciled
its plan and completed without intervention. Total42rounds/10compactions.

Actual read-only review completed in215.300s,26/26files fully read,38/38unchanged,
8saved substantive notes,reviewer23rounds/12compactions. It reported no concrete
defect with explicit static-review limitations; no commands or writes. Both trials
passed terminal UI checks,retained evidence,and cleaned only their owned processes;
installed configuration unchanged and loaded local Qwen healthy.

Evidence prefixes: `handback-closure-reference-20261107-run1.jsonl` and
`review-closure-reconcile-reference-20261107-run1.jsonl` under tests/.tmp.
These are short cloud-reference gates,not hour-long or local KV proof.

Original full21-module workload now active on the exact same frozen build:
`coding-closure-reconcile-reference-audit-v2-20261107-run1.jsonl`,root
`mw609aft1of8ec`,started06:11:15.353UTC. Same prompt,checks,driver,High/32k,
7200s/1000shared requests;baseline11/267public and10/53audit-v2. Await actual
autonomous closure and independent output checks; no release-readiness claim yet.

## 7 November — full recall-interface result and next closure repair

Root `mw5wz48bisdrm8` on frozen `QEBqaUCiyKgHkhLDia1CX` ended naturally
`needs_review` in3322.773s (55m23s), without manual intervention. Output passed
267/267 original public cases and53/53 independent audit-v2 groups;7/7 protected
inputs were unchanged. Total388 recorded requests/337 compactions,owner63/55.
Three early workers stalled; the parent recovered and the last three used actual
verification handbacks. After passing33 owner checks, it still retained obsolete
226/267 working notes and unfinished plan steps, repeatedly retrieving receipts
and source until the stagnation guard stopped it. Successful checks are not
successful task closure; this remains a failed full trial below one hour.

Archived evidence under `coding-recall-interface-reference-audit-v2-20261107-run1.jsonl`:
SQLite/workspace,health,summary,final decisions,closure snapshot and cleanup proof.
UI219 probes10–135ms,two reloads,no page/HTTP errors,terminal composer enabled.
Independent Spectre observed terminal needs_review,zero unresponsive episodes.
GPU329 samples25918–26248MiB,zero local active slots: this is cloud-reference
execution,not local Qwen memory validation. All14 owned PIDs gone05:37:49,
installed configuration unchanged and local model healthOK.

Next candidate introduces one owner planning checkpoint after current successful
verification and complete source/reviewer obligations. It offers update_plan for
one turn to reconcile stale notes; genuine remaining work retains normal tools on
the next turn. No automatic plan completion or acceptance override. Two isolated
protocol regressions pass; live-model tests and full validation are still pending.

## 7 November 04:40 UTC — read-only gate passed; original full trial active

Same frozen `QEBqaUCiyKgHkhLDia1CX` passed the real source-review gate in266.347s.
Reviewer241.055s,28 rounds/16 compactions,nine saved substantive notes; owner4/0.
26/26 requested files completely exposed,38/38 unchanged,zero command/verify/mutation.
Static timestamp-domain finding retained; it was not an executed reproducer.
UI55 probes1–12ms,one reload,zero errors,terminal controls verified. Spectre25activity
records,max raw gap30126ms,no terminal record before closing. All13 owned processes
gone04:38:59;installed config unchanged,Qwen healthy. Evidence prefix
`tests/.tmp/review-recall-interface-reference-20261107-run1.jsonl`.

Original full21-module coding trial is now active on this exact build:
`coding-recall-interface-reference-audit-v2-20261107-run1.jsonl`, host start04:39:12,
7200s/1000shared requests,original prompt and immutable checks. Initial public11/267,
independent audit-v2 baseline10/53. Keep this run frozen and retain its real outcome;
neither preceding short success is endurance or release evidence by itself.

## 7 November 04:33 UTC — focused workflow passed

Frozen build `QEBqaUCiyKgHkhLDia1CX`, same real NVIDIA model, prompt, workload and
checks as the earlier failed focused trial. Root completed naturally in520.203s;
14/14 actual checks and3/3 protected input hashes preserved. Both sequential workers
explicitly verified once and used the runtime handback boundary (first false with
missing future README,second true); owner verified final current output and completed.
51 recorded rounds/18 compactions. UI105 probes1–21ms,one active reload,zero errors,
terminal composer enabled and Stop hidden. Spectre56 events,max raw gap20092ms.
All12 owned processes gone04:33:02,installed configuration unchanged,Qwen healthy.
Evidence prefix `tests/.tmp/handback-recall-reference-20261107-run1.jsonl`, including
SQLite/workspace/logs, `.summary.json` and `.cleanup-verified.json`.

The same-build read-only review starts next under
`review-recall-interface-reference-20261107-run1.jsonl`; full coding remains gated
on its actual pass and cleanup. This short cloud-model pass is not hour-long
endurance, a local Qwen/KV benchmark, or a release-readiness claim.

## 7 November 04:18 UTC — recall-interface validation

Full suite:3316 passed,1 failed,7 skipped in357.124s. The single failure exposed
extra schema-description bytes displacing response room on16k input (371 versus
the unchanged384 minimum). The description was shortened; all38 relevant context,
prefix and output-reserve checks passed. Run2 records targeted resolution of that
failure plus repeated static checks, not a second full-suite pass. Runtime froze
at04:17:54 for the next isolated build; real focused workflow remains untested.

## 7 November 04:09 UTC — focused handback failed despite correct output

`handback-checkpoint-reference-20261107-run1.jsonl`, frozen
`JK_xTDgEkzumEaAcOHVBy`, real NVIDIA reference/High/32k: root naturally ended
`needs_review` after **679.933s**, with **14/14 actual checks and 3/3 protected
inputs unchanged**. First worker used the explicit handback boundary after exactly
one genuinely failed verification while README was absent. Second worker finished
the code but repeated receipt retrieval instead of its required verification.
The owner independently verified the project but retained four unmapped acceptance
requirements. A proposed extension wrongly used file presence/text for behavior;
the rejection was correct. Further recall did not repair the mapping.

This is evidence that the missing-output boundary works, not proof of complete
workflow reliability. Root/worker recorded rounds38+8+20=66; compactions27+1+12=40.
UI137 probes0–7ms,one active reload,no page errors; terminal UI assertions were
not reached. Spectre70 records,max raw gap20079ms. Archived SQLite, workspace and
logs retained. At04:03:00 all12 observed owned processes were gone; installed
configuration unchanged and the existing local Qwen remained healthy.

Next candidate addresses evidence delivery without relaxing acceptance: compacted
recall views now link directly to their original source query/handle and page;
contract acknowledgements expose missing mappings and real discoverable project
checks. Three regression failures reproduced before repair, then passed. Full
validation/build running under `recall-interface-*-20261107`; the next live focused
driver/prompt/workload/model/settings remain unchanged. The earlier partial related
suite hit its60s command timeout and is not counted as passed. No release claim.

## 7 November 03:42 UTC — handback trial deliberately interrupted, findings retained

Frozen `sKXnSow68BvszxHZVTkn1` ran **3880.422s / 64m40s** before an explicit
Stop of the owned isolated test. It had reproduced repeated inspections in
multiple partial workers; the latest command-checkpoint loss was separately
reproduced in regression tests. This is an interrupted unsuccessful diagnostic,
not a natural timeout or completed hour-long success. The unchanged driver measured
**220/267 public cases, 44/53 independent audit-v2 groups**, all **7/7 protected
inputs unchanged**. Fifteen original modules were repaired; future modules and
README remained incomplete. SQLite, workspace, failed receipts and logs retained
under `coding-worker-handback-reference-audit-v2-20261107-run1.jsonl`.

Final run stats total **445 recorded rounds / 407 compactions**; five failed
verification receipts. Two workers exited via stagnation detection and Spark
automatically continued; Stop ended the owner and fourth worker. Seven handback
command receipts matched actual recorded outputs, including six failures.
UI: 258 probes, 9–115ms, reloads 2285/2262ms, no page/HTTP errors, terminal controls
passed. Independent Spectre reached stopped, no recorded unresponsive episode,
max raw sample gap 20468ms. GPU 388 samples, 25918–26531MiB, zero active local
slots/errors; this cloud trial does not measure local Qwen inference memory.
All 14 owned PIDs exited; loaded Qwen remained healthy. Concurrent checkout
validation/build is a timing confound. No model trial now active.

Latest checkpoint validation caught four small-context reply-reserve regressions.
Original tests/limits were kept. Redundant debugging output now yields to a newer
verification checkpoint; pre-verification actual results remain bounded and
available. All 101 related tests pass; full validation/build run2 is in progress.
The new real focused diagnostic and fresh full trial have not run yet.

## 7 November 03:27 UTC — successful command outcomes were missing from the checkpoint

The full trial reached 215/267 public cases but a second and third implementation
worker stopped repeated inspections before explicit verification; Spark continued
automatically with another batch. The missing-output handback fix cannot address
all pre-verification repetition by itself. Inspection of the checkpoint builder
found a deterministic asymmetry: detailed older command failure survives, but a
newer successful command retains only its ID/exit/state (or nothing without a
failure). A 32k real compaction regression reproduced the missing successful output.

The checkout now keeps the latest bounded actual command output from the existing
receipt alongside the older failure, with exact omission counts and later-effect
flags. It does not turn a shell exit code into acceptance or claim current-file
freshness. The command handback note distinguishes possible input changes from
an instruction to rerun every preceding command. Related checks passed; full
validation/build are running. Whether this reduces model repetition remains an
unproven hypothesis until the new frozen candidate's real trials complete. All
earlier frozen trials and failed diagnostics remain retained.

## 7 November 03:14 UTC — absent future output prevented failed worker handback

Actual SQLite from the ongoing full trial shows first worker `mw5se5cdnfgwum`
saved two failed verification receipts with an empty artifact manifest because
README did not yet exist. No `worker-verification-boundary` fired; its eventual
natural handback therefore does not validate the intended fix. A regression
fixture with an existing but incorrect future output had missed this case.
Returning failed evidence now does not require a complete manifest; granting
acceptance still does. Later verification-invalidating actions within the same
tool group clear the trigger. No checks or failures are turned into passes.

Both added regression cases failed before repair, then passed; all 15 role cases,
66 related tests and the full 3312-pass/0-fail/7-skip suite passed. Production build
`VEvh4BkaSIY8VO8mfOnlt` matches 542/542 inputs. Its new real missing-output
diagnostic has not started; the older full trial continues unchanged. Repeated
pre-verification inspections remain a separate efficiency finding, not a solved
problem. Source-window and handback trial logs, failed receipts and protected
input hashes remain intact. No release readiness claim.

## 7 November 02:30 UTC — handback candidate real review passed; original coding trial running

Build `sKXnSow68BvszxHZVTkn1`, focused prefix
`review-worker-handback-reference-20261107-run1.jsonl`: owner completed in
325.310s/4 rounds; reviewer 291.659s/28 rounds/19 compactions. Eight substantive
reviewer notes survived compaction. All 26 requested files were fully exposed,
38/38 preserved, no commands/verification/mutations. The delivered audit raises
one concrete archived-source boundary finding (`createdAt` safe-integer validation
versus SPEC's nonnegative-integer wording), with explicit static-only limits.
It does not claim the program defect-free or the reproducer executed.
UI 66 probes, 1–11ms, one active reload, no page errors; terminal controls passed.
Spectre recorded 31 events, maximum raw gap 20078ms. All 13 owned PIDs exited;
installed configuration unchanged, local Qwen healthy.

Same candidate now runs the unchanged original full coding protocol under
`coding-worker-handback-reference-audit-v2-20261107-run1.jsonl`, started 02:30 UTC,
7200s/1000 requests. No result yet. This is the first actual implementation trial
of the explicit verification/handback boundary; focused read-only success alone
does not validate it. Do not merge, publish or describe release readiness.

## 7 November 02:23 UTC — full source-window trial exposes repeated worker verification

The original broken 21-module trial on `Hc2OgUzxD5HCBUFePf_zj` ran
**4552.950s / 75m53s**, then was intentionally stopped through its isolated app's
Stop endpoint. Both workers repeatedly rechecked the same partial batch rather
than returning it. This is an unsuccessful, interrupted diagnostic, not a
completed long-run test. Original runtime/prompt/workload/model/protected inputs
were not edited. Intervention, actual checks, SQLite, workspace and logs are
retained under `coding-source-window-reference-audit-v2-20261107-run1.jsonl`.

Measured outcome: **136/267 public cases, 38/53 independent audit-v2 groups**,
seven protected inputs unchanged, progress saved. Base 125/125 succeeded;
extended work remained 11/142. Owner 16 rounds/8 compactions, first worker
144/131, second worker 283/270: **443 completed rounds, 409 compactions**.
The second worker additionally has one interrupted measured provider request.
Forty explicit verification receipts remained failed. No failed result or
unfinished plan was silently accepted. First handback's three command receipts
matched actual worker messages, including two failing results.

Process health: 304 UI probes (9–95ms), two active reloads (2265/2253ms), no page
errors, terminal composer enabled and Stop hidden. Independent Spectre reached
the same stopped state, no recorded unresponsive episode, maximum raw sample
gap 17285ms. GPU observation began two minutes late: 440 samples,
26207–26543MiB, zero active local slots or observer errors. This cloud reference
trial does not measure local Qwen inference memory. All eight owned PIDs exited,
installed configuration stayed unchanged and loaded Qwen remained healthy.
Concurrent candidate validation/build at 01:35–01:45 also limits timing comparisons.

Repair candidate `sKXnSow68BvszxHZVTkn1` changes an implementation worker's
explicit `verify_task` into a real batch handback boundary. It gets one answer
without actions, preserving all checks/failures; the parent decides the next
batch or repair. Debugging still uses `run_command` before handback. Existing
acceptance, cancellation, stale-source and shared-budget checks remain enforced.
This removes the contradictory invitation to reverify indefinitely after the
worker has declared the batch ready. **3310 regression tests passed, zero failed,
seven skipped**, plus types/checkJs/lint and production build. Its identical
focused real review has started; fresh full coding validation remains pending.
No release readiness is established.

## 7 November 01:05 UTC — focused review closes after source-batch packing repair

Candidate `Hc2OgUzxD5HCBUFePf_zj` passed **3301 tests / 0 failed / 7 skipped**,
types/checkJs/lint, and 542/542 frozen runtime inputs matched checkout.
The identical real source-review protocol then PASSED: owner completed in
161.576s (4 requests), reviewer 137.950s (16 requests, 9 compactions). Seven
substantive reviewer notes; six historical notes retained. No recall loop.
Complete exposure of 26 requested files, all 38 files unchanged, zero commands,
verification or mutations. Final report: no concrete unmet SPEC requirement,
explicit static-only limitations and an order-consistency specification caveat.

UI 34 probes 1–7ms, one active reload, no errors, terminal composer enabled/Stop
gone. Spectre 18 activity events, max raw gap 20081ms, no unresponsive event.
Owned cleanup verified at 01:05:20 UTC; installed configuration unchanged and
Qwen available. Full evidence prefix
`review-source-window-reference-20261107-run1.jsonl`.

The final fix uses actual archive-projection savings for small batch companions
and marks already-existing receipt archives packed correctly. Both regressions
fail under the respective original behavior and pass under the candidate.
Earlier source-batch validation was cancelled before inference after the second
edge case was discovered; source-window is the fully validated candidate.
The 161-second success is a focused closure diagnostic, NOT an hour-long test;
the complete fresh coding trial remains necessary. One comparison cannot
establish a reliability rate or isolate all model stochastic variation.

## 7 November — receipt aliases work; review still fails under context churn

Frozen `L9Tsl0eYJ0CVn4gqkVCmg` passed 3299 tests, zero failures, seven skipped,
types/checkJs/lint. Its unchanged live reviewer nevertheless stopped after
187.988s / 27 requests / 20 compactions; owner delivered the incomplete audit
in 218.236s / four requests. 43 successful recalls, including 40 real receipt
aliases, zero recall errors. All 26 sources exposed, 38 files unchanged,
zero commands/verifications/mutations. Final synthesis remained incomplete.
The receipt repair is verified; review completion is not.

UI 45 probes 1–6ms, one active reload, no errors; final UI assertion not reached.
Spectre 22 activity events, maximum raw gap 30095ms, no unresponsive event.
Cleanup at 00:43:56 UTC: all seven owned processes gone, Qwen still healthy,
installed configuration unchanged. Archived SQLite/workspace retained.

Read-only reconstruction of the saved context found small old read results
retained alongside explicitly named requirements because they were below the
fixed 2 KiB companion threshold. Candidate packing now compares actual savings
and uses a shorter recognition excerpt for on-demand journal archives. Exact
requirements, original observations, tool pairing and stop/completion gates
remain unchanged. Targeted regression confirms the old threshold failure.
Full validation and the identical live diagnostic must still pass before the
long trial can run. The diagnostic reconstruction is not provider wire capture
or a model trial; no release readiness inferred.

## 7 November 00:18 UTC — useful review delivered, receipt-ID recall failures retained

The review-history build passed 3296 tests (0 failures, 7 skipped), types,
checkJs and lint. Its actual diagnostic still FAILED: owner completed in
229.978s, reviewer needs_review in 200.875s, 27 total model rounds/13 compactions.
The source and earlier-note checkpoints survived, all 26 sources were fully
exposed and all 38 files stayed unchanged. No commands or verification ran.
The reviewer returned a substantive static audit with no definite unmet SPEC
requirement and a shallow-copy scope caveat, but its last plan step stayed open
after the repeated-inspection guard. Do not convert that into a passing trial.

The trace now isolates three failed recalls: real current-chat tool receipt IDs
were supplied to obs_recall, which only recognized archive/attachment IDs.
Recovering those sources by rereading led to further confirmation reads and the
guard. The next narrow repair resolves exact same-chat tool receipt aliases to
canonical observations with the existing paging and progress accounting. It
does not execute tools again, reread current files, change completion authority,
reset guards or permit cross-chat recall. Identical source under another alias
remains identical evidence. Targeted 33/33 tests pass; full validation/build is
running. No next model trial or long coding run has started.

Failed diagnostic prefix: `review-review-history-reference-20261107-run1.jsonl`.
All seven owned PIDs exited by 00:14:42 UTC, Qwen healthy and installed settings
unchanged. UI 47 probes (1–7ms), active reload passed, no page errors; terminal UI
assertions not reached. Spectre 22 activity events, raw max gap 30102ms, no
unresponsive event. All failed-trial artifacts remain archived.

## 23:59 UTC — named inputs retained; earlier batch conclusions still lost

The named-input candidate `jm8Q4Jbj3M687ACJ2OJQe` passed full validation
(3294 passed, 0 failed, 7 skipped; types/checkJs/lint passed). Its unchanged real
review diagnostic `review-review-inputs-reference-20261107-run1.jsonl` still
failed. Owner returned an explicitly incomplete report in 354.932s; reviewer
needs_review in 317.330s. Combined 40 rounds/24 compactions. All 26 requested
files were fully exposed; all 38 workspace files unchanged; no commands,
verification or mutations. SPEC, README and example original receipts stayed
unomitted and unpacked. Input retention succeeded; review closure did not.

The next evidence-backed repair preserves earlier batch conclusions, which
the reviewer was replacing with each latest-batch note. A bounded consultation
projection of the existing successful update_plan journal keeps at most eight
distinct previous notes / 8000 characters, newest first. Explicit empty notes
clear the retained history. Later notes supersede conflicts. The projection
labels these as historical drafts, never verified acceptance or fresh source.
There is no second notes store or change to note replacement semantics, guards,
limits, model, workload or user prompt. Targeted tests pass 62/62, including
actual brief compaction. Full validation/build is in progress; no new live trial
has started and no failed review gate may be bypassed for a long test.

UI samples were 1–6ms with one live reload and no page errors; terminal UI checks
were not reached. Spectre recorded 34 activity events, no unresponsive event,
with a raw maximum event gap of 40146ms. All owned processes exited by 23:51:49
UTC; installed settings unchanged and local Qwen healthy. Keep this failed
diagnostic and its archived evidence; it is not a fresh implementation or a
long-loop success.

## 23:33 UTC — source-index diagnostic failed; named-input crowding reproduced

Build `dM7J9kdXR1zb8ZnpskSUk` passed types/checkJs/lint and the full regression
(3293 passed, 0 failed, 7 skipped; 358.621s). Its real read-only diagnostic
`review-review-index-reference-20261107-run1.jsonl` still failed: owner returned
the limited report in 280.672s, reviewer needs_review after 236.175s; together
31 rounds/16 compactions. All 26 current files were fully read, 38/38 unchanged,
zero command/verification/mutation calls. Both full and brief checkpoints kept
the new source index. Its presence alone did not solve closure.

The trace identifies a more specific input-retention problem. SPEC (13277 bytes),
README (9592) and example (3673) were all explicitly requested. Newer README and
example reads consumed the fixed 8192-token named-input cap; SPEC was packed at
request 15 despite fitting the existing half-input-budget share together with
the other named files. The reviewer then repeatedly recalled its four pages and
earlier sources. No immediate-result forced packing or provider retry occurred.
A targeted regression at these input sizes fails before removing that extra cap
and passes afterwards. Input still uses at most half the budget with physical
admission/reply checks. No context-window, request-limit or guard changes.

All 67 targeted context/closure/recovery tests passed. Full validation/build is
running under PID 90756; `review-inputs-validation-20261107.json`. The next live
review uses the same prompt/workload and must pass before a new long trial.
Previous diagnostic UI had 57 samples (1–10ms), one active reload, no page errors;
terminal UI assertions were not reached. Independent Spectre recorded 30 activity
samples with max gap 10059ms and no unresponsive event. Seven owned PIDs exited
by 23:26:08 UTC; installed configuration unchanged and Qwen healthy. No release
readiness claim. All prior failures and evidence remain archived.

## 23:12 UTC — exact source exposure was lost from the review checkpoint

`review-review-paths-reference-20261106-run1.jsonl` is a retained failed
diagnostic: owner completed its scoped report in **397.639s**, while Sage
returned an unfinished audit with **needs_review after 356.898s**. Together
**42 model rounds/28 compactions**. No commands, artifact tests or mutations
ran; no invalid glob obligation was created. All **38/38 files unchanged**.

The independent transcript calculation confirms every line of all **26/26
requested files** was read. Sage still could not substantiate six files from
its retained context. Cumulative notes survived, but the short checkpoint did
not retain the per-file source-exposure cursor; the longer generic evidence
listed only three recent paths. Repeated recovery ended at the inspection
guard. The owner honestly disclosed the incomplete audit; its completed status
is not success for this diagnostic. No fresh implementation trial was started.

The next candidate derives a bounded per-file historical exposure index from
existing same-run tool records and keeps it beside notes in consultation
checkpoints. It records exposure, not semantic review/approval, with exact
receipt references, new-hash invalidation and explicit omissions. No new state
machine, guard reset or raised limits. Actual compaction/isolation/bounds tests
pass; full validation/build runs under PID 10440. Same source/prompt diagnostic
is prepared and must pass before any new long trial. Owned-process cleanup and
local model health were confirmed at 23:05 UTC.

## 22:44 UTC — retained notes work; review-path validation blocked closure

The real reference-model read-only diagnostic
`review-working-notes-reference-20261106-run1.jsonl` failed: owner needs_review
after **727.429s**, reviewer after **625.869s**. Combined **65 rounds/45
compactions**. The reviewer saved 12 cumulative notes, completed all three
steps and returned concrete scoped findings. Notes survived the actual brief
checkpoint. All 26 requested source paths were read; **38/38 workspace files
unchanged**. This was not a fresh implementation or long-loop pass.

The owner declared `src/*.mjs` as a literal review file. The contract accepted
the wildcard, then review freshness could not stat that file. The correction
reported zero unread paths yet requested more source inspection. The owner
could not remove the frozen obligation and automatic verification treated it
as an artifact. This is an input/obligation defect, separate from code quality.
No confirmed SPEC mismatch was reported; pagination copy-depth and exotic JSON
properties were explicitly marked ambiguous rather than invented failures.

The candidate rejects review globs atomically before saving, includes the exact
missing-path error and stops suggesting null source reads. Instructions now
use executable contracts for artifact work, plan/findings for read-only review.
Nothing converts notes into approval or weakens saved tests. Full validation
and build are running under PID 60236; see TECHNICAL-HANDOFF for exact paths.
The next real diagnostic keeps source and prompt unchanged and additionally
asserts that the read-only task executes no commands or artifact verification.
Active UI reload/no-page-error observations passed; terminal UI assertions were
not reached. All owned PIDs exited and local Qwen stayed healthy at 22:40 UTC.

## 22:19 UTC — 95-minute output passes; review closure still fails

Candidate `0QRJgrzznvBvm_YN49MRE`, trial
`coding-temporary-output-reference-audit-v2-20261106-run1.jsonl`: owner
**needs_review**, **5711.448 seconds**, **721 model rounds /639 compactions**
across owner/seven implementation workers/one consultant. **267/267 public,
53/53 independent audit-v2, 7/7 protected files unchanged**. No intervention,
restart, artificial wait or modification of runtime/fixture/tests during the
trial. Temporary helper promotion did not recur. Output correctness passed;
the requested coordinator-completion gate did not.

Sage's final independent review read the 26 requested paths but saved only one
brief interim conclusion. It repeatedly recovered compacted sources and ended
on the inspection guard, explicitly declining complete-review approval without
a concrete defect. The owner then repeatedly recalled the same handback and
its already-passing 32-check verification; it also stopped on the guard, with
two saved plan steps still open. This is a retained-working-conclusions problem,
not a failed project assertion. The real independent 53-group audit runs only
after terminal and was not fed back into the agent to fabricate completion.

Actual UI/Spectre: 381 probes (6–83ms), active reloads 2197/1203ms, terminal
composer enabled, no recorded UI page/HTTP errors, zero unresponsive episodes,
max sample gap 16253ms. No remote GPU measurement. All owned processes exited;
local Qwen healthy at 22:10:06 UTC. Full evidence and failures retained beside
the trial, including SQLite/workspace and `.final-recall-diagnostic.json`.

Next repair reuses `update_plan` with bounded working notes, retained in its
existing journal and full/brief checkpoints. Notes remain fallible agent
statements, separate from fresh verification and source coverage. They do not
reset progress guards or complete plans. Targeted 16 checks pass; full validation
and isolated production build running. Next diagnostic is the same real Sage
source-review assignment over a copy of this archived output, with all bytes
protected. No notes instruction is added to the user assignment. A short review
pass will not be represented as long implementation success or release readiness.

## 20:34 UTC — temporary-role repair validated; new full trial started

**3288 tests pass, zero fail, seven skipped**, plus types/checkJs/lint and
production build **`0QRJgrzznvBvm_YN49MRE`**. Frozen runtime equals checkout
for all **542** checked inputs. The first full validation exposed a 16k context
headroom regression (383 tokens vs 384 required); shortening the output schema
description fixed it. The failed log and unmodified test expectations remain.

Real local diagnostic `temporary-output-local-20261106-run1.jsonl` used
Qwen3.8-27B-UD-Q4_K_M, High,32k. **Completed,91.391s,12 rounds,14 calls,0
compactions**. Both deliberate temporary-helper declarations failed before
execution/registration. Corrected command executed **once**, helper was deleted
and retained its temporary role, actual acceptance **3/3** passed, **3/3**
inputs unchanged, saved plan complete, UI reload and enabled composer passed.
Two earlier model contract errors were corrected without intervention. This
directed short test proves this recovery path, not long-task completion. Its
SQLite/workspace/wire logs are archived; owned processes exited, local model
remained healthy.

New long trial `coding-temporary-output-reference-audit-v2-20261106-run1.jsonl`
started at **20:33:24 UTC** (host), owner `mw5fmcwzk41iwq`. Same original
workload/prompt/driver and independent audit-v2, reference model and settings,
new frozen production runtime. No runtime/test/prompt/model changes or manual
Continue/restart during the trial. Terminal owner completion and real output
checks are both required; this gate is still open. See the current handoff for
owned PIDs and monitoring instructions.

## 20:16 UTC — closure trial failed at its time boundary; temporary role defect confirmed

Trial `coding-closure-reference-audit-v2-20261106-run1.jsonl` used frozen
`Uk-GCu4b7QpKQRfo9IdMw`, unchanged original fixture/prompt/audit-v2, and the
reference model through NVIDIA. Actual owner duration **119m26.801s**, terminal
**budget_exhausted**. Host startup-through-cleanup lasted **7204.439s**. Output
correctness passed **267/267 public**, **53/53 independent**, **7/7 protected
inputs preserved**. Eleven workers plus owner consumed **835 rounds and 731
compactions**. No intervention, Continue or restart occurred.

The exact new failure is not a misspelled nonexistent verification output:
`write_file purpose=temporary` created `batch5-refresh.tmp.mjs`; a later
`run_command.outputs` list named that helper, implicitly promoted it, and the
command removed it. The registry then required it permanently. Saved provenance
is in `coding-closure-helper-provenance-20261106.json`. Repeated failed checks
and investigations consumed time. The final worker recreated a substantive
runner, documented APIs, passed 46 worker-side checks and completed. The owner
had no time left for its own current-source review and verification. Its final
answer states this limitation; it must not be reported as task completion.

A separate worker provider error was HTTP 500 / Azure upstream connection
termination. Parent continuation worked. Several earlier workers returned
after repeated-inspection guards or partially passing project checks. Neither
the provider error nor model inefficiency should be conflated with the proven
artifact-role defect.

Process health was stable in the measured scope: **477 UI probes at 5–79ms**,
20-minute reload passed in **2196ms**, final composer enabled, zero independent
Spectre unresponsive episodes, max sample gap **17228ms**, no UI page/HTTP
errors. Remote GPU and wire requests were not measured. Archived SQLite,
workspace, summary, health, final decisions and liveness evidence remain beside
the JSONL. All seven owned processes exited, installed configuration was
unchanged, and local Qwen health remained OK at 20:09:54 UTC.

Repair now validating: command/MCP/verification output lists are atomically
checked against saved helper roles. Invalid lists fail before effects or
registration and explain how to retry with real deliverables. Promotion uses
the existing explicit `write_file purpose=deliverable` route. Acceptance checks
and real output obligations are unchanged; no historical evidence is erased.
22 targeted tests pass; full suite/build and a directed real-Qwen regression
are required before drawing a new conclusion. A short regression will not be
claimed as a successful long coding run.

The sections below retain earlier checkpoints and failure evidence.

This follows the [failed extended overnight run](OVERNIGHT-CODING-2026-11-05.md):
22 requests, 18 compactions, 59 reads/listings and no implementation or worker.
The recorded baseline remains 11/267 public cases and 11/53 independent groups.

**17:36 UTC final reference outcome:** **83m56.478s**, `needs_review`, despite
**267/267 public** and **53/53 independent audit-v2** checks. **7/7 protected
inputs preserved**. Owner plus nine workers: **550 rounds / 455 compactions**;
no human Continue or restart. The exact final blocker was three stale unfinished
plan steps, not the request allowance. Archived brief context omitted both that
plan and the passing verification. The checkout now retains both via existing
durable evidence and a shared task-plan reader; it never auto-completes work or
weakens acceptance. All 77 targeted checks pass; consolidated full validation,
build and a directed real-Qwen compaction/recovery test are pending.

Process health: 329 UI probes (6–186ms), 309ms active reload, enabled terminal
composer, zero independent Spectre unresponsive episodes, 7197ms terminal
reconciliation. Forty request preparations exceeded 5s; late observations overlap
checkout validation/build activity, so this is not an isolated latency benchmark.
No remote-model GPU/wire capture. Installed configuration remained unchanged;
owned processes exited and local model health was OK. Preserve the failing
completion verdict separately from artifact correctness. Detailed evidence and
next-run constraints are in the handoff.

**17:23 UTC:** the reference trial remains running after 77 minutes. Project
acceptance reached 267/267 and verification 35/35, but that does not establish
completed delivery. A bad post-action output declaration admitted nonexistent
`src/_core.mjs`, causing a needless repair batch. The brief context also omitted
recorded verification for workers/owners without final reviewers. Both defects
were reproduced with actual files/SQLite, repaired in the checkout, and targeted
checks pass 63/63. The running frozen build is unchanged. Full validation and a
separate production candidate are pending; no release-readiness claim. See the
handoff for precise evidence and the prepared, not-yet-launched live diagnostic.

**16:08 UTC follow-up:** the read-version/Windows-text candidate passed full
validation (**3282 tests passed, zero failed, seven skipped**, plus types,
checkJs and lint) and the production build. Build `T7lsoyBEZN3SuMpwASOSK`
matches all 542 runtime inputs. Two short directed Qwen tasks proved the actual
`last_read` edit, Unicode shell output/read and pinned acceptance checks in
26.364s and 42.033s. Their complete diagnostic runners still failed on UI-driver
navigation (run1) and optional screenshot capture (run2); those failures and
archives are retained, and these are not fully passed UI or long-run tests.

A new isolated reference trial began at **16:05:34.320 UTC**, owner
`mw561qeojafffy`, prefix
`tests/.tmp/coding-read-version-reference-audit-v2-20261106-run1.jsonl`.
It runs the integrated candidate on configured NVIDIA
`azure/openai/gpt-6.1-sol` with the original prompt/fixture/public suite and
protected files, 32k context, High requested, 7200 seconds and 1000 shared
requests. The external evaluator is explicitly **audit v2 (baseline 10/53)**.
No wire/GPU capture: this is not a controlled internal-reasoning comparison.
The trial is still running; there is no new completion result or release claim.
See the handoff for owned PIDs and monitoring constraints.

**Audit caveat discovered at 15:47 UTC:** the older reference's two independent
failures contain unjustified audit assumptions: a refund on a lifecycle order
with missing id/createdAt, and mandatory rejection of a wide intermediate even
when all public inputs/outputs are safe (SPEC permits exact wide arithmetic).
Eight focused assertions on the unchanged archive confirm valid refunds,
proportional arithmetic and the necessary invalid-input rejections. The separate
`.audit-boundary-diagnostic.json` retains this evidence. Do not overwrite the
original 51/53 report or call the trial complete; version/correct the audit before
future evaluation. These audit findings do not explain Qwen's unfinished modules
or either model's repeated-inspection closure.

External audit v2 is now a separate runner which includes the original v1
results/hashes: `.release/overnight-order-audit-v2-20261106.mjs`. Re-evaluating
the unchanged reference archive gives **53/53**; the broken fixture baseline
is **10/53** because the corrected return group also requires a valid positive
result. This is an explicit evaluator-version change, not a silent historical
score replacement or a new live trial. Original public tests and v1 remain intact.

**Final local outcome, 15:40 UTC:** the companion-recovery Qwen trial ended
`needs_review` after **61m14.939s** of actual work. **129/267 public cases,
34/53 independent audit groups, 7/7 protected inputs unchanged**. Nine of 21
modules changed; README/progress were not produced. Owner plus five workers:
356 completed rounds and 302 compactions. No human Continue/restart occurred.
This remains a correctness/closure failure, despite the process staying healthy.

UI: 245 probes at 5–79ms, active reload at 20 minutes in 2258ms, terminal
composer enabled. Spectre: no unresponsive episodes or >5s request preparation,
terminal reconciliation 3105ms. GPU 26269–26840 MiB across 367 samples, maximum
one active slot. All owned processes exited and the loaded model stayed healthy.
A generated UTF-16 diagnostic file caused two tool-read refusals and a workspace
HTTP 400; those errors are retained. Do not call this a clean all-pass soak.

The archive-identity repair was exercised: six on-demand packed restorations,
zero conservative instances of the older false-visible-body defect. Full SPEC
stayed exact after complete acquisition in owner and four workers; another
worker never acquired all pages. High was requested; adaptive cutoffs yielded
124 thinking-on / 232 thinking-off actual requests. This is not a pure High
comparison. Archived evidence and detailed counts are in the handoff.

**Historical live checkpoint, 15:38 UTC:** the separate local Qwen companion-recovery
trial was still running after more than 57 minutes. Its frozen build is
`B5MFDSl1WvBiWVg_5dkdA`, prefix
`tests/.tmp/coding-companion-recovery-extended-high-20261106-run1.jsonl`.
Latest recorded checks: 118/125 base and 11/142 extended; incomplete. The owner
has continued through four partial workers and a fifth without user Continue.
Six on-demand packed source restorations have been observed. Preserve the
original deadline, workload and model until the trial closes.

Two subsequent checkout repairs are **outside that frozen trial**: Windows
PowerShell UTF-8 diagnostic output/redirection, and a host-resolved
`expected_hash="last_read"` alternative to copying a full SHA. Both are grounded
in actual run errors. The latter retains path/run/approval binding and stale
write protection. Related real filesystem/SQLite/Windows process tests passed
96/96 and TypeScript passed; full validation and live-model follow-up are pending.
See TECHNICAL-HANDOFF.md for evidence paths and exact limitations.

Latest outcome (14:25 UTC): the **small-companions reference** trial ran
**80m37.943s**, reached **267/267 public cases and 51/53 independent groups**, but
the owner still ended `needs_review` on repeated inspections. All seven
protected inputs stayed unchanged. There were 523 completed model rounds and
437 compactions across the owner and seven workers. The parent continued after
two upstream HTTP 500 errors. UI reload at 20 minutes passed; independent
Spectre recorded no unresponsive episode. This is a real long run with improved
output, not successful end-to-end completion or a successful local-Qwen trial.
GPU was not measured for the remote reference model.

Archived evidence is under
`tests/.tmp/coding-small-companions-reference-extended-high-20261106-run1.jsonl`:
SQLite/workspace, public checks, independent audit, health, liveness, final
decisions and cleanup reports. Independent failures remain for exact-amount
refunds and duplicate/combined over-return validation. README, progress and
the runnable offline example were created. The frozen prompt, workload, tests
and audit were not changed. No Continue or manual run repair occurred.

The trial exposed a separate compaction/recovery mismatch: 23 recorded reads
reported unchanged/visible content after every earlier matching body had been
packed on demand. The shared archive identity now lets file reads and archive
recalls recognize those packed journal rows and restore exact bytes. A targeted
integrated test failed before this fix and passes after it; full validation
passed 3270 tests with 7 skipped. This follow-up is **not in the frozen reference trial**. See the current
handoff for its validation and next real-model test. Do not attribute every loop
to the 23 confirmed cases or infer release readiness from passing public tests.

Historical outcome (10:48 UTC): the **current-review** trial ended incomplete after
24m27.610s, 129/267 public and 36/53 independent checks. It reached actual
partial verification, but then lost the full SPEC from context and repeated
inspection instead of dispatching the next worker. Independent Spectre logged
seven main-process stalls. A subsequent source-review cost repair is measured
on copied real evidence, but has not had a new live-model trial. See the final
section and TECHNICAL-HANDOFF.md; this is not release readiness.

## Concrete corrections

The previous retention policy capped explicitly named input at 4,096 estimated
tokens or one quarter of the input target. The extended 13 KiB specification
exceeded that allowance despite fitting the physical context. Only 6/21 captured
requests after its first read retained all original lines. This explains a
concrete loss of working input, but does not establish that all model repetition
had a single cause.

Named input now has a bounded aggregate share of half the input target, capped
at 8,192 estimated tokens. Admission still requires the complete original
call/result exchange to fit the physical window with useful reply space.
Original tool evidence stays in its original role; there is no second source
cache, system-message promotion or resurrection of omitted evidence. Current
revision, user-turn/run scope, atomic parallel exchanges and large-input recall
behavior are retained.

The existing evidence checkpoint now distinguishes intake from source review.
Before any worker has run, it identifies the actual missing action:
`set_task_contract`, then `dispatch_coding_worker`. The worker can inspect source
and run the baseline; the owner need not inspect every file before delegating.
The same guidance is appended to the existing bounded stagnation correction.
The brief checkpoint also retains intake facts even before a contract or mutation
exists. Previously that projection could be empty, and the full checkpoint's
generic source-review instruction could describe the wrong phase.

These are projections of existing coding-task/contract/worker records. No new
workflow ledger, implicit acceptance criteria, automatic worker dispatch or
unlimited retry path was added. After a real worker exists, ordinary current
source review and verification apply. The existing progress guard, Stop,
permissions, frozen checks and shared budgets remain active.

## Local regression and production validation

- Two new context cases reproduce loss of a larger explicit input, whole and
  paged, before the change. Both pass afterward, including repeated 32k
  compaction and SQLite reopen. Budget assertions still reserve response room.
- The oversized-input test still proves that named source cannot monopolize
  context; its fixture now exceeds the new documented ceiling.
- Intake tests check full/brief state, ordinary non-coding conversations and a
  bounded correction followed by contract, worker handback and owner checks.
- The original 13KB recall test expected an explicitly named file to disappear.
  It now exercises an ordinary discovered source, still requiring actual
  omission, exact targeted recall and a subsequent repair. The live workload
  and its acceptance tests were not changed.
- Final full suite: **3,255 passed, zero failed, seven skipped; 3,262 total**,
  326.801 seconds. TypeScript, checkJs and targeted lint passed.
- Isolated production build: **`XsiwNMfYDiabnsvbL8HbF`**, stage
  `.release/relay-intake-20261105`, build directory `.next-intake-root-20261106`.
  All 540 compared inputs match the checkout, including the explicit Next
  build root and bundle entry-point guard. All 15 packaging regression checks
  passed after that build correction; the production build also typechecked.

The ordinary regression fixtures are not presented as a successful real-model
trial. Live evidence is recorded separately below.

## Live comparison

The extended real Qwen test was started after builds and regression processes
finished. It uses the same prompt, fixture, driver, independent audit, local
model, test-only Low thinking, 32k context, 1,000-request allowance and two-hour
deadline as the failed run. Both sets of checks and all seven protected inputs
are unchanged. The test uses an isolated actual Electron app and archives its
database, workspace, model requests, GPU samples and independent Spectre state.

**Low trial finished: failed; no completion or long-run success claimed.**

Evidence prefix: `tests/.tmp/coding-intake-extended-low-20261106-run2.jsonl`.
Run `mw45x3uwjj18de` began at 2026-11-05 23:14:12.296 UTC, after midnight in
Prague on 6 November. Runner: `.release/run-intake-coding-20261106.ps1`.
Source proof: `tests/.tmp/intake-runtime-equivalence-20261105.json`.
Regression log: `tests/.tmp/intake-full-regression-final.log`.
Build log: `tests/.tmp/intake-root-build.log`.

### Final Low trial evidence

The root run ended at 2026-11-05 23:32:53.515 UTC after **1,121.219 seconds
(18 minutes 41.219 seconds)**. Including launch and final independent checks,
the wrapper took 1,162.509 seconds. The owner and all four workers ended
`needs_review` after repeated inspections. No Continue, restart or artificial
delay was used. Neither the 1,000-request allowance nor two-hour deadline was
exhausted.

| Check | Before | After |
| --- | --- | --- |
| Public cases | 11/267 | **19/267**, 248 failed |
| Independent audit groups | 11/53 | **24/53**, 29 failed |
| Protected input files | Seven original hashes | **7/7 unchanged** |
| Source modules | 21 original files | Five changed; 16 unchanged |
| Requested progress.md and README.md | Missing | Both still missing |

Five file writes succeeded: money, cart, discount, tax and shipping. Automatic
worker handbacks and continuation work, but most implementation is absent.
The coordinator initially assigned essentially the full project repeatedly,
despite the requested manageable batches; the fourth assignment targeted seven
modules and included proposed implementation text. It produced no further writes.

The real command errors are failing assertions in unfinished code, with normal
exit-code capture and confirmed Windows process containment. The first failed
write supplied a valid-length SHA-256 that differed from the preceding read;
the frozen shipping file had not changed. This was a model-supplied wrong hash,
not evidence of another chat modifying the workspace. The write was refused.

The archived command handbacks contain four actual failed-command receipts,
verified against the original child journal rows. The driver failed because the
owner did not complete; it did not lose the worker's failure evidence.

There were **132 model requests, 101 compactions and 397 tool calls**, including
357 successful reads, one failed read, ten listings, seven commands, five writes
and one refused write. These are totals across the owner and its four serial
workers; child durations are included in the owner's wall time, not added to it.
Recorded tokens total 2,389,095 prompt, 48,145 completion and 15,132 reasoning.
Prompt totals count repeated inference and do not represent simultaneous KV use.

Exact current SPEC bytes remained after the first read in **33/33 owner requests
and 94/94 worker requests** (28/28, 17/17, 40/40 and 9/9 by worker). The aggregate
helper includes initial requests of new workers; those precede the recipient's
first read and must not be counted as retention failures. Implementation/test
reads still cycle through compaction. Some repeated reads restore genuinely
omitted source, but another full survey is not an implementation result.

The concrete retained-input defect is fixed in this measured trial. It is not
the sole cause of the task failure: the model still sends invalid contracts,
overbroad assignments, a wrong write hash and repeated inspections. This does
not establish whether stronger reasoning alone is sufficient; do not attribute
every remaining failure to the model or claim the harness is fully validated.

All 76 UI probes took 6–73 ms, with no recorded page or HTTP errors. The active
UI reload took 2,236 ms; the final composer remained enabled. Independent
Spectre converged to the same `needs_review` state during the terminal observer
check (1,023 ms), without limited mode or pending approval. GPU samples show
26,087–26,921 MiB device-wide use and at most one active model slot. The wrapper
recorded 116 samples at completion; the observer's final flush may add one.
The isolated app closed and its SQLite database and workspace were archived.

### Controlled reasoning comparison

The comparison changed only the isolated profile's thinking level from Low to
High. It uses the same frozen build `XsiwNMfYDiabnsvbL8HbF` (540 matching inputs),
prompt, original broken fixture, protected tests, independent audit,
32k window, local model and task budgets. It is a new labelled comparison,
not Continue on the failed run and not a change to installed user settings.

The first launcher rejected High before inference because the original driver
only admitted Off/Low. Its `20261106-run1` diagnostics are retained. Comparison
driver `.release/live-coding-reasoning.mjs` differs only in that validation line:
it also permits High, leaving all checks and execution unchanged. Driver SHA-256:
`9d7ed4fb1d279d994d909b082df032011fe1a24b889e2598e9797fc179a4780c`.
Its inverse single-line replacement was checked against the original driver.

Runner: `.release/run-intake-high-20261106-run2.ps1`.
Evidence: `tests/.tmp/coding-intake-extended-high-20261106-run2.jsonl`.
Run `mw46q8v1fz7xxf` began at 2026-11-05 23:36:51.805 UTC. Captured requests
confirm `enable_thinking=true` with no `reasoning_budget_tokens`, unlike Low's
1,024-token thinking budget. The actual desktop opened and reloaded while active
in 2,221 ms. Completion was inspected by heartbeat
`relay-qwen-reasoning-comparison`; monitoring was removed after inspecting completion.

### Final High trial evidence

**Failed:** the owner ended `needs_review` at 2026-11-05 23:46:51.062 UTC after
**599.257 seconds (9 minutes 59.257 seconds)**. The runner, including independent
checks and cleanup, took 613.413 seconds. One worker ran for 315.936 seconds and
also returned `needs_review`. Both recorded the same bounded repeated-inspection
stop reason. Neither the request allowance nor deadline was exhausted. No
Continue, restart, second live workload or runtime change occurred during it.

| Measurement | Baseline | Low | High |
| --- | --- | --- | --- |
| Public cases passed | 11/267 | 19/267 | **14/267** |
| Independent groups passed | 11/53 | 24/53 | **18/53** |
| Protected files preserved | Seven original hashes | 7/7 | **7/7** |
| Root wall time | — | 1,121.219 s | **599.257 s** |
| Model requests, owner + workers | — | 132 | **75** |
| Compactions, owner + workers | — | 101 | **62** |
| Actual tool calls | — | 397 | **148** |
| Successful writes | — | Five | **Three** |
| Requested progress.md / README.md | Both missing | Both missing | **Both missing** |

High changed money.mjs and cart.mjs and added common.mjs; the other nineteen
original modules remain unchanged. All seven protected inputs were rehashed
against the original fixture after the run. The final project check exited 1
with 253 failures; the independent audit has 35 failed groups. The driver failed
its owner-completion assertion, after successfully verifying two real failed
command receipts against the child journal. There was no verify_task call.

The owner proposed an eleven-module "Batch 1", requiring the entire specification
and both test sources to be read. The worker ran the real baseline, wrote three
files, then repeated inspections. The owner subsequently reread source/history
and stopped without another worker or final verification. Two invalid contract
submissions preceded the successful contract. Captured output recovery events
record one cutoff each for owner and worker; High increases reasoning space but
does not remove the physical output/context bound.

Recorded totals are 1,373,310 prompt tokens, 27,633 completion tokens and 16,367
reasoning tokens. There are 109 successful file reads, one failed read for the
missing progress.md, twelve listings and nine commands. Two synthetic
recover_output journal entries are additional to the 148 actual tool calls.
After the first *complete* SPEC read, exact content remains in **32/32 owner and
39/39 worker requests**. The worker's earlier partial read is not evidence of
eviction. Further analysis must distinguish retained requirements from the
implementation/test working set and from model decisions.

All 41 UI probes took 6–68 ms; no page/HTTP error was recorded. The final composer
was enabled. Independent Spectre reported the same terminal `needs_review`,
without limited mode or pending approval. There were 62 GPU samples with
25,982–26,251 MiB device-wide use, no probe errors and at most one active slot.
The actual UI reloaded during execution; the later 20-minute reload was not
reached and is not claimed as tested. The runner archived SQLite/workspace and
closed the isolated app. After completion, none of its recorded owned process
IDs remained active; the loaded local model still responded with zero active
slots. No installed app or model process was terminated by this monitor.

### Interpretation and next step

High alone did **not** solve the observed execution loop. The public/independent
scores in this one trial were lower than Low's; different generated assignments
and stopping points mean this is not a general quality ranking or evidence that
High is intrinsically worse. Both runs preserve full requirements and keep the
UI responsive, but neither completes useful long-running work. No successful
one-hour run, native ARM64/macOS result or release readiness is claimed.

The next diagnostic/repair should target **bounded worker execution and useful
handback**, using the existing orchestration state rather than another global
retry loop. Trace retained implementation/test pages around each stalled action;
then verify one concrete repair with its failing check before surveying unrelated
modules. Keep the original whole-task contract, tests and independent audit.
An incomplete child must preserve the remaining work for the owner, not cause a
whole-project resurvey or count as task completion. This is an evidence-backed
next direction, not a completed fix. Do not raise limits or weaken the progress
guard to turn longer repetition into a nominal success.

Private evidence includes `.sqlite`, `.workspace`, `.acceptance.log`,
`.spec-audit.json`, `.requests.jsonl`, `.gpu.jsonl` and `.runner.json` under the
High prefix above. Derived metrics are in `.comparison-summary.json` and
`.input-analysis.json`; original failed evidence is retained unchanged.

### Follow-up candidate: companion packing and bounded assignments

Inspection of High's captured requests found that an unrelated, large
`tests/base-acceptance.mjs` result remained full alongside SPEC because both were
read in one parallel call group. The named-input allowance charged only SPEC,
but protection applied to the entire group. This retained the test companion
through many later implementation reads. Separately, the dispatch tool still
asked for the "full task/repair feedback", while worker guidance requested
bounded batches; the owner assigned eleven modules at once.

The follow-up candidate changes the existing mechanisms, without another
scheduler or retry ledger:

- During compaction, an older named-input group can excerpt unrelated archived
  results independently. The assistant call list and every corresponding tool
  result remain together; exact named requirements stay full. The newest two
  tool exchanges keep their existing priority. Originals remain in SQLite and
  `obs_recall`; no generated summary is promoted to an original requirement.
- The selected projection is preserved through reasoning-echo recalculation
  and the post-commit render. SQLite reopen must produce the same messages.
- The dispatch schema and owner instructions now agree on one coherent,
  verifiable implementation batch, followed by source review and checks before
  the next batch. Original whole-task criteria, shared budgets, approvals and
  the progress guard are unchanged. This is model guidance, not a deterministic
  guarantee that every assignment will be small.

The targeted regression reproduces a 13KB named brief read alongside 24KB of
unrelated tests, followed by 18KB current code and a failed command. Before the
fix, the companion stayed full and left only 2,663–3,037 estimated output tokens.
The repaired case preserves the brief/current code and at least 4,096 output
tokens, with exact archived recall and stable reopen. Both reasoning-echo
projections are covered. This is a packing regression, **not** evidence that a
model completed the project.

Full validation passed: **3,257 passed, zero failed, seven skipped** (3,264
cases, 351.817 seconds), TypeScript, checkJs and lint (zero errors; existing
55 warnings). The targeted orchestration invocation first exceeded its shell's
60-second timeout; that incomplete invocation is not counted as a pass. The
complete standard suite above supersedes it. Status/logs use
`tests/.tmp/companion-validation-20261106.json` and
`tests/.tmp/companion-*-20261106.log`. The separate frozen build
`6dvntSSOe1MbNQvB0W4Pg` compiled and bundled with exit code 0; all **540 runtime
inputs match**, recorded in `tests/.tmp/companions-runtime-equivalence-20261106.json`
and `tests/.tmp/companions-build-verified-20261106.json`.

The unchanged High-thinking live protocol is launched through
`.release/run-companions-high-20261106-run2.ps1` (runner PID 61220), with evidence
prefix `tests/.tmp/coding-companions-extended-high-20261106-run2.jsonl`.
Driver, original prompt and independent audit hashes match the preceding High
trial. Neither earlier failed trial is continued or overwritten. Live results
must be recorded before judging the usefulness of this candidate.

The first follow-up build wrapper treated a Node experimental SQLite warning on
stderr as a terminating PowerShell error after compilation/type checking. It
produced no runnable build and no model inference. Its logs are retained. The
finishing wrapper produced the build but returned a null Process.ExitCode. Its
diagnostic is also retained. Direct build/bundle/equivalence commands subsequently
passed with recorded exit code 0. The live runner now retains its process handle
and does not clear the cached exit code; a standalone exit-7 probe returned 7.
No model trial was started during these build-wrapper diagnostics. The first live launcher also stopped before inference because legacy Windows PowerShell could not load Get-FileHash under the inherited module path. Its stderr is retained separately. The actual -run2 trial uses the current PowerShell and started at 2026-11-06 07:20:13 UTC (driver PID 42804, GPU observer PID 84548).

#### Completed companion candidate trial: intake failed

Run `mw4naom1o2akbc` lasted **203.115 seconds** (07:20:39.193–07:24:02.308
UTC), ending `needs_review` on the bounded no-progress guard. The wrapper took
242.432 seconds including startup, independent checks and cleanup. It made
15 model requests, nine compactions, twenty successful reads, one listing and
seven rejected contract submissions; one output cutoff was recovered. It never
dispatched a worker or wrote a file. Therefore this run does **not** establish
whether selective companion packing improves implementation.

Public results remain **11/267**, independent results **11/53**. All seven
protected inputs and all 21 original modules match their baseline hashes.
No progress.md or README.md was produced. Exact SPEC remains in all 14/14
requests after its first read. The UI had 15 probes at 8–84 ms, a successful
2,369 ms active reload, no page/HTTP errors and an enabled final composer.
Independent Spectre matched the terminal state. GPU use across 24 samples was
25,871–26,043 MiB device-wide, with at most one active slot and no probe errors.
The recorded runner/driver/observer/app PIDs were gone after cleanup. Original
evidence and derived `.summary.json` / `.input-analysis.json` are retained.

The contract failure is specific: model-declared behavioral requirements used
only file existence or a written success claim. The validator correctly rejected
those weak checks but did not offer the actual project check names until the
model first guessed a `projectChecks` reference. Coding owners cannot submit
arbitrary command checks. The model repeated the invalid definition, then
submitted an invalid source_read count. Raising limits would not repair this.

#### Contract intake follow-up

The next candidate performs existing read-only project discovery for a coding
owner's behavioral contract even before it supplies project references. A
rejection includes the actual available names and tells the owner to retain
behavior requirements, rather than relabel file presence as proof. It never
executes scripts, saves rejected criteria, guesses mappings or marks success.
The schema briefly points to validation/verify_task for exact names. The
rejection explains why presence alone is insufficient. Positive/absent-project
regressions passed, including no script execution and rejection of nonexistent
check names. The first full pass found one 16k head-budget regression from
longer descriptions (345 output tokens versus the existing 384 minimum); the
other 3,258 tests passed, seven skipped. Descriptions were shortened without
changing that test; the head-budget and both new cases now pass.

Final full validation passed: **3,259 passed, zero failed, seven skipped**
(3,266 total, 333.286 seconds), with types/checkJs/lint passing. Separate build
`IC2pMibLWCKWB1byQgYZT` built and bundled successfully; all 540 runtime inputs
match the checkout. Validation/build records are
`tests/.tmp/contract-intake-final-validation-20261106.json` and
`tests/.tmp/contract-intake-build-final2-20261106.json`. The original failed
validation log is retained. A build waiter briefly collided with the status
file writer; its replacement retries that read. No model trial occurred during
these preparation failures.

The unchanged High trial started through
`.release/run-contract-intake-high-20261106.ps1` at 2026-11-06 07:44:42 UTC
(runner PID 24912, driver 82284, GPU observer 51960). Evidence prefix:
`tests/.tmp/coding-contract-intake-extended-high-20261106-run1.jsonl`.
Original fixture, protected tests, prompt, audit, local model and High protocol
are unchanged; the new production build is the treatment. No Continue or
parallel trial occurred.

#### Completed contract-intake trial: core finished, whole task incomplete

Owner `mw4o64q2fmuzur` ran from 07:45:06.410 to 08:18:03.440 UTC:
**1,977.030 seconds (32m 57.030s)**. Wrapper duration was 2,017.655 seconds,
including startup, independent checks and cleanup. It ended `needs_review`
on repeated inspections, not the 1,000-request/two-hour budget.

| Measurement | Actual result |
| --- | --- |
| Shared model requests / compactions | 156 / 117 |
| Worker handbacks | Three; all `needs_review`, with distinct reasons |
| Public tests | **136/267**, improved from 11/267 |
| Core subset | **125/125**; independently executed command receipt |
| Independent specification audit | **39/53**, improved from 11/53 |
| Protected inputs | **7/7** byte-identical |
| Product changes | Eleven core modules changed; all ten extended modules unchanged |
| Delivery documentation | progress.md present; README.md missing |
| UI health | 133 probes, 6–77 ms; no page/HTTP errors; final composer enabled |
| Active UI reloads | 2,337 ms initially; 2,247 ms after twenty minutes |
| Independent Spectre | Available, not limited; terminal `needs_review` matched |
| GPU | 200 samples; 26,249–28,272 MiB device-wide; at most one active slot; zero probe errors |
| Cleanup | All recorded runner/driver/observer/app PIDs exited; loaded model idle |

The first worker stalled after implementing money/cart/discount. The second
finished all core behavior and wrote progress.md, then correctly returned an
incomplete whole-task verification. The owner dispatched the extended work to
a third worker, which made no changes and stalled; the owner then also stalled.
The independent failures cover the ten unfinished extended modules and missing
README, rather than regressions in the completed core. The unchanged public
tests and independent audit were run in fresh Node processes. Six recorded
command receipts, including failed outcomes, were propagated in handback.

This is a substantial improvement within one trial, **not** completed work,
an hour-long success, or release readiness. It does not isolate which candidate
change caused improvement and cannot establish a general model ranking.
High was the configured profile; three output-cutoff recoveries disabled
thinking within affected runs. Captured requests: owner 18 on/19 off, first
worker 6 on/32 off, second 38 on/0 off, third 28 on/15 off. Do not describe it
as uninterrupted High reasoning.

Context diagnosis from the original wire/journal: 177 of 277 successful reads
were explicitly recovering previously omitted/packed content. Current small
source files disappeared after later large test reads; the source admission
rule protects at most two complementary exchanges. The owner also lost exact
SPEC in eight requests after its first complete read (28/36 retained). The
first two workers retained exact SPEC in 35/35 and 36/36 requests after first
complete read. The third read only lines 50–166, the entire extended section,
and retained them exactly in all 37 subsequent requests. The tool's `truncated`
flag means the first 49 lines were not read, not that the extended section was
cut off. It stalled despite retaining its assigned section. Do not attribute
all failure to losing SPEC, or conflate full-document coverage with the exact
section coverage actually supplied.

Next repair/diagnostic decision: reproduce the two-exchange eviction with
several small current source files plus a large check result, then use the
existing token budget for source admission instead of an arbitrary exchange
count. Keep the output reserve, revision/range correctness, immutable checks
and atomic tool protocol. Also retain the separate owner whole-task review
versus partial-batch diagnostic: a missing future README currently makes
source review `blocked`. No frozen runtime or workload was edited during
this trial, and its failures remain archived.

#### Follow-up candidate: source admission by token budget

A targeted regression now reproduces the small-source eviction: a 6KB worker
assignment, 13KB explicit brief, six individually read 622-byte modules, a
10KB test source and a short failing command result. Before the change,
`small-0.mjs` was omitted despite sufficient reply headroom. The candidate
removes the fixed two-source-exchange count and uses the existing token budget
for complementary current revisions. It introduces no new cache/ledger,
does not restore already omitted history, and retains range/revision checks.
After the change all six modules plus the brief remain exact, output headroom
is at least 4,096 tokens, and SQLite reopen is stable. A first fixture with
oversized latest command output failed on reply room, and a low-pressure
fixture passed before the repair; neither is presented as reproducing this bug.
Their logs are retained alongside the actual before/after failing/passing case.

The first full validation had 3,255 passes, five failures and seven skips
(3,267 tests). The build gate refused it. Three failures asserted the old
fixed-count eviction/packing choice, not broken output reservation. Priority
and recall fixtures now use actual token pressure (21KB competing input and
eight 12KB newer sources); their original human-input and real edit/recall
assertions remain. The 20-round test still verifies every reply reservation,
recent results, one compaction and preserved journal bytes, without demanding
exactly two packed old reads. All 34 context/reserve/recall tests passed.
Two Windows file/timestamp failures passed on an isolated 16-test rerun; this
does not erase the first failures. Full validation is rerunning under
`tests/.tmp/source-budget-final-validation-20261106.json`, with a gated isolated
build at `tests/.tmp/source-budget-build-final3-20261106.json`.
Final full validation passed: types/checkJs/lint and 3,260 tests, zero failures,
seven skipped (3,267 total; 343.811 seconds). Both Windows failures also passed
in this complete rerun. The completed 32m57s contract-intake trial remains
unchanged; the source-budget trial is reported below.

The isolated build `Iaod7rJoYn-W_09rb18qq` then built/bundled successfully;
540 runtime input hashes match checkout. The new original-workload High trial
started at 2026-11-06 08:44:00 UTC through
`.release/run-source-budget-high-20261106.ps1` (runner 56036, driver 85716,
GPU observer 82692). Evidence prefix:
`tests/.tmp/coding-source-budget-extended-high-20261106-run1.jsonl`.
Driver, prompt and independent audit hashes are unchanged; baseline remains
11/267 public and 11/53 independent.

#### Source-budget High trial: 34m47s, more coverage, still incomplete

Owner `mw4qageri0ad47` ran from 08:44:27.411 to 09:19:14.467 UTC on
6 November 2026: **2,087.056 seconds**, wrapper 2,127.652 seconds. Both workers
and owner ended `needs_review` after repeated inspection, without reaching
the 1,000-request allowance or two-hour deadline. No Continue, manual restart,
runtime change, model change or workload change occurred during the trial.

| Evidence | Measured outcome |
| --- | --- |
| Original public tests | 218/267 (baseline 11/267; previous candidate 136/267) |
| Independent audit | 44/53 (baseline 11/53; previous candidate 39/53) |
| Core public subset | 125/125, but independent delivery validation still fails |
| Protected original inputs | 7/7 byte-identical |
| Original modules changed | 17/21; reconcile, analytics, snapshot, pipeline remain stubs |
| Required delivery files | progress.md and README.md both absent |
| Shared model requests / compactions | 273 / 237 (previous candidate 156 / 117) |
| Successful file mutations | 22 write_file + 10 edit_file |
| Read activity | 369 successful read_file, including 246 context recoveries |
| Exact SPEC after first complete read | Owner 26/26, first worker 172/172, second worker 71/71 |
| Actual thinking | 40 requests enabled / 233 disabled; two worker output-cutoff recoveries |
| UI | 140 probes, 6–87ms, no page/HTTP errors, composer enabled at terminal state |
| Active UI reloads | 2,349ms initial, 2,186ms after twenty minutes |
| Independent Spectre | Available, not limited, terminal needs_review matched |
| GPU | 211 samples, 26,955–27,472MiB device-wide, max one active slot, no probe errors |
| Worker handoff receipt check | Four recorded command receipts, four failed outcomes retained |

First worker `mw4qd7l5ukvxwk`: 1,049.989 seconds, 173 requests, 154 compactions.
It finished the eleven original modules, then drifted beyond its explicit core
batch into warehouse implementation. It never wrote the requested progress
file. Its last code change was followed by 32 commands with 26 distinct command
spellings while measured check counts remained 125/125 core, 49/142 extended
and 174/267 whole. This is recorded repetition; differently filtered output may
still contain useful new information, so do not blindly suppress every variant.

Second worker `mw4r1agltv1fuv`: 584.244 seconds, 73 requests, 61 compactions.
The owner dispatched it automatically after the first incomplete handback.
It changed warehouse, returns, ledger, events, catalog and idempotency, then
stalled as well. Owner: 27 requests and 22 compactions. All three runs retained
their exact complete specification after reading it; loss of SPEC therefore
does not explain these stalls. Implementation sources still churned heavily.

Independent failures include unsafe delivery inputs, warehouse object-prototype
semantics, invalid duplicate/combined return requests, the four unimplemented
modules and missing delivery documentation. Passing the core public subset
does not erase the independent delivery failure.

The actual final owner request contained a historical source-review state with
`phase: blocked`, caused by missing README.md. `codingReviewState` currently
combines produced artifact paths with all future contract output paths before
manifest construction. Missing future output thus prevents it from describing
the review of existing work separately. The next candidate should distinguish
unfinished outputs needing implementation from unread existing outputs, retain
strict final completion, and explicitly guide the existing handback/dispatch
transition. This is a supported design diagnosis; it is not proof of a hard
dispatch prohibition or of the only cause of model repetition.

Five rejected writes also exposed misleading feedback: one used the new-file
empty hash for an existing file without a prior read, and four supplied malformed
nonempty hashes that did not match their recorded reads. The current response
calls all of these a changed-file conflict. Separate invalid arguments from a
real stale-version conflict; never silently replace an explicit hash or bypass
concurrency checks. These failures remain in `.write-hashes.json`.

The driver archived SQLite/workspace and closed only its isolated app. Recorded
runner 56036, driver 85716, GPU observer 82692 and app PIDs 86372/86516/86616/17428
had all exited; loaded local model health still returned ok. Final reports at
the evidence prefix include `.summary.json`, `.input-analysis.json`,
`.context-diagnostic.json`, `.commands.json`, `.write-hashes.json`, `.health.json`,
`.acceptance.log` and `.spec-audit.json`. During live analysis, requests not yet
covered by the input-analysis snapshot are now marked pending, never falsely
counted as missing SPEC; final analysis has no pending requests.

This run increased checked coverage but also increased requests and compactions.
One stochastic trial per candidate does not isolate causality or rank models.
The UI/process-health checks passed; the coding task did not. **No hour-long
success, full task completion, ARM64 runtime verification or release readiness
is claimed.** Preserve all failed trials and immutable inputs; no merge or
installer publication was performed.

Preparation diagnostics are retained separately: the first build in the active
checkout traced a temporary test file that disappeared during test cleanup.
It failed before inference. The first isolated build `vhz2QLE25HGD-p9k8LXd0`
then inherited the parent repository as its tracing root, so its entry point
was nested rather than at `standalone/server.js`. Its launcher failed before
inference; the `20261105-run1` evidence is preserved. Next now receives explicit
project roots and bundling checks for the entry point before cleanup. A fresh
build started the real application successfully. Neither preparation failure is
a completed model trial. The first regression pass retained the obsolete named-file
omission expectation described above; the final suite passed after correcting
that fixture. Direct test invocations without the standard suite environment
also produced sandbox/process and non-isolated database errors; those logs are
diagnostics, not successful validation.

## Missing-output batch transition trial — 6 November, 09:52 UTC

Candidate `ksoLphRMOzkmt1UHMIhQ6` separated absent whole-task outputs from
unread existing source. It permits actual partial verification after existing
source inspection and directs the owner to dispatch the next unfinished batch;
missing outputs still cannot pass final completion. Five focused regressions
passed. Static checks passed. First complete suite: 3261 pass, 1 Windows rename
EPERM failure, 7 skipped. The unchanged file-verification tests then passed 7/7;
a complete recheck passed 3262, failed 0, skipped 7 in 337.914s. This does not
claim the intermittent Windows file-lock failure is fixed. Build and bundle
passed with 540 runtime inputs identical to checkout.

Evidence prefix: `tests/.tmp/coding-batch-transition-extended-high-20261106-run1.jsonl`.
Frozen stage: `.release/relay-batch-transition-20261106`. The same driver,
original prompt, protected workload, audit, Qwen 27B/32k context, High profile,
7200-second deadline and 1000-request allowance were used, without intervention.

| Measurement | Actual result |
| --- | --- |
| Owner run | `mw4sq1xuzfvtmy`, `needs_review` |
| Actual duration | 929.277s / 15m29s, 09:52:34.386–10:08:03.663 UTC |
| Wrapper duration | 967.407s |
| Public checks | 128/267, from 11/267 |
| Independent audit groups | 33/53, from 11/53 |
| Preservation | All 7 protected inputs byte-identical |
| Original modules changed | 11/21; all ten extended modules unchanged |
| Missing delivery files | README.md, progress.md |
| Shared requests / compactions | 85 / 62 |
| Successful source reads / recovery reads | 115 / 44 |
| Successful writes / rejected edits / rejected writes | 12 / 6 / 2 |
| Automatic or explicit verify_task | 0 |
| Exact SPEC after complete exposure | Owner 30/30, worker 51/51 requests |
| Actual thinking requests | 19 on / 66 off after two output recoveries |
| UI | 58 probes, 9–182ms, initial reload 2369ms, final composer enabled |
| Independent Spectre | Available, terminal status matched, no UI/probe errors |
| GPU | 96 samples, 26852–27290MiB device-wide, max one active slot |

Later liveness re-audit: the separate retained Spectre log records **one
31,013ms unresponsive/recovered episode**. The table's successful short probes
and terminal-state match do not establish uninterrupted responsiveness. The
earlier source-budget trial's independent log has no such episodes. Evidence:
each prefix's `.liveness-diagnostic.json`.

Worker `mw4suoa2dge0ab` ran 416.224s, 54 requests and 36 compactions. It made
the eleven core changes and reached 117/125 core public cases, then stopped on
repeated inspections. Six rejected edit calls had exactly identical old_text
and new_text in their recorded arguments. These are not successful edits.
The owner used 31 requests and 26 compactions. It reviewed output modules but
never sent a second worker or reached the candidate's `implementation` phase.

The final source gate required SPEC.md and tests/acceptance.mjs. Archived
`.review-inputs.json` proves the owner had read both whole before the worker,
at hashes matching the final unchanged files; all later owner requests retained
the exact SPEC. The gate excluded those actual reads solely because they preceded
the first handback. Its source cursor used the latest handback boundary, an
additional inconsistency. `.review-phases.json` retains these prompts. This is
an evidence-handling defect, not proof that it alone caused model repetition.
Dispatch itself remained available before the closing request.

Next repair uses current versions instead of handback timestamps for same-run
owner source exposure and earlier-read reuse. Exact page text and full-file hash
must both match. Short pages do not cover missing lines, worker exposure does
not count as owner exposure, changed files need inspection, and verification
is still fresh after the worker. No acceptance check is removed or relaxed.
Five focused regressions passed; full validation and the next isolated live
trial are tracked under the `current-review` candidate prefix.

The archived database and workspace are retained. Owned runner 86692, driver
35700, observer 81708 and app 12264/87196/55200/86020 exited. The model was not
terminated. This is an incomplete 15-minute trial, not a successful long run;
coverage is lower than the preceding stochastic trial and does not validate
the missing-output transition in a live model. No ARM64 runtime claim, release,
merge or installer publication follows from this evidence.

## Version-bound source review trial — 6 November, 10:23 UTC

Build `05gFN1Z0j9KLD1RhhHwlR` removed timestamp invalidation of unchanged,
same-owner source evidence and aligned the read cursor with current source
coverage. It still requires matching actual text, ranges and file versions;
worker reads do not satisfy owner inspection. Missing outputs and failed
verification still block completion. Five focused regressions passed. Before
freeze, types/checkJs/lint and **3263 tests passed, 0 failed, 7 skipped / 3270
total**, 359.074s. Build/bundle passed and 540 runtime inputs matched checkout
at freeze time (`current-review-runtime-equivalence-20261106.json`).

Prefix: `tests/.tmp/coding-current-review-extended-high-20261106-run1.jsonl`.
Stage: `.release/relay-current-review-20261106`. Same actual isolated Electron
app, Qwen3.8-27B-UD-Q4_K_M on port 8080, High profile, 32k context, original
prompt, 21 modules, protected seven inputs and 53-group independent audit.
7200-second deadline and 1000 shared requests; no intervention or artificial
delay. The subsequent path-lookup optimization below was not in this build.

| Measurement | Actual result |
| --- | --- |
| Owner | `mw4ttuacsud2bk`, `needs_review` |
| Owner duration | 1467.610s (24m27.610s), 10:23:30.708–10:47:58.318 UTC |
| Worker | `mw4tw6myooybjh`, `needs_review`, 640.386s |
| Public checks | **129/267**, 138 failed; baseline 11/267 |
| Independent groups | **36/53**, 17 failed; baseline 11/53 |
| Protected input hashes | **7/7 unchanged** |
| Source implementation | 11 original modules changed; ten extended modules unchanged |
| Delivery documents | Neither README.md nor progress.md exists |
| Requests / compactions | Owner 34/28; worker 85/67; shared **119/95** |
| Actual thinking | 20 on, 99 off after two output-cutoff recoveries |
| Source reads | 133 successful, 52 recovery reads; 10 read errors |
| Mutations | 11 writes, 3 edits; 6 writes and 5 no-op edits rejected |
| Actual owner verify_task | One: **30/38 checks**, **2/5 requirements covered**, failed |
| Exact SPEC after full exposure | Owner **12/33** requests; worker **83/83** |
| UI probes | 83 completed, 8–198ms; excludes gaps between samples |
| UI reloads | Initial 2357ms, after 20 minutes 2303ms; final composer enabled |
| Independent liveness | **7 unresponsive/recovered episodes**, longest **39,859ms** |
| GPU | 150 samples, 26981–27286MiB device-wide, at most one active slot |

Both runs ended on repeated inspections. No request/time allowance was
exhausted. The last worker check reported 118/125 core cases; final complete
public and independent checks above ran externally against actual archived
outputs. They retain genuine correctness defects, including money allocation,
input validation, prototype-shaped inventory and all unimplemented extended
behavior. A worker returning is not a completed task.

### What the live boundary proved, and what it did not

The owner inspected current sources and automatic `verify_task` executed.
The preceding missing-output/timestamp fixes therefore did reach their intended
boundary in a real model run. Request **101** entered `implementation`; twenty
action-capable owner requests retained that phase and instructions to assign
the next batch. Dispatch remained available until the final closing request.
There was no second dispatch. The final task stayed truthfully incomplete.

At the same request, the complete original SPEC vanished from the wire and
remained absent for the final 21 owner requests. The just-delivered verification
receipt occupied **24,701 characters**: 38 results accounted for 21,105, and the
failed project command alone for 11,320. Other retained named inputs carried
unrelated old source results in their atomic batches. This is a concrete
context allocation failure, not proof of the sole cause of model repetition.
The earlier complete SPEC receipt remained on disk, so absence in the current
wire does not invalidate the historical source exposure gate; it does impair
working context for the next decision. Keep those two concepts separate.

Evidence: `.wire-transition.json`, `.verification-projection.json`,
`.input-analysis.json`, `.context-diagnostic.json`, `.review-phases.json`.
Actual write failures are in `.write-hashes.json`: one empty new-file hash on
an existing file, one stale well-formed hash after an intervening edit, and four
malformed CLI hashes. Do not report all of these as concurrent external edits
or silently replace explicitly supplied version preconditions.

### Responsiveness failure and follow-up measurement

The original health summary reports only completed probes and terminal Spectre
availability. Checking `.spectre.log` reveals **seven** separate periods without
main-process heartbeat, recovering after 21,093–39,859ms. Scheduled UI samples
have gaps up to 47,461ms. Owner request preparation totaled **392,304ms** and
one preparation took **36,100ms**. The renderer's short probes do not cover that
blocked interval. Independent Spectre continued observing and correctly matched
terminal `needs_review`; it detected failures rather than proving no failure.
See `.liveness-diagnostic.json`, generated from the untouched archived logs.

Profiling the real owner source gate on separate SQLite copies of the archive
found nested canonical-path lookups: one invocation made **4307 realpath calls**
and took **963–1003ms** in three measurements. The follow-up repair resolves
each spelling once per invocation and maps current artifacts by canonical
identity. It stores no cache across invocations and still reads/checks current
hashes and exact source pages. Against fresh copies of the same evidence, the
same verdict took **129–145ms**, with **533 realpath calls**; source reads stayed
at **69**. Evidence: `.source-review-profile.json` (before),
`.source-review-profile-after.json` (after). These are actual archived-evidence
processing measurements, not a new model run or a whole-request speedup claim.
Post-repair types/lint and the full regression suite passed: **3263 passed,
0 failed, 7 skipped / 3270 total**, 356.236s. Validation is recorded in
`tests/.tmp/source-review-cost-validation-20261106.json` (11:01:53 UTC).
The health report generator now includes independent unresponsive episodes
and gaps between samples. `.health-reviewed.json` retains the seven failures;
the original summary is preserved. No claim that all
preparation stalls or the remaining task-completion failure are fixed follows.

Next: reproduce the captured verification/context boundary, preserve named
original requirements while presenting bounded failed-check/coverage evidence
with exact full-receipt recall, then profile whole request preparation. Keep
original checks and truthful incomplete outcomes. A new long live trial must
use a newly validated frozen candidate. Do not merely add prompts, another
controller or a higher stagnation threshold to make an unchanged loop longer.

Wrapper duration **1507.967s**. All owned runner/driver/observer/app PIDs
(84596, 31352, 18460, 75320, 85188, 12488, 39416) exited. Loaded model health on
8080 remained `ok`; installed app/model were not stopped. Full database,
workspace, requests, public/independent failures, GPU, app and Spectre logs are
retained. No Continue, restart, merge, installer, publication or ARM64 runtime
claim. This remains a failed 24-minute trial, not a successful hour-long test.


## Verification-context candidate (6 November, preparation)

After the current-review trial failed, two repairs were combined in a new
candidate: per-inspection source-path indexing and a deterministic, bounded
`verify_task` observation. No extra controller, model reviewer or acceptance
bypass was added. The failed trial and all original evidence remain unchanged.

On its recorded request 101, the original verifier result was 24,735 UTF-8 bytes.
The final projection is 7,484 bytes and retains all eight failed checks, including
the actual command, with the same failed verdict and incomplete coverage. Exact
full-receipt recall is retained. Evidence:
`tests/.tmp/verification-context-recorded-projection-20261106.json`.
Four focused regressions passed for original-brief retention through subsequent
compaction, exact archived-receipt reconstruction and SQLite reopen, explicit
paging of many failures, and large project notes alongside failed commands.
These are regression/recorded-evidence checks, not a live Qwen outcome.

A copied actual final journal was also profiled with auxiliary reduction disabled:
required-input budgeting took 288–301ms and full message preparation 288–294ms.
That configuration does not reproduce every field of a live request and this does
not prove UI responsiveness. Evidence is the current-review trial's
`.context-budget-profile.json`; independent Spectre observations remain mandatory
in the next live run. The earlier failed profiler invocation is retained as a
local diagnostic and did not call the model.

Complete regression validation and a new isolated production build are underway.
The original 21-module workload, prompt, seven protected files, independent audit,
Qwen model, context and run allowances are unchanged for the next trial. A fresh
candidate run must reach a terminal outcome and be judged against both actual
output correctness and process health. No previous failed run is continued.


### Verification-context trial outcome

Owner `mw4w8nujnihjh9` ran **1462.135 seconds**, 11:31:01.435–11:55:23.570 UTC.
Result `needs_review`, **132/267 public**, **37/53 independent**, **7/7 protected
inputs preserved**. Three actual workers, 121 total requests / 91 compactions;
59 actual requests enabled thinking and 62 disabled it after three cutoff
recoveries. Nine core modules changed; CSV/CLI and ten extended modules remain
unfinished. README.md and progress.md were not produced. No budget was exhausted.

The original SPEC stayed exact after the first full read in owner 36/36 and
workers 45/45, 13/13, 20/20 requests. The owner reached implementation again and
automatically assigned two further batches. Thus the new context/phase behavior
was exercised, but did not establish complete task correctness.

Independent Spectre recorded zero unresponsive/recovered episodes; 98 completed
UI probes ranged 6–61ms. Reloads at start and 20 minutes took 2346/2247ms, final
composer enabled, terminal observer matched. Maximum sample gap 19438ms, with
two preparation intervals above five seconds. GPU sampling: 150 observations,
26172–26976MiB device-wide, maximum one active slot and no observer errors.
All owned test processes exited; loaded model 8080 stayed healthy. Original
failed evidence is retained under
`tests/.tmp/coding-verification-context-extended-high-20261106-run1.jsonl`.
Do not present 24 minutes of incomplete work as hour-long success or readiness.

The next concrete error was captured at writes: four of six rejected calls
supplied malformed 63-character hashes, but the application said the file had
changed. The subsequent candidate explicitly validates this input before file
mutation/HTML version recovery. It does not guess or replace hashes or relax
conflict protection. This error-message repair is separate from the completed
trial; its model effect has not yet been measured.

## Hash-input candidate: final result (6 November)

Frozen build `x8_NwwXYhtsq4T5uurfGT`, 541 runtime inputs, same original synthetic
21-module workload, prompt, Qwen Q4 model, 32k context and High initial profile.
Owner `mw4xslwxqcnop1`: 12:14:31.665–12:26:48.843 UTC, **737.178 seconds**.
Worker `mw4xws5ne2bdyc`: 436.834 seconds. Both ended `needs_review` for repeated
inspection without progress. Final external checks: **20/267 public, 24/53
independent**, all seven protected files unchanged. No request/deadline exhaustion.
Original prefix: `tests/.tmp/coding-hash-input-extended-high-20261106-run1.jsonl`.

Five modules changed: money, cart, discount, tax, shipping. All nine original
public foundation checks pass, but the worker did not save progress.md or return
a normal batch handback. It surveyed inventory/quote/orders/reports three times
with the same prose, despite those small source bodies being present in actual
requests 52/53. The parent read the resulting source, recorded failed verification
(31/38 checks; 1/6 requirements covered), entered implementation phase, then
repeated run/contract history queries. Dispatch remained available for ten
action-capable implementation requests. This is an execution failure, not evidence
that the complete project succeeded or that the first batch's successful tests
were sufficient for completion. README/progress and the remaining modules are
unfinished. Raw closing tool syntax occurred only after tools were disabled for
the final stopped-run answer; it is not evidence that earlier tools were absent.

The new validation rejected one malformed 56-character shipping hash accurately;
the model subsequently wrote shipping successfully. No hash was substituted and
the protected inputs remained unchanged. There were seven successful mutations
and one rejected write. This validates that error path, not a reliability gain
in aggregate: stochastic whole-task results are worse than the previous trial.

Actual requests **66**, compactions **47**. Thinking was enabled on 14 requests
and disabled on 52 after output-cutoff recovery; this was not uninterrupted High.
Exact SPEC remained present after its first full read: owner **25/25**, worker
**38/38**. It would be incorrect to blame this stop on loss of the original SPEC.
Earlier/current sources and tests can still compete for space; full SPEC retention
alone does not prove every useful working fact survives compaction.

Independent Spectre observed **zero unresponsive episodes**. Fifty completed UI
probes ranged 9–61ms; initial live reload took 2351ms and final composer was usable.
The trial ended before the scheduled 20-minute reload. Max sample gap 17921ms,
no recorded request preparation above five seconds. GPU: 77 samples,
26819–27579MiB device-wide, one active slot maximum, no probe errors. Wrapper
773.340s. Owned PIDs 17108, 26868, 32832, 40124, 41968, 56252, 78228 all exited;
loaded model health remained `ok` on 8080.

Full pre-trial validation passed: **3269 pass, 0 fail, 7 skipped** (3276 total),
355.482s, plus types/checkJs/lint. A later targeted HTML-version test encountered
Windows EPERM during atomic rename; its original failing log is retained as
`hash-input-build-final-20261106.log/json`. A repeated targeted 20-test check and
production build/bundle/equivalence passed. The transient failure is not assigned
an unverified OS/antivirus cause and is not silently rescored as passing.

Next decision: keep this runtime fixed and use a separately labelled reference
provider on the same original synthetic task before adding another production
policy. Preserve original test failures, provider/configuration differences and
all evidence. A successful control would establish feasibility for that serving
configuration, not guaranteed Qwen success or an hour-long reliability claim.
No merge, installer, publication or release-readiness claim.

## Reference control and historical companion defect — 6 November, 12:34 UTC

The separately labelled reference trial used `azure/openai/gpt-6.1-sol` through
NVIDIA Inference with the same frozen `x8_NwwXYhtsq4T5uurfGT` build, original
21-module workload, prompt, 32k application context, protected inputs and audit.
Prefix: `tests/.tmp/coding-reference-extended-high-20261106-run1.jsonl`.
High was requested; provider/internal reasoning differs and this driver has no
raw request capture. Its inverse-change proof and exact driver digest are kept
in `coding-reference-driver-diff-20261106.json`. No personal profile data went
into the test, and the credential host verified installed settings unchanged.

The owner stopped after **492.336 seconds**, one worker after **294.120 seconds**.
Both ended `needs_review` for repeated inspection. Final fresh-process results:
**20/267 public cases, 26/53 independent groups**, **7/7 protected inputs intact**.
The five foundation modules and a validation helper changed; partial progress.md
and a regression exist, README does not. The worker's foundation command exited
0 without output, which is not proof of all acceptance criteria. The owner
recalled contract/run/handback repeatedly and never completed current-source
review or another batch. Total **59 requests, 46 compactions**. Worker telemetry
shows zero output cutoffs and zero recorded reasoning tokens; do not equate that
to Qwen's thinking configuration.

Harness health: 34 UI probes 9–69ms, initial reload 2297ms, final composer enabled;
independent Spectre terminal status matched, **zero unresponsive episodes**.
One preparation exceeded five seconds; max sample gap 17375ms. GPU is explicitly
**unmeasured** for this cloud control. Wrapper 537.090s, failed. Recorded launcher,
host, driver and main app exited; the separately loaded local model stayed healthy.
The failed archive and original workspace are retained. This is neither a
successful long-duration run nor evidence that only Qwen is at fault.

Inspection of the actual saved context found six old test-source pages pinned
with explicitly named specification pages. They were each below the 10 KiB
ingestion threshold, had no observation archive, and therefore `packExcept`
could not shrink them. Protecting the specification unintentionally protected
all those companions. No duplicated compacted contract was present in this
reference state; that alternative hypothesis was checked and rejected.

The focused fix creates a stable, conversation-bound archive only when such an
old companion actually needs packing. It preserves the specification, newest
exchange, original message and atomic call/result pairing. Every omitted byte
is recoverable; the projection survives restart. A new regression failed before
the fix; 25 current-source regressions pass afterwards. Offline replay of this
actual archived journal on disposable copies changes owner reply allowance
**2,056 → 7,444 tokens** and worker **7,141 → 8,882**, preserving the exact input
pages. Replay uses a reconstructed head, not a recorded reference wire request;
it measures the mechanism and is not a substitute for another real task trial.
Evidence: `.retained-journal.json`, `.companion-replay-before.json`,
`.companion-replay-after.json`, and `context-small-companions-*-20261106.log`.
# Consolidated context-budget validation follow-up

The first plan-inclusive full suite failed four existing 16k prefix-stability
boundary cases (274–354 response tokens, required minimum 400). This was caught
before live testing. Brief context now represents an entirely completed plan by
its receipt ID and completed/total counts, preserving labels/statuses for open
plans and recall access to the original. Shorter recall framing frees response
space without changing the context limit, test thresholds or completion gate.
All **39/39 targeted prefix-stability and closure-context checks pass**. Original
failures remain in `closure-plan-final-tests-20261106.log`; follow-up is
`closure-plan-compact-targeted-20261106.log`. Full revalidation/build PID 73536
uses `closure-plan-final2-validation-20261106.json` then
`closure-plan-build2-20261106.json`. No model trial has launched at this checkpoint.

# Consolidated closure candidate: actual local diagnostic passed

Frozen build **Uk-GCu4b7QpKQRfo9IdMw** matches 542 checkout runtime inputs.
Full validation: **3286 passed, 0 failed, 7 skipped**, 327.809s; types/checkJs/lint
passed. The directed local Qwen3.8-27B-UD-Q4_K_M trial completed in **209.239s**,
14 model rounds/31 tool calls/**six actual compactions**, runner exit 0.
Evidence: `tests/.tmp/closure-repairs-local-20261106-run1.jsonl` plus captured
requests, SQLite, workspace and cleanup proof. Invalid output was rejected once
without creating an obligation, corrected verification passed 2/2, all ten
supplied files were preserved, all eight historical telemetry files were read,
the real timestamp range was answered, and the model explicitly closed its plan.
Five actual requests retained the passing verification after its original
receipt was omitted; the compacted request also retained the plan. One output
cutoff recovered, zero context retries. DOM reload/navigation and final composer
checks passed; no screenshot was requested. Owned processes closed, loaded model
remained healthy. This is a short directed test, not an hour-long result.

A **new** long trial started at 18:06 UTC, prefix
`coding-closure-reference-audit-v2-20261106-run1.jsonl`. It uses the same original
workload/prompt/driver/audit-v2 as the earlier failed reference trial, with this
consolidated runtime, NVIDIA `azure/openai/gpt-6.1-sol`, 32k/High, 7200s,
1000 shared requests. Baselines 11/267 public and 10/53 independent. Pending
actual terminal result; do not restart, Continue, or alter this trial.

