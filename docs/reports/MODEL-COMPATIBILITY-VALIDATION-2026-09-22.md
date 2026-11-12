# Model compatibility checks: validation records of 21 and 22 September 2026

Moved unchanged from `docs/MODEL-COMPATIBILITY.md` on 12 November 2026; the living description of the checks is
[MODEL-COMPATIBILITY.md](../MODEL-COMPATIBILITY.md). These paragraphs record test counts, builds and one measured
model and runtime pairing of those days. One statement no longer holds: `scripts/start-local-fix.mjs`, which
`Start-Local-Fix.cmd` runs, now starts the build in `.next-preview` unless `SPARK_BUILD_DIR` names another.

## Shortlist

From the paragraph on the two selected repositories, reviewed on 2026-09-21:

> Their then-current four-bit weight sizes were 16,464,440,224 and 22,663,387,424 bytes respectively, excluding
> vision adapters. These are remote file metadata, not locally measured inference results. Live sizes are used in
> the app.

Validation of the shortlist: 220 isolated regressions passed; the 18 fit/catalog
checks passed again after tightening the host-RAM guard. TypeScript and production
preview build/bundle passed. The extended `scripts/ui-model-fit.mjs` passed
automatic two-model display, pinned file preselection, no automatic download,
small-GPU, partial/offline/retry behavior and the existing download-warning flow.
App-only light/dark captures were inspected. All hardware/model scenarios used
fixtures, not downloaded models or measured model performance on RTX Spark.

## Image component

On 2026-09-22, an isolated Windows x64 test prepared the 927,607,488-byte F16
projector for `unsloth/Qwen3.8-27B-GGUF`, revision
`4ca720788d1e01f1bff70c033e0d0028fd02e502`, without downloading the existing
`Qwen3.8-27B-UD-Q4_K_M` weights again. Repeating preparation transferred zero
bytes. With llama.cpp `b11065-ce8caa6e6`, the production launcher reported live
vision support and the production provider correctly identified a synthetic red
circle and its white digit 7 (97 prompt tokens, 14 completion tokens). The test
used isolated metadata and stopped its own server afterward. This verifies that
specific model/runtime pairing, not every GGUF model or every image task.

## Local candidate build

The combined local candidate also includes the mail/activity fixes from
`62fa25a`. Its 490 regressions passed; eight image-input/handoff checks passed
again after refining the settings guidance. Production build and TypeScript
passed (`os63gD_71X2RziwGrd_WO`), as did the isolated x64 Electron local-model
UI checks. The existing smoke harness needed the desktop session header required
by the HTTP perimeter. `Start-Local-Fix.cmd` launches the prepared `.next-mailfix`
build after closing the installed app. This is a local build, not a new installer.

## Fit check

Implementation follows the TypeSafe skill's instruction to keep measurements,
arithmetic and policy in code. No probabilistic judgment or additional model/API
dependency is used. Live TypeSafe documentation was inaccessible during this
change; the existing Jev integration remains unchanged.

Validation: 213 isolated regressions passed, including 11 new checks for known and
unknown GPUs, shared memory, busy VRAM, context length, shard accounting, malformed
headers, disk capacity and the explicit download override. TypeScript and production
preview build/bundle passed. `scripts/ui-model-fit.mjs` passed with mocked hardware
and model endpoints, covering smaller-variant selection, stale responses, backend
rechecks, unknown/error states, disk blocking and override reset. App-only captures
were inspected in light and dark themes. No real model download, runtime installation
or inference was used as a test. Mac/GB10 behavior uses fixtures, not measurements
on those machines; this is not a cross-platform benchmark certification.
