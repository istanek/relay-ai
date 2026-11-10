# Jev evidence workflow validation — 22–23 October 2026

Validation of work on `codex/jev-evidence-workflow`, based on published 2.2.0
commit `be2471a6b0e2`. The original validation preceded the user's request to
commit, push and merge these fixes. For the later synchronization and preview,
see [current development status](DEVELOPMENT-STATUS-2026-10-23.md).
No new installer or release was produced during this validation.
This record distinguishes native execution, real model calls and controlled
fixtures; none is a general accuracy or reliability guarantee.

## Implementation scope

See [the workflow](../JEV-EVIDENCE-WORKFLOW.md) and
[measurement definitions](../JEV-OUTCOME-MEASUREMENT.md). Startup thresholds remain
unchanged. There is no automatic stronger-model selection, extra startup
orchestrator or new fixed task-request cap. Existing unlimited settings remain
valid. Real browser assertions supplement the frozen task contract; they do not
replace source inspection, project tests or user acceptance.

## Original validated preview (before follow-ups D and E)

The original validated production build is `.release/jev-preview-2026-10-23`, BUILD_ID
`6pyZL6Jn2-CIYCH_RhRp3`, based on the unchanged release commit with local edits.
The prepared-source digest is
`83887d89b8e4dc09ea1d86e0eb900bc268b55e757afd77a8ac958f3596e3f2a6`.
`release-source.json` records the exact staged inputs. All staged runtime inputs
under `app`, `lib`, `electron` and `extensions` matched the checkout hashes at that time.
Subsequent documentation and regression-fixture edits do not alter that build.
The 474-file comparison is recorded in
`tests/.tmp/jev-preview-runtime-identity.json` with zero mismatches.

The final complete native regression run passed **2684 tests, zero failures,
four platform skips** (2688 total, 291 seconds):
`tests/.tmp/jev-preview-confirmed-full-native.log`.
The skips are one POSIX-permissions case and three symbolic-link cases requiring
Windows Developer mode or symlink privileges unavailable to this account.
Production build, TypeScript checks, desktop JavaScript checks and changed-code
lint passed. This regression suite includes controlled fixtures; the actual
service/browser/launcher executions are described separately below.

`Spustit-Relay-AI-Nahled.cmd` initially started this stage; it now selects the
follow-up E build documented in current development status. Close the installed
app before using the preview with your normal profile. No installer was built.
The actual CMD → launcher → Electron path passed native visible-window and
same-window recovery checks in an isolated profile:
`.release/jev-preview-2026-10-23/tests/.tmp/local-launcher-1792707319612/`.

The complete real-service desktop driver passed on this original build:
`tests/.tmp/live-jev-evidence-1792707296617/proof.json`. No provider responses
or application routes were intercepted. It recorded:

- Website parent `mvk3nbx6ujt4gs` and Mia worker `mvk3ngamlcsnu4`: completed,
  with five recorded checks passed, including visible and animated WebGL
  framebuffer assertions. Artifact bytes matched the verification hashes.
  The Website/Open control and source panel were checked in the actual UI.
- Factual run `mvk3odx7s56jgm`: real file read, correct date/stock, actual Jev
  review `supported`; no correction was needed.
- Small-context run `mvk3ofovvym3h0`: completed with 16,384 configured context
  tokens, 8197 bytes of current rows and two prior task journals in the same
  workspace. Its answer correctly retained `Record-0001`, `Record-0118` and
  stock of 24 bags after reading the file. The first actual model request had
  744 output tokens available; the second had 391 and completed in 34 tokens.
  This uses the configured real model,
  not a claim about testing a physical local llama.cpp 16k server.
- Prepared recovery probe: five actual Jev dispatches, including cancellation,
  with authored candidates. Whole-answer recheck, repeated-finding stop and
  Stop passed. It remains separate from autonomous model-generated correction.
- Read-only outcome report: one bound routing decision, one distinct task,
  one completion with recorded declared checks. Parent and worker are not
  double-counted; Jev and task meters are explicitly not added together.
- Installed configuration hashes unchanged; copied encrypted configuration
  removed from the isolated test profile.

The real website screenshot is retained at
`tests/.tmp/live-jev-evidence-1792707296617/verified-website.png`. Its historical
tool-step failure remains visible: Spark first called `verify_task` before
viewing the worker's two screenshots. The runtime rejected that premature check;
Spark then inspected the images and verified successfully. The proof does not
claim every intermediate model call succeeded.

## Reproduction commands

From the checkout with its dependencies present:

```powershell
node scripts/test.mjs --electron-node
node node_modules/typescript/bin/tsc --noEmit
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.checkjs.json
$env:SPARK_BUILD_DIR = '.next-check'
$env:SPARK_LIVE_JEV_EVIDENCE = '1'
node scripts/live-jev-evidence.mjs .release/jev-preview-2026-10-23
```

The last command deliberately uses the actual configured services in an isolated
profile. The prepared-candidate probe is included, not silently substituted for
the autonomous website/factual/small-context scenarios. Runtime build commands
were `next build` with `SPARK_BUILD_DIR=.next-check`, followed by
`node scripts/bundle.mjs` inside the prepared stage. The launch test ran
`node scripts/ui-local-launcher.mjs` from that clean stage, with
`SPARK_UI_LAUNCHER` pointing to the checkout's actual CMD file.

## Native browser execution

`scripts/check-browser-acceptance.mjs` ran actual Electron 44.4.1, Chromium
152.0.7977.78 and Node 24.21.0 on Windows x64 with software WebGL. All ten
scenarios passed their expectations: ordinary HTML, loaded images, hidden-image
rejection, text-only and CSS-only rejection, clipped geometry rejection, static
GLSL drawing, CSS movement not mistaken for GL animation, real animated GLSL
and Stop. The Stop observation was 158 ms; this is one observation, not a timing
guarantee. All verifier windows were removed afterward.

Raw local proof: `tests/.tmp/browser-acceptance-proof.json`. The pages are authored
fixtures executed in a genuine browser; no LLM or external provider participates.
Framebuffer assertions observe bounded samples over a bounded interval. They do
not prove subjective design quality, all frames or every requested interaction.

## Actual model and Jev execution

`scripts/live-jev-evidence.mjs` copies only encrypted connection configuration
into an isolated desktop profile, never personal chats. It uses actual configured
Jev and `glm-5.3-flash`, without replacing provider responses or API routes.
The test invokes the real route endpoint and the real conversation/run APIs;
it also interacts with the Settings and delivered-artifact UI.

The first completed autonomous website run on build `Uccq4aFgqdMyjBtqc_Npu`
was `mvk2hsizrq18u1`, with worker `mvk2hxo5cpiov6`. Jev selected Spark/Mia coding
in 519 ms total routing time (507 ms Jev). Both runs completed. The worker
authored `night-coffee.html`; Spark read and verified it. All four recorded
checks passed, including actual changing WebGL framebuffer samples. The Website
delivery and opening its source panel were checked in the real desktop UI.
The task ledger recorded 22 requests; the separate five-request Jev meter
overlaps task accounting and must not be added to that total.

A separate autonomous Spark run `mvk2j3ktj7zs8b` actually read an authored local
document, returned its correct date/quantity and received a supported Jev review.
It required no correction. These are test documents, not claims about a real
product. Proof and screenshot are retained under
`tests/.tmp/live-jev-evidence-1792705371022/`. That overall driver attempt remained
failed because its subsequent helper launch used `require` in an ESM context;
the completed model/UI results above are not relabelled as a wholly passing run.

The separate prepared-candidate probe subsequently passed with real Jev:
`scripts/live-jev-recovery.mjs` read the actual reference file and evaluated an
intentionally wrong answer, a prepared correction and an unchanged repeated
finding. It proved the repair decision, whole-answer recheck, original retention
and repeated-finding stop. A fifth request was cancelled after client dispatch:
no completed judgment or new recovery followed. Remote completion of that
cancelled request is unknown; cancellation is not claimed to undo remote work.
Four requests completed and one recorded AbortError. This is an actual service
test with seeded candidates, **not** an autonomous model-generated correction.
Raw proof is under `.release/jev-evidence-final-2026-10-22/tests/.tmp/`
`live-jev-recovery-1792705470169/proof.json`.

## Failures found and retained

- Initial browser execution exposed uninitialized hidden browser debugger setup
  and inactive animation frames. The verifier now initializes a blank isolated
  document and uses offscreen rendering before inspecting actual page scripts.
- Independent review found that repeated reads, unrelated file reads, verification
  timestamps, sentence order and citation order could falsely refresh a recovery
  fingerprint. Regression cases now bind it to the relevant evidence content.
- The initial full native suite had 2673 passes, six failures and four platform
  skips. All six failures were small-context regressions in `prefix-stability`:
  the new contract schema added 856 bytes, roughly 285 estimated tokens, to each
  model request. Redundant descriptions were shortened: the full schema is now
  1967 bytes versus the original 1972. All browser fields and validation remain.
  All six original failures subsequently passed in the 47/47 targeted native
  run, with unchanged test expectations. A schema-size regression guard was added.
  The next complete suite passed 2680 tests with zero failures and four platform
  skips (`tests/.tmp/jev-final-full-native.log`, 2684 total).
- A further real desktop run on build `-oLHc8HFpMEwmPfKw3Ozm` again completed
  the website, delivery and factual review, but its added 16k/8 KiB scenario
  failed before the first chat-model request. Unlike the fresh-workspace unit
  fixture, it already contained two completed task journals: 2704 serialized
  bytes, about 902 estimated tokens, in the mandatory system memory snapshot.
  Ordinary history compaction could not remove this optional historical input.
  The corrective scope is a recoverable historical-memory projection; current
  user content, persona, SOUL/USER and permissions must remain unchanged.
  The failed proof is retained at
  `tests/.tmp/live-jev-evidence-1792705839606/proof.json`.
- The historical-memory projection then passed its native regressions. The full
  native suite passed 2683 tests, with zero failures and four platform skips
  (`tests/.tmp/jev-validated-full-native.log`, 2687 total). Its actual desktop
  build `W4boDho9uE4456q5nkAR6` dispatched the first 16k request and really read
  the file, but the second request exceeded the estimated minimum input budget
  by 245 tokens. The complete desktop prompt included browser and account
  policies missing from the earlier focused fixture. The original current
  request and full file result are retained; redundant tool descriptions are
  the correction target, not a smaller safety margin or a weakened test input.
  This failed proof remains at
  `tests/.tmp/live-jev-evidence-1792706626688/proof.json`.
- Shortening redundant tool descriptions saved 1534 wire bytes (about 511
  estimated tokens). All 47 tool definitions remained structurally identical
  after removing description fields, and independent review checked authority,
  approvals and tool semantics. The exact second-request reproduction retained
  the whole head, current user request and tool result with 392 output tokens.
  The final real-service run above then passed. Typecheck/lint and 44 targeted
  desktop/context/catalog checks passed after focused reruns.
- Four older pressure fixtures expected every response to remain below the
  full 4096 output ceiling. The smaller catalog legitimately left enough room
  for that ceiling, failing only that fixture assumption. Those four cases now
  include 1776 characters of explicit mandatory persona padding to establish
  pressure. Their assertions and the original 8/10 KiB user-input cases remain
  unchanged. The repeated pressure cases passed 4/4.
- The next full native run had 2680 passes, four failures and four platform
  skips (`tests/.tmp/jev-preview-full-native.log`, 2688 total). Its four
  remaining failures were catalog-size assumptions in older fixtures: two
  compaction cases no longer forced the no-summary regime, a memory-framing
  case no longer needed a compaction envelope, and two images now allowed
  the full saved output ceiling. These failures were reproduced separately;
  they did not discard images, truncate the current request or exceed the
  input/output margin. Corrections are confined to establishing the intended
  test pressure or deriving permitted output from actual input size.
  Both complete compaction/memory files then passed 22/22 and the complete
  output-recovery file passed 13/13; production files were unchanged.
- The live driver initially looked for a Done button on a settings tab which
  uses Close settings, then used CommonJS `require` in Electron's ESM context.
  Both driver defects were corrected; failed proof files remain intact.
- The exact user CMD launcher passed native window visibility and recovery of
  the same hidden window. Its driver was run from the clean stage: running it
  from the checkout correctly refused the checkout's `.env.local` before launch.
  No personal configuration was read by that launcher test. Raw proof is in
  `.release/jev-evidence-ready-2026-10-22/tests/.tmp/local-launcher-1792705890585/`.

## Limits of this validation

Native execution here is Windows x64. No architecture-specific binary dependency
was added, but native ARM64 execution has not been performed. No recommendation
about a cheaper or stronger model follows from these individual task runs.
Shadow comparison remains offline and advisory, with no provider dispatch or
automatic workflow change. Synthetic test passes do not measure calibration.
Installed user configuration is checked unchanged and copied encrypted secret
files are removed from each isolated profile after testing.
