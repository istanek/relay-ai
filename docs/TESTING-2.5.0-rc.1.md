# Testing Relay AI 2.5.0-rc.1

Use a separate test workspace. Record your Windows architecture, GPU, model and
connection, and check Settings > About shows 2.5.0-rc.1. Local-model and cloud-model
results are both useful; note which model each bot actually used. Enabled Jev
helpers can use a separate service even when all bot models run locally.

## Installation and existing data

Close Relay and install the package for your architecture into the existing
application folder. Confirm existing chats, bot settings and workspace selection
are present after upgrade. A fresh profile should open the normal setup without
requiring a separate Node installation. Windows ARM64 needs native tester coverage;
the cross-build's payload audit is not native execution evidence.

## Team coding task

Send this to Spark in a new chat:

> Create a polished local demo called Night Shift Studio in night-shift/index.html.
> Use Mia for implementation and Einstein for an independent final source review.
> Build a responsive product catalog and cart with three products priced at
> $18, $20 and $19. Include filtering, quantity increase/decrease, removal,
> persistent cart storage and a clearly labelled demo checkout. Preserve unrelated
> files. Verify exact totals ($18, $36, back to $18, and $57 for all three products),
> a populated cart surviving reload, keyboard focus after changing quantities and
> no horizontal overflow at 360px. Use actual browser checks, fix failures and
> return a clickable preview with the executed checks and final review outcome.

Expected: implementation is visibly assigned, the final review follows the last
edit, the preview opens and the reported totals/persistence really work. Team
should reach Done after completion. Multiple assignments to the same bot remain
inspectable without making the map look like extra copies of that bot.

## Stop and continue

Request an additional feature while keeping the project and acceptance criteria.
After the worker saves a change, press Stop. The app should settle the active
attempt; it must not restart itself. Close and reopen Relay, then explicitly ask
it to continue. Check that the files and task requirements survive, the existing
work is inspected and the remaining work is finished. Export both run records if
this fails; do not delete the failing chat before collecting its details.

## Local model queue

With one local Qwen loaded, start coding requests in two separate chats. The
second may show that it is waiting for the local model. Stop the waiting task:
it should cancel without interrupting the other chat's current model request.
Record GPU memory and the model server's context/slot configuration if comparing
machines. Total GPU memory includes the desktop and the server's reserved cache.

## Files and diagnostics

Check a generated PDF downloads or previews as a document, an image previews as
an image, and source files remain reviewable. Open Run details/Spectre during a
task, collapse it again, and confirm the final status agrees with the visible
outcome. A displayed heartbeat or model output alone is not a completed task.

## Reporting a failure

Include the exact prompt, expected/actual behavior, About version, OS/architecture,
bot models, approximate elapsed time and the exported full run record from Run
details. A screenshot helps with UI problems; the run record is needed for
handoffs, Stop, completion and verification failures. Mention whether you used a
fresh profile or upgraded an existing installation. Keep API keys out of reports.
