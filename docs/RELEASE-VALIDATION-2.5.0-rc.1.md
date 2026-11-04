# Relay AI 2.5.0-rc.1 validation

Checkpoint: 4 November 2026. Completed candidate runtime source commit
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

## Platform and reliability limits

Native Windows ARM64 diagnostics in workflow `41866837146` identified the failure:
`Get-Process` took 27,340ms for the current process and 22,692ms for a child, beyond
the harness's ten-second timeout. The equivalent `System.Diagnostics.Process`
lookup took 333ms and 313ms respectively and returned valid birth timestamps.
The harness now uses that direct lookup, retaining the same timestamp format,
asynchronous timeout and conservative unknown/alive semantics. A new native
lifecycle/full-suite run and rebuilt packages are required before publication.
Cross-build checks are not native execution.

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

See the [tester guide](TESTING-2.5.0-rc.1.md) for repeatable user-facing scenarios.
