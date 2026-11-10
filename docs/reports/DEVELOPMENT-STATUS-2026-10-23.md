# Development status — 23 October 2026

## Source synchronization

Changes were developed on `codex/jev-evidence-workflow`, based on published
Relay AI 2.2.0 (`be2471a6b0e2`). On 23 October the user authorized committing
these fixes and synchronizing them into `main` on both repositories. This is
a source update; it does not create a new installer, release or version tag.

## Repository access and GitHub copy

On 23 October the user separately authorized a private GitHub copy for access
from a Mac that cannot reach GitLab. The GitLab repository was cloned into an
isolated bare directory and its heads/tags copied without force or deletion.
All four branch refs, 21 tags and peeled annotated-tag targets were compared
against both live servers and matched. At the time of the initial copy, the
default branch was `main` at
`be2471a6b0e2c8e9fe79a579323552b35cac556a`.

- `origin`: `https://gitlab-master.nvidia.com/istanek/relay-ai.git`
- `github`: `https://github.com/istanek/relay-ai.git` (private, owner `istanek`)

Later on 23 October, both repositories were renamed from `sparkai` to `relay-ai`
at the user's request. The GitLab display name is **Relay AI**. Repository IDs,
Git history and the 21 existing GitLab releases were retained. Both remotes in
this checkout use the new URLs; the existing local directory remains `sparkai`.

The second remote is configured in this checkout. Its GitHub-specific local
credential helper uses the existing GitHub CLI sign-in; no credential is stored
in the remote URL. There is no scheduled sync or destructive mirror. For future
syncs fetch both remotes, inspect any divergence, reconcile changes and use
ordinary non-force pushes to each. Do not copy stale local `main` over a remote.
That initial copy did not include the uncommitted preview work; publication of
the fixes is a separate, subsequently authorized synchronization.
GitLab release pages and attached installer assets were not migrated with Git
refs. Copy evidence: `.release/github-copy-2026-10-23-proof.json`.

## Running the local preview

Start `Spustit-Relay-AI-Nahled.cmd` from the repository after closing the
installed app. The current follow-up stage is `.release/jev-preview-2026-10-23e`,
build `mPs16TtdjWuMKYQj7EGeq`; its launcher uses the normal app profile. The stage contains a
production build; starting it does not require rebuilding or installing Node.
The stage is local and ignored by Git. A fresh clone must use the source build
instructions in the README; this machine-specific preview launcher is not a
downloadable installer.
The launcher mechanism was tested with an isolated profile and a real visible
Electron window, including restoring that same window on a repeated launch.

## Implemented

- Jev can request a local correction or missing evidence for a specific,
  sufficiently supported review finding. Uncertainty alone does not trigger
  another loop. Original and revised answers remain recorded; unchanged
  findings/evidence stop for review. Stop prevents later review completion
  from restarting work. The runtime retains task ownership and permissions.
- Structured browser acceptance checks verify visible elements, loaded images
  and actual WebGL framebuffer drawing/changes in Chromium. They supplement
  the frozen task contract and current artifact hashes.
- Routing metadata can be joined with real run outcomes in a read-only local
  report. Offline comparisons validate permitted candidates and measurements,
  but cannot switch models or dispatch tasks. Production model selection has
  not been calibrated or enabled by this work.
- Small-context requests can defer historical notes/journal excerpts with an
  explicit recall marker while preserving the original stored snapshot. The
  current user request, identity and permissions remain intact. Redundant tool
  descriptions were shortened without changing schemas or authorization.
- Jev revisions now have a highlighted **Correction after Jev review** or
  **Revised after Jev review** label. A complete replacement collapses the
  original answer without removing it. Pending/unfinished revisions preserve
  access to the earlier answer, and a newer answer does not imply verification.
- Team activity shows both the actual coding worker and reviewer, including
  waiting, implementation, review and terminal states. Read results remain
  visible for the current coding task without becoming unread again.
- WebGL verification stops framebuffer sampling after sufficient static proof
  and uses bounded further observations for animation. Non-WebGL assertions
  do not install WebGL hooks.

See [the workflow](../JEV-EVIDENCE-WORKFLOW.md),
[measurement definitions](../JEV-OUTCOME-MEASUREMENT.md) and
[validation record](JEV-EVIDENCE-VALIDATION-2026-10-22.md).
The latest incident findings and follow-up checks are in
[runtime lag, Jev revisions and team activity](RUNTIME-LAG-AND-JEV-REVISIONS-2026-10-23.md).

## Executed evidence

The baseline actual-service desktop scenario passed on the earlier
`jev-preview-2026-10-23` build `6pyZL6Jn2-CIYCH_RhRp3`:
Spark/Mia routing and handback, an autonomously created WebGL website,
five recorded acceptance/artifact checks, Website delivery and source-panel UI,
a factual answer checked by real Jev, and an 8197-byte current request plus
actual file read in a 16k configured window with existing task history.
Installed configuration was unchanged and no user chats were copied.

The real Jev repair/Stop probe uses deliberately prepared wrong/corrected
candidates; it is not evidence of an autonomous model repairing its own answer.
Ten authored browser scenarios also passed in actual Electron. Regression
tests exercise controlled failures separately. Exact logs, counts and retained
failed attempts are linked in the validation record.
The baseline full native regression suite passed 2684 tests with zero failures and
four platform skips. Production build, type checks and changed-code lint passed.

The follow-up D build also passed production build/bundling. All 500 runtime
inputs compared with the checkout match (excluding only the stage's deliberate
Next tracing-root configuration). Its source digest is
`753fa05deac4457c40884b9c78abce4083f42885e2b1af588c4b1ff514c0d58e`.
Follow-up tests and their exact scope are recorded in the incident document;
the earlier full suite is not represented as a new full-suite run on D.
Actual composer-driven coding on D passed with a real external model, including
Mia implementation, Spark's own file read and verification, and role indicators
in the header, activity panel and bot selector. The user's recorded Jev revision
also passed actual Electron UI checks, including persisted dark mode and reload.
The installed configuration and original recorded conversation were unchanged.

Native execution was Windows x64. No new platform-specific dependency was
introduced, but ARM64 was not executed on this host. Framebuffer sampling is
bounded and does not establish design quality or every requested interaction.

## Final publication checks

The E preview removes tooltip attributes accidentally reintroduced by the
activity UI. Status text remains visible and activity icons carry accessible
descriptions. The language-attribute regression check now includes the retained
earlier answer in a Jev revision.

E passed production build and bundling. Its 500 runtime inputs match the
checkout, excluding only the intentional stage tracing-root configuration:
`tests/.tmp/jev-preview-e-runtime-proof.json`. Source digest:
`f81f10987a99017de3167d8811839d83e1b4a2ad393cddc033795d673eeea7e7`.
The earlier D live-model evidence remains a separate execution, rather than
being relabelled as a fresh model test on E.

The recorded Jev answer passed actual Electron UI checks on E, including its
revision label, expandable original, reload and persisted dark theme:
`tests/.tmp/jev-revision-recorded-1792745127885/proof.json`. The source record was
unchanged and this replay made no new model requests.

The recorded real coding task also passed actual Electron replay on E:
`tests/.tmp/coding-activity-accessibility-1792745125460/proof.json`.
The header, activity panel and bot menu show the completed worker/reviewer roles,
with accessible descriptions and no rendered tooltip attributes. No new run,
message or model usage was created; the original test database stayed unchanged.

The final complete native suite ran 2,719 tests: 2,713 passed, four platform
cases skipped, and two accessibility checks failed before the tooltip/test
correction above (`tests/.tmp/pre-publish-native-2026-10-23.log`). Both findings
were fixed; the affected accessibility, bot and coding activity tests then
passed 25/25 (`tests/.tmp/activity-accessibility-native.log`). The complete
suite was not rerun after that narrow fix. Final TypeScript/desktop JavaScript
checks passed, and lint has no errors (13 warnings in the broader changed-file
check; none in the final accessibility files). No failing check remains
unresolved. All evidence logs are local and ignored by Git.

Live repository checks on 23 October found no registered GitLab runner and no
project-level `WINDOWS_RUNNER_READY` variable. GitLab verification and packaging
therefore remain manual and were not executed as part of this synchronization.
GitHub has no workflow configured. Local checks must not be described as a
passed remote pipeline. The Mac is intended for building the macOS installer
from the synchronized GitHub source; it does not require an independent source
branch or separate application version.

## Next evaluation boundary

Collect representative, independently labelled task outcomes before changing
routing thresholds or enabling automatic model selection. The local shadow
report is an evidence-gathering mechanism, not proof of cost/quality benefit.
Keep original raw evidence and distinguish unknown usage/outcomes from zero.
No paid candidate replay or automatic deployment follows from that report.

Before preparing a later release, use a fresh stage and recheck its runtime
hashes, platform builds and actual launch. This preview should not be silently
relabeled as a published 2.2.0 installer.
