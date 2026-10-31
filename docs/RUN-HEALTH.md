# Run health (Spectre)

Spectre provides passive diagnostics in **Run details**. Opening the
details polls the existing task endpoint every two seconds; closing them stops
polling. The compact chat header is unchanged. There are no background model
requests, notifications, automatic restarts or action retries.

## What it observes

- The main model request is waiting or emitting output, including reasoning and
  tool-only streams for OpenAI-compatible, native Ollama and Anthropic adapters.
- The current tool/review stage and final cleanup.
- The latest activity and the last new evidence observed by the existing
  measured-progress guard. Model output alone never counts as new evidence.
- Pending approval, committed Stop, current-attempt workers and terminal state.
- Worker questions awaiting their coordinator and questions without a confirmed reply.
- At least five minutes without a recorded update, four or more steps without
  new evidence, and operations with unknown outcomes.

Silence is described as **No recent update**, never proof that a run failed.
Local model loading, prompt processing and quiet commands can be slow. Approval
suppresses silence/repetition findings for the waiting run; Stop suppresses them
for the whole attempt. Working descendants explain a quiet parent. Other workers
can still have findings while one worker awaits approval. Terminal status wins
over stale activity, while unknown action outcomes remain visible for review.
An earlier attempt's workers do not become the current Continue's workers.
An approval decision starts a fresh silence interval, so a long wait for the
user does not become a warning immediately after they approve the action.

## Implementation and limits

`lib/runActivity.ts` owns per-run observers, disposed by `lib/execution.ts`.
The `run_activity` table stores one bounded snapshot per run and cascades with
run deletion. It holds timestamps, a phase, a bounded stage label and a count;
it does not copy prompts, arguments, outputs, reasoning or stage detail. Stream
and repeated stage updates are written at most once per five seconds, plus phase
transitions and measured tool results. There are no heartbeat timers. Recording
failure does not interrupt execution, and terminal rows reject late writes.

`lib/runHealth.ts` reads durable state without modifying runs or recovering
workspace locks. Findings have stable run/code IDs and disappear when their
condition clears; polling does not append duplicate alerts to task history.
The view covers the root and up to 99 of its newest descendants, explicitly
reporting reduced coverage above that limit. It does not scan global log files.
Old runs without snapshots show that activity is unavailable instead of invented
timestamps. Failed/timeout polling labels the previous report as out of date.

This is not a process-health watchdog: a frozen or stopped backend cannot answer
its own diagnostic endpoint. An independent supervisor and separate backend are
still required for process recovery. The first communication implementation below
is a development candidate; peer messaging and recovery remain in the
[prioritized roadmap](REMOTE-LINUX-ROADMAP.md). Auxiliary non-streaming model requests retain
the surrounding stage description; only the primary streamed request is labelled
as waiting/responding. Activity is not a guarantee of successful task progress.

## Coordinator communication — development candidate, 31 October 2026

While `delegate_tasks` or `dispatch_coding_worker` awaits its children, a worker
can use `team_message` to report a finding/blocker or ask a question. This is
internal worker protocol (including workers with restricted data-tool lists),
not a general messaging permission. The runtime chooses the original coordinator,
task and attempt; arbitrary recipients and additional tool access are unavailable.
The Team panel shows expandable exchanges and distinguishes a generated reply
from one committed to the worker's tool history. Neither state means understood
or verified. Spectre explains the wait without declaring silence a failure.

Finished worker chats can be deleted from their sidebar entry or the opened
worker chat's **Delete worker chat** action. Confirmation explains that the parent
and other workers remain, including findings already copied into the parent.
The normal Undo period still applies. Deletion is refused while the connected
parent/worker workflow is running, including a later Continue attempt.

Messages persist in `agent_messages` and share the existing task event sequence.
Identical kind/text from the same worker deduplicates. Each worker has eight
messages, including at most two questions; the task retains limits of 48 messages
and 12 questions across Continue. Questions expire after five minutes. Stop or
ending either participant prevents a new reply. Recovery retains records but
never replays a question or delivers it into a different attempt. Deleting the
task deletes its exchanges through foreign keys.

Questions are answered serially using the coordinator's selected model and a
compact excerpt of the objective, assigned brief and acceptance contract.
The reply request has no tools, inherits model reasoning/capacity handling and
is charged to the worker's shared task allowance, preserving parent review and
closing reserves. A missing, cut-off, oversized or failed reply remains explicitly
unavailable. No cloud fallback or autonomous retry is added. Pending user steering
prevents a reply based on superseded instructions. Findings need no model request;
the parent's next normal round receives bounded excerpts in a committed context
note. Full exchanges remain in the Team record. Message traffic is not new evidence.

This slice preserves the parent workspace barrier and existing worker policies.
It does not provide peer-to-peer wake-ups, autonomous recovery, automatic model
routing or full reconstruction after compaction. Live strong/weak local-model
evaluation is still required; mock-server checks establish runtime behavior only.

## Downloaded run reports

The run receipt download adds `receipt.taskHistory`, a read-only view of all
retained attempts explicitly bound to the selected run's task. It includes root
Continue attempts, consultation/coding workers, parent and predecessor IDs,
recorded bot identity, model, timing, status/error and saved verification summaries.
The selected run's original checks, changes and worker list keep their original
scope. Downloading an older receipt includes later continuations too, labelled by
`generatedAt`; it does not overwrite the saved receipt or rebuild its evidence
from the conversation's current state.

`taskHistory.messages` contains full recorded findings, blockers, questions and
coordinator replies in chronological order, with state/reason and transcript
receipt IDs. `replyReceived` means committed to the worker's tool history, not
understood, acted on or independently verified. This export uses the task ledger,
not the Team panel's visible-node limits. Known secrets are masked by the existing
download boundary, including new history fields. A legacy run without a task
binding explicitly reports `coverage: selected_run_only`; missing receipts or
verification remain unknown. Deleted history cannot be reconstructed.

## Verification

`npm test -- agent-communication` covers real parent/worker loops against a mock
provider, duplicate questions, durable transcript receipts, source-account ACLs,
bounded queues across Continue, shared request reserves, incomplete replies,
concurrent questions, Stop and process-loss recovery. The same scenarios run with
`--electron-node`. The Team desktop test expands an exchange and verifies the
question, reply and receipt label in the selected agent details.

`npm test -- run-health` uses controlled clocks, isolated databases and local
mock model servers. It covers silence boundaries, approvals, cancellation,
repetition, concurrent workers, Continue isolation, uncertain operations,
bounded history, persistence, late callbacks, write throttling, the HTTP response
and all three streaming adapters. It also runs a real harness turn with a file
read to verify evidence recording and observer disposal.

For visual verification, build the app, then run
`SPARK_BUILD_DIR=<build-directory> node --experimental-strip-types --import ./tests/register.mjs tests/ui-run-health.mjs`.
The script uses a disposable profile and a local mock model, never a configured
personal model or profile. It checks live state and quiet/approval findings,
polling failure/recovery, collapsed details, and narrow-screen layout.
