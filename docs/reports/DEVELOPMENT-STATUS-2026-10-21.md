# Development status - 21 October 2026

> Superseded for current local work by [22 October status](DEVELOPMENT-STATUS-2026-10-22.md).
> The build IDs and proposed architecture work below describe the preceding snapshot.
> See [implementation](ARCHITECTURE-IMPLEMENTATION-2026-10-22.md) and
> [validation](ARCHITECTURE-VALIDATION-2026-10-22.md) for the implemented follow-up.

## Local Windows follow-up

The owner's workspace-lock, compound-task delegation and contextual redesign
reports have local fixes in this checkout. Actual GLM/Electron runs verified
Spark → Mia → parent review, Japanese redesign (11/11 checks), and a stale HTML
write recovering into a sibling version without changing the original. See
[WORKSPACE-ROUTING-VALIDATION-2026-10-21.md](WORKSPACE-ROUTING-VALIDATION-2026-10-21.md)
for changes, genuine service evidence, test provenance and platform limits.
These changes are local; they do not update the remote branch or an installer.
Close the installed app and run `Spustit-Relay-AI-Nahled.cmd` here. It uses the
bundled Electron runtime, so Node need not be on the user's PATH. Latest local
build: `.release/stop-cancelled-image-2026-10-21/.next-check`, ID
`TgEnbovkwu3w-VhXsKmfv`.

The subsequent Stop/deletion fix separates a locally settled image request from
an unconfirmed remote outcome. A genuine GLM + configured image-service request
was stopped in visible Electron: one image POST, local terminal state about
61 ms after Stop, no automatic queued follow-up, successful explicit next task,
and ordinary chat deletion. The exact Czech CMD launcher also opened a visible
window and recovered the same hidden window on a second launch. Both checks used
isolated profiles. This is evidence for those scenarios, not a guarantee covering
every cancellation window. The owner's newly requested architecture audit is
recorded in [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md); further design changes
are proposals pending that review.

The subsequent coffee-website report exposed completion published before 45 s
of optional learning, causing a new send to receive 409 and a fake UI task
failure. Completion now follows resource cleanup, immutable receipt capture and
ownership release; bounded learning runs separately and yields to the next
request. Verified HTML has visible Website/Open website and source review
controls even when only a worker wrote it. Draft restoration preserves any newer
typing. Genuine GLM + visible Electron testing on this build confirmed an
immediate terminal-event follow-up (0 ms) accepted and completed, learning
cancelled, draft-preserving routing cancellation, and Website/Review after
reload. See the validation document for proof paths and explicit limitations.

The reported first-prompt pause was 8.602 s of current-model routing, with Jev
disabled in the saved settings. There was no competing Jev decision. The UI now
shows cancellable routing progress, and optional Jev plus model fallback share
one 25 s deadline with separate timing telemetry. Chrome is the main composer
control; native Share screen is in More options. Actual fresh-profile extension
pairing and native source metadata enumeration passed without screen capture.

The last Spark chat could not be deleted because its old `verify_task` preflight
refusal was still marked `outcome_unknown`. DELETE now invokes the same narrow,
evidence-based recovery before checking unresolved effects. Native Electron UI
reproduced the old 409 and confirmed deletion in the new build, including reload,
preserved unrelated history and unchanged workspace files. The focused native
suite passed 27/27 and TypeScript passed. The actual CMD launcher also passed with
the owner's normal PATH containing no Node executable. Tests used isolated
profiles; the owner's chat was not deleted. Close both the installed app and any
older preview window before launching this build.

Branch `codex/chrome-handoff-2026-10-20`, version **2.2.0-preview.1** (see
[RELEASE-2.2.0-preview.1.md](../releases/RELEASE-2.2.0-preview.1.md)). Not merged into `main`;
`main` is still Release 2.1.0. Yesterday's browser-control incident and its fixes are in
[DEVELOPMENT-STATUS-2026-10-20.md](DEVELOPMENT-STATUS-2026-10-20.md).

## Pokračování na jiném počítači (for the owner)

1. Repozitář: `git clone https://gitlab-master.nvidia.com/istanek/sparkai.git` (nebo v
   existující kopii `git fetch origin`), pak `git switch codex/chrome-handoff-2026-10-20`
   a `git pull --ff-only`.
2. `npm ci` - přibyl Playwright 1.63.0 jako vývojová závislost.
3. Ověření: `npm run typecheck`, `npm test` (asi 4 minuty). Na Windows ještě
   `npm test -- --electron-node remove-tree runtime-update speech-runtime offline-models integrations`
   - testy na Node 24 z Electronu, který aplikace opravdu používá.
4. Spuštění: `npm run app` (build a Electron), nebo pro vývoj `npm run dev` (jen 127.0.0.1).
5. Chrome: rozšíření z `extensions/relay-tab` (0.3.7) - v `chrome://extensions` Load
   unpacked, nebo přes Chrome > Pair Chrome browser > stáhnout rozšíření a pak Reload. Relay sám upozorní,
   když v Chrome běží starší verze.
6. Agentovi na druhém počítači dej přečíst tento soubor; root `AGENTS.md` je v .gitignore a
   na jiný počítač se nepřenese.

Pozor: na Windows nikdy nemaž složku, ve které je junction na sdílené `node_modules`, dřív
než junction odpojíš (`cmd /c rmdir <složka>\node_modules`). Node 24 v Electronu při
rekurzivním mazání smaže i cíl junction.

## What happened today

1. **Chrome follow-up** (commit d39172d, pushed): truthful failure causes, no substitute
   browser, extension versions in the log - which named the real cause of the
   `operation_failed` incidents: a covered Chrome window stops rendering. Extension 0.3.6
   keeps the shared tab rendering (focus emulation), so Relay can stay in front.
2. **Audit**: six area auditors and a critic verified 47 findings against code and logs
   (8 more were rejected). All were then worked in six isolated workstreams, each reviewed
   adversarially and fixed, merged, reviewed again for cross-workstream interactions, and
   followed up where the first pass was partial. Status of every item is in the table below.
3. **Junction-safe deletes**: a separate session found that on Electron's Node 24.21
   `rmSync`/`rmdirSync({ recursive })` delete what a junction points to. lib/removeTree.ts
   now does every recursive delete in lib/. Integrated here.
4. Version 2.2.0-preview.1 so logs and bug reports from this preview are not mistaken for 2.1.0.

## Verification

- Full suite on Node 22 at the handoff: 2448 tests, 2443 passed, 4 skipped, 1 failed - a
  load-sensitive test listed below, which passed 3 of 3 when run alone.
  Load-sensitive tests occasionally fail under parallel load and pass alone:
  portable-export-preparation, portable-local-launcher, portable-windows-integration,
  coding-orchestration, command-environment, chrome-tab-extension "forget followed by
  re-pairing", image-delegation "explicit image IDs or paths override..." ("Image changed
  while being read"). None of them is touched by today's changes.
- Electron's Node 24 subset (remove-tree, runtime-update, speech-runtime, offline-models,
  integrations, keys-at-rest, backup-chat-removal): 98 tests, 96 passed, 2 skipped (real
  symlinks need a privilege this account lacks; junctions are covered), 0 failed.
- `npm run typecheck` (TypeScript and checkJs for desktop files) and `eslint .`: clean.
- Every behaviour change has a test that was checked to fail without it.
- Not verified here: a real Chrome with Relay in front on the owner's machine (0.3.6/0.3.7),
  the ComfyUI uvx resolution with `--exclude-newer` (needs PyPI), physical x64 screen input,
  a macOS build, Czech dictation accuracy. UI checks: see "UI checks" below.

## Needs the owner

- Replace the Ollama API key in Settings: it has been rejected since 19 October. The app
  now shows the rejection and falls back to DuckDuckGo, but search quality depends on it.
- Register the Windows ARM64 GitLab runner (docs/WINDOWS-ARM64-RUNNER.md), set CI/CD
  variable `WINDOWS_RUNNER_READY=true`, and get one green `verify` pipeline.
- Reload the Relay Tab extension in Chrome (0.3.7) and try a task with Relay in front of a
  covered or minimized Chrome.
- If you use ComfyUI: it now ships switched off - enable it once in Settings > Accounts and
  MCP. The first enable installs its Python packages; check they install on ARM64.
- Physical validation: x64 screen input, Czech dictation, a real image-generation run.
- Decide: MCP keys are decrypted into the app's memory at start (like tokens), not only at
  launch; the docs now say so. Changing that is a larger rework (see item 43 below).

## Open or partial

- **10 (a)** No separate approval before the first runtime preparation of a stdio MCP
  server; enabling it in Settings is the consent. **10 (b)** ComfyUI resolution pinned to
  2026-10-08T05:07:07Z, not yet installed online.
- **34** Run start: discovery now overlaps the start checks, and the metered skill advice
  runs after discovery; the request brief still precedes the advice (clarification rule).
  Measured only with fake endpoints.
- **35** Native window actions still take 2.5-4 s each (one PowerShell per action). A
  persistent helper needs validation on real hardware.
- **40** `engines` / `@types/node` are not aligned with Electron's Node 24 (needs a
  registry install); README documents the difference and `npm test -- --electron-node`.
- **41** Fixer takes no daily backups, so it has no "remove from backups" option; a
  database an earlier restore set aside (`spark-chat.db.replaced-*`) still holds deleted chats.
- **43** A key inside a bare URL argument (no credential flag) is not recognised; Settings
  says so and suggests adding the server by URL.

## Audit items

P1 = before the next release or hurting the owner now; P2 soon; P3 nice to have.

| # | P | Status | Finding |
|---|---|---|---|
| 1 | P1 | done | Post-handoff fixes only on one disk; untracked module; no clean full run |
| 2 | P1 | done | feature-guide test failed on every clean checkout (line endings) |
| 3 | P1 | done | Outdated or not-reloaded Relay Tab extension went undetected |
| 4 | P1 | done (owner: key) | Rejected search key still offered every run, Settings said ready |
| 5 | P1 | done | fetch_page renderer had no permission, pop-up, navigation or download handlers |
| 6 | P1 | done | Claude on the NVIDIA gateway failed on every run (temperature) |
| 7 | P2 | done | Continue switched Czech chats to English |
| 8 | P2 | done | Screen frames never packed out of context |
| 9 | P2 | done | Jev reviewed screen runs it could not see |
| 10 | P2 | partial | ComfyUI MCP shipped enabled and installed PyPI code without approval |
| 11 | P2 | done | One Chrome read hiccup revoked the control grant |
| 12 | P2 | done | Failed and blocked runs did not say what broke |
| 13 | P2 | done | Read-aloud stopped when the run finished |
| 14 | P2 | done | Czech speech split at every date and abbreviation |
| 15 | P2 | done | Browser pin covered only the `browser` tool |
| 16 | P2 | done | No approvals after reading untrusted mail, Drive or web content |
| 17 | P2 | done | fetch_page had no network boundary |
| 18 | P2 | done | Session input on a terminal window bypassed command safety |
| 19 | P2 | done | The C dictation shortcut recorded inside Settings and dialogs |
| 20 | P2 | done | Settings discarded unsaved edits without warning |
| 21 | P2 | done | Guide and approval card pointed to controls that did not exist |
| 22 | P2 | done | Fixer install/uninstall script had no busy-retry |
| 23 | P2 | done | Build leftovers filling the disk (`npm run clean:builds`, dry run by default) |
| 24 | P2 | done | Playwright not declared |
| 25 | P2 | owner | GitLab CI never ran (verify is manual until a runner exists) |
| 26 | P2 | done | "Pairing is remembered" after the extension forgot it; Relay could not forget |
| 27 | P2 | done | Releases not tied to a commit |
| 28 | P2 | done | macOS fixes never merged (findNpmCli, activate) |
| 29 | P3 | done | Fixer had no Continue and showed raw tool ids |
| 30 | P3 | done | run.round did not log tool names |
| 31 | P3 | done | One Jev switch turned everything off |
| 32 | P3 | done | Drive and Gmail could not read PDF, DOCX, Sheets, Slides, attachments |
| 33 | P3 | done | Coding review gate forced full re-reads of large files |
| 34 | P3 | partial | 5-14 s of serial pre-work before the first model request |
| 35 | P3 | partial | Per-action approval fragile (done); native actions slow (open) |
| 36 | P3 | done | Relay Tab captured at full resolution and polled forever |
| 37 | P3 | done | One click deleted a chat permanently (now Undo for 10 s) |
| 38 | P3 | done | Finished turns folded away the prose being read |
| 39 | P3 | done | Repo hygiene (previews.lnk untracked, launches from run folders) |
| 40 | P3 | done | Lint and typecheck for desktop JS; Node 24 test mode |
| 41 | P3 | done | Deleted chats in backups: secure delete, optional removal from backups |
| 42 | P3 | done | `npm run dev` listened on all interfaces |
| 43 | P3 | done | MCP keys in URLs and arguments now encrypted |
| 44 | P3 | done | Accessibility: dialog focus, announcements, language, no tooltips |
| 45 | P3 | done | Edit and resend, regenerate |
| 46 | P3 | done | MCP OAuth 2.1 sign-in |
| 47 | P3 | owner | Physical validation backlog |

## Workflow notes for the next agent

- Parallel work used git worktrees under `.claude/worktrees/` with a `node_modules`
  junction. Remove the junction before deleting a worktree (see above).
- `.release/` is gitignored and holds this machine's preview stages; the versioned
  scripts are `scripts/prepare-release-stage.mjs`, `scripts/release-stamp.mjs`,
  `scripts/deliver-release.mjs` (see RELEASING.md).
- Model-facing tool text lives in `lib/tools.ts`; user-facing guide text in
  `docs/FEATURES.md` - after editing it run `node scripts/bundle-feature-guide.mjs`.

## UI checks (in progress at the handoff)

`npm run test:ui -- --build-dir=.release/chrome-browser-build/.next-release` was running
against the preview build (BUILD_ID `F_epV3FC7tiwU5qV0yBJr`) when this was pushed. The
first 27 checks: 9 passed, 18 failed. The failures seen so far look like expectations that
predate the 2.0.0 visual refresh rather than today's changes - ui-black-theme expects a pure
black sidebar and gets `rgb(16, 16, 16)`, ui-design expects 13 px text and gets 12 px,
ui-light-wallpaper does not find the wallpaper URL, ui-artifacts finds "Generating an image"
twice in the run steps. Not yet established: the same checks against the 20 October build
(before today's changes). A check that fails there too is older debt; one that fails only
on the new build is a regression to fix. The SUITE list in scripts/ui-checks.mjs dates from
2026-10-10 (48 of 50 passed then). Logs: `tests/.tmp/ui-checks/<name>.log`, summary.json.

## The machine this was done on (C:\Code\spark-chat)

- The main checkout is still at d39172d on this branch. A separate session's junction-safe
  delete work was left uncommitted there; it is committed on the branch now (5896aa9), so
  those working-copy edits can be dropped when the checkout is updated. Updating it removes
  `previews.lnk` from the working copy (it is no longer tracked): copy it aside first and
  put it back; `*.lnk` is ignored now.
- The launcher `Spustit-Relay-AI-Nahled.cmd` in the main checkout still runs the 20 October
  build. The current preview is in the integration worktree:
  `C:\Code\spark-chat\.claude\worktrees\integrate\Spustit-Relay-AI-Nahled.cmd`.
- Worktrees still present under `.claude\worktrees`: integrate, f-mcp, f-backups,
  f-tooling, f-runstart, f-removetree (all merged into the branch), each with a
  `node_modules` junction. Remove each junction with `cmd /c rmdir <worktree>\node_modules`
  before `git worktree remove`. Next's standalone output under `.release\...\.next-release`
  also contains links; remove a build folder with Node 22, never with Electron's Node.
- Older preview builds kept in `.release`: `chrome-browser-build-bc7b59f` and
  `chrome-browser-build-Kf6FnmzSGTEsmzHKGYzt2`. `npm run clean:builds` lists what can go.
