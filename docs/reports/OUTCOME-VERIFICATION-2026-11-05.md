# Outcome verification follow-up — 5 November 2026

The preceding [model comparison](MODEL-COMPARISON-2026-11-05.md) exposed a
misleading interpretation of successful checks: reading all sources and creating
a CSV did not establish the CSV's correctness. This follow-up separates the
recorded check scope from the run's execution status and exercises actual value
assertions in the existing verification/repair loop.

## Production changes

- `verify_task` describes the scope of its executed checks. Source access, file
  presence, parsing, decoding and syntax checks are explicitly basic checks.
  Text assertions, commands and browser assertions remain limited to what they
  actually test; even a passing command is not a general correctness guarantee.
- A finished run with artifacts and only basic checks, or no recorded checks, shows **Finished · output
  not verified**, outside collapsed Run details. Older receipts get the same
  explanation from their recorded checks. This does not rewrite history or
  request another attempt of a legitimately narrow existence-only task.
- Instructions emphasize requested outcomes, source-to-output comparisons and
  incremental results. They replace existing wording rather than adding a large
  permanent prompt. The 16k context regressions retain their original minimum
  response-space assertions.
- A real Qwen repair attempt found a schema mismatch: `objective` was optional
  in the advertised contract tool but required during execution. Qwen repeated
  the same rejected call seven times. The stable schema now requires the goal;
  verification extensions repeat it unchanged. Older extension calls may omit
  it, while a supplied replacement goal is rejected. No automatic retry or
  request-budget rule was added.

The implementation uses the existing acceptance commands and repair loop. It
does **not** add a CSV-specific production validator, infer arbitrary task
semantics from natural-language criteria, or make a second model's agreement
proof of correctness. General completion assurance still depends on adequate
acceptance tests. Missing outcome tests are disclosed, not silently invented.

## Real desktop protocol and results

The opt-in `tests/live-outcome-verification.mjs` uses a production Electron
build, the actual local `Qwen3.8-27B-UD-Q4_K_M`, real filesystem/command tools and
a disposable profile. It never reads the installed profile or mocks a provider.
Three independent conversations use deliberately wrong CSVs and twelve authored
source records, including the exact threshold boundaries 500/5, 501/0,
500/5.01 and 500.1/5. The read-only checker exists before the model starts;
source/checker hashes must remain unchanged. An independent grader also checks
every output field, unique ID and classification without depending on row order
or equivalent numeric formatting.

Final build: `YQ8U8fyJTws20g4M9Rvwa`, stage
`.release/relay-outcome-20261105-final`, build directory `.next-outcome`.
All 537 compared runtime files match the checkout.

| Case | Real run | Result | Driver task time |
| --- | --- | --- | --- |
| Only check file existence | `mw3onb42fnkhk0` | Completed the narrow request; wrong data unchanged; visible unverified-output notice | 9.118 s |
| Check values; edits forbidden | `mw3onlcpq5isgw` | Real checker rejected a source mismatch; `needs_review`; no file edits | 22.582 s |
| Check, repair, check again | `mw3oo6silsa9d4` | Failed check first, then Qwen repaired all 12 rows; same checker passed; `completed` | 22.603 s |

All three passed actual desktop reload, usable composer, receipt disclosure and
native hidden-window capture. Screenshots were inspected. The repaired CSV
SHA-256 is `9d48720e37f687ad21f2de7e36223a68cdc72dd18d7223f172f296923056553f`.
Local evidence: `tests/.tmp/outcome-live-20261105-final.json`, companion SQLite,
CSVs and screenshots. These private test artifacts are excluded from Git.

Earlier attempts remain archived. The first passed the basic UI assertions but
the Playwright screenshot timed out on the hidden compositor. Native Electron
capture fixed the test driver. The second passed basic/rejection cases but the
repair never started because of the missing-objective schema mismatch; it is
not counted as a repair pass. Both the subsequent `-r3.json` three-case run and
the final three-case run passed with the schema fix. The final build also
discloses artifact receipts that have no check results at all.

The complete regression suite passed **3,234 tests, zero failures, seven
skipped** (3,241 total; 332.6 seconds). That suite includes the schema/prompt
fix; the final additional no-check receipt branch passed 23 focused tests.
Both TypeScript checks and lint passed; lint retains two pre-existing unused
destructuring warnings in `contract-coverage.test.mjs`. Earlier failed runs
are retained: added prompt text initially reduced 16k response headroom, so it
was shortened instead of weakening the context tests. All 35 context-budget
and prefix-stability tests then passed with unchanged assertions.

## Broader evidence and boundaries

`tests/live-spectre-soak.mjs --outcome-proof` adds an opt-in source audit using
`tests/fixtures/source-audit-check.cjs` as an immutable read-only acceptance test.
Unlike the original deliberately narrow `--source-proof` protocol, its contract
includes the actual data-value requirement. It still requires individual source
reads and forbids generating the CSV with a script. The original comparison
mode is preserved for reproducibility; these protocols are not interchangeable
model-quality measurements.

The local Qwen forced-individual-read audit **failed** after 221.439 seconds
(persisted duration), run `mw3og9e6e7ypu0`. It read all 150 sources, then issued
23 history recalls: after paging through the records it started revisiting the
same pages without producing an artifact. There was no CSV and no `verify_task`.
It ended `needs_review`, not completed. This is not evidence that the added
value checker rejected a CSV: the model never reached it. Actual active reload,
live-step disclosure and final composer passed; 16 health samples had no errors.
Evidence: `tests/.tmp/source-outcome-150-20261105.jsonl` and companions.

`--data-proof` is a separate ordinary data-processing protocol: the model may
write and execute a processing script, with the same independently authored
value checker and immutable original inputs. It does not require individual
LLM reads, so its result must not be reported as passing the forced-memory test.

| Larger real task | Outcome | Persisted time | Model requests |
| --- | --- | --- | --- |
| Qwen, forced individual reads | No CSV; `needs_review` | 221.439 s | 179 |
| GPT-6.1-sol, same forced-read prompt/build/driver | 150/150 correct; `completed` | 318.144 s | 31 |
| Qwen, script processing permitted | 150/150 correct; `completed` | 48.376 s | 14 |

The paired forced-read runs used build `1u5gW0my1ZwxSNIRaVMgH` and identical
driver SHA-256 `f7b1ed51f7e3b47df651919339949a49cafb7f690c79247f5b2492d3d339722a`.
The reference run `mw3omtyznwte90` used the configured NVIDIA Inference endpoint
and `azure/openai/gpt-6.1-sol`. It read all 150 source files, saved ten output
batches (one write/nine edits), and passed source exposure plus actual value
checks. Eight compactions occurred. Actual reload, live-step disclosure and
final composer passed; 22 health samples recorded zero errors. Both runs
requested thinking Off, but the reference reported 193 reasoning tokens; do
not claim identical internal reasoning or infer model-family accuracy from
this single pair. Installed configuration hashes remained unchanged.

The ordinary Qwen data task `mw3oq6dm6xej0w` used the final build and created
its own temporary processing script. It read two example records through the
LLM, processed all 150 through actual execution, removed its helper, and passed
the original read-only checker. A missing output-scope declaration after cleanup
was resolved through the existing verifier; no manual Continue was used.
Its independent CSV matches the reference byte-for-byte, SHA-256
`4996b26cb29a3fab4a32c8f652766adccaa5c0b10f70b4b979281d675e8a530a`.
Inputs and checker stayed unchanged. The desktop reloaded and its composer was
usable. One `/api/workspace` HTTP 400 was observed after helper removal; the
exact request target was not captured, so this is not a zero-error UI claim.
Evidence: `tests/.tmp/data-outcome-150-20261105.jsonl` and
`tests/.tmp/source-outcome-reference-150-20261105.jsonl`, plus their companions.

These observations favor using appropriate executable tools and task-specific
assertions over expanding the LLM's context or retry allowance for bulk data.
They do not justify automatically switching private local work to a cloud model.

This is not a universal semantic verifier or a successful hours-long coding
claim. Native ARM64/macOS CI and backend crash continuation retain the limits
already recorded in the technical handoff. No installed configuration, loaded
model, main branch, release or installer is changed by these tests.
