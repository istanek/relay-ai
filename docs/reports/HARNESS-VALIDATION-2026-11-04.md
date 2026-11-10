# Relay harness validation — 4 November 2026

## Current acceptance evidence

The actual same-task repair continuation **passed** on v40. Final candidate v41
adds only legacy-contract projection compatibility; its full regression also
passed. Both local launchers now select the accepted v41 build.

| Check | Result and scope |
| --- | --- |
| Real external-model task | Natural `completed` in 22m45.289s, owner `mw1itznhojnehq`, original task `mw1ey2c83tgvlx`, attempt 4. No injected prompt, artifact edit by driver, fabricated review or cleanup Stop. |
| Recorded requirements | 20/20 covered; owner receipt has 39/39 passing executed checks. All original requirements and the original check prefix remain immutable. |
| Delegation and review | Mia returned actual native observations and the outstanding owner registration gap. Spark appended suitable checks. Einstein inspected all 1,335 current source lines and returned findings. Spark also completed current-source inspection and verification. |
| Context stress | Actual family: 169 model rounds, 286 tools, 68 compactions. The owner still delivered the actual verified artifact. |
| Independent artifact test | 18 real Chrome functional scenarios passed; four native review/receipt scenarios passed at desktop and 360px, including pointer Close, Escape and obstruction checks. No source bytes changed during inspection. |
| Delivery | Actual final Markdown link clicked, actual artifact route returned 200, unchanged HTML rendered in a native isolated window. Default OS browser association was replaced only at that boundary and is not claimed tested. |
| Actual terminal UI | Recorded, Done, unique grouped bot cards, expanded/collapsed details and stable state after reload passed. |
| Preservation | Installed configuration unchanged; copied credentials removed and bot settings restored; historical runs, canonical criteria, original worker and proof files preserved. All real test runs settled. New files were only journaled native screenshots. |
| Final v41 native checks | 11 responsive verifier cases passed, five UI checks against a copy of the actual completed task passed, and the detached launcher displayed the real desktop app window. No model calls in these replay/launcher checks. |
| Static/build | v41 build `z8ehEOCwe_AcgXqAgl_gD`, 527 matched runtime inputs; type/lint/diff checks passed. Original source-budget regression plus legacy/exact-recall checks: 20/20 passed. |
| Full v41 regression | 3,142 passed, zero failed/cancelled, 4 environment skips out of 3,146 tests in 1038.212s; source/test manifests unchanged. Proof: `tests/.tmp/consolidation-full-suite-final-v41-proof.json`. |

Proofs under `tests/.tmp`:

- `live-modal-qa-continue-1793760723822/proof.json` and `accepted-summary.json`.
- `independent-coffee-1793762110104/proof.json`.
- `coffee-modal-repair-observer-1793762164454/proof.json`.
- `actual-v41-recorded-ui-1793762336525/proof.json`.
- `native-responsive-verification-1793762336548/proof.json`.
- `preview-launcher-1793762448348/proof.json`.
- `v41-validation-boundary-proof.json`: exact v40→v41 runtime difference.

The actual-model build was `VIKXDKomSPhrz2xrTdF8Q`. Between it and v41, only
`lib/runEvidenceContext.ts` changes among the 527 runtime inputs: unversioned
legacy contracts no longer invent individual missing links. This preserves
space for working source. The live task used the unchanged explicit version-1
coverage branch. The original 32k failing source-retention test was not weakened.
The real-model task was **not rerun on v41**; its exact scope is preserved above.

v40's complete suite had nine failures: eight minimal DOM-fixture incompatibilities
and the legacy source-budget regression. Fixture compatibility and the runtime
legacy guard resolve those focused cases. Test HTTP teardown now closes listening
before active connections; delegated Stop also has a direct latency assertion,
separate from test-server cleanup.

Limits: native validation is Windows x64. No native ARM64/macOS or uninterrupted
multi-hour success claim. The successful run still performed repetitive source
inspection, so this is completion evidence, not an efficiency benchmark. Failed
previous attempts, including deliberate stops, are retained as failed evidence.

The exact public Windows CMD was additionally launched against an isolated
profile and produced a visible Relay desktop window; the test then closed it.
Proof: `tests/.tmp/preview-cmd-launcher-1793763296636/proof.json`. Both public launcher `--check`
results and original-byte backups are recorded in
`tests/.tmp/local-preview-v41-promotion-1793763283819/proof.json`. No installer or remote publication
was produced. Installed app data was not opened by these launch tests.

## Historical validation checkpoints

**Current status:** final acceptance remains incomplete. The current candidate is
v40, BUILD_ID `VIKXDKomSPhrz2xrTdF8Q`; all 527 staged build inputs match the checkout
(digest `ec876e0dfd0ef32c86924ad0f918e455fdcae40a501624eed88ff259fef78f6d`).
Build, checkJs, ESLint, diff check and 114 focused regressions passed. Final runtime
native validation passed 23 scenarios, including the unchanged actual coffee
artifact at desktop and mobile widths, real pointer Close and trusted Escape;
clipped and covered negative cases correctly failed. This is native verifier
evidence, not a model task completion claim. Full v40 suite and ordinary same-task
continuation are running; no launcher promotion or installer.

The previous v39 suite passed 3,138/3,142 tests with zero failures and four
environment skips in 1,051.943s; both source/test manifests remained unchanged.

v38 was deliberately
stopped after repeated unchanged worker handbacks (327 family rounds, 612 tools,
142 compactions). Normal Stop acknowledged in 234ms and settled all runs in
339ms; copied credentials/settings and preserved records were cleaned up
successfully. This is a failed long-run test, not an hours-long success.

v39 fixes a confirmed compaction ordering bug: runtime notes were inserted
after summary planning and could trigger packing without the configured
summary. The unchanged 32k regression now passes. Build/statics/full suite passed.
A separate native-verifier prototype passed
23 real Chromium scenarios, including the unchanged coffee artifact at 1280px
and 360px. It addresses a capability mismatch between interactive browser
actions and saved acceptance checks. That implementation is now in v40, together
with a bounded projection of canonical missing check links in the existing
compaction checkpoint. Linked checks are explicitly not treated as verified.

Historical v37 evidence follows. The v37 local candidate passes build, static checks and the full regression
suite. Final external-model acceptance is **incomplete**. Its first final task
failed on provider HTTP429; ordinary continuation then exposed missing owner
coverage registration and incomplete reviewer source inspection. v38 targeted
fixes are in progress and have not yet passed final acceptance. Public launchers remain
on the previously accepted preview; no installer or release was produced.

## Candidate and scope

- Version: 2.4.0, branch `fix/run-evidence-review`.
- Stage: `.release/relay-harness-consolidation-preview-v37`.
- BUILD_ID: `dyZqz2zwLapTXWXF5wfoV`.
- All 527 build inputs matched the frozen manifest.
- Native validation environment: Windows x64. ARM64 and macOS native execution
  have not been validated in this round.
- Implementation boundaries and retained failure history are in
  [Harness consolidation](HARNESS-CONSOLIDATION-2026-11-03.md).

## Completed checks

| Check | Observed result | Scope |
| --- | --- | --- |
| Build and static checks | Passed | TypeScript/build, checkJs, ESLint and diff checks. |
| Full v37 regression suite | 3,127 passed, zero failed, four skipped; 1,042.376 seconds | 3,131 total tests. Skips concern unavailable Windows symlink permissions and POSIX permission behavior. Source and test manifests were unchanged. |
| v37 launcher preflight | Passed | `--check` verified the stage and executable without launching or changing the installed application. |
| Earlier v36 live continuation | Naturally completed in 7m18.590s | Actual configured model, current source/review/verification evidence, functioning delivered HTML link. This used the ordinary final-answer path, not the restricted stagnation-closing path. |
| Recorded v36 UI | 5/5 passed | Actual completed record, expanded/collapsed Team details, Recorded label and green Done stage. No synthetic run rows. |
| Final v37 artifact regression | 18/18 passed | Independent native Chrome checks on the actual HTML edited by Mia. |
| Final v37 modal diagnostic | 4/4 passed | Both dialogs at desktop and 360px: real pointer Close, separate Escape, and visible/unobscured dialog edge and Close control. |

The restricted stagnation-closing branch is covered by production-loop tests
with controlled HTTP responses. It has not been observed completing through
that branch in an external-model run. Native browser execution and actual-model
execution above are separate evidence categories; neither is inferred from the
unit-test count.

## Final live task and remaining acceptance

The ordinary new task `mw1ey2c83tgvlx` was admitted on v37 with the original 18
requirements and checks preserved, plus the two reproduced modal requirements.
Spark delegated to Mia. Two real journaled edits added the receipt Close handler
and corrected modal stacking. All original independent browser scenarios and
the four additional native modal observations pass on the resulting file:

`244e8141600321bd3fe9857ab921dca098eb453cbf7ff747722dae4f4f7013d7`

The live run still failed naturally. Mia and then Spark exhausted the existing
60/120-second provider retries. NVIDIA reported a TPM limit of 130,000,000 and
current usage of 1,546,416,007. This was a provider rejection, not Relay's task
request allowance, a workspace lock or a manual Stop.

The first attempt had no final Einstein review and no current owner verification
covering all 20 requirements. Its strict acceptance remains false. The passing
artifact diagnostic does not replace those missing participant results. Both
runs settled, no cleanup Stop was needed, historical records and test inputs
were preserved, copied settings were restored, and copied credentials removed.

The next acceptance step is an ordinary continuation of this same task on the
frozen v38 candidate. It must obtain the missing complete final review
and current full verification, then show the actual terminal result and usable
artifact link. No fabricated result, manual artifact patch or weaker check is
needed to proceed.

A single minimal availability request later returned HTTP200 in 2,237ms
(9 input and 5 output tokens). It used the same configured NVIDIA model with
no history, tools, app run or automatic retry. Copied credentials were removed
and installed settings stayed unchanged. This establishes availability for that
small request only. One normal continuation was admitted as attempt 2 of
the same task, owner `mw1fu809glctp2`, with unchanged models and original
requirements. It ended naturally `needs_review` after 15m47.702s: 144 family
model rounds, 247 tools and 49 compactions. One real NVIDIA429 recovered after
the existing 60-second retry. The owner never registered the two missing
coverage entries and delegated that owner-only work to Mia. Einstein's
completed consultation covered only 582/1,335 current source lines, so the
parent rejected it. No artifact edits occurred, independent 18/18 checks still
passed, and all runs/credentials/settings/history settled and cleaned up.

v38 addresses those two confirmed harness gaps without lowering completion
criteria. The existing contract tool accepts incremental owner evidence; the
same current-source gate now runs before a designated reviewer handback.
Regression tests and native recorded-evidence replay are distinct from the
external-model acceptance that remains to be run.

## Local evidence

- Full regression: `tests/.tmp/consolidation-full-suite-final-v37-proof.json`.
- Build: `tests/.tmp/runtime-stage-v37-source.json`.
- Statics: `tests/.tmp/v37-final-static-proof.json`.
- Launcher preflight: `tests/.tmp/v37-launcher-preflight.json`.
- Earlier successful live closure:
  `tests/.tmp/live-v36-closure-continue-1793752723286/proof.json`.
- Recorded UI:
  `tests/.tmp/actual-v36-closure-ui-1793753406036/proof.json`.
- Failed final task:
  `tests/.tmp/live-modal-qa-followup-1793754196826/proof.json`.
- Original 18 artifact scenarios:
  `tests/.tmp/independent-coffee-1793754899491/proof.json`.
- Separate four-case modal diagnostic:
  `tests/.tmp/coffee-modal-failed-artifact-diagnostic-1793755004371/proof.json`.
- Single provider availability probe:
  `tests/.tmp/nvidia-availability-once-1793755392911/proof.json`.
- Naturally incomplete v37 continuation:
  `tests/.tmp/live-modal-qa-continue-1793755689709/proof.json`.

These are local diagnostic artifacts, not published release assets. The full
continuation instructions and exact provenance remain in the
[technical handoff](TECHNICAL-HANDOFF-LOG.md).
