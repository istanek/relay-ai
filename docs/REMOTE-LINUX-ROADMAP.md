# Relay harness, Spectre, Remote and Linux roadmap

Agreed direction, 30 October 2026; updated after live tests on 1 November 2026.
Implementation and qualification are distinguished below. The user previously
validated the earlier harness and compact activity changes on macOS and Windows;
the latest recovery preview still needs its own Windows qualification.

**Priority update, 30 October 2026:** implement subagent communication and the
next Spectre improvements as one milestone, before backend separation, Linux/DGX,
remote access and messaging adapters. Mixed teams with weaker local models are a
required evaluation scenario. This priority does not change the shipped behavior.

## Next implementation order — 1 November 2026

The [latest live validation](HARNESS-VALIDATION-2026-11-01.md) confirms a completed
macOS Stop/Continue chain with the original contract, plus a separate successful
question/reply exchange. It also exposes instruction violations despite passing
functional checks. The immediate next slice is **worker scope and constraint
compliance, with an honest completion assessment in Spectre and run reports**.
The following items are planned unless explicitly marked implemented.

| Order | Work | Acceptance before moving on |
| --- | --- | --- |
| 1 | Preserve worker scope and assess instruction compliance separately from functional verification. Surface child failures and recovered violations in the coordinator/report. | A worker that creates then deletes a forbidden helper cannot receive an unqualified compliant result solely because browser tests pass. Unknown compliance stays unknown or needs review. |
| 2 | Keep small worker assignments small; improve tool-format reliability and evidence-based diagnosis. | A server-start subtask reuses a passing app, diagnoses connection refusal directly and does not edit a working filter because it guesses count semantics. Bound repeated malformed calls and unnecessary rechecking; record the cost. |
| 3 | Complete targeted recovery qualification on macOS and Windows with fresh folders and the intended model combinations. | Stop a confirmed running managed server, verify cleanup, then Continue with the same task/contract. Also test retained partial work, restart, compaction, pending messages, finite budgets and uncertain effects without replaying actions. |
| 4 | Add bounded recovery policy and then proactive task-scoped communication. | Previous ownership/effects are settled before reassignment; Stop and approvals win. Authorized model fallback and later peer messages/wake-ups stay within parent budgets and cannot create message loops. |
| 5 | Separate the harness backend and qualify a Linux ARM64/DGX Spark host. | Native headless tasks, browser checks, Stop, restart and credential/capability boundaries work without Electron. Linux x64 and a desktop installer are separate follow-ups. |
| 6 | Add private mobile web/PWA control, then optional chat adapters. | Authenticated pairing, scoped revocable sessions, reconnect/deduplication, Stop/Continue and exact-action approvals work before notifications or Telegram/Slack control is enabled. |

For item 1, the resumed worker already received the original prohibition. More
copies of the same prompt are not sufficient. Keep the frozen contract and
operation history authoritative; record scope/prohibitions and link each finding
to an actual action or artifact. Add deterministic enforcement where a constraint
has an explicit, validated machine-checkable representation. Do not claim that
arbitrary prose can be perfectly enforced, infer new permissions from a model's
rewrite, or hard-code a single fixture filename as a universal policy. Semantic
checks may assist review, but model claims or Jev advice do not replace evidence.

For items 1–2, separate final file state from the path taken to get there. Removing
a forbidden output may be valid cleanup while the earlier violation remains
recorded. Aggregate available child failure/recovery evidence without treating
missing/deleted receipts as clean runs. Compare expected and observed behavior
before allowing a worker to expand a narrow assignment. Measure latency and
requests per verified outcome, not just how often the task ends as completed.

Current development already includes durable coordinator messages, bounded
recovery context, functional browser flows, passive long-response diagnostics,
managed-server transfer and Unix process-group cleanup. It does not yet provide
the stronger compliance assessment or autonomous recovery policy above. The
remaining sections describe the broader architecture and constraints for these
milestones; their future-facing items are not claims of shipped functionality.

## 1. Passive Spectre — current implementation

See [RUN-HEALTH.md](RUN-HEALTH.md). Establish trustworthy activity/evidence
diagnostics before adding recovery or sending remote notifications.

## 2. Next priority: subagent communication and Spectre

**Development candidate, 31 October 2026:** coordinator-worker findings and bounded
clarification replies now have a first implementation, with durable records and
Spectre/Team views. See [implementation and limits](RUN-HEALTH.md#coordinator-communication--development-candidate-31-october-2026).
This has not been released. The first live mixed-endpoint sample is recorded in
[the 1 November validation](HARNESS-VALIDATION-2026-11-01.md); broader model and
platform qualification remains due. Direct peer messages, wake-ups and automatic
recovery remain later steps in this milestone.

**Next development slice, 31 October 2026:** task-wide coordinator recovery is
now projected from the ledger for Continue and context compaction. Spectre keeps
earlier uncertain operations visible during Continue without replaying them.
Structured browser flows add functional input/click/filter/reload acceptance
checks in isolated desktop sessions; see [browser flows](BROWSER.md#functional-acceptance-flows--development-candidate-31-october-2026).
The macOS sample now confirms basic continuation, with the gaps listed above.
Further live Windows/macOS qualification is required. The next gate is reliable
scope/compliance assessment and measured mixed-model recovery, followed by a
bounded recovery policy; unattended wake-ups and direct peer messages are not enabled.

### First: reliable messages between a coordinator and its workers

`lib/delegation.ts::delegateTasks` still awaits the whole consultation batch and
returns structured final outcomes. Workers are read-only, and the parent waits
before resuming workspace mutations. Spectre currently observes activity and
evidence; it is not an active recovery controller.

Introduce a durable, task-scoped mailbox for progress, clarification requests,
context references, results and explicit blockers. The runtime supplies sender,
recipient, task/run/attempt IDs, ordering and correlation IDs; the model supplies
only the permitted message payload. Validate schema, recipients, size, expiry and
attempt state before acceptance. Distinguish queued, delivered, acknowledged and
result-validated states: an acknowledgement does not prove understanding, and a
model's "done" message does not complete the task.

Persist delivery and acknowledgements, deduplicate message IDs and reject late
messages from obsolete attempts. Design for redelivery after a restart rather
than claiming exactly-once tool execution. Context and artifact references retain
their source permissions and provenance; messages confer no additional grants.
Reuse existing run/task records instead of introducing a second owner of state.

Give each worker a compact task brief: goal, scope, acceptance criteria, relevant
context/artifact references, output requirements and remaining allowance. After
context compaction or a model change, reconstruct confirmed outcomes, pending
messages, open criteria and uncertain operations from durable records. A summary
helps orientation; it cannot replace operation receipts or authorize replay.
The need for explicit progress artifacts and end-to-end checks is also illustrated
by [Anthropic's long-running harness experiments](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents).
Their results do not establish reliability for our local models.

Allow communication while workers are active through explicit runtime wait and
delivery points. Keep coordinator handling limited to communication while the
read-only batch is active; preserve the workspace mutation barrier. Do not simply
remove `Promise.all` and allow concurrent writes. Deliver actionable questions and
results at safe boundaries, without model calls for every poll, receipt or
heartbeat. Add direct worker-to-worker messages after this foundation, within
the same communication/Spectre priority and behind the same runtime checks.

### Proactive collaboration within the current task

Agents should volunteer relevant findings, ask for missing context or help, and
raise concrete blockers during their assigned work without requiring a new user
prompt for every exchange. Start with coordinator-mediated messages; subsequently
allow authorized teammates to address each other with task-scoped context and
evidence references. Keep the coordinator informed of consequential decisions.

An actionable message may wake a waiting recipient at a safe execution boundary.
The runtime owns admission, ordering and cancellation; a stopped task remains
stopped. Receiving a message does not grant permissions, create an unrestricted
new task, or authorize tool actions. Follow-up attempts retain the parent's
allowance and workspace ownership rules.

Bound exchanges per task, recipient and cause, coalesce duplicate findings, and
track causal chains to stop acknowledgement loops or agents repeatedly waking
each other. Use the existing execution for observation; schedule model calls only
for actionable events. Evaluate usefulness and unnecessary messages as well as
delivery reliability, especially when a weaker model initiates an exchange.

### Alongside it: Spectre explains the actual communication state

Feed Spectre and the Team panel from the same persisted events. Show who is
waiting for whom, pending questions, delivery/acknowledgement state, rejected or
stale messages, and links to the relevant result evidence. Bound retained payloads
and UI history; do not expose private reasoning or credentials as telemetry.

Add findings for unconsumed messages, missing acknowledgements, dependency cycles,
repeated exchanges without new evidence and queue pressure. Keep slow local
inference, model loading, approvals and explicit dependency waits distinct from
failure. Silence alone must not trigger reassignment. Closed panels stop polling;
diagnostics do not generate model calls or change task state.

### Then: bounded recovery, tested with models of different capabilities

Establish per-role live baselines before enabling automatic recovery. Route by
measured tool use, format compliance and task outcomes, rather than parameter
count or self-reported confidence alone. Start weaker models with narrow tasks,
compact context and explicit acceptance checks; evaluate coordination separately.
Jev remains advisory. Use deterministic checks or actual artifact/tool evidence
where available, and retain "needs review" when correctness cannot be established.

Separate transport retries, malformed-message repair and redoing a task. Bound
each and charge all model calls/attempts to the parent allowance. A retry or model
change must not reset the task budget. Spectre reports the problem; the harness
applies an explicit recovery policy. Reassignment requires the previous owner to
have stopped and its effects to be known. Unknown operations block automatic
replay. Stop and existing action-specific approvals always take precedence.

Fallback may use only pre-authorized models/endpoints and existing data grants.
It can stay entirely local; never silently move work to a cloud model. When no
permitted capable model is available, return a clear blocker to the coordinator.

### First delivery and acceptance gate

Deliver coordinator-worker messaging and its Spectre/Team view first, retaining
the existing worker permissions and limits. Add recovery only after this slice's
invariants and mixed-model evaluation pass. Validate:

- Delivery, acknowledgement and correlation across restart, redelivery and
  out-of-order arrival, without duplicate tool actions.
- Malformed/truncated messages, false completion claims and missing evidence
  from a weaker worker; bounded repair or escalation, never silent success.
- Proactive findings and clarification during an active batch, useful teammate
  responses, duplicate wake-ups, message storms and escalation loops.
- Slow inference, approval waits, dependency cycles, cancelled parents and late
  results from an earlier attempt.
- Parent write exclusion while workers are active; no permission expansion,
  stale approval reuse, budget reset or replay of an unknown operation.
- Team/Spectre accuracy, polling failure/recovery and bounded history on macOS
  and Windows. Existing Linux support remains a separate milestone.

Run deterministic fault-injection tests separately from live model evaluations.
Compare the current batch baseline with strong/strong and strong/weaker teams on
the same tasks, recording accepted-result correctness, false completion,
message-format errors, recovery frequency, latency and token usage. Agree the
task-specific quality floor from those baselines before enabling automatic
routing; mock success is not evidence of live-model reliability.

Evaluate the complete sequence of messages, tool actions, permission decisions
and evidence, including restart and compaction boundaries. Report latency and
token usage per verified successful task, alongside failures and unverified
outcomes, so extra communication cannot look successful merely by generating
more activity. Use the [PrompTessor harness overview](https://promptessor.com/blog/ai-agent-harness)
as supporting design background; its illustrative loop is not a completion policy
for Relay.

## 3. Independent backend and Linux ARM64 host

Run the harness in a process separate from Electron. Preserve one owner of the
database, task/approval lifecycle, cancellation and workspace reservations. A
supervisor may restart a dead process with bounded backoff; it must not replay an
interrupted action or start a replacement before the previous owner has stopped.
Native desktop capabilities should sit behind explicit capability adapters so a
headless server cannot offer unavailable screen, keychain or desktop operations.

Target DGX Spark's ARM64 Ubuntu-based DGX OS first for headless operation, with
Linux x64 as a useful second target. Validate Node, SQLite, Sharp/canvas/PDF
packages, process-group cleanup, browser tooling, credential storage and file
operations on the actual architectures. Add Linux CI and a service/install/update
path with explicit profile/workspace ownership. Headless credential storage must
not silently claim desktop keychain protection when no keychain is available.

Initially connect to a separately managed, compatible model API on the DGX.
Automatic model-engine installation and a Linux desktop installer are additional
milestones. Today's release script builds Windows/macOS only; automatic native
llama.cpp setup is Windows-only. Linux/DGX is not yet validated or supported by
an installer. Electron itself publishes Linux ARM64 binaries.

Acceptance: real tasks, Stop, approval, restart/interruption recovery and unknown
operation locks work on the DGX without a desktop window. Restarting the service
must not repeat writes or lose approvals' binding to the exact attempt/action.

## 4. Mobile web / PWA through a private connection

Create a small mobile interface: overview of tasks and findings, task transcript
and results, new instructions, Stop/Continue, and exact-action approval details.
Reuse harness behavior through a dedicated remote access boundary. The existing
desktop session token and loopback origin checks must not simply be disabled or
exposed. Pair devices explicitly, use revocable scoped sessions, authenticate
stream reconnections, and deduplicate submitted commands. A reconnect must fetch
current task state before offering a stale approval or Continue action.

For initial personal use, use Tailscale Serve/private networking plus application
authentication. Current Relay Tailscale support connects model endpoints; it is
not remote control of Relay. Later, desktop clients could connect to the same
remote backend without maintaining a second copy of its task database.

## 5. Optional messaging adapters

Telegram is the first proposed adapter: allowlisted paired user/chat, long
polling without an inbound public port, task creation/status, completion and
attention notifications, and buttons bound to an expiring action ID. Persist
update/command deduplication so reconnects cannot duplicate tasks or approvals.
An ambiguous natural-language reply must not approve an unrelated action.
Slack Socket Mode is a later alternative for teams. Messages sent through either
service pass through that service even when inference stays local.

The computer hosting the harness and model must remain on and awake. A standalone
mobile app can follow once the remote API and mobile workflow are proven.

## References

- [DGX Spark system overview](https://docs.nvidia.com/dgx/dgx-spark/system-overview.html)
- [DGX OS](https://docs.nvidia.com/dgx/dgx-spark/os-and-component-update.html)
- [Electron platform support](https://github.com/electron/electron#platform-support)
- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
- [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
- [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/)
