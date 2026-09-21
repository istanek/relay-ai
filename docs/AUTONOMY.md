# Autonomous tasks and delegated agents

First working release and overnight reliability follow-up, 2026-09-21.

The first release adds one-time and repeating local tasks with saved prompts,
workspace/model choices, pause/run-now/stop controls and run history. The server
owns execution; leaving a page does not stop it. The app must remain open and the
computer awake. Missed occurrences coalesce into one run, never a replay storm.
Interrupted or unsuccessful tasks pause for inspection rather than replaying
possibly completed side effects. Existing Ask approvals remain in force.

Delegation uses separate durable conversations/runs, at most three parallel
workers per batch and six workers per parent run. Workers research/read/review;
the parent applies edits and runs commands after gathering their results. This
avoids conflicting edits within a delegated batch. Workers cannot spawn workers,
change memory, run commands or invoke arbitrary MCP tools. Parent Stop/timeout
cancels children. Each worker is limited to eight tool rounds and five minutes,
also bounded by the parent's remaining lifetime. This is a tool policy, not an
OS sandbox. Worker token usage remains visible in separate run records.

No user schedules or real paid inference are created by development tests.
TypeSafe's live fan-out pattern was consulted; deterministic scheduling,
concurrency and authorization stay in code. Existing Jev result review is
retained, with no new semantic routing API or confidence-based permissions.

Open **Tasks** in the sidebar to create a schedule. Each occurrence creates a
fresh chat, retaining its prompt and actual run status. Repeat choices in the UI
are 15 minutes, one hour, 24 hours and seven days (elapsed intervals, not local
wall-clock cron schedules across daylight-saving changes). Run now, pause, resume,
stop and delete are available. Deleting a schedule preserves its completed chats.
History shows the 20 most recent runs; older chats remain stored. At most 100
schedules are kept. Missed work is processed in due-date order, one scheduled
run at a time. Ask approvals have a direct link from the task to its running chat.
Run now queues one occurrence without resuming a paused schedule or moving an
upcoming scheduled time. The request survives an app restart and can be cancelled
before it starts. Use Resume schedule to enable recurring execution again.
Continue from a saved task chat retains that run's workspace, even after the
default workspace changes. A scheduler that is already open also detects a dead
owner process, pauses its interrupted task and lets the next due task proceed.

The agent discovers `delegate_tasks` in its normal tool catalog. Give it a task
that benefits from independent research/reviews; it provides self-contained
worker instructions and receives a structured list of outcomes. Workers use the
parent's endpoint/model and workspace. Expand **Run details → Delegated workers**
to inspect answers, statuses and separate token usage. Worker conversations are
grouped beneath their parent rather than listed as unrelated sidebar chats.
Deleting the parent chat also removes its worker chats and journal files. Long
worker answers have an excerpt in the details panel and a full-chat download.
Saved worker chats cannot be restarted as unrestricted interactive agents;
continue the parent task to use their findings in subsequent work.

Implementation: `lib/execution.ts` shares the run lifecycle with chat;
`lib/scheduledTasks.ts` claims occurrences in SQLite write transactions;
`instrumentation.ts` starts the server timer; `lib/delegation.ts` stores parent
links and waits for all workers; `lib/workerPolicy.ts` confines worker tools in
async execution context and at dispatch. Additive database migration preserves
existing conversations. App shutdown stops the scheduler before cancelling runs.

Validation of the first release: all 153 regression tests passed, including 11
focused autonomy cases in `tests/autonomy.test.mjs`. TypeScript and
production build/bundle passed. `scripts/ui-autonomy.mjs` passed against the
production bundle using an isolated SQLite database, workspace and mock provider:
create/pause/reload/run-now, background execution, two workers and their results,
approval and file-write continuation, chat navigation, deletion, draft preservation
and both themes. Captures use only Electron webContents.capturePage. No live model
or image inference was used. These checks validate harness behavior, not model
decision quality. Existing Obsidian filesystem-tracing build warnings remain.

The overnight follow-up adds isolated regressions for captured-workspace Continue,
manual-run persistence/cancellation without resuming recurrence, recovery in an
already-open scheduler and saved-worker continuation policy. A two-process mock
fixture exercises the same SQLite database: no duplicate starts while the owner
is alive, recovery after it exits, and progress of the next due task without
replaying the interrupted occurrence. The UI checks additionally cover delayed
model discovery without losing a draft, recovery from transient polling errors,
Tasks/Settings navigation and a manual run that leaves recurrence paused.
Final follow-up validation passed: 159 regression tests (16 autonomy cases plus
the two-process case), TypeScript, production build/bundle and the expanded
Electron UI suite against that bundle. Dark-theme Tasks and worker-result
captures were visually inspected. All inference was mocked and storage isolated.

Current boundaries: local scheduling needs the server/app running and an awake
computer; there is no OS wake service, cron editor or missed-run replay. Schedules
are currently configured in the Tasks UI, not by a chat tool, and must be recreated
to change their instructions/model/time. Workers have one level of delegation,
use the same model and cannot modify files. Separate interactive chats can still
use the workspace concurrently; this is not an exclusive workspace lock. There
is no monetary cost cap or aggregate parent-plus-worker token budget; each worker's
model usage is additional and separately recorded. Failed/stopped/interrupted,
budget-exhausted and needs-review occurrences pause recurring schedules.
