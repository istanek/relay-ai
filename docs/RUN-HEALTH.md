# Run health (Spectre)

Run health (Spectre) is passive diagnostics in **Run details**. While the details
are open and the run is working, they poll the run's task endpoint
(`/api/runs/<id>/task`, `app/TaskOversight.tsx`) every two seconds; closing them
stops polling. Spectre makes no model request and retries no task or action.

## Independent desktop process observer

The installed desktop application also starts a small separate Node process.
It sends a heartbeat to Electron's main process, which currently also hosts the
backend. If the main process does not respond for 20 seconds, the observer
records `unresponsive` independently in `logs/spectre-supervisor.log` under the
application profile. When it responds again, the observer records `responsive`
and the desktop shell displays a notification where supported. Every ten seconds
the observer also independently reads a bounded snapshot of up to 100 running or
recently finished records through a read-only SQLite connection, prioritizing
running work. The 30-second tail helps capture short runs between samples. It records changes to an opaque
run ID, phase, last new-evidence timestamp, repeated-step count, Stop request and
approval-wait flag. A run disappearing from the snapshot is only recorded as no
longer observed, not assumed completed. Read failures and truncated coverage are
explicit; a failed read is retried. The log is capped at approximately 1 MiB.
The observer receives no provider credentials, prompts, command arguments, model
output or approval contents. If the observer
itself exits unexpectedly, the shell restarts it with a bounded backoff. A
separate parent-side liveness deadline also detects a frozen observer, reports
it unavailable and terminates only that observer; a replacement starts only
after the old process has closed. The deadline allows for parent stalls and
sleep so they are not mistaken for a frozen observer. Closing
the app stops it, and system sleep pauses the check. If it receives an unexpected
IPC disconnect, it attempts to record `parent_disconnected` and exit; the event
does not identify the cause. This is best effort: on Windows, a direct Electron
launch recorded the disconnect after forced termination, while an Electron
process managed by Playwright ended its observer before the record was written.
Behavior depends on how the app is launched. Do not rely on a crash record or
automatic recovery.

This detects main-process event-loop stalls, not a renderer-only freeze or a
slow but responsive model request. It does not cancel, resume, restart or replay
tasks, or release workspace reservations. It also cannot display an in-app
warning while Electron itself is frozen: the log is written during the freeze
and the notification is shown after recovery. The separate observer records raw
progress evidence; the existing per-run diagnosis below remains the source for
interpreting it and does not run in this observer. Development
mode with a separate Next server and portable Fixer do not start this observer.
In Run details, the independent sample is shown separately with its sampling time.
Unavailable, old and coverage-limited samples are labelled explicitly; a sample
is not itself a completion verdict.

## What it observes

- The main model request is waiting or emitting output, including reasoning and
  tool-only streams for OpenAI-compatible, native Ollama and Anthropic adapters.
- The current tool/review stage and final cleanup.
- The latest activity and the last new evidence observed by the existing
  measured-progress guard. Model output alone never counts as new evidence.
- Pending approval, committed Stop, current-attempt workers and terminal state.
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

`lib/agent/runActivity.ts` owns per-run observers, disposed by `lib/agent/execution.ts`.
The `run_activity` table stores one bounded snapshot per run and cascades with
run deletion. It holds timestamps, a phase, a bounded stage label and a count;
it does not copy prompts, arguments, outputs, reasoning or stage detail. Stream
and repeated stage updates are written at most once per five seconds, plus phase
transitions and measured tool results. There are no heartbeat timers. Recording
failure does not interrupt execution, and terminal rows reject late writes.

`lib/agent/runHealth.ts` reads durable state without modifying runs or recovering
workspace locks. Findings have stable run/code IDs and disappear when their
condition clears; polling does not append duplicate alerts to task history.
The view covers the root and up to 99 of its newest descendants, explicitly
reporting reduced coverage above that limit. It does not scan global log files.
Old runs without snapshots show that activity is unavailable instead of invented
timestamps. Failed/timeout polling labels the previous report as out of date.

The per-run diagnostic endpoint itself cannot answer while its backend is frozen.
Independent task recovery still needs a separately hosted backend and explicit
reconciliation of interrupted work. Auxiliary non-streaming model requests retain
the surrounding stage description; only the primary streamed request is labelled
as waiting/responding. Activity is not a guarantee of successful task progress.

## Verification

`node scripts/test.mjs spectre-supervisor` starts real child processes, blocks a
parent's event loop, kills/restarts the observer, terminates the parent and tests
real read-only SQLite changes for evidence, Stop and approval. For an actual isolated
Electron trial, run `SPARK_BUILD_DIR=.next-release node --experimental-strip-types
--import ./tests/register.mjs tests/live-spectre.mjs`: it blocks that test app for
26 seconds, confirms the independent log appears while the app is still blocked,
then verifies recovery. It does not send prompts to a model or use a real profile.
`tests/live-spectre-raw-crash.mjs` verifies a real forced Electron exit when the
test application is launched directly. `tests/live-spectre-crash.mjs` reproduces
the unresolved Playwright-managed forced-exit case; it currently fails in the
tested Windows environment. Neither is part of the normal regression suite.
`tests/live-spectre-frozen.mjs` suspends only the isolated production app's
observer and verifies real timeout, termination, restart and a fresh sample.
`tests/live-spectre-local-model.mjs` uses an idle, already loaded model on
`127.0.0.1:8080` and a disposable profile/workspace. It runs a real task, checks
the observer's evidence through the task API and UI, and saves desktop and
narrow-window screenshots. It also kills the independent observer during the
real task, verifies that the task API reports it unavailable and then observes
its recovery while the task continues. On Windows it then temporarily suspends
only that isolated observer process, checks that the UI marks its old sample as
out of date, resumes it and verifies that the warning clears. The test reports the first sample's status so a
transition from an older running sample to completion is distinguishable from a
run first observed after it finished.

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
