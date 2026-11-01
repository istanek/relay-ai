# Harness validation — 1 November 2026

Development branch: `codex/agent-communication`. Runtime source: `554ad06`.
macOS Apple Silicon preview: **2.4.0-spectre.554ad06**, build ID
`_E1lWWRS1exWHBLXCwL5z`. This is a development checkpoint, not a new release
or qualification of unattended operation on every platform.

## Evidence and scope

The user supplied `done.json` for an uninterrupted task and `stop.json` for a
task stopped and then continued. Their saved receipts, retained task histories
and the relevant local records were inspected read-only. Personal exports,
transcripts, absolute workspace paths, endpoint configuration and the profile
database are not included in the repository. The summaries below preserve both
positive evidence and limitations; a model's handback is not executable proof.

Spark, Einstein, Picaso and Fixer used `glm-5.3-flash`; Mia used
`GLM-5.3-Flash-EXL3` through another configured endpoint. These names record the
selected model IDs, not independently verified provider implementations or a
quality ranking. The app ran on macOS; this does not imply that inference ran on
the Mac. This small live sample does not qualify arbitrary weaker local models.

| Case | Recorded result | Timing | What it establishes |
| --- | --- | --- | --- |
| `done.json` | Completed; 7/7 final checks | 8 min 58 s | Five agents participated; persistence flow 8/8 and filtering flow 12/12 passed at the declared server URL. Einstein's question has a coordinator reply and a committed worker receipt. |
| `stop.json`, first attempt | Stopped by the user; coordinator and Mia stopped | 1 min 22 s before Stop settled | Stop propagated to the active coding worker. The worker had not recorded a file mutation or started its server. |
| `stop.json`, continuation | Completed; 10/10 final checks | 10 min 42 s after Continue | Attempt 2 links to attempt 1, retains the same task ID, and completes the unchanged contract after starting the missing server. |

Both final browser flows ran at `http://127.0.0.1:4173/`, with 8 persistence
steps and 12 filtering steps, no recorded runtime errors and no external or
blocked requests. The stopped task has exactly one saved contract version,
created by the first attempt; its payload equals the final exported contract.
Einstein and Picaso were not rerun after Continue. Final managed-server operations
record cleanup by the owning run when each task ended.

The 7-versus-10 totals are not a quality comparison. The tasks froze different
sets of file checks, and the latter includes recorded removal evidence. The
functional browser scenarios are the comparable part.

## Failures, recoveries and limits

- The uninterrupted coordinator receipt has no failures, but Mia's recorded
  finding describes an earlier failed browser check: a decorative checkmark
  contributed to the row's text. She changed it to a CSS pseudo-element, reported
  the correction and obtained passing checks. An empty parent failure list must
  not be described as an error-free team run.
- Continue's first automatic verification failed both served-browser checks
  with `ERR_CONNECTION_REFUSED`; the file checks passed. The resumed worker
  started a harness-owned server and the coordinator's final verification passed.
  The earlier failure remains marked recovered rather than being deleted.
- Both cases used `harness-recovery-stop-test-v3`. Before the stopped task began,
  its `index.html` already matched the first task's final hash. The stopped worker
  had no recorded changes or commands. This tests continuation around existing
  work, not retention of a newly half-written implementation or Stop of a live
  server. Fresh-folder and running-server cases remain required.
- The resumed worker created and later removed `reset.html`, despite the frozen
  **No reset pages; verifier supplies fresh storage** constraint. The prohibition
  was present in the worker's actual input: this was not missing handoff context.
  Cleanup evidence preserves the file's former hash and reason, but does not undo
  the instruction violation. Final functional checks still passed independently
  in verifier-owned fresh storage. Complete instruction compliance did not pass.
- The worker also changed an already passing filter after confusing DOM matches
  with visible-row counts. The production `expect_count` checks visible matches;
  hidden rows were not the cause of the initial connection-refused failure.
  This extra edit and two invalid `update_plan` argument calls show avoidable
  work in a subtask whose remaining goal was to start a server.
- A question/reply exchange is confirmed in `done.json`; `stop.json` contains
  findings, not a question/reply exchange across the interruption. Restart,
  live compaction, uncertain-action recovery, finite-budget continuity and
  latest Windows behavior were not established by these two exports.

## Packaged build and earlier source checks

The native ARM64 package launched in a disposable profile against a mock provider.
All 15 packaged checks passed, including app/menu identity, Team tabs, mock chat,
native image/PDF handling and the restricted Fixer bridge. The test used a mock
keychain and mocked OS folder-dialog results; it did not test the personal
keychain, real provider inference or the user's installed profile.

The DMG integrity check, deep/strict code-signature verification and all 18,007
runtime file hashes passed. It has an ad-hoc signature and no Apple notarization.
Preview-only identity, version, profile/workspace and packaging changes are
recorded separately from the base source. Local package proofs live under
`dist/spectre-preview-20261101/`; generated installers are not Git source files.

The Unix cleanup correction at `b8be43e` had 48 passing targeted tests, one
Windows-only skip, and 12/12 workspace tests on Electron's Node. The browser
shortcut correction at `554ad06` passed type checking and changed-file lint
(zero errors, ten existing warnings). The full 2,810-test passing suite belongs
to the earlier `80614cc` recovery slice, not a new full-suite run for this package.

## Next qualification

Follow [the prioritized roadmap](REMOTE-LINUX-ROADMAP.md#next-implementation-order--1-november-2026)
and [the manual recovery procedure](harness-recovery-test.txt). Use a different,
initially absent folder for every independent case. Stop only after the managed
server is confirmed running when testing process cleanup; verify its shutdown,
then Continue in the same chat and verify the retained task and contract.
Repeat that case on Windows before qualifying the latest changes across platforms.
