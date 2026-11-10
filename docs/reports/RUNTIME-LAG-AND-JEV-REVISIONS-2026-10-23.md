# Visualizer slowdown and Jev answer revisions — 23 October 2026

## Report and observed runtime

The user reported severe desktop lag and a pointer moving without touching the
mouse while creating the music visualizer. The incident resolved by itself.
The running app was the local `jev-preview-2026-10-23` production preview,
Electron 44.4.1 on Windows x64, using the external `GLM-5.3-Flash-EXL3` endpoint.

The actual visualizer run was `mvkmgcd3ljrdsn`, with coding worker
`mvkmhxk5mvpqk1`, between 07:01:40 and 07:06:47 UTC. Read-only inspection of
the installed database and log showed file writes/reads, browser open and
screenshot, source/image inspection, and verification. There were no native
screen-control or MCP calls in these runs. The `write_file.verify_command`
only read the generated file and checked strings with Node; it did not run
the generated page or send desktop input. The page itself ran in the local
Chromium browser and verifier.

The requested browser assertion was `webgl_rendered` for `canvas`. An earlier
invalid standalone `animated` assertion was rejected, and the model removed
it. This particular run did not verify animation as an acceptance criterion.

After the incident, sampled process CPU and available memory did not show
system-wide saturation: about 30 GiB RAM was free on a 64 GiB system. The
app GPU process used approximately one quarter of one CPU core during a
three-second sample; the machine has 32 logical processors. These are
post-incident samples, not measurements of the incident. The inspected Windows
System warning/error events contained no display-driver reset record in the
two-hour window. That does not rule out an input or graphics driver problem.

## Confirmed verifier inefficiency, unconfirmed incident cause

The original probe hooked all page WebGL contexts whenever any browser
assertion was present. Every draw could query GPU state, and every 100 ms per
context it read nine framebuffer points both before and after a draw. It kept
doing so even after establishing a non-animated drawing assertion. The
visualizer has a continuously running full-viewport WebGL2 shader, so this
extra verification work was relevant to this run.

This is a concrete avoidable source of local graphics overhead. It is not
proof that the probe caused the reported desktop stall, and it does not
explain autonomous physical pointer movement. The verifier does not invoke
the native input bridge. The actual incident has not been reproduced.

## Duplicate answer report

The subsequent real run `mvkmr0a3s771tz` contains the reported two Spotify
setup explanations. A missing-source review requested evidence gathering and
a complete revised answer. The original answer was retained as designed, but
the presentation left both complete versions expanded and printed the
internal recovery explanation between them. The final run remains
`needs_review`; a revised answer must not be portrayed as verified merely
because it is newer.

The requested presentation distinguishes **Correction after Jev review** from
**Revised after Jev review**. Superseded versions remain inspectable in a
collapsed section. Evidence gathering alone does not establish that the
original answer was factually wrong.

## Coding worker and reviewer visibility

The Team activity panel previously attributed the hosted coding conversation
to its owner (Mia), which omitted the actual reviewer. Once the viewed task
finished and was marked read, the panel could appear empty.

The conversation API now projects both identities from the actual parent run,
its pinned coding configuration and latest implementation attempt. During
implementation the worker says **Coding** and the reviewer **Review pending**.
After handback the worker says **Implementation returned** while the parent
says **Reviewing**. Completion, approval, Stop and partial/failed attempts keep
their actual distinct states. Names come from the recorded participants rather
than hardcoded Spark/Mia labels. A subsequent ordinary question in the same
chat does not inherit the previous coding workflow.

Both roles appear beside Team activity and inside its panel. A read, completed
current coding task remains visible as context without adding an unread result
or a second working task. Hidden worker conversations still open through their
parent task. The projection uses metadata SQL, with no model calls or artifact
hashing during polling. At narrow widths the compact trigger opens the panel
containing both roles.
The bot selector uses the same participant states, aggregated across tasks:
waiting for review does not display a working dot, and an implementation that
has been handed back no longer inherits the parent reviewer's active state.
An unrelated active task or approval for that bot still takes precedence.

## Validation and delivery

The verifier now observes only canvases relevant to requested WebGL assertions.
After a static drawing proof succeeds it stops reading framebuffer pixels. An
animation check can request one further bounded observation period. Failed
sampling attempts also consume the limit; image/visibility assertions install
no WebGL hooks.

Executed checks:

- 55 focused native regression tests passed, including eight resource-probe
  cases. A 10,000-draw static test uses 18 pixel reads total, and the animated
  case uses 36. These are controlled regression cases.
- Eleven authored scenarios passed in actual Electron/Chromium, including
  rejection of static/CSS-only animation claims and Stop with no verifier
  windows left behind. Evidence:
  `tests/.tmp/browser-acceptance-resources-proof.json`.
- The user's actual `music-visualizer.html` was copied into an isolated
  temporary workspace and rendered in native Electron WebGL2. Its requested
  `webgl_rendered` assertion passed in one sampling attempt with 18 pixel reads,
  no page errors or external requests, and no leaked verifier window. No audio
  capture, OAuth, physical input or model inference was invoked. The original
  file's hash was unchanged. Evidence:
  `tests/.tmp/music-visualizer-resource-proof.json`.
- The combined answer-revision, response-presentation, chat projection,
  recovery and UI registry regressions passed 61/61 using Electron's native
  Node runtime. Evidence: `tests/.tmp/jev-revision-final-native.log`.
- Sixteen coding activity and notification regressions passed against actual
  temporary SQLite databases and the production conversation route. They
  cover review handback, repeat implementation attempts, approval, Stop,
  terminal failures, snapshot identities, continuation and a subsequent
  noncoding question. These tests deliberately prepare lifecycle states;
  they do not constitute an autonomous model/UI test. Evidence:
  `tests/.tmp/coding-activity-native.log`.

The recorded-run replay on intermediate stage C passed in actual Electron:
one current answer, highlighted revision label, original collapsed but
expandable, unchanged terminal status and identical behavior after reload.
Dark mode was selected through Settings, saved through the real preferences
API and checked after another reload. Only the reported run's rows and its
user-message anchor were copied into an isolated profile; there were no new
model calls or copied credentials. The installed source rows remained
unchanged. Evidence:
`tests/.tmp/jev-revision-recorded-1792741279058/proof.json`.

The first actual coding activity run on stage C also completed with a real
`glm-5.3-flash` model and actual parent/worker dispatch, file write, parent
read and verification. Both role transitions were captured in the header and
activity panel. Visual inspection then caught a separate inconsistency: the
existing bot selector still attributed the parent run's working state to Mia
while Spark reviewed. That requires the same participant-based projection in
the bot selector before delivery. This intermediate evidence is retained at
`tests/.tmp/live-coding-activity-1792741213480/proof.json` and is not a claim
that the entire activity UI was correct.

After correcting the selector, the final stage D was built and tested:

- **Actual coding UI:** `scripts/live-coding-activity.mjs` submitted the task
  through the composer and Send button. Real parent `mvko5y65wyo8ua` dispatched
  worker `mvko60povus0on`; both completed. The parent read the returned file and
  ran `verify_task` after worker completion; the delivered artifact hash matched
  the actual file. Header, panel and bot menu all showed Mia working/Spark
  waiting, then Mia returned/Spark reviewing, and finally completion. During
  review Mia had zero working icons and Spark one. No provider or route mocks
  or prepared run states were used. This was an explicit coding route, not a
  test of automatic Jev classification. No personal chats were copied. The
  installed configuration remained unchanged and cloned credentials were
  removed after the test. Evidence:
  `tests/.tmp/live-coding-activity-1792741760696/proof.json`.
- **Actual recorded revision UI:** the same production run replay passed again
  on D, including original/revised text, expansion, reload, saved dark mode,
  preserved `needs_review` and unchanged source rows. Evidence:
  `tests/.tmp/jev-revision-recorded-1792741761207/proof.json`.
- **Focused regression checks:** the extended bot/activity set passed 21/21,
  including multiple simultaneous tasks and a new send before its SSE run ID
  arrives. TypeScript checks passed. Changed-code lint had no errors; existing
  hook warnings in `app/page.tsx` and the portable page remain. Evidence:
  `tests/.tmp/bot-activity-native.log`.
- **Build identity:** production Next build and bundle succeeded. Build
  `Th31StoUB3b_IpKjiK9R7` in `.release/jev-preview-2026-10-23d` has source digest
  `753fa05deac4457c40884b9c78abce4083f42885e2b1af588c4b1ff514c0d58e`.
  All 500 runtime files compared with the checkout match, excluding only the
  deliberate stage tracing-root configuration. Evidence:
  `tests/.tmp/jev-preview-d-runtime-proof.json`.

`Spustit-Relay-AI-Nahled.cmd` now launches D. Close the running app first;
existing instances keep their old loaded code. No installer or release was
created. Native execution was Windows x64; ARM64 was not executed on this
machine and no architecture-specific dependency was added.

None of these results establishes the cause of the physical pointer movement
or reproduces the original desktop slowdown.
