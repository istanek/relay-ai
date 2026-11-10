# Direct-owner context regression — 8 November 2026

The supplied `run1.json` records run `mw8956slc50iyw`, a direct Mia
continuation using local Qwen3.8-27B-UD-Q4_K_M at 32k context. It ran for
583.735 seconds according to the application log (583.611 seconds between
the exported start/end timestamps): 59 provider rounds, 95 tool calls,
47 compactions and 11 recorded file changes. Five of seven plan steps were
unfinished. No completion verification or task contract was recorded.

The run initially produced project files, then repeatedly inspected the same
source. Many repeated reads restored bytes that the context packer had omitted.
After a retained correction and further inspections without a changed result,
the stagnation guard correctly kept the task incomplete. The final model
response was textual tool-call markup, not a useful handback. The guard's
technical instruction was consequently the most visible explanation to the user.

## Repair

`lib/context.ts` previously allowed **delegated implementation workers** to use
part of an unused output reservation to keep a coherent batch of current source.
A direct owner had the larger normal tool catalog and the stricter source
ceiling, even when performing exactly the same implementation work. The new
policy includes direct owners. It still respects physical model capacity,
keeps a useful reply budget and restores the full output reservation after an
output cutoff. Read-only worker policy is unchanged.

This is source retention, not a higher request allowance, automatic success or
removal of loop detection. File revisions, source ranges, preserved task inputs,
role permissions and completion checks retain their existing rules.

## Evidence

- New direct-owner regression fails under the previous policy: the first
  source module disappears from the next request. The same case passes with
  this change; the delegated counterpart also passes.
- All 92 affected source-context, paging, context-recovery and stagnation
  completion tests pass. ESLint passes for the changed files.
- Local evidence: `tests/.tmp/direct-source-confirmed-before.log`,
  `tests/.tmp/direct-source-final.log`, `tests/.tmp/direct-owner-lint.log`.
- A real local Qwen test used four recorded boundary defects in a previously
  audited public-code, 21-module fixture. Results and limits follow below.

## Actual Windows Qwen run

Run `mw8ap51cuwi6v6`, production build `pUEu5sMBcCZUMDctehh5Y`, used the real
local Qwen3.8-27B-UD-Q4_K_M at 32k context, test-only Low thinking and the direct
coding owner. No model, API or command responses were mocked. The test used an
isolated profile/workspace, never the user's Supabase project.

The run completed in **326.726 seconds**, with 25 provider requests, 43 tool
calls, 17 compactions, no provider retries and no output cutoffs. The model
changed only `money`, `shipping`, `tax`, `csv` and `progress.md`. It ran the
real project suite through `verify_task`: **267/267 passed**, up from 214/267.
All seven protected inputs remained byte-identical. Spectre observed the
completed state; after reloading the UI the composer was enabled and Stop was
absent. The updated progress file and final answer were retained.

The independent audit improved from **46/53 to 51/53**. Five previously failing
groups in the four assigned areas passed, with no new failures. Two pre-existing
failures remain outside those areas: refund orders without an ID, and duplicate
order SKU/combined over-return validation. The reused whole-project driver
therefore correctly exited **1** at its 53/53 assertion. Its failure and all
artifacts are preserved; this is a successful targeted repair, **not** a passing
whole-project benchmark. The baseline and resulting audit were compared afresh
after the run, without changing either workspace.

The model also made one rejected replacement-contract attempt; the frozen
criteria remained protected and the existing project verification succeeded.
It claimed the recorded plan was finished, but this fresh task created no
structured plan. This trial does not prove recovery of the original chat's
five unfinished steps, nor does it justify its broad “arbitrary valid inputs”
claim. The original exported run remains incomplete. No endurance, paired
model-quality comparison, or guarantee of arbitrary-task completion is claimed.

Evidence: `tests/.tmp/direct-owner-live-20261108.jsonl` with captured requests,
SQLite, workspace, acceptance/audit and app/Spectre logs;
`tests/.tmp/direct-owner-analysis-20261108.json` records baseline comparisons.
The private source seed manifest is `tests/.tmp/direct-owner-baseline-20261108.json`.

The clean Windows preview is `.release/relay-owner-context-20261108`; launcher
`.release/Spustit-Relay-Oprava-20261108.cmd` uses the same production build.
An actual desktop launch with an isolated profile verified a visible Relay
window and an independently exiting launcher; proof:
`tests/.tmp/preview-launcher-1794170898297/proof.json`. The regular installed
Windows application was not replaced.

The user's workspace and failed run remain unchanged. The correction is in
commit `bf1a463`; it is not yet part of the published 2.5.0 packages.
