# Direct-owner continuation and completion coverage — 8 November 2026

## Scope and status

The reported x64 continuation was run `mw8d0ajlz8zrm0`, in conversation
`mw7khkilou63is`, task `mw89483xk9c28i`, attempt 3. It used the corrected
direct-owner preview, not an outdated installer. Its 419.968-second attempt
still ended with five unfinished plan steps after 28 requests, 48 tools,
20 compactions and one reasoning-only cutoff.

This investigation concerns the harness, not changes to the user's original
StavSpis application. The original workspace is retained; live diagnostics use
independent copies of the real project and recorded SQLite conversation.
Current changes are on `fix/linux-model-library-window-controls`, unpublished.
No installer, full-task success, release readiness or native ARM64 validation
of these new changes is claimed here.

## Concrete integration gaps

1. **Working notes and recorded effects disagreed after compaction.** The brief
   context included an old plan saying that the project detail/share/export work
   was missing, but omitted the recorded file writes. The normal bounded journal
   projection now also exposes the latest three successful writes and the
   explicit predecessor's writes during Continue. These are historical effects,
   not proof that files remain current or that requirements were satisfied.
   Unrelated tasks do not inherit these writes.
2. **Direct owners could complete without declared acceptance coverage.** A
   real baseline marked a multi-step implementation complete after a build,
   despite explicitly recording that its browser smoke test was not performed.
   Plan labels and compilation alone were being treated as sufficient in this
   path. The direct owner now uses the existing acceptance-contract mechanism:
   a multi-step artifact task with no contract gets one bounded opportunity to
   register its original requirements; otherwise it remains `needs_review`.
   Consultants do not acquire execution duties through this gate.
3. **A missing contract could become permanently "frozen".** Once a direct owner
   had executed an action, the coordinator refused even the first declaration
   when no version had ever existed. First registration by the active owner is
   now possible in that precise case, including Continue. Existing legacy or
   versioned criteria cannot be replaced, a missing versioned record remains an
   error, workers cannot register the owner's criteria, and Stop remains final.
   Registration invalidates old proof and does not credit acceptance.

These are architectural integration defects between task state, context and
completion. They do not demonstrate that every component should be replaced.
They also cannot be attributed solely to model quality. Conversely, retaining
more accurate state cannot guarantee that Qwen implements the correct behavior
or stops rereading files. The measurements below keep those questions separate.

An additional limitation remains: the durable objective for this historical
task is the approval “ano, muzes pokracovat s Mia”, rather than the original
full project brief. Its original requirements must be recovered from retained
history/project specifications. This patch does not infer new task identity
from arbitrary natural-language approvals or rewrite historical ownership.

## Real continuation protocol

Driver: `.release/live-stavspis-continuation.mjs`. Private evidence stays under
`tests/.tmp/`; it contains the user's real task data and is not published.

- Same local `Qwen3.8-27B-UD-Q4_K_M`, 32k context, default thinking, maximum
  output 16k, production Electron builds, actual HTTP model requests.
- Same recorded chat and source snapshot, same literal Continue request and
  direct-Mia ownership; no provider mocks or fabricated passing tool results.
- Copied profiles omit credentials, unrelated personal memory, external
  connections, schedules and autonomous jobs. The model endpoint is loopback.
- Independent workspace copies have physical project dependencies. The
  original source hashes are checked after each run; only the isolated app is
  closed by the driver. The installed app and loaded model remain running.
- Each diagnostic has a 20-minute deadline. These are bounded reproductions,
  not hour-long endurance tests or a statistically sufficient model benchmark.
- No Supabase environment file was present in the original project. The test
  copies also intentionally omit any `.env*` files. A page loading or a build
  passing cannot demonstrate live database CRUD, upload authorization or RLS.

## Baseline: false whole-task completion

Evidence: `tests/.tmp/stavspis-live-baseline-20261108-run3`.
Frozen build `pUEu5sMBcCZUMDctehh5Y`, runtime `bf1a463`.
Run `mw8due5v6j39i7` lasted **580.310 seconds**, with **39 requests, 67 tools,
32 compactions and one reasoning-only cutoff**. Its runtime status was
`completed`; that is **not** accepted here as whole-task success.

The model wrote three files and obtained a passing Next.js build. Final
`verify_task` contained one build check. No browser tool ran. Nevertheless,
`update_plan` marked all seven steps complete, including the browser smoke
test, while its own notes explicitly said that test had not been performed
because Supabase was not configured. The visible answer likewise admitted
that live CRUD/upload/RLS remained untested. Original project preservation
passed and there were zero renderer errors.

Two earlier baseline launch attempts failed before inference: a settings API
revision was omitted in the first driver, and path rewriting corrupted copied
JSON in the second. Their evidence is retained. They are driver failures, not
completed or failed model trials.

## Candidate observations and regression validation

The checkpoint-only comparison uses build `mfnCvpc9egFNLMKpPK7vp`, run
`mw8e7qgt1gygzr`, evidence `tests/.tmp/stavspis-live-candidate-20261108`.
It does not include the acceptance-coverage repairs. It ended **stopped** after
**1040.792 seconds**, **58 requests, 90 tools and 45 compactions**, with no
reasoning-only cutoff. It wrote five files and edited two, repaired an actual
compiler error, obtained a passing build and performed eight browser actions.
It then asked approval to terminate PID 60236, a development-server process
which was already absent when independently inspected. The operator rejected
that stale termination through the ordinary approval API; Relay stopped the
run, as its rejection semantics require. This intervention and approval wait
are recorded, so this is **neither an unattended success nor a model crash**.
It does not establish a latency or completion-rate improvement. The original
project hashes remained unchanged and there were zero renderer errors.

The complete candidate stage is
`.release/relay-continuation-criteria-20261108`. The regression set passed
**157 tests**, covering source retention, context restoration, acceptance
coverage, immutable criteria, corrections, final reviews and completion. Type
checking passed. Lint reported no errors and four existing unused-destructuring
warnings in tests. Production build and bundle passed with build ID
`TwhBGx_zmxfl4oU-_frAA`.

The first production build launcher treated Node's experimental SQLite warning
on stderr as a terminating PowerShell 5 error. That helper diagnostic is
retained; the unchanged frozen source is rebuilt with PowerShell 7. It is not
a model or runtime test failure.

### Complete candidate: continued-task recovery still fails

Evidence: `tests/.tmp/stavspis-live-criteria-20261108-run2`, run
`mw8ey0s1h98kcl`, frozen build `TwhBGx_zmxfl4oU-_frAA`.
The direct Node launcher used separate stdout/stderr after the PowerShell
wrapper again ended before inference. That preceding copy-only launch is
retained in `tests/.tmp/stavspis-live-criteria-20261108`; it is not a model trial.

The real run lasted **447.448 seconds**, used **29 requests, 64 tools and
21 compactions**, and ended **`needs_review`**. There were **46 file reads across
13 paths, 16 directory listings, one history recall and the failed initial
resume verification**. No file mutation or new contract registration occurred.
The final model output was tool-call-shaped text in a non-action closing answer;
it did not execute those reads. Original project preservation passed and the
isolated Electron app closed with zero renderer errors.

Captured requests confirm that the model received `criteriaFrozen:false`, the
instruction allowing recovery of missing original criteria, and recorded writes
in subsequent brief checkpoints. The repeat-inspection failure therefore
persists despite those facts reaching the model. The added completion gate
correctly refused to promote this attempt to completed, but **the user's
continuation problem remains unresolved**. The live trial did not exercise a
successful first registration; that path has regression coverage only.

The live failure also showed that the new criteria diagnostic replaced the
original stagnation reason. A subsequent small change now preserves the
original reason and appends the coverage gap. Its 27 completion regressions
pass, including recovery within one active attempt and preservation of the
original cause. This final message-preservation change is not part of the
frozen live build above. The earlier combined regression set had 157 passes;
these final 27 checks are a targeted rerun, not 27 additional independent trials.

## Decision and remaining work

Do not publish this as a resolved long-coding regression or ask the user to
repeat the same acceptance test yet. No new live run remains running.
The changes address truthful completion and more accurate continuation state;
they do not establish reliable execution of this broad direct-owner task.

The next repair should give direct implementation the same bounded work-unit
discipline as serial coding workers: retain the original goal, one current
deliverable, inspected current sources, recorded effects and the next concrete
check in the existing task journal. Resume that unit rather than surveying the
whole project again. Reuse existing task/plan/contract records; do not add a
second independently mutable summary or another arbitrary read/request limit.
This is a proposed next implementation, not a feature claimed to exist here.
Validate it against this same preserved continuation, including truthful
handling of the unavailable Supabase integration. A single comparison cannot
establish whether model quality or context policy dominates every such failure.
