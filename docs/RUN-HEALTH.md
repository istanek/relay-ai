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
- A model response that keeps streaming for at least five minutes without
  finishing or producing new measured task evidence, including a worker's response.

Silence is described as **No recent update**, never proof that a run failed.
Local model loading, prompt processing and quiet commands can be slow. Approval
suppresses silence/repetition findings for the waiting run; Stop suppresses them
for the whole attempt. Working descendants explain a quiet parent. Other workers
can still have findings while one worker awaits approval. Terminal status wins
over stale activity, while unknown action outcomes remain visible for review.
An earlier attempt's workers do not become the current Continue's workers.
An unresolved operation from an earlier attempt of the same task does remain a
Spectre finding during Continue, labelled **An earlier attempt still has an
uncertain action**. Ordinary old failures do not carry over as current health
issues. This read does not release a workspace owner or retry the operation.
An approval decision starts a fresh silence interval, so a long wait for the
user does not become a warning immediately after they approve the action.

Continuous output is separately described as **Long model response without new
evidence**. A fresh token does not reset this interval. A new response, measured
evidence or an approval decision does. Silence replaces this finding when output
also stops. The finding does not claim the model is stuck and never cancels a
request, changes a budget or restarts a worker; it lets the user distinguish a
long response from completed work. Approval, pending worker questions and Stop
retain priority. This is visible in Run details; the compact header is unchanged.

Live macOS Stop/Continue observation, 31 October 2026: the second coordinator
attempt retained its task ID and generated file. A frozen flow then created two
rows but clicked a selector matching both Done buttons. The verifier correctly
refused the ambiguous click; the worker kept streaming for over five minutes
without a completed response, so the old silence-only diagnostic showed no
finding. The long-response observation above covers that gap. It does not repair
the existing frozen contract. The test prompt now names the intended first-row
button and checks the all-task total while Done hides a second, incomplete task.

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

Existing eligible project test/typecheck/build scripts that cannot start because
the runtime or dependencies are missing, or because a check limit was reached,
now produce a failed verification result. They cannot disappear into an advisory
note while the coordinator declares all checks passed. Placeholder and watch
scripts remain explicitly excluded; verification never installs dependencies.

Opening an HTML artifact uses an app-owned static preview on a separate loopback
origin. Relative JavaScript modules work in a normal browser, and the preview
survives task completion until Relay AI closes. It serves only web assets under
that HTML file's directory, behind an unguessable URL prefix; it does not execute
the generated project's server or certify backend behavior. Root-relative routes,
parent-folder assets and backend apps still require their actual project server.
Repeated opens of the same folder retain their origin/localStorage in the current
app session; restarting Relay AI creates a new preview origin.

Deliberately deleted temporary outputs can be recorded with `verify_task`
`removed_outputs` entries containing `path`, its recorded `previous_hash`, and a
cleanup `reason`. This records absence; it never deletes files. The missing-file
diagnostic supplies saved hashes, so workers need not invent or reconstruct them.
Frozen required outputs, project configuration and pinned test runners cannot be
retired. Already pinned conventional tests and literal script globs are protected
as well; this is not a recursive scan of every transitive test dependency.

Removal evidence is shared across the task's workers and Continue attempts, so
historical write messages do not require recreating obsolete helper files. A
parent can record an earlier worker's real cleanup and then review the surviving
sources. The saved verification retains previous hashes/reasons and checks that
removed files stay absent. Reappearance invalidates verification; a new output
declaration or observed rewrite makes that path required again. Only the removed
temporary source's syntax check is dropped from a pinned handoff; actual project
test commands and their inputs stay fixed. Unrecorded disappearance still fails.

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

## Team recovery across Continue and compaction — development candidate, 31 October 2026

`lib/teamRecovery.ts` projects the existing task ledger into a bounded coordinator
context. Continue includes prior attempts, worker outcomes, typed questions and
replies, recorded artifact references and unsettled operations. During a run,
actual history compaction adds the current projection through the existing
append-only runtime notes; unchanged facts are not repeated unless their note
was itself omitted. No extra model request or second task-state store is created.

The snapshot includes at most eight records per category and 10,000 serialized
characters, reduced for smaller model windows, with explicit omission counts. Latest worker outcomes precede
superseded attempts; unknown operations retain their own section. The full task
report is still the complete retained history. The original task contract and
shared request allowance remain authoritative, and recorded checks/hashes are
historical evidence, not proof about current workspace bytes.

Only the task's coordinator gets this projection. It does not expose raw worker
transcripts or private prompts to peers. Source-account access is checked before
selection and inherited before derived text is copied into the coordinator's
context. Revoking access also protects those copied notes. Expired questions stay
historical, a stored answer is not a worker receipt, and neither is proof that the
worker understood it. Continue does not grant permission to replay an uncertain
action or reset approval state.

`npm test -- team-recovery run-health` covers restart with a reopened database,
expired questions, unknown actions/retained workspace ownership, separate tasks
in the same chat, ACL revocation, bounded stable snapshots, and a real run loop
that compacts history and restores a worker finding against a mock provider.
This establishes runtime behavior. The [1 November live macOS sample](HARNESS-VALIDATION-2026-11-01.md)
confirms a basic Stop/Continue chain with the original contract. Broader mixed-model,
restart/compaction and latest Windows qualification remain due.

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

The [1 November review](HARNESS-VALIDATION-2026-11-01.md) demonstrates two reporting
limits: a parent receipt's empty failure list does not mean its workers had no
failed attempts, and passing functional checks do not establish that every
instruction was followed. A recorded output removal proves cleanup, not that
creating the output was permitted. Stronger compliance and child-failure
assessment is the next planned slice, not a capability already guaranteed here.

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

Validation of the recovery/browser-flow development slice on macOS, 31 October
2026: the complete suite passed 2,810 tests with 75 conditional skips and no
failures. The recovery, communication, health and flow tests also passed 37/37 on
Electron's Node. Production build and type checks passed; ESLint reported zero
errors and the existing 47 warnings. Eight mock reliability scenarios passed.
Actual Electron Team and Spectre checks passed, including explicit panel/detail
opening, grouped attempts, message receipts, 390px layout, stale polling and Stop.
Those UI fixtures use disposable profiles, local mock providers and a test
keychain on macOS. Ten isolated Chromium flow scenarios also passed. These checks
do not qualify live mixed-model quality, the real macOS Keychain, or the new
features on Windows. The manual follow-up is in `harness-recovery-test.txt`.

## Choosing the team and model before sending

The composer shows the selected bot, model and connection. Longer or multi-step drafts on a local model offer cloud alternatives already listed by connected hosted providers. This is an optional draft hint, not a model quality ranking. Keeping the current model preserves mixed-model tests. Choosing a cloud alternative explicitly updates that bot's saved model, leaves the draft intact and does not send the task. No prompt is sent to the alternative provider merely to display the offer.

A coding-team confirmation names the coordinator, implementation worker and their models, including when the chat stays under the same worker. Keeping Spark responsible while explicitly requesting a coding worker is a coordinated workflow; asking the current bot to work alone still stays with that bot.

The copy-ready communication test remains concise. Requests of 3,001–12,000 characters bypass Jev's shorter classification input and reach the selected model in full, including final constraints. Longer requests retain the current bot with a notice; no partial brief is classified. The test declares its local server URL before any mutation, checks that served URL, and reports port conflicts without terminating other processes.

Team cards display their assignment so separate consultations by the same bot remain distinguishable. Read-only consultations return findings without attempting executable verification of the parent's artifacts. Parent and coding-worker checks still run. Auto approvals continue to require explicit consent for bot handoffs and risky process-termination commands.

Selecting a local model does not load it. The app stops its owned local server on
exit; startup loads the remembered model only when the explicit startup preference
is enabled. The picker distinguishes **not loaded** from loading and errors and
links to Local models. A bounded, non-generating check of the managed local
connection runs before accepting a chat submission or reserving consultation/coding workers.
It requires the selected model ID, leaves remote connections unchanged and never
loads or substitutes a model. A stopped or mismatched worker is rejected before
it consumes a worker attempt; a rejected task submission retains its draft.

## Quiet chat by default

The chat shows the latest response and a compact work status. One **Details** disclosure keeps plans, prior updates, worker transcripts, tool history, changed files, checks, Spectre and report downloads available on request. Approval requests, actionable failure notices and Continue remain visible. Starting, reopening or continuing a task does not open the Team/Browser/Code panel; previews are cached until the user opens them. Explicitly opened tabs and unsaved editor contents remain protected.

## Reviewing a served application

For server-backed web tasks, declare the fixed loopback HTTP URL as a browser
acceptance target before the first mutation, alongside expected output files and
the required behavior. The independent desktop browser loads the real server:
missing scripts/modules, HTTP failures and JavaScript errors fail that check.
File previews retain separate evidence and cannot certify HTTP routes. Structured
browser assertions cover their declared behavior, not every possible interaction.
See [the browser perimeter](HTTP-PERIMETER.md) for permitted requests.

A coding worker's already running, managed background commands can transfer to
its active coordinator in the same task and workspace. The durable operation
record keeps both owners linked; transfer does not claim the process stopped.
The coordinator can verify the original URL after the child finishes. Stop, task
completion and app shutdown clean up transferred commands; a repair worker waits
for their confirmed termination. Unknown process outcomes retain the workspace
barrier. This is a review-time server, not permanent hosting after task completion.

If an original contract was rejected because work already froze the task, passing
generated checks no longer establish completion: the task needs review, including
after Continue. Read-only consultations still return findings without running the
parent's executable checks. These are runtime verification gates; Spectre reports
the evidence and state rather than independently repairing or approving output.
