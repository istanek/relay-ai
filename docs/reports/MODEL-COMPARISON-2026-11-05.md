# Relay model comparison — 5 November 2026

This investigation separates observed task quality from desktop stability. It
does not establish that model quality alone explains the earlier long-run
failures, nor measure the benefit of specialized agents.

## Protocol

The runtime is `79e87ea` (documentation checkpoint `22464ce`) on
`feat/spectre-supervision`. The production Electron stage uses build
`EAJFmrHfsqENJRqyyY9D8`; all 536 compared runtime inputs match the checkout.
Only the soak test driver is extended to accept an explicitly selected reference
provider. No production prompt, compaction, recovery, or loop policy is changed
between the compared runs.

Models are the loaded `Qwen3.8-27B-UD-Q4_K_M` on local llama.cpp and
`azure/openai/gpt-6.1-sol`, returned by the configured NVIDIA Inference model
list. This compares these actual serving configurations, not model families in
isolation. The local server reports four 32,768-token slots; every comparison
case uses one agent without delegation. Cloud quantization, hardware and cache
allocation are not exposed by this test.

Two layers are evaluated:

1. The five existing authored task fixtures, twice per provider, through the
   actual `beginRun`/`executeRun`, file tools, database and usage ledger. The
   worker has 300 seconds and 24 rounds per turn, 32,768 configured context
   tokens, 2,048 maximum output tokens, temperature zero and thinking disabled.
   These are small development regressions, not held-out coding accuracy.
2. The same 150-source audit in the actual production Electron app, with the
   same prompt, generated inputs and independent CSV checks for both providers.
   Thinking is disabled before launch. Each isolated run has a 20-minute test
   deadline and the existing test-only 1,000-request allowance. The desktop
   driver tests Settings, active-chat reload, expansion/keyboard/collapse of
   older steps, and a usable final composer. No manual Continue is used.
   Both report a 32,768-token context limit and 16,384-token output ceiling;
   the existing runtime adjusts the per-request output budget to available space.

Disabled thinking is an application request, not proof of identical internal
reasoning. Relay maps this request to provider-specific fields and may negotiate
unsupported fields. Provider telemetry and any recovery must be considered when
interpreting the result. The audit intentionally prohibits a generated analysis
script and requires individual reads, so it is a context-management stress case,
not a representative recommendation for implementing a CSV transformation.

The private credential host uses the OS vault in memory for only the selected
NVIDIA inference endpoint. No personal chat, memory or account data is copied.
The installed configuration is hashed before/after; workers have disposable
profiles and synthetic files. Jev, learning and MCP are disabled. Provider
requests are real; no mocked responses or prewritten solutions are used.

## Evidence

Local raw evidence is under `tests/.tmp/model-comparison-20261105/`, excluded
from Git. Runtime equality is recorded in `runtime-equivalence.json`.
Short-suite reports include fixture SHA-256, host/runtime, reported tokens,
independent assertions and application status separately. The unchanged fixture
SHA-256 is `1f1a3342cb39e03ab1b2ce28aeeee7584dfc3a312554a77cbf37dbd54e88f26c`.

## Short-task results

Both providers passed all eight artifact-producing cases (four tasks, twice).
Original full-suite reports were Qwen **8/10** and reference **9/10**. Those
numbers include a flaw in the missing-input grader and must not be presented
as a model-quality gap.

The grader required a failed `read_file`, even though the model could correctly
establish absence with a complete empty root-directory listing. A separate real
diagnostic reproduced Qwen's exact answer hash from both original attempts:
it explained that the workspace was empty, requested `missing-input.csv` and
created no output. The recorded `list_files` result was complete and empty.
The original reference failure remains archived; its transcript was not retained
by the short-suite runner, so do not retroactively rescore that attempt.

The grader now accepts either the failed exact-file read or a complete empty
first-page listing of the workspace root, matched to its actual tool call. It
still requires an absent input, no invented output and a request for that file.
It rejects a subfolder, cursor page, truncated result, mismatched call and an
unrelated read error. All five focused benchmark tests pass, including these
negative cases. Changed-file lint and `git diff --check` pass.

After this grading-only fix, the missing-input case was run twice again on each
real provider: **2/2 pass for each**. These are new reports in
`qwen-missing-corrected/` and `reference-missing-corrected/`, not rewritten
historical results. No production runtime was changed to make this case pass.

Original whole-suite times were 93.119 seconds for Qwen and 445.712 seconds for
the reference, including worker setup. Reported ledger tokens were respectively
247,939 input / 2,343 output and 324,089 input / 6,918 output. These small tasks
provide no evidence that choosing the remote model improves their correctness.

## Paired 150-source desktop result

Both runs used the exact same driver SHA-256
`9658c0569ec34019b9ef786532384ddf3d5d9f57dffa817915c47def63244e4e`,
same build, prompt, single-agent policy and test limits. Independently captured
source oracles have the same SHA-256
`08852daba7b5642ab57f2acf5d4a3721e07ceea36d435b151ecba9f26dbddb15`.

| Observation | Local Qwen Q4 | Reference GPT-6.1-sol |
| --- | --- | --- |
| Run | `mw3m9dl38j3obv` | `mw3mgd7d7bw26j` |
| Persisted run duration | 205.841 s | 418.775 s |
| Sources individually read | 150, once each | 150, once each |
| Output rows | 150 | 150 |
| Independently correct rows | **14/150** | **150/150** |
| Model requests | 157 | 55 |
| Actual tool calls | 157 | 211 |
| Compactions | 6 | 21 |
| Reported prompt tokens | 2,470,132 | 756,799 |
| Reported completion tokens | 8,675 | 10,670 |
| App status / declared checks | `completed` / pass | `completed` / pass |
| Independent source-proof script | **fail** | **pass** |
| Actual desktop interactions | pass | pass |

Qwen collected the inputs before writing one CSV, substituting incorrect source
values in 136 rows. For example, service-001 was written as north/101/0 instead
of south/121/1. Its final CSV SHA-256 is
`4038532865f2cc0dc85acb09abd344269427f91bce5e9c85852afa20427dc64e`.
The reference saved incremental batches (one write and eleven edits), recalled
earlier evidence and completed with no wrong values, missing IDs or duplicates.
Its final CSV SHA-256 is
`4996b26cb29a3fab4a32c8f652766adccaa5c0b10f70b4b979281d675e8a530a`.
It also used two read-only PowerShell commands to inspect/count existing source
and output data; it did not replace the required individual reads with generated
analysis. Both encountered one oversized-source-batch recovery, without an
output-token cutoff. Neither required manual continuation.

Both recorded reasoning level Off, but the reference provider reported 2,311
reasoning tokens; Qwen did not report a separate reasoning count. This is a
matched application-setting comparison, **not identical internal reasoning**.
Quantization, provider behavior, sampling and model capabilities remain
confounded. One pair is not a statistical estimate of long-task reliability.

Settings, active-chat reload without a duplicate attempt, live earlier-step
expansion/keyboard/collapse, and final usable composer passed on both actual
desktops. The initial reloads took 2,208 / 2,170 ms. The observer recorded 15 / 29
samples, zero HTTP/page/sampling errors and maximum probe times 72 / 26 ms.
All isolated apps exited; the installed configuration remained unchanged.

## What this changes

The runtime can execute this stress case correctly with the reference model.
The local configuration's wrong source values are a real quality failure; they
cannot be explained solely as an application crash or exhausted allowance.
Conversely, the short artifact tasks succeeded for both models. These results
support using task-specific measurements rather than classifying all local
tasks as unreliable or assuming a more expensive model is always necessary.

The green Qwen completion exposes a separate limitation: this deliberately
narrow contract requested only source exposure and file existence and disabled
final reviews. Those checks passed truthfully, but did not test the content.
`source_read` explicitly reports `sourceExposureOnly` and warns that derived
output requires separate checks. A model's completion claim, a file's existence
or another model's agreement cannot substitute for outcome assertions.
**This observation does not fix semantic completion assurance in production.**

Keep the current loop stable while strengthening actual project acceptance
tests. For coding, run the original behavior checks against the delivered
artifact; for derived data, compare output values to source inputs. Prefer
incremental, inspectable intermediate results on longer work. Measure any
reasoning/context adjustment on new cases before changing local defaults.
Do not add another retry rule, increase the allowance, or automatically send
private local tasks to a cloud model on the strength of this single pair.

No installer, main merge, release promotion or installed model-setting change
was performed for this investigation. This is evidence for the next decision,
not a claim that all release gates are met.

## Reproduce the reference desktop check

`tests/live-spectre-soak.mjs` remains local by default. To opt in to a reference,
launch it with `--source-proof --reference` from a fully bundled stage and supply
`RELAY_SOAK_REFERENCE_URL` (HTTPS), `RELAY_SOAK_REFERENCE_MODEL`, and
`RELAY_SOAK_REFERENCE_KEY` through the environment. The driver never reads the
installed profile or prints the key. Use `RELAY_SOAK_ITEMS=150`,
`RELAY_SOAK_MS=1200000`, `RELAY_SOAK_THINKING=off`,
`RELAY_SOAK_CHECK_LIVE_STEPS=1` and a unique `RELAY_SOAK_LOG` path. Preserve failed
reports as well as passes. This uses real provider calls and can incur charges.

## Limits

Short cases run sequentially per provider; the local and cloud suites may
overlap on the host. Times describe these actual end-to-end runs, not isolated
GPU or model throughput. Token counts use each provider's tokenizer and include
repeated context, not unique information. No monetary cost is inferred without
verified pricing. KV-cache use is not measured separately from model weights.

The earlier 1h47m42s run proved sustained execution and UI responsiveness but
failed output correctness. A short comparison cannot replace successful long
coding and multi-agent validation, native ARM64/macOS checks, or the explicitly
unimplemented backend-crash continuation described in
[the recovery boundary](SPECTRE-RECOVERY-BOUNDARY-2026-11-05.md).
