# Continued direct-owner work: scope and reasoning comparison

**Decision on the first experiment: the work-scope experiment was withdrawn from the working
code after the unsuccessful repeated continuation below.** Immutable stages
and raw evidence are retained. The remaining changes are owned process
stop/restart and accounting for the history envelope in optional source
admission. They do not establish a fix for whole-project continuation.

This is an investigation record, not a release-readiness claim. It follows
[the continued-task coverage investigation](CONTINUATION-COVERAGE-2026-11-08.md).

## Bounded command-lifecycle follow-up — passed at 13:45 UTC, 9 November

After the host-persistence approval and managed-server guidance repair, frozen
x64 build `lJCiT1t6ZcUMHbbWkY8Gq` completed a separate real local-Qwen HTTP
repair in **463.897 seconds**. Evidence:
`tests/.tmp/command-lifecycle-qwen-20261109/proof.json`, archived database,
wire capture, workspace and cleanup records. This was one user command with
autonomous Spark-to-Mia assignment and owner completion; no manual Continue.

The exact human brief remained in 25/25 inference requests. Owner/worker
request counts were 12/13 and compactions 2/0. Four immutable public cases
and five independent live HTTP checks passed; three protected inputs stayed
unchanged. The worker started and stopped its actual server using the managed
command path. Independent listener identity, HTTP responses and the final
empty Windows Job establish lifecycle behavior separately from contract labels.
The initial worker coverage gap remains visible in history; the owner extended
its evidence links and completed without deleting or weakening requirements.

Cleanup found no owned processes, listeners or workspace scheduled tasks.
The real packaged UI reloaded in 210 ms during execution. No cloud/Supabase
access or personal profile was used. This bounded pass does not turn the
whole-StavSpis failure below into a success, establish end-to-end Supabase
functionality, or represent a long-run reliability test.

## Human-context packaged comparison — intervened at 13:11 UTC, 9 November

**Verdict: the missing-human-brief repair is demonstrated; autonomous task
completion is not. This trial was stopped for an actionable process-ownership
failure, and must not be reported as a successful task or release acceptance.**
The frozen package was **`A0ufxV2WabM4gz8DUTzcX`**, source digest
`fdb5297344db5522f2a1e0d31a2fc6af9eef1d1cbd5f4b157f916f8758c284a3`.
All evidence remains in `tests/.tmp/stavspis-packaged-human-context-20261109`:
the actual request capture, SQLite/workspace, receipt, terminal task, source
hashes, screenshots, lifecycle proof, wire audit and separate intervention and
scheduled-task cleanup records.

The real packaged UI submitted **one unchanged Continue POST and one recorded
user command**, continuing the same conversation, task, predecessor, Mia and
local Qwen as the preceding reproduction. Auto thinking, 32k context and the
16k configured output ceiling were unchanged. Recovery was recorded at
12:35:12.689 UTC before the first model request at 12:35:17.012 UTC. No human
instruction, Continue, replacement assignment or configuration was inserted
while the model was working. The final Stop was an explicit diagnostic safety
intervention, not a spontaneous model or harness terminal decision.

Root **`mw98ur1qlh8ldq`** ran from **12:35:12.110 to 13:11:22.497 UTC**:
**2,170.387 seconds (36m10.387s)**. Its performance-stat duration is 2,167.723
seconds. The wrapper ran from 12:34:08.624 to 13:11:35.360 UTC, including package
copy, startup and cleanup. These are different measurements, and none is an
hour-long success. The wire contains **138 inference requests**, plus four
non-inference `/apply-template` requests:

| Run | Role | Captured/model requests | Compactions | Terminal result |
| --- | --- | ---: | ---: | --- |
| `mw98ur1qlh8ldq` | Owner | 59 (58 rounds, one retry) | 49 | stopped by intervention |
| `mw992tklja6b11` | Implementation worker | 58 | 38 | needs_review; repeated inspection |
| `mw99gh3wy0n5ng` | Build/seed repair worker | 8 | 1 | needs_review; explicit handback |
| `mw99s7rfixwnwn` | Dev-server worker | 13 | 1 | needs_review; explicit handback |
| Total | | 138 | 89 | Incomplete; intervention required |

The completed wire audit independently finds the exact 2,007-character human
brief in **138/138** requests: **59/59 owner and 79/79 worker**, compared with
0/133 in the preceding baseline. The copied database brief and immutable
snapshot still match the original SHA256 recorded below. The final capture is
9,841,041 bytes, SHA256
`1c0259ed775741f7723d148af631b442d09e65bf4156841df378cb868fc543b6`, with 142
complete JSONL records and **no omitted incomplete tail**. Role attribution
uses actual assignment markers because captures have no explicit run IDs;
database request accounting independently agrees. This demonstrates the
specific retention and handoff repair, not that the model obeys every retained
requirement or that all other history is retained without limits.

Implementation and automatic repair made real progress. The first worker
performed two successful writes and five edits, including real multipart
Supabase Storage upload, token role/expiry checks, and an explicit check that
the uploaded checklist item belongs to the token's project. It then produced
a genuine build failure, **`Cannot find name 'buildZip'`**, and stalled on
repeated inspection with five unfinished plan steps. The owner automatically
dispatched the second worker, which added `buildZip` and a seed file; a real
Next build passed. No manual Continue was needed for this repair. Across the
trial there were three successful file writes and six successful edits, one
rejected identical edit, and **11 explicit `run_command` tool calls** (nine
reported successful and two failed), excluding commands executed internally
by `verify_task`. The final source manifest has three new source/SQL files,
one changed source file and two generated server logs; no original file was
deleted. The user's original 30-file workspace remained unchanged.

Final verification reports **8/8 individual checks passed but only 5/6 declared
requirements covered**. Its own `passed` remains false. Four checks establish
file presence, three establish text substrings and one runs the existing
build. There are **zero linked browser assertions**. The model classified
share-page rendering and a functioning ZIP export as `artifact` requirements,
then linked only file-existence or substring checks. Consequently even 5/6 is
coverage of the model's weakened contract, not proof of five correct features.
The remaining rendering requirement has no linked checks. The owner made 55
successful reads, two failed reads, 11 listings and 12 history recalls; its
review gate also demanded that both generated dev-server logs be read as
current changed files. This is evidence of an overly broad review surface,
not proof that all these reads were necessary source review.

The artifact still contains concrete source defects independently of backend
availability. `exportZip` requests `/api/documents/${doc.id}/url`, but no such
route exists; failed requests and exceptions are silently skipped, so the ZIP
can contain only `obsah-spisu.txt`. The upload route creates a **public**
`documents` bucket although the existing migration declares a **private**
`stavspis` bucket. That changes storage/access behavior; a passing build cannot
validate it. Unlike the baseline, actual uploaded bytes are no longer stored
as base64 in a user note, and the cross-project item check is present. These
improvements do not eliminate the remaining defects. No independent generated
code was executed by the observer, and positive storage/ZIP behavior was not
claimed from static inspection.

The user separately confirmed that no Supabase project exists yet; this new
information was not injected into the frozen trial. Missing backend setup is
a real external blocker for positive authenticated database/upload checks.
It does **not** explain an undefined function, a nonexistent download route,
silent document omission, or the choice of a public bucket. HTTP 200 for a
Next page and matching HTML text also do not prove an invalid-token response
from a working database. These limitations must remain separate from both the
memory repair and model implementation quality.

The process-ownership failure arose while starting the development server.
Two `Start-Process` attempts were correctly removed with their command's
Windows Job. The third worker then registered **`\\stavspis-dev-server`** using
`Register-ScheduledTask -Force` and started it outside that owned command
lifetime. Its exact action was `cmd.exe /c npm run dev -- -p 3000`, with cwd and
both log paths in the isolated test workspace. It had no timed trigger, but
remained registered and running after the worker returned. The actual server
ancestry was **54064 → 70920 → 79224 → 13348 → 53076**; the task launch began at
13:04:09 UTC. This was not an authorized persistent-service mechanism for the
isolated trial. The observer reported it without changing the run; the parent
then explicitly stopped only the test root and removed the verified task and
its specific owned process tree. The record therefore says
`intervened_failure_not_autonomous_completion`, even though the application
stores the generic terminal message `Stopped by the user.`

The Stop request also exposed a diagnostic-driver error: this API requires a
POST with **no request body**; `{}` was rejected with HTTP 415. An authenticated
request through the existing isolated Electron renderer, with no body, was
accepted. The original driver and its evidence are preserved; correcting the
diagnostic cleanup call is separate from the frozen runtime result.

After graceful isolated-app close, all four new runs were terminal, no tracked
operation remained unsettled, recorded app-process survivors and cleanup
errors were empty, and renderer errors were zero. Original project, snapshot,
source executable and bot configuration were unchanged. **The separate OS
cleanup record at 13:11:57.509 UTC is essential**: it confirms
`taskRemains:false`, no owned server PIDs and no port-3000 listener. The driver's
ordinary child-PID check alone did not own this scheduled task. Its
`proof.passed:true` remains a lifecycle-only diagnostic result with explicit
`taskCorrectness: Not established by this driver`; it cannot override the
intervention or certify autonomous resource cleanup. The installed Relay and
externally loaded model were not terminated.

Next evidence-backed work is a managed, stoppable project-server mechanism
within the harness's owned lifecycle, clearer task/verification guidance and
review scope, and a fresh isolated test after those changes. The human-brief
repair should be retained. This failed/intervened run must stay available as
a regression case; no installer or release readiness follows from it.

## Actual packaged baseline — terminal at 12:09 UTC, 9 November

The latest-history reproduction on packaged build **`f3vlTQKvq9hoelhdY64OE`**
is closed. Evidence: `tests/.tmp/stavspis-packaged-latest-20261109`, including
`proof.json`, `receipt.json`, the isolated SQLite/workspace, all captured
requests and `human-goal-wire-audit.json`. The actual desktop UI sent exactly
one unchanged Continue POST. Root **`mw9739mp2t7qqx`** retained conversation
`mw7khkilou63is`, task `mw89483xk9c28i`, predecessor `mw95l01y4ob7r3` and Mia's
original local model/profile. Auto thinking, 32k context and the 16k configured
output ceiling were preserved. Recovery was recorded at 11:45:50.527 UTC,
before the first model request at 11:45:52.623 UTC; no manual coordinator pin
or injected replacement task was used.

**The task failed to finish.** Root ended **needs_review after 1,395.103 seconds
(23m15s)**, again on repeated inspection after a bounded correction, with one
unfinished plan step. This was not a request-limit or deadline termination.
The task's allowance remained unlimited. Its root performance-stat duration
is 1,393.733 seconds; the run's start/end duration above is the wall-clock
measurement. The model made **133 captured chat-completion requests**, plus
three non-inference `/apply-template` requests:

| Run | Role | Model requests | Compactions | Result |
| --- | --- | ---: | ---: | --- |
| `mw9739mp2t7qqx` | Owner | 58 | 47 | needs_review |
| `mw979hmxpkbq5z` | Implementation worker | 31 | 19 | needs_review |
| `mw97n9bn0pr9m8` | Build/browser worker | 44 | 26 | needs_review |
| Total | | 133 | 92 | Incomplete |

The implementation path did activate: the first worker completed six writes
and one edit, producing five new source files and changing two existing files;
none were deleted. Real Next builds passed, including a 97.926-second worker
build, so the previous short build timeout was not the terminal cause. The
owner nevertheless performed 80 successful file reads, three failed reads and
eight listings, repeatedly revisiting the same source after each handback.
The second worker made 24 browser calls and 13 command calls but no source
changes. It tested pages without Supabase configuration, not authenticated
CRUD, upload, access isolation or ZIP contents. It also ran development servers
and builds against the same `.next` directory, then encountered HTTP 500 from
`next start`; those recorded cache/server conflicts are not evidence that the
Relay renderer failed.

Final verification reported **5/5 individual checks passed but only 2/6 declared
requirements covered**. The four behavioral requirements remained unverified,
and the harness did not produce a false completed status. Even the covered
schema requirement used a `checklist_templates` substring assertion, which
cannot independently prove RLS correctness. `proof.passed: true` means only
that the packaged continuation diagnostic and its lifecycle assertions passed;
its explicit `taskCorrectness` is **Not established by this driver**.

The completed wire audit proves a concrete missing-input defect rather than
merely a weak model: the original 2,007-character human brief
(`mw7ki3tmrhre3w`, SHA256
`93fe4f8749ccf1260d1a82d2f04a1d4375fbe75d9c39b40281d2afaf78f87719`)
exists unchanged in both the source snapshot and copied database, but its exact
full text appeared in **0/133** model requests: **0/58 owner and 0/75 worker**
requests. This checks actual message content, including nested JSON escaping;
it does not infer retention from keywords or tool schemas. Captures lack an
explicit run ID, so the role partition uses actual coding-assignment markers;
the separate database request totals agree. Both workers instead received
the 27-character confirmation “ano, muzes pokracovat s Mia” as the purported
original request. The owner read generated specifications, but later source
reads displaced those outputs before assignment. The human did not explicitly
name these specification files; they are derived evidence, not substitute
human instructions.

Static inspection of the produced code also rejects semantic success. The
owner's first assignment allowed base64 in `documents.note` and placeholder
ZIP entries. The resulting export writes placeholder text for every document,
rather than the uploaded bytes. Upload stores base64 in `note`; supplying a
nonempty note discards the base64 altogether. The new share-token upload route
does not check that the requested checklist item belongs to the token's
project before inserting a document and changing its status. These are actual
source defects, not simply missing backend credentials. The human brief
requires functional uploads and ZIP exports; the more specific Supabase
Storage proposal came from a generated document and must retain that provenance.

Lifecycle and preservation checks passed independently of correctness: the
original 30-file project manifest, source SQLite snapshot and supplied package
executable were unchanged; bot configuration was preserved; renderer errors
were zero. After graceful isolated-app close, all three new runs were terminal,
no operation remained executing or outcome-unknown, no recorded owned process
survived, and cleanup errors were empty. A separate read-only process query
confirmed the recorded test-server PIDs 69948, 73976 and 9104 no longer existed.
The installed application and externally loaded model were not terminated.

This is the frozen baseline for the next narrow repair: preserve the original
human conversation context across task follow-ups, owner compaction and worker
assignment, without rewriting task identity or elevating generated plans into
requirements. That repair is not present in this package and has no passing
full-project result yet. Retain this failed trial; do not install or publish the
candidate as the completed fix, or replace functional acceptance with its green
package/lifecycle proof. Historical investigations below remain unchanged.

## User recurrence — 9 November, 11:03–11:08 UTC

The new user export `C:/Users/istanek/Downloads/run1.json` records run
**`mw95l01y4ob7r3`**, conversation `mw7khkilou63is`, task `mw89483xk9c28i`,
attempt 4, with the same predecessor `mw8d0ajlz8zrm0`. It ended
**needs_review after 281.359 seconds**, with 21 model requests, 18 compactions,
15 directory listings and 38 source reads. There were no implementation writes,
no worker dispatch, no saved acceptance contract and no model-invoked commands.
The configured task request allowance was unlimited; its recorded 116 cumulative
requests did not terminate the attempt. Retries and output cutoffs were zero.

The automatic initial `verify_task` reported two failed checks: unspecified
historical command output scope, and the existing Next build timing out after
60.784 seconds during type checking. The build's Windows Job was proven empty
and its operation settled. The terminal cause was repeated inspection with five
unfinished plan steps, not an unresolved process or a reached request allowance.
Neither project specification was read in this attempt. The exported last
assistant text contains raw `<tool_call>` markup rather than a useful summary.

The active installed desktop process was independently identified as **PID 53388,
packaged BUILD_ID `MKpkdCh3EFyDQm_Ev5RFr`**, started at **09:10 UTC**. The tested
candidate `Xq1BhAnFAFi7oeK0lXZBw` was built later, at **10:27 UTC**. Thus this
reported attempt did **not** execute the candidate whose isolated test is below.
The receipt corroborates the runtime distinction: its first verification ran a
direct-owner project build. In the candidate trial the first verification said
`No worker handoff yet; only structured acceptance and artifact checks are
available`, proving the recovery had already pinned coding-coordinator mode.

This is a delivery/activation gap as well as a reproduced old-runtime failure;
it is not evidence that missing Supabase configuration stopped this new attempt.
It never reached that functional check. It also does not establish how the
candidate will behave with the latest saved history. Do not blame the user or
describe the recurrence as a passing candidate test. The previous isolated UI
launcher check proved a fresh profile window opened, not that a candidate
replaced an already-running installed instance using the ordinary profile.

Required delivery validation now includes an older same-profile instance already
running, explicit proof of the executable and BUILD_ID handling the request,
and a real packaged x64 continuation from the latest task snapshot. Preserve
the user's profile, original project and loaded model: run the packaged trial
against independent copies with a separate profile, and keep the external local
model outside test-process ownership. Retain the original prompt, bot permissions,
Auto reasoning and task lineage; assert the recovery event occurs before the
first model request. Validate actual mutations, handbacks, final evidence and
resource cleanup separately from package startup. A small packaged smoke test
or a launcher's zero exit code cannot replace this reproduction.

## Subsequent bounded-context candidate

An explicit Continue after recorded inspection stagnation can now reuse the
existing serial coding-worker path for the same bot. It requires an unfinished
multi-step plan, recorded source mutations and a real project check plan.
The original task, shared usage, selected connection/model, bot permissions and
criteria are preserved. No new team member or independent reviewer is implied.
New tasks, unrelated failures, protected/read-only bots, scheduled work, child
runs and incompatible frozen contracts retain their existing path. No additional
planner, replacement task state or thinking override was added.

The preliminary bounded-worker diagnostic in
`tests/.tmp/stavspis-bounded-20261109` is **not a passing acceptance test**.
Worker `mw91b6rtybxn8b` made two edits after nine reads and the real Next build
reported compilation, type checking and page generation success. The command's
Windows Job reported empty. However, the diagnostic supplied an invalid
`file_contains` field (`value` instead of `expected`), so `verify_task` threw.
The local model then became unavailable; the child ended failed after 140.058s
and the parent rejected the unresolved verification operation. Do not infer
that the proven-terminated build process killed the model, or label this a
successful end-to-end handback. Original project unchanged. The user reloaded
Qwen before the following full trial.

Frozen candidate `19livaeFPx9uShWflIdHt` in
`.release/relay-continuation-bounded-20261109` passed 170 regressions,
TypeScript, check-JS, changed-file lint, production build and bundle. It excludes
the withdrawn work-scope layer. Actual original-chat continuation is being
measured in `tests/.tmp/stavspis-live-bounded-20261109`, run
`mw91u45ahnxo0i`: original profile tool catalog, unchanged Continue request,
local Qwen Auto, 32k context, copied workspace without credentials. Activation
is recorded as `coding_continuation_recovered`, with the original Mia identity
and selected model.

That first full candidate trial ended at its 1200-second diagnostic deadline:
**1200.585s**, `budget_exhausted`, not a completion. Parent 13 requests/9
compactions; worker `mw921ouwfd1uzx` 49 requests/32 compactions, total 62/41.
The worker completed six writes/seven edits affecting six source files and
iterated on real TypeScript build errors. It had not handed back a verified
result. The assigned first batch was still too broad (checklist, sharing,
upload and export together); do not present it as proven narrow decomposition.
No new operation remained executing/unknown, no files were deleted, both
specifications and the original project were unchanged, zero renderer errors;
isolated app closed and the loaded model remained healthy. Evidence including
per-run totals is in `team-summary.json` beside the raw SQLite/messages.

One follow-up trial uses the **same frozen candidate, original input, model and
Auto setting**, changing only the diagnostic time allowance from 1200 to 3600
seconds (not a promise that the trial lasts an hour). Evidence:
`tests/.tmp/stavspis-live-bounded-long-20261109`, parent `mw92lwd7w1ygrl`.
Driver `.release/live-stavspis-continuation-long.mjs`, SHA256
`48b41b29285a87084a9cf4d2e62fbd8f4dc385de7b9ae2dcef574f78a12ade32`;
original driver SHA256
`5b59ab41dd128772480952a0bbf6a3a3b6f3513f1c70cc686d0c0ac3d7c3e25d`.
That follow-up is now closed. Root completed in **1518.448s** (25m18s), with
24 owner requests/18 compactions and two workers (16/10 and 17/4), total
**57 requests/32 compactions**. The first worker implemented token upload and
the upload page; the second implemented share-link routes and ZIP export,
correcting two real TypeScript errors before its build passed. Both batches
handed back and the owner inspected/verified their outputs without operator
Continue, workspace release or model/settings changes. Five source files
changed; no deletions, specifications/original unchanged, no unresolved
operations and no renderer errors. The isolated app closed normally.

**This is process-health evidence, not whole-task correctness.** The root
reported 15/15 checks and 5/5 mapped requirements covered, but its checks were
14 file/content assertions and one build. Its behavioral requirement included
page rendering yet was linked only to the build. The final answer admitted
real Supabase workflows were untested and nevertheless claimed completion.
Independent actual Chrome inspection of the archived output confirmed three
pages load (HTTP 200, no JS errors) and two API routes return 503 with missing
Supabase configuration. No real database, upload or ZIP-with-documents flow
was established. Evidence: `team-summary.json`, `independent-runtime.json`,
`independent-runtime.png`. A first inspector typo (`Response.status()` on
native fetch) is retained as `independent-runtime-diagnostic1.json`; the
corrected inspector completed and both owned server jobs were proven empty.

The next unpublished repair changes existing coverage evaluation, not the
orchestration architecture: pinned build/typecheck evidence alone leaves a
behavioral requirement unverified; actual project tests or supported behavior
checks may supply evidence. Compilation-only artifact tasks remain supported.
Old green receipts cannot bypass the recalculation. This does not certify the
semantic quality of arbitrary tests or model-written requirements. Frozen
criteria remain intact and can only gain verification. Real process regression
tests compilation of an incorrect function, stale green coverage, a failing
runtime assertion and the passing repaired function. 188 related regressions,
TypeScript and lint pass; fresh production build/live validation follow.

Fresh original-input trial on build `NZjQLJqrKfpwi0H6hf_Mm` failed before
implementation: `mw93wxpkgzy96w` in
`tests/.tmp/stavspis-live-behavior-20261109`, **430.850s**, 13 requests,
10 compactions, one reasoning-only cutoff recovered. Seven rejected contract
attempts alternated between file checks for runtime requirements and
`source_read` with missing/count-as-substring expectations. No contract or
worker was created. Repetition stopped the attempt as needs_review; no file
changes, original/specifications intact, zero renderer errors, owned operations
settled. This is an intake/validation usability failure, not successful runtime
verification. GPU snapshots during this trial showed one processing slot and
roughly 24 GiB device memory; they do not establish a peak-memory bound.

Following repair clarifies the existing `checks: []`, `projectChecks: []`
declaration path for behavior without an implemented test. Such a requirement
is saved as unverified, allows implementation, and needs evidence before
completion. Source-read validation errors explain the numeric count and the
distinction from substring checks/runtime correctness. Invalid criteria remain
rejected; no silent dropping, weaker frozen criteria or new planner was added.

## Final measured continuation candidate (9 November, 10:52 UTC)

Frozen build **`Xq1BhAnFAFi7oeK0lXZBw`**, stage
`.release/relay-continuation-contract-20261109`, used the original input,
unchanged long driver, full original tool profile and real local
Qwen3.8-27B-UD-Q4_K_M with **Auto** reasoning and 32k context. The additional
20 contract regressions, production TypeScript/build and bundle passed.
No runtime, workload, prompt or model setting changed during the trial.

Evidence: `tests/.tmp/stavspis-live-contract-20261109`. Parent
`mw94crjy6pw1sx` ended **needs_review after 1,413.076 seconds (23m33s)**.
This is not an hour-long trial or a completed functional application test.
The two serial implementation batches handed back without operator Continue,
workspace release, model restart or other intervention:

| Run | Work | Seconds | Requests | Compactions |
| --- | --- | ---: | ---: | ---: |
| `mw94crjy6pw1sx` | Owner inspection, dispatch and verification | 1413.076 | 21 | 16 |
| `mw94gazjac2h0y` | Share links and document upload | 351.873 | 24 | 13 |
| `mw94pujsla200t` | ZIP export and item status validation | 577.036 | 37 | 10 |

Totals are **82 requests / 39 compactions**; parent duration includes workers.
Ten edits and five writes changed eight source files, with no deletions. The
first real Next build passed. The second batch repaired four actual compiler/
lint failures and then passed its build. Both partial worker statuses are
handbacks, not abandoned work: the parent received them and reviewed outputs.
All owned operations settled; the original project and both specification
files stayed unchanged; the Electron renderer recorded zero errors and the
isolated app closed normally. A single GPU sample at 10:52:28 UTC showed
26,142/32,607 MiB, 91% utilization and one processing 32k slot; this is not a
measured peak or an independent Spectre/UI-reload endurance test.

The final owner plan deliberately retained **one pending step: the full
interactive browser flow needs Supabase configuration**. The completion guard
kept the task incomplete. Independent headless Chrome inspection of the actual
archived Next application observed HTTP 200 for three pages, no JavaScript
exceptions, and HTTP 503/missing configuration for two API routes. The owned
server's Windows Job was proven empty after cleanup. See `team-summary.json`,
`independent-runtime.json`, `independent-runtime.png` and raw request/SQLite
records. No database/upload/authenticated export workflow was exercised.

There is still an **evidence-label limitation**: the model classified all six
requirements as artifact, including functional claims, and the tool consequently
reported 12/12 linked checks / 6/6 mapped requirements. Those checks establish
file contents and compilation only. Its first answer overstated them as verified
features while also disclosing the missing live test. The pending-plan guard
prevented a false completed task in this trial; it does not prove semantic
validation of arbitrary model-written requirements. Do not call this whole-app
acceptance, a guarantee against future stalls, or release readiness.

Decision: retain the measured same-bot continuation and owned-process repairs;
do not add another planner or automatically switch reasoning to Low. Provide
the exact tested build through `Spustit-Relay-AI-Nahled.cmd`. Do not copy the
generated test project over the user's project or replace release installers
based on this result. A genuine database flow still needs a configured test
backend; model-authored artifact coverage remains a separate quality limit.

## Withdrawn working-scope candidate

The unpublished candidate records one working scope (`step`, up to four relative
source paths, `nextAction`) inside the existing `update_plan` tool journal.
No second task database or independent summary is introduced. Scope is
model-authored intent, not authority, source freshness, progress or acceptance.
It survives compaction and explicit Continue, but cannot cross task identities.
Finishing its step clears it. Current visible source for those paths receives
priority below human requirements and immediate results; omitted or stale
bytes are not restored automatically.

For a direct owner with code artifacts and a multi-step unfinished plan, a
missing scope triggers one planning-only request per recorded plan revision.
Normal tools return on the next request. This does not reset stagnation guards
or enable completed plan labels to substitute for verified behavior.

Regression exposed a small context-budget defect: admission of optional old
source did not reserve the compacted-history envelope. That envelope is now
charged before admitting more optional source. A recall fixture was adjusted
to use similarly sized newer sources: large later modules could leave small
gaps that legitimately retained the original helper files, failing to exercise
the intended omission/recovery path. Its actual omission assertion remains.

Validation: 217 relevant regressions, TypeScript and changed-file lint passed.
The first broader test command hit the shell's 60-second timeout; its partial
log is retained and is not a passing suite. The background rerun passed all
217 in 115.768 seconds. Production build and bundle passed:
`wz5tl2kFsGDbq29QyzF9d`, `.release/relay-continuation-work-20261109`.
Source hashes: `tests/.tmp/continuation-work-sources.json`.

## Real Auto trial: not resolved

Evidence: `tests/.tmp/stavspis-live-work-20261109`, run `mw8wl20j0wuos1`.
The unchanged real-continuation driver restored the original chat, its recorded
task and an independent project/profile copy. No provider mocks or original
project edits. Local Qwen3.8-27B-UD-Q4_K_M, 32k context, Auto thinking, same
prompt and 1200-second deadline as the prior continuation comparisons.

Outcome: **needs_review**, 376.916 seconds, 21 model requests, 53 tools and
16 compactions. Tools: 38 file reads, 12 directory listings, two plan updates,
and the initial failed resume verification. **No mutation and no acceptance
contract registration**. The original files were unchanged, renderer errors
were zero, and the isolated app closed normally.

The one planning checkpoint did execute. Both saved plans contained work scope;
18 captured requests carried its context instruction. This is evidence the
mechanism reached the model, not evidence it repaired the regression. Repeated
dependency reads still occurred after their earlier results were omitted.
The model's selected next action was still a broad inspection of the CRUD UI.
The candidate cannot be called a successful continued-coding fix.

Auto's measured reasoning was 613 tokens per request (recorded aggregate),
maximum 1707, with zero output cutoffs. Local server build is b12057-cd8427d01;
its Qwen template defaults to `xhigh`. Relay Auto sends thinking enabled without
an additional thinking-token cap. High configured effort therefore does not
mean every request actually consumed thousands of reasoning tokens.

## Controlled Low comparison

The user asked whether Auto should instead have been Low. A second independent
copy uses the exact same frozen build, chat snapshot, source workspace, model,
prompt, context and deadline. The sole model-setting change is connection
reasoning `low`; the diagnostic label also records that change. Captured
requests confirm `reasoning_budget_tokens: 1024` with thinking enabled.

Driver: `.release/live-stavspis-continuation-low.mjs`, derived from
`.release/live-stavspis-continuation.mjs` by setting the isolated connection's
reasoning and updating its diagnostic label. Personal app settings and loaded
model configuration are not modified. Evidence directory:
`tests/.tmp/stavspis-live-work-low-20261109`, run `mw8wvp2ewyzzy8`.
Outcome: **needs_review**, 413.675 seconds, 29 model requests, 56 tools and
24 compactions. Tools: 43 file reads, 11 directory listings, one plan update,
and the initial failed resume verification. Again **no mutation and no
acceptance contract registration**. Original files were unchanged, renderer
errors were zero and the isolated app closed normally.

Low reduced measured reasoning per request from 613 to 429 tokens (maximum
1024), but used more requests and did not complete faster. Neither trial had
an output cutoff. This single pair does not establish a general model-quality
ranking; it does refute Low as a sufficient fix for this preserved regression.
Auto was not a user configuration mistake that caused the failure.

## Smaller-catalog diagnostic: progress, then an owned-process gap

Captured requests carry 27 tool definitions, including bot configuration,
installation and scheduling while this direct owner is doing coding work.
Repeated file reads often follow omission of the earlier source; measuring
overlapping pages did not support duplication as the main context cost.

The isolated comparison used the same frozen Auto build and inputs,
changing only Mia's existing `tools` allowlist in the copied profile. It retained
file inspection/editing, command/browser checks, acceptance registration,
history/observation recall and web documentation tools. This is a diagnostic
of catalog overhead, not an application-wide capability restriction. No
personal profile or production tool policy was changed. Wire requests carried
15 tools / 12,901 schema bytes instead of 27 tools / 23,310 bytes.

Evidence: `tests/.tmp/stavspis-live-catalog-20261109`, run `mw8xbu0p4vh3e8`.
It ended **stopped** after 1,026.722 seconds, 54 requests, 74 tools and
43 compactions. Six edits and five writes succeeded; stale-hash attempts were
recovered. A real Next build passed after compiler repairs. Eight browser
actions reached the application, but missing Supabase configuration returned
HTTP 500/503. No authenticated CRUD/RLS result is established. One output
cutoff recovered automatically. The plan ended with 6/7 steps complete; no
acceptance contract or passing final verification was recorded.

The operator denied the model's request to terminate every Node process whose
path contained `hermes`. The ordinary application approval path then stopped
the run. The record's generic "Stopped by the user" therefore means **operator
intervention**, not a natural completion or the human ending the test. The
original project was unchanged, renderer errors were zero, and the isolated
app closed. This is not an unattended success and not proof that restricting
the catalog alone repairs the regression.

The evidence exposed a concrete resource-lifecycle gap: a run could start and
poll its server, but could only stop it through whole-run cleanup or a shell
termination command. The candidate now supports `run_command` with the exact
original command, `background:true, stop:true`. It cancels only the existing
resource owned by that run, waits for termination proof, and permits an
explicit restart. It never discovers targets by process name, PID or port.
Permission and active-run checks still apply; uncertain termination remains
unresolved. Stop success is excluded from command-check evidence and receipt
command results, so it cannot become a fictitious passing build.

Real process regressions cover another run's server surviving, the original
process tree ending, idempotence, restart, revoked access, and task cancellation.
The first two suite runs exposed changed-text assertions (91/93 then 92/93);
the existing wording was restored and all four affected cases passed. Their
original failure logs are retained. TypeScript, check-JS and changed-file lint
passed.

Actual Qwen test `tests/.tmp/managed-restart-live-20261109`, run
`mw8yg2sk2bj6md`, **completed in 42.336 seconds**, 12 requests / 12 tools,
zero compactions or cutoffs. The task requested a server response of `one`,
a file change, restart, and response `two`; it did not prescribe the new stop
API. Qwen used owned stop twice without any approval intervention. Independent
HTTP observations saw both values, an unrelated server survived every check,
the server source was preserved, and the owned port closed at completion.
This ran the production harness against the real local model and real native
processes, without a provider mock. It is a targeted lifecycle check, not a
retest of the full continued project or an Electron UI check.

## Repeated continuation after the process repair

Frozen build `xfs9IW7kwYjq3cPGk0wv6` in
`.release/relay-continuation-managed-stop-20261109` passed all 93 related
regressions, production compilation and bundling. Compared with the preceding
frozen build, only four runtime files changed: backgroundCommands, tools,
codingWorkerEvidence and receipts. Original project manifests are identical.
The copied profile kept the same smaller catalog and Auto reasoning. Neither
the runtime, prompt nor model was changed during the test.

Evidence: `tests/.tmp/stavspis-live-managed-stop-20261109`, run
`mw8ynxvdg42q8g`. It ended **needs_review** after 657.914 seconds, 41 requests,
92 tools and 32 compactions. One edit and two writes succeeded. There were
72 reads of 18 distinct paths (two failed), 13 listings, two plan updates and
one read-only environment inspection. The initial verification build timed
out; no later build, browser check, or acceptance registration occurred. One
output cutoff recovered automatically. The plan still had five unfinished
steps. The final model text contained attempted tool markup, not a useful
handoff; the harness did not label that as completion. No operator intervention
was needed. Original files were preserved, renderer errors were zero, and the
isolated app closed normally.

This repeat did not reach a server restart, so it cannot confirm or refute the
process fix beyond the separate real restart test. It does refute treating the
smaller catalog and saved working scope as an established continuation fix.

The additional `TaskWork` field, required plan-only checkpoint and source
priority were therefore removed from the working code, including their tests.
Their original candidate is retained in the two immutable stages and
`.release/work-scope-candidate-20261109.patch`. The history-envelope accounting
fix and owned process lifecycle repair remain. No runtime or data migration is
required for withdrawing this unpublished experiment. Existing notes and
completion checks remain unchanged from HEAD.

Final simplified checkout: **92/92 regressions pass**, TypeScript, check-JS
and changed-file lint pass (`managed-stop-validation-20261109-final.json`).
Repeated actual Qwen/native-process test
`tests/.tmp/managed-restart-live-final-20261109`, run `mw8z5mfrt48rl7`,
completed in **36.640 seconds**, 12 requests / 12 tools. Independently observed
`one` then `two`, one owned stop before restart, no approval intervention,
unrelated server alive throughout, original server source unchanged, owned
server closed when the run ended. This is the final-source lifecycle proof.
No model test remains running; no installer, commit or remote publication was
made during this investigation. No personal app/model setting was changed.

Next diagnostic/repair should test bounded implementation using the existing
coding-worker execution path for direct coding owners, comparing one concrete
unit and then the full continuation. Avoid adding another plan-only control
layer, silently changing the user's model, or lowering global thinking as a
substitute for measured continuation recovery. Keep this failure as the
acceptance case; a short restart test is not its replacement.

## Scope limits

The original task's durable objective is an approval to continue with Mia,
while the substantive project brief is in an earlier conversation task and
project documents. This was already true in the preserved input. Do not
silently rewrite its task identity or call an inferred replacement contract
the original criteria. The isolated copy omits credentials; live Supabase CRUD
and RLS are not established by a passing build or an unloaded browser page.

Do not publish installers, replace 2.5.0 assets or claim the user's regression
is resolved based on these results. Retain the failed Auto evidence.
