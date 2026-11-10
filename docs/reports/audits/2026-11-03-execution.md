# Execution architecture audit — 2026-11-03

Scope: execution, completion, continuation, budgets, cancellation, ownership, and persistence. Read-only architectural review after the narrow scroll and consultation-completion fixes. Context packing, routing, native browser semantics, UI, and task-contract design are being audited separately by the other agents. Line references refer to this working tree before any proposed redesign.

## Assessment

The runtime has valuable durable foundations, but its control policy is distributed across several overlapping mechanisms. The issue is not simply that the request limit is too low. A task can have available requests, a passing verification, and real tool progress, yet terminate because a different mechanism has a narrower definition of completion or progress. Conversely, a stream or series of superficially different observations can remain active without advancing the task.

The confirmed production examples fit this design problem:

- Exported root `mvzukv63s1dyiv` stopped before its third identical scroll, although the first two had advanced the viewport from 0 to 800 to 1600. Final stored acceptance was 7/7; the failure was a separate repetition policy, not those checks.
- The same task's second Einstein consultation returned source-review findings but was forced into an unauthorized `verify_task` call because the parent task already had registered artifacts. The first consultation, before those artifacts existed, did not encounter that gate.
- In the current real-provider test, parent reported consultation `mvzvaj1yq35pjs` ending `budget_exhausted` at eight rounds while its root `mvzva4d0krxuaw` continued. That is direct evidence of the separate consultation ceiling; it is not an assumption about a future workload. This observation does not establish the final outcome of the still-running root.

The narrow fixes address the first two cases. They do not establish that the architecture supports arbitrary multi-hour tasks reliably.

## Preserve these foundations

1. **Durable Stop intent and terminal compare-and-set.** `lib/runLifecycle.ts:9` records cancellation for the active descendant family in one transaction. `assertRunMayAct` checks committed cancellation before new effects. `lib/db.ts:898` chooses the terminal state transactionally; a late success cannot overwrite a previously committed Stop. These are necessary invariants, not redundant guards.
2. **One active run per conversation.** The unique partial index at `lib/db.ts:411`, combined with explicit ownership, prevents concurrent run admission even across processes. `lib/processOwner.ts:73` distinguishes process birth/instance instead of treating reused PIDs as live owners.
3. **Atomic shared request accounting.** `lib/taskCoordinator.ts:148` reserves each HTTP request before dispatch. `lib/taskUsageContext.ts:28` includes compatibility retries. Continue does not silently reset a durable task's usage. Preserve this accounting even when the user selects unlimited.
4. **Operation intent and uncertainty are separate from tool prose.** `lib/toolOperations.ts:220` records action intent before side effects and preserves genuinely uncertain outcomes. The explicit distinction between remote uncertainty and locally settled image execution is useful. Do not replace it with a blanket unlock timer.
5. **Queued user messages are durable.** `lib/steering.ts:64` commits delivery and consumption together. Stop retains undispatched messages, rather than dropping them or automatically resuming the cancelled task.
6. **Partial model calls are not executed.** `lib/provider.ts:332` bounds tool fragments; `lib/runLoopTurn.ts:27` rejects interrupted calls and continues from completed actions. Keep the no-partial-action invariant.

## Findings and simplifications

### E1 — P1: Two progress engines disagree about successful action progress

Evidence: `lib/runLoopDispatch.ts:53`, `lib/runProgress.ts:12`, `lib/runProgress.ts:211`, `lib/runProgress.ts:262`, `lib/llm.ts:646`.

`isRepeatedActionLoop` refuses the third identical function/argument batch before observing the result. `RunProgress` independently measures result novelty and stops after seven stale steps. The first engine treats identical arguments as no progress; the second tries to infer progress from result values. Successful repeated scrolls contradicted the first engine. Repeated clicks/keypresses can have the same legitimate semantics: incrementing quantity three times, advancing pagination, or moving within a canvas can repeatedly use exactly the same arguments. Scroll now has a narrow exemption, but the underlying two-engine conflict remains.

The fallback novelty calculation hashes the complete result after removing only `ms`, `checkedAt`, and `elapsedMs`. Browser results can carry new attachment IDs, ref identities, and other transport metadata even when the useful state is unchanged. Such metadata can reset the measured stall counter. Raw argument spelling/formatting can likewise change the exact-batch signature without changing intent.

**Consolidate:** replace the general pre-execution identical-batch stop with one post-outcome progress policy fed by tool-owned semantic observations: artifact version, source coverage, viewport/DOM change, command output cursor, and explicit no-op/failed/pending outcomes. Keep uncertain-action replay protection in the durable operation ledger; that is a different responsibility and must remain before execution. A repeated click with changed quantity is progress; a click refused by the same occlusion is not. Do not continue adding one exemption for every browser action.

Validation needed: real page sequences with three or more valid identical clicks/keys, boundary no-op loops, and changing snapshot/ref IDs with unchanged page state. The current scroll regression tests cover movement and metadata churn, but are not a substitute for this broader native interaction validation.

### E2 — P1, narrow symptom fixed: Completion ownership is inferred from shared artifacts instead of an explicit run role

Evidence: `lib/artifactVerification.ts:24`, `lib/runLoopCompletion.ts:127`, `lib/runLoopCompletion.ts:187`, `lib/runLoopCompletion.ts:277`, `lib/workerPolicy.ts:8`.

Artifact lookup includes every output registered to the shared task. Completion previously interpreted the presence of those outputs as this attempt's duty to execute acceptance checks. A read-only consultation could therefore inherit an executable completion obligation despite having no permission to perform it. The applied fix skips executable completion/resume verification only for `isWorker() && !isCodingWorker()`. It preserves parent/coding-worker checks and optional answer review. A regression uses a real parent/child task relation and an invalid parent JSON artifact: the child completes its findings; the parent's verification still fails.

The broader cause remains: role, permissions, completion obligation, and shared visibility are represented in different places. Ordinary dispatched `verify_task`, automatic final-answer verification, and resume verification also have separate recording/recovery paths.

**Consolidate:** persist an explicit execution role with the run (owner, implementation worker, read-only consultation). Derive its allowed capabilities and its completion obligation from one role contract. Use one verification-execution/recording function for explicit and automatic checks; callers provide a reason, not a separate implementation. A consultation can complete delivery of findings without declaring the parent's task complete. Visibility of an artifact must never itself create an execution obligation.

### E3 — P1 for the requested unlimited workflow, narrow consultation caps now removed: Several independent ceilings coexist

Evidence: `lib/harnessSettings.ts:13`, `lib/runBudget.ts:11`, `lib/delegation.ts:54`, `lib/delegation.ts:83`, `lib/delegation.ts:101`, `lib/codingOrchestration.ts:70`, `lib/taskCoordinator.ts:99`.

The hierarchy observed at the start of this audit included:

| Policy | Behavior at audit start, before the consultation-limit fix |
| --- | --- |
| Shared requests | Default 160; 0 means unlimited; consumed across attempts and auxiliary/provider requests |
| Attempt rounds | Auto derives from shared allowance; explicit setting can cap at 100 |
| Run duration | Default 900 s; 0 means unlimited; finite setting capped at 7200 s |
| Read-only consultation | Always at most 8 tool rounds and 300 s, even if the root is unlimited |
| Consultation admission | Up to 3 per batch; the six-run admission check counts all already delegated runs in the parent attempt, including coding workers |
| Coding worker | Inherits unlimited time when configured; finite parent review reserve applies |
| Recovery counters | Additional stream, output, review-reminder, and context-recovery caps |

The eight-round consultation termination is now reproduced with the actual provider. A reviewer reading several source files can exhaust it before producing a useful synthesis. The user-facing “unlimited” preference does not mean the same thing across worker types.

**Follow-up correction authorized and implemented:** removed the hardcoded consultation `300` and `maxRounds: 8`; execution now derives both from the configured harness policy and shared allowance. Read-only tool permissions, repetition guards, Stop, and the batch/worker-count caps remain. With unlimited root requests/time this needs no new limit and no schema change. A new actual delegated harness regression performs ten real file reads and completes in eleven model turns, using a deterministic local provider fixture. Separate regressions preserve an explicit finite cap, Stop during an open stream, and rejection of an unchanged-evidence loop. This is not presented as a real remote-model run.

**Finite-budget consolidation:** move child capacity allocation into one generic durable child reservation. Coding children currently preserve 3–24 parent review requests; consultations only benefit from the ordinary closing-slot preservation. Parallel consultations must share one atomic pool and leave enough owner capacity to integrate their findings. Do not allocate each child an independent copy of the remaining budget. Display all effective subtask limits before dispatch rather than introducing more implicit constants.

### E4 — P1 reliability gap: Unlimited runs have no application-owned semantic-idle policy for model streams

Evidence: `lib/runs.ts:35`, `lib/runs.ts:45`, `lib/taskUsageContext.ts:37`, `lib/provider.ts:290`, `lib/sse.ts:28`, `lib/runHealth.ts:69`, `lib/networkReset.ts:31`.

With run time set to zero, there is no run timer. Streaming reads wait for data/EOF or the run's AbortSignal. Health reports a quiet model after five minutes but is deliberately read-only. Network wake recovery replaces the dispatcher for future requests and allows existing requests to finish. The transport may have its own low-level timeouts, so this is not a claim that every silent socket is immortal. However, regular keepalive bytes without useful model output can keep a request alive without any task progress or new request reservation.

This is consistent with the user's “looks frozen” experience as a possible failure mode; this audit did not reproduce a hung live provider and does not assert that it caused that historical incident.

**Consolidate:** make the provider-turn lifecycle own semantic activity, not a second task watchdog. Distinguish connect/prefill, meaningful output, and provider heartbeat. Use an explicit configurable idle policy that can end only the current model turn and apply safe transport recovery from the last committed tool boundary. It must not repeat completed tools or terminate healthy long computation solely because it is quiet. Keep the existing health view as a projection of this lifecycle, not another controller.

### E5 — P2: Recovery allowance is tied to total run age rather than the failing boundary

Evidence: `lib/runLoopTurn.ts:22`, `lib/runLoopTurn.ts:53`, `lib/runLoopCompletion.ts:47`, `lib/runLoopCompletion.ts:113`, `lib/runProgress.ts:19`, `lib/llm.ts:110`, `lib/llm.ts:325`.

A second unrelated dropped stream after an hour of successful work cannot use the one-per-run stream recovery. Output recovery is limited to two per run. Coding review reminders are limited to three distinct phase/child pairs. Context restoration currently grants four calls/32 KiB over the whole attempt. These are useful safeguards for a short failing interaction, but their lifetime is inconsistent with a multi-hour task containing many genuinely completed steps.

On explicit Continue, the opposite happens: in-memory progress sets, counters, and reminder maps are recreated while shared request usage and frozen criteria persist. Thus some policies span the whole task and others forget everything at an attempt boundary. Resetting all counters on every compaction would be unsafe; it would let a loop buy infinite retries.

**Consolidate:** define a bounded recovery episode attached to a recorded failing request/check and the artifact/evidence version it concerns. Successful committed progress closes that episode; repeated failure on unchanged inputs does not. Persist only the compact episode identity/outcome needed for Continue. Keep global user cost/time preferences separate. This replaces several lifetime counters, rather than layering an additional global cap over them.

### E6 — P1 for concurrent chats: A workspace writer is held for the entire run, including model and review waits

Evidence: `lib/toolOperations.ts:98`, `lib/toolOperations.ts:146`, `lib/toolOperations.ts:166`, `lib/toolOperations.ts:220`, `lib/execution.ts:109`, `lib/codingOrchestration.ts:60`.

The first tracked action acquires workspace ownership. Completing that action settles its operation but does not release the owner; ordinary release occurs at run cleanup or an explicit coding-worker transfer. A second chat waits up to 60 seconds and then receives a tool failure even if the first run is only thinking, reading, or doing a long review. A multi-hour task can therefore monopolize the entire workspace. Creating a new sibling output file does not inherently avoid the workspace-level lock.

This is a deliberate conservative policy, not a SQL race. It nevertheless conflicts with the user's expectation that independent chats can work and that a conflicting file can be versioned beside the original.

**Consolidate:** use a clear workspace strategy. Prefer isolated per-task working areas for independent coding tasks, with explicit publication of resulting files. If shared editing remains, use short operation-scoped ownership plus existing file hash/CAS checks for bounded file writes, and a wider lease only for commands whose write scope is unknown. Preserve protection for genuinely executing or locally uncertain actions. Do not unlock an unknown active process because a timer elapsed.

### E7 — P2: Cancellation after a successful tool can replace the successful observation with a cancellation error

Evidence: `lib/runLoopDispatch.ts:106`, `lib/runLoopDispatch.ts:118`, `lib/runLoopDispatch.ts:132`, `lib/runLoopDispatch.ts:142`.

The tool can return a successful result, then optional external-content review can await, then the caller checks the abort signal. If Stop arrives in that interval, the common catch replaces the payload with a stopped/error record and does not attach the successful result's images. The separate operation/artifact ledger may still truthfully record completion, but the transcript loses the concrete successful result. This makes later summaries and recovery depend on reconciling two different surfaces.

This is a confirmed control-flow possibility, not a reproduced user incident. It must not be “fixed” by letting new actions run after Stop.

**Consolidate:** commit the primary tool observation immediately when the tool settles; optional review is a separate advisory event. Record cancellation of the subsequent wait independently. Preserve “the tool completed before Stop” and “the run is stopped” simultaneously. This also simplifies the action/observation/annotation boundary and removes the need for special recovery based on overwritten transcript rows.

### E8 — P2 maintainability: Completion has multiple controllers and the progress UI is another interpretation of them

Evidence: `lib/llm.ts:434`, `lib/llm.ts:622`, `lib/runLoopCompletion.ts:127`, `lib/runLoopCompletion.ts:277`, `lib/execution.ts:67`, `lib/runActivity.ts:36`, `lib/taskSchema.ts:113`.

The loop chooses `finalReason`, `closingStatus`, and `status`; completion gates add recovery/reminder state; execution catches exceptions and chooses another terminal result; database finalization applies cancellation again. The database cancellation decision is justified, but the semantic state is too implicit. “Needs review” has represented unresolved checks, failed tool loops, and reviewer concerns, even when no reviewer is working. Recent UI wording/phase fixes reduce confusion without simplifying the controller.

**Consolidate:** one execution transition model with explicit reasons and obligations: running, waiting for tool/model/approval, blocked by a named prerequisite, completed with evidence, stopped, or failed. Keep phase (work/review) separate from lifecycle. Keep consultation delivery completion separate from root task acceptance. The loop returns one typed transition; execution handles resources; the database atomically commits it while honoring cancellation. UI and receipts project that transition, rather than inferring it from stages/prose/status combinations.

## Smaller performance concern to measure, not an asserted diagnosis

`lib/llm.ts:484` synchronously rewrites the entire accumulated content/reasoning every 250 ms; provider code also retains the accumulated strings. This is acceptable for ordinary turns but grows with long reasoning responses and parallel consultations. Combined with synchronous history and artifact scans elsewhere, it deserves measurement during a multi-hour workload. Do not attribute the user's mouse slowdown to this without process/event-loop/GPU evidence. Use the existing `lib/runtimeHealth.ts` instrumentation to measure first; consider bounded delta checkpoints only if it is a demonstrated bottleneck.

## Recommended reduction plan

1. **One tool outcome contract.** Tools report semantic effects and evidence identity; progress tracking consumes it. Remove generic identical-argument task termination after migration. Keep operation replay protection separate.
2. **One role/obligation model.** Owner, implementation worker, consultation. Generate capability exposure and completion duties from it. Share explicit/automatic verification recording.
3. **One budget allocator.** Root preferences plus explicit child allocation and one durable usage meter. Remove hardcoded consultation round/time ceilings. Recovery episodes belong to failed boundaries, not total run age.
4. **One execution transition model.** Tool settlement, cancellation, blocked prerequisites, completion, and cleanup have distinct transitions. UI and receipts become consumers.
5. **One workspace concurrency policy.** Isolate independent tasks or use scoped leases/CAS. Do not pretend a new filename bypasses a workspace-wide writer reservation.

Implement these incrementally behind the existing durable ledgers. A wholesale rewrite would throw away the strongest parts of the design and make regression attribution harder.

## Validation evidence and limits

The narrow changes preceding this audit passed **49/49 focused tests**, including parent/child artifact isolation, root and coding-worker verification, progressive repeated scrolling, boundary no-ops, malformed observations, stream recovery, Continue checks, and failing acceptance. Log: `tests/.tmp/scroll-consultation-regressions.log`. Both TypeScript and checkJS checks passed. These tests are focused harness regressions; they do not prove multi-hour operation.

The subsequent consultation-budget/autonomy/accounting group passed **24/24 tests**, including a two-process scheduler ownership test, and TypeScript passed again. The actual Electron app and configured GLM run reproduced the old eight-round consultation limit; the parent stopped that test after discovering its fresh profile lacked the intended coding-route setting and is preparing a corrected live run. A new live result must come from its own proof/receipt, not these deterministic-provider tests.

Before claiming multi-hour readiness, require real runs that include: multiple completed implementation/review cycles; at least two separated provider disconnects with successful work between; real browser interaction sequences; compaction after an earlier passing interaction; Stop during active model/tool/optional review; app restart and explicit Continue with preserved contract; and two independent chats using the intended workspace policy. Record task completion, actual artifacts and links, false loop stops, repeated verification, cancellation latency, context/recovery usage, and resource growth. A single successful repair is necessary evidence, not a reliability guarantee.
