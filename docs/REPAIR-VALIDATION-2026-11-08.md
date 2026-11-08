# Relay 2.5.0 replacement: 8 November 2026

## Reported failures and repairs

The exported run `mw7ztgw45b9o8v` stopped while inspecting a project in the
StavSpis prototype. The page used JavaScript-bound anchors without `href`,
`role`, `tabindex` or inline `onclick`. The isolated browser snapshot omitted
those controls, so the agent guessed unrelated element references and stopped
after repeated unsuccessful inspection. Snapshot discovery now includes visible
pointer-control boundaries, without duplicating their nested labels. Existing
visibility, hit-testing, stale-reference and hidden-panel checks remain in place.

The earlier prototype request followed a planning conversation. Automatic team
selection previously stopped after the first user turn, so a later implementation
request could leave Spark working without the coding workflow. An unassigned
coordinator can now propose its implementation worker in the existing chat.
The confirmation retains the owner and full brief; it does not transfer an
established conversation to another specialist or grant additional data access.

A standalone typed instruction such as `ok, muzes pokracovat` previously started
a new task and cleared the old plan and contract. It now uses the existing
continuation path, retaining the task, original objective, contract and coding
team. Bare acknowledgements and messages containing a different assignment are
not treated as continuation. Stop still requires a subsequent user request to
resume work.

Linux Local models now manages vLLM rather than displaying the llama.cpp UI.
The native Load/Reload/Stop/Cancel, settings, process ownership and restart
restoration evidence is documented in [Linux preview](LINUX-PREVIEW.md).

## Measured source validation

- Full suite: **3,340 passed, 0 failed, 7 skipped**, 348.956 seconds.
  `tests/.tmp/contextual-full-tests-20261108.log`.
- Targeted routing, continuation and browser regressions: 64 passed, 0 failed.
- TypeScript and desktop checkJs passed. Changed-file lint had zero errors;
  `app/page.tsx` retained ten hook-dependency warnings.
- Actual Electron custom-control test failed before the browser fix and passed
  afterwards, including opening the exact unchanged user HTML in an isolated
  copy. Proofs: `tests/.tmp/native-browser-custom-1794154008367` (failure) and
  `tests/.tmp/native-browser-custom-1794154031222` (pass).
- Actual geometry checks passed at
  `tests/.tmp/native-browser-geometry-1794154344333`. The existing progress
  driver initially omitted the production correction-delivery acknowledgement;
  that driver failure is retained at `native-browser-progress-1794154350249`.
  Updating the driver to use the existing production protocol passed at
  `native-browser-progress-1794154393370` (11 clicks and 11 scrolls). No
  production stagnation threshold was weakened.

## Actual model and desktop workflow

`scripts/live-contextual-coding.mjs` used real Electron and the same
`GLM-5.3-Flash-EXL3` endpoint as the reported failure, with no model/API mocks.
It ran in a fresh profile and isolated workspace, from 16:16:53.725 to
16:21:48.990 UTC: **295.265 seconds**, not a long-duration endurance trial.
Preview build: `IJoqenBkojovp02fwkuKc` (uncommitted preview).
Evidence: `tests/.tmp/live-contextual-1794154613721/{proof,progress}.json`,
its archived SQLite profile, workspace and screenshots.

1. Planning run `mw81celqlcmzj0` completed without implementation.
2. A contextual request proposed Mia, received the normal UI confirmation,
   kept the same Spark chat and started a real implementation worker.
3. UI Stop ended owner `mw81ct5408c2x6` and its active worker.
4. Typed continuation created `mw81elc3z92d60` under the same task and frozen
   contract. It completed in 120.316 seconds; Mia's new worker completed too.
5. Independent Chrome checked the actual `counter.html`: correct heading,
   increment from zero to one, persistence after reload and no JavaScript errors.
6. Run `mw81h74jjaov50` used the actual browser to create a project, click its
   JavaScript-bound title and open its checklist in the StavSpis copy. It
   completed in 52.296 seconds. This validates the reported interaction, not
   every feature of the user's prototype.

The original and copied HTML retained SHA-256
`873185f53e47ffc6b37f0abc5dda13050067106f05f104ef328fb4a3c7ced8a4`.
No renderer errors were recorded. The test closed only its isolated application.
Jev was disabled for this trial: routing used the actual selected model fallback.
This trial does not establish Jev's routing accuracy or native Windows ARM64
execution. Unit/integration fixtures and real-model results are separate evidence.

## Distribution status

Version remains **2.5.0** at the user's request. Clean final Windows and Linux
packages, their actual packaged checks, deployment and replacement publication
are recorded below once completed. Previous published artifacts and evidence
must remain locally archived. Native Windows ARM64 execution is deferred to the
user's ARM machine by agreement; Linux ARM64 validation does not replace it.
