# What to do next

## Current priorities — 1 November 2026

Use [the current harness roadmap](REMOTE-LINUX-ROADMAP.md#next-implementation-order--1-november-2026)
as the ordered plan for `codex/agent-communication`. The latest
[macOS validation](HARNESS-VALIDATION-2026-11-01.md) confirms basic Stop/Continue
and a separate question/reply exchange, but also shows a worker violating a
known constraint while the final functional tests pass.

1. Make worker scope, instruction compliance and available child failure evidence
   part of the final assessment; distinguish them from functional test results.
2. Keep narrow tasks bounded and improve diagnosis/tool-format reliability,
   especially with weaker local workers.
3. Qualify fresh-folder recovery, Stop of a running managed server, retained
   partial work, restart/compaction and the latest Windows behavior.
4. Add bounded recovery and proactive communication only after those gates.
5. Continue with backend separation, Linux/DGX, private mobile web/PWA and
   optional chat adapters in that order.

The preview installer `2.4.0-spectre.554ad06` includes the Unix cleanup and
browser-shortcut fixes. No public release or merge to `main` is implied by this
development checkpoint. The dated entries below are historical, not current
instructions to stop development or qualification claims for this preview.

## Historical priorities

**20 October 2026 — handoff requested:** the user reports that summarizing the
paired Chrome page still fails, sharing ends, and the agent starts an unrelated
earlier HTML project. Further fixes were stopped at the user's request.
See [the current development handoff](DEVELOPMENT-STATUS-2026-10-20.md) for the
source map, latest failures and limits of the passing fixture tests. This is not
release-ready. Older Chrome connection instructions below are historical.

## After 2.1.0

The four Jev assistance items below are included in 2.1.0, together with Fixer
images and screen sharing. See [release notes](RELEASE-2.1.0.md).

**16 October 2026 - next priorities agreed with the user:** make screen features
common capabilities for every Relay AI bot and standalone Fixer. The items below
are now implemented in the development preview, with the remaining real-device
checks below. This is not a new published release.

**Implementation status:** shared screenshots/live frames for main-app bots and
Fixer, separately granted Windows scroll/click/text/key actions, session scrolling
permission and click/type/key approval by default are implemented, with an optional
explicit grant for those inputs for the current sharing session. Shared images
now supply default context for unaccompanied requests; successful actions request
an immediate result frame and return it to the model. The two sharing controls
are side by side above a preview spanning the composer width. Isolated UI flows pass in both applications. Native
input and physical Intel/AMD Windows checks remain user-controlled; see the
[test plan and boundaries](SHARED-SCREEN-TEST-PLAN.md). Live Jev measured 44
requests across both splits, with one unnecessary routing abstention and no
service failures; see [measured results](JEV-QUALITY-2026-10-16.md). No thresholds
were changed from this small sample.

**19 October 2026 - Chrome tab preview:** **Share screen → Share Chrome tab**
connects a user-selected existing Chrome tab through a locally loaded extension,
preserving that tab's sign-in. The first code pairs the local app/browser profiles
once. Later shares still require opening **Share Chrome tab** in the intended chat
and **Connect current tab** in the extension, without another code. **Forget
pairing** removes that convenience; a different profile or saved-port collision
can require pairing again. No tab or control permission resumes automatically.
Viewing starts read-only; the usual separate control
grant and optional session input apply. Tab input does not activate Chrome or use
native desktop input. Navigation/detach requires explicit reconnecting, normally
without another code. The
isolated Electron CDP fixture verifies real scroll/form input, existing cookie/form
state and unchanged focus, with app-only screenshots. Physical Chrome extension
installation/first pairing, code-free reconnect after restart, forgetting pairing,
ordinary signed-in sites, forms, navigation/revocation and
a freshly exported Fixer still require user testing. Follow the appended Chrome
section in the [test plan](SHARED-SCREEN-TEST-PLAN.md) and the
[Czech/English install guide](CHROME-TAB-CONTROL.md). This remains an unpublished
preview; no version or release status changes here.

1. **Screenshots and live screen sharing for every bot.** Bring the standalone
   Fixer experience into the main composer, using a shared implementation for
   capture, source selection, frame readiness, expiry and stopping. Keep the
   generated bot icons. Check the selected model's image support and offer a
   compatible choice when needed; do not silently switch its model. Sharing must
   belong to the selected source and chat, with explicit handling of bot handoffs
   and chat changes. Do not simply remove the current portable-only route guard.
2. **Window interaction, starting with scrolling logs.** Add scrolling first,
   then clicking and typing, available to every bot through the same tools.
   Reading the screen and controlling it are separate user grants. Show the active
   target and an always-available Stop control; reject input when the target or
   frame is stale, and prevent concurrent agents from controlling it. A handoff
   must not silently transfer control permission. Terminal typing must preserve
   command approval requirements. Jev may recommend a tool, but cannot authorize
   access. Share the implementation with standalone Fixer to keep both products
   consistent.
3. **Verify the common workflow on both architectures.** Test capture, first-frame
   readiness, stop, switching chats/bots, model compatibility and restart behavior
   in both Relay AI and standalone Fixer. Keep ARM64 as the primary test platform;
   also validate x64 on a physical Intel/AMD Windows machine, since the current
   ARM64 host tests x64 through emulation. Automated visual fixtures capture only
   the application's own surface; live desktop checks remain user-controlled.
4. **Measure live Jev quality and latency.** Run the new development and held-out
   fixtures against live Jev separately from mock integration tests before tuning
   decision thresholds. Prioritize mistaken routing, unnecessary handoffs and
   incomplete source reviews, without treating uncertainty as a confirmed error.


## After 2.0.0: Jev decision quality and skill suggestions

**15 October 2026 - all four items implemented for the next release preview.**
See [implementation, evaluation and limits](JEV-ASSISTANCE.md). This includes a
40-case multilingual development/held-out fixture, advisory skill/tool
suggestions, validated choice distributions and bounded external-content checks.
Mock regression and production-build evidence is recorded in the technical
handoff. A new live quality measurement remains separate: do not infer model
accuracy from successful mock calls or lower confidence thresholds without data.

The order below preserves the approved scope. Older dated sections are historical
checkpoints; their open-item statements must be checked against the latest
[technical handoff](TECHNICAL-HANDOFF.md).

1. **Expand decision-quality evaluation first.** Extend the existing
   `scripts/jev-quality.mjs` production-path evaluation and CZ/EN fixtures with
   sanitized cases from the user's failures: Einstein versus Elon, coding
   continuation versus questions about existing code, Fixer versus Mia, explicit
   requests to keep the current bot, and ambiguous or context-dependent requests.
   Include paraphrases, other languages and unchanged control cases. Keep a
   held-out set separate from cases used to tune descriptions or thresholds.
   Compare per-case decisions, mistaken transfers, unnecessary abstentions,
   missing evidence and service failures; measure latency and reported usage.
   Recheck the full set after changes to bot descriptions, questions or thresholds.
   Existing baseline: the 13 October bounded live smoke used 20 calls with matching
   expected outcomes; this is not broad accuracy or confidence calibration.

2. **Add advisory skill/tool suggestions after establishing that baseline.**
   Start by suggesting relevant installed skills or permitted tool groups to the
   working agent. Evaluate a shortlist followed by a more detailed comparison,
   including an explicit no-match result. Keep existing capabilities available
   when Jev is uncertain or unavailable; do not hide needed tools or grant new
   permissions. Measure selection quality and total request latency/token usage
   before considering selective loading. Account for prompt-cache stability and
   local-model context costs rather than assuming fewer tools is always faster.

3. **Evaluate uncertainty and fallback handling.** Test overlapping candidates
   and probability split between similar options. Compare the current confidence
   gates with task-specific probabilities or separate judgments where appropriate;
   do not lower thresholds blindly or sum unrelated outcomes. Preserve the
   distinction between missing evidence, disagreement and service outage. Any
   future fallback model needs its own evaluated policy; generated confidence
   must not be treated as interchangeable with Jev probabilities.

4. **Explore targeted checks for suspicious external instructions later.**
   Assess a bounded advisory check before selected external content is used,
   building on existing source checks and instruction/data separation. Evaluate
   both attacks and benign quoted instructions, false alarms and added latency.
   A Jev judgment never authorizes an action or replaces application access rules.

Code validation remains with the orchestrator and actual tests. Jev remains
advisory and must not resume automatic answer rewriting or repair loops.
These changes do not alter the published 2.0.0 release.

References informing the plan:

- [Kiva's Jev migration experience](https://zenn.dev/kiva/articles/c325f91bd8eab8):
  adapt per-case before/after evaluation, explicit candidate scope, probability
  handling and fallback checks. Its small authored datasets and reported speed,
  cost and accuracy results are external observations, not Relay AI measurements.
- [TypeSafe skill suggestion](https://docs.typesafe.ai/cookbooks/skill_suggestion):
  evaluate shortlist/recheck and no-match behavior as an advisory pattern.
- [TypeSafe confidence](https://docs.typesafe.ai/confidence): distinguish
  confidence from outcome probabilities and validate thresholds on our own cases.

**12 October 2026 — user-test fixes and a research extension.** Coding now renders
one chronological main/worker/review timeline, with explicit pending review and a
durable review request reserve. Acceptance checks reject nested inline PowerShell
and distinguish exit-code success from stdout matching. At the user's request,
Jev also optionally prioritizes existing web search results by snippet relevance,
keeping every result and the provider order on uncertainty/outage. This one bounded
batch is metered; coding skips it and Jev stays advisory. Live relevance accuracy
and startup-Jev accounting remain open. Latest validation and the morning test
launcher supersede older counts below; see [TECHNICAL-HANDOFF.md](TECHNICAL-HANDOFF.md).

**Development after 1.6.0 — 11 October 2026.** The approved next round adds explicit
main/worker coding orchestration, automatic project checks, recorded text diffs with
guarded Undo, a five-task benchmark and repaired Jev front evaluation. Windows ARM64
is the primary target; CI configuration and native-host checks are prepared for one
runner, with actual registration still pending. See the current checkpoint in
[TECHNICAL-HANDOFF.md](TECHNICAL-HANDOFF.md) and its linked implementation notes.
Mock benchmark results are not live model/Jev accuracy measurements. The front fixture
now has explicit labels and retains context/abstentions; auxiliary cost accounting and
representative paid/live calibration remain separate work.
This development round passed 1,253 tests (one POSIX-only skip), TypeScript,
production build/bundle, both real-Electron orchestration/diff checks and all five
mock benchmark tasks. The test launcher and complete evidence paths are in the
technical handoff. Remaining integration work is runner registration and its first
actual GitLab pipeline; live model-quality calibration remains unmeasured.

Release 1.6.0 collects the 11 October changes below. See [release notes](RELEASE-1.6.0.md)
for its final validation. Earlier statements that these changes had no installer describe
their development checkpoints. Release review also fixed manual Read aloud being interrupted
if automatic voice settings finished loading afterward, with a gated UI regression.

Ordered by what it costs to leave alone, not by what is interesting to build. Each item says where
the detail lives; the sections below and the dated findings at the end of this file are the evidence.

**11 October 2026 — kiosk visual adaptation.** At the user's request, the harness borrows
system-font headings, Segoe UI body text, static beveled controls, clearer edges and shallow panel
shadows from Retail Kiosk **v5.0.2**, commit `8c0009cbfd3918656ed79e5df539fb41913400a4`.
The inspected sources were `focus-home.css` and `focus-conversation.css` in the exact tagged
revision, cloned separately under the ignored `.release/kiosk-design-v5.0.2` directory. The
original kiosk checkout was not modified. `app/kioskPolish.css`, imported last by `layout.tsx`,
adapts those mechanisms to the harness's compact navigation, purple accent and light/dark/black
themes. Retail hero/gallery layouts, animations, branding assets and external fonts were not copied.

User feedback on the black theme: the composer's beveled gradient read as a horizontal stripe.
The message composer now uses a solid theme surface; its border and focus state remain visible.

The model download/import journal now uses the existing bounded `replaceFile` retry helper.
The full test run exposed a transient Windows `EPERM` during rename; the fix and a deterministic
file-lock regression preserve the previous journal and model files while retrying replacement.

**11 October 2026 — targeted source checks.** The user requested the next step from the audit:
cited claims are paired with recorded passages and judged as supported, contradicted or not shown.
Missing links and omitted checks stay neutral; Jev remains advisory. A Source checks disclosure
shows each claim and its exact supplied text/provenance. This replaces new global research_grounded
questions, preserving historical receipts. See [mechanism and limits](JEV-TARGETED-CHECKS.md).
The parser and mock tests establish source attribution and routing, not live judgment accuracy.

Validation of the targeted checks and visual adaptation: **1,202/1,202 node tests**, TypeScript,
isolated production build and bundle passed. The extended `ui-jev-review` also passed: source support,
contradiction, insufficient/missing passages, original-answer preservation, reload persistence,
unsafe historical metadata, all three explicit themes, and the opaque sticky-header regression. Local proofs and application-only
captures are under `.release/speech-stream-20261011/tests/.tmp/ui-jev-review/`;
the full unit log is `tests/.tmp/targeted-jev-full-test-final.log`. The parser also retains literal
identifiers, approximations and Windows paths; earlier sources remain available for cited
follow-ups without making ordinary thanks a research task. No real Jev accuracy evaluation or
paid provider calls were performed, and the installed app/profile was not updated.

**11 October 2026 — live speech and advisory Jev.** Automatic speech now receives complete sentences
while the same model response is still streaming; it no longer waits for a completed round. It holds
unfinished text/Markdown, prefetches one audio piece, flushes the final tail, and stops on navigation,
new requests or Stop. Stop and errors suppress the remaining automatic queue; manual Read aloud
still works. The TTS endpoint still buffers each audio response, so provider latency remains.

The user selected **advisory Jev, without automatic rewriting** after the
[new audit](JEV-AUDIT-2026-10-11.md). A concern no longer purchases an extra main-model turn. Review
status/evidence and deterministic file/check repair remain. The audit identifies an incorrect review
unit for appended corrections, flaws in the `--front` evaluation, broad evidence-poor research
judgments and incomplete auxiliary-call accounting. Those evaluation/accounting fixes remain open;
do not run the existing paid front evaluation as an accuracy measurement. The voice bullets below
that propose future per-sentence streaming describe the earlier state and are superseded here.

Validation for this change: **1,175/1,175 node tests**, TypeScript, and an isolated production build
plus bundle passed. `ui-read-aloud` used real Electron audio playback and a local fake voice: the
first sentence played while the same model response was still held open. It also checked Stop
before synthesis completed, buffered responses, queued user turns, navigation, new runs and visible
speech errors. `ui-jev-review` passed with mock providers: a concern preserves the original answer
and issues no corrective model call, including after reopening the chat; deterministic recovery,
Diagnostics and scheduled delivery remain intact. These checks do not measure real TTS latency or
Jev judgment accuracy. Evidence is in `.release/speech-stream-20261011/tests/.tmp/`; this was not an
installer build, and the installed application/profile was not updated.

**Closed on 2026-10-09.** A finished run no longer folds away what it did: the steps stay as one line under
the answer, and the list opens in place. Deleting a chat now says what it leaves behind and offers to forget
what was learned there, which is the finding from 2026-10-08 at the end of this file. Both are gone from the
list rather than ticked.

**Closed since this file was written.** Nothing watched the models: the scheduler's tick now asks
`localServerState()` every thirty seconds, so a local server that stopped is reported when it happens
rather than when somebody opens Settings; a due task whose local model is not loaded waits instead of
being started, failed and counted against its schedule; and a daily check records how long the
installed llama.cpp build has been sitting there, which Diagnostics shows (`checkEngineUpdate`,
`lib/nativeRuntime.ts`). 1.3.0 did the daily backup, gave the auxiliary calls room and
made them say when they were cut off (`truncatedNote`, `lib/context.ts`), got the suite running four
files at a time, and put a run's steps into the transcript while it works
(`app/TurnResponses.tsx`). 1.5.0 added the button that releases a workspace an unconfirmed action
reserved. Those are gone from the list rather than ticked, so what is left reads as work.

1. **Two of the 49 UI checks are red, and neither can run on this machine.** Measured 2026-10-09,
   whole suite, clean tree, `SPARK_BUILD_DIR=.next-check`: **46 of 49**, from 31 that morning.
   `ui-packaged` needs a packaged executable and `ui-real-services` an authorized
   `SPARK_REAL_CONFIG`; both are documented as never executed here. `ui-desktop-feedback` was red in
   that run and is not a third: it had already passed, and `tempWorkspace`'s cleanup threw EBUSY on a
   cache file Electron had not released yet, which replaced its result. Fixed, and the same shape was
   the one red in the node suite the same day.

   **`ui-smoke` passes.** It is in the suite above and green, after the eleven checks that never set
   `LLAMA_MODEL_DIRS` got one. Its own section below is kept because the story in it - a check that
   passes about half the time, and why that was worth saying out loud - is still the right story about
   measurement; the half-the-time part is no longer true.

   **What the six "drift" checks turned out to be.** Four were not drift at all. The model moved onto
   the bot, so `ui-session` waited for a POST to `/api/model-choice` that nothing makes any more, and
   `ui-model-picker` chose a model from a connection that existed only in its own browser mock, which
   `saveBot` then refused. `ui-code-review` asserted that copying code does not open the review panel
   while the panel was already open, because a run that writes a file opens its review by itself.
   `ui-run-activity` built a handoff without the `approved` flag `lib/db.ts` requires, so no bot had
   taken the task over and it then asserted the recipient's answer in the sender's view. Only
   `ui-autonomy` (the task editor is behind "New task" now) and `ui-output-budget` (two
   `.sp-advanced` sections, and a `recover_output` round that did not exist) were the simple kind.

2. **Voice: one measurement left, and only you can make it.** The microphone button, whisper.cpp in
   the profile, silence detection at both ends, a Read aloud button on every reply, and a voice
   provider that is a program rather than a built-in engine. `scripts/ui-dictation.mjs` drives the
   whole chain in the real window, including the Windows synthesiser.

   - **Czech is unmeasured.** Every pinned model is multilingual and the language defaults to
     detecting per recording, but the only accuracy measured here is English: this machine has no
     Czech voice to synthesise a sample with, and nobody's microphone was recorded to make one.
     Dictate a paragraph on `base`, then on `small`, and keep whichever earns its 487 MB.
   - **And the voice that reads Czech back is a download away, not a build.** Windows' synthesiser
     speaks English here; Settings > Voice takes a program, so Piper with a Czech model is
     configuration. Worth doing once and writing down what the arguments were.
   - **Per-sentence streaming**, if reading long answers becomes something you do rather than
     something you tried. Today the whole answer is synthesised before anything plays; Hermes starts
     on sentence one. It is a different shape - a stream rather than a file - and not worth building
     until the file version is in daily use.

3. **The tool catalog decides the hardware requirement, and the requirement is a 16k model** — the
   number is now measured, visible in Diagnostics and guarded by a test. Detail below; what is left
   is a judgement call about whether 16k is acceptable, not a task.

4. **An image costs a flat 4,096 tokens** whatever its resolution (`estimateTokens`, `lib/context.ts`).
   It mattered less when pictures rarely reached the context; 1.5.0 made them flow.

5. **Check the auxiliary budgets on a model that cannot stop deliberating.** The budgets have room
   and say when they were cut off, so the silent half is fixed. What was never done is the
   measurement: a long conversation on such a model, watching for `source: "extractive"` where
   `"reducer"` was expected.

6. **Run `ui-local-models-page` twenty times.** It moved the suite's count between 31 and 32 across
   builds and gave one pass and one failure in two runs of its own. Cheap, and it settles a number
   that has already been quoted wrongly once.

7. **The smaller things** — detail below.

---

## The tool catalog still decides the hardware requirement, and the suite is why

`lib/localWindowMinimum.ts` computes the smallest local window an agent can work in from the
**whole** catalog: 11,628 reserved tokens today, a floor of 13,000. Every tool added raises what
every local model must have, whether or not anyone uses it, and the catalog grows on its own as MCP
servers, skills and Google tools arrive.

**Tried, 2026-10-09, and mostly rejected.** The plan was to generalise what `create_bot` does — join
the catalog only when a conversation asks. That generalisation exists now, named and tested
(`lib/onDemandTools.ts`), and `OUTSIDE_THE_FLOOR` reads from it instead of being the
hand-maintained copy this section used to complain about. What it did not find is much to
generalise:

- `install_mcp_server` (687 tokens) and `install_skill` (260) were in it for an afternoon, and took
  the floor to 12,000. They came out. Bot building can be word-gated because "bot" is the word
  people use; nobody asks to "install an MCP server", they ask to "connect ComfyUI" or "add
  Obsidian", and that list of names cannot be written down. A gate that misses is a capability the
  agent denies having.
- `schedule_task` (479) fails a different test: "shall I run this every morning?" is worth offering.
- `x_search` (327) was not a gating problem at all but a missing one, and is fixed: it ships only
  where it is configured, like `generate_image`. 11,955 reserved tokens to 11,628 — and the floor
  did not move, because it rounds to whole thousands.

**What actually keeps the floor up.** The suite pins the catalog's weight in six places. Removing
one 327-token tool broke nine assertions across five files: scenarios placed on an edge that a
lighter catalog moves them off. Each is fixable by saying what catalog it is measured against, which
is what was done — but it means any serious reduction costs a day of re-tuning context tests before
it can be believed, and that cost, more than any individual tool, is why this has never come down.

**Where it actually sits, and why trimming is not the lever.** 11,628 reserved tokens - 7,179 of
tools, 2,401 of instructions, 2,048 for the run - a floor of 13,000. Local models ship in a handful
of window sizes (8k, 16k, 32k, 128k), so the floor costs nothing until it crosses one: today it is
inside a 16k model with 4,756 tokens left for the conversation. The 8k class would need the whole
thing under 6,976, which with a 2,401-token system prompt means a catalog a third of its size. That
is a different product, not a trim.

So the work was to stop it drifting instead of to shave it. `catalogBreakdown()` is in Diagnostics -
tools, instructions, envelope, the floor, and the five largest tools - so adding one is a visible
decision; and `tests/on-demand-tools.test.mjs` fails when the headroom in a 16k window falls below
2,000 tokens, which is about four more large tools. Seeing the crossing coming is the whole point,
because crossing one is the only time this costs anything.

**What is left is a judgement, not a task.** Either a 16k model is an acceptable requirement, in
which case this is done and the guard keeps it so, or it is not - and then the honest answer is a
smaller system prompt and a smaller agent, decided deliberately rather than by trimming
descriptions one at a time.

## The smaller things

- **Nothing cleans the workspace.** A 128 MB PNG from September sits beside files from mid-September;
  `images/` grows without limit and a generated image may be 24 MB. The workspace browser shows
  what is there, not what it costs. 1.5.0 added a second way for pictures to arrive, so this grows
  faster than it did.
- **Two databases.** The development run uses `data/spark-chat.db`, the installed app uses
  `userData`. That is correct, but someone who tries something in one and looks for it in the other
  sees lost history. The development run could say which one it is on.

---

# The Playwright UI checks: 31 of 49 on 2026-10-07, 46 of 49 on 2026-10-09

**Corrected 2026-10-07, the same day it was written.** This section opened with *"All 49 pass. They
are a gate."* No run ever said that. The loop that produced it printed

```bash
timeout 900 node "$f" > "$S/$n.log" 2>&1; echo "$(printf '%-34s' "$n") exit=$?"
```

and bash expands that line left to right: the command substitution runs `printf`, which sets `$?` to
0, and `$?` is read after it. Forty-nine lines reporting `printf`. One line is enough to see it:

```bash
$ bash -c 'false; echo "$(printf x) exit=$?"'
x exit=0
```

A loop that uses the status (`if timeout 900 node "$f" …; then pass=…; else failed=…; fi`) gives
**31 of 49** against a build of 1.5.0, after the repairs below.

**And "49" was one too many, which does not change any of the above.** It came from counting
`scripts/ui-*.mjs`, and one of those files is `ui-standalone-session.mjs`, a helper the checks import
rather than a check anybody runs. There were 48. `scripts/ui-dictation.mjs` makes it 49 for real, so
the number in this file is now the number of scripts that run.

## What had to be repaired before a run meant anything

1. **The splash window, since 1.3.0.** `createSplash` in `electron/main.js` (commit e63fa02) opens
   before the server starts, and 21 scripts launch the real `electron/main.js` and then take
   `app.firstWindow()`. That is the splash. It closes the moment the app window is ready, so the
   script waits for a control on a page being torn down and fails with *"Target page, context or
   browser has been closed"*. `tests/helpers.mjs` now exports `appWindow()`, which returns the window
   on `http`, and those 21 scripts call it. Nothing about this is flaky: it failed every time, and
   three releases reported it green.
2. **TypeScript resolution.** Run them the way `scripts/test.mjs` runs the node tests:
   `node --experimental-strip-types --import ./tests/register.mjs scripts/ui-*.mjs`. Without the
   loader `lib/db.ts` cannot be imported at all — Node will not resolve `./taskSchema` to a `.ts`
   file — so `ui-diagnostics-tools` dies before it starts.
3. **A tree without a developer `.env.local`.** `ui-agent-browser`, `ui-browser`, `ui-http-perimeter`
   and `ui-run-activity` assert its absence on purpose. The others do not, and silently run the app
   against the author's own endpoints and model folder: `ui-smoke` then finds the folder it was told
   would be missing, `ui-model-picker` counts 7 models where it wants 0. `TECHNICAL-HANDOFF.md`
   already said to run them from a copy of the tree; this is what that line is for.
4. **`SPARK_BUILD_DIR=.next-check`**, as every script's own usage line says. `ui-diagnostics-tools`
   asserts the build the app reports, and `.next-handoff` is not one of the names it accepts.

## What is still red

**Superseded by the 2026-10-09 run, which left two.** `ui-artifacts`, `ui-bot-transfer`, `ui-delegated-routing`, `ui-design`, `ui-diagnostics-tools`,
`ui-jev-review` and `ui-settings-transfer` were repaired and are green. `ui-local-launcher` was
diagnosed and is green. `ui-smoke` is a flake, not a diagnosis. Item 1 at the top of this file holds
the current list.

- **Drift, already recorded in `TECHNICAL-HANDOFF.md`:** `ui-autonomy` (expects the task editor open
  before "New task"), `ui-model-picker` (keyboard selection of a searched cloud model),
  `ui-output-budget` (two advanced sections in Agent settings now), `ui-code-review`, `ui-session`,
  `ui-run-activity`.
- **Needs something this machine does not hand them:** `ui-real-services` (an authorized
  `SPARK_REAL_CONFIG`; it is documented as never executed), `ui-packaged` (a packaged executable).

**None of this is 1.5.0's doing, and that was measured rather than assumed.** The same 49 scripts, the
same repairs, against a build of 1.4.2: **30 of 49**. The two failure lists differ by three.
`ui-keys-at-rest` and `ui-mcp-setup` fail only on 1.4.2; 1.5.0 fixes both — the first because a
built-in MCP server is merged into the list rather than written into `config.env` at startup, the
second because its "no server is configured yet" now names the server under approval instead of
counting. `ui-local-models-page` fails only on 1.5.0, in one run of the suite and not the other, and
one pass to one failure in two runs on its own: the 1.1.0 notes already list it among the scripts that
can fail on a loaded machine, and it is the clearest candidate for the twenty-run treatment that would
settle whether a flake is a flake.

Along the way the comparison caught the one thing that *was* this release's doing.
`ui-attachment-files` failed on 1.5.0 and passed on 1.4.2: its mock answered the picture question to
any request whose history held a tool result, which only now survives compaction. Fixed, and the
detail is in [RELEASE-1.5.0.md](RELEASE-1.5.0.md) — including the one assertion that had to be
weakened for it.

## The one assertion that really was wrong

`scripts/ui-conversation-reset.mjs` line 147 read:

```js
await bot("Mia").click(); await bot("Elon").click(); await clean();
```

Clicking a bot is not "clear the view". `selectBot` (app/page.tsx) opens that bot's last chat, or the
first conversation in the sidebar that the bot owns. In this fixture **every conversation has
`bot_id: "spark"`, and `bot("Elon")` is the bot with id `"spark"`** — so Mia owns none and is
genuinely empty, while Elon owns them all. Switching back to Elon opens one of them.

`clean()` was therefore asserting that the chat is empty while the app was correctly loading another
conversation: a coin flip, measured at 11 passes and 9 failures over twenty runs. The script already
had the correct pattern ten lines above — `clean()` after the Mia click, `waitFor` the content after
the Elon click — and it now uses it. That script passes.

## Four wrong conclusions, in order

1. **"The suite is unreliable."** From three runs, one pass and two failures. Recorded in the 1.3.0
   release notes as the reason the UI checks were not a gate.
2. **"It is a race in the app."** From twenty runs correctly measured, but without asking whether the
   assertion was warranted. Recorded in 1.4.1 and used to choose what to work on next.
3. **"All 49 pass; they are a gate."** From a run whose exit status was never read. Written into this
   section, into the 1.5.0 notes, and into corrections added to 1.3.0 and 1.4.1 — four documents
   wrong from one unread number.
4. Only the fourth pass ran them in a way that could report a failure, and 18 did.

Two lessons, and the second is the expensive one: an assertion that fails half the time is evidence
about the assertion first and the code second — and **a green number nobody read is worse than a red
one**, because the conclusions drawn from it have to be withdrawn too.

## Running them

**Pass `SPARK_BUILD_DIR`.** The scripts name five different default build directories between them,
and a tree that has built several keeps the old ones, so a check run without it can measure a build
from last week and pass against code that no longer exists. That is not hypothetical:
`ui-settings-footer` counted 13 settings sections against a `.next-preview` from six days earlier
while the source had 14, and the green was reported. `buildDirectory()` in `tests/helpers.mjs` now
refuses a build older than the newest file under `app/`, `lib/`, `electron/` or `public/` and says
which file and by how much, so the mistake fails loudly instead of passing quietly.

```bash
# From a copy of the tree without .env.local; node_modules may be a junction, but Turbopack
# refuses to build through one, so build .next-check in the real tree and copy it in.
SPARK_BUILD_DIR=.next-check npm run build

SPARK_BUILD_DIR=.next-check SPARK_PLAYWRIGHT_MODULE=node_modules/playwright/index.mjs   node --experimental-strip-types --import ./tests/register.mjs scripts/ui-smoke.mjs
```

`SPARK_PLAYWRIGHT_MODULE` must point at `node_modules/playwright/index.mjs`. The CommonJS `index.js`
gives `_electron === undefined` through `import()` and every run dies identically at launch, which
looks exactly like a broken suite and is not one.

# Found while building 1.4.2

## An attachment is paid for again on every turn, and can never shrink

Verified against the code, not inferred. A user attached a 350 kB page, it became about 126,000
tokens, and the next question in that chat cost the same again.

| | |
|---|---|
| `lib/context.ts:175` | `messageUnits` re-reads the attachments table and re-inlines `file.text` in full on **every** request build. There is no first-turn-only path. |
| `lib/observations.ts:21` | `archiveIfLarge` has exactly two call sites, both tool dispatch. The excerpting that makes a 2 MB tool result cheap after one compaction step **does not exist for attachments**. |
| `lib/context.ts:178` | User-message units are built with no `pack` callback, so compaction's only lever is dropping the whole unit — message and attachment together. There is no intermediate summarised state. |
| `lib/extract.ts:23` | No cap in tokens or characters on an attachment's text. The caps are byte caps on the uploaded file. |
| `lib/context.ts:548` | Over the ceiling, `prepareMessages` **throws** rather than trimming. The user's remedy is to attach something smaller. |

So the cost of an attachment over a conversation is binary: full price every turn, then zero when the
unit is finally evicted — at which point it is reduced to a ~1,600-byte generic excerpt sharing one
memory budget with every other dropped message (`lib/context.ts:491`). A cliff, not a taper.

**Why it was not fixed in 1.4.2:** giving the user-message unit a `pack` means changing how context is
assembled, which is the path every request takes. A wrong version of that is quiet — no test fails, the
model simply receives less than the user gave it and answers worse. 1.4.2 made the cost visible
(`lib/promptCost.ts`, the attachment chip) so the next round can be about reducing it with the problem
already in plain sight.

**Also open, smaller:** `estimateTokens` (`lib/context.ts:21`) counts a flat 4,096 tokens per image
regardless of resolution, so both the chip warning and the activity line understate an image
attachment. The text path is accurate — measured at 126,535 estimated against 353,721 wire characters.

## What a prompt costs, measured

For anyone sizing this work later. Same model (ThinkingCap-Qwen3.8-27B-Q4_K_M), same machine, cold
cache, 56,606-token prompt, three runs per engine:

| build | prompt reading | generation |
|---|---|---|
| b10360 | 335.7 tok/s | 17.8 tok/s |
| b11457 | 358.8 tok/s | 18.6 tok/s |
| b11461 | 443.3 tok/s | 18.7 tok/s |

The rate falls sharply with prompt size: the same machine read 13,000-token prompts at about 635
tok/s. A figure taken on a small prompt does not predict a large one, and a sample taken while the GPU
is busy with another request measures contention rather than the engine — both mistakes were made and
corrected while gathering these numbers.

---

# Found while building 1.5.0

## Images are carried whole on every turn: resolved 2026-10-07

1.5.0 gave a user message a `pack`, so compaction can excerpt an older attachment instead of dropping the
turn. Pictures were left out of the first version: replacing the image parts of a packed turn with a line
naming the file made `tests/attachment-files.test.mjs` fail with

```
Compacted context still exceeds its budget. Choose a larger context window.
```

— the run refusing to assemble *because* data had been removed from it. That is now understood and fixed,
and pictures are packed like documents.

**The cause was not in the image accounting.** `planContext` decided correctly; `compact()` then threw the
decision away. It rebuilds the selection from a fresh `messageUnits()` call and never re-applied
`plan.packs`, so every unit it rebuilt came back unpacked. Tool observations survived this because
`markObservationsPacked` records their packing in the database, and the rebuild reads it back; a user
unit's packing lives only in the plan, so it was lost. The final check then measured a prompt larger than
the one the plan had sized: measured at `base: 13837` against `est: 26115`, a difference of 12,278 —
exactly three images at the flat 4,096 tokens `estimateTokens` charges for one.

`compact()` now re-applies the plan's packs when it rebuilds (`lib/context.ts`), and
`tests/attachment-packing.test.mjs` has "a packed turn stays packed through a compaction step" so the two
paths cannot drift apart again.

**Still open:** a picture costs a flat 4,096 tokens in `estimateTokens` whatever its resolution, so the
budget is wrong in both directions for small thumbnails and for large screenshots.

## A picture a shell command makes: resolved 2026-10-08

The chips and the panel come from the run receipt's file changes (`lib/receipts.ts`), collected from
the tools that write files. `run_command` reports what a command printed, not what it left behind, so
a render fetched from ComfyUI's HTTP API had no chip and opened nothing.

Closed without a new tool and without lying in the receipt: a run now also records the pictures it
*looked at* (`view_image`), under `viewed` rather than `changes`, and both the end-of-run chips and
`artifactFromRun` read it. The three options weighed before that — a `show_image` tool, folding a read
into `changes`, or having `run_command` report its file effects — all cost more than this and the last
two are still worth considering if the receipt ever needs to describe what a command did.

What is still true: nothing surfaces a file a command wrote unless somebody looks at it. A run that
downloads a picture and never calls `view_image` still shows nothing, which is the right default - the
app does not scan the workspace for new files - but it does mean the agent has to look.

## Deleting a chat looks final and leaves what the bot learned from it — fixed 2026-10-09

Asked by the user, 2026-10-08, after deleting a run and being told its details back by the agent.
A chat that taught something now asks before it goes, names the notes and offers to forget them;
one that taught nothing is deleted without a question, as it always was. The rest of this section is
why, and is still true.

The behaviour is right and the impression is wrong. `agent_memories` keeps `source_conversation_id`
and `source_message_id` as `ON DELETE SET NULL`, so a deleted conversation leaves its memories behind
and only forgets where they came from — which is the whole point of a memory that outlives a chat.
`deleteConversation` also calls `exportAgentMemories()`, writing them out to
`agent/MEMORY.md` and `agent/bots/<bot>/MEMORY.md`. The journal (`agent_journal`) does cascade with
the run, and so do the messages and receipts; the workspace files are never touched.

Nothing in the delete dialog says any of this. Someone who deletes a chat to get rid of what was in it
has not got rid of what was learned from it, and finds out when the agent quotes it back.

Worth doing: say it in the confirmation, and offer "also forget what was learned here" as a checkbox.
Settings → Identity & memory can already remove entries one at a time (`forget`), but only if you know
to look, and the entries are keyed by what was learned rather than by the chat they came from — so
the offer has to be made at deletion, while the link still exists.

## ui-smoke stages a folder-scan failure that only sometimes shows

With the scan staged to fail (`scanFails`, a 500 on `/api/local-models`), clicking **Refresh local
models** is supposed to raise "Could not scan the model folder." Sometimes it does and sometimes
`getByRole("alert")` finds nothing at all. Measured across four runs: the step failed, then passed
with a widened route glob, then failed again with it, then passed with the glob reverted. The glob
was a guess and is gone; what is left is a check whose staging races the page.

The file-row assertion below it was a separate and real drift, and is fixed: rows carry their size,
so an exact name matched nothing.

What to measure next: the requests issued *after* the Refresh click, not the cumulative list, and
whether the button still re-fetches the list or only polls status. A check that passes half the time
is evidence about the check first - that lesson is already in this file, a few sections up.

## Opening a worker chat shows an empty one first

Measured 2026-10-08 while repairing `ui-delegated-routing`. Opening a delegated worker from the
sidebar fetches its snapshot **three** times and shows nothing until a fourth: clicking the bot and
clicking the chat are two navigations, the stale-snapshot guard in `app/page.tsx` drops the first (as
it should), and the transcript lands on the next refresh. For a second or so the panel says "What
shall we work on?" under a header that says a task is running there.

Harmless for a read-only session that live-updates anyway, which is why it is here and not in the
list. Worth a look if the guard can keep the navigation it is about to supersede, or if opening a
worker can reuse the snapshot the parent already has.

## Two tests failed once in three full parallel runs

`approvals-browser` ("Ask mode: requests the page sends by itself are cancelled and counted") and
`keys-at-rest` ("a start that cannot read the store never lets a Settings save delete a stored key"),
in the same run. Both passed alone immediately afterwards, and two further full runs were 1062/1062.
So: 2 of 1062, once in three runs, under `--test-concurrency=4`. Not chased; recorded so that a second
sighting is a pattern rather than a surprise.

## Brána po úklidu tooltipů a hlasu (2026-10-10)

Padesát skriptů (`ui-read-aloud.mjs` je nový), build `.next-preview`. Ve vývojovém stromu
**39 z 50**; jedenáct červených, ani jedna z nich kvůli změně. Po doběhnutí a doměření:
**48 z 50**, zbylé dvě jsou ty, které tenhle stroj nikdy neuměl.

| co padalo | proč | jak to dopadlo |
| --- | --- | --- |
| `ui-agent-browser`, `ui-browser`, `ui-http-perimeter`, `ui-local-launcher`, `ui-real-local`, `ui-run-activity` | `assert` při importu, že v kořeni není `.env.local` (hlídky z 22. 9. až 1. 10., soubory nezměněné) | všech šest **zeleně** v čisté kopii |
| `ui-local-models-page` | ve vývojovém stromu padá opakovaně na zakázaném *Refresh*: test na řádku 542 nastaví `server.loading` a hned na 545 klikne na tlačítko, které je podle `LocalModelsPage.tsx:43` při načítání schválně zakázané. Aplikace čte `.env.local` jako fallback (`configPath()`), takže vidí skutečnou `LLAMA_*` konfiguraci uživatele | **zeleně** v čisté kopii; stejný kód, stejný test |
| `ui-bots-cron`, `ui-mcp-setup` | stroj během nich usnul — Kernel-Power „entering Modern Standby, Reason: Lid“ 14:29:18 → „exiting“ 15:35:58, a přes noc ještě 12 h 53 min | obě **zeleně** samostatně |
| `ui-packaged`, `ui-real-services` | zabalené `.exe` / autorizovaný `SPARK_REAL_CONFIG` | zůstávají, jak tenhle soubor píše výš |

**Čistá kopie `C:\Code\spark-chat-check` je teď poprvé skutečně použitelná.** Měla `node_modules`
jako symlink na hlavní strom; Turbopack takový odkaz odmítá („Symlink [project]/node_modules is
invalid, it points out of the filesystem root“) a build v ní nikdy neprošel — zůstaly po něm dva
zaseknuté procesy `next build` a `.next-check` bez `BUILD_ID`. `npm ci` to nespraví: `playwright`
není v `package.json` a `electron` si nestáhl binárku. Co funguje: zrcadlo stromu robocopy s `/MIR`
(bez `.env.local`), `node_modules` zkopírované doopravdy (928 MB, 30 428 souborů) a build
s `SPARK_BUILD_DIR=.next-check` předaným **jak `next build`, tak `scripts/bundle.mjs`** — bez toho
druhého nemá `standalone` statické JS a renderer se vůbec nehydratuje, takže každé kliknutí v testu
tiše nic nedělá. `next build --webpack` jako náhrada neprojde: generované typy rout v
`.next-check/types/app/api/*/route.ts` chtějí `Request | NextRequest` tam, kde route má `request?`.
