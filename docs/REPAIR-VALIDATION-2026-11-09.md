# Relay 2.5.0 repair validation — 9 November 2026

Runtime source: `25d0930d6c21ce094a07be136755770dba132c3e`.
Windows build: `vViY7qi-qstsX_oVaIbqJ`.
Linux ARM64 build: `PQ8nhlDTmgG5oOL-A1ZaE`.

The version remains 2.5.0. The original release tag is retained; repaired
binaries identify their actual runtime source in their manifests. Documentation
commits after the runtime freeze do not imply another binary build.

## What was repaired

Task continuation now retains the user's request and subsequent corrections
through delegation and compaction. Assistant suggestions do not become new
user instructions. The retained reminder stays stable between ordinary tool
steps, and both its size and the actual tool catalog count toward model request
admission. Current source and exact historical evidence remain recoverable.

Development servers use managed background commands tied to their owning run.
Their start, actual tests and shutdown remain recorded. Recognizable persistent
OS task/service creation requires individual approval even in Auto mode. This
heuristic does not sandbox arbitrary executable code. Completion requires
coverage of the user's requested behavior; passing a build alone is insufficient.

Linux adds a compatible compiler pair, CUDA location, startup progress and
durable bounded diagnostics. Missing Nemotron tool/reasoning parsers can be
repaired without replacing explicit settings. The model inventory no longer
imports runtime modules cyclically.

## Final source checks

The complete regression suite ran 3,404 tests: **3,397 passed, zero failed,
seven conditional/platform skips**. TypeScript, checkJs and whitespace checks
passed. Changed-file lint passed with existing/test-only unused warnings.

The first candidate's full suite failed. The runtime import cycle was corrected;
native command fixtures were changed to use the actual Node executable rather
than Electron, and stale tool-description/output-reserve expectations were
updated to match their measured semantics. Stop/uncertain-effect assertions
were retained. The earlier failed suite and superseded packages remain evidence
and were not delivered.

## Actual final Windows x64 coding run

Run `mw9ekaxjvrr8q1` completed in **319.190 seconds** using local
`Qwen3.8-27B-UD-Q4_K_M`, Auto thinking and a 32K context. One actual UI command
started Spark → Mia → Spark. No provider mock, Continue or external steering
was used. The worker's handback remained recorded; Spark reviewed and completed
the whole bounded task.

- Four public HTTP cases and five independent HTTP checks passed against the
  worker's running server and final source. Missing backend configuration
  correctly returned 503 rather than pretending storage was available.
- All 27 model requests retained the complete user brief: 13 owner and 14
  worker requests. Two separate `/apply-template` metadata requests were not
  counted as model completions.
- The owner recorded two compactions, zero provider retries and zero cutoffs.
  Incorrect contract calls and a failed shell command were corrected within
  the run and remain in its history.
- All three protected files were byte-identical. Actual UI reload took 213 ms.
- The worker stopped the same managed command it started. Its Windows Job was
  empty; no owned process, listener, scheduled task or unsettled operation
  remained. The installed personal app and external model were preserved.
- The actual packaged x64 desktop passed authenticated API, UI, native modules,
  image/extension, credential and static/animated browser checks.

Evidence: `tests/.tmp/repair-final2-qwen-20261109/`,
`tests/.tmp/packaged-actual-1794238159825/`, and the frozen source/build records.
The actual x64 and ARM64 NSIS decoders verified 18,287 and 18,286 packaged files
respectively. Windows ARM64 native execution remains deferred by agreement;
payload architecture verification is not a substitute for that test.

## Actual final Linux ARM64 and Nemotron checks

The native package has 18,190 verified runtime files and nine ELF binaries with
ARM64 machine identifier 183. Native module loading, actual desktop/browser UI,
AppImage restart, encrypted credentials and connection persistence passed.
The final source archive was compared to the Windows checkout: all 1,385 source
files match the same commit, with 221 audited runtime line-ending differences.
The two platforms therefore retain distinct source digests in their manifests.

The final AppImage loaded
`nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4` in **360.065 seconds**.
The UI displayed observed loading progress, remained responsive, and the model
returned real text and an automatic structured tool call. Clicking Stop released
the owned model and port. The full focused trial took **444.272 seconds**,
including preservation and cleanup: original weights unchanged, no owned process
remaining, no cleanup/renderer error, and no screenshot warning in this trial.

This host required more than Clang 20: CUDA 13.2 rejected system GCC 16, and
Clang still picked incompatible GCC 16 C++ headers. The successful setup uses a
complete user-local GCC 14.3 toolchain and a user-local CUDA SDK layout exposing
the existing runtime and driver libraries. No system compiler, Python environment
or model weights were replaced and CUDA compatibility checks were not bypassed.

Earlier diagnostics are retained separately: an observer queried a closed app,
a screenshot timed out after model readiness, and an immediate Hyprland
fullscreen test timed out during a transition. Two subsequent actual window
cycles waited for settled native/API/UI state and passed, including Close.
This does not rule out every compositor race. The failed diagnostic runs are
not labeled successful inference tests.

The user's actual Omarchy launcher now opens the new build in the original
profile. A real restart preserved all five connections, encrypted configuration
bytes and bot profiles. Only the compiler pair, CUDA location and previously
missing Nemotron parsers changed. The normal visible app was left available;
no personal model or chat was started as part of deployment. The private backup
remains on that host and is excluded from release uploads.

Evidence: `tests/.tmp/linux-final-20261109-25d0930d6c21/`, including
`personal-delivery.json`, plus `tests/.tmp/linux-window-trace-20261109/`.

## Limits

These are bounded functional tests, not an hour-long endurance result or proof
that every model can finish every project. The earlier incomplete StavSpis
trial remains a failure; its OS scheduled task was removed through scoped
owned-process cleanup. StavSpis has no configured Supabase project, so real
backend document uploads, downloads and archive behavior remain unverified.

Linux x64 and a new macOS binary are not covered by these checks. A macOS build
requires its own native validation. Existing macOS release files are retained.
