# Unlimited runs and image context — 22 October 2026

This local follow-up addresses the owner's request to remove fixed request/time
limits, the failure exported in `review.json`, and the direct Share screen icon.
It includes the preceding architecture implementation. No installer, commit,
push or merge was made.

## Build identity

- Stage: `.release/limits-context-2026-10-22`
- Version: `2.2.0-preview.1`
- BUILD_ID: `qXKKihdPWLd5ox1MbaIPv`
- Base commit: `dea218f3710f915f1fc97866bdd46df51590f351`, with local changes
- Runtime input SHA-256: `90e586449fe672ff0555a11af7992d3661ac8b2cc7400f9eecaa6018479308df`
- Identity and source comparison: `tests/.tmp/limits-context-build-proof.json`;
  stage `.next-check/relay-build.json`. The only intentional runtime-source
  difference from the checkout is the release stage's `next.config.ts` build isolation.

## What failed and what changed

The exported run `mvj45v11hqvruo` did not hit the 160-request ceiling. It failed
after 12 model rounds because the newest mandatory tool-result group, including
six 1536 × 1024 images, could not fit in the configured 32k context with the
required input and output reserves. The earlier attempt-limit screenshot was a
separate problem: the saved preference still capped an attempt at 20 tool rounds.

The request preference now accepts zero for no fixed task cap. Auto attempt
rounds use the task allowance without the old hidden 20/40 cut-off; a task with
no cap has no fixed attempt ceiling. Zero execution time installs no run timer,
including the automatic coding worker. A durable task flag preserves existing
positive SQLite constraints and old records; the fallback `round_limit` column
is not enforced when that flag is set. All model usage is still counted.

Settings → Agent → **Remove request and time limits** selects zero task requests,
Auto attempt rounds and zero execution time. Saving can explicitly apply the new
task allowance to unfinished tasks without reopening them or resetting usage.
Completed and stopped tasks are left alone. Stop, approval decisions, bounded
classification calls, explicit subtask bounds, repeated-error guards and each
service's individual network timeout remain in force.

When a newest tool image group would overflow the context, preparation now sends
a fitting subset and explicit markers for the remaining images. Those markers
say that pixels were not supplied and give `obs_recall` handles. Original image
bytes remain stored; recall supplies the pixels for another model request. The
projection is stable across subsequent requests and reasoning-mode rerendering.
Fitting groups and the current user's attachments are not silently reduced. A
single genuinely oversized mandatory input can still require a larger context.

Chrome, Screenshot and the accessible Share screen icon now appear directly in
one row in main chat and Fixer. The More options disclosure was removed. The
Share screen action still opens the native window/monitor chooser.

## Genuine model and desktop checks

### Continuous work beyond the old attempt ceiling

`scripts/live-attempt-budget.mjs` launched the frozen build in actual Electron
with an isolated profile and workspace. GLM5.3-flash on the configured GB300
endpoint followed 45 files whose next filenames were opaque until read. It
completed all 45 `read_file` calls and the final nonce-bearing answer in one
attempt: **46 actual provider requests, 31.615 seconds, no Continue**. There were
no provider or route mocks and no synthetic model history. Every request was
accounted for, and input files were unchanged.

- Proof: `tests/.tmp/live-attempt-budget-1792649162807/proof.json`
- Actual UI: `tests/.tmp/live-attempt-budget-1792649162807/completed-chain.png`
- Temporary credential copies were removed; installed credentials/configuration
  were checked unchanged. Personal chats were not copied.

### Settings and sharing UI

Actual Electron controls saved all three zero limits through the real settings
API with revision checking, then retained them after reload. The one-save
apply-to-existing action reset as intended. No provider calls or route mocks.

- `tests/.tmp/unlimited-settings-1792649178762/proof.json`
- `unlimited-selected.png` and `unlimited-persisted.png` in that directory

Main chat and Fixer were checked at 1280px and 460px widths: all three controls
fit on one row. Keyboard activation opened the real native source chooser;
Cancel closed it. No source was selected or captured. Screenshots were visually
inspected, and no page errors were recorded.

- `tests/.tmp/screen-controls-1792649198510/proof.json`
- `main-normal.png`, `main-narrow.png`, `fixer-normal.png`, `fixer-narrow.png`

### Eight images in a 32k context

`scripts/live-context-image-batch.mjs` used the frozen stage's actual Electron
Node runtime, SQLite, `view_image`, `obs_recall`, context preparation and GLM5.3-flash.
Eight 1536 × 1024 images were assigned random colors. The first model request
received two images and explicit unseen markers for six more. Six actual recalls
supplied the remaining full-resolution pixels. All eight live model answers
correctly identified the colors available at that point, including the final
answer after all eight images: **8 requests, 13.0 seconds, no context error**.
The provider reported 12,769–16,005 prompt tokens. All original stored image
attachments were retained; recall can use the existing evidence re-encoding.

- `tests/.tmp/live-context-image-batch-1792649315110/proof.json`
- `tests/.tmp/live-context-image-batch-final-2.log`

This check used synthetic task/tool-call history and driver-directed recall;
tool execution and every model response were real. It demonstrates context
packing, image interpretation and recovery, not an autonomous replay of the
owner's private website task. An initial driver check incorrectly expected the
same request index to clear its existing compaction telemetry; that zero-model-call
failure was retained, and the check now advances to the next request. The final
proof transparently supplements recall IDs from its own read-only SQLite query.

### Exact local launcher

The actual `Spustit-Relay-AI-Nahled.cmd` → launcher → Electron chain opened a
native desktop window using an isolated profile. Repeating the launch restored
the same hidden window. No API or model stubs were involved.

- `.release/limits-context-2026-10-22/tests/.tmp/local-launcher-1792649401928/proof.json`
- `tests/.tmp/limits-context-launcher.log`

## Automated boundaries and final regression results

Native regression checks include 1,205 actual SQLite reservations across parent
and child runs, reopening the database, and Stop blocking further reservations.
This is an accounting test, not a claim of 1,205 live provider requests.
Migration, positive caps, unlimited timers, approval pauses, resumed task usage,
image recall, unchanged user images and context-prefix stability are covered.
Both TypeScript checks passed (`tsc --noEmit` and `tsconfig.checkjs.json`).

The first full regression run recorded 2,647 pass / 2 fail / 4 platform skips.
One failure caught a newly added tooltip conflicting with the existing UI rule;
the tooltip was removed while retaining the accessible label. Accessibility then
passed 4/4. The other was a Windows `EPERM` during atomic file replacement;
the exact external handle owner was not established. A focused native rerun
passed 7/7 without weakening verification or changing replacement semantics.
The final full rerun recorded **2,649 pass / 1 fail / 4 platform skips out of
2,654** in `tests/.tmp/limits-context-full-native-final.log`. Its one failure was
test-fixture preparation: an immediate Windows rename of a freshly created
`node_modules` directory in the portable-export junction test. Product assertions
had not run. The fixture now creates the native payload directly in the intended
junction target and explicitly checks the junction, resolved target and payload;
the product must still reject the link and create no export. The complete focused
file then passed **14/14** in `tests/.tmp/portable-export-preparation-final.log`.
No production change was needed for this setup failure. The complete suite was
not rerun again after that test-only edit; the full-run failure remains recorded.

The four skips cover unavailable Windows file-symlink permissions (three) and a
POSIX-only permissions scenario (one). Native Windows junction checks executed.

## Owner's local profile and launch

Before applying the requested preferences, the personal app was closed and a
read-only database check found no active run. A transaction changed only
`maxTaskRequests`, `maxRounds` and `maxRunSeconds` from `160/20/900` to `0/0/0`.
History counts, recorded task usage and task states were checked unchanged.
There were no unfinished tasks requiring allowance migration at that point.
No task was automatically resumed.

- Preference proof: `tests/.tmp/user-limits-applied.json`
- Prior values retained locally: `tests/.tmp/user-limits-before.json`
- A subsequent read-only check confirmed all three saved values at zero.
- `Spustit-Relay-AI-Nahled.cmd` now selects this stage. It was launched normally
  with the personal profile; native process 43372 opened the `Relay AI` window
  from the new stage. Process IDs are session-specific, not future launch targets.

Native execution here is Windows x64. Source support for ARM64 remains, but no
native ARM64 runtime was available for these checks. A request cap is different
from a model's context capacity or a service's network timeout; removing the cap
does not make those external constraints disappear.

Detailed proofs and screenshots are local, gitignored artifacts under
`tests/.tmp`. Re-run the tests on another machine rather than assuming those
artifacts travel with Git.
