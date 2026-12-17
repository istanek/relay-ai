# Coding orchestration

A coding task has two bots. The **coordinator** plans, records the task contract, hands the implementation out in
batches, reads what comes back and verifies it. The **coding worker** implements one batch at a time in a child run
of its own. Only the coordinator can finish the task.

This document covers what is specific to coding: how a request becomes a coding task, what each side may do,
dispatch, the handback and the review gate. The rules every task shares (the contract and its check ledger, the check
vocabulary, completion, verification) are explained once, in [HARNESS.md](HARNESS.md); its section 10 has the short
version of this document and a sequence diagram. The module ownership table is in
[ARCHITECTURE.md](ARCHITECTURE.md), section 5. The dated record of how the design got here is
[reports/CODING-ORCHESTRATION-HISTORY-2026-11-06.md](reports/CODING-ORCHESTRATION-HISTORY-2026-11-06.md).

In code and messages the coordinator is also called the orchestrator, the main bot or the parent.

## Selection: when a request becomes a coding task

Before the composer sends a new request it asks `POST /api/bots/suggest`. The route calls `automaticTaskRoute`
(`lib/team/taskRouting.ts`), which answers with one of three results: stay with the current bot, suggest a non-coding
specialist, or a coding pair `{ orchestratorBotId, workerBotId }`. It starts nothing and grants nothing; the user
confirms a transfer in the UI. A coding pair is confirmed whenever a bot other than the chat's own would write the code
or lead it (`needsRoutingConfirmation` in `lib/client/routingConfirmation.ts`): in the chat of the bot chosen as
worker the dialog offers that bot writing alone, which sends the request with `keepCurrentBot`, or the pair, where the
coordinator plans first and reviews. A chat that already has this team is not asked again.

**Who can be chosen.** A bot is offered as coding worker only when `automaticCodingConfig`
(`lib/team/codingRouting.ts`) accepts the pair:

- the coordinator is the bot saved in the `coding.orchestration` setting (`spark` when nothing is saved) and has
  `set_task_contract`, `read_file` and `verify_task`;
- the worker is a different bot with `read_file`, `verify_task` and at least one of `write_file`, `edit_file`,
  `run_command`;
- the worker is a teammate of the coordinator, and both are the current bot or its teammates;
- neither is a computer-access bot, and each may read the chat if it holds connected Google content.

The same checks run again when the chat is created and when the message is sent, so a judgment made before a
permission changed is not used after it. Routing keeps each bot's own model, connection, tools and persona.

**Decided without a judgment.** The request stays with the current bot when it was cancelled, when the team cannot
be checked, while the bot shares a screen, and when the message asks to read the current Chrome page. A chat that
already has a coding team keeps it (`existingTeam`). Any other chat that already contains a user message stays as it
is, unless its bot is the coordinator: the coordinator may add a worker to its own chat. An empty message, one over
3,000 characters, or a routing state that still exceeds `MAX_STATE_BYTES` (8,000 bytes) after its optional excerpts
were shortened also stays; the message and the list of candidates are never cut to fit.

**The judgment.** One choice question, `task_route`, with these options:

| Option | Meaning |
|---|---|
| `stay` | the current bot does it, or the user asked not to delegate |
| `unclear` | the message needs earlier conversation to be understood, or no described bot fits |
| `job_N` | bot N of the roster is the better fit for a task that is not application coding |
| `code_N` | the request asks to create or change software now; bot N implements, the coordinator leads and reviews |

In the coordinator's own chat only `stay`, `unclear` and `code_N` are offered. The judge sees each candidate's
name, description and role instructions (masked, shortened to fit), up to four recent messages, and the request.

- **Jev**, when its start checks are on, answers through `judgeStart` (`lib/review/typesafe.ts`): one attempt, at
  most `START_TIMEOUT_MS` (2.5 s). The answer is used only when its probabilities are coherent, the chosen option
  reaches `MIN_PROBABILITY` (0.85) and the answer `MIN_CONFIDENCE` (0.75), and the option is not `unclear`
  (`clearChoice`, `lib/review/jevDecisionPolicy.ts`). Anything less keeps the current bot and says why. An uncertain
  Jev answer is final; no second judge is asked.
- **The chat's own model**, when Jev returns no answer (switched off, no key, a failure, a timeout):
  `currentModelRoute` (`lib/team/currentModelRouting.ts`) asks it for one JSON object `{"choice", "clear"}`, without
  tools and with at most two HTTP requests. `clear: false`, `unclear` or any other shape keeps the current bot.

The whole decision has `TASK_ROUTING_TIMEOUT_MS` (25 s), an allowance of the models' own time
([ARCHITECTURE.md](ARCHITECTURE.md), section 8). A model its router lists as sleeping, unloaded or loading answers
only after it has loaded, so its decision has the first-byte allowance instead (`routingAllowance`, 180 s by
default); with 25 s such a chat always kept its bot while a chat whose model was awake got its team. The thresholds are product policy, not measured accuracy.
After the answer the candidates are computed again; if the team or its permissions changed meanwhile, the request
stays. Each decision is logged as `routing.task_decision` (choice, probability, confidence, timings, no prompt text)
and stored for measurement ([JEV-OUTCOME-MEASUREMENT.md](JEV-OUTCOME-MEASUREMENT.md)).

**Applying the route.**

- A new coding chat is created by `POST /api/conversations` with `codingTask: true`, `codingMode: "automatic"` and
  `codingWorkerBotId`. `bindCodingRoute` records a `coding_routes` row: the bots and where the request came from. No
  earlier message, file or attachment is copied. In the coordinator's own chat, `POST /api/chat` with
  `codingWorkerBotId` binds the team to that chat instead.
- `POST /api/chat` checks the route again (`assertCodingConversation`). The first coding run pins the team for the
  task (`prepareCodingConfig`, `pinCodingConfig` in `lib/team/codingOrchestrationState.ts`): the coordinator, the
  worker's whole profile, its connection and model, and a hash of that connection, stored in `coding_tasks`.
- In a chat with a team, a later message that does not set `codingTask` itself starts a coding run only when it
  asks for a change (`codingFollowUpAction` in `lib/team/codingRequest.ts`, a local pattern without a model call).
  A sentence has to ask for the work: "Add a dark mode", "Can you fix the header?". A question that is not such a
  request, a request to explain, and a word that only names a thing or is denied ("the fix failed", "don't change
  anything") leave the message an ordinary request to the coordinator. `keepCurrentBot: true` opts out.
- Continue resumes the task in the mode it has: a coding task keeps its pinned team, repair policy and used budget,
  and an ordinary task does not become a coding task. One exception: when the previous run stopped because the bot
  kept inspecting without progress, has an unfinished plan and has edited a real software project,
  `recoverStalledCodingContinuation` makes that bot coordinator and worker of its own task, so the remaining work
  runs in fresh worker batches.

Older clients are still served: `checkCoding: true` asks only whether the request is an implementation request for
the saved team (`automaticCodingRoute` in `lib/team/codingIntent.ts`, thresholds `CODING_INTENT_PROBABILITY` 0.85
and `CODING_INTENT_CONFIDENCE` 0.75), and `GET`/`POST /api/coding-orchestration` reads and saves the team setting.

## The coordinator and the worker

| | Coordinator | Coding worker |
|---|---|---|
| Run | the task's root run, in the user's chat | a child run in its own chat, role `implementation` (`asCodingWorker`) |
| Tools | its profile's tools without `write_file`, `edit_file`, `run_command`, `mcp_call`, `ensure_runtime`, `install_skill`, `install_mcp_server` and `handoff_to_bot`; plus `dispatch_coding_worker` | of its profile's tools, only those a coding worker may call: `list_files`, `read_file`, `view_image`, `search_files`, `obs_recall`, `read_skill`, `history_recall`, `update_plan`, `write_file`, `edit_file`, `run_command`, `browser`, `verify_task` |
| Contract | records it and revises its checks; cannot write `command` checks | works under a copy; cannot change it |
| `verify_task` | allowed once the review gate is satisfied; its result decides completion | ends the worker's batch |
| End of run | `completed` only through the completion decision | hands back to the coordinator; never completes the task |

Both tool sets are enforced twice: the catalog offered to the model (`availableTools` in `lib/tools/tools.ts`) and
the execution of a call (`executeTool`), which refuses with a sentence that says what the role may do. The rules are
`codingCoordinatorToolAllowed` (`lib/team/codingCapabilities.ts`) and `workerToolAllowed` (`lib/team/workerPolicy.ts`);
each reads the tool's entry in `lib/tools/toolRegistry.ts` (`coordinator`, and `workers` including `implementation`).

The coordinator runs no shell, so its contract may not hold a `command` check: the contract tools are offered to it
without that kind, `codingContractRequirement` refuses to dispatch while an active command check exists, and
`prepareVerificationPlan` (`lib/review/verification.ts`) refuses to verify such a contract. A behavior is proven by
a browser check that uses the page or by a project test ([HARNESS.md](HARNESS.md), section 4;
[CODING-VERIFICATION.md](CODING-VERIFICATION.md)).

The worker has no contract tool, and `recordTaskContract` (`lib/team/taskCoordinator.ts`) accepts a contract only from
the task's root run, in the task's chat, when the bot acting there owns the task: the coordinator records it even
when the chat belongs to the bot the user addressed ([HARNESS.md](HARNESS.md), section 3). Checks that turn out to be
wrong are reported in the handback; the coordinator replaces them with `revise_checks`.

The coordinator may still delegate (`delegate_tasks`): consultants read and advise, specialists write the files
assigned to them. In a coding task a code file is never a specialist's output; it goes to the coding worker
(`isCodeArtifact`, `lib/team/delegation.ts`).

The standing instructions each role receives are `codingInstruction` and `codingIntakeInstruction` (coordinator)
and `workerInstruction` (worker). They are prompt text: changing them is a behavior change.

## Dispatch and batches

`dispatch_coding_worker({ title, prompt })` runs `dispatchCodingWorker` (`lib/team/codingOrchestration.ts`). The title
is at most 100 characters and the prompt at most 12,000. No worker starts unless all of this holds:

- the caller is the coordinator of a running coding task;
- a contract is saved and has no active command check;
- the saved verification does not record a checker that could not start (`invalidCheckerReason`, see
  [CODING-VERIFICATION.md](CODING-VERIFICATION.md));
- no other worker of the task is running: there is one writer at a time;
- at least five shared model requests remain;
- the pinned worker profile and connection are unchanged; a changed worker is refused, never silently replaced;
- the worker's local model is not loading, and both bots still have access to connected Google content in the chat;
- the coordinator's own background processes have stopped and its workspace writer lease is released.

A task routed automatically has `repairPolicy: "budget"`: the coordinator decides after each handback whether
another batch is needed, limited only by the shared request and time budget. A task started with a saved team has
a fixed limit of one batch plus `maxRepairs` (0 to 2) repairs, counted over the whole task; Continue does not reset
it. A batch whose model never answered did no work and is not counted (`repairAttempts`). Across consecutive settled
work batches under the same contract (`codingDeadEndState`, `lib/harness/codingDeadEnd.ts`), failing on the exact same
set of checks twice attaches a warning to the handback, and three times stops further worker dispatches until the
coordinator revises the checks (`revise_checks`) or new user guidance arrives. A batch counts by the coordinator's
verification of it when there is one, else by the worker's own. The coordinator's result is saved for the latest
batch that did work at the moment `verify_task` saves it, with the digest of the contract it ran under
(`recordCoordinatorVerification`, `lib/review/codingVerification.ts`): its saved verification is cleared at every
dispatch and handback, and a later verification of the same batch replaces the earlier one.

When the latest batches failed only because the worker's model did not answer (`workerModelUnavailable`: HTTP 429
or 5xx, a failed connection, no output), dispatch waits before it starts the next one: 30 seconds, doubling, at most
five minutes, counted from the end of the last batch (`workerModelWait`). After `MAX_UNAVAILABLE_BATCHES` (6) such
batches in a row, while a wait is still due, it refuses and tells the coordinator to report the model as the blocker.

Dispatch then does the following in one transaction: it marks the task as started (`markTaskAction`; from here the
requirements are fixed), creates the worker's chat and child run, records the worker in `coding_workers`, copies the
contract into the worker's chat, writes the assignment as the worker's first message, and clears the coordinator's
saved verification.

**The assignment** (`codingAssignment`, `lib/team/codingAssignment.ts`) carries, in this order: the human
conversation's instructions verbatim; the user's latest instruction for this attempt; the coordinator's prompt,
labelled as an assigned batch and a proposed diagnosis, not as verified fact; and, for a repair, the previous
worker's last failed command and failed checks. Text over its limit (6,000, 4,000 and 4,000 characters) is stored in
the worker's chat and named with an `obs_recall` handle, so the worker can read the original in full.

**Budget.** Worker and coordinator share the task's request ledger (`lib/team/taskCoordinator.ts`). Dispatch reserves
requests for the coordinator's review and final answer: a third of what remains, at least 3 and at most 24
(`codingParentReviewReserve`). The worker may use the rest minus one. A task without a request limit has no such cap.
There is no coding-specific round or time limit: a worker's run has the limits configured for any run, and it is
cancelled when the coordinator's run stops.

**A batch ends** in one of these ways. Its last answer, given without tools, is the handback: changed paths, actual
results, what remains.

- The worker answers without a tool call. If verification is due, the harness runs it. A worker is never sent back
  to repair: a failed or incomplete result ends its run as a handback (`Worker handback: ...`).
- The worker runs `verify_task` itself (`closeVerifiedWorkerBatch`, `lib/agent/runLoopCompletion.ts`). A passing
  result (or a coverage-only gap, where all active checks passed and only the owner can add checks) closes the batch.
  When checks fail, the worker keeps its tools to fix in-batch defects and verify again, or answers in prose to hand
  out-of-batch or wrong-check failures back to the coordinator.
- The worker's `verify_task` fails the very same checks twice in a row (`BATCH_REPEATED_FAILURE_LIMIT`, counted by
  `failureStreak` in `lib/harness/codingDeadEnd.ts`). Its repair changed nothing about what fails, so the batch
  closes and the coordinator decides: another batch, or a corrected check. A different set of failed checks starts
  the count again. Without this bound a worker whose check could not pass ran `verify_task` 64 times in one batch
  (review 2026-11-24).
- The worker has used `CODING_WORKER_BATCH_TURNS` (64) rounds (`lib/team/workerPolicy.ts`). This is a scheduling
  slice, not a budget: `checkpointCodingWorker` checks between rounds, so no tool is interrupted, and returns
  control with the partial result.
- A limit is reached. The worker keeps one request for its closing answer.

While the worker runs, the coordinator's run waits inside the tool call. A worker's own status (`completed`,
`needs_review`, `failed`) describes its batch only.

## Workflow and evidence

1. The coordinator inspects the workspace and records the contract (`set_task_contract`): the requirements and
   the checks that can be said before the work exists (output files, sources, project checks). The browser checks
   of a page that is already in the workspace can be written now, after reading it.
2. It dispatches a batch: one behavior, or a few directly related modules.
3. The worker implements, tests with its own tools and hands back.
4. The coordinator reads the source the handback names, views the images it names and looks at the recorded
   evidence. It writes the browser checks of a page the worker created (`revise_checks`), with the selectors that
   are in it. Why they are not written first is in [HARNESS.md](HARNESS.md), section 10, "When the checks are
   written".
5. `verify_task` runs the contract's active checks, the harness's own artifact checks and the project checks pinned
   at the handback ([CODING-VERIFICATION.md](CODING-VERIFICATION.md)).
6. The coordinator dispatches the next batch or a repair with concrete findings, or gives the final answer.

The result of `dispatch_coding_worker` is the handback. It contains:

| Field | Content |
|---|---|
| `status`, `workerError` | how the worker's run ended |
| `answer`, `truncated` | the worker's last answer, first 4,000 characters |
| `artifacts`, `evidenceError` | path, SHA-256 and size of every deliverable, or why they could not be listed |
| `sourceToRead`, `imagesToView` | what the review gate needs before `verify_task` (next section) |
| `workerEvidence.commands` | the last command and up to two last failures: exit code, tail of stdout, head of stderr |
| `workerEvidence.browser` | up to three early failures and the last five browser observations, as excerpts |
| `workerEvidence.verification` | the worker's own `verify_task`: up to 12 results, and whether it is still current |
| `remainingRequests` or `remainingRepairs` | what is left for further batches |
| `requiredNext` | the next step in words |

`workerEvidence` (`lib/team/codingWorkerEvidence.ts`) quotes recorded tool results. It is not a verdict: the worker's
answer, its command results and its own `verify_task` cannot satisfy the gate or complete the task. When the
worker's model did not answer, `requiredNext` says to dispatch the same batch again.

Files a command or an MCP call produces are declared with `outputs`; the rule belongs to verification in general
and is described in [HARNESS.md](HARNESS.md), section 9.

## The review gate

After a worker has returned, the coordinator must itself have been shown the current source of the deliverables
before it may verify them. `codingReviewState` (`lib/team/codingOrchestration.ts`) answers where the task stands with
one of five phases (`CodingPhase` in `lib/harness/completion.ts`), in this order:

| Phase | Condition | What the coordinator is told to do |
|---|---|---|
| `worker` | no worker has run | record the contract if it is missing, then dispatch |
| `blocked` | the worker is still running, one of its local operations has not settled, or the deliverables cannot be listed or read | what the reason names |
| `read` | source the coordinator has not read, or images it has not viewed | read and view them, then run `verify_task` |
| `implementation` | everything that exists is read, but required outputs do not exist yet | verify the partial work, then dispatch the next batch |
| `verification` | everything is read; no current verification from after the worker ended | run `verify_task` |

The gate is applied in three places:

- **`verify_task` by the coordinator** (`executeTool`). Once a worker has returned, the call is refused with
  `Coding review incomplete: ...` while the phase is `read` or `blocked`. The refusal comes before the check plan is
  prepared and before any approval is asked. Before the first dispatch a baseline verification is allowed; in
  `implementation` it is allowed too, so that partial results are recorded. The automatic verification of Continue
  is not gated.
- **After each tool round** (`runInspectedCodingVerification`, `lib/agent/runLoopCompletion.ts`). As soon as the
  reads satisfy the gate, the harness runs `verify_task` itself, once for a given set of inputs, so the coordinator's
  next round starts from real results.
- **The final answer.** The completion snapshot carries the phase, and `evaluateCompletion` answers `blocked` with
  the phase's instruction ([HARNESS.md](HARNESS.md), section 8).

**What must be read** is one answer, `reviewNeeds`, whoever asks. It starts from the task's deliverables
(`artifactPaths` in `lib/review/artifactVerification.ts`, the same list verification checks).

- A deliverable that does not exist yet is unfinished work, not unread source.
- An image (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) must have been viewed with `view_image` by the coordinator,
  at its current hash, with the pixels attached to that result.
- A file `read_file` cannot show (binary, not valid UTF-8, or over its size limit) is not required; its hash and
  its checks cover it.
- For a text file, `reviewScope` decides the lines (`changedLines`):
  - the whole file when it has at most `SMALL_ARTIFACT_LINES` (300) lines;
  - nothing when its current content is a version the coordinator knows;
  - otherwise the lines changed since such a version, with `REVIEW_MARGIN` (30) lines on either side. The changes
    are the recorded edits of the coordinator's run and of every worker of the task, followed hash by hash from the
    current file back to the known version. An edit that failed is skipped: it is no link in that chain. A step that
    is missing (a change by a command, a snapshot that was not kept, hashes that do not join) means the whole file.
- The coordinator knows a version when its reads covered every line of it before the worker started, when it wrote
  the version whole, when it edited the version from one it knew, or when it reviewed the version the way this gate
  asks: its reads covered every line in which that version differed from one it knew. The rules build on each
  other, so a task with several repairs is read one repair at a time, not from the last version read whole after
  each. A version read only in part is not known.
- A read counts when it is a completed `read_file` result in the coordinator's own chat, its hash equals the file's
  current hash and its path resolves to the deliverable. Partial reads add up by line range, and a read from before
  the worker still counts while the file has that content. So does a read or an image view from an earlier run of
  the task: after Continue nothing is read or viewed again that has not changed since. A worker's or a reviewer's
  reads are in their own chats and never count.

**The handback names it.** `handbackReview` asks `reviewNeeds` when the worker returns and puts the answer into the
handback: each entry of `sourceToRead` is the arguments of one `read_file` call (`path`, and for a part of a file
`start_line` and `max_lines`), and `imagesToView` lists the images. What the handback names is therefore exactly
what the gate accepts, and the reads can go in one round.

**Answering too early.** A final answer given while a phase is open is not accepted. `handleBlocked`
(`lib/agent/runLoopCompletion.ts`) appends the phase's reason and instruction to that answer as a note
(`TASK NOT FINISHED.`) and the run continues while the unfinished state keeps changing. When the same state has
already been pointed out `SAME_BLOCK_LIMIT` (2) times, or no round, time or request is left, the run ends as
`needs_review` with that reason. The rule is the same for every task; see [HARNESS.md](HARNESS.md), section 8.

## Approvals, Stop and persistence

- **Approvals.** A worker's actions follow the same Ask and Auto rules as any run (`approveCodingAction`,
  `lib/tools/toolApprovals.ts`). Its request is shown in the coordinator's chat with `parentRunId`
  (`pendingApprovals`) and is answered against the worker's run. While it waits, the worker's time limit is paused
  and the coordinator's run rests. Declining an action stops the worker, and `dispatchCodingWorker` then stops the
  coordinator, so a repair cannot go around a denied action.
- **Stop.** Stopping the coordinator aborts the worker.
- **What the user sees.** Only the worker's code previews and browser view join the coordinator's stream. The
  worker's answers are read through `GET /api/runs/[id]/workers` as public prose only: no reasoning, tool arguments
  or tool results (`lib/team/workerResponsePresentation.ts`). Its whole transcript stays in its own chat.
- **Receipts.** The coordinator's receipt lists its own changes and, in `codingWorkers`, the workers this run
  dispatched with their recorded change counts (`buildReceipt`, `lib/storage/receipts.ts`). A missing or unreadable
  worker receipt gives an unknown count, not zero.
- **Tables.** `coding_routes` (the team of a routed chat), `coding_tasks` (the pinned team of a task),
  `coding_workers` (worker run, task, dispatching run, ordinal), `coding_worker_budgets` (the reserve of each
  dispatch), `coding_verification_plans` (the project checks pinned at each handback) and
  `coding_batch_verifications` (what the coordinator's `verify_task` found for each batch: the contract digest,
  whether it passed and which checks failed).
- **After a crash.** A run whose process died is marked `interrupted` when the database is next opened
  (`recoverInterruptedRuns`, `lib/storage/db.ts`). A worker is started only by `dispatch_coding_worker`, so nothing
  restarts one by itself; Continue resumes the task with its pinned team and the budget it has left.

## Jev and coding

Jev, the optional external reviewer ([JEV-EVIDENCE-WORKFLOW.md](JEV-EVIDENCE-WORKFLOW.md)), reviews neither the plan
nor the final answer of a coding run. `codingReviewApplicability` (`lib/review/reviewApplicability.ts`) decides this
from the stored task: a coordinator's run, a coding worker's run, or a teammate's source review that the contract of
a coding task asked for. A bot's name, a keyword or a claim in the prompt never does. Such a run's receipt carries
`jevReview: { applicability: "not_applicable", reason: "coding_orchestration" }`, shown as **Jev: Not applicable**.
That is not a pass: failed checks, missing reads and unfinished work keep their own outcomes. Routing at the start
of a task still uses Jev as described under Selection.

## What this does not establish

A passing verification proves the recorded checks against the recorded files. It does not prove that the checks are
sufficient or that every requirement is met in substance; that is why the coordinator reads the source, and why a
check replaced during the task, and a requirement whose kind was corrected, is shown with the result. Shell commands and project test runners run with the
user's rights and are not sandboxed, so a worker can change files the harness did not record; expected outputs
belong in the contract. A worker may edit a test file as part of its work, which is one more reason the coordinator
reads what changed.

Tests: `tests/coding-orchestration.test.mjs` runs the coordinator, worker and review cycle with local mock
providers and real file edits and commands; `tests/task-routing.test.mjs`, `tests/coding-routing.test.mjs`,
`tests/coding-budget.test.mjs`, `tests/coding-handback-progress.test.mjs` and `tests/coding-worker-evidence.test.mjs`
cover the parts. They measure the harness, not the quality of a model. The mock benchmark of the agent loop and
the opt-in runs against real providers are described in [AGENT-BENCHMARK.md](AGENT-BENCHMARK.md);
`scripts/live-compound-handoff.mjs` drives a real desktop run and needs `SPARK_LIVE_COMPOUND=1`.
