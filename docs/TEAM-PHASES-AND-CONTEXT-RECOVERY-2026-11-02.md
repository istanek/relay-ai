# Team activity and interrupted file repair — 2 November 2026

## Reported behavior

The Team footer stayed on Work during actual verification. Its projection inferred
Review only from a completed coding worker, so consultations and a single bot's
checks were missed. That same inference could leave Review selected after a bot
resumed implementation. Terminal unsuccessful runs retained a working stage.

The selected-agent detail also lacked a collapse control. The generic terminal
label “Review needed” confused an ended run with active orchestrator review or
a pending human approval.

## Team activity changes

- Persist optional semantic activity alongside the existing technical health
  phase. Stages come from executed tool identities and actual review operations,
  not display-label matching or elapsed time.
- Assignment, implementation, returned-result review and verification can change
  the stage in either direction. Receiving a worker result is recorded separately
  from the worker merely finishing. Failed assignments return control to Work.
- Done requires a completed root with no recorded active descendant. Stop and
  unsuccessful terminal outcomes clear active highlighting.
- The footer explicitly describes the overall task. The selected bot's details
  can be hidden or shown; selecting another bot reopens its details.
- Active review names the reviewing owner when appropriate. A terminal
  `needs_review` is “Needs attention”, with an explanation that the run has ended
  with unresolved checks or findings. Human approval remains a separate state.

This is a current-activity indicator, not a completion percentage. Brief stages
may occur between two polling updates. It does not force every task through
every displayed stage.

## User repair run

The supplied `run2.json`, run `mvzo1zrkjklhoz`, records a direct Mia attempt using
`glm-5.3-flash` on GB300: 21 rounds, 25 tool calls, six compactions, about 73 seconds,
and an unlimited request allowance. It ended in `needs_review` due to repeated
inspection without new evidence, not a request limit or a pending approval.

The recorded HTML had no script, two opening body tags and truncated product
image references. Mia generated two images and copied five images into the demo,
but never edited the HTML or ran a browser check. Its final claim that nothing
changed was therefore inaccurate: the HTML remained unchanged, but images did not.

An omitted archived read could still suppress a new read of the same bytes.
Meanwhile, the progress guard retained recalled-page coverage throughout the
run, independently of compaction. Exact per-request page eviction is not present
in this export; its timing is inferred, not directly proven by the receipt.

Recorded successful artifact writes now join bounded compaction provenance.
They remain partial changes when the overall task fails; they do not prove task
completion or enumerate arbitrary command side effects.

Duplicate-read suppression now requires equivalent source bytes to remain
visible and unpacked. An omitted or packed read returns exact bytes again,
including a requested line range. The host can identify reacquisition of an
evicted archive page as well. Progress accounting treats that as restoration,
not new evidence: at most four nonoverlapping restorations totaling 32 KiB per
run do not add stale-inspection strikes. Canonical file/hash/byte ranges prevent
renamed handles, overlapping ranges or repeated compaction from renewing this
allowance. The latest tool group retains its existing context-budget protection;
no extra permanent prompt prefix or global reset of the repetition guard is added.

The first real GLM rerun on an isolated copy uncovered a separate existing crash:
`obs_recall` of an image returned attached pixels rather than a `text` field, but
the progress tracker attempted to hash that missing field. Run
`mvzoo7660lk700` failed before editing the HTML. Evidence is in
`tests/.tmp/live-context-repair-1793649583936/proof.json`; this attempt is not a
successful end-to-end repair claim.

Image recall now supplies the SHA-256 of its stored image bytes. Progress tracking
distinguishes image and text results, ignores malformed or empty recall results,
and deduplicates repeated image handles by that hash. It does not hash an absent
text field. The hash identifies stored bytes, not canonical pixels across
different image encodings.

The v3 real GLM repair (`mvzoykwmih4sws`) then edited the HTML and reached browser
tests, but did not finish: 150 rounds, 152 tools, 17 compactions, about 248 seconds
before this isolated test's closing-summary time reserve. Its last verification
was 16/18. The frozen browser criterion required `.drawer.open` on a fresh page,
although the drawer opens only after a click. The independent HTML artifact check
reported the same failure. The current verifier performs no setup clicks and
does not reuse the interactive browser session, so repeated interactive tests
cannot make that criterion pass. Evidence:
`tests/.tmp/live-context-repair-1793650059351/proof.json`.

This rerun also exposed repeated interaction suites after compaction: the
previous provenance kept action counts rather than actual observed outcomes.
Failed `verify_task` results were absent from it because their tool state is
`error`, despite containing valid structured verification evidence. A separate
misleading browser delta reported “no visible change” when only text and control
changes were compared; CSS color changes could still have occurred. These are
corrected in the next source revision; the failed criterion is not silently
discarded or made to pass by changing the intended default UI.

That revision preserves valid failed verification records and short observed
outcomes from different controls on the run's own workspace page. Records retain
source message IDs, browser session and the preceding file-mutation identity.
Typed values, remote-page text, large payloads and image data are excluded. The
compactor tries complete ledgers bounded to 4800/3000/1800/1000 characters within
the existing optional budget; it does not truncate JSON or displace the latest
tool result. A successful action is never promoted into an acceptance pass.
The tool catalog and failed browser evidence now explain the fresh-page boundary;
the interaction delta accurately says pixels were not compared.

An independent actual Chrome test of the v3-produced HTML passed images, CTA,
filters, add-twice, quantity changes, removal, visual theme changes and nondefault
cart/theme persistence across reload. There were no console/page/request errors
and the artifact bytes remained unchanged. The initial drawer was correctly
closed. Evidence: `tests/.tmp/artifact-independent-1793650059351/proof.json`.
This confirms artifact behavior, not successful completion of the v3 agent run.

A separate actual Electron test changed theme pixels while text and controls
remained identical, then proved the independent verifier does not inherit the
interactive session's open drawer or saved theme. Evidence:
`tests/.tmp/browser-evidence-boundaries-1793650746218/proof.json`.

## Final live repair and preview

The v4 real GLM run `mvzpjoc8c9kiyn` completed successfully on the same original
13,166-byte HTML and five existing PNGs, with the same GB300 connection,
`glm-5.3-flash`, 32k context, 16k output ceiling and test time allowance. It took
about 125 seconds, 69 model rounds and 76 tool calls, with nine actual compactions
and zero system-head changes. It performed 50 browser calls, including 32 clicks
and five opens, and the final recorded verification passed 11/11 checks (the
answer quotes an earlier 9/9; two screenshot artifacts were subsequently added). No images
were generated or downloaded. The native UI had no renderer errors. The installed
configuration and the user's original workspace remained unchanged. Evidence:
`tests/.tmp/live-context-repair-1793651045914/proof.json`.

This is one successful task replay, not a guarantee for every model or a benchmark
of latency improvement. In-session reload persistence is what the agent tested;
this does not establish persistence after closing Relay's temporary browser.
The final text gives the relative preview path in code rather than a Markdown
link, so the final-text clickable-link requirement was not fully satisfied.
Six recoverable browser errors occurred during interaction testing. These are
not a claim that every intermediate click succeeded on the first attempt.

The last persisted compaction used a 1779-character evidence ledger with actual
CTA/theme/screenshot/reload observation IDs, the correct session and last HTML
mutation identity. A failed 7/9 image check led to real HTML changes and a retest.
Historical compaction envelopes are not retained individually, so the exact
failed-check snapshot from that moment is established by regression coverage,
not by retrospectively reading the final live envelope.

The final v4 artifact was independently retested in actual isolated Chrome:
all five images, CTA, all filters, add-twice, quantity changes/removal, and
nondefault cart/theme persistence passed with no console/page/request errors.
Its initial drawer stayed closed, no test-only default-opening branch was found,
and artifact bytes remained unchanged. Evidence:
`tests/.tmp/artifact-independent-1793651045914/proof.json`.

The local preview is `.release/relay-team-phases-preview-v4`, build
`qPJqrwlbF1aO07sM2Y7zt`. Both `Spustit-Relay-AI-Nahled.cmd` in the repository and
`C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd` select it. The actual launcher
exited independently while its isolated Electron app remained running. All 19
changed runtime source files matched the prepared build by SHA-256. Close the
older app and reopen with the launcher to use this build; no installer was made.

## Validation

- Consolidated final-source regression selection: 219 passed, zero failed or
  skipped (`tests/.tmp/team-context-v4-regressions.log`), including context
  projection, file/image recovery, Team phases, dispatch/completion and browser
  verification. The tight 32k/16k-reserve case selects a smaller complete
  evidence ledger while retaining the newest source bytes.
- Recorder and Team snapshot: 26 passing checks.
- Dispatch, completion and coding orchestration: 58 passing checks; an additional
  refused-assignment regression passed after those checks.
- Generic activity labels: 21 passing checks.
- Source and artifact-write provenance: seven passing checks.
- TypeScript and checked desktop JavaScript passed for the Team changes.
- Actual Electron/model run `mvzo7qd9esmp71` used Spark, Einstein and Mia and
  completed a local page with browser clicks and verification. The real activity
  endpoint and rendered footer showed Work → Review → Work → Review → Done.
  Evidence: `tests/.tmp/live-team-phases-1793648821740/proof.json`.

That first live driver subsequently failed an assertion because it looked for
the consulting Einstein in the export's coding-worker-only list. The actual
Team snapshot records Einstein's completed consultation. This was a test-driver
scope error.

The corrected driver passed on the v2 production Electron build with actual
Spark, Einstein and Mia model calls. Run `mvzonvk2m7eja6` completed its local
counter page and browser/acceptance checks. The visible footer and activity API
showed Intake, Work, Review, repeated Review/Work transitions, then Done. The
native Done screenshot shows the green stage. Collapsing the selected bot's
details reduced its height from about 198 to 56 pixels while preserving the
overall footer; the button and selecting another bot both reopened the details.
Stopping another real model request (`mvzoq9fnah3knn`) produced Stopped with no
active stage. There were no renderer errors and the installed configuration was
unchanged. Evidence: `tests/.tmp/live-team-phases-1793649580893/proof.json`.

Assign was too brief to observe in this live sample. Review-to-Work establishes
stage reversal, not that a repair was necessary; the historical proof's
`reviewThenRepairObserved` field has that narrower meaning. The driver now calls
it `reviewThenWorkObserved`.

No installer or remote release is part of this change. Native ARM64/macOS runtime
validation is not established by the Windows x64 tests.

## Separate UI proposal

The user proposed one Team chat for a multi-bot task: a persistent orchestrator
stream, expandable participant contributions, one shared task lifecycle and one
team-wide Stop. Direct bot chats would remain available for direct requests.
This is a proposed next interface step, not implemented by the Team footer fix.

The subsequently supplied Super-agent article supports this separation, but its
global Router and the coordinator/reviewer of an individual coding task are
different responsibilities. Future Team chat work should retain actual code
review, isolate worker contexts and route task-bound follow-ups without another
unnecessary model classification. Long operations should expose asynchronous
job identity and results so the coordinator remains responsive. An external
progress monitor must never restart work after explicit user Stop. Cloud/edge
execution and proactive event subscriptions are later work, not enabled here.
The article's synthetic scheduling experiments are not evidence of improved
real coding quality; Relay still needs actual task and failure-recovery tests.

The smallest implementation would introduce an explicit `direct/team` conversation
mode and a stable coordinator identity, then project existing consultation and
coding child runs into expandable contributions in the root chat. Worker model
contexts and per-bot account permissions remain isolated. `conversations.bot_id`
currently serves sidebar ownership and changes on handoff; Team assignment must
not reuse that mutation or `botConversationTurns` filtering to split its stream.
Existing direct chats should retain their behavior without automatic migration.

Relevant implementation areas are `app/page.tsx`, `app/TurnResponses.tsx`,
`app/CodingWorkerActivity.tsx`, `app/WorkerResults.tsx`, conversation APIs and
`lib/botConversationView.ts`. Contributions must use actual parent run/tool-call
identity. A worker's completion is a returned contribution, not overall completion.
Use existing task cancellation rather than a second lifecycle controller: Stop
must cover descendants and prevail over late replies. Pending worker approvals
must be actionable from the root stream and name the actual bot and action.
New requests and explicit Continue retain their separate task/attempt semantics.

Required live scenarios for that future milestone: consultation → implementation
→ review/repair → one final delivery; a follow-up redesign in the same chat;
history restoration after restart; Stop during parallel work and a late result;
and an independent direct Mia chat that stays unaffected.
