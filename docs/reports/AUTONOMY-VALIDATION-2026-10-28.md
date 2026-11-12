# Autonomy: validation logs and development notes

Taken out of [AUTONOMY.md](../AUTONOMY.md) when it became a living document on 2026-11-12. The passages are as written there over several days, from 2026-09-21 (its header read "Updated for 1.0.3, 2026-09-21") to 2026-10-28; this file is named after the latest of those dates.

## Harness reliability improvements (2026-10-28)

`fetch_page` can recover from a temporary HTTP failure without spending another
model round. Its plain HTTP GET transport makes at most two extra attempts across
the complete redirect chain, for HTTP 429/502/503/504 or selected connection/DNS
errors. It waits 250 ms, then 750 ms, honors a longer `Retry-After` up to two seconds,
and declines automatic retry when the server asks for more time or the task has
too little time left. Stop cancels the request and waiting. Every attempt rechecks
the run's admission and the destination's address permissions. A requested wait
on a final 429/503 is not bypassed through browser rendering.

This is transport recovery within one tool call. Browser rendering can execute
page scripts and is not automatically replayed. Writes, commands, image generation,
verification commands and MCP calls receive no new automatic retry. Existing
approvals and unknown-outcome operation locks still apply. Server-owned metadata
in `lib/tools/toolExecutionPolicy.ts` centralizes workspace operation tracking and
verification invalidation; a new/unclassified tool defaults to conservative
tracking and no retry. This metadata does not grant permissions.

Model download/import cancellation now keeps the operation active until its
asynchronous file cleanup finishes, before publishing the terminal status and
final journal. The existing shutdown wait remains bounded to five seconds.

See [the benchmark guide](../AGENT-BENCHMARK.md) for eight scripted lifecycle
scenarios, failure traces and the macOS/Windows CI checks. These exercise real
application control flow with disposable workspaces and fake model responses;
they do not measure real-model quality or replace desktop installation tests.

## Validation of the first release

From "Execution and reliability", in the text headed "Updated for 1.0.3, 2026-09-21".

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

## Development validation: bots, handoffs and cron schedules

From "Calendar schedules and editing".

Development validation: 181 isolated regression tests passed, including 13 new
cases for DST, invalid schedules, data migration, profile persistence, model
selection, durable handoffs, team policy, bounded loops, Stop/Ask and cron editing.
No user schedules or paid model requests were used. TypeScript and production
build/bundle passed. `scripts/ui-bots-cron.mjs` passed against the production
preview with isolated storage and mock inference: per-bot model settings and
picker, filtered chat lists, live/reopened handoffs, cron creation/preview/editing,
pause/manual run, profile creation and remembered selection. Light/dark captures
use only Electron webContents.capturePage and were visually inspected. Hidden
window captures first warm the compositor; reduced motion avoids capturing the
dialog midway through its entrance animation. These checks validate harness
behavior, not the quality of a live model's delegation decisions.

## Validation: reviewing task instructions before saving

From "Reviewing task instructions before saving".

The API validates a bounded typed result, and explicit user interaction controls
the edit. This follows the TypeSafe skill's separation of model judgment from
authorization. No additional Jev call or cloud dependency was added: the selected
model generates the assessment and rewrite together. Live TypeSafe documentation
was inaccessible during this change; existing integration APIs remain unchanged.
Mock tests verify control flow and storage isolation, not real-model clarity or
language quality. Generative suggestions still need the user's review.

Validation: all 188 isolated regression tests passed. Seven new review tests cover
unchanged storage, task-model selection, invalid input/output, truncation, provider
error privacy and cancellation. The expanded UI check passed for acceptance,
rejection, stale drafts and clear/question/error states; TypeScript and production
preview build/bundle passed. No live user schedules or paid inference were used.

## Validation: portability and generated icons

From "Moving bot and task configuration".

Validation for portability/icons: the 200-test isolated regression suite passed,
followed by 42 focused harness/service/portability checks and 17 memory/learning
checks after tightening avatar omission from text consumers (202 tests now in the
suite). Fourteen new cases cover schema validation, compatibility drift, atomic
rollback, duplicate confirmation, active/queued-task protection, model/folder
mappings, credential redaction, icon dimensions, preview-only generation,
cancellation and overlapping requests. TypeScript passed. The production preview
build/bundle and `scripts/ui-bot-transfer.mjs` passed with isolated storage and a
mock image service: preview/discard/save/reload, native Electron export, import
fixes, explicit approval, paused tasks and portable icons. Light/dark captures use
only webContents.capturePage. No live inference or user schedules were used.

## Development notes

From "Bots and collaboration":

> The TypeSafe skill was applied. Live docs were unreachable during this change, so its API was not changed or
> extended.

From "Execution and reliability":

> No user schedules or real paid inference are created by development tests.
> TypeSafe's live fan-out pattern was consulted; deterministic scheduling,
> concurrency and authorization stay in code. Existing Jev result review is
> retained, with no new semantic routing API or confidence-based permissions.

## Dated remarks

Sentences that recorded when or why a rule was added, quoted as written.

From "The built-in browser in Auto and Ask mode":

> In Auto mode the browser does not ask; Ask mode asks before a request leaves for an external site (the owner's
> decision of 2026-10-01: a browser that asks in Auto mode makes no sense).

From "Execution and reliability":

> The first release adds one-time and repeating local tasks with saved prompts, workspace/model choices,
> pause/run-now/stop controls and run history.

> The change followed a real Auto-mode run on 2026-09-22 that stopped the user's Chrome processes while debugging a
> browser check.

> Before this, the conflict failed immediately and a model retried the same write until the identical-calls guard
> ended its run (2026-09-25).

> Since 1.0.6 a scheduled run knows it is unattended

> Failed/stopped/interrupted, budget-exhausted occurrences count as failures; since 1.0.6 a recurring schedule pauses
> after three failures in a row and a needs-review verdict counts as a delivered answer (see "Autonomous tasks"
> above).

From "After untrusted content":

> Since 2026-10-21 some actions pause for a one-time approval after such content, in Ask and Auto mode alike, with
> the reason on the card

> Before this a crafted email could have the model fetch an address of its sender's with mailbox text in the query,
> without a click, even in Ask mode, where `fetch_page` never asks.

> Nobody is watching a scheduled run, and in Auto mode such a run used to run whatever a page asked for unless the
> destructive-command checks above matched it.

> A scheduled run waits at most 15 minutes on a card that only this rule raised (`UNATTENDED_APPROVAL_MS` in
> `lib/tools/toolApprovals.ts`). The scheduler runs one scheduled task at a time and a waiting run's time limit stops,
> so an unanswered card used to hold every other schedule until someone came back. Unanswered, the card expires and
> the run stops as if rejected, with the reason in the task's last error; it counts as a failed run, so a recurring
> task pauses itself after three in a row. A card Ask mode would show anyway keeps waiting, as before.
