# Acceptance checks, final review and self-test recovery — 4 November 2026

## Latest live recovery checkpoint

The same unfinished task completed on v55 through normal Continue: run
`mw2994mrerxisb`, proof `tests/.tmp/live-task-resume-1793805115726/proof.json`.
All 27 registered checks passed and the rendered Team footer reached Done.
The original contract (version 1), reference HTML and previous failure records
remained intact. This tests recovery, not the planned Stop/restart workload or
multi-hour endurance.

Two declaration mistakes caused the intervening failures: a directory treated
as an output file and an unchanged reference treated as a delivered artifact.
Repairs require explicit contained files or pre-action unchanged input hashes,
retain old declarations in audit events, and do not delete acceptance checks.
Current-hash reviews survive later workers that do not change those files.

Independent installed-Chrome validation passed ten actual interaction scenarios
against the delivered page: image decoding, mixed totals, quantity controls,
reload persistence, removal/empty state, checkout feedback, roast filters, theme
persistence and narrow layouts. Evidence:
`tests/.tmp/rc-basic-browser-1793805805904/proof.json`.
Delivered SHA-256: `fef772d74354608296820fb78ccc1299ed1875106ad279ca0b32b4252368bf72`.

Before the dependency update, candidate `5bbf474` passed 3,186 local tests with
five skips and no failures. Updated dependencies pass typechecks and lint;
their production audit has zero known advisories. A Windows timestamp race
found during retesting was reproduced and repaired without accepting changed
bytes. Twenty repetitions of the failing real-file screenshot case passed.
Final package and platform results are recorded separately as they complete.

## Why this work was needed

The supplied AFTER HOURS export completed, but its checks did not establish all
requested behavior. A currency symbol is not an exact total; checking an empty
cart after reload is not populated persistence; an aria-label is not keyboard
focus. Einstein's source consultations preceded the final edits, and no final
review obligation was registered. The successful run was also a hybrid team:
Spark/GLM, Mia/local Qwen, and Einstein/DeepSeek, not all-local inference.

The original exported run and delivered HTML are read-only inputs. Every live
trial uses an isolated application profile and its own workspace. Copied encrypted
credentials are removed after each trial. No original chats, settings, models or
website files are edited by the test drivers.

## Changes

- Native browser assertions now include exact rendered text, actual focused
  element and horizontal overflow (including the page root). Focus and bounded
  browser key actions exercise keyboard behavior without moving the OS pointer.
  Hidden descendant text is excluded from exact text evidence.
- Every new model-facing contract explicitly supplies finalReviews. An empty
  declaration means no reviewer was requested. Existing contracts remain readable.
  Review obligations can be added without redefining goals or dropping checks.
- A final reviewer must actually read current delivered bytes and return findings
  after the last relevant mutation. Review evidence is not a semantic approval;
  unresolved findings and executable acceptance still matter.
- An owner may correct one demonstrably failed self-authored browser check with
  set_task_contract operation=correct_check. This versions the existing contract,
  records old/new checks, reason and failed verification reference in task_events,
  clears old verification and invalidates earlier final review evidence.
- Corrections preserve user goals, coverage, every other check, target file,
  predicate, bounds and description. They permit an exact text/value selector
  and nonempty expectation, one mistaken setup selector with the action and all
  inputs retained, or appended missing setup actions; original setup cannot be
  removed or reordered. Commands and substring expectations cannot be relaxed.
  A current failed owner verification, unchanged tested file hashes and an
  independent final reviewer are prerequisites. Workers return the finding.
- A compact durable correction record survives context reduction and Continue.
  Old check receipts are marked as preceding a contract change. The record points
  to remaining verification/review instead of inviting the model to rediscover
  the already-corrected failure. Source-read evidence is not invalidated merely
  because an expected test value changed.

These changes use existing contract versions, task events and context projection.
They introduce no additional scheduler, retry loop, model or database table.

## Release-candidate retest

A fresh v51 reproduction (`live-team-repair-1793801267368`, run
`mw26z4bz590cue`) stopped after 274.7 seconds with `needs_review`. The owner had
authored a quantity-increase test which clicked the first quantity button (minus)
instead of plus. The correction boundary rejected changing that setup selector.
The advertised finalReviews instruction also conflicted with correction mode:
the field was required, but only an empty array preserves the saved reviewers.

The v52 candidate clarifies that protocol and permits one setup selector repair
without changing action order, inputs, assertion, expected result or user goals.
It still requires current owner verification and a fresh independent review;
it cannot turn a worker's assertion of correctness into passed evidence. The
  initial targeted checks passed (70 tests). Subsequent live results are below. This
failure means earlier successful short tasks alone do not qualify this candidate
as a validated long-task release. The long-task Stop/restart phase had not started.

## What live tests exposed

1. Preliminary v45 run: the coordinator checked an empty cart's hidden footer for
   visibility. Required setup was missing; unchanged retries could not fix it.
2. Refined v45 run: the coordinator added two $18 products and then incremented
   once more by keyboard, but expected $36. Actual $54 behavior was correct.
   The model recognized its bad assertion, but frozen criteria prevented repair.
3. v46 continuation: the actual owner corrected that check and recorded the
   reason. Its next verification required a missing source range. After reading
   it, the model drifted into repeated manual browser checks and treated its own
   correction as an unexplained discrepancy. The no-progress guard stopped it.
   This motivated the durable correction projection, not a higher attempt limit.

Failure records remain preserved; none is relabeled as successful:

- tests/.tmp/live-cart-review-hybrid-1793792311536/
- tests/.tmp/live-cart-review-hybrid-1793792971552/
- tests/.tmp/live-cart-review-hybrid-resume-1793794291756/

4. Fresh v48 hybrid trial added an empty-cart assertion against a footer which
   is intentionally hidden when empty. The code repair was correct, but the exact
   text target was wrong. This diagnostic trial was explicitly stopped after
   295.36 s through its own app API; the user's app/model were not stopped. The
   result remains stopped, with the stop reason and failure evidence preserved.
   v49 permits an exact text/value selector correction with its expectation, still
   preserving the predicate, target file, original setup, goals and other checks.
   Evidence: tests/.tmp/live-cart-review-hybrid-1793795115301/.

5. The v49 all-local diagnostic trial repeatedly omitted the required expected
   field from exact text checks. The validator's combined error described both a
   missing value and an inapplicable value with the same wording. This gave the
   coordinator no clear correction. The trial was stopped through its own API at
   336.44 s and remains stopped (no worker dispatched). v50 splits these errors:
   assertion and selector are named, with explicit add/remove instructions. It
   never invents an expected value from a description or accepts an incomplete
   check. Evidence: tests/.tmp/live-cart-review-all-local-1793796064017/.

## Native acceptance evidence

Actual Electron/CDP verification of the delivered cart and isolated defective
copies: 30 cases passed their expected outcomes. Working exact totals, mixed
cart, decrease/remove, populated reload, keyboard focus and mobile controls passed.
Broken total, persistence, focus and mobile width were rejected. Weak currency and
title checks demonstrably missed corresponding defects. The original file stayed
unchanged. Latest proof:

tests/.tmp/native-cart-acceptance-1793794305823/proof.json

The v46 full regression had 3,171 passes, zero failures and four skips (3,175
checks). The subsequent context correction has 35 targeted passes. The corrected context then recovered the same actual unfinished task on v47:
all 16 registered checks passed, a fresh Einstein consultation read the final
file, and seven additional independent native scenarios passed. The real run was
`mw23293ppraqgq`, with new reviewer `mw232paurur5wi`. Recovery took 66.94 s;
this interval overlapped regression tests and is not a performance benchmark.
Proof: tests/.tmp/live-cart-review-hybrid-resume-1793794704623/proof.json.

v48 additionally distinguishes an unchanged repeated contract save from an actual
criteria change. Its 39 focused tests pass; all 516 runtime sources match the
frozen stage, BUILD_ID `DVJmPyWll7DQJ24BRbOBo`. The actual detached launcher
opened a visible application window:
tests/.tmp/preview-launcher-1793794984566/proof.json.

The hidden-footer case also recovered through the actual v49 path: owner corrected
the exact text target to visible #cart-count / "0 items", preserved the original
clear-cart setup and goals, reran all 14 checks, obtained a fresh Einstein review
and passed seven independent native scenarios. File bytes remained the correct
minimal repair. Recovery took 97.05 s (overlapped regression, not benchmark timing).
Proof: tests/.tmp/live-cart-review-hybrid-resume-1793795580161/proof.json.

Fresh hybrid/all-local comparison and final frozen regression follow below.

## Limits of the correction policy

A reason is an accountable model claim, not proof that a changed expectation is
semantically justified. Preserving requirement text cannot mechanically prove
that an arbitrary expectation still represents it. Independent review and real
behavior checks remain required, and old versions stay available for audit.
This path is deliberately narrow; changed user goals require a new task.

The local inference queue is process/backend scoped. Sampling reports whole-GPU
and whole-host memory, not per-agent KV allocation. A few successful tasks cannot
establish hours-long reliability or a general accuracy advantage. Native Windows
x64 evidence does not establish ARM64/macOS runtime behavior.

## Fresh v49 reference trial

The final v49 hybrid fresh run completed in 123.53 s with all three real agents
completed, 12 declared checks and seven independent native scenarios passing.
Spark used GLM-5.3-flash on GB300; Mia used the loaded local Qwen; Einstein used
DeepSeek on Ollama Cloud. It required no self-test corrections. GPU whole-device
baseline was 25,394 MiB and sampled peak 25,994 MiB. All reported task usage was
275,530 input and 18,149 output tokens across 35 recorded requests (includes
auxiliary work). This is one case, not a statistically meaningful win rate.
Proof: tests/.tmp/live-cart-review-hybrid-1793795899834/proof.json.

The label all-local in the driver denotes all three bot models on Qwen. Existing
Jev helper checks remain configured in both arms; this is not an offline test.
Recorded task usage must be inspected by endpoint/model, including helpers.

A full-suite attempt inside the distribution stage had three repository-only
failures because that stage intentionally omits Git/CI metadata and launchers;
it was not a valid substitute for running repository checks in the checkout.
The final checkout suite and runtime-to-build hash match are the release gate.

## llama.cpp schema-order failure and correction

The v50 all-Qwen trial still omitted `expected` repeatedly despite the explicit
validation error; it was stopped for diagnosis at 290.40 s before any worker
dispatch. Its raw history is retained in
tests/.tmp/live-cart-review-all-local-1793796969397/. The driver's missing-contract
reporting was also fixed so this condition reports the actual stopped run rather
than a secondary undefined-payload error.

A direct real-Qwen probe isolated optional-property order. The old check schema
placed `expected` before `assertion` and `selector`. Once Qwen emitted the latter,
the generated grammar could no longer emit that earlier optional field. In an
ABBA test of the complete model-facing tool definition (same prompt and sampling),
the old order omitted the value twice; placing it after the selector included it
twice. Evidence: tests/.tmp/qwen-full-schema-probe-1793797699460/proof.json.
The earlier canonical-schema probe independently reproduced the same result:
tests/.tmp/qwen-full-schema-probe-1793797571469/proof.json.

This matches the ordered optional-property construction in
[llama.cpp's schema converter](https://github.com/ggml-org/llama.cpp/blob/master/common/json-schema-to-grammar.cpp).
v51 changes only the declaration order, preserving all fields, predicates,
requirements and runtime validation. No expected value is guessed or made
unconditionally mandatory (focus and visibility checks do not use one). This is
a harness/provider compatibility correction, not a cart-specific workaround.

## Candidate builds

v50: .release/relay-acceptance-correction-preview-v50, BUILD_ID
`k46u0ek4kwA1TkkS2rXJQ`. All 516 lib/app/electron files match the working
checkout (tests/.tmp/correction-v50-source-proof.json). The actual detached
launcher opened the visible desktop window (tests/.tmp/preview-launcher-1793796723770/proof.json).
No installer, published release or Git push is part of this work.

v50 checkout regression: 3,174 passed, zero failed, four skipped (3,178 total),
297.95 s. Log: tests/.tmp/correction-v50-full.log.

v51: .release/relay-acceptance-correction-preview-v51, BUILD_ID
`4eENoKS9qF2sPeYm0q60h`. Checkout regression: **3,175 passed, zero failures or
cancellations, four skipped** (3,179 total), 302.07 s. Build, TypeScript/check-JS
and scoped lint passed. All 516 runtime files match the stage:
tests/.tmp/correction-v51-source-proof.json. One initially incorrect test accessor
used the legacy contract layout; it was corrected to the actual advertised
nested requirements and the complete suite above then passed. No runtime gate
was weakened to make that test pass.

The actual native browser suite passed all 30 expected outcomes on v51, including
rejection of broken total/storage/focus/mobile copies, with original file
unchanged: tests/.tmp/native-cart-acceptance-1793797771921/proof.json.
The detached launcher opened a visible desktop window:
tests/.tmp/preview-launcher-1793797776147/proof.json.
Both fresh end-to-end trials below passed. Public launchers now select v51.
Performance runs started after the full suite finished.

## Final v51 live comparison

Both arms used the same user prompt, initial broken file, build and independent
seven-scenario oracle. All three actual bots completed, the required reviewer read
the delivered source, and both delivered the identical minimal repair (SHA-256
`bba2906ca55ebd69e684cf7c88eca718a44ede618c63f085c8347c181048bfc1`).
No mock provider, seeded successful run state, manual result edit or change to
the user's original file/profile was used. Credential copies were removed.

| Bot models | Completion | Registered checks | Independent scenarios | Recorded requests incl. helpers | Reported input / output tokens | Whole-GPU sampled peak |
| --- | --- | --- | --- | --- | --- | --- |
| Spark, Mia, Einstein: local Qwen3.8-27B-UD-Q4_K_M | 7:46.36 | 10 passed | 7 passed | 46 | 511,227 / 27,579 | 25,608 MiB |
| Spark: GLM-5.3-flash; Mia: same local Qwen; Einstein: DeepSeek-v4.1-flash:1017 | 2:57.82 | 8 passed | 7 passed | 46 | 452,903 / 29,713 | 24,800 MiB |

The all-Qwen run made two rejected initial contract submissions (browser-only
field on a file check, then a missing selector); it corrected both itself before
dispatching Mia. Expected values were included throughout. Neither final trial
needed a saved-check correction; that recovery path was separately exercised in
the actual v47/v49 continuations above.

All-Qwen usage: 35 local model requests plus 11 Jev helper requests. Hybrid usage:
14 GLM, seven local Qwen, 13 DeepSeek and 12 Jev requests. Both had real external
Jev helpers; the first row is not fully offline. Token totals include cache reuse
and are not resident KV size. Whole-GPU baselines differed (25,111 vs 24,721 MiB),
so these observations do not establish a VRAM saving caused by model selection.

The local test ran first, then hybrid, on a warm model and shared machine. One
case per arm establishes that this workflow worked, not comparative model
accuracy, repeatability across tasks or multi-hour reliability. It is useful
evidence for keeping model choice separate from the shared completion rules.

Proofs:

- tests/.tmp/live-cart-review-all-local-1793798034040/proof.json
- tests/.tmp/live-cart-review-hybrid-1793798572460/proof.json
- tests/.tmp/acceptance-v51-comparison.json (matching inputs/build, cleanup and results)

The exact public CMD also opened a visible desktop window with its isolated
profile: tests/.tmp/preview-cmd-launcher-1793798878670/proof.json. Seven cleanup
regressions passed after promotion. Close an existing Relay instance and launch
`C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd` to use v51. No installer or
repository publication was performed.
