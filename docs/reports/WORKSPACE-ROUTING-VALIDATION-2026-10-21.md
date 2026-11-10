# Windows workspace, routing and runtime validation — 21 October 2026

This is a local follow-up on `codex/chrome-handoff-2026-10-20`, based on
`dea218f3710f915f1fc97866bdd46df51590f351` (2.2.0-preview.1). No installer, release,
push or merge is part of this follow-up. The installed personal profile was read
for diagnosis; tests use separate profiles, databases and workspaces.

## Follow-up: Stop during image generation

The next reported deletion blocker was a different, genuine cancellation:
`mvigygkfm7mso7` stopped during `generate_image`. Its one tool result contains the
code-owned cancellation message, while its operation was still marked
`outcome_unknown` and held the entire workspace. The local request had already
settled; uncertainty concerned the remote service, not a writer still running.

The intended behavior is now: Stop cancels local work, a settled image request
does not hold the workspace or prevent ordinary chat deletion, and work resumes
only after an explicit user request. The durable operation retains remote
uncertainty instead of claiming success or automatically repeating generation.
Exact historical cancellation evidence is recovered without changing the
original tool message. Incomplete or ambiguous evidence is not guessed from age
or a missing process. Local process termination that cannot be confirmed remains
a separate condition.

Opening a historical chat and downloading its run record projects current
operation settlement over the saved receipt. Its acceptance criteria,
verification, file hashes and other historical evidence are preserved; the
receipt is never rebuilt using a later turn's state. Deletion removes journal
files only after its database transaction commits.

The Stop UI also sends cancellation before screen-share cleanup and vetoes
automatic queued follow-ups for that attempt, including a late completed event.
The queued text stays available for the user to send. A subsequent explicit
send also supersedes old pending queue claims, and only consumes its submitted
draft snapshot, preserving newer text or attachments.

Validation on `.release/stop-cancelled-image-2026-10-21/.next-check`, build
`TgEnbovkwu3w-VhXsKmfv`:

- Baseline actual Electron UI reproduced DELETE 409 on the prior build:
  `tests/.tmp/cancelled-image-delete-blocked-1792609705710/proof.json`.
- Fixed actual Electron UI passed ordinary DELETE 200 and subsequent GET 404,
  with no additional release/acknowledgement. Actual conversation GET and run
  download exposed the recovered operation without rewriting the saved receipt;
  the Release button disappeared. An unrelated unknown command stayed protected,
  unrelated chat history and workspace bytes stayed unchanged. Proof:
  `tests/.tmp/cancelled-image-delete-deleted-1792609987287/proof.json`.
  These two checks seed sanitized metadata from the real cancelled request into
  isolated SQLite, then exercise actual UI/HTTP. They do not claim to generate
  or cancel a new remote image.
- Focused native backend checks: 85/85 across cancellation, legacy recovery,
  explicit retry ancestry, image errors, memory, backup and deletion behavior.
  Logs: `tests/.tmp/cancelled-image-native.log` and
  `tests/.tmp/cancelled-image-deletion-native.log`. The cancellation regression
  also aborts a genuine HTTP socket to a controlled local endpoint; this is
  supplemental transport coverage, not a remote-provider test.
- UI/state checks: 37/37 (`tests/.tmp/stop-ui-tests.log`). Final native focused
  checks: 31/31 (`tests/.tmp/stop-image-final-native.log`). Their initial sandbox
  run could not confirm one test child had exited (30/31); the same check passed
  under native Electron. TypeScript, desktop JS typecheck and production build
  passed. `tests/.tmp/stop-image-stage-integrity.json` confirms all 450 staged
  runtime source files match the checkout.
- A separate genuine GLM (`glm-5.3-flash`) run called the configured image
  service (`openai/openai/gpt-image-2` on `inference-api.nvidia.com`). A native
  transport observer recorded exactly one image POST; Stop was clicked 100 ms
  after dispatch. The local run became terminal approximately 61 ms after the
  click, with `remote_outcome_unknown` and no remaining workspace owner. Queued
  text returned to the composer without an automatic send. A subsequent explicit
  user request completed, wrote and verified `after-stop.txt`, and ordinary UI
  deletion returned 200 followed by GET 404. No late local image file or image
  retry appeared. Remote completion/charging is intentionally unconfirmed.
  Proof: `tests/.tmp/live-stop-image-1792610190991/proof.json`; screenshots:
  `stopped-draft-retained.png` and `stopped-and-continued.png` in the same folder.
  The isolated encrypted credential copies were removed; original configuration
  hashes stayed unchanged. Two earlier driver failures happened before any image
  dispatch (Electron evaluate import support, then a preflight request); their
  proofs remain in `live-stop-image-1792610023985` and
  `live-stop-image-1792610055389`. They are not successful live checks.
- The actual Czech CMD launcher passed with the owner's normal PATH: a visible
  Electron window opened and a second launch restored the same hidden window.
  Evidence: `.release/stop-cancelled-image-2026-10-21/tests/.tmp/local-launcher-1792610292810/proof.json`.

The architecture audit subsequently identified a separate source-level Stop
race during final browser cleanup, and broader operation-classification gaps.
They are documented in [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md), not claimed
to be covered or fixed by the successful image-cancellation scenario above.

All runtime tests here run on Windows x64. The changes use shared TypeScript
and do not change native runtime selection or ARM64 packaging; ARM64 hardware
execution has not been tested on this machine.

## Follow-up: deleting the last Spark chat

Read-only inspection of the installed profile confirmed that its only Spark chat
still contained the exact old `verify_task` no-acceptance-checks refusal. No check
had started, but the persisted operation was `outcome_unknown`. The DELETE route
previously checked unresolved operations without invoking the narrow recovery
already used by workspace acquisition. Deletion as the first action therefore
failed even with the other workspace fixes present.

DELETE now calls `recoverWorkspaceWriters()` after the active-run guard and before
the unresolved-operation scan. Matching terminal legacy evidence can be repaired;
active runs, ambiguous evidence and actual unknown effects remain protected.
The owner's database was read only and their chat was not deleted.

Validation of this follow-up:

- The focused native Electron suite passed 27/27 and TypeScript passed; logs:
  `tests/.tmp/delete-last-spark-native.log` and `delete-last-spark-tsc.log`.
- Actual Electron UI on baseline `M--Zwc1wi6Mz79wdx4syC` reproduced DELETE 409
  with the chat and writer owner retained. Evidence:
  `tests/.tmp/last-chat-blocked-1792605582395/proof.json`.
- Actual Electron UI on `YLNLA9laTgH9VhWjTGks4` returned DELETE 200, followed by
  GET 404 and an empty Spark list after reload. The unrelated Mia chat/message and
  workspace sentinel file were unchanged. Evidence:
  `tests/.tmp/last-chat-deleted-1792605706517/proof.json` and `deleted.png`.
  The regression uses real Electron, HTTP routes and SQLite. It executes the real
  preflight refusal, then seeds only its historical operation classification in
  a separate profile; no route/model responses or user chat contents are copied.
  It asserts the operation is still unknown immediately before clicking Delete,
  with no recovery-panel request masking the regression.
- The helper initially failed the repository's isolation scanner because its
  root variable name prevented tracing the already separate test profile.
  It now follows the recognized `root/tests/.tmp` convention; the unchanged
  hygiene/retention suite passed 13/13 and the actual UI test was rerun above.
  Logs: `tests/.tmp/delete-last-chat-hygiene.log` (initial failure) and
  `delete-last-chat-hygiene-fixed.log` (pass).
- The exact Czech CMD launcher opened a visible native window and restored that
  same window on repeat launch with the owner's ordinary PATH and no Node on it.
  Evidence: `.release/delete-last-chat-2026-10-21/tests/.tmp/local-launcher-1792605594907/proof.json`.

The broader evidence below belongs to the earlier builds identified there, rather
than a repeated full-suite run on this small DELETE-route follow-up.

## Findings from the owner's actual records

- `chat_1.json`: the run stopped at the context estimate, with most of its request
  allowance still available. Four saved images contributed to the estimate.
  The two failed `obs_recall` calls used image attachment IDs rather than text
  observation handles. The current branch already contains resolution-aware
  image budgeting; this work adds genuine image recall and read-coverage fixes.
- `chat_2.json`: image generation and verification were refused because another
  run held the workspace. The installed database identifies a terminal
  `verify_task` operation whose exact recorded error says no acceptance checks
  existed. No check started. The agent's explanation about an `index.html` write
  was not supported by that operation record.
- The Jev key saved by the owner decrypts successfully through the actual Electron
  secure-storage bridge and works against the real service. At the time of the
  read, the installed profile still had Jev disabled. The tests enabled it only
  in their own copy; they did not change the owner's preferences.

## Changes

### Workspace ownership

Verification preconditions now report that no action started. Recovery recognizes
only the exact older no-checks refusal, with a single matching terminal operation
and persisted tool result. It preserves the original error. Missing evidence,
live operations and genuine unknown effects retain their reservation.

Image generation configuration failures before network dispatch also report a
definitive refusal. The typed image error remains intact. A real HTTP 503 after
dispatch remains an unknown outcome and blocks conflicting writes until review.
An actual stale-hash HTML edit preserves changed bytes and does not poison the
writer reservation for another chat.

Windows acceptance-command preflight also rejects the proven impossible
`Get-Content ... | Select-String ... -Quiet` assertion expecting literal `False`.
The existing nonexecuting PowerShell AST parser recognizes only the narrow literal
pipeline, with genuine cmdlet metadata. Explicit Boolean casts, `Write-Output`,
conditional exit checks and other command forms retain their behavior. Guidance
preserves the absence condition; deleting the expected output alone would weaken
it. Existing frozen criteria are not rewritten or declared successful.

A blocked chat can show the holding chat and open it. Explicit review releases
an unknown effect as `reviewed`, never as successful. The new local API is in the
authenticated HTTP route inventory; another chat's contents are not added to the
model context. Release is refused while its owner is still working.

### Conflicting HTML replacements

The owner's requested recovery is a sibling version rather than overwriting a
changed original. A typed, pre-write hash conflict on a complete HTML/HTM
replacement creates the next free sibling (`index-v2.html`, `index-v3.html`, …).
The target is created exclusively; a racing writer's file cannot be replaced.
The actual new path is tracked in Undo, file changes and the preview, with an
explicit notice that the original was preserved. Ask mode approves the new path
through its existing approval mechanism, then rechecks current permissions.

A stale line/text patch cannot safely be applied to changed bytes. Its structured
result instead instructs the agent to read the current full file and create the
suggested sibling. No new file is claimed before it exists. A genuine busy or
unknown workspace operation is not bypassed. An original-path `verify_command`
is not silently reused to declare the sibling verified.

Structured acceptance criteria retain their original expected content and are
bound to the actual sibling using successful tool results plus matching file-change
records from this task (including coding children). Version chains are followed;
missing or undone creations fail. A saved arbitrary command or project script
does not acquire that binding automatically. If it cannot be shown to check the
new file, verification reports that limitation instead of claiming success. The
new file remains available and this definitive outcome does not lock other chats.

### Routing and coordination

A combined brand, graphics and implemented website request selects a workflow
with a coordinator and coding worker. Classification uses the configured roles,
not the names Spark or Mia. Explicit requests not to delegate, concept-only
requests, permissions and uncertainty retain their existing safeguards.

Jev remains the preferred classifier. If the optional service is absent or
unavailable, the selected chat model can make a bounded JSON routing choice.
A negative or uncertain Jev answer is not overridden. The fallback records actual
model requests separately from Jev, binds them once to the exact task, and charges
them to its shared request allowance. The selected-model deadline is 25 seconds;
the UI allows 30 seconds. A real Spark2X response took over 13 seconds, exceeding
the former 10-second deadline.

Unbound routing attribution is retained across delayed confirmation. The matching
token is only accounting metadata: it cannot grant permission. Exact prompt,
source, target and one-time binding checks still apply. An overnight confirmation
must not discard already spent model requests and regain the full task allowance.

A coding coordinator must define executable acceptance checks and expected files
before its first workspace effect. An image generation cannot freeze an incomplete
contract that would prevent the subsequent worker from starting. A refused action
does not freeze the contract; real effects still do.

For a short same-chat design follow-up, routing now includes the masked objective
and artifact paths of the existing coding task. Nonempty recent context is retained
before optional long personas; layout/style changes to that existing website can
select its existing team. This does not lower confidence thresholds or turn an
uncertain noncoding choice into a forced transfer.

The coordinator reviews resulting text with `read_file` and supported raster
images with `view_image`. Image evidence must belong to the parent after the
latest worker, match the current file hash and include actual retained pixels.
Worker prose, old views and metadata alone cannot satisfy that check. Files
changed after review require another inspection. Original acceptance checks remain
unchanged throughout continuation.

### Context

`obs_recall` can recover a saved image attachment or frame archive from the same
conversation. Historical pixels do not grant screen-control access or represent
a fresh view. A partial file read does not suppress a later larger read. Omitted
unarchived text must be read again.

The image-recall tool description stays within the original catalog size to
preserve supported 16k contexts. The diagnostics breakdown now uses the same
combined rounding as the actual input reservation.

### Test and local-launch maintenance

UI checks open the current team menu, select the current-file view, handle unsaved
settings, and use current labels and permission lists. Browser screenshot checks
allow native DPI rounding while still checking the actual captured dimensions.
The image fixture is a correctly encoded PNG that passes real decoding.

Isolated build stages include the tested launcher and repository browser skill.
The launcher forwards arguments; its native-window test uses `--wait` to observe
the actual Electron process, server and repeated-launch behavior.
The final Czech shortcut invokes the staged Electron runtime directly to execute
the launch helper. The owner's normal registry PATH contains no Node executable;
testing only with the development PATH would have missed that failure. The final
shortcut passed the same native-window test with the real machine/user PATH and
no Node dependency. The spawned app clears `ELECTRON_RUN_AS_NODE` as before.

## Live evidence and its limits

- Actual GLM on GB300 read 150 lines after a 10-line read, recalled saved image
  pixels, and correctly identified all four randomized image colors in one real
  request within a 32k budget. No model mock was involved.
- The exact Czech coffee/WebGL prompt selected Spark and Mia with both the real
  Jev service and the actual selected-model fallback. Confidence thresholds were
  preserved. Tests also covered explicit no-delegation and concept-only requests.
- A full native Electron run created actual graphics and a real Mia worker. Mia
  wrote and checked the web page. This exposed the binary-image review bug; the
  task honestly ended `needs_review`. Its database and artifacts were preserved
  for a real Continue after the image-review fix.
- That real Continue completed all 11 acceptance checks on build
  `Dm9vtDL7I8t__kHW00LIP`, using the same contract and task. Shared usage rose from
  31 to 36 of 96 requests, all eight original workspace files retained identical
  hashes, and no extra image or worker was generated. The coordinator re-read the
  HTML, viewed both actual PNGs and performed verification.
- A new message in that same chat, `Predel design na japonsky minimalismus.`,
  reproduced a separate continuation problem on build `-nSp5uEKqVYUXLNhcyH0L`.
  There was no workspace lock, but uncertain routing left an ordinary worker run;
  tool arguments were truncated and the run ended without modifying the website.
  This failed live attempt is retained; it is not counted as a completed redesign.
- After routing repair, the same prompt on `hh8rSJM6BuwQpaYQHIMMq` selected
  `continue_code` at 0.98 confidence and started an actual Mia worker. The resulting
  website has a cream/ink/red Japanese layout, two new generated images and a
  working WebGL canvas; independent Chromium inspection recorded no JavaScript
  errors. Spark read the HTML, viewed the images and verified the work. Eleven of
  twelve checks passed, but the task correctly remained `needs_review`: the model
  had frozen a `Select-String -Quiet` command expecting literal `False`, although
  Windows PowerShell emits no output on a pipeline with no match. The failed
  attempt and its browser proof are retained. The resulting pre-save fix passed
  13/13 native Windows checks, including actual no-match/match command execution,
  rejection before contract persistence and unchanged legacy frozen criteria.
- The final genuine replay on `M--Zwc1wi6Mz79wdx4syC` completed the whole Japanese
  redesign: parent `mvibcejawdxypc` and its Mia child both completed, the parent
  independently verified the actual changed page, and shared usage was 24 of 96
  requests. Runtime was 87.148 seconds, with no workspace lock. The parent had no
  output cutoff; Mia recovered one truncated output and completed successfully.
  The first screenshot helper timed out after successful task completion; its
  original proof is retained. Independent Chromium inspection of the same saved
  artifact confirmed the redesign, one WebGL canvas and no JavaScript errors.
  All eleven checks passed; parent and child used identical acceptance checks and
  the task has exactly one contract version. The consolidated evidence is
  `.release/workspace-routing-verified-2026-10-21/tests/.tmp/spark-harness-test-sm9Xvs/japanese-redesign-visual-1792599504684.json`.
- The actual GLM HTML-conflict run on `hh8rSJM6BuwQpaYQHIMMq` completed in
  10.611 seconds. An external change was made to the isolated file only after the
  model's real read. The original remained byte-identical, `index-v2.html` was
  created, and all four unchanged structured criteria verified that new file.
  The actual app's Review displayed the sibling. A separate real Electron browser
  check of those same bytes clicked its counter from 0 to 2 without JavaScript
  errors or another model call. The initial driver timed out opening a blank
  browser window after the successful model/UI checks; that failed driver proof
  is retained alongside the successful browser proof, rather than relabelled.
- The workspace-recovery test used the actual app, authenticated HTTP endpoints,
  SQLite and disk writes, with no route or provider mock. It verified recovery of
  the exact old refusal, continued blocking of a genuine unknown effect, navigation
  to its owner, explicit review and a successful subsequent write.
- The actual Czech CMD launcher opened a visible native window and restored that
  same window on a repeated launch on final build `M--Zwc1wi6Mz79wdx4syC`, including
  a separate run with the owner's real normal PATH containing no Node executable.
  The installed application was not closed by tests.
- Most broad UI scenarios use real Electron with controlled local service
  fixtures. These are UI regressions, not evidence that a real model/provider
  completed a task. They supplement the genuine service tests above.
- This machine is Windows x64. Shared runtime changes do not introduce an x64-only
  implementation, but no native ARM64 machine was exercised in this follow-up.

## Validation status

All 47 desktop UI scenarios have passed across the successive isolated candidates
`UvTbrNUOd6ykEkNGTCMY1`, `Dm9vtDL7I8t__kHW00LIP` and `-nSp5uEKqVYUXLNhcyH0L`.
These are not 47 tests of one identical build. The later candidates were used for
the affected image-review, workspace and launcher paths. The broad suite uses
controlled service fixtures as described above. The final browser scenario also
passed with actual native browser interaction, screenshot pixels and HTTP traffic.

The native Electron runtime passed all 51 focused coding/workspace/image checks.
After the final HTML recovery change it also passed 30/30 conflict, version-binding
and workspace-recovery checks, including a real dispatcher/SQLite sequence, plus
7/7 task-artifact checks. Before the final PowerShell guard, the complete suite
passed 2,492 tests with four skips and no failures. After that guard, it passed
2,494 tests with four skips and one test-helper isolation check failure. That
helper now uses a fresh profile under its own `tests/.tmp` folder; the focused
hygiene/launcher-retention suite passed 13/13, and the real browser interaction
was rerun successfully. No failed product check remains known. The guard itself
passed all 13 native Windows checks. Final TypeScript passed; lint reported zero
errors and 31 existing warnings.

The sibling-creation checks use real files, SQLite, Undo and approval state:
48 passed, with one platform-specific skip. They cover a competing `v2` creation,
permission revocation while awaiting approval, preserved originals and skipped
old-path verification. The structured acceptance-target checks passed 35/35 alongside
existing HTML and project checks; they include the old-file-marker false-positive
counterexample, missing siblings, version chains and coding children. Final live
results are recorded above. All 449 runtime source files in the final stage match
the frozen checkout and source manifest; later launcher/test/documentation changes
do not modify that compiled application.

Evidence lives under ignored `tests/.tmp/` folders and isolated `.release/`
stages. Live-test credentials are removed when their app closes. Private run
records and copied credentials must not be committed.

## Completion, website delivery and routing follow-up

The owner's completed coffee website run exposed two separate faults. Its final
answer named `index.html` as inline text and its parent receipt had no writes of
its own, so the worker's verified HTML had no prominent open control. Separately,
the database advertised completion before optional learning finished. The log
records a 45,031 ms learning request; a follow-up during that interval received
409 before any new run was created. The UI then invented a local failed turn.

The lifecycle now closes run resources, saves the completed receipt and history,
and releases the workspace/conversation before emitting terminal events. Optional
learning uses a captured run-specific evidence/configuration snapshot in a
separately bounded job. A new request in that chat cancels the old optional job;
deleted history cannot be recreated by its late response. Learning never rebuilds
an earlier receipt from the next task's contract. A refused concurrent send keeps
its draft and does not display a task failure for a run that never started.

Completed, successfully verified HTML outputs now have a visible Website group
with Open website and source review controls, including outputs written by a
worker. Reopening the chat chooses that HTML ahead of supporting images. Explicit
opening checks the recorded hash and refuses changed bytes. Files are not hosted
or opened automatically. Independent actual Chrome inspection of the owner's
unchanged HTML confirmed its title, rendered canvas, three loaded HTML image
elements, zero JavaScript errors and zero failed requests. Evidence:
`tests/.tmp/delivered-website-proof.json` and `delivered-website.png`.

The first routing wait was measured from private metadata only: 8,602 ms total,
with the selected GLM request starting after 14 ms. Jev was disabled in the saved
settings, so there was no conflicting Jev decision. Routing now has one shared
25-second deadline across Jev and a possible model fallback, plus source/phase
timings without prompts or credentials in logs. Its role criteria are unchanged.
The UI displays the wait and a Cancel routing control that preserves the draft.

Focused native Electron checks passed: 68/68 for lifecycle/learning/task usage,
30/30 for routing (including a genuine HTTP timeout boundary and a deliberately
slow test provider), and 41/41 for chat state, artifact delivery, attachments and
routing confirmation. The deterministic model fixtures in these suites are
regression evidence, not live-model validation. TypeScript and checkjs passed.
Independent source review found no blocking lifecycle issue.

Chrome is now the primary composer control; native Share screen is under More
options, with Screenshot retained. The separate Chrome dialog does not require a
vision model or enumerate native windows. Actual Electron + unchanged extension
0.3.7 + fresh Chrome 156 pairing passed, including cancel/Keep/Forget, native
model guards, source metadata enumeration without capture, keyboard controls and
460-pixel layout. Evidence: `tests/.tmp/chrome-primary-1792607084169/proof.json`.
The driver could not observe a native renderer focus event and explicitly labels
its supplemental DOM listener check; hidden-window screenshot capture was also
unavailable. These are not presented as passing native focus or screenshot checks.
The tested Chrome build was `HLOb1PWXqNOBhiEDMUCGy`; those same production sources
are retained in the combined completion build. ARM64 was not physically run here.

The final combined build is `.release/run-completion-2026-10-21/.next-check`,
`3gXTrc3-iLV8Mp7XWKUlA`. All 452 runtime source files match the checkout. The
source record retains an explicit amendment for the late draft-preservation
fix, and the original pre-amendment record is kept beside it.

Actual visible Electron + GLM validation passed with learning enabled and no
route/provider mocks: UI cancellation retained the draft without starting a
chat; GLM wrote and verified the HTML; a follow-up dispatched in the first
terminal SSE callback (0 ms delay) received HTTP 200 and completed. An actual
learning provider request was cancelled by that new turn. Reopening the chat
showed Website/Open website and loaded the true HTML in Review; changed bytes
were refused by the production artifact API. The default external browser was
not launched by this UI test. Evidence and reviewed screenshot:
`tests/.tmp/live-run-completion-1792607787695/proof.json` and
`website-review.png`. Earlier attempts also passed the core model flow but hit
test-driver cleanup/ambiguous-selector failures; those logs/proofs remain.
The test used a fresh profile, copied no personal chats, removed copied
credentials and confirmed the owner's configuration was unchanged.

The final draft-restoration/reducer checks passed 12/12 and final
hygiene/runner/build-retention checks passed 23/23. The live screenshot still
shows a model-catalog availability label inconsistent with its successful
inference calls; that separate discovery discrepancy is not claimed fixed here.

## Local launch

Close the installed app and any older preview window, then run
`Spustit-Relay-AI-Nahled.cmd` from this checkout.
It selects `.release/run-completion-2026-10-21/.next-check`, build
`3gXTrc3-iLV8Mp7XWKUlA`, using the existing local profile. This is a local preview;
no installer was generated and the installed executable was not replaced.
The exact Czech CMD launcher passed with the owner's ordinary PATH (no Node
executable): it opened a visible native window and a repeated launch restored
the same hidden window. Evidence:
`.release/run-completion-2026-10-21/tests/.tmp/local-launcher-1792607864765/proof.json`.
