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
restoration evidence is documented in [Linux preview](../LINUX-PREVIEW.md).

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

## Final packaged runtime checks

All final runtimes use clean commit
`156e08235df6135ab01a727551ea04dfa6ff0f92`, source digest
`6e92ea18a8ffc838e2b71524ac96fbe652934a01770070dba27397eabf1934ea`.
Windows build: `MKpkdCh3EFyDQm_Ev5RFr`.
Linux ARM64 build: `l0YfLzzFfqBIwtimWDWQ5`.

- Windows x64 actual packaged desktop checks passed at
  `tests/.tmp/packaged-2.5.0-actual-1794155783797/proof.json`: real window,
  authenticated APIs, native modules, settings, browser acceptance checks,
  Chrome extension download and owned-window cleanup. No model was mocked;
  this desktop check made no model calls.
- Windows x64 real local Qwen3.8-27B-UD-Q4_K_M coding run
  `mw822s8ws2jfpx` completed: eight independent assertions, two fixtures
  unchanged, 10 chat rounds, zero compactions, zero renderer errors.
  Reported agent time 33.320 seconds; whole driver 77 seconds. Proof:
  `tests/.tmp/packaged-live-code-1794155826200/proof.json`.
- Linux AppImage restart passed with a real `gnome_libsecret` key store:
  encrypted probe decrypts after restart, bot settings and chat persist.
- Linux ARM64 real local Qwen3.8-27B-NVFP4/vLLM run `mw81s63dl7ktey`
  completed: eight independent assertions, two fixtures unchanged, seven chat
  rounds, zero compactions, zero renderer errors. Reported agent time
  139.945 seconds; whole driver 145 seconds. One provider retry is retained.
  Archive: `.release/refresh-linux-artifacts-20261108/relay-refresh-evidence-20261108.tar.gz`.
- Linux package integrity passed for 18,177 runtime files and nine native ELF
  binaries. Both platform coding tests used isolated profiles; they are bounded
  smoke tests, not repeats of the earlier endurance trial or model benchmarks.

The Linux interactive launcher now uses the final AppImage, preserving its
profile and workspace. A database and launcher backup preceded deployment.
The compositor rejected its legacy close syntax before closing anything;
the idle application's executable and open profile database were then verified
before SIGTERM. Its owned model processes exited. The new app restored the
real Qwen at 32k context in 232.406 seconds and remains running for the user.
Proof: `.release/refresh-linux-artifacts-20261108/deployment-proof.json`.

## Distribution status

Version remains **2.5.0** at the user's request. Previous installers and delivery
proof are preserved in `dist/2.5.0-before-20261108-2e3ab48` and
`.release/release-2.5.0-delivery-before-20261108.json`.
The final architecture audit **passed for both Windows targets**: 14 native
libraries, two helper executables and 18,189/18,188 runtime files respectively.
The production NSIS decoder extracted and byte-verified 18,273 files for x64
and 18,272 for ARM64. The final architecture audit additionally checks native
PE types, locked native package bytes, installer integrity and checksums.
Its proof is `.release/relay-ai-2.5.0-refresh-20261108/tests/.tmp/release-arch-proof.json`.

Delivery/publication proof locations:

- `.release/release-2.5.0-refresh-proof.json`
- `.release/refresh-gitlab-proof-20261108.json`
- `.release/refresh-github-proof-20261108.json`

Native Windows ARM64 execution is deferred to the user's ARM machine by
agreement; Linux ARM64 validation does not replace it. No Linux x64 or new
macOS package is claimed. GitLab's previous package namespace remains available
as rollback evidence; the release's named download links select the new files.

```text
1a356711f8a7df910e9d3f5c8d6fcb51f3e519d16c7267ae5e03ed95c2cb7bd0  Relay-AI-2.5.0-windows-x64-setup.exe
0303c73c5049fb048be7d385a37daef2a3e9c75456cf345d5e8a7488b2ba281d  Relay-AI-2.5.0-windows-arm64-setup.exe
80e6ef810cfd8b4abde4cf9aafc1fe719083383cf1293c8962bf9461acade6d7  Relay-AI-2.5.0-linux-arm64.AppImage
9e85838169039b7796739abb0698c53028f230152d2c5bb1b5c5879539a71aac  Relay-AI-2.5.0-linux-arm64.tar.gz
```
