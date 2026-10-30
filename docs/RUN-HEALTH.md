# Run health (Spectre)

The first Spectre slice is passive diagnostics in **Run details**. Opening the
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
still required for process recovery. The next agreed priority is subagent
communication with richer Spectre diagnostics, followed by bounded recovery;
see the [prioritized roadmap](REMOTE-LINUX-ROADMAP.md). These are planned changes,
not capabilities of the current passive view. Auxiliary non-streaming model requests retain
the surrounding stage description; only the primary streamed request is labelled
as waiting/responding. Activity is not a guarantee of successful task progress.

## Verification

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
