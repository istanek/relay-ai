# Relay AI 2.5.0-rc.1 validation

Checkpoint: 4 November 2026.

## Final runtime candidate

Source commit `8f20d71bd6f9af94c029e24c574f8a7bcb6d375d`, build ID
`Y484WNQbXxqVCDaPxm723` includes the native process-probe correction below.

- Full Windows x64 regression rerun: 3,193 tests, 3,188 passed, zero failed,
  five skipped; 318 seconds. Both type checks and lint passed (55 existing
  warnings). The actual self/child process probes returned the same birth
  identity through both old and new methods. Focused lifecycle tests passed.
- Fresh real-model task: Spark, Mia and Einstein all completed on the same local
  Qwen, with 11 registered checks, current-source review and seven independent
  native browser scenarios passing. No check correction was needed. Elapsed time
  was 584 seconds while release packaging ran in parallel; this is not a clean
  latency benchmark. Original source and installed settings remained unchanged.
- The final packaged x64 application passed startup, About, authenticated APIs,
  native images, static/animated WebGL and the Chrome extension download. Upgrading
  a disposable 2.3.0 profile preserved its chat and bot settings. The final x64
  NSIS decoder audit matched all 18,253 extracted files byte for byte.
- Native Windows ARM64: the complete 3,193-test suite ran in four jobs in
  [41886365498](https://github.com/istanek/relay-ai/actions/runs/41886365498):
  3,188 passed, four skipped and one Fixer fixture exceeded its shared one-minute
  run allowance while starting two cold PowerShell commands. Test-only commit
  `aaa8690a5ed400eb98d64eda1e75975537636ffe` allows startup time without changing
  consent assertions. All eight tests in that file then passed natively in
  [41890035047](https://github.com/istanek/relay-ai/actions/runs/41890035047).
  There are no unresolved failures after that focused recheck. The original
  full workflow remains recorded as failed; it is not relabelled as green.
  Native lifecycle prechecks, both type checks and lint passed. These are actual
  ARM64 Node/OS tests with controlled fixtures, not an ARM64 desktop/model run.
  Runtime sources and both embedded guide documents match the installer commit.
- Both installers are delivered locally under `dist/2.5.0-rc.1`. The architecture
  audit passed for 14 native binaries per architecture, matching locked packages
  and complete payload manifests. Actual NSIS decoding matched 18,253 x64 files
  and 18,252 ARM64 files. This is packaging evidence, not ARM64 desktop execution.
- GitLab package downloads and GitHub asset server digests match the delivered
  installers and manifests. Publication verification records the exact source
  tag, asset names, byte counts and SHA-256 values on both services.

Installer SHA-256:

| Architecture | SHA-256 |
| --- | --- |
| x64 | `cc99643520de9153f8449399e7838718951de80a5c410db3f256cacaa5f39807` |
| ARM64 | `bf89526d94c9ad9b42891221d0d82f9a6e6d9522bc93a6606a66a62691f5cce0` |

Local final-source evidence under `tests/.tmp/`:
`release-rc-8f20d71-full.log`, `release-rc-8f20d71-types.log`,
`release-rc-8f20d71-lint.log`, `release-rc-direct-lifecycle.log`,
`release-rc-process-direct-local.log`,
`live-cart-review-all-local-1793810400303/proof.json`, and
`packaged-actual-1793811413214/proof.json`.
The build-stage architecture proof is
`.release/relay-ai-2.5.0-rc.1-8f20d71-build/tests/.tmp/release-arch-proof.json`;
delivery is recorded in `.release/release-2.5.0-rc.1-delivery-proof.json`.

## Earlier candidate evidence

Completed candidate runtime source commit
`53fba1d3908fe2efd20a4cee7d6c2267d5d5ab79`, Next build ID
`RJjDhm1myqlcW_fZL2Z6G`. This candidate is not published. The subsequent native
process-probe correction below requires a newly stamped build and verification.

## Completed on Windows x64

- Full regression suite: 3,193 tests, 3,188 passed, zero failed, five skipped.
  Both type checks and lint passed; lint retains 55 existing warnings.
- A real three-bot task in Electron finished in 279 seconds. Spark coordinated,
  Mia implemented and Einstein reviewed. All three used the same loaded local
  `Qwen3.8-27B-UD-Q4_K_M` through llama.cpp. All three runs completed, the 13
  registered checks passed, and the final source review matched the delivered
  bytes. Seven additional real browser scenarios checked cart totals, reload
  persistence, keyboard focus and mobile overflow independently of that run.
  Configured Jev helpers remained enabled; "all-local" describes the three bot
  models, not every helper request. No provider or run-state mocks were used.
- The actual packaged x64 executable ran outside the checkout with a disposable
  profile: startup, composer, About version/credit, API authentication, native
  image processing, image/browser assertions and static/animated WebGL passed.
  Its Chrome extension download matched the expected bytes. This smoke did not
  send model requests; the separate three-bot run above did.
- Launching packaged 2.3.0 and then this candidate with the same disposable profile
  preserved chat and bot settings. This tests application migration, not the OS
  installation wizard. The personal profile and workspace were not modified.
- The actual NSIS decoder extracted and SHA-256 verified all 18,253 files of the
  x64 installer payload, including Electron executables and native libraries.

The regression suite includes controlled fixtures. It is distinct from the real
model and packaged-app checks above; its count is not a count of live model runs.

## Issues found during release preparation

A fresh Qwen run repeatedly omitted a browser assertion and stopped before its
contract was saved. Validation now identifies the missing field, returns all
invalid browser checks together and keeps repair guidance concise. It does not
guess an assertion or relax completion criteria. The final actual-model run
above passed after this correction. The failed run remains recorded.

NSIS verification initially reported missing files when its own temporary
extraction paths exceeded Windows' legacy path limit. The verifier now uses a
short, isolated temporary root and still compares every extracted byte. No
payload check was disabled.

## Native ARM fixture corrections

Earlier workflows `41868948848`, `41879346197` and `41883426302` exposed cold
PowerShell initialization and assumptions that a background command's first reply
already contained its output. The complete suite is now partitioned into four
native jobs. Fixtures poll the same background process, retain all consent/output
assertions and allow cold startup where they do not test deadlines.

The lifecycle fixture also launched an asynchronous native identity probe before
more than ten seconds of synchronous SQLite setup. That setup starved the probe's
I/O. The fixture now awaits native warmup first. An isolated real-process trial
reproduced the missing identity during starvation and confirmed recovery after
cache expiry. Production unknown/alive semantics and timeouts were retained.
Local affected groups passed 44/44 and 8/8; native final evidence is linked above.
The aggregate audit is `.release/release-2.5.0-rc.1-native-ci-proof.json`.

## Platform and reliability limits

Native Windows ARM64 diagnostics in workflow `41866837146` identified the failure:
`Get-Process` took 27,340ms for the current process and 22,692ms for a child, beyond
the harness's ten-second timeout. The equivalent `System.Diagnostics.Process`
lookup took 333ms and 313ms respectively and returned valid birth timestamps.
The harness now uses that direct lookup, retaining the same timestamp format,
asynchronous timeout and conservative unknown/alive semantics. The new packages
and native lifecycle checks passed; the full-suite result is recorded above.
Cross-build checks are not native execution.
The native helper compile/protocol fixtures are not a measurement of first-use
desktop window-selection/input latency. That needs a real ARM desktop trial;
increasing a fixture deadline does not establish that a UI deadline is met.

This candidate has no newly validated macOS installer. Windows installers are
unsigned. The short successful model runs do not prove multi-hour reliability or
statistically better quality than a single agent. The installed model server
still controls its own KV-cache allocation.

Spectre remains passive diagnostics. An independent process supervisor is a
proposed follow-up, not part of this candidate.

## Evidence retained locally

Raw run records stay in ignored local test output; they are not installer or
repository payload. Relevant files under `tests/.tmp/`:

- `release-rc-candidate-full.log`
- `release-rc-candidate-types.log`, `release-rc-candidate-lint.log`
- `live-cart-review-all-local-1793808901255/proof.json`
- `packaged-actual-1793809471991/proof.json`
- `live-cart-review-all-local-1793807328538/proof.json` (failed earlier run)
- `release-rc-arm-probe-ci.log` (earlier native ARM failure)
- `release-rc-arm-serial-ci.log` (actual ARM command timings)

See the [tester guide](../releases/TESTING-2.5.0-rc.1.md) for repeatable user-facing scenarios.
