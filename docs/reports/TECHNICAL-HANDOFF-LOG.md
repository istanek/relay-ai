# Technical handoff: Relay AI

> **Historical status log, kept until 10 November 2026; not maintained.** It was docs/TECHNICAL-HANDOFF.md. For how the
> system works now read [ARCHITECTURE.md](../ARCHITECTURE.md); for setup and engineering rules,
> [DEVELOPMENT.md](../DEVELOPMENT.md). Entries below that call themselves current are current only as of their date.

## All repaired 2.5.0 packages published; Mac installed — 9 November, 16:48 UTC

All native Mac gates passed for runtime `25d0930` / build
`y-RsKMCdXV9ydp7Soc2nk`. The user selected Always Allow in macOS's legitimate
Keychain dialog; the same fixed candidate then passed normal startup and two
credential-persistence launches. Source and test bundles stayed unchanged.
The actual Qwen coding run `mw9gzk9baqflon` completed in 27.942 s, with ten
rounds, eight unchanged independent checks passed and protected fixtures intact.
Test-profile reasoning was off. Inference ran on the Windows host via SSH;
no Qwen checkpoint was installed or loaded on the Mac. A separate real run
stopped in 94 ms, and follow-up `mw9h4xg3zn41du` completed with `MAC_READY`.
All owned app/backend processes exited. The test-only SSH forward was closed
and the original Windows Qwen server remained healthy.

The user's `/Applications/Relay AI.app` is now the validated 2.5.0 bundle,
verified by its full inventory and strict signature. The previous 2.4.0 app is
retained under `~/.relay-app-backups/`. Personal config, encrypted secrets and
chat/bot database hashes were identical before/after replacement. The app was
left closed. See `tests/.tmp/macos-final-20261109-25d0930/personal-delivery.json`.

Mac DMG/ZIP, the ARM64 manifest, final README, measured validation report and
checksums are now published in the existing v2.5.0 release on both hosts.
GitLab completed at 16:44:49 UTC; GitHub completed at 16:48:04 UTC. All six
uploaded files on each host passed full download/size/SHA-256 verification
before their canonical links were switched. Windows/Linux assets stayed
unchanged. Existing GitLab link IDs were retained; superseded GitHub README
and checksum assets remain under dated backup names. Both release descriptions
contain the same reviewed final notes. The tag remains `acf9b784` pointing to
`156e0823`; repaired runtime source remains `25d0930`, with later docs-only
commits on both main branches.

Publication receipts, exact reviewed plans, events and recovery metadata are in
`tests/.tmp/gitlab-macos-refresh-final2-20261109/` and
`tests/.tmp/github-macos-refresh-final2-20261109/`. The local publication gate
initially rejected macOS's `/var` versus `/private/var` spelling of the same
temporary profile. Actual host symlink/same-file evidence now permits only that
exact alias; the original failed attestation is retained. No runtime, successful
test evidence or package bytes were changed to resolve it.

The Mac is ready to open from Applications without reinstalling. No model was
installed on it. Mac packages remain ad-hoc signed, not Apple-notarized; Windows
ARM64 native testing remains deferred to the user's machine. The earlier entries
below retain diagnostic and OS-permission failures, not current blockers.

## macOS candidate and remaining interactive gate — 9 November, 16:15 UTC

The user authorized the Apple Silicon installer on both release hosts and an
updated README for the same 2.5.0 release. Mac runtime source remains `25d0930`;
build `y-RsKMCdXV9ydp7Soc2nk` uses the exact canonical Linux source archive.
Native build, host modules, 16 ARM64-capable Mach-O files, strict ad-hoc signature
verification and exact DMG/ZIP inventories passed. There are 18,190 application
payload files and 18,468 bundle entries including framework links and executable
modes. This is not notarization or a successful GUI/model test.

Local verified artifacts are in `dist/macos-final-20261109-25d0930/`:

- DMG: `81399f19a27585d44c394894fceb5a09aa7445b776e8f5dd14f0c7c5c4427bab`
- ZIP: `379792acbc3f728868a3c2d3fc6200d935439c1e57cb24d79e5ff259acacc5ff`
- Manifest: `1d9806fe33b7892ddcf04591cbf904ff2a5ecb03488da64a6e38028b9db0ceb4`

`tests/.tmp/macos-final-20261109-25d0930/download-proof.json` binds these to
the source export, build status, host proof and archive audit. The first static
diagnostic assumed an unshipped build stamp and failed; its corrected run uses
the actual manifest and packaged BUILD_ID. Both records are retained.

SSH direct launch ran in macOS's Background audit session and Keychain denied
interaction. A legitimate LaunchServices launch reaches the user's GUI session.
The user approved its first Keychain prompt, but startup had already timed out.
Fresh temporary app copies requested permission again. Tests now share one
verified bundle at `/Users/igorstanek/relay-macos-test-candidate-20261109-25d0930/Relay AI.app`
with separate empty profiles. The current request for personal Keychain approval
is still pending; no credentials, model or Stop test may be declared passed.
One older isolated test required exact-PID force cleanup after SIGTERM could
not interrupt a Keychain modal call; no shared SecurityAgent process was killed.

Remaining order: actual native GUI/Keychain test, genuine credential restart,
bounded real coding and Stop/follow-up, final shared-bundle integrity/cleanup,
then Mac/docs publication. Qwen runs on the Windows host; the test-only reverse
SSH forward binds Mac `127.0.0.1:18080` to Windows `127.0.0.1:8080`. It does not
expose a public listener or establish native Mac GPU inference. Close only the
recorded owned tunnel after testing.

Existing Mac 2.4.0 installation and personal profile are unchanged. The app is
idle and user-owned, so a reversible application replacement is possible after
the native gates pass. No Mac release mutation has occurred. Prepared ignored
publishers require real proofs plus final README/validation notes, preserve the
completed Windows/Linux assets and original tag, and fully download/hash staged
files before replacing or adding canonical links.

## Final Windows/Linux repair delivery and Mac validation — 9 November, 16:00 UTC

Runtime source is frozen at `25d0930d6c21ce094a07be136755770dba132c3e`
and is on both remote main branches. The original v2.5.0 tag is unchanged.
The earlier failed candidates below are retained history, not delivery blockers
for the new candidate. See [the measured repair report](REPAIR-VALIDATION-2026-11-09.md).

- Complete source regression: 3,397 pass, zero fail, seven conditional/platform
  skips; TypeScript/checkJs/whitespace checks passed.
- Windows build `vViY7qi-qstsX_oVaIbqJ`: actual x64 UI/native/credential/browser
  tests passed. Both installers were extracted and checked against their payload
  manifests. ARM64 native execution is still deferred to the user's machine.
- Actual final x64 Qwen coding run `mw9ekaxjvrr8q1` completed in 319.190 s:
  27 model calls with the complete brief retained, four public plus five
  independent HTTP checks, three protected inputs unchanged, managed server
  stopped, and no owned process/listener/task left over. This is a bounded
  repair test, not an endurance result or a real Supabase integration test.
- Linux ARM64 build `PQ8nhlDTmgG5oOL-A1ZaE`: actual desktop, encrypted settings,
  restart, browser, window controls and Nemotron text/tool/Stop checks passed.
  Final Nemotron readiness took 360.065 s. The user's original Omarchy profile
  and all five connections were preserved across actual deployment/restart.
- GitLab's existing Windows and Linux 2.5.0 download links now point to these
  packages. Every staged upload was fully downloaded and SHA-256 checked before
  switching links; prior package bytes remain retained. The GitHub mirror
  completed at 15:59:55 UTC: 12 staged assets fully downloaded and verified,
  old bytes retained under backup names, unrelated assets and tag unchanged.
- Apple Silicon macOS build `y-RsKMCdXV9ydp7Soc2nk` has been produced from the
  exact canonical source archive. Its first native check exposed macOS Keychain
  access denial when launched in an SSH Background session. Normal GUI-session
  launch is being investigated; Mac publication is gated on actual native
  checks and credential persistence. Existing `/Applications/Relay AI.app`
  version 2.4.0 and its personal profile are untouched at this point.

Local evidence: `tests/.tmp/repair-final2-checks-20261109.json`,
`tests/.tmp/repair-final2-architecture-20261109-r2.json`,
`tests/.tmp/repair-final2-qwen-20261109/proof.json`,
`tests/.tmp/linux-final-20261109-25d0930d6c21/`, and
`tests/.tmp/{gitlab-windows,gitlab-linux,github}-refresh-final2-20261109/`.
Current documentation edits do not alter the frozen runtime or rebuild packages.

## Complete regression gate and inventory isolation — 9 November, 14:50 UTC

The first complete Electron suite finished with 3,383 passes, 13 failures and
seven platform/conditional skips in 540.7 seconds. Those failures are retained
in `tests/.tmp/repair-final-checks-20261109.log`; this is not a passing gate.
The `882ec8a1` package candidates are held and must not be delivered.

The runtime issue was a dependency cycle introduced by the earlier Linux library
integration: localModels → vllmRuntime → vllmLibrary → offlineModels → localModels.
The repair moves the existing Safetensors inventory and path checks into a lower
level module. vLLM reads that inventory directly, while the combined catalog
still includes GGUF. Loading remains synchronous up to the existing operation
reservation; no new loading race or supervisor is added. The import-cycle and
related inventory/library checks passed 21/21.

Ten native-process fixture failures used Electron's executable as an external
Node interpreter. Tool environments correctly remove ELECTRON_RUN_AS_NODE, so
those fixture commands opened Electron instead of the intended checker/MCP
server. Using the test runner's explicit real Node path fixed all 18 related
checks, preserving Stop, crash, uncertainty, process identity and no-late-write
assertions. The remaining fixture differences concern shortened tool wording
and the existing policy allowing current source to borrow a soft output reserve
while retaining a useful 4k response. They must be tested as that policy, without
discarding source or claiming an 8k hard guarantee that the runtime never makes.

Rebuild from the reviewed inventory repair and repeat the complete gate before
native package/model acceptance and publication. The successful standalone
Nemotron environment test below remains valid; package validation is separate.

## Nemotron environment verified; final regression gate — 9 November, 14:36 UTC

The third isolated Linux startup passed with a complete, user-local Arm GNU
14.3 toolchain and a CUDA 13.2 SDK-layout overlay. The actual FlashInfer XQA
sources compiled, linked and loaded before the model trial. The overlay points
to the installed CUDA runtime and real driver libraries; no unsupported-compiler
flag, driver stub, system-compiler replacement or Python runtime replacement was
used. The original two failed trials remain retained below.

The same 52-shard Nemotron checkpoint became ready after **345.584 seconds**.
Actual text generation and structured automatic tool calling both passed. Total
trial duration including cleanup was **347.117 seconds**. The owned process list
was empty afterwards, port 8002 was closed, and the personal profile's
configuration and secrets were unchanged. Local evidence:
`tests/.tmp/linux-nemotron-complete-toolchain-20261109/` (`status.json`,
`vllm.log`, `text-response.json`, `tool-response.json`). This establishes the
runtime environment, not yet the final desktop package's controls.

The final context-focused Electron regression run passed **320/320** in 152.8
seconds. It checks stable persisted human projections, edited source invalidation,
exact recall, attachment deduplication, true serialized request budgets, contract
coverage and coding orchestration. The original 8 KiB input/minimum 384-token
output regression remains unchanged. Artificial sub-1k retry cases use the
runtime's 128-token floor and a meaningful scripted answer that actually fits;
they do not claim model correctness. Full checkout regressions, final native
packages and real model verification of those packages are the remaining gates.
No replacement installers or release assets have been published at this point.

## Compiler/library follow-up — 9 November, 14:16 UTC

The user installed the official side-by-side `clang20` package after sudo
required their password. System GCC 16 was not changed. A small real CUDA
sm121a kernel with `<vector>` compiled successfully, but that was insufficient
coverage: the second full Nemotron startup failed after 337.27 seconds in
FlashInfer XQA with `shared_ptr_base.h:2117: __builtin_is_virtual_base_of is
undefined`. Clang was still selecting GCC 16's standard-library headers.
Evidence: `/home/istanek/relay-diagnostics/nemotron-compatible-20261109T141021Z/`.
There was no HTTP readiness or model response. Owned cleanup passed and the
profile was unchanged. This second failure is retained, not reported as a pass.

The next diagnostic uses a complete compatible compiler **and** C++ headers,
installed in an isolated user directory. Reproduce the specific FlashInfer
compilation before spending another full model load. The new Relay compiler
fields are already implemented generically; no backend override, unsupported
compiler switch or global toolchain replacement is needed.

## Nemotron startup failure reproduced on Omarchy — 9 November, 14:02 UTC

The user's downloaded `nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4`
checkpoint is complete: 52/52 shards, 21.56 GB, revision prefix `bee7596`.
An isolated real startup used the existing vLLM 0.33.0/Python/CUDA runtime,
the same 32k context, one slot and GPU fraction 0.55, on loopback port 8002.
The first shard took 141.9 seconds before progress became visible; the model
then loaded all weights. Automatic Marlin selection was already working.

The server failed after 296.44 seconds during FlashInfer XQA JIT compilation
for sm121. **CUDA 13.2 nvcc rejects the host GCC version: versions later than
15 are unsupported.** This is a captured compiler error, not evidence of
insufficient model memory, a wrong ARM executable, or a missing shard.
Evidence on the machine:
`/home/istanek/relay-diagnostics/nemotron-load-20261109T135635Z/`.
The diagnostic recorded its own process group, reached no HTTP readiness,
cleaned all its processes, and left profile configuration/secrets unchanged.

Next: use a compatible side-by-side host compiler without changing the system
default, retain the startup log across restarts, expose actual load progress,
and configure the documented `qwen3_coder`/`nemotron_v3` parsers for this model.
Parser configuration is a separate tool-use correction, not the compiler fix.
No new Linux package or GitLab artifact has been published at this checkpoint.

## Real bounded Qwen repair passed; Linux follow-up — 9 November, 13:48 UTC

The command-policy candidate below completed the real packaged test in
`tests/.tmp/command-lifecycle-qwen-20261109/proof.json`. Root
`mw9b2zoxtlph4k` ran 13:37:35.793–13:45:19.690 UTC: **463.897 seconds**,
with one submitted user command and no manual Continue. Spark assigned Mia,
reviewed the result, strengthened missing verification links and completed.
The worker's earlier `needs_review` remains recorded; it is not erased by
the owner's subsequent successful recovery.

Both agents used the same real local Qwen3.8-27B-UD-Q4_K_M with Auto thinking
and 32k context. Actual wire: **25 model requests** (12 owner, 13 worker),
two metadata requests, two owner compactions, no retries or cutoffs. The exact
human brief survived **25/25** requests. Four public test cases and five
independent HTTP observations passed. All three protected inputs were unchanged.
The actual worker started `node server.mjs --port=56398` with `background:true`,
tested it and explicitly stopped that same owned command. The Windows Job was
empty afterwards; no owned processes, listeners or workspace scheduled tasks
remained. UI reload during the worker took 210 ms. No personal profile or
cloud credentials were used. The installed app and loaded model were untouched.

This proves one bounded HTTP implementation/delegation/managed-server scenario,
**not** whole-StavSpis acceptance, Supabase behavior, an hour-long run, or Linux
validation. The earlier failed whole-project trials and their safety
intervention remain below. The user confirmed StavSpis has no Supabase project.

Next authorized work: diagnose the user's already-downloaded Nemotron on
Omarchy, include the verified common harness repairs in Linux, and replace the
GitLab Linux 2.5.0 assets after native validation. The Linux persistent profile
must remain `/home/istanek/relay-linux-build-20261108/.release/interactive-profile`;
its five connections were restored and must not be replaced by a test profile.
As of this checkpoint no new package was installed, committed, pushed or published.

## Follow-up command-policy repair — 9 November, 13:25 UTC

The checkout now requires individual approval for recognizable host task/service
mutations in both Auto and Ask modes. It reuses `commandSafety` and existing
approvals; `Stop asking` cannot turn this into a blanket grant. Runnable file
writes and edits are inspected as their actual resulting contents, with the
same edit semantics and an input hash that prevents approval of stale bytes.
Read-only scheduler/service queries and ordinary workspace commands retain
their existing behavior. `run_command` directs servers to the existing managed
`background:true` path, with server checks performed by the same owning worker.

This is an explicit-command heuristic, **not** containment of arbitrary scripts,
native code, RPC or externally fetched code. The previous trial's Windows Job
did what it promised for its descendants; the missing safeguard was for work
handed to an OS broker. No new orchestrator or process-lifecycle layer was added.

Executed checks: 14/14 focused policy/approval tests, 136/136 related existing
workspace/approval/key-store tests, 147/147 context tests after the tool-schema
change, TypeScript, scoped ESLint and diff checks. A separate actual HTTP
server test verified Stop, closed port/process, a new PID on restart, and an
unaffected second server. Evidence logs use
`tests/.tmp/host-persistence-*-20261109.log` and
`tests/.tmp/human-context-after-host-policy-20261109.log`.

Frozen x64 build wrapper `.release/build-human-context-guidance-20261109.ps1`
ran 13:24:56–13:36:47 UTC and **passed**, including all seven actual packaged
UI/native/browser checks. Status is
`tests/.tmp/human-context-guidance-build-20261109.json`; UI evidence is
`tests/.tmp/packaged-actual-1794231365840`. BUILD_ID:
`lJCiT1t6ZcUMHbbWkY8Gq`; source digest:
`1b385274d47864540425c4c7834cf6f029b66aae3a66d8e9cae25c5c9c2e7640`.

The separately reviewed 600-second real-Qwen probe
`.release/live-command-lifecycle-qwen-20261109.mjs` was launched at 13:37:10 UTC
by `.release/run-command-lifecycle-qwen-20261109.ps1` (wrapper PID 75796).
Evidence/status/log use `tests/.tmp/command-lifecycle-qwen-20261109` and
`.runner.json` / `.driver.log` suffixes. Read actual terminal proof before
claiming any model-task success. That probe covers
one small offline Node HTTP repair, delegation, real responses, managed server
Stop and cleanup. It is **not** a repeated whole-StavSpis acceptance test.
The old full-StavSpis guidance launcher was explicitly disabled as superseded;
its historical driver stays immutable.

The full failed comparison's final wire audit retained the complete original
human brief in **138/138 requests** (59 owner including a retry, 79 worker),
versus 0/133 in its baseline. It lasted 36m10.387s and had 89 compactions.
This proves the measured context-retention repair, not model correctness.

## Safety intervention — 9 November, 13:10–13:12 UTC

The A0ufx trial below is **closed, stopped by the operator, and failed**.
Its third worker registered and started Windows Scheduled Task
`\stavspis-dev-server` after foreground `Start-Process` servers were correctly
terminated by their Windows Job. The task launched a dev server from this exact
isolated workspace outside the application's process ancestry. It had no time
trigger, but its registration persisted and its server survived the worker.
This was not authorized persistence and not a successful task completion.

Root sent Stop through the isolated app's real authenticated renderer session
(`POST /api/runs/mw98ur1qlh8ldq/stop`, **no body**). An earlier `{}` body was
rejected with HTTP 415. The root subsequently reached `stopped`; the driver
closed its owned app and archived evidence. Root verified the task's exact
action/working directory and each server PID's creation time, then stopped and
unregistered only that task and terminated its correlated processes. At
13:11:57 UTC the task, all five recorded PIDs and port-3000 listener were absent.
The installed Relay PID 53388 and Qwen PID 69924 remained running; `/health`
returned `ok`. No original project or installed application was changed.

Evidence in `tests/.tmp/stavspis-packaged-human-context-20261109`:
`safety-intervention.json`, `scheduled-task-cleanup-before.json`,
`scheduled-task-cleanup-after.json`, and the archived DB/wire/receipt.
**The old driver's `proof.passed=true` only records its narrower diagnostic
checks and missed scheduler-launched processes. It must not override this
intervention or be used as a delivery gate.** Original evidence is retained.
No autonomous completion, release readiness or complete process containment
was demonstrated.

The next work is a scoped command-policy correction plus verification of the
existing managed `background:true` path, not another uncontrolled model trial.
Command text inspection and Windows Job child lifetime are not an OS sandbox.
The future driver `.release/live-stavspis-lifecycle-20261109.mjs` leaves the old
driver immutable, fixes bodyless Stop, treats an operator safety intervention
as failure, and checks for scheduled task actions referencing its own workspace.
It never deletes arbitrary host tasks. Syntax and its real read-only Windows
task query passed; no new model run has been launched.

## Human-context repair comparison — 9 November, 12:34 UTC (historical setup)

The shared exact-human-context repair is in the checkout and frozen build
**`A0ufxV2WabM4gz8DUTzcX`**, source digest
`fdb5297344db5522f2a1e0d31a2fc6af9eef1d1cbd5f4b157f916f8758c284a3`.
Source stage: `.release/relay-human-context-20261109`; actual x64 directory
package: `dist/human-context-20261109/win-unpacked`. No new NSIS installers
were built for this candidate yet. Earlier `dist/continuation-20261109`
installers remain unsuitable for delivery.

The repair preserves actual chronological owner-chat user messages across
task boundaries and worker assignments, with later corrections taking
precedence. Generated specifications and coordinator explanations remain
proposals. Long input has explicit omissions and exact recall; user input,
working evidence and output reserve are included in context accounting.
147 context tests, 3 assignment regressions, TypeScript and scoped ESLint
passed. Independent code review found no blocker for live validation.

Actual packaged UI/native/browser and same-version profile-upgrade checks
passed: `tests/.tmp/packaged-actual-1794227231099/proof.json`. Old/new actual
build IDs differ, the isolated chat and bot settings persisted, and cleanup
passed. This was not an OS installer execution or a model acceptance test.

One new real-model comparison was launched at 12:34:08 UTC by
`.release/run-human-context-continuation-20261109.ps1`, wrapper PID **76956**,
driver PID **62240**. Status/log/evidence use
`tests/.tmp/stavspis-packaged-human-context-20261109` (with `.runner.json`
and `.driver.log` suffixes). Same immutable latest-history snapshot, original
Continue click, original bot profile, Qwen/Auto/32k/16k, 3,600-second deadline
and unlimited shared requests. All 30 original project file hashes matched
the previous baseline before launch. No Continue/restart or runtime/prompt
change is allowed during this frozen comparison. Read actual wire using
`.release/audit-human-goal-wire-20261109.mjs <evidence-dir>`; final retention
and task correctness are still unproven. Active root run is
**`mw98ur1qlh8ldq`**, first actual model request 12:35:17.012 UTC. The initial
read-only audit at 12:36 UTC measured exact full brief retention in 7/7 owner
requests (no worker requests yet). This is a running prefix, not final acceptance.

Prepared-only delivery helpers are
`.release/prepare-human-context-preview-20261109.mjs` and
`.release/check-human-context-preview-20261109.mjs`. Neither was run. A raw
source build has an incomplete traced standalone relative to the canonical
packaged runtime; the delivery helper creates a distinct fresh stage from the
audited packaged files. Do not bypass its source/build/manifest checks, derive
functional acceptance from lifecycle `proof.passed`, install the candidate,
retarget the current CMD or publish it before reviewing the completed trial.
The installed app/model and existing preview CMD are unchanged.

During that frozen run the model submitted unsupported Next.js localhost URLs
as file-only browser acceptance checks, then weakened functional requirements
to artifacts. A separate **checkout-only, not-yet-built** guidance correction
is now in `lib/browserAcceptance.ts`, `lib/contractInput.ts` and `lib/tools.ts`.
It describes the already supported actual project-test path, retaining
unverified behavior requirements until a real `scripts.test` check is pinned
after handoff. It does not relax URL validation or change execution rules.
Existing contract coverage/correction/browser/project suites: 53/53 passed
(`tests/.tmp/server-app-acceptance-guidance-20261109.log`). Independent review
passed, as did all 147 context tests with the new schema text
(`tests/.tmp/human-context-after-guidance-20261109.log`). A final error-message
sentence explains that a test needing a local server must start/stop it itself;
worker background servers correctly do not survive handoff. 11/11 existing
browser-acceptance tests and scoped ESLint passed. No verifier/regex/lifecycle
rule or timeout was relaxed.
Therefore the checkout runtime digest now differs from the frozen candidate;
do not relabel that candidate or bypass the delivery helper's identity gate.

The user explicitly confirmed during this trial that StavSpis has only source
code and no prepared Supabase project. Do not inject that reply into the frozen
trial. Positive cloud upload/download cannot be verified yet; distinguish this
external dependency from real code defects. In the running comparison the first
worker failed to define `buildZip`; the parent automatically dispatched a second
worker, which fixed the compiler error and added seed.sql. Build then passed,
but only 5/6 declared requirements were covered. Independent review still found
a missing `/api/documents/[id]/url` route used by ZIP export, silently skipped
download failures, and a public `documents` bucket inconsistent with the
original private `stavspis` migration. These are source defects, not evidence
that Supabase alone explains the unfinished result. A third worker
`mw99s7rfixwnwn` started at 13:01:13 UTC to start a dev server for browser checks.
That third worker caused the safety intervention recorded above. The following
prefix measurement is historical, not final acceptance: 79/79 requests
(21 owner, 58 worker) retained the full brief. Final metrics are recorded in
`CONTINUATION-WORK-SCOPE-2026-11-09.md` after the archived evidence is audited.

## New packaged reproduction — closed 9 November, 12:09 UTC

Candidate **`f3vlTQKvq9hoelhdY64OE`** is built for Windows x64 and ARM64 in
`dist/continuation-20261109`. Both NSIS extraction/hash audits passed (18,286 /
18,285 files). Actual x64 package UI/native/browser and same-version upgrade
checks passed; old/new build IDs differ, chat and bot settings persisted.
Evidence: `tests/.tmp/packaged-actual-1794224418354/proof.json`.
These checks do **not** establish model task correctness.

The actual packaged UI Continue reproduction **did not finish the task**. Root
**`mw9739mp2t7qqx`** ended **needs_review after 1,395.103 seconds (23m15s)**,
with repeated-inspection stagnation and one unfinished plan step. Evidence:
`tests/.tmp/stavspis-packaged-latest-20261109`. Latest original history, same
local Qwen, Auto/32k/16k and unchanged Continue were used. Recovery activated
before the first inference. The single UI POST created one root run with the
same task and predecessor; two real workers followed:

- Owner: 58 requests / 47 compactions, 80 successful reads, three failed reads.
- `mw979hmxpkbq5z`: 31 requests / 19 compactions, six writes and one edit;
  five new source files and two changed files, actual Next build passed.
- `mw97n9bn0pr9m8`: 44 requests / 26 compactions, 24 browser calls and
  13 command calls, no source changes; only unconfigured-Supabase page checks.

Total **133 real chat-completion requests / 92 compactions**. Last verification
was **5/5 checks, 2/6 requirements covered**; the four behavior requirements
were unverified. No false completed status was recorded. The second worker
also mixed development servers/builds sharing `.next`, causing a recorded
production-server HTTP 500; do not confuse that with a Relay UI failure.

**Do not install or publish this candidate as the finished repair.** Independent
wire review found a second concrete harness defect: the task objective is only
the 27-character confirmation “ano, muzes pokracovat s Mia”. The substantive
2,007-character human brief is in the same conversation but an earlier task,
and was absent in exact full form from **all 133 captured model requests**
(0/58 owner, 0/75 worker). The copied database retains the exact original;
`human-goal-wire-audit.json` measures actual message text, including JSON
escaping. Captures have no explicit run metadata; assignment markers identify
worker requests, and separate recorded run totals agree. `codingAssignment`
incorrectly labels the confirmation as the original request. Owner source reads
also displace the generated specification before dispatch. Neither specification
filename was explicitly supplied by the human, so generated docs must not be
promoted to human instructions. The worker assignment weakened actual uploads
and ZIP contents to base64/placeholder output, contrary to the human brief.
The actual output ZIP route writes placeholder text for every document. Upload
puts base64 into `documents.note`, loses it if a note is supplied, and does not
validate that the target item belongs to the share token's project. Passing
compilation does not repair or prove these behaviors.

`proof.passed: true` is **lifecycle-only**, explicitly not task correctness.
Original project, snapshot and source EXE were preserved; no renderer errors.
After graceful close all new runs were terminal, no owned operation remained
unsettled, no recorded owned process survived and cleanup errors were empty.
Read-only process inspection also confirmed the three recorded test server
PIDs were gone. The isolated trial is closed; no test/model continuation is
running. The original installed app and externally loaded model were preserved.

The next scoped repair is a shared, bounded, provenance-preserving projection
of the root conversation's actual user messages: owner compaction, worker
assignment and explicit-input retention must use it. Preserve task identities,
budgets and source freshness. No new recovery workflow or guessed goal reset.
Implementation is in the checkout only; the completed frozen baseline remains
unchanged and is not a test of that repair. Full terminal evidence and limitations
are recorded in [the continuation report](CONTINUATION-WORK-SCOPE-2026-11-09.md).
The prepared preview-retargeting helpers have NOT run, and the current CMD still
targets the previous stage. The installed app/model remain untouched.
Older dated sections below are historical states, superseded by this result.

## Current delivery correction — 9 November, after 11:09 UTC

The user reported another failure, export `C:/Users/istanek/Downloads/run1.json`,
run **`mw95l01y4ob7r3`**. It ran in the **old installed package**, PID 53388,
started 09:10:01 UTC, BUILD_ID **`MKpkdCh3EFyDQm_Ev5RFr`**. It did not run the
tested preview `Xq1BhAnFAFi7oeK0lXZBw` (built 10:27 UTC). Local startup/run logs
and the installed BUILD_ID establish this, not inference from model wording.
Evidence: `tests/.tmp/delivery-mismatch-20261109.json`; read-only current DB
backup: `tests/.tmp/stavspis-user-latest-20261109.sqlite`.

The actual profile passes all current same-bot continuation activation guards.
Its failed run stayed in direct-owner mode: no recovery event, contract, worker
or write; 281.359s, 21 requests, 18 compactions, 15 listings/38 reads. Initial
60.784s build timeout settled with an empty Windows Job. This failure never
reached the Supabase-dependent implementation and must not be explained as
the missing-backend blocker from the previous isolated trial.

The previous launcher could report success after Electron silently focused an
already-running old instance. `start-local-fix.mjs` now waits for its own child
to confirm the actual build and loaded visible window; `electron/main.js`
reports a lock refusal before startup. No existing process/model is killed.
9 native-child protocol regressions and lint pass. Actual same-profile conflict
test passed in 1284ms: launcher exit1, clear error, old PID/model remained alive.
Evidence: `tests/.tmp/preview-existing-instance-20261109.json`.

Both 2.5.0 Windows installers are being rebuilt by
`.release/build-delivered-fix-20261109.ps1`, status
`tests/.tmp/delivered-fix-build-20261109.json`, output
`dist/continuation-20261109`. Do not claim packaging, actual packaged UI/upgrade,
or new-history Qwen acceptance passed until their evidence exists. No public
release or source push yet. Avoid more orchestration changes for this delivery
mismatch. New run test must use the actual package and latest history with no
manual coordinator pinning, unchanged Continue and Auto/32k/16k.

## Current outcome — 9 November, after 10:52 UTC

The real original-input continuation on frozen build **`Xq1BhAnFAFi7oeK0lXZBw`**
is **closed**. Parent `mw94crjy6pw1sx` ran **1413.076 seconds (23m33s)** and
ended **needs_review**, retaining the pending browser/database step. Same local
Qwen, Auto, 32k; two implementation batches, their real build repairs and owner
handbacks proceeded without intervention. Total **82 requests / 39 compactions**,
eight source files changed, no deletions, no unresolved owned operations,
original/specifications preserved, no renderer errors; isolated app closed.

Independent real Chrome checks confirmed pages load, and the API returns 503
because Supabase is not configured. No authenticated CRUD/upload/ZIP workflow
was verified. All six model-defined requirements were labelled artifact, so
the 12/12 checks and 6/6 coverage badge must not be presented as functional
proof; the pending-plan guard is what prevented a false completed task here.
This establishes automatic continuation/process progress for this reproduction,
not universal correctness or release readiness. Auto was not a user mistake.

Full evidence and remaining limits:
[continuation report](CONTINUATION-WORK-SCOPE-2026-11-09.md),
`tests/.tmp/stavspis-live-contract-20261109/team-summary.json` and
`independent-runtime.json`. No test remains running. Native preview-launcher
validation also **passed** with an actual visible desktop window and isolated
profile; the helper then closed only its own app. Evidence:
`tests/.tmp/continuation-preview-ui-20261109.json` and
`tests/.tmp/preview-launcher-1794221670310/proof.json`. This launcher check uses
no model and is separate from the real Qwen trial. The root
`Spustit-Relay-AI-Nahled.cmd` now selects this exact frozen build and passed
`--check`. No installer, commit, push or release update.
Historical investigation entries below describe earlier states, not active runs.

## Bounded direct-continuation candidate — 9 November, later morning

See the new bounded-context section in
[work-scope evidence](CONTINUATION-WORK-SCOPE-2026-11-09.md). The withdrawn
TaskWork experiment remains absent. The candidate reuses existing serial coding
workers with the **same bot/model** only on explicit continuation after measured
inspection stagnation, with a multi-step unfinished software project. It retains
task identity, budget usage, frozen criteria and permission boundaries.

170 regressions, TypeScript, check-JS, lint, production build and bundle passed.
Frozen build `19livaeFPx9uShWflIdHt`, stage
`.release/relay-continuation-bounded-20261109`. First full trial
`mw91u45ahnxo0i` ended at the 1200s diagnostic deadline (1200.585s): 62 total
parent/worker requests, 41 compactions, six writes/seven edits, six changed
source files, ongoing TypeScript corrections but no final verification or
handback. All owned operations settled; specifications/original unchanged;
zero renderer errors; isolated app closed and local model healthy. Not a pass.

Follow-up `mw92lwd7w1ygrl` is **closed**, evidence
`tests/.tmp/stavspis-live-bounded-long-20261109`. At **1518.448s** (25m18s)
the app recorded completed after two serial implementation batches, real
TypeScript repairs/builds and both parent handbacks without intervention.
57 total requests, 32 compactions, five source files changed; all operations
settled, original/specifications unchanged, zero renderer errors. This is not
an hour-long trial and **not whole-task acceptance success**: its 15/15 checks
were file/content checks plus a build. A behavioral requirement was incorrectly
credited from compilation alone. The model admitted no real Supabase flow was
tested but still declared completion. Independent real Chrome inspection
confirmed pages load without JS errors and API returns 503 for missing config.
The first inspection helper had a status-access typo; its failed diagnostic
is retained beside the corrected `independent-runtime.json` and screenshot.

Current additional repair classifies trusted pinned project evidence during
coverage evaluation: build/typecheck cannot by themselves certify `behavior`.
Artifact/compilation-only requirements retain their valid path. Existing saved
green receipts are re-evaluated; frozen requirements/checks are not replaced.
Real-process regression covers passing compilation with a wrong function,
failed runtime assertion, repair and actual pass. 188 related regressions pass;
TypeScript/lint pass (two pre-existing test warnings). New frozen build being
prepared: `.release/relay-continuation-behavior-20261109`, status
`tests/.tmp/continuation-behavior-build.json`, build **`NZjQLJqrKfpwi0H6hf_Mm`**
passed production build and bundle. Fresh original-input trial
**`mw93wxpkgzy96w`**, `tests/.tmp/stavspis-live-behavior-20261109`, is closed:
**430.850s**, needs_review, 13 requests/10 compactions, no writes/worker. One
reasoning-only output cutoff recovered; seven contract attempts were invalid
(file checks mapped to behavior, then source_read with substring/missing count).
The unchanged repetition guard ended it. Original/specifications unchanged,
zero renderer errors/unsettled operations. **Not a passing trial.**

The latest change only clarifies the existing valid declaration path: if a
runtime test is not implemented, keep the original behavior requirement with
empty check lists (unverified), implement, then extend its evidence. Invalid
source_read errors now name the target and explain numeric file count versus
substring and runtime correctness. Invalid checks are still rejected, never
silently removed; no extra planner or permission/criteria relaxation.
New build **`Xq1BhAnFAFi7oeK0lXZBw`** in
`.release/relay-continuation-contract-20261109` passed 20 contract regressions,
production TypeScript/build/bundle. Latest real trial is starting at
`tests/.tmp/stavspis-live-contract-20261109`, status
`tests/.tmp/stavspis-live-contract-20261109.runner.json`, wrapper
`.release/run-continuation-contract-20261109.ps1`. Same original input and
unchanged long driver (Auto, 32k, 3600s). Do not modify or restart while active;
follow through its actual terminal evidence. No installer, commit or push;
final live validation still due.

Active root `mw94crjy6pw1sx`, runner PID 28196. Intake saved 11 checks for six
requirements after one unknown-project-check-name correction, then dispatched
worker `mw94gazjac2h0y` (share links/upload); its actual build passed. Caveat:
the model marked all six requirements as artifact, including runtime claims.
The build-as-behavior repair does not semantically validate arbitrary model
classifications. Inspect the final answer/actual runtime coverage independently;
do not call a green contract full application proof. No extra runtime-policy
gate or independent model review has been added to this candidate.

## Continued direct-owner regression / Auto versus Low — 9 November morning

See [work-scope evidence](CONTINUATION-WORK-SCOPE-2026-11-09.md).
**The work-scope experiment has been withdrawn from the working code.** It
passed deterministic checks but did not reliably repair the real regression.
Its immutable build `wz5tl2kFsGDbq29QyzF9d` remains in
`.release/relay-continuation-work-20261109`. Remaining unpublished runtime
changes are owned command stop/restart and reserved history-envelope space.
**The user's full continued-task regression remains unresolved.**

Same-input local Qwen comparisons both ended in repeated inspection with no
mutation or contract registration. Auto `mw8wl20j0wuos1`: 376.916 seconds,
21 requests, 53 tools, 16 compactions. Low `mw8wvp2ewyzzy8`: 413.675 seconds,
29 requests, 56 tools, 24 compactions. Low's captured 1024-token thinking cap
reduced thinking per request but did not repair continuation or shorten this
task. Both isolated apps closed, original project unchanged, zero renderer
errors. The user's Auto setting was not a sufficient explanation for failure.

The smaller-catalog diagnostic is **closed**, evidence
`tests/.tmp/stavspis-live-catalog-20261109`, run `mw8xbu0p4vh3e8`:
1,026.722 seconds, 54 requests, 74 tools, 43 compactions, six edits/five writes,
passing real build, eight browser actions. Missing Supabase settings prevented
functional backend proof. The operator denied broad Node-process termination;
that ended the run. Not an unattended success. Original files unchanged; zero
renderer errors. Only the copied profile had a smaller catalog, no personal
profile or production policy change.

A subsequent unpublished repair adds owned background-command stop/restart.
`run_command({command: exactOriginal, background:true, stop:true})` cancels the
existing run resource without executing shell text or stopping the task. It
retains termination proof/uncertainty and cannot invent a passing check.
Real process tests and actual local-Qwen run `mw8yg2sk2bj6md` passed:
42.336 seconds, 12 requests/tools, observed HTTP `one` then `two`, unrelated
server preserved, no approvals, cleanup confirmed. Evidence:
`tests/.tmp/managed-restart-live-20261109`. Frozen work-scope build above does
**not** contain this newer repair.

Repeat on frozen build `xfs9IW7kwYjq3cPGk0wv6` (93 regressions/build/bundle
passed) ended needs_review: run `mw8ynxvdg42q8g`, 657.914 seconds,
41 requests, 92 tools, 32 compactions, one edit/two writes, 72 file reads.
No final build/browser/acceptance registration; one output cutoff recovered.
It did not reach the new restart API. No operator intervention; original
project unchanged, zero renderer errors, app closed. Evidence:
`tests/.tmp/stavspis-live-managed-stop-20261109`. No full project trial is
still running. The experiment was removed after this failure to avoid adding
unproven control layers. Final simplified checkout: 92 regressions, TypeScript,
check-JS and lint pass. Actual Qwen/native restart test `mw8z5mfrt48rl7`
completed in 36.640 seconds, 12 requests/tools, verified both HTTP values,
unrelated process preservation and final cleanup, no intervention. Evidence:
`tests/.tmp/managed-restart-live-final-20261109`. No model test remains active.
No installer, commit or push was made. Do not publish assets or claim whole
continuation is fixed; next work should measure bounded implementation through
the existing worker path instead of adding another plan-only checkpoint.

## Direct-owner continuation / acceptance coverage investigation — 8 November night

See [continuation evidence](CONTINUATION-COVERAGE-2026-11-08.md). The reported
failure is a real continuation gap, not evidence that the user ran an old app.
An isolated reproduction on `bf1a463` ended `completed` after 580.310 seconds
and a build check, while its own plan notes explicitly admitted the browser
smoke test was not run. This is a false whole-task completion, not a passing
acceptance result. Do not repeat the earlier narrower test as proof of recovery.

Current branch changes retain recorded file writes beside historical working
notes in brief context, allow first owner registration only when acceptance
criteria never existed, and prevent multi-step artifact owners from completing
without those criteria. Existing frozen contracts, permissions, Stop and worker
boundaries remain enforced. 157 relevant regressions and TypeScript pass;
production build `TwhBGx_zmxfl4oU-_frAA` is staged in
`.release/relay-continuation-criteria-20261108`. Current code is unpublished.

Actual Qwen continuation comparisons retain the user's original project and
use independent private profile/workspace copies, no provider mocks.
Checkpoint-only run `mw8e7qgt1gygzr` was stopped after 1040.792s when the operator
rejected stale process termination; it is not an unattended success. Complete
candidate `mw8ey0s1h98kcl` ended `needs_review` after 447.448s, 29 requests,
64 tools and 21 compactions: 46 reads of 13 paths, no mutation or criteria
registration. The new context reached Qwen, but continued-task recovery still
failed. **Do not claim the user's regression is resolved or publish these
changes as that fix.** Both trials preserved the original files; isolated apps
are closed and no diagnostic run remains active.

A subsequent diagnostic-only change preserves the original stagnation reason
instead of replacing it with the missing-criteria warning. Its 27 completion
regressions pass; it is not in the frozen live build. Next implementation should
reuse the existing journal for a bounded direct-owner work unit, preserving the
original goal and current deliverable instead of repeating whole-project
inspection. See the report for evidence and test limitations. No original
Supabase environment file was found; diagnostic copies omit credentials by
design. Do not stop the installed Windows app, loaded model or user's Linux app.

## Linux launcher persistence / new x64 continuation failure — 8 November late evening

Linux connections were saved correctly but the site launcher exported
`LLM_ENDPOINTS=vllm` on every start, masking the saved five-entry list. Other
feature defaults were similarly forced. The deployed wrapper now calls
`scripts/start-linux-preview.sh`, which selects profile paths without overriding
connection/model/discovery/TypeSafe settings. Config and encrypted-key files
were not rewritten; backup is
`/home/istanek/relay-linux-build-20261108/.release/before-connections-launcher-20261108`.
The user reopened the app and explicitly confirmed all five connections returned.
Do not stop their now-running Linux app merely to repeat that confirmation.

Actual native ARM64 test `scripts/check-linux-connection-persistence.mjs`
reproduced the old override, recovered both test connections, verified the real
OS-encrypted dummy key, saved an actual Connections UI edit, closed via the
title-bar button, and verified the edited connection/key after relaunch.
No mocked services or personal-profile edits; zero renderer errors. Proof on
the Linux build host: `tests/.tmp/connections-persistence-20261108-run2/proof.json`.
The first driver attempt referenced a locator from a closed window and is
retained as a test-driver failure. A separate read-only personal-profile launch
attempt exited because the user opened Relay concurrently; it made no settings
changes and is not a passing personal-profile restart test.

New x64 run `mw8d0ajlz8zrm0` (same chat/task, attempt 3) **did use** the corrected
`relay-owner-context-20261108` preview (PID 40044). It still needs review:
419.968s, 28 rounds, 48 tools, 20 compactions, one reasoning-only cutoff and
five open plan steps. It wrote three more source files before repeated reads.
The earlier fresh four-defect test was insufficient coverage for this actual
continued conversation. Investigation and isolated continuation reproduction
remain in progress; do not claim the user's task or this defect is resolved.
Private SQLite snapshot: `tests/.tmp/stavspis-continuation-20261108.sqlite`.

## New Linux library/window and direct-owner preview — 8 November evening

Branch `fix/linux-model-library-window-controls`, runtime commit `bf1a463`.
These new fixes are **not in the published 2.5.0 packages described below**.
The Linux user launcher now points to the newer final native AppImage under
`/home/istanek/relay-library-window-build-20261108/dist-final/`, build
`6t0hWvOU6wwtSBQQ8qsRY`. The original profile/workspace/icon are retained.
The real 27B model restored on 8000, returned an actual answer, and remains
running with the app. Do not launch the old external vLLM server beside it.

Linux now has HF search/review/download/cancel/verified installation and Load
for vLLM Safetensors, plus close/fullscreen/minimize controls. The final native
ARM64 Hyprland package passed an actual public Qwen3-0.6B download, independent
weight-hash verification, managed vLLM inference, window operations and close.
No mocks, 154.567 seconds, zero renderer errors. See
[Linux validation](LINUX-LIBRARY-WINDOWS-2026-11-08.md).

The user's new `run1.json` (`mw8956slc50iyw`) exposes a direct-Mia context gap:
current source could be omitted more aggressively than for delegated coding
workers, triggering repeated restoration/inspection. Direct owners now receive
the same bounded source retention; physical context/output recovery and loop
guards remain intact. A regression reproduces the old failure; 92 relevant
tests and the production build pass. Actual local Qwen run `mw8ap51cuwi6v6`
completed four seeded repairs in 326.726s, 25 requests, 17 compactions, with
267/267 public tests and seven unchanged protected inputs. The broader audit
is **51/53**, retaining two pre-existing out-of-scope fixture defects; the
whole-project driver's exit 1 is retained, not presented as a full pass.
See [direct-owner evidence and limits](DIRECT-OWNER-CONTEXT-2026-11-08.md).

Windows clean preview: `.release/relay-owner-context-20261108`, build
`pUEu5sMBcCZUMDctehh5Y`; local launcher:
`.release/Spustit-Relay-Oprava-20261108.cmd`. Actual visible-window startup
passed in an isolated profile. Close the regular installed app before using
the preview on the normal profile. The installed Windows binary, user's
Supabase project and failed chat were not replaced or marked completed. This
was a fresh targeted task, not recovery proof for its five unfinished steps.
No new installer publication or native Windows ARM64 test is claimed here.

## Final 2.5.0 replacement packages — 8 November 2026

This checkpoint supersedes the unpublished/preview status in the historical
entries below. The fixes and release documentation are merged to `main` on
GitLab and GitHub. The user explicitly requested keeping version **2.5.0** and
replacing its Windows x64/ARM64 installers, with the updated Linux ARM64 preview.

All packaged runtimes come from clean commit
`156e08235df6135ab01a727551ea04dfa6ff0f92`; the annotated `v2.5.0` tag points
there on both remotes. Later commits on `main` update documentation only.
Source digest: `6e92ea18a8ffc838e2b71524ac96fbe652934a01770070dba27397eabf1934ea`.
Windows build: `MKpkdCh3EFyDQm_Ev5RFr`; Linux: `l0YfLzzFfqBIwtimWDWQ5`.

Publication is complete on both remotes, including updated release notes.
All 15 replaced/added GitHub files match their recorded sizes and SHA256 digests.
All 13 GitLab files passed full download/hash verification before its release
links were switched to the refreshed packages (GitHub additionally has blockmaps).
Release locations:

- [GitLab 2.5.0](https://gitlab-master.nvidia.com/istanek/relay-ai/-/releases/v2.5.0)
- [GitHub 2.5.0](https://github.com/istanek/relay-ai/releases/tag/v2.5.0)

Final delivery: `dist/2.5.0`; evidence:
`.release/release-2.5.0-refresh-proof.json`,
`.release/refresh-github-proof-20261108.json` and
`.release/refresh-gitlab-proof-20261108.json`.
Previous installers remain in `dist/2.5.0-before-20261108-2e3ab48`;
the previous tag is retained locally at `refs/archive/v2.5.0-before-20261108`.
GitLab's previous `sparkai/2.5.0` package namespace remains intact; refreshed
assets use `relay-ai/2.5.0`.

Final metadata verification caught GitLab's release record retaining the old
commit despite the moved tag. The [release update API](https://docs.gitlab.com/api/releases/#update-a-release)
does not expose that stored commit, so the record and its evidence were backed
up, then the release record was recreated with the same notes, release date
and all 13 asset links. The tag and package files stayed intact. The resulting
release commit and repository tag both verify as `156e082`; proof records
`releaseRecordRebound: true`. Backup: `.release/refresh-gitlab-before-rebind-20261108.json`.

Validation passed: 3,340 regressions (seven skipped), types/checkJs, actual
295.265-second GLM/Electron contextual team/Stop/typed-resume workflow and the
user's unchanged StavSpis project/checklist interaction. Final packaged Windows
x64 desktop checks and real local Qwen coding passed; the latter had eight
independent assertions, two unchanged fixtures, 10 rounds and zero renderer
errors. Final Linux ARM64 AppImage restart/keyring/persistence and real local
Qwen/vLLM coding also passed (eight assertions, two unchanged fixtures, seven
rounds, zero renderer errors, one recovered provider retry retained). These
are bounded smoke tests, not new endurance or model-quality claims. Both
Windows NSIS payloads were extracted and byte/architecture verified.
See [repair validation](REPAIR-VALIDATION-2026-11-08.md) for proof paths and limits.

Linux deployment is complete on `<user>@<linux-host>`. The existing launcher
`/home/istanek/relay-linux-build-20261108/Start-Relay-Preview.sh` now starts
`/home/istanek/relay-refresh-build-20261108/dist/Relay-AI-2.5.0-linux-arm64.AppImage`,
preserving the interactive profile/workspace and desktop icon. Its real managed
Qwen3.8-27B-NVFP4 restored at 32k context in 232.406 seconds; the app/model were
left running. Deployment proof:
`.release/refresh-linux-artifacts-20261108/deployment-proof.json`.
Do not launch the old external vLLM script alongside this managed server.

Windows installation on the user's normal profile was not changed: install the
new setup to use the fixes. Native Windows ARM64 execution remains the user's
agreed manual follow-up; Linux ARM64 testing does not replace it. No Linux x64
or new macOS installer, public first-time checkpoint download, or native portal
screen-sharing test is claimed. No paid GitHub Actions run was requested.

## Contextual coding and continuation — 8 November 2026

The reported `mw7ztgw45b9o8v` browser failure and earlier planning-to-coding
transition are repaired. Browser discovery now includes JavaScript custom
pointer controls; an existing unassigned coordinator can add its coding team
without replacing the chat; standalone typed continuation retains the task and
contract. See [repair validation](REPAIR-VALIDATION-2026-11-08.md).

3,340 regressions passed, 0 failed, 7 skipped; types/checkJs passed and changed
lint has no errors (ten existing page hook warnings). A real GLM/Electron trial
passed planning, contextual Mia assignment, UI Stop, typed continuation, actual
implementation and independent Chrome checks. It also opened the actual user's
unchanged StavSpis project/checklist in an isolated copy. Duration 295.265s,
zero renderer errors, no model/API mocks; this is not an endurance result.

The user authorizes replacing 2.5.0 Windows x64/ARM64 downloads and adding Linux
ARM64, synchronizing both remotes. Native Windows ARM64 execution remains their
manual follow-up. Clean package/release validation is still pending at this
checkpoint; do not equate the preview trial with published installer validation.

## Managed Linux vLLM — 8 November 2026

Local models now switches to vLLM on Linux, with actual Load/Reload/Stop/Cancel,
checkpoint registration, persisted memory/runtime settings and optional startup
restoration. Windows/macOS llama.cpp remains unchanged. New implementation:
`lib/vllmSettings.ts`, `lib/vllmRuntime.ts`, `app/VllmLocalModels.tsx` and the
authenticated `/api/local-models/vllm` route. Existing local-model lifecycle
gates, chat model selection and app shutdown dispatch to the Linux backend.

Native real Qwen lifecycle trial passed: settings save, invalid-setting rejection,
Load, chat `mw80fy6mlqgwqb`, process cancellation, app-exit cleanup, actual restart
restoration at 24,576 tokens, Reload cancellation and no autoload after Stop.
530.469 seconds overall; first Load 259.043 seconds; zero renderer errors.
Actual foreign-server protection also passed. Final UI-only native test checked
light/dark themes and preflight Cancel (407 ms). These are lifecycle checks,
not a claim of long coding quality. 47 targeted Windows regressions passed.

Final native build `8vaSRS9-cfbQiR5MYVq4P`, base `9307712` plus uncommitted
changes, has 563 byte-matched runtime source inputs and an 18,177-file package
audit. Build/source directory: `/home/istanek/relay-vllm-build-20261108-final`.
Existing desktop launcher `/home/istanek/relay-linux-build-20261108/Start-Relay-Preview.sh`
targets its AppImage and keeps the original interactive profile/workspace.
Original launcher/database backed up before deployment. The previous external
vLLM PID44951/45099 is stopped; the new app owns its own supervisor/process group.
Production preview configuration remains 32k context, one sequence, 55% memory,
2048 batch tokens, qwen3_coder/qwen3 parsers, text only, and now auto-restores.

See [Linux preview](../LINUX-PREVIEW.md#managed-vllm-update--8-november-2026) for
hashes, measured evidence and limits. Local proofs/archive are under
`.release/linux-vllm-managed-20261108/`. Initial missing API policy and live
profile symlink build failure remain archived. Future build directories must
stay separate from live test profiles and Python environments. Nothing merged
or published in this task.

## Linux preview checkpoint — 8 November 2026

User authorized a native Omarchy trial on `<user>@<linux-host>`; SSH key
authentication now works. Work is on `feat/linux-arm64-preview`, based on
published-main commit `2832235`. No existing release has been replaced.
See [Linux preview](../LINUX-PREVIEW.md) for scope, build commands and measured
desktop checks. Native host: ARM64 RTX Spark N1X, Hyprland/Omarchy 4.5.0,
approximately 57 GiB RAM, GPU compute capability 12.1.

Build `1uBs3OWFvisy3TNP11jv0` passed the 18,162-file/nine-ELF audit, actual
packaged desktop APIs/WebGL/keyring checks and actual AppImage restart
persistence. Both packages and proofs are copied to
`.release/linux-arm64-preview-20261108/`. Linux x64 and portal screen sharing
remain untested. Targeted regressions: 25 passed; changed-file lint and desktop
checkJs and main TypeScript checks passed. The Windows 2.5.0 delivery is untouched.

Remote source/runtime: `/home/istanek/relay-linux-preview-20261108`.
Clean package/test source: `/home/istanek/relay-linux-build-20261108`.
vLLM 0.33.0 / Torch 2.14.0+cu132 / Python 3.12.16 uses the public NVIDIA
`Qwen3.8-27B-NVFP4` checkpoint at revision
`482ca0f3832238542f8f5295dde86b5f22711d80`. It binds loopback port 8000,
32k context, one sequence, 55% GPU memory allocation, 2048 batch tokens;
tool parser `qwen3_coder`, reasoning parser `qwen3`, vision disabled.
The first start failed on missing nvcc; the next small kernel probe exposed
mixed CUDA headers/compiler. Installed official precompiled FlashInfer kernels,
pinned nvcc/crt/nvvm to 13.2.78, set CUDA_HOME inside the isolated venv;
actual FlashInfer GPU sampling then passed. Original failure logs are retained.
No Docker service, sudo changes, cloud credentials or personal profile used.

Default FlashInfer autotuning then ran for over ten minutes before serving.
The first coding launch timed out waiting for health, before any inference.
That startup was stopped (only the owned vLLM parent/engine), and the final
launcher uses `--disable-flashinfer-autotune`. No coding workload was restarted.

PASSED native real coding: run `mw7lu9sna1qe8w`, 113.573 seconds (120-second
driver), eight independent assertions, two fixtures unchanged, eight charged
requests, six chat rounds, zero compactions, 1,346 output tokens. One recovered
HTTP 400 (Qwen system-message placement) and one corrected contract-tool call
are retained. Normal desktop GPU acceleration, working/completed indicators
and live oversight were exercised; zero renderer errors. The bundled `coder`
ID is named Picaso, so do not call this a Mia routing/delegation test.
PASSED native AppImage Stop: active provider request observed, stopped in
117 ms, provider returned to idle, then a new task completed with LINUX_READY.
Proofs: `coding-proof.json`, `stop-proof.json`, resource summary and complete
evidence archives in `.release/linux-arm64-preview-20261108/`.

Final vLLM parent PID44951 / engine45099 is deliberately left running for the
user on loopback8000. It became ready at09:03:06 UTC. Test drivers finished;
the normal interactive AppImage launcher was started with PID47389, using its
own `.release/interactive-profile` and `.release/interactive-workspace` in the
clean build directory. Launch again there with `./Start-Relay-Preview.sh`;
after a reboot start the model using the runtime directory's
`.release/run-vllm-preview.sh` first. No public Linux release or main merge.

## Current release checkpoint — 7 November 2026, 23:06 UTC

**Relay AI 2.5.0 is published on both services.** GitHub publication and its
ten assets passed verification at23:00:59 UTC; the release notes were also
compared with the intended text. GitLab publication passed at23:05:27 UTC:
both installers, both manifests and SHA256SUMS match, README is linked to the
tag, and the release notes match exactly. Native ARM64 execution remains the
explicitly agreed manual follow-up, not a completed check.

- [GitLab release](https://gitlab-master.nvidia.com/istanek/relay-ai/-/releases/v2.5.0)
- [GitHub release](https://github.com/istanek/relay-ai/releases/tag/v2.5.0)
- Local proofs: `.release/release-2.5.0-gitlab-proof.json` and
  `.release/release-2.5.0-github-proof.json`.

Latest request: readiness for release. Full frozen coding task completed in
79m39.312s,267/267 public,53/53 independent,7 protected unchanged,5 plan steps
closed,509 charged requests. No intervention. All14 owned processes gone.
BUT independent Spectre recorded7 recovered main-thread stalls up24.154s;
do not report clean uninterrupted health. Full measured evidence is at the top
of docs/reports/RELEASE-CLOSURE-2026-11-07.md. Source/build fb0c689/hR150S69nxs8oLCBPniXj.

A narrow correction committed as2e3ab48 shares one lazy historical evidence projection
across the budget passes of one unsent request, removes it before inference,
and leaves fresh source/verification/completion gates unchanged. Actual archived
history preparation on Electron44/Node24:26.572s before,1.218s after; all3 message
digests and token budgets identical. No native-realpath optimization was added.
Regression additionally changes a real source after taking the projection and
confirms the fresh gate rejects it and the next request sees the changed file.

PASSED full validation:
.release/validate-planning-evidence-20261107-run1.ps1,
tests/.tmp/planning-evidence-validation-20261107-run1.json.
Types/checkjs/lint passed;3332 tests passed,0failed,7skipped. A first targeted invocation hit
the tool's30s command timeout; retained log, not a completed test suite.
Fresh real review PASSED on finalbuild CYUVTO81MTwDzNSzysJyL:
review-planning-evidence-reference-20261107-run1.jsonl,owner165.071s,
reviewer136.923s,4+16rounds,7compactions,26sourcepaths,38filesunchanged,
actualUIreload,0errors/0Spectre stalls,7ownedPIDsgone,configunchanged.
Reviewer returned a timestamp-validation finding about the archived demo;
workflow pass does not mean its source is perfect. Read-only,no counterexample
execution. This used a prior archived project,not the79mtrial output.

PASSED packaging at22:56:07 UTC:.release/package-2.5.0-final-run4.ps1,
tests/.tmp/package-2.5.0-final-run4.json/.log,
stage .release/relay-ai-2.5.0-final-run4-build,source2e3ab48,buildCYUVTO81MTwDzNSzysJyL.
x64 finished;NSIS decoder18258 files. Actual desktop/upgrade PASSED:
tests/.tmp/packaged-actual-1794090957669/proof.json,About screenshot inspected,
RC1->2.5 chat/botsettings preserved,0pageerrors,isolatedcopy removed.
Packaged localQwen PASSED:packaged-live-code-1794091030008/proof.json,
run mw6zhyt8l7fynb,40.752s task/84sdriver,8/8 original assertions,2fixtures
unchanged,10charged requests/9rounds/0compactions,working/completed indicators
andoversight observed,0pageerrors,cleanup.json passed. No furthermodel testactive.
Both architecture audits passed:14 native binaries and2 helpers each;
manifests18174x64/18173ARM64;NSIS decoder18258/18257 files.
Final delivery verified in dist/2.5.0,7artifacts,source2e3ab48,buildCYUVTO81MTwDzNSzysJyL.
Final evidence committed asbcca0fa;main fast-forwarded and pushed to both remotes.
Annotated v2.5.0 on both remotes points EXACTLY to2e3ab48,matching the installers.
Publication is complete; do not recreate or replace this version. Later
handoff-only commits do not change the tagged binary source. Release notes link
to the measured evidence pinned atbcca0fa. No active build/model/publisher remains.

Previous complete package stage .release/relay-ai-2.5.0-final-run3-build,
source40b588e/build6bUWXnMY85JNKj5CuGI3g,previously delivered dist/2.5.0,
both architecture audits and finalx64desktop/RC1upgrade passed. Preserve these
artifacts but DO NOT publish/tag them: the new responsiveness fix is not in them.
All7 old delivery hashes checked;oldfolder moved within repo/dist to
dist/2.5.0-pre-planning-fix-40b588e,proof preserved with40b588e suffix.
Final main delivery proof NOW records2e3ab48; old proof preserved separately.
Both mains include all tested feature changes and the final evidence.
NativeARM64 execution is explicitly deferred to user; no paidActions dispatch.
Do not stop installed Relay or loaded Qwen8080. Do not restart the successful
archived trial, call the offline diagnostic a live run, or claim the final
performance correction passed another79-minute test.

All lower checkpoints are historical, even where an older entry says CURRENT.

## Current feature checkpoint — 6 November 2026

**7 November 21:16 UTC — CURRENT, do not stop the active coding trial:**
The full unchanged coding trial below is at257/267 public cases,38 minutes,
fifth worker still running; owner continues automatically. Final build runner76276
is still packaging x64,then ARM64. No native ARM test/Actions retry authorized.
Packaged local run2 stopped before inference on an obsolete bot-menu selector
(70s,no run ID): packaged-live-code-1794085554939,retained diagnostic.
Test-only UI fix opens/closes the actual menu. Fresh run3 PASSED:
packaged-live-code-1794085872977,run mw6wfm64bbdh7z,24.413s model task/75s driver,
8/8 assertions,fixtures unchanged,8 charged usage records,working/completed
indicators and oversight observed,zero page errors. This is07x64package with
identical agent logic; final40bpackage metadata/upgrade check remains pending.
scripts/check-packaged-app.mjs additionally checks the actual expanded About
release-notes heading. Syntax/lint/checkjs pass for both test-helper changes.
Prepared .release/test-packaged-2.5.0-final-upgrade.ps1; launch only after final
x64 portable payload is finalized. No package rebuild needed for test-only edits.

**7 November 21:07 UTC — previous packaging checkpoint:**
Agent runtime remains fb0c689/frozen hR150S69nxs8oLCBPniXj; original coding gate
`coding-plan-transition-reference-audit-v2-20261107-run1.jsonl` remains ACTIVE,
root mw6v7bihcntoqz,runner82224,host79060,driver77596,GPU51840; DB awkBr4.
It has reached136/267 public cases and fourth implementation batch at28min.
No runtime/workload/prompt/protected-file/model changes or steering permitted.
Source40b588e pushedbothremotes,version2.5.0; main/tag/release not published.
Buildstagef47 failed duplicate Next roots.07e1423 fixes only staging;11 regressions,
checkjs/lintpass. Its x64NSIS decoded18255files,actualdesktop+upgradeRC1->2.5pass,
chat/botsettings preserved,noerrors,isolatedcopyremoved: packaged-actual-1794085180517.
ARM packaging of that metadata candidate was ownership-checked/stopped because
About still embedded RCnotes.40b588e regenerates only About text (6guidechecks
pass,lint/checkjs) and fixes test launcher selecting splash instead of HTTP window.
Initial packaged local test failed BEFORE inference,runIdnull,36s; preserve
packaged-live-code-1794085359600 as launcher diagnostic. Fresh local test ACTIVE
runner16672,tests/.tmp/packaged-2.5.0-local-qwen-run2.json,old07x64bundle(sameagentlogic).
Final clean package build ACTIVE runner76276,script .release/package-2.5.0-final-run3.ps1,
stage .release/relay-ai-2.5.0-final-run3-build; status tests/.tmp/package-2.5.0-final-run3.json.
Runtime lineage proof tests/.tmp/package-2.5.0-runtime-lineage-final.json permits
only package version and RELEASE_NOTES text; FEATURE_GUIDE and allagentcode unchanged.
Queued duplicate desktop helper78924 safely stopped/superseded after actualupgradepass.
Need finalpackage architectureaudit,actualAbout/upgrade finalbuild,localQwenresult,
fullcoding267/53/protected/plan/progress.md/health/cleanup before release.
ARMnative execution deferred byuser; noActions. Tag exact finalpackagecommit40b588e
unless build source changes; later evidence docs may be separate commits.

**7 November 20:40 UTC — CURRENT: final coding gate ACTIVE.**
`fb0c689` passed3331 tests,0failed,7skipped plus types/lint. Frozen build
`hR150S69nxs8oLCBPniXj` at `.release/relay-plan-transition-20261107`,542/542 match.
Real reviewer passed247.014s; reviewer221.139s/24rounds/17compactions,bothplans
closed,26/26sources,38/38files preserved,noUIerrors,all12ownedPIDsgone,configsame.
Full unchanged coding task ACTIVE:`coding-plan-transition-reference-audit-v2-20261107-run1.jsonl`,
runner82224,host79060,driver77596,passiveGPU51840; observer.json records identities
and DB in spark-harness-test-awkBr4. Do not change runtime,workload,prompt,tests,
model or send Continue. Final strict plan/check audit plus progress.md inspection
required. Build2.5.0 installers may run concurrently from a clean committed stage;
version metadata only,then actualpackagedx64checks. No publication before livegate
and packagechecks pass. NativeARMexecution deferred by explicit user choice,noCI.

**7 November 20:23 UTC — CURRENT: no active model trial.**
The second actual reviewer on frozen `vzERMS6aipfYqRJRfA2Xf` failed after
183.101s overall (reviewer 158.787s,18 rounds,10 compactions). All26 requested
source paths were exposed,38/38 files preserved,all13 owned PIDs exited,
configuration unchanged and model healthy. Unlike the previous trial, all
reviewer plan steps closed and a concrete finding was delivered. The stagnation
guard counted the final plan-closing update as another nonproductive step and
stopped before an ordinary final answer. Preserve this as a failure.
A narrow lib/llm.ts correction lets the transition of the same nonempty pending
plan to completed reach the next ordinary response; it does not reset progress,
change verification or grant another request budget. Repeated/renamed/erased
plans and further unchanged inspection still stop. Regression reproduces before
and passes after; targeted44/44 and typecheck pass. Full validation/build and
fresh actual reviewer/full workload will use `plan-transition` prefixes.
Draft release/testing docs remain drafts. No version bump,installer,main merge
or release yet. Native ARM execution remains deferred by user choice; no Actions.

**7 November 20:09 UTC — CURRENT:** source `df38714` pushed to both remotes;
clean3332-test suite passed3325,0failed,7skipped in366.024s,both typechecks/lint.
Frozen build `vzERMS6aipfYqRJRfA2Xf` under `.release/relay-history-closure-20261107`,
542/542 runtime files match. Actual reviewer ACTIVE, fresh prefix
`tests/.tmp/review-history-closure-reference-20261107-run1.jsonl`, runner44108,
wrapper `.release/run-review-history-closure-20261107.ps1`. Same unchanged driver,
workload,prompt/assertions as failed prior reviewer. Capture ownership after start.
Do not edit,continue,or restart. Full original coding wrapper prepared:
`.release/run-history-closure-reference-v2-20261107.ps1`, requires reviewerpass.
Prior short handback gates are explicitly earlier-build evidence; only new
runtime delta is context.ts exact-history source retention. New full test will
exercise implementation handbacks as well. Original failed reviewer retained.
Draft docs/releases/RELEASE-2.5.0.md and TESTING-2.5.0.md are untracked/pending; no version
bump,main merge,installer yet. User accepts nativeARM testing later; no Actions.

**7 November 20:01 UTC — newest checkpoint, NO ACTIVE MODEL TRIAL:**
Reviewer `review-release-closure-reference-20261107-run1.jsonl` FAILED: owner
completed215.342s,reviewer needs_review188.710s,25rounds15compactions,repeated
inspections with2openplansteps.26/26sourcepaths shown,38/38inputs preserved,
0UIerrors,all13ownedPIDs gone. Installedconfig changed concurrently19:55:17UTC,
so do not claim profile hash preservation for this test. No full coding trial
started. Root cause reproduced: exact history_recall source was not retained
like obs_recall. Narrow context.ts repair and parameterized regression now pass
both paths; old-source/new-revision and SQLite-reopen assertions remain intact.
New validation/freeze helpers will use `history-closure` prefixes; do not reuse
the failed reviewer prefix or silently substitute old same-build evidence.
ARM CI remains deferred by explicit user choice; no further Actions dispatch.

**7 November 19:53 UTC — CURRENT release closure:** frozen source `9d14784`,
build `TJ083qIZTegB3Rjpl-1xj`,542/542 runtime inputs match. Full suite3324 passed,
0 failed,7 skipped; both typechecks/lint/dependency audit/build passed. Actual
local Qwen two-batch gate passed14/14 in291.203s (22 rounds,2 compactions), cloud
gate passed14/14 in447.711s (46 rounds,16 compactions). Both preserved3/3 inputs,
UI reloads passed,no page errors,no Continue; all owned processes are gone,
archives/configuration preserved and loaded model healthy. Passive local GPU
observer89516 was ownership-checked and stopped after terminal completion.
Read-only reviewer gate ACTIVE: `review-release-closure-reference-20261107-run1.jsonl`,
runner37340,host87036,driver64868, database under `spark-harness-test-RweVqO`;
observer.json records ownership. Same-build full original coding gate is prepared,
NOT started, under `coding-release-closure-reference-audit-v2-20261107-run1.jsonl`.
Do not change or restart the live reviewer. See release-closure report for details.

ARM64 CI42408104454 was blocked before any test by exhausted Actions credits.
User explicitly approved proceeding without Actions and will run native checks
on their ARM machine later. Do not retry CI. Build/check both Windows payloads,
but do not call ARM64 natively tested. No version bump/main merge/installer yet.

**7 November, release closure IN PROGRESS:** User requested finishing the remaining
issues for release. Current source is `9d14784` on `feat/spectre-supervision`,
pushed to both remotes. New report: [RELEASE-CLOSURE-2026-11-07.md](RELEASE-CLOSURE-2026-11-07.md).
Implementation-source retention borrows unused soft reply reserve while keeping
4k output; output recovery and other roles keep their old policy. The owner's
existing reconciliation prompt also accounts for requested work-log delivery.
First broad regression attempt exposed three allocation regressions, retained in
`tests/.tmp/release-closure-tests-20261107-run1.log` (3321 pass,3 fail,7 skipped).
After restricting the change, all33 affected tests passed; clean full validation
run2 is active, wrapper PID60436, followed by isolated production build under
`.release/relay-release-closure-20261107`. Status is
`tests/.tmp/release-closure-validation-20261107-run2.json`, then
`tests/.tmp/release-closure-build-20261107.json`. No model trial started yet.
Fresh handback/review/full wrappers have `release-closure` in their names; they
require the same passed build and earlier gates. A separate local Qwen handback
wrapper is `.release/run-release-closure-local-20261107.ps1`. Never reuse prefixes.
GitHub ARM64 workflow42406491924 never started any test step: billing/payment or
spending-limit block. User was asked asynchronously to restore Actions. Do not
call that a platform pass. Production npm audit returned zero vulnerabilities.
No version bump, main merge, new installer or new release in this continuation yet.

**19:42 UTC update:** run2 validation passed3324/3331,0fail,7skip in344.071s;
both typechecks/lint passed. Build `TJ083qIZTegB3Rjpl-1xj` is frozen under
`.release/relay-release-closure-20261107/.next-release-closure-20261107`,542/542
runtime inputs match checkout. Two actual same-build focused tests are ACTIVE:
`handback-release-closure-reference-20261107-run1.jsonl` (runner59704,host44080,
driver26948, isolated Fik5io) and `handback-release-closure-local-20261107-run1.jsonl`
(runner79040,driver90088,isolated9xBefR). Both under tests/.tmp; observer.json
records owned PIDs/paths. Original two-batch task,three protected inputs,
14-case checker,1200s deadline200shared requests,High32k. Cloud uses unchanged
driver; local driver differs only by admitted transport/model. They overlap,
so no clean latency comparison. Do not alter/continue/restart either trial.
No native ARM test ran because GitHub billing prevented startup. Next cloud
review/full gates remain prepared but NOT started. Monitor actual outcomes,
inspect archives and verify owned-only cleanup before starting the next gates.

**7 November — final-plan candidate completed and inspected; NO ACTIVE TRIAL:**
Authoritative consolidated report: [FINAL-COMPLETION-VALIDATION-2026-11-07.md](FINAL-COMPLETION-VALIDATION-2026-11-07.md).
Frozen build `gJ3MQmXjnLFkC3tZ6Vs97` passed the actual original task in3560.916s
(59m20.916s),267/267 supplied cases,53/53 independent audit-v2 groups,7/7 protected
inputs,closed structured owner plan and truthful final results. Eight workers
plus owner:421 recorded rounds,361 compactions. All14 owned processes exited;
archives retained,installed config unchanged,Qwen healthy. Two actual UI reloads,
238 probes5–79ms,no page errors; Spectre terminal observation6.178s.
Both focused same-build live gates and full3330-test validation passed as detailed
in the report (3323 passed,7 skipped). Runtime remains542/542 equivalent.

Manual delivery review retains a documentation-consistency finding: progress.md
ends with worker-era pending coordinator-review notes, without an owner recap.
The later structured plan/receipts do establish completed review; do not hide the
stale exported wording or claim every artifact polished. Significant repeated
inspection overhead also remains. No separate final reviewer bot ran in the full
trial; the standalone reviewer diagnostic is distinct evidence. This is not a
two-hour/full-hour endurance pass,not local-Qwen KV validation,not native ARM64/mac
execution,not a general release-readiness claim. No merge/push/installer/release.
Previous partial/failing trial evidence remains unchanged. All active-monitor
cells have finished; do not restart any recorded trial.

**7 November 10:25 UTC — full trial still active,45minutes,265/267:**
Same root `mw67pvviium91g`, build `gJ3MQmXjnLFkC3tZ6Vs97`, prefix
`coding-final-plan-reference-audit-v2-20261107-run1.jsonl`. Third worker
`mw68g03mhke7fa` returned at64-turn scheduling boundary (439s,65 rounds,
61 compactions),255/267. Fourth `mw68q6md9cuz9n` returned explicit verification
(445s,60 rounds,56 compactions),261/267. Fifth `mw690hns0h0yzq` returned explicit
verification (434s,53 rounds,49 compactions),265/267. Parent handled all without
Continue and started sixth `mw69atpci17wvh` to address remaining work. Preserve
repeated-inspection inefficiency; not a completion claim. Second actual UI reload
at10:00:12UTC succeeded, no recorded page errors; protected hashes7/7 at10:17UTC.
Runtime/model/prompt/tests unchanged. Active monitoring exec cell g2:1977.

**7 November 10:01 UTC — same final-plan full trial,20minutes,still running:**
Root `mw67pvviium91g` started09:40:07UTC. First worker `mw67r4r8za6eie`
returned an explicit verification handback after529s,49 rounds/37 compactions,
23/267 cases. Second `mw683ik8tgic9w` reached136/267(125/125 base) then
returned needs_review after529s,65 rounds/55 compactions; recorded cause is the
repeated-inspection guard, not a successful worker. Parent reviewed/verified
both partial outcomes and dispatched third `mw68g03mhke7fa` without user Continue.
Do not call this efficient or complete yet. Seven protected hashes unchanged at
09:57UTC. Original frozen runtime/input/model remain untouched. Full trial and
owned PIDs/evidence locations are below; monitor through actual outcome.

**7 November 09:40 UTC — final-plan live gates pass; full original trial ACTIVE:**
Build `gJ3MQmXjnLFkC3tZ6Vs97` passes the real handback gate in395.384s,
14/14 cases,3/3 protected files,42 recorded rounds/12 compactions. Owner closed
all four plan steps and delivered accurate source/test results. UI80 probes0–11ms,
one reload,no errors; all12 owned PIDs exited,installed config unchanged,Qwen healthy.
Read-only review also passes in245.173s: owner/reviewer completed,25 rounds,
11 compactions,26 requested files fully exposed,38/38 preserved. Reviewer delivered
the literal timestamp safe-integer mismatch and clear static-review limitations.
UI50 probes1–3ms,one reload,no errors,terminal composer enabled; all13 PIDs exited.
Both archived plans pass the independent strict closure audit. Observer-only
helpers were adapted to focused-driver sample/terminal event shapes; no runtime,
workload or provider change. Prefixes: `handback-final-plan-reference-20261107-run1.jsonl`
and `review-final-plan-reference-20261107-run1.jsonl` under tests/.tmp.

Full original trial active: `coding-final-plan-reference-audit-v2-20261107-run1.jsonl`.
Runner73932,host57868,driver19856,GPU observer12880. Isolated root
`tests/.tmp/spark-harness-test-VYGGnW`; `.observer.json` records process births.
Same original21 modules,prompt,seven protected inputs,audit-v2 baseline10/53,
public baseline11/267,NVIDIA gpt-6.1-sol High32k,7200s/1000 shared requests.
Started host09:39:57UTC. No Continue/steering/restart/runtime or input edits.
Monitor to actual terminal evidence, inspect plan/final answer/artifacts as well
as both suites, archive and confirm owned-only cleanup. Driver pass alone is
insufficient; host also requires independent final-plan audit. No release claim.

**7 November 09:26 UTC — final-plan candidate validated; actual handback gate active:**
Run2 full suite: 3323 passed, zero failed, seven skipped (3330 total,346.361s).
Types/checkJs/lint passed. Frozen build `gJ3MQmXjnLFkC3tZ6Vs97` has542/542
runtime inputs matching checkout. First actual trial is
`tests/.tmp/handback-final-plan-reference-20261107-run1.jsonl`, started09:26UTC.
Runner89356,host89520,driver38024; `.observer.json` records process births and
isolated database `tests/.tmp/spark-harness-test-KqmQnt/history.db`.
Original handback driver/model/High32k/1200s/200 shared requests unchanged.
Do not steer, restart or mutate the frozen runtime. Inspect terminal evidence
and cleanup before launching the prepared same-build review and full trial.

**7 November 09:18 UTC — final-plan validation rerun, no live trial yet:**
Full run1 retained: 3315 passed, eight failed, seven skipped (3330 total,
353.512s). Seven failures came from the scripted prefix-budget fixture leaving
its final Answer step in_progress while expecting completed. It now explicitly
records preparation complete; context/response-budget assertions are unchanged.
The eighth exposed loss of the original stagnation reason: closure now retains
that reason alongside the precise unfinished-plan reason. All 81 targeted tests
across prefix stability, loop trace, completion and stagnation pass (42.384s).
Full validation/build run2 is active under PID77444; status
`tests/.tmp/final-plan-validation-20261107-run2.json`. Build wrapper now gates on
run2. Runtime/source frozen again at09:17UTC; the same prepared live trials below
have not been launched. Keep run1 failures; no acceptance gates weakened.

**7 November 09:10 UTC — final-plan candidate validating (no live trial active):**
Two new failure reproductions fail on prior code and pass after the fix. Four
targeted completion/checkpoint regressions pass. A wider focused test command hit
its60s shell timeout before completion; retained as interrupted,not a test pass.
No orphaned focused-test processes remained. Full types/checkJs/lint/tests/build
now run under PID70140: `.release/validate-build-final-plan-20261107-run1.ps1`.
Status `tests/.tmp/final-plan-validation-20261107-run1.json` and build status
`tests/.tmp/final-plan-build-20261107.json`. Stage prepared name
`.release/relay-final-plan-20261107`; runtime frozen for this validation at09:09UTC.

Prepared sequential actual-model gates, not yet launched: wrappers
`.release/run-final-plan-handback-20261107.ps1`,
`.release/run-review-final-plan-20261107.ps1`,
`.release/run-final-plan-reference-v2-20261107.ps1`.
They retain original drivers, workload, prompt, protected tests, model and limits.
The new full host additionally runs a read-only post-archive completion audit;
an unfinished final plan prevents the host calling the trial passed, even if the
original driver passes its functional checks. The independent observer
`.release/audit-trial-completion-20261107.mjs` reproduced false completion in the
archived previous run and saved its `.completion-audit.json` (passed:false).
No original evidence modified, no new live trial started during validation.

**7 November 09:08 UTC — functional trial passed; manual closure audit found false completion:**
The frozen `9zRNrFGLqC_U47YtR_ZVO` full trial ended naturally in3117.070s
(51m57.070s), with267/267 public cases and53/53 audit-v2 groups,7/7 protected
inputs unchanged. Driver recorded passed. Across owner+six workers:365 recorded
model rounds,319 compactions. UI208 probes5–51ms,two live reloads,no page errors,
terminal composer enabled; Spectre saw completion after7.181s. All14 recorded
owned PIDs (including passive observer) exited,archives present,installed config
unchanged,loaded Qwen healthy. This is NOT an hour-long success or local KV trial.

Manual inspection OVERRIDES an unqualified completion claim: owner left its last
plan step in_progress and explicitly said progress.md still had stale pending
parent-review/final-verification notes. The recorded-only closing answer was
promoted to completed because unfinishedTaskPlan counted in_progress only when
another pending step existed. Preserve the original driver pass and artifacts;
record this as a functional/check pass with a FAILED strict completion audit.
No separate reviewer bot participated in this full trial: Spark performed source
review; the independent53-group audit is executable checking. The separate earlier
same-build review gate remains a distinct passing actual-model review trial.

Small candidate fix in lib/runLoopCompletion.ts: count every non-completed step,
retain a precise unfinished-plan reason in recorded-only closure, and clarify the
existing one-turn verified-work checkpoint (do not recall a successful receipt
just to reconfirm it; dispatch actual remaining file work). No automatic plan/file
edit, new loop, allowance or acceptance relaxation. Two regressions reproduced
the bug before this fix (final-plan-before-20261107.log); focused run active in
tests/.tmp/final-plan-focused-20261107.log. New full validation/build/live gates
are still required. No live trial running now. No release/merge/publication.

**7 November 08:47 UTC — same full trial still active,39minutes:**
Root `mw64fan3qpcalw` has automatically received five implementation batches.
First returned at64-turn scheduling boundary; second and fifth returned explicit
verification receipts. Third/fourth stopped on repeated-inspection guards after
184s/216s, retaining partial edits. Parent checked those outputs and continued
without user intervention. These are retained efficiency/failure observations,
not relabeled successful child runs. Latest recorded public suite230/267;
original125/125 remains green. Seven protected inputs unchanged at08:31UTC.
No frozen runtime/input changes, Continue or manual trial steering. Monitor
`coding-recall-working-set-reference-audit-v2-20261107-run1.jsonl` to actual end.

**7 November 08:22 UTC — full trial confirms actual scheduling handback:**
Root `mw64fan3qpcalw` remains running. First implementation worker
`mw64h7x388nh96` returned needs_review after64normal turns plus its handback
(65 recorded rounds,55 compactions,626s), with actual partial outcomes20/267.
The parent inspected source, ran verify_task (failed,34/39 checks and2/12 declared
requirements covered), and dispatched second worker `mw64wryqzfmh2k` for the
original order workflow. No user Continue, fresh allowance, or manual intervention.
This confirms the live64-turn scheduling path; it does not establish whole-task
completion. Seven protected inputs unchanged at08:13UTC; UI probes remain6–8ms.
Continue monitoring the same frozen full trial listed below.

**7 November 08:11 UTC — both focused live gates pass; full original trial ACTIVE:**
Frozen build `9zRNrFGLqC_U47YtR_ZVO` passed the independent read-only review
in 313.684 seconds. Owner and reviewer both completed; 28 recorded model rounds,
14 compactions, all 26 requested files fully exposed and all 38 files preserved.
The reviewer returned a literal createdAt integer-vs-safe-integer contract finding;
passing this workflow gate does NOT certify the reviewed fixture defect-free.
UI: 64 probes (1–7 ms), one reload, zero errors, terminal composer enabled.
All 12 owned processes exited; archives present, installed config unchanged,
loaded Qwen healthy. Evidence: `review-recall-working-set-reference-20261107-run1.jsonl`.

Full unchanged 21-module trial started 08:07:54 UTC, root `mw64fan3qpcalw`:
`tests/.tmp/coding-recall-working-set-reference-audit-v2-20261107-run1.jsonl`.
Runner `.release/run-recall-working-set-reference-v2-20261107.ps1`, PID63224;
host42724, driver70376, passive GPU observer3532. Isolated root
`tests/.tmp/spark-harness-test-jcla5H`; observer JSON records owned process births.
Same NVIDIA `azure/openai/gpt-6.1-sol`, High, 32k, 7200s, 1000 shared requests;
original workload/prompt, seven protected inputs, audit-v2 baseline10/53 and
public baseline11/267. This is a cloud reference trial, not a local KV measurement.
Runtime has 542/542 matching inputs. Monitor through actual terminal evidence,
then archive/check cleanup. No steering/Continue/restart/runtime or workload edits,
overlapping trials, merge, installer, publication, or release-readiness claim.

**7 November 08:01 UTC — recalled-source build passes handback; review ACTIVE:**
Build `9zRNrFGLqC_U47YtR_ZVO` naturally completed the two-batch fixture in
506.036 seconds: 14/14 checks, 3/3 protected inputs, 49 recorded model rounds,
18 compactions. UI 102 probes (0–6 ms), one reload, no page errors; terminal
composer enabled. All 12 recorded owned processes exited, all archives present,
installed configuration unchanged, Qwen healthy. This is not an endurance result.
Evidence: `tests/.tmp/handback-recall-working-set-reference-20261107-run1.jsonl`.

Now monitoring `tests/.tmp/review-recall-working-set-reference-20261107-run1.jsonl`:
runner65076, host12388, driver86188; isolated root
`tests/.tmp/spark-harness-test-W9zphH`. Runtime remains frozen. After actual pass
and cleanup, start `.release/run-recall-working-set-reference-v2-20261107.ps1`
for the unchanged original full trial; ownership/GPU observers are read-only.
Do not launch it if review fails, steer or restart a trial, merge, or publish.

**7 November 07:51 UTC — recalled-source build frozen; actual handback gate ACTIVE:**
Run2 full validation PASSED: 3322 passed, 0 failed, 7 skipped, total3329,
368.188s. Types/checkJs/lint passed. Build `9zRNrFGLqC_U47YtR_ZVO`,
542/542 matching runtime inputs, zero mismatches; stage
`.release/relay-recall-working-set-20261107`. The first EPERM failure is retained,
not relabeled; unchanged HTML rechecks passed both alone and during full-suite
load, but the intermittent lock holder has not been identified.

Single actual-model trial launched: runner53328,
`tests/.tmp/handback-recall-working-set-reference-20261107-run1.jsonl`.
Monitor/archive/verify cleanup before the prepared same-build review and original
full 21-module trial. Frozen drivers/workloads/model/limits unchanged. No Continue,
restart, runtime edits, overlapping trials, merge, installer, or release claim.

**7 November 07:42 UTC — unchanged recalled-source candidate in second validation:**
Run1: 3321 passed, one failed, seven skipped (3329 total, 369.534s).
The new source-retention regression passed. The single failure was the existing
HTML sibling-edit scenario: Windows EPERM on atomic rename after the existing
300ms retry window. It occurred BEFORE verification, not in a browser check.
No app-owned open stream is used on that path (synchronous read/write calls).
The external lock holder is not established. The unchanged seven-scenario HTML
file passed its isolated recheck with observational real-fs tracing; no rename
failure occurred during that recheck. No retry policy or test was weakened.
Retain run1 as failed and the unresolved intermittent filesystem limitation.

Run2 full validation/build active, PID88632, same runtime as 07:32UTC:
`.release/validate-build-recall-working-set-20261107-run2.ps1` and
`tests/.tmp/recall-working-set-validation-20261107-run2.json`.
No live model trial active. The frozen stage has not been created yet.

**7 November 07:32 UTC — review failure retained; recalled-source retention candidate validating:**
The scheduling-build review gate FAILED after 330.790 seconds. Owner completed,
but reviewer ended needs_review after 290.607 seconds, 28 rounds/19 compactions.
It inspected all 26 named files and preserved all 38 fixture files; it returned
a static timestamp-validation finding and a separate interpretation uncertainty.
The no-progress guard stopped repeated retrieval. Parent delivered that limitation;
this is not a passing review gate. UI 67 probes (1–5 ms), one reload, zero errors;
terminal UI assertions were not reached. All 13 owned processes exited, archives
are present, installed config unchanged, local Qwen healthy. Evidence prefix
`tests/.tmp/review-worker-scheduling-reference-20261107-run1.jsonl`.

Diagnostic: the existing budgeted source working set recognizes direct reads but
not intact archived reads. The saved recall results repeatedly identify their
recent predecessors as omitted. A deterministic regression reproduced losing
restored helper sources after small plan/list exchanges. `lib/context.ts` now
admits an exact one-page read archive from this conversation into the SAME source
selection. It cannot establish a newer revision, promote partial/forged pages,
override a later direct read/write/edit, or enlarge the context/response budget.
No progress guard or acceptance check was relaxed. The new test failed before the
fix and passes after; all 29 source-context tests passed, including SQLite reopen
and stale-revision behavior. Request indices were made monotonic afterward.

Full validation/build active, PID80568:
`.release/validate-build-recall-working-set-20261107-run1.ps1`.
States `tests/.tmp/recall-working-set-validation-20261107-run1.json` and
`tests/.tmp/recall-working-set-build-20261107.json`. Runtime frozen at 07:32UTC.
Prepared stage `.release/relay-recall-working-set-20261107`; sequential unchanged
live gates have prefixes handback-recall-working-set-reference,
review-recall-working-set-reference,coding-recall-working-set-reference-audit-v2,
all 20261107-run1.jsonl. None started yet. Do not overlap or restart trials, send
Continue, modify frozen inputs/runtime, merge, publish, or claim release readiness.

**7 November 07:20 UTC — scheduling build passed actual two-batch handback; review ACTIVE:**
The focused run completed naturally in 541.124 seconds (9m01s), with 14/14
acceptance checks and 3/3 protected inputs unchanged. The first worker returned
its failed verification; the parent preserved that result, checked it, assigned
the remaining work, and completed without Continue. Total 49 recorded model
rounds and 17 compactions. UI: 109 probes (0–12 ms), one live reload, no page
errors; terminal composer enabled. All 13 owned processes exited, archives are
present, installed configuration unchanged, and the loaded Qwen remains healthy.
This is a short workflow result, not an endurance or local-model memory result.

Same frozen build `mAhuXhczMKg_5gTUO3QJ9` now runs the read-only review gate:
`tests/.tmp/review-worker-scheduling-reference-20261107-run1.jsonl`;
runner 27668, host 27556, driver 3896. Preserve the frozen inputs/runtime and
inspect the actual terminal evidence and cleanup before starting the prepared
full 21-module trial. No merge, installer, publication, or readiness claim.

**7 November 07:07 UTC — scheduling build frozen; first actual-model gate ACTIVE:**
Full run2 validation PASSED:3321passed,0failed,7skipped,total3328,in375.621s.
Types/checkJs/lint passed. Frozen build`mAhuXhczMKg_5gTUO3QJ9`,542/542runtime
inputs match,no mismatches. The run1 failures remain recorded below.
Single live prefix`tests/.tmp/handback-worker-scheduling-reference-20261107-run1.jsonl`;
runner44588,host52432,driver88548,isolated`tests/.tmp/spark-harness-test-kL7051`.
Unchanged original focused driverSHA`cacd793baec24a10f4ab0704fdc1a4cb3c9eeee4b5741d7ec4e38ddf173b2f8c`,
same model/High/32k,1200s/200sharedrequests,14checks/3protected files.
Monitor actual terminal/checks/UI/Spectre/cleanup,then same-build read-only review,
then original full21-module trial. Prepared runners are named below;do not overlap
trials,change frozen input/runtime/model,send Continue or restart failed runs.
No merge,installer,publication or release-readiness claim.

**7 November 06:57 UTC — scheduling full validation rerun, live gates still UNSTARTED:**
First full suite:3319passed,2failed,7skipped,total3328,in372.409s. One fixture
asserted the original exact worker scope sentence,which the shortened prompt had
paraphrased;restored that original sentence without changing the test. The other
was a Windows EPERM rename in an isolated HTML edit;no runtime change made for it.
Both original failing scenarios passed their focused recheck. Retain the failed
full run;do not report it as a pass. Types/checkJs/lint had passed.
Runtime frozen again after the sentence restoration at06:56UTC. New full
validation/build PID70908: `.release/validate-build-worker-scheduling-20261107-run2.ps1`.
State `tests/.tmp/worker-scheduling-validation-20261107-run2.json`;fresh build
state/stage remain as below. No live test active. Both new scheduling regressions
passed in the first full run;the next full run must verify all remaining checks.

**7 November 06:48 UTC — full closure-reconcile trial interrupted; scheduling candidate validating:**
Root`mw609aft1of8ec` was intentionally stopped through its owned UI/API after
1828.676s (30m29s),not a natural timeout or completed endurance trial. Final
public136/267,audit-v2 38/53,7/7protected unchanged. First worker explicitly
handed back in462.305s,38rounds/18compactions. Second worker used1172.515s,
140rounds/130compactions,zero explicit verification. At06:40:20 it had gone790s
without changing anything except progress.md:102tools,24identical125/125 base
passes,seven journal rewrites. This kept the existing progress guard satisfied
while the parent waited. Saved `.worker-repetition.json` and `.intervention.json`
state the intervention and limitation; failure and all archives remain intact.
Total199recorded requests/161compactions,owner21/13. UI122probes9–88ms,two reloads,
zero errors;Stop freed the composer and independent Spectre observed terminal.
GPU183samples25942–26259MiB,zero local processing (cloud-reference trial).
All13owned processes gone06:43:29;installed config unchanged,Qwen healthy.

Candidate now schedules a coding-worker handback after64ordinary turns,between
completed tool groups. This returns actual partial work to the SAME running
parent,which reviews/verifies and can dispatch the next batch automatically.
It neither lowers/renews the shared task allowance nor marks results complete.
It uses existing worker_handback classification and ordinary completion gates;
Stop,queued steering,time and shared-request limits retain precedence. No hidden
whole-task Continue requirement or new acceptance authority. Owners/read-only
reviewers are unchanged. A controlled-provider integration test exercised64real
journal writes,handback,owner's actual failed check,next repair and actual passing
check without Continue;both new targeted tests passed. This is protocol proof,
not live-model proof. The coding-worker instruction was shortened before the
full rerun; no runtime edits after06:47 UTC.

Validation/build PID67248: `.release/validate-build-worker-scheduling-20261107-run1.ps1`.
Read `worker-scheduling-validation-20261107-run1.json` and
`worker-scheduling-build-20261107.json` under tests/.tmp. Fresh stage/builddir
`.release/relay-worker-scheduling-20261107` / `.next-worker-scheduling-20261107`.
Prepared sequential live gates: handback-worker-scheduling-reference,review-worker-scheduling-reference,
coding-worker-scheduling-reference-audit-v2 (all20261107-run1.jsonl). Do not start
until validation/freeze succeeds. Same original drivers,prompt,workloads,checks,
model;no overlap/restarts. No merge,installer,publication or release-readiness claim.

**7 November 06:12 UTC — both focused gates passed; original full trial ACTIVE:**
Read-only review on `44WZONdRxYNdTZHulXVTe` completed naturally in215.300s;
reviewer194.581s,23rounds/12compactions,owner4/0. All26assigned files completely
exposed;38/38unchanged;8substantive saved notes. No commands, verification or writes.
Final review reported no concrete defect, explicitly limited to static inspection.
This differs from earlier reviewers' timestamp finding; it is not proof of exhaustive
correctness. UI44probes1–8ms,one reload,zero errors,terminal assertions passed.
Spectre22activity records,maxgap20081ms. All13owned PIDs gone06:08:04;archives
present,installed configuration unchanged,Qwen healthy. Evidence prefix
`tests/.tmp/review-closure-reconcile-reference-20261107-run1.jsonl`.

Original21-module full trial now active,root`mw609aft1of8ec`,started06:11:15.353:
`tests/.tmp/coding-closure-reconcile-reference-audit-v2-20261107-run1.jsonl`.
Runner67216,host17032,driver12156;isolated`tests/.tmp/spark-harness-test-1Pp7oh`.
Observer records owned PIDs/births and exact database/workspace/profile;GPU observer
has its own `.gpu-owner.json`. Same frozen build,unchanged original prompt/driver,
real NVIDIA `azure/openai/gpt-6.1-sol`,High,32k,7200s/1000requests. Public baseline
11/267,independent audit-v2 baseline10/53. No artificial delays or intervention.
Monitor to actual terminal result,archive checks/UI/Spectre/preservation/cleanup;
do not modify runtime,workload,protected inputs or model,send Continue,or restart.
No merge,installer,publication or release-readiness claim. Local model is not used
by this cloud-reference trial; GPU readings cannot demonstrate its KV efficiency.

**7 November 06:03 UTC — closure-reconcile focused gate PASSED; review starting:**
Frozen `44WZONdRxYNdTZHulXVTe`,root`mw5zoy9igzyeqg`:430.547s,completed naturally,
14/14 checks,3/3 protected inputs. First worker88.362s,9rounds/0compactions,
one explicit failed verify;second157.743s,14/2,one explicit passing verify.
Owner19/8,total42/10. Actual `verified-work-checkpoint` at06:01:26.803,round13;
owner reconciled all four plan steps and produced final checked answer. No steering.
UI87 probes1–9ms,one reload,zero page errors,terminal assertions passed.
Spectre46records,maxgap20094ms. All13 owned PIDs gone06:03:12,archives present,
installed config unchanged,Qwen healthy. Short focused pass,not endurance/local KV.
New single review trial `review-closure-reconcile-reference-20261107-run1.jsonl`
uses unchanged read-only driver/source on this build. Inspect/clean it before
launching prepared original full coding runner; runtime remains frozen.

**7 November 05:56 UTC — closure-reconcile frozen; first live gate active:**
Build `44WZONdRxYNdTZHulXVTe`,542/542 runtime inputs identical,no mismatches.
Single live prefix `tests/.tmp/handback-closure-reference-20261107-run1.jsonl`,
root `mw5zoy9igzyeqg`,runner66756,host80852,driver19036. Observer records13 owned
PIDs and isolated `tests/.tmp/spark-harness-test-W31pju` database/workspace/profile.
Unchanged driverSHA `cacd793baec24a10f4ab0704fdc1a4cb3c9eeee4b5741d7ec4e38ddf173b2f8c`,
same real NVIDIA model High/32k,1200s/200requests,14checks/3protected inputs.
Monitor exec cell `g2:1762` reads compact status every49s. No runtime/workload/model
edits,Continue/restart or simultaneous trial. Inspect explicit handbacks,actual
owner `verified-work-checkpoint` events,terminal UI,preservation,cleanup. Then
same-build review and original full trial,only after actual prerequisite success.

**7 November 05:53 UTC — closure-reconcile validation PASSED; build active:**
Full run2 suite **3319 passed,0 failed,7 skipped,total3326**,360.866s; types,
checkJs and lint passed. New owner reconciliation tests cover remaining work,
restored tools,current source,queued work and worker isolation without granting
completion. Runtime frozen after the Send-now catch correction at~05:45 UTC.
Earlier validation was interrupted DURING tests after static checks passed;
its incomplete log remains,not counted as a pass. Current runner PID19716:
`.release/validate-build-closure-reconcile-20261107-run2.ps1`.
Read `closure-reconcile-validation-20261107-run2.json` and
`closure-reconcile-build-20261107.json` under tests/.tmp. New isolated stage
`.release/relay-closure-reconcile-20261107`,builddir`.next-closure-reconcile-20261107`.
Prepared but UNSTARTED: same-prompt handback,read-only review,original21-module
full trial under closure-reconcile prefixes. Live gate success and cleanup are
required sequentially; do not overlap tests or change the frozen candidate.

**7 November 05:43 UTC — full recall-interface trial FAILED; closure checkpoint candidate:**
Frozen `QEBqaUCiyKgHkhLDia1CX`, root `mw5wz48bisdrm8`, ended naturally
`needs_review` after **3322.773s (55m23s)**. Original public **267/267**,
independent audit-v2 **53/53**, seven protected inputs unchanged. No manual
Continue/Stop/restart. Total **388 recorded requests / 337 compactions**;
owner63/55. Three early workers stalled without explicit verify; two subsequent
workers handed back real partial failures and the final worker completed.
Owner then passed33 checks but repeatedly recalled source/receipts, retaining
old226/267 notes and two unfinished plan steps. The repetition guard stopped it.
This is correct output evidence with failed autonomous closure, NOT a successful
endurance trial or release approval. Preserve this failure and its entire archive.

Evidence prefix `tests/.tmp/coding-recall-interface-reference-audit-v2-20261107-run1.jsonl`
has `.sqlite`, `.workspace`, `.summary.txt`, `.health.json`, `.final-decisions.json`,
`.closure-observer.json`, `.cleanup-verified.json`. UI219 probes10–135ms,two active
reloads,no page/HTTP errors,terminal composer enabled. Spectre terminal needs_review
observed,zero unresponsive episodes,max sample gap20126ms. GPU329 samples25918–26248MiB,
zero active local slots (NVIDIA cloud inference, not Qwen/KV validation).
All14 owned PIDs gone05:37:49; installed configuration unchanged; local Qwen healthy.

Candidate now gives a verified coding owner ONE planning turn with update_plan
to reconcile stale notes/open steps against current successful evidence. It
requires owner source coverage,current verification,settled operations and named
reviews; queued work and worker roles bypass it. Normal tools return immediately
afterward for real remaining work. It does not mark plans/checks/tasks complete,
change acceptance or relax the final fence. Two focused protocol regressions pass
using isolated databases and actual local project checks; these use a controlled
model response and are NOT live-model validation. Full validation/build and real
same-prompt gates remain required. No merge, installer, publication or readiness.

**7 November 05:12 UTC — full trial still active (~33min):**
Root `mw5wz48bisdrm8` automatically recovered three stagnating workers and verified
their partial changes. Worker2 `mw5xcodshn94dj`:309s,45 rounds/37 compactions,zero
explicit verifies;worker3 `mw5xkmz16t7jhn`:328s,44/39,zero verifies. Worker4
`mw5xsqhfxocir4` did explicitly verify once and used the handback boundary:496s,
64/59,needs_review because whole-task outputs remain unfinished. Actual latest
public result226/267. Fifth worker `mw5y4qaajc7ce5` now active;owner31 rounds/4verifies.
No manual Continue/Stop/restart or frozen runtime/workload changes. Compact monitor
is now cell `g2:1710`; former `g2:1701` was stopped ONLY as an observation loop,
not the actual trial. Continue through terminal evidence and cleanup.

**7 November 04:55 UTC — full trial ongoing, preserve partial failure:**
Root `mw5wz48bisdrm8` still active (~15min), same frozen run/build below. First worker
`mw5x0fmw1sxx6o` stopped on repeated inspection after506s,57 rounds/47 compactions,
zero explicit verify calls; original125/125 and combined136/267 actual checks.
Do not present it as clean explicit handback. Parent automatically verified and
dispatched `mw5xcodshn94dj` for four Extended modules. Latest actual whole-suite
result215/267. No manual Continue/Stop/restart/runtime edit. Continue monitoring to
natural completion unless a concrete actionable regression warrants retaining a
deliberate-stop diagnostic. Monitoring cell `g2:1701` emits compact snapshots about
every49s; it does not control the run. Seven protected inputs unchanged at04:46:40.

**7 November 04:40 UTC — both focused gates passed; original full coding active:**
Read-only review on `QEBqaUCiyKgHkhLDia1CX` passed: owner266.347s,4 rounds/0
compactions;reviewer241.055s,28/16,nine substantive notes. Actual complete source
exposure26/26,38/38 files preserved,zero command/verify/mutation calls. Both completed.
Static finding again concerns safe-integer timestamp validation beyond SPEC; not
an executed reproducer and not a Relay runtime defect. UI55 probes1–12ms,one reload,
zero errors,terminal assertions passed. Spectre25 activity records,max raw gap30126ms;
no terminal Spectre record before app closure. Installed config unchanged;all13
owned PIDs gone04:38:59,Qwen healthy. See review prefix `.summary.json`,`.health.json`,
`.cleanup-verified.json`; failures from earlier builds remain archived.

Single full coding trial started04:39:12, prefix
`tests/.tmp/coding-recall-interface-reference-audit-v2-20261107-run1.jsonl`.
Runner48820,host62512,driver80292,GPU observer27372. Owned paths/PIDs in`.observer.json`;
database `tests/.tmp/spark-harness-test-M2NJ8i/history.db`. Same frozen build,
original21-module prompt/workload/seven protected inputs, baseline11/267 public
and10/53 independent audit-v2. NVIDIA reference model High/32k,7200s/1000 shared
requests,7800s watchdog. No artificial waiting. Runtime/driver/prompt/model frozen;
no Continue/restart/new parallel trial. Monitor actual work, UI/Spectre/GPU and
protected files, then archive and inspect real completion/cleanup. Cloud reference
trial is not local Qwen/KV measurement. No installer, merge, publication or readiness.

**7 November 04:33 UTC — focused recall-interface workflow PASSED; review active:**
Same frozen build `QEBqaUCiyKgHkhLDia1CX`. Focused root `mw5wewih2bxlf4`
completed naturally in520.203s (8m40s),14/14 actual checks,3/3 protected inputs.
Both workers explicitly verified once; first handed back expected missing README
failure via runtime boundary, second passed via the same boundary. Owner then
verified and completed. Total51 rounds/18 compactions (owner26/14,workers9/1,16/3).
UI105 probes1–21ms,one live reload,zero page errors; terminal composer/Stop assertions
passed. Spectre56 records,max gap20092ms. `.summary.json` and `.cleanup-verified.json`
under `handback-recall-reference-20261107-run1.jsonl` retain evidence. All12 owned
PIDs gone04:33:02;archives present;installed config unchanged;Qwen healthOK.
This is a focused cloud-model workflow pass, not endurance or local KV validation.

Next single trial started04:33:15: `review-recall-interface-reference-20261107-run1.jsonl`,
runner37204,host69040,driver80988. Same-build read-only review of the unchanged38-file
archived synthetic project;26 named source files. Preserve all inputs and inspect
actual review/cleanup before the gated original21-module full coding trial.

**7 November 04:23 UTC — recall-interface frozen; focused real test active:**
Build `QEBqaUCiyKgHkhLDia1CX` completed at04:19:58;542/542 runtime inputs
match checkout. Validation remains the retained3316/1/7 full-suite result plus
the38 passing targeted headroom checks and passing types/checkJs/lint, as explained
below. No runtime edits after04:17:54. One actual trial is active:
`tests/.tmp/handback-recall-reference-20261107-run1.jsonl`, runner16460,
host84956,driver44948. `.observer.json` records isolated paths and owned processes.
Same driver/prompt/model/14checks/3immutable inputs as the previous failed trial.
Do not change the frozen runtime or send Continue/restart. Inspect the actual
second-worker explicit verification as well as driver assertions before proceeding
to the gated same-build review and full coding runners. No installer/merge/release.

**7 November 04:18 UTC — recall-interface validation correction and build:**
First full suite: **3316 passed,1 failed,7 skipped**,357.124s. Sole failure was
`head-memory-budget`: enlarged tool description left371 response tokens versus
the original384 minimum. Shortened that description without changing assertions
or context limits; all38 head-memory/output-reserve/prefix checks passed afterward.
Run2 validates types/checkJs/lint and records that targeted resolution against the
retained full-suite failure; it is NOT another full-suite execution. Runner PID640:
`.release/validate-build-recall-interface-20261107-run2.ps1`. Read
`recall-interface-validation-20261107-run2.json`, then `recall-interface-build-20261107.json`.
No runtime edits after04:17:54. Focused real test still unstarted; launch the prepared
recall-interface runner only after build/equivalence pass. Same-build review/full
runners are now prepared but also unstarted and require focused success.

**7 November 04:09 UTC — focused handback trial FAILED; recall-interface candidate validating:**
The `handback-checkpoint-reference-20261107-run1.jsonl` trial ended naturally
`needs_review` after **679.933s (11m20s)**, not a completed endurance run. Frozen
build `JK_xTDgEkzumEaAcOHVBy` is unchanged. Actual project checks **14/14** and
**3/3 protected inputs unchanged**. First worker used the actual explicit
verification boundary after one failed receipt (missing future README), 90.158s,
8 rounds/1 compaction. Second worker repaired its files but stalled on repeated
recall before explicit verification: 230.864s,20 rounds/12 compactions,zero verifies.
Owner ran actual final checks, but its contract still had four unlinked requirements;
one attempted extension used file_contains for a behavior requirement and was
correctly rejected. Owner then repeated history retrieval and ended unverified.
Total **66 recorded rounds/40 compactions**; no false completion, no Continue.

Retained SQLite/workspace/app/Spectre logs, `.closure-observer.json`, `.health.json`
and `.cleanup-verified.json` under that prefix. UI137 probes0–7ms,one active reload,
zero page errors. Final UI assertions were NOT reached because completion failed.
Spectre70 records,max raw gap20079ms. All12 recorded owned PIDs gone04:03:00;
Qwen health OK; installed config unchanged. No GPU samples for this short cloud test.

Next narrow repair reuses existing journals/tools: a compacted recall page points
directly to its original query/handle and page, avoiding recursive page archives;
history results carry their query. Saving a contract with missing check links now
returns exact unlinked requirements and real discoverable project check names,
without guessing links, executing checks or granting acceptance. Tool schema keeps
execution restrictions in constraints. Three regressions failed before repair and
pass after. Related-suite command hit its60s launcher timeout; partial output is
retained and is not a pass. Full validation/build PID40592 started04:08:45:
`.release/validate-build-recall-interface-20261107.ps1`, statuses
`tests/.tmp/recall-interface-validation-20261107.json` and
`recall-interface-build-20261107.json`. No runtime edits during validation.

Prepared UNSTARTED focused runner `.release/run-recall-interface-handback-20261107.ps1`,
prefix `tests/.tmp/handback-recall-reference-20261107-run1.jsonl`, same unmodified
driver/prompt/14 checks/model/settings. Do not launch until validation/build pass.
Older JK review/full runners must NOT run after this failed prerequisite. Inspect
new focused result and cleanup first; only then prepare same-build review/full.
No installer, main merge, publication, or release-readiness claim.

**7 November 03:50 UTC — checkpoint candidate frozen; focused REAL handback trial active:**
Build **`JK_xTDgEkzumEaAcOHVBy`**, `.release/relay-command-checkpoint-20261107`,
542/542 runtime inputs match. Full run2 validation **3314 passed / 0 failed /
7 skipped**; types/checkJs/lint and diff whitespace checks passed. No runtime
edits after validation. Earlier small-context failures/logs remain retained.

Active single trial: `tests/.tmp/handback-checkpoint-reference-20261107-run1.jsonl`.
Runner `.release/run-command-checkpoint-handback-20261107.ps1` PID **90836**;
host **44112**, driver **63076**. Actual production Electron + NVIDIA reference
model, High/32k, 1200s/200 shared requests. Synthetic two-module project, original
baseline **1/14**, three immutable inputs. This is focused diagnostic, not endurance.
Database/workspace/profile are in `tests/.tmp/spark-harness-test-hTh5eK`;
`.observer.json` records owned PIDs and process creation times. Do not modify the
frozen app/driver/prompt/model/workload, send Continue, restart, or overlap trials.
On completion inspect actual first failed README receipt, runtime handback guard,
second batch and 14 final checks, immutable inputs, UI/Spectre/logs and cleanup.
If passed, run the prepared same-build review and then original full coding
trial, inspecting evidence/cleanup between them. No installer/merge/release claim.

**7 November 03:42 UTC — old full trial archived after deliberate Stop; new validation run2:**
No model trial is active. `coding-worker-handback-reference-audit-v2-20261107-run1.jsonl`
was intentionally stopped at 03:35:02 UTC after **3880.422s (64m40s)** because
repeated partial-batch inspections were already diagnosed. This is not natural
timeout or successful endurance. Its separate `.intervention.json` records the
owned test Stop; frozen runtime/prompt/workload/model/protected files were unchanged.
Unchanged driver retained SQLite/workspace/logs and executed terminal assertions:
**220/267 public, 44/53 independent audit-v2, 7/7 protected inputs unchanged**.
Fifteen original modules changed, helper added, progress saved, README missing;
remaining audit failures are unimplemented modules/documentation. Final recorded
stats: owner 61 rounds/57 compactions; workers 128/113, 112/106, 65/59, 79/72 =
**445 recorded rounds / 407 compactions**. Two workers stopped stagnant inspection;
last worker/root explicitly stopped. All five verification receipts remained failed.
Seven handback command receipts matched their originals, including six failures.

UI: 258 probes, 9–115ms, active reloads 2285/2262ms, no page/HTTP errors;
terminal composer enabled, Stop hidden. Independent Spectre reached stopped,
zero recorded unresponsive episodes, max raw sample gap 20468ms. GPU: 388 samples,
25918–26531MiB, zero active local slots/errors (cloud inference, not local KV test).
At 03:35:58 all 14 recorded owned PIDs were gone, archives existed and Qwen health
was OK. Concurrent validation/build work limits timing comparisons. Summaries:
`.summary.txt`, `.health.json`, `.cleanup-verified.json`; do not parse the text
summary as JSON. The first summarizer invocation preceded its health file and
failed read-only; rerun after health generation succeeded, not a model trial failure.

The command-checkpoint full validation found four 16k response-reserve regressions
(latest debug result redundantly pinned after a newer verifier receipt). First
logs/status retained. Compact command fields now omit empty metadata, and the
existing newer verification checkpoint supersedes redundant debug success output.
All **101 related tests** pass, with original context-window/assertion limits intact.
Full validation/build **run2 PID 59652**, status
`tests/.tmp/command-checkpoint-validation-20261107-run2.json`; build status remains
`command-checkpoint-build-20261107.json`. Runtime is frozen from validation start.
Prepared command-checkpoint live runners below remain **UNSTARTED**. When full
validation/build pass, start the focused handback trial, inspect real evidence and
cleanup, then same-build review and original full trial. No merge/release/installer.

**7 November 03:27 UTC — preserve latest command output across compaction; validation running:**
The same full trial continues on its original frozen build (57 minutes, 215/267
public cases; fourth worker active). Two partial workers ended via stagnation
guard before `verify_task`; the owner automatically continued. Explicit handback
alone cannot fix that pre-verification repetition. Checkpoint inspection shows
it preserves detailed prior failure but only ID/exit/state for a newer successful
command, or no command output when there is no failure. Actual short successful
output must remain available without requesting/repeating the command.

Checkout now projects the latest bounded recorded command output alongside the
earlier failure, reusing the existing receipt helper. Both retain provenance,
excerpt counts and later-effect flags; no acceptance/source-freshness gate changes.
The handback note no longer tells the model to blindly rerun every result before
a later command; final verification remains required. A real 32k compaction
regression failed before repair (successful output omitted), then related tests
passed (70/70). An initial related-test failure was its exact-label parser after
a needless label rewrite; the original label was restored. Logs retained.
The second no-prior-failure case is now also in the full validation.

Validation/build runner **53328**, `.release/validate-build-command-checkpoint-20261107.ps1`;
status `tests/.tmp/command-checkpoint-validation-20261107.json` then
`command-checkpoint-build-20261107.json`. Do not edit runtime during this check.
Prepared, **UNSTARTED** sequence: `.release/run-command-checkpoint-handback-20261107.ps1`
(same real missing-output driver), `run-review-command-checkpoint-20261107.ps1`,
then `run-command-checkpoint-reference-v2-20261107.ps1`. New diagnostic prefix is
`handback-checkpoint-reference-20261107-run1.jsonl`. Gate each step on actual
same-build success/cleanup; never overlap model trials. The earlier untested
`VEvh4BkaSIY8VO8mfOnlt` candidate is retained, not overwritten or represented as
live-tested. This checkpoint repair is a demonstrated information-loss fix;
its effect on model repetition still needs measurement. No release readiness.

**7 November 03:14 UTC — missing-output handback candidate built, live diagnostic pending:**
Full validation passed: **3312 passed / 0 failed / 7 skipped**, types, checkJs and
lint passed. Frozen build **`VEvh4BkaSIY8VO8mfOnlt`** in
`.release/relay-failed-handback-20261107`; 542/542 runtime inputs match checkout.
No runtime edits since validation began. Two new cases cover a genuinely absent
future README and a later command in the same tool group invalidating the earlier
handback trigger. Focused regression tests are not live-model proof.

Prepared, **UNSTARTED** `.release/run-failed-handback-live-20261107.ps1` uses a
synthetic two-module project, three immutable inputs, actual production UI and
the NVIDIA reference model. It must prove the first failed explicit verification
returns once with the missing README preserved, the parent continues the second
batch, and all final checks pass. Prefix `handback-missing-reference-20261107-run1.jsonl`.
Then same-build read-only review and original full coding runners are prepared;
both refuse to start without that diagnostic's actual passing result.

One older full trial remains active on unchanged `sKXnSow68BvszxHZVTkn1`
(resources below). At 42 minutes, first worker naturally handed back after
two failed verifications; second reached 125/125 base checks but ended
`needs_review` after repeated inspections, without an explicit verification.
Parent is dispatching the next batch. Current combined result 136/267 is partial.
No overlapping model trials, no Continue, no workload/runtime changes. Inspect
this trial's terminal archives/cleanup before starting the new diagnostic.

**7 November 02:58 UTC — live trial found missing-manifest handback gap; checkout fix under validation:**
Full trial `coding-worker-handback-reference-audit-v2-20261107-run1.jsonl`
continues on its **unchanged frozen build** `sKXnSow68BvszxHZVTkn1`; do not confuse
it with the newer checkout. First worker `mw5se5cdnfgwum` naturally handed back
after 1252s/128 rounds/113 compactions, but **no worker-verification-boundary
guard fired**. Actual SQLite proves two failed verification receipts and
`verification.artifacts=[]`: future README did not exist, so the strict manifest
could not be built. The new boundary wrongly required a complete manifest even
to deliver failures. Its live behavior is therefore **not validated** by that
natural handback. `.handback-input-diagnostic.json` retains the actual evidence.
The worker also spent excessive steps on repeated checks before verification.
Offline `.progress-classification.json` shows varying shell wrappers and history
queries reset measured progress; it is a recorded-evidence projection, not wire
telemetry. That inefficiency remains a separate finding.

Checkout now distinguishes returning a failed receipt from granting acceptance:
the former needs the matching explicit recorded verification; successful results
still need fresh complete source evidence. A subsequent effect in the same tool
group clears the earlier handback trigger using existing tool execution policy.
No verifier result, criterion, missing file or acceptance status is changed.
Two new regression cases reproduce the missing output before repair (both RED),
then all 15 role-feedback cases pass (GREEN), including post-check commands,
stale passing results, cancellation and parent isolation. Related checks running;
first related runner hit its observer's 30s command timeout (not a model trial),
log retained; rerun uses a sufficient timeout. Full validation/new build pending.
This diagnostic/test work changes checkout only, not the active frozen app or
its workload. Record concurrent CPU testing as a timing-comparison limitation.

**7 November 02:30 UTC — handback candidate passed real review; fresh full coding trial RUNNING:**
Same frozen build `sKXnSow68BvszxHZVTkn1`. Focused review owner completed in
325.310s (4 rounds), reviewer 291.659s (28 rounds/19 compactions). Eight substantive
reviewer notes survived compaction. Complete 26-file exposure, 38/38 files
unchanged, zero commands/verification/mutations. The actual report identified
the archived fixture's `createdAt` safe-integer restriction versus SPEC's wider
integer wording; explicitly static-only, no fabricated executed result. This is
successful review delivery, not a claim that the audited program is defect-free.
UI 66 probes, 1–11ms, one active reload, no page errors, terminal controls passed.
Spectre 31 records, max raw gap 20078ms; all 13 recorded owned PIDs exited and
installed configuration/Qwen health unchanged. Cleanup recorded at 02:29:51 UTC.

Now running **one** full trial:
`tests/.tmp/coding-worker-handback-reference-audit-v2-20261107-run1.jsonl`.
Runner `.release/run-worker-handback-reference-v2-20261107.ps1`, PID 64840;
credential host 85516, driver 6316, GPU observer 89728 (02:30:15 UTC).
Original broken 21-module workload/prompt, original seven protected inputs,
unchanged v2 driver and independent audit, High 32k NVIDIA reference model,
7200s/1000 shared requests. No artificial waits, steering, Continue or restart.
Read runner/observer files for owned resources; inspect actual terminal SQLite,
workspace, both check sets, preservation, UI/Spectre/GPU and cleanup. Never stop
installed Relay or loaded Qwen. No further runtime changes during this trial.
No release/installer/main merge until the unresolved validation is assessed.

**7 November 02:23 UTC — source-window trial deliberately stopped; next candidate review started:**
The previous source-window trial is no longer active. Root `mw5pd6rew14342`
ran **4552.950s (75m53s)** before an explicit Stop of the isolated test, after
two workers reproduced repeated verification without handback. This is an
**intentionally interrupted unsuccessful diagnostic**, not natural timeout or
successful endurance. The separate `.intervention.json` records the reason.
The unchanged driver retained SQLite/workspace/logs and measured **136/267 public
cases, 38/53 independent audit-v2 groups**, all **7/7 protected inputs unchanged**.
Three recorded runs used **443 completed rounds / 409 compactions** (provider
measurement includes one additional interrupted request in the second worker).
Forty explicit verification receipts stayed failed; no result was changed to pass.
UI: 304 probes, 9–95ms, two active reloads (2265/2253ms), no page errors;
terminal composer enabled and Stop gone. Spectre settled to stopped, no recorded
unresponsive episode, maximum raw sample gap 17285ms. GPU observer: 440 samples,
26207–26543MiB, zero active local slots/errors; it started two minutes late.
This was cloud reference inference, **not a local Qwen memory benchmark**.
All eight owned PIDs exited normally; Qwen health remained OK and installed
configuration unchanged. Cleanup evidence: `.cleanup-verified.json` at 02:23 UTC.

Build `sKXnSow68BvszxHZVTkn1` now runs its first real focused read-only review:
`tests/.tmp/review-worker-handback-reference-20261107-run1.jsonl`, runner PID
89812, host 18540, driver 6792. Do not modify this frozen trial. If its actual
review/cleanup pass, run the prepared fresh original full coding trial on this
same candidate. Full coding runner has **not started**. No merge, installers or
release-readiness claim.

**7 November 02:14 UTC — same handback failure reproduced in second live batch:**
Source-window trial still running, no steering/restart. Second worker
`mw5qeb554qdsmx` has 234 model tool rounds and **17 explicit verifications**
(first 01:51:16 UTC, latest 02:13:16). Base 125/125, combined 136/267,
own regressions 16/16. Its latest checkpoint still says "Next: verify_task once",
despite those persisted receipts; later batches/docs remain outside its scope.
This independently repeats the first worker's delayed handback within the same
trial. The frozen worker-handback candidate is ready but unstarted; regression
success does not prove its effect with the model. Current run remains active;
inspect terminal checks and cleanup rather than reclassifying partial success.

**7 November 01:45 UTC — worker-handback candidate frozen, not yet live-tested:**
Build **`sKXnSow68BvszxHZVTkn1`**, stage
`.release/relay-worker-handback-20261107`, **542/542 runtime inputs match**.
Validation/build PID 85364 finished. Source remains unchanged after validation.
Prepared (UNSTARTED) runners: `.release/run-review-worker-handback-20261107.ps1`
and `.release/run-worker-handback-reference-v2-20261107.ps1`. The focused review
driver is byte-identical to source-window's (SHA256
`e6fde5f164e717271b4b5f937c5146f6d128c935cca140d57bbaa1c4514e4a9f`);
the long trial still uses the original v2 driver/prompt/workload/audit. It requires
this exact build's successful focused review first. Neither runner has started.
Wait for the single active source-window trial to finish and archive/inspect its
evidence and owned cleanup before another model trial. Current trial at ~39m:
base 125/125, extended 11/142, combined 136/267; **not terminal or passed**.

**7 November 01:43 UTC — worker-handback full validation PASSED:**
Types/checkJs/lint passed; **3310 passed / 0 failed / 7 skipped** (3317 total),
**364.160s** test execution. Validation runner PID **85364** now freezes/builds
`.release/relay-worker-handback-20261107`. Build status is
`tests/.tmp/worker-handback-build-20261107.json`. Do not edit source during this
build. The original source-window full trial remains active, now in its second
implementation batch; no second model trial started.

**7 November 01:36 UTC — worker handback repair in checkout; original live trial continues:**
The source-window trial's first Mia batch returned after **1575s / 144 requests /
131 compactions**. It reached 123/267 public cases and its ten regressions passed,
but explicitly ran the same whole-task verification **11 times** before handing
back. Missing later-batch outputs stayed failed. The parent is still active;
this is not a terminal trial outcome. GPU observer PID **85628** joined at ~01:08,
so GPU measurements do not cover the first two minutes. Isolated UI stayed
responsive. `.handoff-observer.jsonl` retains read-only measurements.

Checkout now makes an implementation worker's **explicit verify_task** an actual
batch boundary: one non-action handback, then the existing recorded-evidence
completion gates. No checks/plan entries are changed to passed. The parent still
owns review, next batches and final acceptance. A refused/cancelled check, new
steering or mutation after the check cannot close on an old receipt; Stop and
deadline/shared limits prevail. Debugging uses run_command before this boundary.
Automatic/resume verification and owner/research roles are unchanged.

13 targeted role-feedback cases pass, including failed checks/coverage/source
inspection, passing handback, mutation within a tool group, external mutation,
new message, deadline, cutoff and Stop. Related closing/completion/budget and
stagnation tests also pass. These are regression checks, **not live model proof**.
Full validation and a separate frozen build run through
`.release/validate-build-worker-handback-20261107.ps1`; status files use the
`worker-handback` prefix. No further live model trial has started. Do not alter
or restart the active source-window trial; inspect and archive it at terminal.

**7 November 01:08 UTC — full fresh source-window coding trial RUNNING:**
Same frozen build `Hc2OgUzxD5HCBUFePf_zj`, stage
`.release/relay-source-window-20261107`; original broken 21-module benchmark,
unchanged prompt/driver/audit-v2, reference model `azure/openai/gpt-6.1-sol`
at NVIDIA Inference, High/32k, **7200 seconds / 1000 shared requests**.
Owner **`mw5pd6rew14342`** started **01:06:21.434 UTC**. Baseline 11/267 public,
10/53 independent audit-v2. No artificial waits; no Continue/restart/edits.

Prefix **`coding-source-window-reference-audit-v2-20261107-run1.jsonl`**;
runner `.release/run-source-window-reference-v2-20261107.ps1` PID **18848**,
host 80752, driver 78468; app 67756/38020/39184/68692. `.observer.json` records
owned processes and paths: live DB `tests/.tmp/spark-harness-test-k4fLja/history.db`,
workspace sibling `workspace`, profile sibling `profile`.
Monitor with `.release/coding-compact-status.mjs PREFIX LIVE_DB` and
`.release/coding-health.mjs PREFIX`; archive DB/workspace at terminal. Driver
records UI reloads, resource probes and independent Spectre. Inspect actual
checks, preservation and final decisions before classifying pass/failure, and
verify owned cleanup. The watchdog is 130 minutes; never stop installed Relay
or Qwen. No other trial running. Do not merge/publish/claim release readiness.

**7 November 01:05 UTC — source-window focused LIVE review PASSED:**
Build `Hc2OgUzxD5HCBUFePf_zj`, prefix
`review-source-window-reference-20261107-run1.jsonl`. Owner completed
**161.576s / 4 rounds**, reviewer completed **137.950s / 16 rounds / 9 compactions**.
Seven substantive reviewer notes, six earlier notes retained in full/brief
projections; no obs_recall/history_recall loop. All 26 requested files fully
exposed (23 modules plus SPEC/README/example), 38/38 preserved, zero effects.
Final findings explicitly say static-only, no concrete SPEC defect, with an
order-consistency specification caveat. Manual inspection found no fabricated
test/command claim or skipped final-review scope. This is one short diagnostic,
not a long-loop pass or proof of complete semantic correctness.

UI 34 probes 1–7ms, one active reload, no errors; terminal composer enabled,
Stop gone. Spectre 18 events, raw max gap 20081ms, no unresponsive event. All
seven owned processes gone at 01:05:20 UTC; Qwen healthy; installed configuration
unchanged. Summary, note-history, health, SQLite/workspace and cleanup retained.
Next authorized step: same frozen build's full fresh coding trial via
`run-source-window-reference-v2-20261107.ps1`, unchanged benchmark and audit-v2,
7200s/1000 requests, no artificial waits. No release readiness claim.

**7 November 01:02 UTC — source-window focused LIVE review running:**
Frozen build **`Hc2OgUzxD5HCBUFePf_zj`**, stage
`.release/relay-source-window-20261107`, **542/542 runtime inputs match**.
Prefix `review-source-window-reference-20261107-run1.jsonl`; runner PID 88652,
host 88952, driver 90196, app PIDs 35580/74404/21488/86524 recorded in
`.observer.json`. Owner `mw5p7hiu2z5foi`, reviewer `mw5p7pp2s6cnt4`.
Same unchanged 38-file review driver/prompt/model, High/32k, 1200s/200 requests;
scope and transmission approved. Read compact status with
`.release/review-notes-status-20261106.mjs PREFIX`. Monitor to terminal and
cleanup; do not modify frozen runtime, inputs, prompt, send Continue or restart.
Long trial still gated/unstarted. No release readiness claim.

**7 November 00:59 UTC — source-window full validation PASSED:**
**3301 passed / 0 failed / 7 skipped** (3308 total), **361.100s**;
types/checkJs/lint passed. Isolated build now freezing under PID 77620.
Status `source-window-build-20261107.json`; no live test started yet.
The prepared long runner is `run-source-window-reference-v2-20261107.ps1`,
gated on this exact build's successful focused review. Never use earlier
candidates to satisfy that gate. Next: finish build/equivalence, run unchanged
focused live diagnostic, inspect actual findings and owned-process cleanup.

**7 November 00:53 UTC — final source-window candidate validating:**
Targeted source/receipt/head-budget suite **36/36 passed**. Both regressions
were confirmed failing before their respective fixes: sub-2-KiB companions
could not yield; pre-existing receipt archives were never marked packed.
`effectiveHandle` now commits the same canonical archive regardless of when
it was created. The reconstructed last failed window can release an estimated
3138 additional tokens while retaining every named input and protocol pair;
this is a projection diagnostic, not captured provider input or a live pass.

Earlier `source-batch` validation was deliberately cancelled before any live
test when the second edge case was found. Owned validation PIDs 38804/58436/79148
only; cancellation evidence retained. Fresh final validation/build PID **77620**:
`.release/validate-build-source-window-20261107.ps1`, status
`source-window-validation-20261107.json` / `source-window-build-20261107.json`.
Next isolated stage `.release/relay-source-window-20261107`; focused runner
`run-review-source-window-20261107.ps1` prepared but not yet started. Its driver
is byte-identical to the previous focused diagnostic. No long trial started.

**7 November 00:50 UTC — receipt-alias live review FAILED; source-batch packing repair:**
Latest frozen build `L9Tsl0eYJ0CVn4gqkVCmg`: owner completed in 218.236s
with an explicitly incomplete audit; reviewer `mw5oa2kuhabe71` needs_review
after 187.988s. Combined 31 requests / 20 compactions. All 43 obs_recall calls
succeeded (40 valid receipt aliases), but repeated inspection prevented final
synthesis. All 26 sources were exposed and 38 files preserved; no workspace
effects. This is NOT an end-to-end pass. Long runner stays gated and unstarted.

UI 45 probes (1–6ms), one active reload, no page errors; terminal UI assertions
not reached. Spectre 22 events, raw maximum gap 30095ms, no unresponsive event.
Seven owned processes gone at 00:43:56 UTC, Qwen healthy, installed settings
unchanged. Evidence prefix `review-receipt-alias-reference-20261107-run1.jsonl`.

Recorded-window diagnostic (`review-window-before-20261107-run2.json`) exposes
old small source companions still pinned in the same batches as SPEC/example.
The 2 KiB packing threshold meant individually small results never yielded,
even though their aggregate occupied substantial working space. Repair in
context/observations compares actual packing savings and gives on-demand
journal archives a 128-byte recognition excerpt. Exact original bytes and
protocol pairs stay recoverable; named input remains whole, no limits/guards
or completion criteria change. Regression with real SQLite/context planner
fails under the old threshold and passes after repair. First small fixture
had insufficient pressure and was corrected to exercise a real large current
source; that fixture failure is not a model trial. Full validation/live test
still pending. No release readiness claim.

**7 November 00:35 UTC — receipt-alias focused LIVE review started:**
Frozen build **`L9Tsl0eYJ0CVn4gqkVCmg`**, stage
`.release/relay-receipt-alias-20261107`, **542/542 runtime inputs match**.
Prefix `review-receipt-alias-reference-20261107-run1.jsonl`, runner
`.release/run-review-receipt-alias-20261107.ps1`. Same unchanged focused driver,
prompt, 38 synthetic files, reference model High/32k, 1200s/200 requests. Monitor
to terminal and owned cleanup; do not change runtime, prompt, inputs, send
Continue, or restart. The corresponding long runner remains gated and unstarted.

**7 November 00:33 UTC — receipt-alias full validation PASSED:**
Full suite **3299 passed / 0 failed / 7 skipped** (3306 total), **348.242s**;
types/checkJs/lint passed. Build freezing under **PID 72528**, status
`receipt-alias-build-20261107.json`. No model trial started yet. Keep the previous
failed validation and all prior live failures. Next: unchanged focused review,
then inspect its evidence and cleanup before deciding on the gated long trial.

**7 November 00:26 UTC — receipt-alias final validation/build started:**
The previous validation (`receipt-recall-*`) retained one genuine 16k-context
regression: the longer tool argument description reduced reply room to 376
tokens, below the existing 384 floor. Totals **3298 passed / 1 failed / 7 skipped**,
358.397s; types/checkJs/lint passed. No model trial/build was launched from that
candidate. Shortened only the argument description; targeted head-budget and
receipt tests now **8/8 passed**, without changing the assertion or behavior.

Full validation/build now runs via
`.release/validate-build-receipt-alias-20261107.ps1`; status
`receipt-alias-validation-20261107.json` / `receipt-alias-build-20261107.json`.
Next frozen stage `.release/relay-receipt-alias-20261107`; focused runner
`run-review-receipt-alias-20261107.ps1` and long runner
`run-receipt-alias-reference-v2-20261107.ps1` are prepared but NOT started.
No live model test now. Do not start any earlier candidate or bypass its gates.

**7 November 00:18 UTC — history diagnostic FAILED; exact receipt recall repair validating:**
`review-review-history-reference-20261107-run1.jsonl`, build
`jf0HzWGHrmYuTuoY2SuGN`: owner completed **229.978s**, reviewer
`mw5nan4jquvsei` needs_review **200.875s**, **27 total rounds / 13 compactions**.
All 26 requested files fully exposed, 38/38 unchanged, no commands/verification/
mutations. Six earlier notes remained in full and brief checkpoints (4724 chars).
Reviewer delivered substantive no-concrete-finding conclusions and an explicit
scope caveat, but the repetition guard interrupted its last plan step. This
remains a FAILED diagnostic, not semantic approval or an end-to-end pass.

Actual trace: three `obs_recall` calls supplied valid current-chat tool message
IDs from source receipts, not obs handles. All failed with "Unknown handle".
The model then reread current/evicted sources until repeated confirmation hit
the existing guard. `.guard-timeline.json` replays saved facts; its correction
delivery is inferred, not captured provider wire. No completion gate or guard
was relaxed. The new candidate lets exact same-chat done/error tool receipt IDs
resolve to the same canonical observation and normal UTF-8 paging. Dispatch
registers that canonical archive so changing aliases cannot manufacture new
source progress. Cross-chat, pending/rejected and non-tool rows remain denied.

Targeted **33/33 passed**. Replay of all three real failed calls against a copied
SQLite database recovered exact original bytes; original archive unchanged.
`receipt-recall-real-evidence-20261107.json` is a tool diagnostic, not a model
trial. Full validation/build started under **PID 31636** at 00:17:50 UTC with
`.release/validate-build-receipt-recall-20261107.ps1`; statuses
`receipt-recall-validation-20261107.json` / `receipt-recall-build-20261107.json`.
Next focused `run-review-receipt-recall-20261107.ps1` is prepared, NOT started.
Do not launch any prior long runner. Current long runner is also gated on this
exact build's focused pass and has NOT started. No release readiness claim.

History-trial UI: 47 probes, 1–7ms, one reload, no page errors; terminal UI
assertions not reached. Spectre 22 activity events, raw max gap 30102ms, no
unresponsive event. Seven owned PIDs gone by 00:14:42 UTC, local Qwen healthy,
installed settings unchanged. Summary, note-history, recall-analysis, health,
SQLite/workspace and cleanup evidence retained.

**7 November 00:08 UTC — review-history live diagnostic STARTED:**
Full validation **3296 passed / 0 failed / 7 skipped** (3303 total), **353.820s**;
types/checkJs/lint passed. Frozen build **`jf0HzWGHrmYuTuoY2SuGN`**, stage
`.release/relay-review-history-20261107`, **542/542 runtime inputs match**.
Runner **65128**, `.release/run-review-review-history-20261107.ps1`, started
00:07:30 UTC; prefix `review-review-history-reference-20261107-run1.jsonl`.
Driver SHA matches the previous diagnostic byte-for-byte; prompt/workload/model
unchanged. Same generated synthetic payload scope/provenance, no personal data.
Monitor to terminal/archive/owned-process cleanup; do not modify, Continue or
restart this trial. `.note-history.json` observer records actual full/brief note
retention. The long runner `run-review-history-reference-v2-20261107.ps1` is
prepared but NOT started; its gate requires this exact build's review to pass.
Historical projection on the last failed run retains 8 earlier notes / 6735
characters plus the latest note, with 2 omissions; projection is not a live pass.

**23:59 UTC — named-input diagnostic FAILED; review-note history validating:**
`review-review-inputs-reference-20261107-run1.jsonl`, build
`jm8Q4Jbj3M687ACJ2OJQe`: owner completed a scoped incomplete report in
**354.932s**, reviewer `mw5mejq9sr434m` needs_review in **317.330s** after
repeated inspection. Combined **40 rounds / 24 compactions**. Every current
line of all 26 requested files was exposed; 38/38 workspace files unchanged;
zero commands, verification or mutations. `.input-visibility.json` confirms
SPEC, README and example receipts stayed unomitted and unpacked. The named-input
fix held, but it did NOT establish review closure.

The reviewer saved batch-local notes, replacing earlier conclusions despite
cumulative-note guidance. The current candidate derives bounded earlier notes
from the same run's successful update_plan journal entries, in consultation
checkpoints only. It keeps at most eight distinct earlier notes / 8000 characters,
latest first, with explicit omissions and clearing boundaries. These are drafts,
not acceptance/freshness evidence; later notes supersede earlier claims. No new
store, progress-guard reset, request increase or benchmark prompt change.

Targeted context/closure tests **62/62 passed**, including actual brief compaction,
clear/dedup/isolation/bounds, and no invented completion. Full validation/build
started under **PID 7208** at 23:58:51 UTC:
`.release/validate-build-review-history-20261107.ps1`; statuses
`review-history-validation-20261107.json` / `review-history-build-20261107.json`.
Next focused runner `run-review-review-history-20261107.ps1` is prepared, NOT
started. Do not start any old long runner: all their review gates failed.

Prior diagnostic UI: 72 probes, 1–6ms, one active reload, no page errors;
terminal UI assertions were not reached. Spectre logged 34 activity events, no
unresponsive event, raw max event gap 40146ms (not a claim of continuous perfect
heartbeats). All seven owned PIDs exited by 23:51:49 UTC, installed configuration
unchanged and Qwen healthy. Evidence: `.summary.json`, `.health.json`,
`.input-visibility.json`, SQLite/workspace/log archives, `.cleanup-verified.json`.
No live model test currently. No release readiness, merge or installer.

**23:43 UTC — named-input candidate built and live review STARTED:**
Full suite **3294 passed / 0 failed / 7 skipped** (3301 total), **362.047s**;
types/checkJs/lint passed. Build **`jm8Q4Jbj3M687ACJ2OJQe`**, stage
`.release/relay-review-inputs-20261107`, **542/542 runtime inputs match**.
Runner **15156**, `.release/run-review-review-inputs-20261107.ps1`, started
23:42:33 UTC. Prefix `review-review-inputs-reference-20261107-run1.jsonl`.
Same real reference provider/model, prompt, workload and focused assertions.
Monitor to terminal and cleanup; no runtime/prompt/workload changes or Continue.
The newly prepared long runner `run-review-inputs-reference-v2-20261107.ps1`
requires this exact build's focused review to pass; it has NOT been started.

**23:33 UTC — source-index diagnostic FAILED; named-input budget repair validating:**
Owner completed in **280.672s**, reviewer `mw5llz2ahpu1je` needs_review in
**236.175s**, on repeated inspection. Combined **31 rounds / 16 compactions**.
All 26 files fully exposed; all 38 unchanged; zero command/verification/mutation
calls. The source index survived in both checkpoint projections, so its presence
alone did NOT solve review closure. All seven owned PIDs exited by 23:26:08 UTC,
installed configuration unchanged and local Qwen /health ok. Retain summary,
context observer, recall analysis, health, SQLite/workspace and cleanup proof.

The trace shows **SPEC was packed at request 15**, after the named README/example
were read. Their combined named-input size exceeded a fixed 8192-token cap even
though the existing half-input-budget allowance could hold them. The reviewer
cycled through the four SPEC pages and earlier source receipts. No forced packing
or provider retry occurred; this was not evidence of hiding the immediate tool
result before its first use. A regression with the three measured input lengths
reproduced SPEC eviction before the fix. Removed only the redundant fixed cap;
named input is still bounded by half of the current input budget and physical
admission with reply room. No context/request-limit or progress-guard change.
Targeted **67/67 passed**, including context, closure and recovery guards.
Before-fix failure retained in `review-named-input-before-20261107.log`.

Full validation/build running under **PID 90756** since 23:32:25 UTC:
`.release/validate-build-review-inputs-20261107.ps1`, status
`review-inputs-validation-20261107.json` / `review-inputs-build-20261107.json`.
Source frozen during validation. Next focused runner is prepared, NOT started:
`run-review-review-inputs-20261107.ps1`. No live model test now. Do not start any
older long runner: their review gates failed. No release readiness/merge/installer.

**23:21 UTC — source-index live review RUNNING:**
Build **`dM7J9kdXR1zb8ZnpskSUk`**, **542/542 runtime inputs matched**.
`review-review-index-reference-20261107-run1.jsonl` started 23:20:16 UTC;
owner `mw5llh047nmznm`. Runner **83508**, credential host **46500**, driver
**80792**; recorded owned app PIDs **68112/24348/64584/63012** in `.observer.json`.
Same immutable synthetic workload and exact prompt as the previous failed review,
reference model High/32k, 1200s/200 requests. Driver records probe duration and
now archives Spectre from the actual profile log path. Driver SHA
`e6fde5f164e717271b4b5f937c5146f6d128c935cca140d57bbaa1c4514e4a9f`.
Monitor through terminal/archive/cleanup. Do not modify runtime/prompt/workload,
restart, send Continue, or begin the gated long trial before actual pass.

**23:19 UTC — source-index full validation PASSED; freezing build:**
Types, checkJs and lint passed. Full suite **3293 passed / 0 failed / 7 skipped**
(3300 total), **358.621s**; `review-index-validation-20261107.json` completed
23:18:02 UTC. Build is freezing under PID 10440; no model trial started yet.
Historical projection on the previous failed reviewer retains all **26/26**
fully exposed paths in **1444 characters**; evidence in
`review-index-real-receipts-20261107.json`. This projection is not a live trial
or a semantic review pass. A new long-run runner is prepared but gated on the
pending focused live review: `run-review-index-reference-v2-20261107.ps1`.
It keeps the original workload/prompt, audit-v2, 7200s/1000 shared requests and
reference serving configuration. Do not start it before the review gate passes.

**23:12 UTC (7 November local) — second review diagnostic FAILED; source index validating:**
`review-review-paths-reference-20261106-run1.jsonl`, build
`kX8ysCs5xBogbA_BY12-8`: owner **completed after 397.639s** but explicitly
reported an unfinished audit; reviewer **needs_review after 356.898s** on the
bounded inspection guard. Combined **42 rounds/28 compactions**. The diagnostic
correctly failed: both participants must complete the requested review.

Actual recorded source exposure covers **every line in all 26 requested files**;
all **38/38 files unchanged**, zero command/verification/mutation tool calls.
One history_recall error was retained. The reviewer nevertheless said six files
could not be substantiated in its retained context. It had 9 cumulative notes
but the brief checkpoint omitted its per-file exposure; generic full evidence
kept only the last three read paths. Thus it repeatedly recovered sources until
the guard stopped it. No final-review glob was registered in this run, and no
artifact verifier ran. Full/brief working notes remained intact. Active reload
and no-page-error observations passed; terminal UI assertions not reached.
All seven owned PIDs exited and Qwen /health stayed ok at **23:05:14 UTC**.
Preserve `.summary.json`, SQLite/workspace/logs and `.cleanup-verified.json`.

New candidate adds a **bounded historical source-exposure index** only to
consultation checkpoints, both full and brief. It derives concrete file/complete
flag/receipt from same-run matched read_file records and their existing runtime
sourceInspection cursor; no new store, completion approval, guard reset or
limit increase. New hashes invalidate old full-read coverage. Unknown/omitted
files stay unknown; later filesystem changes still require current verification.
At most 32 entries/3500 characters, no source bodies. The index is distinct from
model notes and findings. Actual compaction tests retain 26 entries while source
bodies leave context and prove missing final review remains missing. Provenance,
partial reads/new hashes/run isolation and bounds covered. Targeted **39/39**
combined after adjusting a fixture to force actual source eviction; types pass.

Full validation/build **PID 10440**,
`.release/validate-build-review-index-20261107.ps1`; states
`review-index-validation-20261107.json` / `review-index-build-20261107.json`.
Prepared, NOT started: `.release/run-review-review-index-20261107.ps1`, same
immutable source/prompt and assertions as prior diagnostic. Source frozen since
validation started; do not edit during it or a live trial. No live test currently
active. The prepared older long runner remains gated on its failed diagnostic;
do not start it. No long-loop success/release readiness, installer or merge.

**22:54 UTC — exact-path diagnostic RUNNING:**
Frozen build **`kX8ysCs5xBogbA_BY12-8`**, stage
`.release/relay-review-paths-20261106`, **542/542 runtime inputs match**.
Prefix **`tests/.tmp/review-review-paths-reference-20261106-run1.jsonl`**,
runner **89248**, credential host **36724**, driver **79172**.
Host started **22:54:23.866 UTC**; live DB
`tests/.tmp/spark-harness-test-z2bSNY/history.db`. Same reference model, High,
32k, 1200s/200 requests, same 38 immutable files and same user/reviewer prompt.
Driver SHA **`c1543ceca2bab1eacd74ca37c8628b022315427bee41ba2842f1f829e88f9ad9`**.
`.observer.json` records known owned PIDs; refresh with app metrics once sampled.
No manual Continue, restart, source/prompt/runtime mutation or model changes.

Automatic approval initially rejected the external review as possible private
source transmission. Read-only inspection established an isolated synthetic
order-engine fixture, 7/7 protected inputs matching its original generator,
fresh profile/history and default bots; no Relay source or personal chat/memory
copied. Evidence is `review-payload-provenance-20261106.json`. The same action
was then approved with that evidence and started; no bypass or secret logging.
No outstanding user approval request. Await actual diagnostic and cleanup.

**22:51 UTC — exact-path candidate full validation PASS; building:**
Types/checkJs/lint pass; full suite **3291 pass, zero fail, seven skipped
(3298 total), 338.594s**. Build pipeline PID **60236** continues, status
`tests/.tmp/review-paths-build-20261106.json`. Source frozen since validation
started. No live test currently active. Prepared review diagnostic must pass
before `.release/run-review-closure-reference-v2-20261106.ps1` can start the
next long trial; the credential host explicitly enforces that gate.
The new review diagnostic also checks exact source-line exposure for the
reviewer (matching recorded file hashes), not just filenames. No change to
its user prompt, reviewer assignment or immutable workspace.

**22:44 UTC — review diagnostic CLOSED/FAILED; exact-path repair validating:**
`review-working-notes-reference-20261106-run1.jsonl` ended **needs_review**,
owner **727.429s**, reviewer **625.869s**, **65 model rounds /45 compactions**.
The reviewer saved 12 cumulative notes, completed its plan and returned substantive
findings; exact notes survived actual full and brief context checkpoints. All
**38/38 files unchanged**, all **26 requested paths read**. This establishes
notes retention, not successful end-to-end closure or semantic approval.

Concrete new defect: the owner saved `src/*.mjs` as one literal finalReviews
file. Validation accepted it, then the mandatory review gate tried to stat the
literal wildcard. The source correction said zero unread files/next=null and
encouraged further inspection. Sage returned no confirmed SPEC mismatch with
specific ambiguity caveats; the owner relayed those but could not remove the
frozen invalid obligation. Automatic artifact verification also attempted the
literal glob despite the read-only request. Preserve the failed trial and its
`.summary.json`, archived SQLite/workspace/logs and cleanup evidence. An active
UI reload passed with no page errors; terminal UI assertions were not reached.
No dedicated Spectre log was archived by this narrow diagnostic. All seven
owned PIDs exited; Qwen /health remained ok at **22:40:05 UTC**. No forced kill.

New changes reject `*`/`?` in final-review paths before saving/extending a
contract, with list_files guidance; concrete future paths and `[slug]` filenames
stay valid. Missing-path errors include the exact failure. Zero source gaps
now request a precise blocker, never a null next read. General instructions
scope executable contracts/checks to artifact tasks; read-only research/review
uses plan/notes and findings. Existing contracts and acceptance gates are not
removed or relaxed. New atomic rejection and missing-path checks pass; targeted
suite was 47/48 with a headroom failure, then prompt condensation made all five
head-memory checks pass. Prior wording assertion failure also retained/fixed.

Full validation/build pipeline **PID 60236**, scripts
`.release/validate-build-review-paths-20261106.ps1`; states
`review-paths-validation-20261106.json` / `review-paths-build-20261106.json`.
Do not edit runtime during validation/build or the subsequent frozen diagnostic.
Prepared (not started): `.release/run-review-review-paths-20261106.ps1`, same
immutable source and user/worker prompt, new runtime. Driver
`.release/live-review-paths-20261106.mjs` additionally rejects any commands,
automatic artifact verification or mutations during this read-only task.
No new long trial, installer, merge or release authorization inferred from a
short diagnostic. First finish the diagnostic, then decide from actual evidence.

**22:27 UTC — working-notes candidate validated; real review diagnostic RUNNING:**
Full checks **3290 pass, zero fail, seven skipped (3297 total), 345.494s**;
types/checkJs/lint pass. Frozen production **`Rwh74JV9JsMl3NaabQ27i`**,
`.release/relay-working-notes-20261106`, `.next-working-notes-20261106`,
**542/542 runtime inputs match checkout**. Validation/build runner 79216 ended.
Source notes implementation is frozen; do not edit it during this diagnostic.

Live prefix **`tests/.tmp/review-working-notes-reference-20261106-run1.jsonl`**,
runner **51220**, credential host **35200**, driver **13552**, root
**`mw5joj9iyzgx4r`**. DB `tests/.tmp/spark-harness-test-L5FLPj/history.db`;
workspace beside it. Host started **22:26:43 UTC**. Real NVIDIA reference model
`azure/openai/gpt-6.1-sol`, High/32k,1200s/200 shared requests. The same Sage
assignment is submitted through ordinary delegation over the previous output;
all 38 workspace files are immutable. No instruction about notes in the user
prompt. Driver SHA256
`e563d941a3bffe9d08f95a2d5afb62ced96a0fce7269ec2c4aa12cefae69c42f`.
Read status with `.release/review-notes-status-20261106.mjs PREFIX`; inspect
actual notes/compaction, terminal findings, saved plan, source preservation,
UI state and owned-process cleanup. Do not Continue, modify or restart this
trial. Its 25-minute runner watchdog is not permission to kill installed Relay
or local Qwen. A diagnostic pass is not a long implementation/release pass.

**22:19 UTC — 95-minute trial CLOSED, output PASS / completion FAIL; review notes validating:**
`coding-temporary-output-reference-audit-v2-20261106-run1.jsonl`, frozen
`0QRJgrzznvBvm_YN49MRE`, owner `mw5fmcwzk41iwq`, ended **needs_review** after
**5711.448s (95m11.448s)**. Public **267/267**, independent audit-v2 **53/53**,
protected inputs **7/7 unchanged**. Nine runs (owner, seven implementation
workers, one consultant): **721 model rounds /639 compactions**. No manual
Continue/restart, human code repair or trial mutation. The temporary-output
defect did not recur. This is NOT successful end-to-end completion.

Owner had fresh passing **32/32 verification checks** and recorded complete
source exposure. It requested an additional whole-project Sage review. Sage
read all 26 requested paths (23 source modules plus SPEC/README/example), but
after compaction could not recover substantive conclusions for the whole
review. It returned scoped findings without identifying a concrete defect,
then the owner repeatedly recalled the same review/verification receipts.
Both ended on the bounded repeated-inspection guard. The saved owner plan
also retained two unfinished steps. Keep these limitations; do not relabel
the run completed because its output independently passes.

Health: **381 UI probes, 6–83ms**, both active reloads passed (2197/1203ms),
composer enabled at terminal, no recorded UI page/HTTP errors, independent
Spectre **zero unresponsive episodes**, max sample gap **16253ms**. Remote GPU
and wire context were not measured. All seven owned PIDs were gone and local
Qwen remained healthy at **22:10:06 UTC**; no process was forcibly terminated.
Artifacts: `.summary.json`, `.health.json`, `.liveness-diagnostic.json`,
`.final-decisions.json`, `.final-recall-diagnostic.json`, SQLite, workspace,
`.cleanup-verified.json`. The diagnostic backup that recomputes source review
after cleanup points at the deleted live workspace: its new missing-output
projection is NOT a trial defect; use saved checkpoint evidence for that time.

Narrow new change: `update_plan` accepts bounded cumulative `notes` (3000
characters). The existing task/conversation-scoped tool journal stores them;
both full and brief compaction checkpoints retain the exact notes as attributed
historical claims, never verification/permissions. Omission keeps existing
notes, explicit empty text clears, replacement supersedes. No new table,
completion state, automatic approval or relaxed guard. Cosmetic notes rewrites
do not count as new measured progress. Worker guidance now calls for saving
conclusions and next coverage after each coherent review/implementation batch.

**16/16 targeted context/head-memory checks pass**. The actual brief compaction
test retains notes after the original tool message is omitted and proves that
notes cannot satisfy missing independent review. Scoping/replacement/clear and
16k response headroom covered. Two earlier test runs exposed schema-empty and
fixture-lifecycle errors, plus prompt growth; logs retained and corrected,
expectations unchanged. Full validation/build runs under **79216**, states
`working-notes-validation-20261106.json` and `working-notes-build-20261106.json`.
Planned frozen stage `.release/relay-working-notes-20261106`.

Prepared, NOT started: real reference-model read-only review of the immutable
archived output, `.release/run-review-working-notes-20261106.ps1`, driver
`.release/live-review-notes-20261106.mjs`. It uses the same Sage assignment,
model/High/32k; 20-minute/200 shared request diagnostic. Its user prompt does
not instruct saving notes; that must come from the runtime. It must actually
delegate, compact, retain incremental notes, finish, preserve all source bytes
and close its own app. This is not another implementation or long-loop trial.
Follow that diagnostic through completion before deciding the next long test.
No merge/main, installer, publication or readiness claim.

**20:34 UTC — validated repair, real local PASS, one new long trial RUNNING:**
Production build **`0QRJgrzznvBvm_YN49MRE`**, **542/542 runtime inputs match
checkout**, frozen `.release/relay-temporary-output-20261106`, build directory
`.next-temporary-output-20261106`. Consolidated validation: **3288 pass, zero
fail, seven skipped (3295 total), 333.941s**; types/checkJs/lint pass. The
previous full validation failure is retained; the shorter schema fixed its
16k response-headroom regression without changing input/test expectations.

Real local **Qwen3.8-27B-UD-Q4_K_M High /32k** diagnostic
`temporary-output-local-20261106-run1.jsonl` **completed in 91.391s**, driver
exit 0, **12 rounds /14 calls /0 compactions**. It exercised actual invalid
verification and command output lists, both rejected before effects. Corrected
command ran **once**, created the two required outputs and removed its helper.
Registry retained the helper's temporary role; actual acceptance **3/3**, all
three supplied files preserved, saved plan completed, UI reload/navigation and
composer/Stop state passed. Two earlier model contract-schema errors were
corrected autonomously and remain in the archive. This was a **directed short
regression**, not a long-loop or compaction result. All six owned processes
exited, loaded Qwen health OK at 20:33:23 UTC. SQLite/workspace/wire logs retained.

Current long trial: **`coding-temporary-output-reference-audit-v2-20261106-run1.jsonl`**,
owner **`mw5fmcwzk41iwq`**, runner **77640**, host **90848**, driver **55936**.
Live DB `tests/.tmp/spark-harness-test-cDLSDU/history.db`, workspace beside it;
isolated app **18736**, GPU **29140**, Utility **85168**, Tab **26492**. These
owned PIDs and paths are also in the trial's `.observer.json`.
Started host **20:33:24 UTC**, actual owner starts in archived DB. Same original
21-module prompt/fixture, seven protected files, driver and audit-v2; baseline
**11/267 public, 10/53 independent**. Reference model
`azure/openai/gpt-6.1-sol` via NVIDIA; High,32k,7200s,1000 shared requests.
No artificial waits or remote GPU/wire measurement. **Do not modify runtime,
prompt, tests or model, Continue/restart this run, or start a competing test.**
Monitor runner/monitor JSON and events, follow through archived checks and
owned-process cleanup. Record real elapsed time and terminal coordinator
status, not just passing output checks. No merge, installer, publication or
release-readiness claim while this gate remains open.

**20:16 UTC current checkpoint — long trial CLOSED; narrow repair validating:**
`coding-closure-reference-audit-v2-20261106-run1.jsonl`, owner
`mw5adm9cjxc8a6`, ended **budget_exhausted**, not completed. Actual owner
duration **7166.801s (119m26.801s)**; host including startup/cleanup **7204.439s**.
Both output suites passed: **267/267 public and 53/53 independent audit-v2**;
**7/7 protected files unchanged**. Owner plus eleven workers: **835 model
rounds / 731 compactions**. No manual Continue, restart, runtime change or
human repair of the trial. One worker ended on provider HTTP 500; the parent
continued with its saved files. Several workers ended on repeated inspection
or partial verification: this is not an efficient or successful end-to-end run.

Confirmed artifact defect: worker 6 wrote `batch5-refresh.tmp.mjs` with
`purpose=temporary`, then included it in `run_command.outputs` while executing
and deleting it. Admission silently promoted it to a required deliverable.
Later verification repeatedly demanded the deleted helper. Exact calls and
registry evidence: `tests/.tmp/coding-closure-helper-provenance-20261106.json`.
The last worker restored it as a substantive runner and returned completed,
but the owner reached closing time before its own source review and fresh
verification. Its final answer accurately reported that limitation. All output
checks passing therefore does NOT prove coordinator completion.

Process health: **477 UI probes, 5–79ms**, two active reloads passed (including
20-minute reload, 2196ms), final composer enabled, **zero independent Spectre
unresponsive episodes**, max sampling gap 17228ms, no recorded page/HTTP UI
errors. Remote GPU and wire context were not measured. SQLite/workspace,
`.summary.json`, `.health.json`, `.liveness-diagnostic.json` and
`.final-decisions.json` are archived beside the trial. At **20:09:54 UTC**, all
seven owned processes were gone; loaded local Qwen remained healthy. Installed
configuration hashes were unchanged. Do not restart or rewrite this trial.

New checkout change: output declarations cannot silently change a temporary
helper's role. The complete list is checked before execution, registration,
scope acknowledgement or reconciliation; a rejected list can be corrected and
retried. Intentional promotion remains explicit `write_file purpose=deliverable`
with the current hash. Real outputs, missing declared outputs and contract
checks retain their obligations. No migration deletes historical obligations.
**22/22 targeted tests pass** (including actual command execution, worker
handback, resumed attempts, case-insensitive Windows identity and MCP
preflight). First full validation retained one failure: desktop 16k context
left 383 response tokens against its 384 minimum (3287 passed, one failed,
seven skipped). The output schema description is now shorter, with the same
role rule; no input or test was weakened. All **27 combined artifact/head-memory
tests pass**. Second full validation/build is running under **82488**, state
`tests/.tmp/temporary-output-final2-validation-20261106.json`; types/checkJs/lint
already pass. Build state will be `temporary-output-build2-20261106.json`.
Frozen stage will be `.release/relay-temporary-output-20261106`. The prepared
real local diagnostic is `.release/run-temporary-output-live-20261106.ps1`;
it has NOT started yet and must use the validated production candidate.

No merge, installer, publication or release-readiness claim. Earlier entries
below are historical checkpoints superseded by the result above.

**18:06 UTC focused PASS; one long trial now running:**
`closure-repairs-local-20261106-run1.jsonl` finished with driver exit 0:
Qwen3.8-27B-UD-Q4_K_M, **209.239s**, **completed**, **14 model rounds,
31 tool calls, six compactions**, no manual Continue/restart. The intentional
invalid declaration was rejected once, the corrected declaration passed both
real checks, all ten input files stayed byte-identical, and no substitute output
was created. All eight historical files were read and their actual timestamp
range appeared in the final answer. The model explicitly completed its plan.
Five captured model requests retained verification after its original tool
receipt was omitted; compacted wire context also retained the plan. One output
cutoff was recovered; no context retries. UI reload/navigation and enabled
composer/absent Stop passed (DOM/runtime checks, no screenshot). SQLite,
workspace, wire requests and logs are archived; all six owned PIDs were gone,
local model health OK. This is a **3m29s directed diagnostic**, not a long test.

The **new** long trial is `coding-closure-reference-audit-v2-20261106-run1.jsonl`.
It uses frozen **Uk-GCu4b7QpKQRfo9IdMw**, the same original 21-module fixture,
prompt, seven protected inputs, driver and audit-v2 as the failed reference.
Baseline **11/267 public, 10/53 independent**. Reference model
`azure/openai/gpt-6.1-sol` through the configured NVIDIA endpoint; 32k, High,
7200s and 1000 shared requests. No artificial wait or remote GPU/wire claim.
Runner **59680**, host **70356**, driver **59708**. Monitor `.monitor.json`,
runner `.runner.json`, and actual JSONL/isolated DB. Do not edit the runtime,
workload, prompt, protected tests or model, send Continue, or restart a failed
trial. Follow it through final artifacts/health checks/cleanup. No merge,
installer, publication or readiness claim before its measured result.

**18:02 UTC real diagnostic running:** Final consolidated validation passes:
**3286 passed, zero failed, seven skipped (3293 total)**, 327.809s; types,
checkJs and lint pass. Production build **`Uk-GCu4b7QpKQRfo9IdMw`** passes;
**542/542 runtime inputs match checkout**. Source frozen in
`.release/relay-closure-plan-20261106`, build `.next-closure-plan-20261106`.
The one live focused local Qwen diagnostic has started, prefix
`closure-repairs-local-20261106-run1.jsonl`, run **mw5a7ay9cntnzb**.
Runner **83044**, driver **69476**, isolated app **82884** (GPU 83116,
Utility 56036, Tab 72040). Model Qwen3.8-27B-UD-Q4_K_M, high thinking,
32k context, 600s/100 requests. Do not change/restart/continue this trial.
Driver SHA256 `8714efd0957937746c9b3b6074e4bf909c67d293d855f3ee905bf0581784d848`.
Its intentionally invalid output declaration, real acceptance checks, historical
telemetry reads, actual wire-compaction evidence and explicit plan closure must
all pass. This short diagnostic is not hour-long completion evidence. Long
comparison remains gated and has not started. Installed app/model remain intact.

**17:54 UTC validation continuation:** The compact-plan change passes the 16k
boundary cases. Full validation then exposed three tests coupled to the exact
recall framing (`history_recall query` and `work summary and message index`);
one selected its recall branch using that phrase. Restored those explicit tool
instructions, keeping the shorter completed-plan representation. All **69/69**
context/prefix/recall regressions pass, with their existing assertions unchanged.
`closure-plan-compact2-targeted-20261106.log` records this. Full validation and
build now run sequentially under **85580**, using `closure-plan-final3-*` and
`closure-plan-build3-*`. Earlier failed validation/build status files remain.
No live diagnostic has started. Long-trial launcher is prepared with a gate on
the focused diagnostic; it uses the exact prior driver/prompt/workload/audit-v2,
the new frozen runtime, and a new `coding-closure-reference-audit-v2-20261106-run1`
evidence prefix. It must not run until the local focused diagnostic passes.

**Consolidated validation follow-up (supersedes the pending builder below):**
The first plan-inclusive full suite retained four failures in the unchanged 16k
prefix-stability boundary tests: retries left 274–354 response tokens, below
their 400-token minimum. No model trial was launched from this candidate.
Completed plans now retain their receipt ID and completed/total counts in brief
context; open plans retain their step labels and exact statuses. Recall framing
is shorter. No assertion, context window or completion rule was weakened.
All **39/39 prefix-stability and closure-context checks pass** after this compact
representation. Logs: `closure-plan-final-tests-20261106.log` (failure retained),
`closure-plan-compact-targeted-20261106.log` (pass).
Full revalidation/build runs sequentially under PID **73536**:
`closure-plan-final2-validation-20261106.json`, then
`closure-plan-build2-20261106.json`. The earlier builder failed before building
on a status-file sharing race; its diagnostic remains. Neither is a model trial.

**17:36 UTC terminal result and consolidated repair (supersedes live instructions):**
The reference trial is closed and archived. Owner `mw561qeojafffy` ran from
16:05:34.320 to 17:29:30.798 UTC: **5036.478 seconds / 83m56.478s** of actual
work, **needs_review**. Both **267/267 public cases** and **53/53 audit-v2 groups**
pass; all **7/7 protected files** match. All 21 original modules changed, with
README, progress and runnable example produced. There was no Continue/restart.
Owner plus nine workers used **550 rounds and 455 compactions**, below the
1000-request allowance. The terminal blocker was **three unfinished saved plan
steps**, not the request limit or failed code tests. Earlier inspection loops
and the bogus `_core.mjs` output declaration remain recorded failures.

UI: 329 probes, 6–186ms; active reload at 20 minutes 309ms; terminal composer
enabled. Spectre: zero recorded unresponsive episodes, terminal reconciliation
7197ms. There were **40 request preparations over 5 seconds** and eight sample
gaps over 20s (max 21474ms); do not claim uniformly low latency. Late measurements
overlap checkout validation/build activity. No GPU or model wire capture for
this remote trial. Installed configuration hashes unchanged. All seven owned
runner/app PIDs were gone at 17:31:24 UTC; loaded local model health remained OK.
Evidence is under `coding-read-version-reference-audit-v2-20261106-run1.jsonl`
with `.summary.json`, `.health.json`, `.liveness-diagnostic.json`,
`.final-decisions.json`, `.cleanup-verified.json`, database/workspace/log archives.
This is a failed end-to-end run with passing artifact correctness, not a release gate pass.

The exact saved final brief checkpoint omitted both verification and the task
plan. `reference-v2-final-plan-checkpoint-20261106.json` records the real pending
steps and before/after projection. In addition to the two fixes below, the
checkout now shares **`recordedTaskPlan` in existing taskCoordinator.ts** between
context recovery and the unchanged completion rule. Both full/brief required
evidence retain the bounded plan and its receipt ID. Plans are not auto-completed;
new tasks cannot inherit another task's plan. Reproduction failed before repair
(`closure-plan-before-20261106.log`); **77/77 targeted checks pass** afterward.

The two-fix candidate `yhA0_FVH-tbCSpYLhj0uT` passed 3285/0/7 full validation and
build, but is superseded before live testing by this consolidated plan fix.
Full validation PID **87652**, builder **18804**, states
`closure-plan-final-validation-20261106.json` / `closure-plan-build-20261106.json`.
New stage `.release/relay-closure-plan-20261106`, build `.next-closure-plan-20261106`.
Types/checkJs passed; lint/full tests/build were pending at this checkpoint.

Next: once validation/build pass, run the prepared
`.release/run-closure-live-20261106.ps1` **once**. It checks the previous trial's
finished monitor and uses the new stage. Prefix
`tests/.tmp/closure-repairs-local-20261106-run1.jsonl`; driver now also requires
the real model to update/finish its plan and checks the actual compacted request
for both verification and plan. Not launched yet. Continue in this task through
the actual outcome; no automation, publication, merge or installed-profile edit.

**17:23 UTC follow-up (supersedes the older live checkpoints below):** the same
frozen reference trial is still running after 77 minutes. Public project checks
have reached **267/267** and `verify_task` has passed **35/35**, but the owner has
not closed yet. Eight workers have returned; the last two completed normally.
Do not start another model trial, send Continue, change its frozen stage, or
claim end-to-end completion. Live DB/PIDs/prefix below remain current.

Two concrete checkout fixes were reproduced while that frozen app continued:

- The owner invented `src/_core.mjs` in a `verify_task.outputs` list. Verification
  registered that absent path permanently, then the model created an unnecessary
  compatibility facade to satisfy it. `declaredArtifactPaths` now accepts an
  `existingFiles` option used only by verification, validating the entire list
  before registry reconciliation/acknowledgement. Command admission still allows
  future files; missing promised command outputs and deleted actual artifacts
  still fail. No acceptance criteria are removed.
- Actual SQLite checkpoint replay proved that the brief context omitted the
  latest own verification for workers and owners without final reviewers, even
  when it recorded 35/35 passed. The brief projection now retains the existing
  `recordedRunEvidence.latestOwnVerification`, including failures and later
  mutation/contract-change flags. This reuses the existing evidence model and
  does not bypass the fresh completion fence. On the same retained snapshot,
  all five runs with a verification now retain its exact message ID; previously
  none did. A passing record adds 201 characters, not its full tool output.

Evidence: `tests/.tmp/verification-output-before-20261106.log` (2 reproduced
failures), `verification-checkpoint-before-20261106.log` (1 reproduced failure),
`closure-repairs-targeted-20261106.log` (**63/63 passed**), and
`reference-v2-closure-checkpoint{,-after}-20261106.json` (actual-run snapshots).
Full validation PID **88888** is running under
`closure-repairs-final-validation-20261106.json`; types/checkJs/lint passed.
These checkout changes are **not included in the ongoing T7lsoy... trial**.

Builder PID 84084 failed before building because it raced the initial validation
status-file write. Retain `closure-repairs-build-20261106.json`; this is only a
launcher diagnostic. Start a fresh builder after full validation passes, with
a new status/log prefix. Candidate target `.release/relay-closure-repairs-20261106`,
build directory `.next-closure-repairs-20261106`, freeze helper
`.release/freeze-closure-repairs-20261106.mjs`.

Prepared but **not launched**: `.release/live-closure-repairs-20261106.mjs`.
It uses real local Qwen in an isolated production app, deliberately rejects one
misspelled output, corrects the list without creating a workaround file, then
reads historical telemetry to exercise compaction. It checks actual wire input
for retained verification after the original receipt is omitted. All supplied
files remain hash-protected. DOM/navigation checks run; no screenshot or
hour-long completion claim. Wait for the current reference trial's terminal
archive/cleanup and the new build before starting it. Concurrent checkout
validation began 17:17 UTC; late reference latency observations are not an
isolated performance benchmark.

**16:08 UTC current checkpoint (supersedes pending instructions below):** full
validation passed: types, checkJs, lint and **3282 passed / 0 failed / 7 skipped**
in 348.161 seconds. Build/bundle passed; candidate
`.release/relay-read-version-20261106`, build **`T7lsoyBEZN3SuMpwASOSK`**, has
**542 matching runtime inputs, zero mismatches**. Evidence:
`tests/.tmp/read-version-final2-validation-20261106.json`,
`read-version-build2-20261106.json`, `read-version-runtime-equivalence-20261106.json`.

Two directed real local-Qwen diagnostics completed their actual model tasks in
**26.364s / 42.033s**, each with seven rounds, one `last_read` edit, real
PowerShell UTF-8 output, exact Czech/Japanese bytes, a subsequent successful
file read, passing `verify_task`, and unchanged acceptance input. No compaction,
retry or output cutoff occurred. The **complete diagnostic runners failed**
after those checks: run1 hit a bot-picker hydration race; run2 passed navigation
and composer/stop-state checks but timed out taking an optional screenshot.
Preserve both failures; do not describe these as fully passing UI tests. Their
archives and independently read `.summary.json` reports use prefixes
`tests/.tmp/tool-ergonomics-local-20261106-run{1,2}.jsonl`. Drivers are preserved
as `.release/live-read-version-20261106-run{1,2}.mjs`.

**One broader reference trial is now running; do not launch a duplicate.**
Runner `.release/run-read-version-reference-v2-20261106.ps1`, PID **79908**;
credential host **88940**, driver **71372**, isolated app **62576**. Evidence
prefix `tests/.tmp/coding-read-version-reference-audit-v2-20261106-run1.jsonl`;
read `.runner.json`, `.monitor.json` and recent JSONL samples. Owner
**`mw561qeojafffy`** started **16:05:34.320 UTC**. Uses the above frozen candidate,
configured NVIDIA `azure/openai/gpt-6.1-sol`, 32k context, High requested,
7200-second task deadline / 1000 shared requests. Original prompt, 21-module
fixture, public suite and seven protected files are unchanged. The separately
versioned external audit is **v2, baseline 10/53**, public baseline 11/267.
This is an integrated repair candidate and evaluator-version change, not a
single-variable model comparison. No wire capture or GPU measurement is made
for this remote trial. Do not infer internal reasoning equality from High.

The broad trial was gated on the actual archived tool/file assertions above,
not by relabelling the failed screenshot automation as a pass. Monitor to its
own outcome; preserve the archive and all failures. Do not change its runtime,
prompt, workload or model, send Continue, restart a failed run, merge main or
publish installers. Never terminate installed Relay or the loaded model.

Live DB: `tests/.tmp/spark-harness-test-7lyEOy/history.db`. At **16:26 UTC** the
owner had automatically assigned a third batch after two worker handbacks
stopped on repeated inspections (70 rounds/49 compactions and 28/19). Latest
actual public result was **136/267**; this is progress, not completion. Active
UI reload at 20 minutes passed in **309ms**. Do not change the ongoing trial.

Read-only context diagnostic `.release/coding-context-cost-20261106.mjs`
compares `run.round.estTokens` with the provider's recorded `promptTokens`.
The first reference worker's median estimate/provider ratio is **1.433**;
its median actual input is **16202/32768 tokens**, yet 49/70 rounds compacted.
The older local-Qwen trial also had higher estimates (worker medians roughly
1.27–1.32 times provider counts). These are concrete pressure measurements,
not proof of a single cause or a safe universal tokenizer multiplier. Reports:
current `.live-context-cost.json` and older trial `.context-cost.json`.
Do not simply lower every provider's estimate or alter this frozen trial.

**15:52 UTC validation follow-up:** the first full pass found one real budget
regression: the expanded tool descriptions left only 327 answer tokens in the
existing 16k-context regression (minimum 384). Descriptions were shortened;
the original unchanged context tests now pass 5/5. The failed full-suite log
is retained (3281 passed, 1 failed, 7 skipped). Full checks are rerunning under
`read-version-final2-validation-20261106.json`, PID **82684**; builder PID
**70736** waits for success, state `read-version-build2-20261106.json`. No
candidate stage was built from the failed validation.

The external audit has a separately labelled v2 runner:
`.release/overnight-order-audit-v2-20261106.mjs`. It retains v1 results and hashes
in its output, replaces only the two explained boundary assertions, and checks
that unsafe public refunds are still rejected. On the unchanged older reference
archive v2 is **53/53**; on the original broken fixture it is **10/53** (v1
11/53). This baseline difference is intentional: a not-implemented stub can no
longer pass the changed group solely by throwing. V1 files and all seven task
inputs are untouched. This is post-run re-evaluation, never a new completed run.

Next focused live driver: `.release/live-read-version-20261106.mjs`; use the
successful frozen `relay-read-version-20261106` stage and its matching
`.next-read-version-20261106` build. It explicitly requests the new read-version
alias and default PowerShell UTF-8 output, checks real file bytes/tool receipts,
opens the chat after completion, retains screenshot/DB/workspace, and cleans
only its own isolated app. It is a directed short tool test, not general coding
quality, multi-agent accuracy or an hour-long completion result.

**Audit correction, 15:47 UTC:** two original held-out failures of the older
remote reference cannot be used as established code defects. The refund input
omitted lifecycle `id`/`createdAt`; the same exact refund passes for valid orders
in all three allowed states. The returns audit required rejection of
`netCents=MAX_SAFE_INTEGER, taxCents=1, qty=3, requested=1`, although SPEC limits
public values to safe integers and explicitly permits exact wide intermediates.
The recorded implementation computes the safe proportional result exactly;
duplicate SKUs, combined over-returns and unsafe public refunds are rejected.
Eight focused real-code assertions pass. Original audit, workload, code and
51/53 report are unchanged; diagnostic is
`coding-small-companions-reference-extended-high-20261106-run1.jsonl.audit-boundary-diagnostic.json`.
Correct/version the external audit before using those two conditions as a future
release gate. This does not fix the reference run's `needs_review` closure, or
the current Qwen trial's 138 public failures. Do not reinterpret either run as
completed. The original failure descriptions below are historical.

**15:43 UTC: companion-recovery Qwen trial CLOSED, incomplete.** Owner
`mw52ymhuimc3rp` ran from 14:39:10.434 to 15:40:25.373 UTC: **3674.939s
(61m14.939s)** of actual work. It ended `needs_review` after repeated inspection.
**129/267 public cases, 34/53 independent groups, 7/7 protected inputs unchanged.**
Only 9/21 original modules changed; README/progress were not created. Five
workers and the owner made **356 completed model rounds / 302 compactions**.
This is a measured hour-long trial, not an hour-long successful completion.

UI: **245 probes, 5–79ms**; reloads 2238ms initially and 2258ms at 20 minutes;
composer enabled after termination. Independent Spectre: **zero unresponsive
episodes**, zero request preparations over 5s, terminal state matched in
3105ms. One `/api/workspace` 400 is retained: the generated UTF-16 diagnostic
file was rejected as binary. GPU: **367 samples, 26269–26840 MiB, maximum one
active slot**. All seven recorded owned PIDs exited; loaded model health is
`ok`. This trial used an isolated profile; no installed-profile hash snapshot
was taken, so do not claim a measured installed-config comparison.

Companion recovery: 388 restorations (382 omitted, 6 packed/on-demand), and
the conservative archive diagnostic finds **zero** instances of the previous
false-visible-body bug (23 in the older reference). Full SPEC, once completely
read, stayed exact in owner 39/39 and four workers 37/37, 180/180, 34/34 and
25/25 requests. The fourth worker never received a complete SPEC body; do not
count it as a full-retention success. High was requested, but actual wire
requests were **124 thinking-on / 232 thinking-off** after adaptive cutoffs;
do not describe the entire trial as uninterrupted High thinking.

Evidence prefix remains `tests/.tmp/coding-companion-recovery-extended-high-20261106-run1.jsonl`:
archive SQLite/workspace, `.summary.json`, `.health.json`, `.spec-audit.json`,
`.context-diagnostic.json`, `.recovery-metrics.json`, `.companion-recovery.json`,
`.command-repeat.json`, `.write-hashes.json`, `.cleanup-verified.json`. No
Continue, restart, workload repair or protected-input edits occurred. Do not
restart this failed trial. Next candidate is the two follow-ups below, with
full validation running as PID **42448**, status in
`tests/.tmp/read-version-final-validation-20261106.json`. Verify those precise
tool repairs live before another broad trial; do not infer they solve all loops.

**Follow-up checkout repairs, 15:38 UTC (NOT in the running frozen trial):**

- Windows PowerShell shell commands now default captured output and
  `Out-File`/redirection to UTF-8. The ongoing trial saved `base-fails.txt`
  with the Windows PowerShell UTF-16LE BOM; two real `read_file` calls refused
  it as binary. Explicit encoding choices and directly launched programs are
  preserved. The new Unicode/redirection reproducer failed before the fix;
  the complete real Windows job suite passed 10/10 after it.
- `write_file` and `edit_file` accept `expected_hash="last_read"`. The host
  resolves the latest successful read of that exact path in the same run,
  conversation and working folder, before any approval wait. The resulting
  full SHA still guards the mutation. No disk-current hash substitution,
  silent correction of explicit bad hashes, or new version database was added.
  This addresses recorded 59/65-character copies and a SPEC hash used for a
  source file. The old full-SHA interface and HTML conflict versioning remain.
- Real filesystem/SQLite/approval tests cover compaction, reopening, path/run
  isolation, stale edits, and reads occurring during approval. Related suites
  passed **96/96, zero skipped**, 12.979s; TypeScript passed. Evidence:
  `tests/.tmp/read-version-regression-20261106.log`,
  `read-version-types-20261106.log`, `windows-text-before-20261106.log`,
  `windows-text-after-20261106.log`. Full validation/build and a new live-model
  trial of these two follow-ups are still pending. No ARM64 device test occurred.

Historical live checkpoint: at 15:36 UTC the frozen Qwen trial had worked for
57 minutes with four returned workers and a fifth active; the latest recorded
checks were 118/125 base and 11/142 extended, not task completion. Live recovery
metrics confirm six packed-body restorations, all six from on-demand archives.
This exercises the identity repair in production but does not establish model
correctness. Do not change/restart this trial or count checkout fixes as tested
by its frozen build. No release, installer, merge or model change.

**Historical launch, 14:38 UTC:** companion-recovery candidate, frozen
build **`B5MFDSl1WvBiWVg_5dkdA`** in `.release/relay-companion-recovery-20261106`.
All 541 runtime inputs matched checkout at freeze. Full validation passed: types/checkJs/
lint and **3270 passed, 0 failed, 7 skipped / 3277**, 336.567s. Build/bundle
passed. Evidence: `companion-recovery-final-validation-20261106.json`,
`companion-recovery-build-20261106.json`, runtime-equivalence report.

Trial prefix `tests/.tmp/coding-companion-recovery-extended-high-20261106-run1.jsonl`.
Runner `.release/run-companion-recovery-high-20261106.ps1`, PID **55100**;
driver **31168**, GPU observer **87308**. Live profile/DB under
`tests/.tmp/spark-harness-test-OAuGEh`. Same real local
`Qwen3.8-27B-UD-Q4_K_M`, 32k context, High requested, original prompt/21-module
fixture/267 tests/53-group audit/protected hashes, 7200s and 1000 shared
requests. Wire capture enabled; unchanged driver SHA
`9d7ed4fb1d279d994d909b082df032011fe1a24b889e2598e9797fc179a4780c`.
No artificial waits. Monitor in this task; do not change the frozen candidate,
prompt, workload or model, send Continue, restart it or start another trial.
On termination inspect archived actual evidence, verify owned-PID cleanup,
and update this handoff and the intake report. Installed Relay/model remain
untouched; no merge, installer or publication.

**Current checkpoint, 14:31 UTC: reference trial CLOSED, incomplete.** The
small-companions run below ended at 14:25:35.347 UTC after **4837.943s
(80m37.943s)** of actual agent work. **267/267 public cases, 51/53 independent
groups, 7/7 protected inputs unchanged**. All 21 original modules changed;
README, progress and an offline example exist. The two independent failures
are exact-amount refunds and duplicate/combined over-return validation. Root
status is `needs_review`: repeated inspection, not a completed task. Retain
both correctness failures and the failed closure; this is not release readiness.

Seven workers ran without manual Continue/restart. Two upstream Azure/LiteLLM
HTTP 500 failures were recovered by the parent dispatching further batches;
three children stopped repeated inspection, two returned partial verification,
and the last child retained two pending plan steps despite passing verification.
Total **523 completed model rounds / 437 compactions** (provider failures may
add attempted requests). UI: 322 probes, 6–159ms; reloads 1179ms and 2250ms,
the latter during active work at 20 minutes. Independent Spectre: **zero
unresponsive episodes**, terminal status matched after 1051ms; three request
preparations exceeded 5s. GPU unmeasured for this remote control. Wrapper
4870.361s. All seven recorded owned PIDs exited; installed configuration hashes
unchanged and local 8080 model healthy. Evidence under the original prefix:
`.summary.json`, `.health.json`, `.spec-audit.json`, `.liveness-diagnostic.json`,
`.final-decisions.json`, `.cleanup-verified.json`; archive and workspace retained.

**Checkout now differs from the frozen trial: companion recovery identity fix.**
On-demand packing leaves the original journal row untouched. `earlierRead`
and `recalledEvidenceRecovery` only recognized inline archive handles, so they
could falsely report an earlier body as still visible. The archived run proves
23 conservative instances (`.companion-recovery.json`); this does not explain
every repeated inspection. `messageObservationHandle` now supplies the same
conversation/message/content identity to packing and recovery. Packed source
is returned exactly; a fresh visible page is deduplicated normally. No progress
threshold, prompt, criteria or test workload changed.

Integrated reproducer failed before the fix; targeted current-source 25 tests,
repeat-read and packed-recall checks pass after it. Full validation subsequently
passed: `tests/.tmp/companion-recovery-final-validation-20261106.json`.
Do not treat the completed reference trial as a test of this follow-up change.
The distinct validated local trial above is now testing this change. No merge,
installer, publication or loaded-model changes.

The following live notes are retained as historical observations of that trial.

**Active real trial, started 13:04:57 UTC:** small-companions reference control,
prefix `tests/.tmp/coding-small-companions-reference-extended-high-20261106-run1.jsonl`,
owner `mw4zlgl8r7ka9o`, frozen build **`bYdpflVaoCAtxd1RJV63X`** in
`.release/relay-small-companions-20261106` (541 runtime inputs match). Same
GPT-6.1-sol provider, unchanged driver/prompt/protected tests/audit and 32k,
7200s/1000-request settings as the failed reference control. Runner PID 23464,
host 26304, driver 87404, app-main 35184. Live DB
`tests/.tmp/spark-harness-test-NPwQAT/history.db`; compact status helper
`.release/small-companions-reference-status-20261106.ps1` switches to the archive
after cleanup. Monitor in this task; do not alter the run, send Continue or
launch another trial concurrently. No installed model/app changes or publication.

**Live update, 13:17 UTC:** the first worker `mw4zn1qu5ve520` failed after
594s with an upstream Azure/LiteLLM HTTP 500. Its edits and ten passing added
regressions remain recorded; the last public suite was 126/267, not complete.
The owner continued without intervention, inspected source, ran `verify_task`
(10/16 contract checks, 1/4 declared requirements covered) and dispatched the
next worker `mw5016lnfp9tse`. This demonstrates recovery to further work in this
trial, not end-to-end success. Keep the provider failure in the final report.

**Live update, 13:51 UTC:** owner continues without manual Continue/restart.
Public checks progressed 126 -> 136 -> 215 -> 255 -> **261/267**. The fifth
worker `mw510lnxrub1ba` is still running; final independent audit is pending.
The third worker `mw50g0xozy7xxm` also failed on upstream HTTP 500 (incomplete
Azure response payload); parent retained its edits and assigned the next batch.
Second worker `mw5016lnfp9tse` stopped repeated inspections; fourth worker
`mw50mj7l0zqcug` handed back measured partial verification, with remaining
whole-task checks correctly incomplete. The parent reviewed and continued in
both cases. The active UI reload at 20 minutes took 2250ms. Protected hashes
remain 7/7 in recorded worker checks; final independent preservation check is
still pending. These observations do not establish final completion or a
one-hour/Qwen success. Do not alter the frozen candidate during this trial.

**Current repair: small historical companion packing.** Both preceding real trials
below failed and are closed. Do not blame
Qwen alone: the same frozen workload also stalled with GPT-6.1-sol. The current
repair addresses a measured compaction defect, not the stagnation threshold.
Requirements pages pinned entire parallel tool batches. Companion results below
the 10 KiB ingestion threshold had no archive handle, so selective packing could
never release them. Six such old test pages consumed the reference owner's
context while current handback/history kept being recalled.

`lib/context.ts` now creates durable, conversation-bound archives on demand for
these historical companions. Current exchanges and retained requirement bytes
stay exact; original message/call/result records are unchanged. A reproducing
regression failed before the fix; all 25 current-source tests pass afterwards,
including exact recall, call/result integrity and SQLite reopen. Offline replay
of the actual reference archive on disposable copies improves the owner's reply
room from **2,056 to 7,444 tokens**, with identical requirement pages; worker room
from 7,141 to 8,882. This is measured context behavior, not proof that a model now
finishes. Evidence: `.companion-replay-before.json` / `-after.json`, including the
reconstruction limitation, and `context-small-companions-*-20261106.log`.
Full validation passed: **3270 pass, 0 fail, 7 skipped / 3277 total**,
356.282s, plus types/checkJs/lint. Targeted 25 tests, production build/bundle and
541-input equivalence passed (`small-companions-build-retry-20261106.json`).
The active real trial above is still required before any completion claim.

**Reference control complete, failed:** same frozen hash-input runtime and
original synthetic 21-module workload, `azure/openai/gpt-6.1-sol` via configured
NVIDIA Inference. Prefix `tests/.tmp/coding-reference-extended-high-20261106-run1.jsonl`.
Owner `mw4yiemuq95nv7` ran **492.336s (8m12.336s)**; one worker ran 294.120s.
Both stopped for repeated inspection. **20/267 public, 26/53 independent**;
**7/7 protected files unchanged**. Five foundation modules and a validation
helper were written, plus partial progress.md and a regression; README absent.
The parent repeatedly recalled contract/run/handback instead of reading current
source or assigning the next batch. **59 requests, 46 compactions**. No output
cutoffs in the reference worker; recorded reasoning-token usage is zero despite
High requested (do not infer identical internal reasoning to Qwen).

34 UI probes 9–69ms, initial reload 2297ms, final composer enabled and terminal
Spectre status matched. **0 unresponsive episodes**, one preparation above 5s,
largest sample gap 17375ms. GPU was not measured for this remote control.
Wrapper 537.090s. Recorded launcher/host/driver/app-main PIDs exited; 8080 remains
healthy; installed configuration hashes unchanged. No personal chats/memory
were loaded and the selected credential remained in memory.

Same 32k application limit, 7200s/1000 requests, prompt/protected files/audit.
Provider capabilities differ; no raw request capture, so no exact wire claim.
Driver SHA256 `3c0e989e2fe5dc159e68823f0f49a47f1945a2b6918cb85cff74579a0f02cacb`;
four substitutions/inverse proof in `coding-reference-driver-diff-20261106.json`.
Keep the failed archive/workspace. No Continue, restart, production model change,
merge, installer or release-readiness claim.

**Latest completed trial: hash-input, incomplete.** Prefix
`tests/.tmp/coding-hash-input-extended-high-20261106-run1.jsonl`, frozen build
`x8_NwwXYhtsq4T5uurfGT` in `.release/relay-hash-input-20261106`; 541 runtime inputs
match. Owner `mw4xslwxqcnop1` ran 12:14:31.665–12:26:48.843 UTC,
**737.178s (12m17.178s)**. One worker, both `needs_review` after stagnation.
**20/267 public, 24/53 independent**, all **7/7 protected inputs unchanged**.
Five assigned foundation modules were edited and their nine public checks pass;
the worker then surveyed unrelated modules repeatedly instead of writing
progress.md and returning its batch. The parent inspected/verified partial work
but repeatedly recalled history instead of dispatching the next batch.

**66 requests, 47 compactions**; actual thinking 14 enabled / 52 disabled after
cutoff recovery. Exact SPEC retained in owner **25/25**, worker **38/38** requests
after first complete read. Parent entered implementation phase with dispatch
still available for ten action-capable requests. Current source was visible
before repeated worker reads; neither this failure nor every prior failure can
be attributed simply to missing SPEC or an exhausted request allowance.

The new hash validation was exercised: a 56-character shipping hash was rejected
explicitly, then a later write succeeded. Seven successful mutations, one rejected
write; the fix improved error truthfulness, not whole-task success. README.md and
progress.md absent. Independent Spectre: **0 unresponsive episodes**, 50 UI probes
9–61ms, initial reload 2351ms, final composer enabled; no 20-minute reload because
the run ended earlier. Largest sample gap 17921ms, no preparation above 5s.
GPU: 77 observations, 26819–27579MiB device-wide, max one active slot, no probe
errors. Wrapper 773.340s. All recorded test PIDs exited; local model healthy.
Evidence: `.summary.json`, `.input-analysis.json`, `.review-phases.json`,
`.context-diagnostic.json`, `.final-decisions.json`, `.tail-context.json`,
`.liveness-diagnostic.json`, `.write-hashes.json`, `.cleanup-verified.json`.
Original trial/database/workspace remain untouched. No Continue or restart.

The separately labelled reference run above reproduced the early batch stall.
It rules out blaming Qwen alone; it does not establish a single cause for every
prior failure or prove comparative model-family reliability.

Pre-trial full validation: **3269 pass, 0 fail, 7 skipped / 3276 total**,
355.482s; types/checkJs/lint passed. One extra targeted HTML-version check then
failed with Windows EPERM on an atomic rename after its existing retry window;
the original failure remains in `hash-input-build-final-20261106.log/json`.
Repeating the targeted 20 tests passed, then build/bundle/equivalence passed.
Successful proof: `hash-input-build-retry-20261106.json`; do not erase or conceal
the preceding file-access failure. This is a new candidate trial, not continuation
of the failed verification-context run below.


**Latest completed trial: verification-context, incomplete.**
Build `yNw6cjz8d9ZD88aR_rkl0`, prefix
`tests/.tmp/coding-verification-context-extended-high-20261106-run1.jsonl`, owner
`mw4w8nujnihjh9`, ran 11:31:01.435–11:55:23.570 UTC, **1462.135s (24m22.135s)**.
Three coding workers ran automatically; all ended `needs_review` after repeated
inspections, and the parent also stopped for stagnation. Actual final checks:
**132/267 public and 37/53 independent**, all **7/7 protected inputs unchanged**.
Nine original modules changed; CSV/CLI and all ten extended modules remain
unfinished; README/progress absent. **121 requests, 91 compactions**. Actual
thinking: 59 enabled / 62 disabled after three output-cutoff recoveries. No
request/time budget was exhausted. This is not a successful hour-long trial.

The repaired boundaries have positive real evidence: exact original SPEC was
retained after first complete read in owner **36/36**, workers **45/45, 13/13,
20/20** requests. Two real verifier receipts remained bounded in the wire;
original full receipts stay archived. Parent reached the implementation phase
and initiated three batches instead of stopping after the first. Independent
Spectre recorded **zero unresponsive episodes** (previous trial: seven).
98 UI probes were 6–61ms, first/20-minute reloads 2346/2247ms; final composer
was enabled, terminal Spectre status matched. Largest sample gap 19438ms;
two request preparations exceeded five seconds, so do not claim zero latency.
GPU: 150 samples, 26172–26976MiB device-wide, maximum one active slot, no probe
errors. Wrapper 1506.816s, failed truthfully. Recorded owned processes exited;
8080/model remained healthy. See `.summary.json`, `.context-diagnostic.json`,
`.review-phases.json`, `.liveness-diagnostic.json` and `.cleanup-verified.json`.

Pre-trial validation: **3267 passed, 0 failed, 7 skipped / 3274 total**,
354.988s; types/checkJs/lint and final context regressions passed. Frozen stage
`.release/relay-verification-context-20261106` matches 541 runtime inputs.
The failed trial, database and workspace are retained unchanged.

**Current repair after that trial:** four of six rejected writes had malformed
63-character hashes. They were incorrectly reported as changed files; repeated
CSV attempts copied the same malformed value. `validateExpectedHash` now rejects
malformed input explicitly before tracked write/HTML fallback, retains exact-hash
conflict checks, and never substitutes a current hash. Two real-filesystem
regressions prove no overwrite, no sibling creation, no held workspace blocker,
and successful correction using the full original hash. This repair is not in the
frozen failed build above. Full validation/build are underway under
`hash-input-final-*` / `hash-input-build-final-20261106.json`; candidate stage will
be `.release/relay-hash-input-20261106`. The new candidate trial is recorded at the top of this handoff.

Do not change the stagnation guard just to keep the timer running, weaken original
checks, restart/Continue the failed trial, modify the model, merge or publish.
The latest user requests completion rather than another patch report; continue
through meaningful live validation, preserving failures and separating model
correctness from harness health. No release readiness is established.

### Previous completed trial and diagnosis

**Previous trial: finished incomplete; not release-ready.**
That failed test must not be continued or restarted. Frozen build
`05gFN1Z0j9KLD1RhhHwlR`, prefix
`tests/.tmp/coding-current-review-extended-high-20261106-run1.jsonl`, owner
`mw4ttuacsud2bk`: **1467.610s (24m27.610s)**, 10:23:30.708–10:47:58.318 UTC.
Owner and worker stopped `needs_review` on repeated inspections. Final external
checks: **129/267 public, 36/53 independent**, all **7/7 protected inputs
unchanged**. Eleven original modules changed; all ten extended modules remain
unchanged, README.md and progress.md absent. 119 requests / 95 compactions;
20 actual requests with thinking, 99 without after two output-cutoff recoveries.
No request/time allowance was exhausted and no second worker was dispatched.

The two review fixes below now have real execution evidence: the owner passed
current-source inspection and automatic `verify_task` recorded **30/38 checks,
2/5 declared requirements covered, failed**. Request 101 entered
`implementation` and 20 action-capable owner requests retained that guidance.
The task nevertheless did not progress. Do not call partial verification success
completion, or infer that a model-quality issue is the only remaining cause.

**Two further concrete findings:** (1) At request 101 the 24,701-character
verification result coincided with loss of the complete SPEC from the wire.
The owner retained exact SPEC in only 12/33 requests after first complete
exposure; it was absent in the last 21. Worker retained it in 83/83. The
checkpoint's phase was correct, but source-retention behavior still failed at
the verification boundary. See `.wire-transition.json`, `.input-analysis.json`,
`.context-diagnostic.json`, `.verification-projection.json` and
`.review-phases.json`. Do not fix this by weakening checks or enlarging budgets.
(2) Short UI probes hid main-process stalls. The separate Spectre log recorded
**seven unresponsive/recovered episodes, 21,093–39,859ms**. Owner preparation
totaled 392,304ms, individual preparation up to 36,100ms. Successful probes
(83, 8–198ms) exclude sample gaps (up to 47,461ms), so this is **not healthy
process evidence**. Reloads 2357/2303ms and enabled final composer did pass;
Spectre correctly observed the failures and final status. GPU: 150 samples,
26981–27286MiB device-wide, max one active slot, no GPU-observer error.

**Post-trial repair, not included in that frozen live build:** source review
now resolves each path spelling once per synchronous inspection and indexes
current artifact identities instead of doing a nested filesystem lookup for
every recorded page. No identity/hash/source cache survives the invocation.
On separate copies of the actual archived database and workspace, the same
gate/verdict took 963–1003ms before and 129–145ms after; realpath calls fell
4307→533, source reads remained 69. Evidence: `.source-review-profile.json`
and `.source-review-profile-after.json`; originals retained. This is measured
actual-evidence processing, not another model trial or proof all UI stalls are
fixed. Post-repair types/lint and full regression passed: **3263 pass, 0 fail,
7 skipped / 3270 total**, 356.236s. Validation:
`tests/.tmp/source-review-cost-validation-20261106.json`, ended 11:01:53 UTC.
The earlier 540-file equivalence applies at freeze time; this later code
change is not in the frozen app. `.release/coding-health.mjs` now includes
independent liveness episodes and sample gaps; the current trial's original
summary is retained alongside `.health-reviewed.json`.

**Next repair/diagnostic:** preserve original working requirements across a
large verification result while retaining explicit failed checks, coverage
gaps and exact recall of the full receipt. Inspect atomic-batch admission:
newer package/acceptance inputs carry unrelated old source companions while
SPEC is evicted. Add a regression using the captured verification boundary,
then profile full request preparation and repeat the original live workload
only on a newly validated, frozen candidate. Do not add another orchestration
controller or suppress stagnation merely to keep the timer running. Also retain
the independently measured malformed write hashes/no-op edits as model/tool
interface failures; no silent hash substitution is authorized by this repair.

Wrapper lasted 1507.967s and failed truthfully. Recorded runner 84596, driver
31352, observer 18460 and app 75320/85188/12488/39416 exited; model 8080 remained
healthy. No installed app/model was terminated. No Continue, new model trial,
merge, publication, installer, ARM64 runtime claim or successful hour-long run.

**Implemented and live-exercised: version-bound owner source exposure.**
The batch-transition live trial below stopped before it reached the new
`implementation` phase. Its final missing reads were SPEC.md and
tests/acceptance.mjs, which the owner had already read whole before dispatch,
at exactly their final hashes. All 30 owner requests after its first SPEC read
still contained the exact SPEC. A handback timestamp invalidated actual current
evidence, not stale content. `codingReviewState`, `earlierRead` and the source
inspection cursor now use the owner's same-run exact pages at the current hash
across handbacks. Current owner pixels also remain valid at their image hash;
worker pixels and metadata alone still do not count. Changed bytes invalidate
evidence; failed tests, missing outputs and final reviewer obligations still
block completion. Five focused regressions passed, including partial pages,
SQLite reopen, false current-hash/stale-content evidence and image changes.
Replaying the actual last trial's recorded reads against its archived bytes on
a separate SQLite copy now returns `implementation`, not missing source reads;
the task still cannot complete. Evidence: the batch-transition prefix's
`.current-review-replay.json`. This is archived-evidence validation, not a new
model trial; originals were retained.
Pre-trial full validation passed: **3263 pass, 0 fail, 7 skipped / 3270 total**, 359.074s,
plus types/checkJs/lint. Build `05gFN1Z0j9KLD1RhhHwlR` passed and matches 540
runtime inputs. Validation/build: `tests/.tmp/current-review-final-validation-20261106.json`
and `tests/.tmp/current-review-build-final-20261106.json`. Frozen stage
`.release/relay-current-review-20261106`; the final `.sqlite` and `.workspace`
archives are beside the evidence prefix above. The temporary live database was
cleaned up. Same Qwen, High profile, 32k context, two-hour deadline and 1000
shared requests. Detailed measured results are in CODING-INTAKE-2026-11-06.md.

**Earlier live trial: missing-output batch transition, incomplete.**
`codingReviewState` now reviews existing artifact bytes independently of absent
whole-task outputs. Missing paths become `implementation` only after current
existing source/images have been inspected. Partial `verify_task` (including
the automatic inspection boundary) can then record real failed criteria and
project checks; the owner is directed to assign the next bounded worker batch.
Missing outputs still prevent completion. Invalid/unreadable files, unsafe paths
and unsettled operations remain blockers. Checkpoints and closing reminders
distinguish this unfinished implementation from source inspection or user approval.
Five focused regressions passed, including a real two-batch tool/check flow with
scripted model replies; this is regression evidence, not a live model result.
Static validation passed. First full pass retained one Windows rename EPERM
(3261 pass, 1 fail, 7 skipped); unchanged isolated file-verification tests passed
7/7. Full recheck passed **3262/3269, 0 failed, 7 skipped**, 337.914 seconds.
Logs: `tests/.tmp/batch-transition-final-validation-20261106.json`,
`tests/.tmp/batch-transition-recheck-validation-20261106.json`, and build
`tests/.tmp/batch-transition-build-recheck-20261106.json`. Intermittent EPERM
is not claimed fixed. Frozen build `ksoLphRMOzkmt1UHMIhQ6` matches 540 inputs.
Frozen stage `.release/relay-batch-transition-20261106`; archived
prefix `tests/.tmp/coding-batch-transition-extended-high-20261106-run1.jsonl`.
Owner `mw4sq1xuzfvtmy`: 09:52:34.386–10:08:03.663 UTC, **929.277s (15m29s)**,
`needs_review`; worker `mw4suoa2dge0ab` also stopped on repeated inspections.
**128/267 public, 33/53 independent**, all 7 protected files unchanged.
11 original modules changed; all 10 extended modules unchanged; no README or
progress file. 85 requests / 62 compactions; 115 reads / 44 recovery reads;
12 writes, six rejected no-op edits, two rejected writes, no verify_task.
Owner phases after handback stayed `read`, never `implementation`: this does
not live-validate the missing-output transition. Owner source checks were
blocked by current but pre-handback SPEC/acceptance reads; exact provenance is
in `.review-inputs.json` and `.review-phases.json`. SPEC complete 30/30 owner,
51/51 worker requests after the first complete exposure. Actual thinking
19 on / 66 off after two output recoveries; not a pure High trial.
58 UI probes 9–182ms, initial reload 2369ms; no 20-minute reload because the
run ended early. Composer enabled; independent Spectre matched terminal status.
Liveness re-audit found **one 31,013ms main-process unresponsive episode** in
the retained Spectre log; short probe latency did not capture it. See this
prefix's `.liveness-diagnostic.json`. Do not call this a healthy-runtime pass.
GPU 96 samples, 26852–27290MiB device-wide, at most one active slot, no probe
errors. Wrapper 967.407s. Recorded runner 86692, driver 35700, observer 81708,
app 12264/87196/55200/86020 exited; only isolated app closed. No task completion,
hour-long success, ARM64 runtime result or release readiness is claimed.

**Earlier live trial: source-budget High finished incomplete.**
Build `Iaod7rJoYn-W_09rb18qq` built/bundled successfully, 540 runtime inputs
matched checkout. Run `mw4qageri0ad47` lasted **2,087.056 seconds (34m47s)**,
08:44:27.411–09:19:14.467 UTC, 6 November. Wrapper duration was 2,127.652
seconds. Terminal status `needs_review`: both workers and owner stopped on
repeated inspections. **218/267 public checks, 44/53 independent groups**;
baseline 11/267 and 11/53. Core public tests passed 125/125; independent
delivery validation still failed, so this does not prove all core behavior.
17/21 modules changed; reconcile, analytics, snapshot and pipeline remain
stubs. Neither progress.md nor README.md exists. All 7 protected files match.
273 shared requests, 237 compactions, 369 successful reads (246 recovery reads),
22 successful writes and 10 edits. No request/time cap was reached.
Exact complete SPEC remained in 26/26 owner, 172/172 first-worker and 71/71
second-worker requests after their first complete read. Two output-cutoff
recoveries switched workers out of thinking: actual requests were 40 thinking
on / 233 off, not a pure High-only run.

Health: 140 UI probes (6–87ms), reloads 2,349/2,186ms, final composer enabled,
independent Spectre available and terminal state matched. GPU 26,955–27,472MiB
device-wide over 211 samples, max one active slot, no observer errors. Recorded
owned runner/driver/observer/app PIDs exited; loaded model 8080 still healthy.
Evidence prefix: `tests/.tmp/coding-source-budget-extended-high-20261106-run1.jsonl`
with archived `.sqlite`, `.workspace`, `.summary.json`, `.input-analysis.json`,
`.context-diagnostic.json`, `.commands.json`, `.write-hashes.json`, checks and
health. Keep the failure; do not Continue/restart it, merge or publish.

**Decision at that earlier checkpoint (implemented above):** fix the existing post-handback review guidance
before another long trial. The actual final owner prompt says source review is
`blocked` because README.md is missing. Distinguish not-yet-produced contract
outputs (unfinished work to delegate) from unread existing artifacts, while
keeping final verification strict. This is misleading guidance, not proof that
dispatch itself was mechanically forbidden or the sole cause of the stall.
Also retain two separate findings: 32 commands/26 spellings followed the first
worker's last code change with the same 174/267 result; four nonempty mutation
hashes were malformed, plus one existing file was sent as a new-file write.
Do not conflate malformed arguments with a concurrent-file conflict or silently
disable hash checks. The token-budget retention change is regression-validated
and this one live run improved check coverage, but request/compaction costs rose
and completion still failed. It is not hour-long success or release readiness.
The two-exchange eviction is now reproduced using a 6KB assignment, 13KB
explicit brief, six small current modules, a 10KB test read and a short failing
command result. On the previous implementation small-0.mjs disappeared; after
removing the arbitrary exchange count it stays exact, together with all six
modules/brief and at least 4,096 output tokens, including SQLite reopen.
The existing token budget/revision/range checks remain; no new cache or retry
state. The earlier oversized-output fixture failure and low-pressure passing
fixture were preparation diagnostics, retained separately.
First full validation: 3,255 passed, five failed, seven skipped (3,267 total).
Build correctly refused the failed candidate. Three failures assumed fixed-count
eviction/packing: output reserve itself passed. The priority/recall fixtures now
apply actual token pressure (21KB competing coordinator input and eight 12KB
implementation sources); the 20-round test checks recent results, original
journal bytes, one compaction and every request's reply reserve, without
requiring exactly two packed reads. All 34 context/reserve/recall tests pass.
Two Windows file/timestamp failures did not reproduce in the isolated 16-test
run; retain the original failures and require the full suite to pass again.
Final validation: types/checkJs/lint passed; 3,260 tests passed, zero failed,
seven skipped (3,267 total; 343.811 seconds). Both unreproduced Windows failures
also passed in this full run. Record: `tests/.tmp/source-budget-final-validation-20261106.json`.
Isolated build: `tests/.tmp/source-budget-build-final3-20261106.json`.
The completed trial used `.release/run-source-budget-high-20261106.ps1` with the same
original fixture/prompt/model/protected checks; no earlier failure was resumed.
Candidate stage `.release/relay-source-budget-20261106`; proof is
`tests/.tmp/source-budget-runtime-equivalence-20261106.json`.

**Previous: contract-intake High trial finished incomplete after 32m 57s.**
Run `mw4o64q2fmuzur` ended `needs_review` after 1,977.030 seconds, with
156 shared model requests, 117 compactions and three worker handbacks. Core
tests passed 125/125, whole-project tests 136/267 and independent audit 39/53.
All seven protected files match original hashes; all eleven core modules changed,
ten extended modules remain original, progress.md exists, README.md is missing.
The owner/first/third worker stopped on repeated inspection; the second worker
returned an honestly incomplete whole-task verification after finishing core.
No request/time cap was reached. Both UI reloads, final UI and independent
Spectre passed. All recorded owned processes exited; the loaded model is idle.
Evidence is archived at `tests/.tmp/coding-contract-intake-extended-high-20261106-run1.jsonl`
with `.sqlite`, `.workspace`, `.summary.json`, `.input-analysis.json` and
`.context-diagnostic.json`. Do not Continue/restart it or claim release readiness.

Diagnosis behind the current candidate: the tested source working-set admission
used a fixed two-exchange cap, even for small current files.
There were 177 recovery reads out of 277 successful reads. Owner exact SPEC
was retained in 28/36 requests after first complete read, first worker 35/35,
second worker 36/36; the third read lines 50–166 (the entire extended section)
and retained those exact lines in 37/37 subsequent requests. Its `truncated`
flag refers to not reading the first 49 lines, not a cut-off extended section.
These are distinct observations, not proof of a single cause. The small-source
eviction now has a before/after regression; the pending live trial must determine
whether token-budget admission improves actual completion. Useful output room,
exact revision/line tracking, immutable criteria and complete tool protocol remain
required.

**Validated candidate and completed trial provenance:**
Final regression suite: 3,259 passed, zero failed, seven skipped (3,266 total,
333.286 seconds); types, checkJs and lint passed. Frozen build
`IC2pMibLWCKWB1byQgYZT` built/bundled successfully, with all 540 runtime inputs
matching the checkout. Proof: `tests/.tmp/contract-intake-runtime-equivalence-20261106.json`.
The unchanged original fixture, prompt, audit and High protocol ran
through `.release/run-contract-intake-high-20261106.ps1`, runner PID 24912,
driver 82284, GPU observer 51960. Runner started 2026-11-06 07:44:42 UTC.
Evidence prefix: `tests/.tmp/coding-contract-intake-extended-high-20261106-run1.jsonl`.
Do not edit its archived runtime/workload, send Continue, restart it, merge or
publish. A passing regression suite is not model completion or release readiness.
Both active UI reloads passed (initial 2,337 ms; twenty-minute reload 2,247 ms). Context
diagnostic `.release/coding-context-diagnostic.mjs` reads existing evidence only;
it records repeated recovery reads and source visibility changes. The live
runtime, original workload, prompt and model have not been changed.

**Previous companion candidate live trial failed at contract intake.**
Run `mw4naom1o2akbc`, build `6dvntSSOe1MbNQvB0W4Pg`, ended `needs_review`
after 203.115 seconds, 15 requests, nine compactions and seven rejected
contracts. No worker/writes; unchanged 11/267 public and 11/53 independent
checks, all seven protected files and all 21 modules preserved. UI/reload,
terminal Spectre and cleanup passed. Evidence prefix:
`tests/.tmp/coding-companions-extended-high-20261106-run2.jsonl` (archived).
This does not evaluate the repair's effect during implementation.

Next code change: coding behavior-contract rejection now offers actual
discovered project check names, without executing tests, guessing mappings or
weakening criteria. Tests cover a real available project and an absent one;
The first full suite caught a 16k output-headroom regression; descriptions were shortened and the complete suite now passes. Validation/build records:
`tests/.tmp/contract-intake-final-validation-20261106.json`,
`tests/.tmp/contract-intake-build-final2-20261106.json`.
Use current `pwsh.exe` for launchers; legacy Windows
PowerShell inherited an incompatible module path and mishandled stderr.

**Completed candidate: selective companion packing and bounded assignments.**
The continuation has identified large unrelated test results pinned with SPEC
inside one atomic read group. The candidate permits those older companions to
be archived independently while preserving exact named inputs, complete tool
protocol and stable SQLite reopen. Owner/dispatch instructions now agree on
one coherent batch and subsequent review/checks. No new retry loop or relaxed
criteria. Full validation passed (3,257 passed, zero failed, seven skipped;
types/checkJs/lint passed). Separate frozen build `6dvntSSOe1MbNQvB0W4Pg`
passed build/bundle; all 540 runtime inputs matched that candidate. Its High trial:
`tests/.tmp/coding-companions-extended-high-20261106-run2.jsonl`, runner
`.release/run-companions-high-20261106-run2.ps1`, PID 61220; driver 42804, GPU observer 84548. Runner started at 07:20:13 UTC. The first launcher failed before inference on legacy PowerShell command loading; its diagnostic is retained. Original fixture, prompt,
public tests, independent audit, model and High setting were unchanged. It is
now finished and archived as described above. Build-wrapper diagnostics are
retained separately. Details and live evidence:
[coding intake report](CODING-INTAKE-2026-11-06.md#follow-up-candidate-companion-packing-and-bounded-assignments).
Do not treat the passing targeted regression as model completion or readiness.
The earlier Low/High failures below are also retained for comparison.

**Intake candidate: regression-green; extended Low and High trials failed.**
[Changes and live comparison](CODING-INTAKE-2026-11-06.md).
Build `XsiwNMfYDiabnsvbL8HbF` retains larger explicitly named input and gives
the owner phase-correct contract/dispatch guidance. All 3,255 regression cases
passed (seven skipped); 540 frozen build inputs match the checkout. Production
packaging also now pins the project root and rejects a missing server entry point.
The unchanged extended Qwen Low trial ran for 1,121.219 seconds: four incomplete
worker handbacks, five successful file writes, 132 requests and 101 compactions.
Results improved from 11/267 to 19/267 public cases and from 11/53 to 24/53
independent groups, but the task was not completed. All seven protected inputs
remain unchanged. Exact SPEC was retained after its first read in 33/33 owner
and 94/94 worker requests. UI/terminal Spectre checks passed. This is an unresolved
execution/model-guidance failure, not an hour-long success or release readiness.
Evidence: `tests/.tmp/coding-intake-extended-low-20261106-run2.jsonl`;
runner `.release/run-intake-coding-20261106.ps1`. The failed run is archived.
A separately labelled High-thinking comparison used the same frozen build,
prompt, checks and original broken fixture, without Continue or changes to user
settings. Evidence: `tests/.tmp/coding-intake-extended-high-20261106-run2.jsonl`;
runner `.release/run-intake-high-20261106-run2.ps1`. Run `mw46q8v1fz7xxf` started
at 2026-11-05 23:36:51.805 UTC and ended `needs_review` at 23:46:51.062 UTC:
599.257 seconds, 75 requests, 62 compactions, one incomplete worker handback.
Results: 14/267 public cases and 18/53 independent groups; all seven protected
inputs unchanged, only money/cart and a new common helper written, required
progress.md/README.md missing. Exact SPEC remained in 32/32 owner and 39/39
worker requests after its first complete read. Both runs stopped on repeated
inspections, not their time/request budgets; High also had two output cutoffs.
UI/Spectre terminal checks and owned-process cleanup passed. The loaded model
still responds and is idle. The first High launcher rejected its mode before
inference; its diagnostic is retained. Completion monitoring has been removed.

Next diagnostic/repair target is bounded worker execution: the High assignment
called eleven modules one batch and required both test suites to be read first.
Inspect how those implementation/test pages leave the working context, then
use the existing assignment/handback loop for one concrete repair at a time,
without narrowing whole-task checks or treating a child handback as completion.
This is a proposed next step, not an implemented/validated fix. High alone did
not solve this trial, and one comparison does not establish a general model
ranking. No successful continuous hour-long coding run is established. No new
run, Continue, runtime edit, merge or installer publication occurred at this
monitoring checkpoint; both failed trials remain archived.

**Overnight extended trial failed before implementation:**
[actual run and preserved evidence](OVERNIGHT-CODING-2026-11-05.md).
The frozen `BZS-OUftfZwDZFSo7u-wp` build stopped after 131.203 seconds of
repeated inspections: 22 requests, 18 compactions, no worker dispatch or edits.
Results remained at the baseline 11/267 public cases and 11/53 independent
audit groups. All seven protected inputs were preserved. UI and independent
Spectre reported the terminal state; the isolated app closed normally.
This is an unresolved intake/context/delegation failure, not a successful
hour-long run. The failed run was retained without Continue or restart.

**Current input retention and completion transition:**
[implementation and actual trials](CODING-INPUT-RETENTION-2026-11-05.md).
Explicitly named input reads now retain their exact current bytes through
compaction within a bounded context share. Atomic parallel tool exchanges are
preserved; unrelated companion reads no longer consume the named-input share.
The existing bounded command receipt also survives in the full/brief evidence
checkpoint, with original journal identity, omissions and staleness.

The owner now runs ordinary verify_task after current source inspection is
complete, without waiting for a final model answer. Actual results feed the
existing repair/completion loop. Stop, steering, unchanged-input retry suppression
and frozen checks remain. Retry identity uses actual source coverage/version,
not new IDs from repeated reads; the first live candidate exposed and corrected
that duplicate-verification defect.

The inspection candidate `p6kNgm01WJQ-uSc53BEd5` passed 3,251 regressions,
zero failed, seven skipped (3,258 total); build, types and targeted lint passed.

The controlled local Qwen shipping replay completed in 324.370 seconds:
125/125 original cases and 32/32 external audit groups passed, inputs unchanged,
one automatic owner verification, usable final UI and matching Spectre status.
It starts from a near-complete previous workspace (124/125 baseline), so it is
not a full-project or long-run pass. Its driver correctly reports a missing
failed-command handback: the worker repaired before running its first command.
Six rejected contract submissions and one oversized response also exposed
continuing model/tool-interface latency. No such missing evidence is fabricated.
The fresh original-project trial also completed: 847.657 seconds, 79 requests,
36 compactions, 125/125 original tests, but only 31/32 independent audit groups.
Inventory still accepts inherited names as available stock. Exact SPEC.md was
retained in 25/25 owner and 52/52 worker requests after reading, and failures in
49/49 subsequent worker requests. Protected inputs, UI reload/final composer and
Spectre checks passed. This is not a full semantic-quality success.

The same trial exposed another checkpoint gap: coding owners without a requested
independent reviewer did not receive the compact missing-source state. They now
receive the existing codingReviewState in full and brief checkpoints, without
adding a reviewer or changing completion requirements. The focused reproduction
failed before the fix; all 87 focused checks pass afterward, as do types/lint.
Current production candidate: `BZS-OUftfZwDZFSo7u-wp`,
`.release/relay-owner-checkpoint-20261105` / `.next-owner-checkpoint`, 538 matching
runtime inputs. Final full regression passed: 3,251 passed, zero failed, seven
skipped (3,258 total). The clean real recorded-output repair completed in
173.629 seconds with 19 requests and four compactions: 125/125 original cases,
32/32 independent audit groups, protected inputs unchanged, actual command
handback and terminal UI/Spectre checks passed. Exact SPEC.md remained in all
nine owner and seven worker requests after reading. The owner verified the
inspected output automatically; no Continue or cloud fallback was needed.

This repair starts with a green old suite and a failing external audit; the
actual counterexample is explicitly reported in the prompt. Two invalid
contract calls before recovery still show model/tool-interface friction. The
first follow-up also exposed a baseline/final ESM cache error in the test driver;
both independent audits now run in fresh processes. The clean repeat uses the
unchanged application candidate and the corrected, separately hashed driver.
No successful continuous 1–2 hour coding run or native ARM64/macOS execution is
claimed. Do not promote main or a stable installer based on this narrow success.

**Latest assignment/context investigation:**
[controlled replay and semantic audit](CODING-ASSIGNMENT-2026-11-05.md).
The original failed coding run's first coordinator assignment already changed
offsets into page numbers and altered lifecycle requirements. The spec was read;
this was not solely compaction loss. Dispatch now carries the actual original
user request separately from the coordinator's proposal, latest user steering
and actual prior worker failures. Long originals have scoped exact recall.
The old/new controlled replay went from 124/125 to 125/125, but the passing
attempt took more requests (43 vs 25); one observation is not a quality benchmark.

Earlier assignment-only build: `lT4yCnNI6vuZCxzGKAZ5t`,
`.release/relay-assignment-origin-20261105` / `.next-assignment`, 538 matching
runtime inputs. Full regressions: 3241 pass, 0 fail, 7 skipped (3248 total).
Focused checks 46/46; types/checkJs/lint pass. Actual desktop narrow team replay
still failed before dispatch with Qwen thinking Off; with explicit test-only Low
it completed in 187.954 seconds, 26 total requests, original 125/125 tests,
unchanged inputs, progress artifact, active reload and terminal Spectre/UI pass.
The broader external specification audit nevertheless finds four residual
defects (28/32 groups pass). The new audit does not modify the original tests.
User reasoning settings and provider selection are unchanged. Fresh full-project
Low comparisons both failed: team 109/125 original cases and 12/32 extra audit
groups after 900.988 s (69 requests/24 compactions); direct worker 115/125 and
23/32 after 631.432 s (58/23). Both stopped on repeated inspections, preserved
original inputs, lacked progress.md, and passed terminal UI/Spectre checks.
The team coordinator invented a purported full specification after exact source
text left the active context. The worker's provenance wrapper did not prevent
that full-task failure. The server launched at 32k and advertised four slots;
this does not measure four private KV caches. At most one slot was processing,
with sampled device-wide GPU about 25–26 GiB.
These single observations do not establish a universal routing/model preference.
The input-retention and completion work described above follows up this earlier
assignment investigation; it does not solve semantic failures by raising limits.
No successful continuous 1–2 hour coding run, native ARM64/macOS result or stable
release readiness is claimed.

**Previous coding/preview checkpoint:**
[protocol, actual results and limitations](CODING-REPAIR-2026-11-05.md).
The isolated current build is `sFicaHpN9MiQDYgVs6KdQ` in
`.release/relay-command-evidence-20261105` (`.next-command-evidence`), with all
537 runtime inputs matching the checkout. A missing current-preview file now
has a distinct 404 result and a clear UI state; saved Changes remain accessible.
The actual final-build Electron test passed deletion, historical diff, restoration
and usable composer, with the missing-file screenshot visually verified.
Worker handoff now includes bounded actual command outcomes, including failures
before verify_task, explicit excerpts and staleness after later edits/commands.
It does not change completion criteria, budgets or model routing.

The first realistic coding repair passed in **15m02s** on local Qwen Q4 alone:
Spark plus two serial Forge attempts, eleven modules, 125/125 original acceptance
cases, unchanged specification/tests, 143 requests and 46 compactions, no manual
Continue. This first trial predates command-result handoff and is not evidence
of that change's effect. Incremental model-written progress notes were not
reliably maintained; progress.md only appeared late. The **final-build trial
failed** at 124/125 after 21m54s: pagination confused offset with page number,
the repair repeated the mistake, progress.md was missing and the run ended
`needs_review`. Its six actual handed-back command receipts (four failed exits)
match the original journal. Spectre terminal status, initial/20-minute desktop
reloads and final composer passed; no page/HTTP errors. This is still not a
reliable hours-long coding release. The full regression suite passed **3,238 /
zero failures / seven skips**; both type checks, lint and production build pass.
Main branches, published release and installed settings remain unchanged.

**Latest completion-evidence follow-up:**
[implementation, real tests and limitations](OUTCOME-VERIFICATION-2026-11-05.md).
The final local stage is `.release/relay-outcome-20261105-final`, build
`YQ8U8fyJTws20g4M9Rvwa` (`.next-outcome`), with 537 matching runtime inputs.
Tool feedback and receipts distinguish basic/no checks from content assertions.
The contract schema now requires the objective that execution already required;
extensions preserve it, with compatibility for older calls. Actual Qwen desktop
tests passed existence-only disclosure, rejection of wrong data without edits,
and repair of all 12 rows against the same immutable checker, including reload
and usable UI. The full suite passed 3,234 tests / zero failures / seven skipped;
the final no-check receipt branch then passed 23 focused checks.
The larger forced-individual-read Qwen test still failed: all 150 inputs read,
23 history recalls, no output, `needs_review` after 221.439 seconds. Do not
promote this as a reliable long-task release or universal semantic completion.
The same forced-read case passed with GPT-6.1-sol: 150/150 correct in 318.144 s.
Qwen passed the ordinary script-permitted version: 150/150 correct in 48.376 s.
These are separate protocols; neither is a new successful hours-long coding run.
The ordinary-data UI recorded one workspace HTTP 400 after temporary-helper
removal, while reload/composer remained usable. The follow-up above reproduced
the exact target as the removed `build-audit.cjs` helper and corrected its preview.
Installed settings, main branches and existing preview launchers are unchanged.

**Latest model comparison:** [full protocol and evidence](MODEL-COMPARISON-2026-11-05.md).
On the same current Electron build/driver/150-source task, Qwen Q4 produced
14/150 correct rows in 3m26s; GPT-6.1-sol through NVIDIA produced 150/150 correct
rows and completed in 6m59s. Both passed the actual desktop interaction checks.
Qwen's narrow exposure/existence checks passed despite wrong values; semantic
completion assurance remains unresolved, not repaired by this comparison.
Both providers passed all eight short artifact cases. A missing-input grader
defect was fixed and re-tested twice per real provider (all four passed).
The original 8/10 and 9/10 reports remain archived. Only test tooling/grading
and documentation changed; the production runtime, installed defaults and
release/main branches remain unchanged. No new retry rule was introduced.

The preceding model-comparison UI runtime is `79e87ea` on `feat/spectre-supervision`, build
`EAJFmrHfsqENJRqyyY9D8` in `.release/relay-spectre-live-steps-20261105`, using
`.next-live-steps`. All 536 compared runtime inputs match. The preceding runtime
`2224ecb`, build `YvS1NpBNKCDTye3vBz2iw` in
`.release/relay-spectre-empty-response-20261105`, was used for the long model
tests below; the later correction only changes live-step presentation.
The published 2.5.0-rc.1 release, main branches, installed profile and existing
preview launchers have not been replaced.

Changes address failures actually observed in long local-Qwen tasks:

- Paginated directory listing and successful-read progress survive compaction,
  including collection before the first output artifact. Source bodies are not
  pinned, and reading a source does not itself establish a correct answer.
- `source_read` checks verify complete, current source exposure using matching
  tool receipts from the same task/workspace, with cancellable asynchronous work.
- Empty normal-stop responses use the existing bounded recovery allowance,
  renewed only by measured progress. Reasoning-only empty replies can reduce
  reasoning for that run; earlier actions are never replayed. Cancellation and
  provider filtering remain terminal.
- Collapsed Run details no longer mount thousands of invisible receipt rows.
  Real Electron replay of a 3,229-tool archive verifies expansion, keyboard
  collapse/reopen and reload without losing stored history.

Validation before the completion-evidence follow-up: **3,230 automated passes, zero failures, seven skipped**
(3,237 total); both TypeScript checks and changed-file lint pass. On `2224ecb`,
the actual 12-source task passed in 32 seconds, and the **1,500-source
task passed in 30m23s**: every output value independently correct, every source
read, 99 compactions, one attempt, no manual Continue, and a usable final desktop
composer. Output-limit recovery disabled thinking within that latter run.

The actual **6,000-source test failed after 1h47m42s**, run `mw3geq7qu8xqrd`,
11:20:04–13:07:46 UTC. Thinking was disabled before launch in the isolated test
profile only. All 6,000 sources were read, but every one of the 5,881 output
rows has incorrect values; the header is missing. It reread 294 sources and
exhausted the test-only 1,000-request allowance without repairing the output.
The run correctly remained `budget_exhausted`, not completed; `verify_task`
was never reached. There were 248 compactions, no manual Continue or generated
analysis scripts. Actual Settings, initial/45-minute active reload, and final
usable composer passed; 430 samples recorded no errors or observer outages.
This proves sustained execution/UI behavior, not successful long-task completion.

The long test exposed an additional live-UI cost: 2,614 inline tool rows and
14,082 DOM elements while Run details was closed. The UI-only correction
keeps recent/pending steps inline and folds older results, preserving prose,
handoff insertion points and the complete journal. Its 28 focused checks, types
and lint pass. The complete updated suite passes 3,230 tests with zero failures
and seven skips (3,237 total). The separate production build
`EAJFmrHfsqENJRqyyY9D8` in `.release/relay-spectre-live-steps-20261105` matches
all 536 compared runtime inputs. Its actual Electron replay of the completed
1,500-source run preserves all 1,610 journal tool rows: closed zero, expanded
1,610, collapsed zero, keyboard reopening and reload pass. Its real 150-source
trial also passes live expansion/collapse/keyboard assertions (32 recent rows,
49 older rows; closed body zero), initial reload and final composer. However,
the model task itself failed after 3m49s: 31 history recalls after reading all
150 inputs, no output, `needs_review`. That source-proof script correctly exits
with failure; the passing UI assertions do not establish task completion.
The UI correction was not in the 6,000-source build.
Separate build/regression activity during that long test is timestamped
in `tests/.tmp/source-proof-6000-thinking-off-external-load.jsonl`.

The final CSV was compared independently with captured actual source values;
do not grade it as a success from file existence or source exposure. Model
quality versus compaction needed a matched comparison: the passing 1,500-source
run had thinking on until output recovery, unlike the 6,000-source run. No
stronger-model comparison had yet been run at that checkpoint; the subsequent
comparison linked above now supplies one pair. No new model-specific production
rules were introduced for this observation. The source-audit workload also did not
delegate to other bots; it is not a multi-agent coding quality benchmark. A
second 150-source task on the identical new build/driver/fixture, with thinking
on from launch, also failed after 8m04s without a CSV (`needs_review`). It used
142 requests and 11 compactions; output recovery disabled thinking after one
response spent its 10,950-token allowance on reasoning. Its actual live/UI
assertions and final composer passed again. This is one paired observation,
not a pure uninterrupted thinking-on comparison or a stronger-model benchmark.
No further model-loop rules or limits were changed to force these tasks to pass.

Earlier evidence remains in [the full test record](SPECTRE-LONG-RUN-2026-11-05.md):
the 61-minute 3,000-source pass lacked bundled UI assets and proves backend/model
behavior only; the 51-minute 4,000-source run failed after losing useful collected
results; a later 4,000-source run exposed the empty-response failure. Another
4,000-source calibration was deliberately stopped after 19m49s (306 correct rows,
3,694 missing); the actual Stop settled in 1,964 ms. These are distinct runs,
not successful retries of the same full workload.

Spectre is a separate **read-only observer**, not an independent task backend.
Hard-kill/reopen testing proves an interrupted run is retained and an accepted
Stop stays stopped. Automatic continuation after a backend crash is not
implemented; see [the recovery boundary](SPECTRE-RECOVERY-BOUNDARY-2026-11-05.md).

Latest native verification remains blocked before test execution by GitHub
account billing/spending limits: [macOS 41996641052](https://github.com/istanek/relay-ai/actions/runs/41996641052)
and [Windows ARM64 41996651783](https://github.com/istanek/relay-ai/actions/runs/41996651783).
No current native ARM64/macOS pass, new installer, release or general reliability
guarantee is claimed. Test files and logs are isolated; user settings and the
loaded model are unchanged.

## Current checkpoint — 4 November 2026

### Validated release candidate

Runtime: `8f20d71bd6f9af94c029e24c574f8a7bcb6d375d`, build ID
`Y484WNQbXxqVCDaPxm723`, stage `.release/relay-ai-2.5.0-rc.1-8f20d71-build`.
Windows x64 full suite: 3,188 passed, zero failed, five skipped. Both type checks
and lint passed. The actual three-Qwen task completed with 11 registered checks,
current-source final review and seven independent browser scenarios. Final
packaged x64 startup and a disposable 2.3.0 profile upgrade passed.

Native ARM full workflow `41886365498` completed all 3,193 tests: 3,188 passed,
four skipped and one Fixer fixture deadline failure. Test-only
`aaa8690a5ed400eb98d64eda1e75975537636ffe` corrects that fixture; all eight tests
passed natively in `41890035047`. No unresolved failures remain after that
recheck. The original workflow remains failed in its historical record.
Native lifecycle prechecks, types and lint passed. All 548 runtime inputs plus
the embedded guides match the installer source. Product deadlines and consent
rules were not relaxed to make fixtures pass. See
[validation](RELEASE-VALIDATION-2.5.0-rc.1.md) for exact scope and earlier failures.

Both installers are in `dist/2.5.0-rc.1`, with manifests and SHA-256 sums.
Architecture/native-package audits and complete actual NSIS decoding passed for
x64 and ARM64. ARM64 desktop trials and a new macOS installer remain outstanding.
No multi-hour reliability or statistical multi-agent quality claim is made.
The original profile/workspace and loaded Qwen were preserved.

**Published and verified on 4 November 2026:**
[GitHub prerelease](https://github.com/istanek/relay-ai/releases/tag/v2.5.0-rc.1)
and [GitLab release](https://gitlab-master.nvidia.com/istanek/relay-ai/-/releases/v2.5.0-rc.1).
Both main branches include the runtime, native test corrections and validation
documentation. Tag `v2.5.0-rc.1` points to the exact installer source `8f20d71`.
GitHub has ten verified assets; GitLab has five verified package assets plus the
README link. Both services' SHA-256 values match delivery. Publication proofs:
`.release/release-2.5.0-rc.1-github-proof.json` and
`.release/release-2.5.0-rc.1-gitlab-proof.json`.
Do not rebuild or overwrite these published bytes; use a new version.

Switching the checkout to main applied Git's LF normalization to 38 source files.
Git runtime blobs are unchanged; only CRLF/LF differed from the original stage.
The original stage and installers remain byte-for-byte intact; the comparison is
recorded in `.release/release-2.5.0-rc.1-runtime-equivalence.json`. Existing preview
launchers still select v51. Use the RC installer to test the final packaged build;
the user's installed application/profile was not replaced during release work.

Spectre remains passive diagnostics. Independent supervision is a proposed next
architecture step: separate backend execution, monitor liveness and real progress,
use the existing lifecycle for recovery, respect durable Stop and never blindly
replay uncertain external effects. No additional always-running model is proposed.

### Earlier candidate checkpoint (historical)

Runtime commit `53fba1d3908fe2efd20a4cee7d6c2267d5d5ab79`, build ID
`RJjDhm1myqlcW_fZL2Z6G`, stage
`.release/relay-ai-2.5.0-rc.1-candidate-build`. Full tests: 3,188 pass, zero
failures, five skips (3,193 total); type checks and lint pass. The final real
three-Qwen task completed in 279 seconds with 13 checks and seven additional
independent browser scenarios passing. Actual packaged x64 smoke and a disposable
2.3.0 profile migration also passed. See
[release validation](RELEASE-VALIDATION-2.5.0-rc.1.md) for scope and evidence.

x64 NSIS verified 18,253 extracted files. This stage is now superseded before
publication by the process-probe correction: native ARM workflow `41866837146`
measured `Get-Process` at 23-27 seconds, while direct `System.Diagnostics.Process`
returned valid timestamps in 313-333ms. The harness now uses the direct lookup;
identity format and conservative unknown/alive semantics are unchanged. A new
clean build and actual native lifecycle run are required. Do not claim native
ARM success or a multi-hour model test yet.

No release tag/main update/publication yet. GitHub feature branch has the latest
source; GitLab Git and sign-in requests return HTTP 500, not an authentication
failure. Existing preview launchers still select v51. Personal profile/workspace
and the loaded Qwen were preserved.

### Earlier preparation checkpoints

**Release preparation in progress: 2.5.0-rc.1, Windows x64/ARM64.** The user
authorized today's test release and asked whether Spectre should become an
independent supervisor. Spectre remains passive; that separate-process design is
proposed follow-up work, not a late runtime addition to this candidate.

The fresh longer-test entry run on v51 stopped with `needs_review` before its
Stop/restart workload: `tests/.tmp/live-team-repair-1793801267368/proof.json`.
It exposed contradictory reviewer-field instructions for `correct_check`, plus
the inability to fix a single wrong setup selector. These are corrected in
`.release/relay-release-correction-preview-v52`. The existing launchers still
select v51; the user profile and workspace have not been changed. Targeted tests
70/70 and both typechecks pass. A fresh real-model retry and full regressions are
running. Do not publish until the blocking live case has been assessed.

README and draft release/tester notes target 2.5.0-rc.1; package and lock versions
are updated and About's embedded notes regenerated. Candidate commit `a43e354` was
pushed to `fix/run-evidence-review` on both remotes. Main and release tags have not
been updated and no installer is published. `scripts/check-packaged-app.mjs` makes the previous
real packaged smoke reusable and adds optional old-package-to-new-package chat
and bot-settings migration on a disposable profile, without an OS installation.

### RC validation follow-up (still in progress)

- The fresh three-Qwen trial on `4724101` failed before saving its contract:
  `tests/.tmp/live-cart-review-all-local-1793807328538/proof.json` (520 seconds).
  Repeated browser checks omitted `assertion`; the coverage error was too generic.
  Tool guidance and rejection now identify that exact missing field and how to
  provide it, without inferring assertions or weakening coverage. Focused tests
  pass; a fresh actual-model retry is still required.
- The same stage's x64 NSIS audit detected 37 missing files, all with probe
  destination lengths 260–274 characters. The release payload's longest relative
  name is 163 characters. Probe extraction now uses a short temporary directory,
  retaining the mandatory full byte comparison and build-local proof. Actual
  decoder verification and fresh packaging are still required.
- Follow-up on `7bde0de`: the actual Qwen coordinator supplied explicit browser
  assertions and delegated to Mia, whose one-line repair passed 12 checks.
  Final reviewer/completion checks are still in progress. Local regression found
  the verbose schema reduced answer headroom for the fixed 16k long-request
  fixture; instructions are now concise and detailed repair advice stays in the
  error response. Browser validation reports all failing check names together.
  The 32 focused contract/browser/head-memory tests pass with unchanged limits.
- Final post-dependency/post-image suite completed: 3,186 pass, zero failures,
  six skips, 3,192 total (`tests/.tmp/release-rc-stable-full.log`). Both typechecks
  and lint pass (55 existing warnings). Candidate `4724101` is on GitHub;
  GitLab currently returns HTTP 500 for both Git and its sign-in page.
- The first native ARM64 CI was cancelled after the 30-minute window with two
  process-birth checks failing around the three-second cold PowerShell timeout.
  The asynchronous Windows probe now allows ten seconds, while unknown remains
  conservatively alive. Local focused lifecycle/MCP checks: 24 pass, one POSIX
  skip. Native CI checks this subset before the complete suite. This still needs
  a native ARM64 result; neither cancellation nor a longer timeout proves success.
- `.release/relay-ai-2.5.0-rc.1-stable-build` builds `4724101` (BUILD_ID
  `ro2tKMFvm3f0XvKXrkx4H`) and an actual all-local three-bot trial is in progress.
  It precedes the process-probe adjustment; prepare a new final stage for release.
  The initial trial could not start because npm ci left Electron unextracted.
  It sent no task; copied credentials were removed manually after Playwright's
  launch rejection bypassed cleanup. A preflight now checks the binary before
  credential copying. The explicit Electron install succeeded.

- `5bbf474` passed the full local suite: 3,186 passes, zero failures, five skips.
  TypeScript/check-JS and lint passed (55 existing lint warnings). Native Linux
  passed everything except a disk-capacity assumption in model-fit.test; that
  fixture now exercises an oversized context against a small GPU with a small
  download. macOS ARM and Intel jobs both failed to acquire runner capacity.
- Release dependency audit triggered updates to Next 16.4.5, MCP SDK 1.32.2,
  sharp 0.35.5, zod 4.6.7 and compatible transitives. Production audit: zero
  known vulnerabilities; the full development tree still has 27 findings.
  Fresh npm ci and both typechecks/lint pass. Full post-update testing exposed
  settling Windows image timestamps and one transient atomic-rename denial.
  The image reader now requires identical bytes on a bounded stable reread;
  screenshot attachments additionally match the saved content hash. Twenty
  repetitions of the failing screenshot case passed, as did the 77 related
  tests. A final full run is in progress (`release-rc-stable-full.log`).
- Independent real Chrome checks of the delivered coffee page passed all ten
  scenarios: `tests/.tmp/rc-basic-browser-1793805805904/proof.json`.

- The same unfinished task finally completed through normal Continue on v55:
  `tests/.tmp/live-task-resume-1793805115726/proof.json`, run `mw2994mrerxisb`.
  Current verification passed; the rendered Team footer reached Done. The saved
  contract, original source and prior failure proofs remain unchanged. This
  continuation did not exercise planned Stop/restart or the 18-feature workload.
- v54 exposed a second declaration error: the unchanged original reference was
  listed as an output and omission could not correct it. Reconciliation now
  requires pre-first-action read/hash evidence, unchanged current bytes, no
  actual mutation/command-output evidence, and a retained check-only input
  target. Explicit browser/final-review targets cannot be reclassified. Old
  records are preserved in `artifact_input_declaration_corrected`; new or
  missing outputs cannot disappear. Verification preserves original producers.
- Full local regression found an uninitialized lazy file-change table on
  read-only tasks (fixed), and a compaction fixture whose append allowance
  shrank with tool-schema size. The fixture now pins 1,536 tokens of append
  room, keeping the original 16k window and cadence assertions. Retesting.
- GitHub macOS ARM job 126653769261 never acquired a runner and was cancelled
  for capacity. Manual Verify can now select one native platform, including
  Intel macOS and Windows ARM64. A queued/cancelled job is not test coverage.

- The fresh v52 task failed on a directory registered as an output file:
  `tests/.tmp/live-team-repair-1793802099339/proof.json`. Existing directories are
  now rejected at admission. An owner can repair a legacy directory declaration
  by explicitly listing every contained file; the old entry is retained in an
  audit event, and source review and verification still apply.
- The actual v53 continuation repaired that declaration but stopped during
  repeated review (`tests/.tmp/live-task-resume-1793803428557/proof.json`). Current
  changes bind source/image review to the artifact version after the first
  handback, preserving unchanged reviewed files across later workers. Input
  existence/content checks still execute and stay hash-bound; untouched
  reference files no longer inherit output runtime requirements when actual
  outputs are recorded. No contract condition is deleted.
- `.release/relay-version-review-preview-v54` is testing the same unfinished
  conversation through ordinary Continue. The user profile/workspace remain
  untouched. Public CMD launchers still select v51.
- Preliminary actual x64 packaged smoke and 2.3.0 profile migration passed:
  `tests/.tmp/packaged-actual-1793804057865/proof.json`. It covers `a43e354`, not
  the final source; rerun on the final rebuilt package. NSIS packaging encountered
  an EPERM while renaming an extracted dependency cache; its extraction audit
  was not bypassed and needs a successful final retry.
- Native GitHub CI run `41848183274` exposed macOS termination confirmation
  failures plus a platform-dependent context fixture bound. A focused POSIX
  probe and detailed termination errors are added for diagnosis. Do not claim
  native Mac/ARM64 package validation or publish while release blockers remain.

### Previous validated short-task checkpoint

**Shared acceptance/review fixes and local preview v51 are ready.** Both public
CMD launchers select `.release/relay-acceptance-correction-preview-v51`, BUILD_ID
`4eENoKS9qF2sPeYm0q60h`. No installer, publication, version bump or Git push.
The preexisting dirty worktree and previous previews remain intact.

- Exact rendered text, actual keyboard focus and document overflow checks run in
  the native verifier. New contracts explicitly declare requested final reviewers;
  completed findings must follow current-file inspection after relevant changes.
- Owners can correct one failed browser self-test through the existing versioned
  contract/event ledger. Goals and other checks stay fixed; old verification and
  review become stale. A concise correction record survives compaction/Continue.
  Independent review is required, not automatic semantic proof of the correction.
- Real Qwen diagnosis identified an optional-property ordering failure in the
  llama.cpp tool grammar. Moving expected after assertion/selector fixes the
  demonstrated omission without weakening validation or guessing test values.
- Full checkout suite: **3,175 passes, zero failures/cancellations, four skips**
  (3,179 total). Build, TypeScript/check-JS and scoped lint pass. All 516 runtime
  files match the frozen build. Logs: `tests/.tmp/correction-v51-*`.
- Actual Electron native suite: 30 expected outcomes, including rejection of
  deliberately broken totals, storage, focus and mobile overflow. Exact public
  CMD opened a visible app window; seven cleanup regressions pass.
- Fresh actual same-prompt trials both passed all seven independent browser
  scenarios and fresh review: all three bots on local Qwen completed in 466.36 s
  (10 registered checks); GLM/Qwen/DeepSeek hybrid completed in 177.82 s (eight
  checks). Both produced the same minimal correct file. Whole-GPU sampled peaks:
  25,608 / 24,800 MiB. Jev helpers ran externally in **both** arms. No statistically
  meaningful accuracy, per-agent KV, multi-hour or native ARM64/macOS claim.
- Failed exploratory runs and successful correction continuations are preserved.
  Original site/configuration stayed unchanged; copied credentials were removed.

Design, failure diagnosis, exact proofs and limitations:
[ACCEPTANCE-REVIEW-2026-11-04.md](ACCEPTANCE-REVIEW-2026-11-04.md).
Comparison: `tests/.tmp/acceptance-v51-comparison.json`. Close the existing Relay
instance before running `C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd`.

## Previous harness-contract checkpoint — 4 November 2026

**The next reliability fixes and local preview v44 are ready.** Both public CMD
launchers select `.release/relay-harness-contracts-preview-v44`, BUILD_ID
`-mgpmKPG5DYFZKyaprUib`. v41 and v43 remain preserved. No installer, release,
version bump or Git push was performed; the existing dirty worktree is intact.

- Model-facing task contracts now nest checks under requirement text and compile
  to the existing durable indexed format. Existing histories remain supported;
  extensions preserve original requirements/checks. Coding coordinators no longer
  advertise command checks they cannot execute.
- Explicit new temporary helpers have a durable artifact purpose. Deleting one
  no longer makes it a missing deliverable. Original files cannot be reclassified;
  explicit outputs and contract/review targets remain required. Helpers are
  omitted from delivered outputs but their changes/failures remain auditable.
- Failed assertions receive focused self-test recovery guidance. Identical file
  replacements reject before writing or freezing the task. This does not grant
  permission to weaken user tests or automatically decide that a test is wrong.
- Full regression: **3,162 passes, zero failures/cancellations, four skips**,
  3,166 tests in 312.60 s. Both TypeScript configurations and scoped ESLint pass
  (two existing unused-argument warnings). Build and 515-file runtime/source
  match pass. Evidence: `tests/.tmp/contracts-v44-*.log` and
  `contracts-v44-source-proof.json`.
- Final real-Qwen comparison: **5/6 completed and passed independent checks**;
  all four team trials used actual implementation/review workers on the same
  Qwen3.8-27B-UD-Q4_K_M. Baseline was 2/6 completed but already 5/6 quality passes.
  Do not claim overall accuracy improvement. Single cart still got stuck on a
  wrong self-test, repeated rejected no-op edits, and left a scratch file behind;
  it remains `needs_review`. No goal, oracle, failure or status was relaxed.
- The model server disappeared during specialized cart; the user reloaded it.
  That interrupted row remains recorded, alongside an explicit rerun and the
  remaining intervals trials. All final trials share source hash
  `51520e405d4459a2941a5b95055450fc9d18253c0631dd907988256c3fb4bb84`.
  Do not describe timing/cache samples as an uninterrupted session.
- Actual built Electron + Qwen: `ui-local-inference-1793788051775/proof.json`
  under `tests/.tmp`. Queue visible in chat/Team, queued Stop 53 ms with zero
  dispatches, other chat unaffected, diagnostics rendered, no page errors or
  mocked provider/runs. Detached native launcher and exact public CMD opened
  visible 1180 x 820 windows: `preview-launcher-1793788036995/proof.json` and
  `preview-cmd-launcher-1793788129424/proof.json`. Seven cleanup tests pass.

Full design, six-row result table, unresolved limitation and proof paths:
[HARNESS-CONTRACTS-2026-11-04.md](HARNESS-CONTRACTS-2026-11-04.md).
Raw comparison: `tests/.tmp/harness-comparison.json`; earlier candidates and
interrupted runs are retained. Existing one-request local admission is included;
it does not shrink the server's preallocated KV pool. No multi-hour endurance or
native ARM64/macOS validation is claimed. Close the existing Relay instance before
using `C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd` to load the new build.

## Previous local-inference checkpoint — 4 November 2026

**Local inference admission and actual Qwen comparison are complete.** The local
launchers now select `.release/relay-local-budget-preview-v43`, BUILD_ID
`uY-8VBc04ZDd8mChjJf6B`. v41 remains available as the previous preview. No
installer, publication, version bump or Git push was performed. The extensive
pre-existing dirty worktree was preserved.

- One model HTTP request at a time per loopback backend by default, including
  aliases and auxiliary calls. A permit covers response consumption, not a run
  or tool call; delegation does not hold the parent's model slot. FIFO waiting,
  queued Stop before dispatch, semantic-idle suspension while queued, and queue
  telemetry/diagnostics are implemented. Remote concurrency is unchanged unless
  explicitly configured. This is per Node process/backend, not a GPU-wide lock.
- Full regression: **3,154 passed, zero failures/cancellations, four skipped**,
  3,158 tests, 303.25 seconds. TypeScript and scoped ESLint pass. Proofs:
  `tests/.tmp/local-budget-final-suite/` and `local-budget-final-static/`.
  Build and 513-file lib/app/electron match: `local-budget-v43-build/`.
- Actual Qwen smoke: `local-inference-smoke-1793782130614/proof.json` under
  `tests/.tmp`; one active request, FIFO next request, queued cancellation with
  zero dispatches. Actual Electron + Qwen UI:
  `ui-local-inference-1793782073492/proof.json` and `waiting-for-model.png`.
  Waiting is visible in chat/Team; queued Stop settled in 41 ms without stopping
  the other chat; queue diagnostics rendered. No provider mocking or seeded runs.
- Actual detached native launcher: `preview-launcher-1793781969330/proof.json`.
  Both public CMD `--check` invocations resolve the v43 BUILD_ID. Cleanup tests
  confirm both v41 and v43 remain protected. The actual public CMD opened a
  visible 1180×820 Relay desktop window with an isolated profile:
  `tests/.tmp/preview-cmd-launcher-1793783495325/proof.json`.
- **The pilot did not establish generally reliable task completion.** Six real
  local-Qwen runs over two authored cases produced five correct final programs,
  but only two completed tasks. Generic cart and specialized intervals completed
  with both implementation and independent review. Specialized cart never
  dispatched a worker because contract indices were repeatedly invalid. Single
  runs had correct code but failed their own checks/closure. Generic intervals
  hit a real artifact-lifecycle defect: removed scratch file `tmp_edge.cjs` was
  still treated as a mandatory output. This is not repaired by the admission
  work; do not claim all harness issues are resolved.
- All bots in all six trials used **Qwen3.8-27B-UD-Q4_K_M**, context 32k,
  output 4096, temperature zero, reasoning off. Jev/learning/cloud access were
  disabled in disposable profiles. Peak active inference was one, no permits
  remained afterward, and 1,058 GPU samples had no probe errors. Whole-GPU peaks
  were 22.84–23.88 GiB on the 5090. Existing four server slots, caches, installed
  profile, model settings and user workspace were left intact.
- Full protocol, measured table and unresolved findings:
  [LOCAL-INFERENCE-BUDGET-2026-11-04.md](LOCAL-INFERENCE-BUDGET-2026-11-04.md).
  Raw immutable baseline: `tests/.tmp/local-ablation-final-2026-11-04/`, including
  `summary.json`, `analysis.json`, `results.csv`, per-trial DB/grade/workspace and
  resource samples. Source fingerprint
  `eb275f47237b1a20e36b88133c8eb748b40f9463e151c1e152c1a56cd6d0b46d`.
  Benchmark execution is finished; its 600s/80-request ceilings did not modify
  application settings. No multi-hour or native ARM64/macOS proof is claimed.

The follow-up reliability work is implemented and measured in the current v44
checkpoint above. This section retains the original baseline findings.

## Previous local-preview checkpoint — 4 November 2026

**Final local-preview checkpoint: actual task acceptance and final regression passed.** The newest frozen local candidate is
`.release/relay-harness-consolidation-preview-v41`, BUILD_ID
`z8ehEOCwe_AcgXqAgl_gD`; all 527 runtime inputs match the checkout.

- Real v40 ordinary Continue `mw1itznhojnehq` naturally completed in
  **22m45.289s** on the original task `mw1ey2c83tgvlx`. The owner and Einstein
  inspected the complete current source; 39 executed checks and all 20
  requirements passed. Independent Chrome checked 18 functional scenarios and
  four desktop/mobile modal cases. The actual final chat link returned 200 and
  rendered the unchanged HTML in an isolated native window. Team showed
  Recorded/Done, one card per bot and a working detail toggle.
- The three actual runs used 169 model rounds, 286 tools and 68 compactions.
  Mia handed back `needs_review` for the then-unregistered final requirement;
  Spark resolved it and completed the whole task. No status or historical
  failure was rewritten. No Stop was used during this attempt or cleanup.
- Proof: `tests/.tmp/live-modal-qa-continue-1793760723822/proof.json`;
  compact metrics: `accepted-summary.json` beside it. Credentials were removed,
  copied bot settings restored, installed configuration and historical evidence
  preserved. All runs settled; only journaled native screenshots were added.
- v40 full regression finished with 3,132 passes, nine failures and four
  environment skips. Eight failures were missing native DOM methods in the GL
  counter fixture; one exposed legacy contracts incorrectly projected as
  individually unlinked requirements. Both are fixed. A new legacy test initially
  lacked its historical run binding; that fixture is corrected. The original
  failing source-budget test stays unchanged and passes, as do all 20 related
  current-source/recall tests. The test HTTP server now closes admission before
  active connections, and delegated Stop has an explicit latency assertion.
- v41 changes only `lib/runEvidenceContext.ts` among the 527 runtime inputs:
  unversioned legacy contracts no longer invent a missing-link projection. The
  versioned branch used by the successful live task is unchanged. Exact scope
  proof: `tests/.tmp/v41-validation-boundary-proof.json`. Do not describe the v40
  live run as a new model run on v41.
- On actual v41: build, type/lint checks, 11 native responsive-verifier cases,
  five UI checks against an unmodified copy of the actual completed task, and
  a visible detached desktop-launch check passed. Proofs respectively:
  `runtime-stage-v41-source.json`, `v41-final-static-proof.json`,
  `native-responsive-verification-1793762336548/proof.json`,
  `actual-v41-recorded-ui-1793762336525/proof.json`,
  `preview-launcher-1793762448348/proof.json` under `tests/.tmp`.
- Full v41 regression: **3,142 passed, zero failed/cancelled, 4 environment skips out of 3,146 tests in 1038.212s; source/test manifests unchanged.**
  Proof: `tests/.tmp/consolidation-full-suite-final-v41-proof.json`.
  Source manifest `7dfdc1ed4417d4c95c9104db0c872dbf7cbd4e034e90ff667a539a263a0e959f`;
  tests manifest `0fdd32a4130020c0340d631dbc624ef58971ddc8f6e2c3219f0074ef17ecd667`.
- Both local launchers now point to v41 with `.next-consolidation`:
  `C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd` and the repository's
  `Spustit-Relay-AI-Nahled.cmd`. Both `--check` invocations selected the correct
  BUILD_ID. The actual public CMD also launched a visible desktop window in an
  isolated profile, then closed cleanly.
  Promotion proof: `tests/.tmp/local-preview-v41-promotion-1793763283819/proof.json`.
  Exact CMD proof: `tests/.tmp/preview-cmd-launcher-1793763296636/proof.json`.
  No installer, publication, version bump or Git push was performed.
  No live provider run or acceptance test remains running.

Scope limits: Windows x64 was tested natively. Native ARM64/macOS and continuous
multi-hour success are not established by this 22-minute continuation. Repeated
inspection was still observed (49 of Einstein's 54 source reads overlapped fully),
so the result proves completion through compaction, not optimal model efficiency.
Preserve that limitation rather than adding another completion authority.

The following checkpoints are historical and their process sessions have ended.

**Newest checkpoint:** v40 actual ordinary Continue is running as
`mw1itznhojnehq`, same task `mw1ey2c83tgvlx`, attempt 4. Frozen build
`VIKXDKomSPhrz2xrTdF8Q` matches all 527 runtime inputs. Driver
`tests/.tmp/live-modal-qa-continue-v40.mjs`, output
`tests/.tmp/live-modal-qa-continue-1793760723822`. Keep its exact prompt, all 20
criteria, original 10 checks and required final-review evidence. No launcher
promotion until natural completion, full current source/review/verification,
independent 18 functional + four modal checks, actual UI and link acceptance.
Live process session `64598`. Watcher `tests/.tmp/watch-v40-live.py` is read-only.

Full v40 suite is running as `91190`, manifests frozen. Eight GL resource-counter
tests currently fail because their deliberately minimal DOM fixture lacks Node
and the native clientWidth/clientHeight getters; the actual Electron runtime
passes. The prepared fixture update preserves every original counter assertion
and throws if GL-only checks invoke the new geometry methods. All eight pass in
scratch. After the full suite settles, apply
`tests/.tmp/prepare-probe-resource-fixture.py --apply`, rerun required checks and
record a fresh test manifest. Do not edit frozen source/tests mid-suite.

v40 build, statics and 114 focused regressions passed. Final native runtime
passed 23 scenarios, including the unchanged actual Mia HTML at 1280/360px,
trusted Escape and real pointer Close, plus clipped/covered negative cases:
`tests/.tmp/native-responsive-verification-1793760609254/proof.json`.
Generic reproducible native check: `scripts/native-responsive-verification.mjs`.
Source digest `670aca5a5c08cd74eeadcff1b32a012a18f558ec3118b76382b2b3c7380cd8e4`,
tests digest `02b297b6a25c3253c3db0b7ef3dda1a60a526c1aa6eb224ba35c62e21c390bf6`.

The preceding v39 full suite passed 3,138 tests, zero failed, four environment
skips in 1,051.943s with unchanged manifests. v40 adds saved viewport/Escape/
in_view checks and a bounded canonical missing-check projection to the existing
checkpoint. Linked checks are not verification passes. No new state authority.

Historical checkpoint: v38 failed long-run acceptance and was deliberately
stopped through the ordinary API after repeated unchanged worker handbacks.
Owner `mw1h3ik0yqzjhp`: 33m22.631s; family 327 model rounds, 612 tools, 142
compactions. Stop acknowledged in 234ms and the family settled in 339ms. This
is not natural completion. All cleanup/preservation flags passed, no cleanup
Stop, no altered old proofs, and installed settings remained unchanged. See
`tests/.tmp/live-modal-qa-continue-1793757803698/terminal-summary.json` and
`deliberate-stop-proof.json`. All strict acceptance flags remain false.

Confirmed additional mismatch: interactive browser supports viewport and
Escape, but saved native acceptance only supports click/fill/reload and cannot
express viewport containment/occlusion. Canonical requirement 20 still lacks a
check. The owner checkpoint preserves only the first five earlier criteria,
omitting the actual unlinked final requirement from its inline projection.
Do not weaken that criterion or count repeated inspection as successful work.

v39 fixes the actual compaction preparation order and the four obsolete test
expectations/fixtures. Build `GdOsdQJkrHlUE6-LxwRtV` passed, 527 input matches,
digest `2b2df7737f17f5744cabc997a0ca255167ea254e49e6fed9eae1412b8b07f5d1`.
checkJs, ESLint and diff checks passed. Full suite `48076` is running with root
runtime/tests frozen; source digest
`e783aa4b571f85cee3ca29f7f3a94f34e0d2c254a480ff930aa6bb2500cd1479`,
tests digest `c451bea64f913e1ec566c8be2428da0f566afac410772f5a48a37274472e7560`.

While that suite runs, a separate scratch prototype adds native viewport,
Escape and `in_view` assertions (viewport containment and five native hit-test
points) to the existing verifier. Production checkout is unchanged by it.
Actual Electron prototype validation passed 23 cases, including desktop/mobile
pointer Close and Escape on the exact unchanged Mia coffee HTML, plus clipped
and covered negative cases. Proof:
`tests/.tmp/native-responsive-verification-1793759880273/proof.json`.
Apply `tests/.tmp/prepare-responsive-verification.py --apply` only after v39
suite settles; it checks original source hashes before changing five files.
Then add persisted-contract/schema tests, concise canonical missing-coverage
projection, statics/build/full suite and another real ordinary continuation.
Do not promote v39 just because its suite passes: the demonstrated missing
verification capability and repeated recalls still need the final candidate.

The following v38 snapshot is historical:

**Active validation:** frozen v38 build `WQMdK073G6SLmtt6ALrQV` passed with
527 matched inputs (digest `a33e3ab7590595f970154d9ca73d36f5ebf6817a49c77dd3d816f90615aa5522`).
Its full suite finished: 3,142 tests, 3,133 passed, five failed, four environment
skips, 1,130.01s; source and tests remained unchanged. Three failures concern
old designated-review scenarios, one asserts the old owner guidance text, and
one is a confirmed compaction ordering defect: a 32k request packs the source
without calling its configured summarizer after a late runtime note crosses
the threshold. Scratch diagnostic retains the unmodified failing test and
captures request 12 / before 15,317 / budget 16,975 / reduced 0. Do not weaken
that test without resolving the cause.

Real v38 ordinary Continue is running as `mw1h3ik0yqzjhp` (same task
`mw1ey2c83tgvlx`, attempt 3 from `mw1fu809glctp2`). Driver:
`tests/.tmp/live-modal-qa-continue-v38.mjs`, SHA
`45e3b804b77d9b7ee89151c70aa2fff69a6483d9e45f3826eab30e34c2d61bb6`.
Proof directory: `tests/.tmp/live-modal-qa-continue-1793757803698`.
Mia `mw1h569eo3hrxx` handed back naturally needs_review after 116 rounds,
without edits. Owner actually used incremental contract extension: version 3
has 10 checks, requirement 18 linked, requirement 19 still missing at the last
snapshot. No final success claim yet. The v38 stage, active driver and pinned
observers stay immutable through cleanup. After its full suite completed,
checkout-only v39 work resumed: plan summaries after the actual draft runtime
note, then refit the unsent note before committing packed views. The original
32k compaction test passes unchanged with its one real reducer request. Other
focused tests are still running. Three obsolete review fixtures now use allowed
recall plus actual source and expect incomplete child review to remain unfinished;
the owner guidance assertion follows the existing incremental extension path.
These checkout edits do not change the still-running v38 app. No installer or
launcher promotion.

**v38 is in targeted validation; it is not yet accepted.** The later v37
ordinary Continue `mw1fu809glctp2` finished naturally `needs_review` in
15m47.702s. Its configured provider recovered from one real HTTP429 after the
normal 60-second retry. The remaining failure is therefore not just provider
availability: Spark never registered coverage for requirements 19/20, and
delegated that owner-only action to Mia. Einstein completed after reading only
582 of 1,335 current source lines. The parent correctly rejected that partial
review. Strict proof remains false at
`tests/.tmp/live-modal-qa-continue-1793755689709/proof.json`; its terminal summary
and public evidence retain all four natural outcomes and successful cleanup.

v38 adds `operation: "extend_verification"` to the existing owner contract tool:
only new checks/links are supplied, while the server preserves the canonical
task and prior checks. Exact retries reuse the existing version. The designated
final reviewer now uses the same source-evidence authority before handback and
receives precise missing-page feedback in its own context. Ordinary unrelated
consultations keep their existing completion policy. No new controller, task
ledger, weakened acceptance or provider/model override was added. Full v38
build/regression and one ordinary same-task continuation are still required.
The v37 results below remain historical evidence, not v38 acceptance.

**v37 build/statics/full regression passed; live QA remains incomplete.** Do not
promote a launcher, build an installer, publish or ask the user to test yet.
Version remains 2.4.0. Preserve the extensive authorized working tree on
`fix/run-evidence-review`.

Latest: v36 ordinary live closure and supplemental UI passed, but its completed
full suite had3131tests/3123pass/4fail/4environment skips, unchanged inputs,
1037.27s. All four failures came from the two diagnosed message/limit-precedence
issues below. v37 corrects only two runtime files (`llm.ts`,
`runLoopCompletion.ts`) and strengthens three affected test files. The existing
delegation-budget and run-loop-trace tests remain byte-identical. Focused84/84
and TypeScript/checkJs/lint/diff passed. Freeze:
`tests/.tmp/v37-stagnation-reason-freeze.json`.

v37 build84160 and statics41038 exited0. Stage
`.release/relay-harness-consolidation-preview-v37` has BUILD_ID
`dyZqz2zwLapTXWXF5wfoV`, all527 build inputs matched, digest
`3a609d3dd827191f4f71eb8bfe4b3eadd10954203b060e3d657fd6d42593c0ee`;
build56.765s. checkJs, full ESLint and diff checks passed. Full suite92150
finished and was collected with exit0: 3131 tests, 3127 passed, zero failed or
cancelled, four environment skips, 1042.376s. Skips are Windows symlink creation
permissions and POSIX permission behavior; they are not reported as passes.
Both source and test manifests are unchanged. Proof:
`tests/.tmp/consolidation-full-suite-final-v37-proof.json`. Frozen518source
digest `3536a1a4137ae54537627aebe4d013094646eaf0bb0f5de1dc1f68e0e4b0c041`;
600tests/scripts digest
`ad326ae37b5a9294574c9b8f8a97f181d2fbc5a6d9362b64cbde590a55d8a3f4`.
Root independently reviewed the tiny runtime delta; final_ui review CLEAN.
The ordinary NEW modal QA task after completed v36 retains pinned
original18criteria/8checks plus two real modal findings. Root reviewed and
authorized ONE live task against the exact v37 build and scratch driver SHA
`dbea7306ed131e1f3ff2600fd666df8e7be56f0a38d08949bdb8ab868d4c4666`.
Final PREPARE_ONLY proof: `tests/.tmp/live-modal-qa-followup-1793754155750/proof.json`.
This is preparation evidence, not a successful live run. Original history and
existing files/checkers stay immutable; genuine new authored verification files
need exact current-family journal/settled artifact provenance. No manual fixes.
Public launchers still point to v3; no installer/release/publication.

The authorized new v37 QA task ended naturally failed on provider429:
session96768 was collected exit1; Node59672 belongs to that finished driver.
owner `mw1ey2c7mk12yh`, task `mw1ey2c83tgvlx`, proof directory
`tests/.tmp/live-modal-qa-followup-1793754196826`. The normal API created a new
task and retained the original18 criteria/8 checks and required final reviewer,
then added the two modal requirements. Mia worker `mw1f02xnqn8dky` made two
journaled HTML edits (receipt close handler and modal stacking). First
verification passed11/11 checks but covered18/20 requirements, correctly
remaining unfinished. Both Mia and owner exhausted their normal60/120s retries.
The provider reported TPM limit130000000/current usage1546416007, not Relay
request-budget exhaustion. Owner duration11m23.083s; no deliberate Stop or
cleanup Stop. Original18/18 independent Chrome checks passed on actual edited
HTML SHA `244e8141600321bd3fe9857ab921dca098eb453cbf7ff747722dae4f4f7013d7`.
No Einstein review or current owner verification exists for this new task; all
strict task/artifact acceptance flags remain false. Historical records, pinned
tests, unrelated files, settings and credential cleanup passed. Exact whole
workspace equality is false solely because a real journaled browser screenshot
was added; scoped workspace preservation passed. No manual product fix,
acceptance waiver, seeded run or extra QA attempt. A separate native modal
diagnostic examined the actual settled file without changing this failed
proof or claiming task completion.

Separate native artifact diagnostic passed4/4 (both dialogs at1281px and360px):
Close received a real pointer event and closed, a separately reopened dialog
closed with Escape, and geometry/hit tests proved the right edge and Close
control were visible above the drawer. Proof:
`tests/.tmp/coffee-modal-failed-artifact-diagnostic-1793755004371/proof.json`.
The original completed-task observer remains pinned/unchanged; a separate entry
requires the real failed/settled source record and reuses its unchanged browser
assertions. Both task/artifact acceptance flags stay false; this diagnostic
passes only its four UI observations. All four before screenshots were visually
checked by final_ui, and root checked the desktop and360px receipt images.
Actual HTML/proofs/testers remained unchanged; the browser was closed. The
remaining missing evidence is final Einstein review and owner acceptance after
the provider becomes available, not either reproduced modal defect.

Single minimal availability probe subsequently returned HTTP200 in2237ms,
9input/5output tokens, no retry/history/tools/app run. All credential/settings
and source-proof cleanup checks passed. Proof:
`tests/.tmp/nvidia-availability-once-1793755392911/proof.json`. This is not proof
of long-request capacity. Root reviewed and authorized ONE
ordinary Continue of failed v37 owner `mw1ey2c7mk12yh`, same task/pins/models,
all20requirements, actual earlier Mia writes, current final Einstein review and
owner source/full verification. No required new edit merely to satisfy a test,
no fabricated completed worker, no custom repair steering, no automatic retry
of the whole attempt. Reviewed driver SHA
`6206441f79f0d2482f31f88cc272b74cdd21a6170666136894a9b50174a1fe01`;
PREPARE_ONLY `tests/.tmp/live-modal-qa-continue-1793755633601/proof.json`.
Live admission is confirmed: session33557/Node65316, output
`tests/.tmp/live-modal-qa-continue-1793755689709`, new owner
`mw1fu809glctp2`, attempt2 of task `mw1ey2c83tgvlx`, previous owner
`mw1ey2c7mk12yh`, resume_bound1, same models/workspace/criteria. It is running;
do not claim completion or promote launchers before its strict checks finish.

Concise current validation report: [HARNESS-VALIDATION-2026-11-04.md](HARNESS-VALIDATION-2026-11-04.md).

The actual same-task continuation `mw1881k202nbvu` ran for 73m02.5s, with
628 family model rounds, 1,048 tool results, 226 compactions and 14 real Mia edits.
The final unchanged artifact passes all original 18 independent Chrome checks,
but Spark repeated review after all deterministic completion obligations were
current and satisfied. Its eleventh request incorrectly claimed no final review
had completed. Root ended this confirmed reproduction through ordinary Stop;
by dispatch time the twelfth review was active. This is **deliberately aborted
FAILED**, not a natural terminal pass. Strict driver exit1 (`stopped` versus
`completed`) remains unchanged. Stop ACK266ms/family settled267ms; all seven
preservation/cleanup flags passed, no running family, settings restored and
credentials removed. Proofs: `tests/.tmp/live-v32-task-continue-1793742901090/`
(`proof.json`, `terminal-metrics.json`, `deliberate-stop-proof.json`).

Two confirmed corrections are authorized in existing components:

- `final_regression`: the brief durable checkpoint drops completed review and
  verification facts, keeping only recall handles while old pending guidance
  survives. Retain bounded canonical current review/verification facts and exact
  recall IDs in the existing context projection, including brief mode. Reuse
  existing freshness/source authority; do not auto-complete, infer approval or
  weaken evidence requirements.
- `live_repair_diagnosis`: extend existing coding-review applicability to
  structurally designated, source-only final code consultations. Ordinary or
  mixed research still uses Jev; historical .88 concerns/statuses remain intact.
  No new controller, schema or probability threshold.

Both corrections are independently reviewed and frozen. Closure/context tests
passed 99/99; applicability tests passed 42/42, with TypeScript and static checks.
The actual v33 recorded-context reconstruction retains the exact tenth review,
handback message, current source fingerprint and verification for 348 additional
estimated tokens. This is a reconstruction, not a new successful model run.
Freeze proofs: `tests/.tmp/v34-closure-freeze.json` and
`tests/.tmp/v34-final-source-review-proposal/freeze.json`.

Root has started the v34 staged build, full serial suite and final statics using
`tests/.tmp/build-consolidation-v34.py`, `full-v34-audit.py` and
`v34-final-static.py`. Runtime/tests must remain unchanged during validation.
`final_ui` has prepared a normal same-task Continue using the exact app prompt,
without coaching, forged status, criteria or artifacts. Build and statics passed:
stage `.release/relay-harness-consolidation-preview-v34`, BUILD_ID
`FAjCNt7pUU57Wygnz0bfZ`, 527 matching inputs, digest
`8949acf3af08365e0212a97276f6ac0c859b9caac5a979af8ec7ce2aa8fbd1ad`.
Full serial suite session98019 finished/collected exit1: 3,104 tests, 3,099 pass,
one import-cycle failure, four environment skips; source/test manifests unchanged.
One actual Continue was admitted: owner `mw1bmsqgaqgg9s`, same task
`mw16mf0j37ty85`, attempt3 after `mw1881k202nbvu`. Proof directory:
`tests/.tmp/live-v34-closure-continue-1793748632747`. It retained a current prior
Einstein review through actual brief compaction and dispatched no new children.
However it repeated seven passing verifications on unchanged source and did not
finish. Root authorized ordinary Stop after this concrete reproduction: ACK28ms,
family settled135ms. Preserve deliberately aborted FAILED. Cleanup is complete:
no running family/processes, settings restored, credentials removed. Only a
new journaled browser screenshot changed the unrelated-workspace manifest;
the original strict false flag remains in the failed proof, with provenance
explained separately in `terminal-summary.json`. No original files changed.

The full suite found a static import cycle through context -> coding orchestration
-> local model management -> tools. Root has corrected this by loading model
management only inside its existing async dispatch, rechecking cancellation and
then validating pinned configuration. The unchanged import-cycle test passes.
No cycle-test exception or duplicated review authority. Separately, actual-context reconstruction confirms both exact
review pages and the no-blocking-defects finding survived before the repeated
verification: `tests/.tmp/v34-current-findings-1793749223584/projection-proof.json`.
The actual progress replay found changing generated order times in passing DOM
samples, followed by recalls of each new verification receipt, repeatedly reset
the stagnation allowance. Both full review pages survived in the model request.
Freeze is released. `final_regression` is implementing a narrow existing-policy
fix: derived receipt input-version fingerprint; typed passing-assertion outcome
projection; exact scoped verification-receipt page identity; conditional final
delivery guidance. Raw evidence and failed/partial checks remain intact. Six new
regressions pass. The wider affected group passed161/161; final focused tests
passed26/26 after fail-closed hardening. TypeScript/checkJs/lint/diff passed and
independent review is CLEAN. Freeze: `tests/.tmp/v35-progress-freeze.json`.

v35 stage `.release/relay-harness-consolidation-preview-v35` is built, BUILD_ID
`Geog3ym0ZT09BfoiLgx7V`, 50.524s. All527runtime inputs match, digest
`5356d79b19820dc62df548c1384b8db9b3edd76db895bb4d02acb1b8f8867156`.
Build10111/statics77035 finished/collected exit0. Full serial suite17233 finished/collected exit1: 3,110 tests, 3,105 passed, one wording-only benchmark failure, four environment skips, zero cancellations; 1,053.075 seconds. All518source and599script/test inputs remained identical. Proof: tests/.tmp/consolidation-full-suite-final-v35-proof.json.
Root authorized ONE actual ordinary attempt4 Continue using independently
reviewed `tests/.tmp/live-v35-closure-continue.mjs` (SHA
`9d89118f021913a6d0cf2626141f2e642311ab3032809c21008576637e341b9d`)
and v34 failed proof. `final_ui` owns launch/observation/cleanup, no steering or
new QA scope. The exact app Continue prompt, same task, original18 criteria,
native checks, model pins and historical failures remain. Only newly created,
proven native browser observations may extend the workspace; existing unrelated
files and test pins must remain identical. Runtime and tests are frozen again.
No closure, artifact or whole-task acceptance has yet been established for v35.
Actual attempt4 has ended: owner `mw1ct7r8r0vx2m`, task
`mw16mf0j37ty85`, previous `mw1bmsqgaqgg9s`, work key `mw16mez63x4fj2`.
Driver session72149 was owned/collected by `final_ui`; output
`tests/.tmp/live-v35-closure-continue-1793750610143`. No new QA message or steering.
Initial resume verification was automatic (not model latency); first model tool
batch arrived54.723s after admission. Final: natural needs_review, strict driver
exit1; 9m14.630s,20rounds,38tools,19compactions, no edits/children. Actual NVIDIA429
waits60+120s recovered. All8cleanup/preservation flags passed,0running/processes,
credentials removed. Original18/18 Chrome checks passed on unchanged HTML.
Current gate audit: finalReviewEvidence.complete=true, ownerSourceReview=null,
owner verification current/passed/coverageComplete all true. The model's complete
public final answer delivers the HTML link and11passing checks/18covered, with
explicit unverified limits. Preserve this FAILED proof; it is not a closure pass.

Confirmed next lifecycle defect: `llm.ts` latches closingStatus=needs_review on
stagnation, then copies that status after the final no-tools answer without
calling ordinary `evaluateFinalAnswer`. Thus valid final delivery cannot clear
the earlier status even with current gates. After full-suite completion and actual
cleanup, root thawed source/tests and authorized `final_regression` to reuse
`evaluateFinalAnswer` in a recorded-only mode. Only a complete, nonempty,
no-tools closing answer caused by typed stagnation is eligible, and it must have
a positive current artifact-verification receipt under the existing role policy.
No-contract/no-artifact research cannot be promoted merely because closing prose
exists. Missing gates, pending steering, required new Jev review, unknown
operations, Stop, budget/provider failures and unsettled resources remain
incomplete. No new verification/review/action dispatch or recovery loop.
The final execution freshness and cancellation fences remain unchanged.

The suite has one wording-only benchmark failure so far: `inspection-loop`
recognizes two old role-guidance substrings that the new PROGRESS_CORRECTION
unnecessarily paraphrased. Restore those exact runtime sentences after thaw;
leave the benchmark unchanged and retain the new conditional delivery guidance.
v36 runtime and tests are frozen: `tests/.tmp/v36-recorded-completion-freeze.json`.
Root and final_ui independently reviewed the patch. New production-loop fixture
passed21/21, including genuine empty scope verification, actual approved handoff,
current source/review gates, terminal mutation, Stop and exhaustion. The original
affected run was88/90; two new fixture setup failures remain in its old log and
the entire corrected21-case file passed. Additional closing/resource/unlimited
budget tests passed7/7. TypeScript/checkJs/lint/diff passed. No aggregate full
suite pass is claimed from these groups.

Build session2939 finished/collected exit0 in71.917s: stage
`.release/relay-harness-consolidation-preview-v36`, BUILD_ID
`ERFUjLxUY7Ac2yO1-VGrJ`, all527runtime inputs matching, digest
`7481b346cfafd60d4ab1a1005db84e8debae8ca3c8992afb713516edd0f50df4`.
Full serial suite60503 is running. Final statics62416 finished/collected exit0.
Full suite froze518source files (digest
`b0628ccf52ded4aa39a953501029027a82e038566c6790b7a03fb01b2bf3c90d`)
and600test/script files (digest
`786262eda71cc1b37572b75d4c9a67182af0ce0d4d83dcf36a8a586771b10f48`).
`final_ui` prepared the exact ordinary attempt5 Continue from natural v35
needs_review, preserving old proofs/task/profile/model/artifact/test pins.
Syntax/PREPARE_ONLY and independent driver review passed; final driver SHA
`3027be1ada4990a46c03308de5994051b58d2bede03c19a08a82ef6c417fc20b`.
Root explicitly authorized ONE ordinary Continue on this exact build. Approval
review accepted the existing user consent. It is now actually running:
`mw1e2ig9g7798p`, same task `mw16mf0j37ty85`, attempt5 after
`mw1ct7r8r0vx2m`. `final_ui` owns exec40013/Node35904 and cleanup; output
`tests/.tmp/live-v36-closure-continue-1793752723286`. No steering, new QA prompt,
manual artifact change or retry. Runtime/tests stay frozen. Natural completion,
settled UI, strict18/18 browser checks and cleanup remain pending.
Public launchers still point to v3.

The running v36 suite has two diagnosed failures so far (around test1881):
`delegation-budget` correctly keeps a research consultation incomplete, but the
new ineligible-summary message incorrectly invents artifact duties; preserve its
original repetition reason instead. `gmail-run-progress` final allowed batch
correctly reports budget_exhausted under the new explicit precedence, while the
old fixture expects needs_review. Its20call/20result/one-closing assertions must
remain. `final_regression` has a root-approved tiny correction for AFTER thaw:
retain candidate.finalReason until true completed acceptance; no-artifact/role
ineligibility returns the original reason; substantive stale/failed evidence
keeps precise ordinary verification diagnostics. Update only the Gmail status
expectation and assert its actual attempt-limit reason. No edits yet: suite and
live v36 remain frozen. v37 wrappers are prepared, not launched.

Actual v36 ordinary Continue naturally COMPLETED in7m18.590s:25model rounds,
37tools,21compactions, no new children/edits/retries/cutoffs. Current source
coverage1329/1329, prior required review current, owner verification passed/current
with full18requirement coverage. Independent original18/18 Chrome checks passed.
All history/pins/settings/workspace/credential/cleanup flags passed; no active
family/processes. Driver exit0 and closureRegressionPassed=true. Known modal QA
still makes artifactAcceptancePassed/taskAcceptancePassed=false. Proof:
`tests/.tmp/live-v36-closure-continue-1793752723286/proof.json`; compact public
`terminal-summary.json` alongside it. The actual path was an ordinary final
answer BEFORE stagnation (no run.guard/run.closing), not a live recordedOnly
branch demonstration; the changed branch is covered by21production regressions.

The original expanded screenshot raced artifact auto-open and shows Code & files;
preserve it without claiming Team visual evidence. Original collapsed Team
capture genuinely shows Recorded/Run completed/Done. Supplemental actual-record
read-only UI verification passed5/5 with expanded/collapsed/result images:
`tests/.tmp/actual-v36-closure-ui-1793753406036/proof.json`. No credentials/model
calls or new runs; original/copied evidence unchanged. Root independently viewed
the original completed Team and working website. The app link returned200 and
rendered real HTML in an isolated native renderer at the OS-open boundary; this
does not claim the user's default OS browser was launched.

Additional real Chrome diagnostics found an OPEN artifact defect: the receipt's
close button receives the native click but has no handler; Escape works. The
cart drawer also overlaps both modals. Proof:
`tests/.tmp/coffee-modal-hit-diagnostic-1793747955702/proof.json`.
The original 18 scenarios do not cover this. First validate ordinary closure;
then send these genuine findings as a normal repair follow-up. A closure pass
alone is explicitly not whole-task/artifact acceptance or launcher promotion.

Frozen v33 stage remains byte-identical across all527runtime inputs:
`tests/.tmp/v33-terminated-stage-integrity.json`. Its full regression passed
3,083/3,087, with four environment skips and zero failures; this does not
override the failed actual whole-task test. Actual cloud429 recovery occurred
four times with60s waits and later real progress. User explicitly approved the exact
coffee-demo/history/bot-config egress to NVIDIA/Ollama Cloud/Jev; do not ask again
for the same scoped validation. Public launchers still point to accepted v3.

## Validation history — 3 November 2026

The dated milestones below retain intermediate states and superseded plans.
Use the current checkpoint above for ongoing work.

Current frozen candidate v33 is built, BUILD_ID `YS2MFaheO5Qxx6jKwHBuD`, stage
`.release/relay-harness-consolidation-preview-v33`, build/bundle 101.767s.
All 527 runtime inputs match, digest
`d8082417f63cfe4cb5a372ac3a61d85ec0970b40f3203f56d250df2b27204b01`.
Build session1157 and final statics34785 completed/collected exit0; checkJs,
full lint and diff check passed (`tests/.tmp/v33-final-static-proof.json`).
Full serial regression session87277 completed/collected PASS: 3,087 tests,
3,083 passes, zero failures/cancellations, four environment skips, 1,142.361s.
Three skips require Windows symlink privileges; one is POSIX-only permissions.
All manifests unchanged, no retries. Proof:
`tests/.tmp/consolidation-full-suite-final-v33-proof.json`. Source518files digest
`dd69e5042e64447af55ed7419659436716a6103af2ace7ba530fac4a99f10b35`,
tests596files digest
`a3ac87cded5ca4a20e9409758309300664c62082264099253a7a2a13fcbe8b73`.
All runtime/tests frozen. `final_ui` is explicitly authorized for ONE ordinary
Continue of SAME v32 task using reviewed `tests/.tmp/live-v32-task-continue.mjs`
and original `tests/.tmp/live-model-capability-1793740209635/proof.json` on this
exact build. No manual repairs, unlocks, contract changes or automatic retries.
If naturally successful/cleaned, it will run prepared production-gate observer
and actual completed-record UI; if failed, preserve/report instead of retrying.
No user-ready launcher, installer or publication yet.

The first actual Continue launch was rejected by automatic approval review
BEFORE process creation, citing insufficiently specific authorization for
task/workspace context sent to NVIDIA. No attempt2, Electron process, credential
copy or inference started; prior owner/proof remain unchanged. The rejection
explicitly permits read-only checks to establish authorized/low-risk scope
before a fresh approval review. `final_ui` is preparing that scope evidence
(test-only task lineage/workspace, no personal memory or account bindings,
endpoint hosts, credential fallback). It must not retry or use another launcher
without root's assessment of that evidence; if still blocked, explain the exact
auto-review rejection and ask the user for explicit approval. Local full suite
continues unaffected.

The read-only scope audit is complete:
`tests/.tmp/v33-blocked-launch-scope-proof.json`. All 32 conversations map to
five coffee-demo task histories; there are no personal memories, procedures,
project knowledge, Google accounts/bindings or unrelated chats. Current task has
two runs and no attachments; historical attachments are demo browser/image
outputs. Destinations are inference-api.nvidia.com (Spark/Mia), ollama.com
(Einstein) and api.typesafe.ai (Jev). Real saved bot instructions and local paths
remain configuration; normal tool access is not an OS sandbox.
ONE renewed direct approval request with these new facts was also rejected:
the review still requires explicit consent to send demo sources/history/bot
metadata to those three destinations. No new attempt or process started.
The user has now EXPLICITLY APPROVED the exact request via
request_user_input_async: "Ano, schvaluji tento živý test". The question named
demo HTML/images, this task's history, bot configuration and all three hosts.
Root instructed final_ui to launch the one previously scoped ordinary Continue
through the same direct command, using this explicit consent in approval review.
Approval review accepted that consent. A first shell command failed before Node
because this machine's PowerShell Out-File module is broken; direct Node launch
without shell redirection then succeeded (no extra model attempt).
Actual run `mw1881k202nbvu` is RUNNING, same task `mw16mf0j37ty85`, attempt2,
previous `mw16mf0hwbk2iv`, exec session57496, Node PID54236. Output:
`tests/.tmp/live-v32-task-continue-1793742901090`. Admission preserved all
original prefixes, pinned models and full Mia snapshot; no steering or retry.
Final_ui owns its natural outcome, cleanup and subsequent actual UI acceptance.
Local regression is now complete and passing; no launcher or success claim
before whole-task acceptance. In the actual continuation, the third Einstein
consultation passed the current full-source evidence gate, then reported an
Add-to-cart quantity-cap defect. Spark dispatched Mia without operator steering;
she made three journaled edits and passed all ten declared checks. The next
Einstein review found a cents-rounding discrepancy between the cart and stored
orders, including rejection on re-import. Spark dispatched another Mia repair.
These are real artifact changes in the same task, not replayed or seeded results.
The prior review's source-version evidence is invalidated by later edits.
Natural completion, final current-source review, independent browser acceptance
and completed-record UI verification are still pending.

The same live run has now exposed another confirmed role/evidence mismatch.
Fifth final reviewer `mw19lnx62659u7` read all 1,327 current lines but Jev
received only 320 distinct lines from read results plus search snippets,
`deterministic_checks:null`, no task objective and no structured acceptance
criteria. Its generic unsupported-completion concern (.88) is understandable
for that transmitted data, not proof of a specific defect or a proven false
positive. The run stayed `needs_review`; Spark naturally obtained a sixth,
qualified completed review and continues. The fifth judgment remains immutable.
Read-only diagnosis and exact request hashes are in
`tests/.tmp/live-v32-task-continue-1793742901090/reviewer5-advisory/diagnosis.json`.
Root's intended correction, AFTER natural terminal/frozen validation: extend
existing coding-review applicability only to structurally designated source-only
final consultations. Keep research/mixed evidence on Jev; preserve historical
concerns, full-current-source checks and owner verification. Do not declare the
known mismatch resolved merely because a later wording passed. No source change
has yet been made, and the actual v33 run must settle naturally first.

Later live progress (about 54 minutes into the same continuation): Mia
`mw18uhcti3fst1` completed after 1,173s, nine edits, 133 model rounds,
194 tool results and 56 compactions. Actual NVIDIA 429 waits of 60 seconds are
recorded at 22:22:47.876Z and 22:38:57.459Z, with subsequent real progress.
The sixth Einstein `mw19q52lexn9ga` completed with qualified source findings.
Spark then chose another real repair: Mia `mw19vlzw3o5nje` completed two edits
in 140s to validate persisted orders and compare IDs. Current artifact now has
SHA prefix/suffix `c16f36af…dd59fb1`, invalidating earlier review hashes. The
seventh Einstein `mw1a0k1040kp1p` ended `needs_review` after 51 rounds/109 tools
and repeated inspections, explicitly admitting missing current source portions.
Owner remains running naturally. `live_repair_diagnosis` is checking this
second incident read-only for model failure versus a concrete context/guidance
defect; no new code, Stop, manual repair or retry is authorized while frozen.

Later decisive finding: production snapshot
`tests/.tmp/v33-current-gates-1793747004848/proof.json` has complete/current final
review, no missing owner source, and fresh passing full-coverage verification on
the unchanged `c16f36af…dd59fb1` artifact. Reviews nine and ten completed. Yet
owner dispatched an ELEVENTH review `mw1amp9ahmuk3a`, with call
`mw1amhdnd4qfh4_0` claiming "No final Einstein review was completed previously".
Root therefore authorized ONE ordinary Stop to end this reproduced failed
validation. This supersedes the earlier natural-terminal-only waiting rule:
the result must be recorded as deliberately aborted FAILED, never natural pass.
`final_ui` owns Stop acknowledgement, cleanup, original evidence preservation
and release of the checkout freeze only after cleanup. No successful-record UI
or weakened success assertions may be used on the failed attempt.
`final_regression` now diagnoses canonical ready facts versus actual owner
context/compaction/recovery projection, read-only until a concrete defect is
established. `live_repair_diagnosis` prepares the separate narrow coding-review
applicability patch under `tests/.tmp` ONLY; it has not been applied.
The seventh review's paging/guard was correct; its separate audit does not
justify weakening source coverage or adding a new retry controller.
Scratch v34 build/full/static wrappers are prepared but not run:
`tests/.tmp/build-consolidation-v34.py`, `full-v34-audit.py`,
`v34-final-static.py`. No launcher/installer/publication promotion.

The Send now correction is implemented:
preserve the cancelled result and terminationProof, append the original
cancellationReason to model payload/detail. Existing assertion is strengthened,
not relaxed. Consultation test retains owner/history assertions and checks the
exact separate advisory delivered to the parent. Focused 51/51, native Chromium
Stop/resume/unknown-cleanup 3/3 and statics passed:
`tests/.tmp/v33-cancellation-proof.json`.
Provider cooldown correction is implemented in the three existing model
transports, watchdog and model-stage callback. It preserves two retries/request
metering and Stop/deadline; respects Retry-After, uses 60/120s transient429
fallback and fails explicit hard-quota codes. Final affected tests67/67 and
TypeScript passed; source freeze proof `tests/.tmp/provider-retry-source-freeze.json`.
Controlled local HTTP tests include an actual11s advertised wait, absent-header
fallback cancellation in all three adapters, full lifecycle Stop, shared budget
and single file action after retry. These are not external NVIDIA recovery proof.
An initial lower-level Stop fixture failure is retained; final test uses the
actual executeRun/stopRun lifecycle rather than changing product behavior.
Independent reviews passed. No new source/test edit while validation runs.

Latest frozen candidate v32 failed acceptance, BUILD_ID `mUrmFUv3c5-Cth2mE2PdP`, stage
`.release/relay-harness-consolidation-preview-v32`. Build/bundle passed in
72.054 seconds; all 526 runtime inputs match the stage/checkout manifest,
digest `dc9272adc596d3d4eece42f6dd4bf0c1fe9472033104f432f93fa5b51b19e4d8`.
It retains settled Stop receipts through command, project-check, native-browser
and independent-artifact verification. Cancellation is unsuccessful; remaining
checks do not start. Native teardown must be proven before returning cancellation.
Unknown termination remains unknown, and the old v31 row is unchanged.
The second correction keeps fulfilled consultations completed under uncertain
Jev advisories, retains that advisory in the parent's handback and excludes its
claims from automatic learning. Strong concerns and owner evidence gates remain.
Both changes passed independent review. Native command Stop/resume 2/2, browser
Stop/resume/unknown-cleanup 3/3, native scenarios 29/29 and statics passed.
Focused verification had one Windows EPERM rename in an unchanged test; its
original failure is retained and that unchanged file passed 7/7 on one rerun.
Consultation focused tests passed 88/88 plus final wording recheck 8/8.
Proof: `tests/.tmp/v32-verification-final-proof.json`.

Full serial regression session `12587` completed/collected: 3,069 tests,
3,063 passes, two failures, four environmental skips, zero cancellations,
1,079.904 seconds. All 517 source/package and 595 test/script inputs unchanged.
Proof: `tests/.tmp/consolidation-full-suite-final-v32-proof.json`.
The failures are a stale consultation negative-lean expectation in
`run-outcome.test.mjs:242`, and a real Send now regression: preserved cancelled
tool receipts omit the original interruption/incomplete-effects warning.
`final_regression` is authorized to fix only the dispatch reason and affected
tests, preserving termination evidence and the existing steering assertion.

Actual original-fixture model session `3026` also completed/collected exit 1:
root `mw16mf0hwbk2iv`, task `mw16mf0j37ty85`, output
`tests/.tmp/live-model-capability-1793740209635`. It naturally FAILED on NVIDIA
HTTP 429 TPM limits, first Mia then Spark, after 13m15.467s. Mia made 15 real
edits; independent Chrome progressed 16/18 → 17/18 → 18/18. No final Einstein
review or owner verification occurred, so this is not a successful whole task.
Owner seven rounds/three compactions; Mia 97 rounds/34 compactions. All cleanup
and original-preservation guards passed. No Stop, manual repair or retry.
Proof SHA256 `e46c96570a8657dd1fd2edd3ed6b28ab82dd83946e0f1177df16a9342c1ca925`.
`live_repair_diagnosis` has completed the read-only cooldown diagnosis and is
implementing the correction described above; no new model request is authorized
yet. Checkout freeze is released, while the
staged build and failed receipts remain immutable. `final_ui` still has the
supplemental production evidence observer and successful-record native UI check
prepared for an actual completed task. No launcher, installer or publication.

Latest status: whole-task acceptance is still open; do not ask the user to test
an unfinished candidate. v27 naturally ended `needs_review` after 93m37.770s:
Spark continued unchanged inspections after completed/APPROVE fourth Einstein
and its own current-source/full-coverage passing checks. Three Mia workers made
57 journaled edits; unchanged final artifact passes independent Chrome18/18.
Family771rounds/319compactions, no injected retries/cutoffs/forced packing or
operator steering. All eight runs settled; all seven cleanup/original checks
passed. Raw driver exit1 retained. Proof:
`tests/.tmp/live-model-capability-1793730787119/v27-terminal-summary.json`.
Owner closure diagnosis confirms retained completed-review/passed-verification/
source facts. The final repeated inspection stop is genuine, not the earlier
four-page cap or a plan gate. A separate completion conflict is proven:
`finalReviewEvidence` treats harness-generated Jev `review_answer` as a forbidden
consultation action. This gate would reject the actual completed final review.
v31 now fixes only that distinction in `finalReviewEvidence.ts`, including the
four exact provenance-bound internal Jev/output/stream/learning pairs. Every
durable operation and model-requested forged pair still fails the unchanged
policy; no tool catalog expansion. Affected90/90 and statics passed, independent
review clean. Actual backup replay correctly still rejects the last reviewer:
1,203/1,455 lines, missing273–469 and800–854; all reads follow the real latest
command, no later invalidation. Canonical rows/status unchanged. Proofs:
`tests/.tmp/v31-advisory-validation.json`, `tests/.tmp/v31-recorded-advisory-proof.json`,
`tests/.tmp/v31-review-boundary-proof.json`.
v31 build session17654 passed48.452s: stage
`.release/relay-harness-consolidation-preview-v31`, BUILD_ID
`uaSuR4G0L815O4JN3BAmd`,526matchingruntimeinputs/digest
`d0f8a321f761e609d3c4153b73581b6f9bd19f54e56d248025e9a5a853454012`.
Fullsuite72989 completed and collected:3059tests/3055pass/0fail/4environment
skips/0cancelled,1071.395s. Three skips Windows symlink privileges; one POSIX-only
permissions. All source/test manifests unchanged, no retries. Proof:
`tests/.tmp/consolidation-full-suite-final-v31-proof.json`.
The v31 suite and actual trial are finished; its frozen stage remains immutable.
Source changes may now address the next proven defect below.
Before:517runtime digest9398825be4b9b7cd66172cef078c5e241ca255ff8d5649ff4d143953608d8c71;
592tests digestc694eb1e80dfda23d59d34ce15894a2d9b9ec79d2acdd5c3760c922152e85a42.
One ordinary actual-model Continue was admitted, session58010; output
`tests/.tmp/live-preserved-task-continue-1793737580120`; run`mw15251kd3sgo0`,
same task`mw1101houzckvo`, previous`mw1101hnua2hll`, original workspace/models/
criteria preserved. Spark repaired its current-source coverage, passed fresh
verification, then the gate rejected incomplete prior reviewer coverage and
Spark itself requested a new complete read-only review. New reviewer returned
import/reset findings; Mia dispatch then correctly refused a changed connection:
scratch bridge had restored only Spark, leaving copied Mia local/glm-5.3-flash
instead of pinned nvidia/openai/openai/gpt-6.1-sol. All other bot fields match.
Confirmed test setup defect; no product policy change or midrun setting/artifact
fix. Root authorized ordinary Stop; ACK34ms/family302ms, owner stopped and
reviewer needs_review. Cleanup passed; independentChrome18/18, original artifact/
history/testers/installed config preserved. Original failed proof retained.
Scratch offline gate audit also needed a Windows --import file URL; corrected
separate audit still says incomplete review. Both scratch fixes reviewed clean.

Root explicitly authorized ONE corrected normal Continue after that diagnosis.
Session61773, output`tests/.tmp/live-preserved-task-continue-1793738562014`,
root`mw15mpbq2lzz1p`, SAMEtask`mw1101houzckvo`, previous`mw15251kd3sgo0`.
Before POST the full current Mia snapshot matched the pinned one after normal
API model selection; reviewer unchanged. Driver SHA
`0fb7673b6c835f5af100375f4555d66a8c97a9945d3de63f3809d45aff810d42`.
The corrected trial naturally FAILED as `needs_review` after 222 seconds,
17 model rounds, 24 recalls, 10 source reads, five verify calls, two browser
calls and zero new workers. First verification passed; three later calls were
blocked by prior stopped operation `6f256224-292c-4407-85e4-13b64ec379a5`.
Its Windows job was settled but orphan recovery recorded `remote_outcome_unknown`.
The resume `{}` and normal `{outputs: [...]}` calls have different fingerprints,
explaining why only the former ran. Do not manually unlock or change that ledger.
Independent Chrome passed 18/18 with unchanged HTML, but final review remains
incomplete and owner findings unresolved. Both copied bot profiles restored,
temporary credentials removed, family settled and original history/settings/
testers preserved. Proof and public diagnosis are in the same output directory.
`final_regression` owns the minimal lifecycle correction and real Stop/resume
regression; `live_repair_diagnosis` is separately investigating whether partial
Jev evidence wrongly changes a delivered consultation's execution status.
`final_ui` independently reviews the changes. No further model trial authorized.
The scratch ordinary Continue driver
`tests/.tmp/live-preserved-task-continue.mjs` is prepared and independently reviewed
clean. It preserves the same task/artifact/history/criteria, pins actual canonical
finalReviews, handles admission-cleanup gaps and checks actual model rounds.
Model launch was explicitly authorized by root after build and both independent
reviews; do not launch another attempt automatically.
Proofs: `v27-closure-gates.json` and `v27-closure-diagnosis.json` in the actual
trial folder.

Frozen v30 includes all three fixes below. Stage
`.release/relay-harness-consolidation-preview-v30`, BUILD_ID
`umNHfTzhnp5msmizsi9bE`, build/bundle34.382s, all526runtime inputs match
digest `a664ce9df3906f79b038768792e963902b751a18c4505b6647845eef40a8d460`.
Full serial suite session42011 was intentionally stopped for the above concrete
gate defect:1,064 completed,1,062pass,2environment skips,no observedfailure,
342.955s. NOT a full-suite pass. Source/test manifests remained identical and
owned process tree exited; freeze released. `tests/.tmp/v30-intentional-stop-proof.json`.
Before manifests:517runtime/package inputs
`99cd079a9956563d7b065b13ee276cae473a3acbd65057674f0fb94250ba5b8f`;
592script/test inputs
`0f0e665fd694f0b7f94a3840a703fceb4732325c981af11a2c62fb0a8f2d66a3`.
`final_ui` completed actual-record UI5/5 on a consistent copy of v27 terminal
failure on frozenv30: one Einstein/four assignments, truthful phase, collapse,
exact receipt10/10+18/18, actualHTML/api200 with unchangedSHA. Four captures
visually checked; all original/copy evidence unchanged,0new/active runs and
0leftover test processes. First two failed probes were diagnosed scratch
dynamic-import adapter errors; only adapter corrected and failures retained.
This is native UI validation, not whole-task success. No source edits/models.
Proof: `tests/.tmp/v30-actual-record-ui-summary.json`.

Frozen v29 includes a bounded older-finding index in fallback memory and a
consistent 32 KiB allowance for paged text restoration (separate four-image
allowance). Original journals, completion conditions, overlap/source checks and
stalled-episode counters are preserved. Focused tests passed 145/145 and 61/61;
actual-record replay and independent delta review passed. Build/bundle passed
in 50.932 s: stage `.release/relay-harness-consolidation-preview-v29`, build
`3qqy0NBbWyTOVw0CYthJp`, 526 matching inputs. See
`tests/.tmp/runtime-stage-v29-source.json`, `tests/.tmp/v29-actual-note-index-proof.json`
and `tests/.tmp/v29-recorded-recovery-proof.json`.

The v29 full suite was intentionally stopped after 673 completed checks
(672 pass, one environment skip, no observed failures), NOT a full pass. The
reason is a newly confirmed contract-context defect: consultation chats have
null local `agent_state.contract`, so their permanent context omitted thirteen
of the eighteen full requirements despite the canonical contract being present.
The narrow `lib/llm.ts` canonical lookup correction and
`tests/consultation-contract-context.test.mjs` are now complete and reviewed.
Affected149/149 and static checks passed; twenty-five captured prepared provider
requests preserve all18semantic criteria across actual compaction without
changing child state, canonical rows or read-only tool policy. Scripted provider
responses are not a real-model acceptance claim. Actual recorded old950-byte
block has0fullcriteria; corrected5318-byteprojection retainsall18 and scoped
recall for8checks/18coverage mappings. Proofs: `tests/.tmp/v30-contract-validation.json`
and `tests/.tmp/v30-recorded-child-contract-proof.json`.
The v29 test-owned tree was stopped and cleaned up without touching the actual
v27 model process. Inputs remained unchanged; freeze released. Proofs:
`tests/.tmp/v29-intentional-stop-proof.json` and
`tests/.tmp/live-model-capability-1793730787119/v27-reviewer-contract-context.json`.

v28 contains a narrow consistency fix: existing diagnostic report-path
normalization now also applies to typed command-check evidence inside
`verify_task`. All browser text/dates and saved evidence remain literal.
Focused 85/85 and static checks passed. Actual production verification ran the
unchanged eighteen-scenario Chromium checker twice, both passed; old progress
reported fresh/fresh, new progress fresh/not-fresh, original artifact unchanged.
Proof `tests/.tmp/actual-verification-progress-v28-1793733280820/proof.json`.
Frozen stage `.release/relay-harness-consolidation-preview-v28`, build
`vtv_1VzmfPrDT40RkEk9l`, build/bundle 60.944 s, 526 matching inputs; manifest
`tests/.tmp/runtime-stage-v28-source.json`. Full serial suite session 74319
finished: 3,050 tests, 3,046 passed, zero failed, four environmental skips,
zero cancelled, 1,011.047 seconds. All files unchanged and no retries;
before/after-manifest digests are
`27570162123dc3596641e85aa139f75d2ad84650b60810753c0b74e6d047cad3`
(517 runtime/package files) and
`53f3ef455ff18530584e38d3417046422ca84f237bfb65c13f4ec347ba1f879c`
(591 scripts/tests). Three skips require Windows symlink privileges, one tests
POSIX-only permissions. Proof and after-manifests saved, source freeze released:
`tests/.tmp/consolidation-full-suite-final-v28-proof.json`.

The actual immutable v27 team trial remains active. Mia naturally completed
after 2,444 s / 323 rounds / 33 mutations with 18/18 project and 10/10 native
checks passing. Exact 1,749-character final handback reached Spark untruncated;
41 working notes remain in history. Memory has zero nested old-summary headers
after 771 omitted messages. Einstein returned concrete source findings in an
exact 5,552-character final handback, and Spark dispatched Mia again to repair
them (worker `mw12o9xpx3oma8`), without operator intervention. This reviewer
result is needs_review, not acceptance. Root/full independent acceptance and
actual-record UI checks on v28 remain pending. No launcher
promotion, installer or remote publication.

Frozen v27: `.release/relay-harness-consolidation-preview-v27`, build
`txcbHCEEjNxs2h3bBD0Uj`, 526 matching runtime inputs, build/bundle 50.577 s;
manifest `tests/.tmp/runtime-stage-v27-source.json`. Focused 91/91 and all static
checks passed. Final full suite passed: 3,047 tests, 3,043 passed, zero failed,
four environmental skips, zero cancelled, 966.526 seconds. All 517 runtime/package
and 591 script/test files remained byte-identical; after-manifests saved and
freeze released. Proof `tests/.tmp/consolidation-full-suite-final-v27-proof.json`.
One matched NVIDIA trial is still underway on the immutable staged build.
Staged UI 7/7, six inspected captures, visible launcher and packaged cart 20/20 passed;
all test UI processes/runs cleaned up. Proof `tests/.tmp/v27-native-validation-summary.json`.
Actual model trial session 28218, output `tests/.tmp/live-model-capability-1793730787119`,
root `mw1101hnua2hll`, task `mw1101houzckvo`; driver/fixture/checks/reviewer unchanged.

v27 is under local validation for a confirmed native input race: the animated
cart button can move out of the target coordinate between location/press/release.
Eight baseline repeats passed; two of twelve passively instrumented repeats
failed with exact delivery traces. No input latency was injected and the original
HTML/check stayed unchanged. The fix waits for stable element identity/bounds
using the existing cancellable 50 ms polling before sending a single click.
Actual native scenarios passed29/29. The exact unchanged cart check passed20/20
(8baseline+12passive), final native value3 and exactly two plus clicks after
motion settled; no input retry. Source-level test used v26 Electron, not packaged
v27 yet. See `tests/.tmp/native-browser-scenarios-1793730552671/proof.json` and
`tests/.tmp/native-cart-race-v27-source-1793730529053/proof.json`. Then build
v27 and run one matched NVIDIA whole-task trial; no GLM retry.
Proof: `tests/.tmp/native-cart-race-v26-1793729977223/diagnosis.json`.

Frozen v26 regression candidate: `.release/relay-harness-consolidation-preview-v26`,
build `1IpuDpIuDTB_V5QmcJa7S`, 526 matching inputs, build/bundle77.28s.
It fixes another concrete inter-agent failure: every ordinary working note was
prepended to the final handback, then the prefix was clipped at4k/18k. Real
reviewers and Mia lost final obligations this way. `execution.runAnswer` now
selects the final response, retaining explicitly linked prose continuations and
ignoring synthetic post-run learning. Original notes remain in history; empty,
interrupted or tool-only final responses cannot revive an old verdict.
Focused84/84; final autonomy22/22 and static checks pass. Full frozen v26 suite
finished: 3,047 tests / 3,043 passed / zero failed / four environmental skips,
1,004.225 seconds. All 517 runtime/package and 591 script/test files unchanged;
final manifests saved and freeze released. Native UI7/7 and visible launcher
passed; workers API on an actual SQLite backup returned exact final responses
in279ms with notes/originals unchanged. No probe-created runs or leftover
Electron processes. Proof `tests/.tmp/v26-native-validation-summary.json`.
The v23 NVIDIA run ended needs_review after43.5min:29edits, completed Einstein
review, independent18/18 but native9/10 (quantity2 instead of3). Full cleanup
and originals unchanged. The next single matched NVIDIA trial uses v27 with
the unchanged fixture/driver/contract/reviewer/checks after native validation.
Do not promote launchers or ask the user to test until strict whole-task acceptance.

Prior v25 validation:
Frozen v25: `.release/relay-harness-consolidation-preview-v25`,
build `ZmqvdEnMRHpHXnedKaLkP`, 526 matching runtime inputs. It fixes fallback
working-memory recursion while retaining attachment names/excerpts/recall paths,
and fixes synchronous report export repeatedly enumerating secrets per string.
Actual long-run SQLite export measured 5,356 ms before / 93 ms after. The native
HTTP endpoint returned 200 in 219 ms with the same bounded 3.15 MB; source profile unchanged.
Native UI 7/7, six inspected captures and visible launcher pass, with full cleanup. Focused context/attachment/history 49/49, export 5/5,
and static checks pass. Full serial suite: 3,043 tests / 3,039 passed / zero failures /
four environmental skips, 1,025.867 seconds. All 517 runtime/package and 591
scripts/tests unchanged; proof `tests/.tmp/consolidation-full-suite-final-v25-proof.json`.
Root stopped the v25 GLM task (session18618) on pending key-store approval after
a wrong-directory command; no approval bypass. Stop ACK215ms/family242ms;
strict final checks/cleanup underway. Existing live diagnosis agent owns the
frozen v23 NVIDIA comparison (session2693), then one matched current-v25 trial
without changing fixture/contracts/checks. No launcher promotion or installer.

Superseded v24 introduced a journal-derived fallback working memory (no
recursive previous summaries) and concise ordinary working-note instructions
for coding workers. Production-compaction reproduction showed a later finding
was previously lost; all 33 focused context checks and static checks now pass.
The v24 suite was stopped after three attachment-provenance regressions, preserved as a partial failed run. v25 corrects the implementation. Actual acceptance is still open.
Both old v22 baselines were normally Stop-requested after long diagnostic runs;
classify them as interrupted, not completed. All evidence is retained. Do not
promote a launcher or ask the user to test an unfinished candidate.

Frozen v23: `.release/relay-harness-consolidation-preview-v23`, build
`CsveqW-DgeZ6cOy97Dnwm`, 526 matching runtime inputs. Fixes closing output
truncation/telemetry and asks reviewers to retain brief ordinary-text findings
while reading large sources; browser checks belong to the parent. Affected
55 tests and static checks passed. Native UI 7/7 and visible launcher passed.
The actual v23 GLM task failed after two inspection-only Mia attempts and zero
edits; cleanup passed. Its closing delivery completed on the actual provider,
but no Einstein run occurred. The frozen v23 serial suite ended 3,036 passed / 1 stale closing-cap assertion
failed / 4 skips, all inputs unchanged. The assertion was corrected to configured
4,096 and passed its 2-test rerun without changing deadline semantics. A matched
v23 NVIDIA trial waits for old baseline cleanup. No automatic GLM retry.
No accepted launcher yet. No source/test edits during the v23 full suite.

The frozen v22 candidate is `.release/relay-harness-consolidation-preview-v22`,
build `ZctG-LipybkMd0F0g2i-E`, with all 526 runtime inputs matching the source
manifest. Native UI 7/7 and visible-launcher checks pass, as do focused source
inspection/context/progress checks. The full serial suite passed 3,035 tests,
zero failed, four environment skips; all inputs stayed unchanged. Actual
GLM/matched NVIDIA tasks are still being observed. Both repaired the functional
artifact, but reviewer closure is unresolved. One NVIDIA attempt failed the immutable-contract
check after model transcription drift; retain that failure. No launcher promotion.

This follows a concrete v21 completion failure. GLM's
web passes 18/18 independent checks, but Spark reread already-inspected source
using a stale gap message and never reached final verification/Einstein review.
Exact replay confirms all 1,427 source lines were already exposed correctly.
The fix adds a bounded current inspection cursor derived from original tool
records; it does not disable the progress guard. A separate real 16k source
admission defect removes an unnecessary optional-summary reservation while
preserving planned output. Do not promote a launcher yet.

Previous frozen internal candidate is v21, build `us0qEsBCXVsEbSmvlTpas`, in
`.release/relay-harness-consolidation-preview-v21`. All 526 runtime inputs match
the frozen stage. It adds typed final-review obligations and context-budgeted
source paging to v20. Read the current candidate section in the implementation
record below. GLM ended needs_review; NVIDIA was operator-stopped after 41.4 min
at 17/18 when report filenames falsely counted as progress. Native
desktop and actual interrupted-provider checks passed. The serial suite ended
3,024 pass / 5 fail / 4 environment skips; fixture corrections and the genuine
small-window fix have focused passing tests. The user explicitly does not want unfinished previews:
finish the complete strict scenario before offering testing or changing a
launcher. The v20 test launcher described below remains historical/unaccepted.

The accepted consolidation is implemented locally on `fix/run-evidence-review`.
Read [the implementation and validation record](HARNESS-CONSOLIDATION-2026-11-03.md)
for the authoritative responsibilities, exact candidate and retained failures.
Candidate v20 is `.release/relay-harness-consolidation-preview-v20`, build
`8b0PEa5QB9n9wPkBR_hmT`. It adds only the history-index role-precedence correction
to v19; 28/28 focused tests and exact persisted-run replay pass. All 523 runtime
inputs match the checkout and stage. The separate local test launcher is
`C:/Claude/Spark_Chat/Spustit-Relay-AI-Konsolidace-Test.cmd`; close the installed
app before launching this with its existing settings/history.
The exact new command passed actual visible-window startup and cleanup using
an isolated profile: `tests/.tmp/preview-launcher-1793719686479/proof.json`.
Public launchers still select the earlier v3 preview
below until final acceptance succeeds. No installer or remote publication was
requested for this stage.

The changes consolidate worker policy, progress/recovery, process settlement,
completion, whole-attempt activity and server-owned continuation. Requirement
coverage now prevents passing unrelated checks from establishing completion.
Final v19 focused groups passed 104/104 context/recovery and 50/50 coding
handoff/orchestration tests, plus typecheck/checkJs/lint/diff checks. On v19, native
desktop UI passed 7/7 and visible launch passed. Two actual provider stream
interruptions recovered successfully. The actual GLM task completed in 22.5
minutes with 34 journal-backed edits, fresh Spark source review/verification,
and all 18 independent functional checks passing. Its strict team acceptance
still fails: Einstein returned useful findings before the last repairs, but no
second review inspected final bytes. The stronger-model task ended needs_review
at 14/18 after 11 edits. These are retained failures; no multi-hour or universal
completion claim and no public-launcher switch. See the linked evidence record.
Contract replay is idempotent; history recovery uses a bounded work index with
exact scoped recall. Versioned working context preserves every requirement
while keeping executable checker data in the canonical store. This is not a
new agent layer or a group-chat feature. Continue, output recovery and failed
verification now follow the same role policy. Process IDs remain ownership
evidence but cannot make identical command results count as task progress.
Stagnation is evaluated after a complete tool batch and after the model received
an actionable correction. A later edit in the same batch is no longer refused
because earlier reads repeated known content.

The context selector also protects at most two complementary raw source
exchanges through plan/list housekeeping, within the existing physical window,
latest-user/run scope and recorded revision. Compact evidence can preserve the
latest proven write beside verification. A new actual GLM test exposed an output
headroom tradeoff: retained input left 1,229 tokens for a repeated contract tool
call, which was cut off twice. The follow-up now admits optional old sources only
within the existing planned output reserve; replay restores 9,013 output tokens
for recovery. This still requires a new live run; neither a model switch nor
more input retention is a blanket completion fix.

Do not infer end-to-end success from the regression suite or native UI proofs.
Earlier actual model candidates reported completion while independent Chrome
checks found functional defects. Those failures are retained, and the same
unfinished task is being continued against fixed testers. The latest independent
product result on the v16 stronger-model task is 15/18; it produced fourteen
actual mutations but did not finish and was operator-stopped after repeated
inspection. Final Einstein/Spark evidence was also missing. The v15 GLM
continuation and fresh v16 GLM comparison failed. Matched fresh v18 GLM ended
with the output cutoff above, unchanged 13/18 source and no dispatched worker;
the v18 stronger-model task naturally ended unfinished at 15/18 after seven
genuine edits. It exposed a second defect: a productive child returning
`needs_review` was misclassified as a failed dispatch, so Spark stopped before
receiving its next work turn. The follow-up separates child status from result
delivery and measures progress from evidence rather than wording or IDs.
Full v18 serial regression finished with 2,988 passes, one stale repeat-read
fixture failure and four skips out of 2,993 tests; exact source/test manifests
were unchanged throughout. Do not
describe the candidate as accepted or change the public launcher prematurely. Stop/restart and
provider interruption have separate actual Windows x64 evidence. Multi-hour
endurance and native ARM64/macOS execution remain unproved.

## Team repair and harness reliability audit — 3 November 2026, latest local preview

Local launchers select `.release/relay-team-repair-preview-v3`, build
`kZaWA5HzjuwUR-RA6_FNM`. Read the
[repair and validation record](TEAM-REPAIR-VALIDATION-2026-11-03.md) and the
[detailed architecture audit](HARNESS-RELIABILITY-AUDIT-2026-11-03.md) before
extending orchestration. The audit separates implemented incident fixes from
open design flaws and a proposed consolidation plan; those larger changes are
not implemented by this patch.

The actual Spark/Einstein/Mia test completed in 245.3 seconds, after 48 root model
rounds and 12 compactions, with 20/20 final executable checks and one rendered
card per participant at Done. This covers an explicitly selected coding team,
not the intake classifier or several hours of operation. Closed drawer geometry,
productive scroll repetition, read-only consultation completion, retained action
evidence and explicit consultation recipients are fixed. Hidden eight-round /
300-second consultation limits are removed; configured/shared budgets still apply.

Independent output checks and actual launcher evidence are recorded in the
validation document. No installer or remote publication was produced. Native
Windows x64 was tested; ARM64/macOS execution remains unverified. Next priorities
are typed tool outcomes/Stop commit fences, one progress/recovery policy, and
separating process and workspace ownership, not more UI or model layers.

## Team phases and context recovery — 2 November 2026, previous local preview

The preceding local launchers selected `.release/relay-team-phases-preview-v4`, build
`qPJqrwlbF1aO07sM2Y7zt`. Read
[the incident, fixes and real validation evidence](TEAM-PHASES-AND-CONTEXT-RECOVERY-2026-11-02.md).
Team stages now reflect recorded execution, selected-agent details collapse,
and terminal Needs attention differs from active review or human approval.
Omitted file evidence can be reacquired without being mistaken for a stalled
loop; saved image recall no longer crashes progress accounting. Compaction keeps
bounded observed browser outcomes and failed verification details. Browser
verification explicitly starts fresh and interaction deltas do not claim to
compare pixels. The real GLM repair completed after nine compactions, 11/11 final checks;
actual Team/Stop UI and native browser boundary tests also passed, alongside
219 targeted regressions. No installer or remote release was produced.
The one-stream Team chat and responsive global router remain a documented next
milestone, not implemented by these fixes. Windows x64 was tested; native
ARM64/macOS testing is still separate.

## Run evidence, ownership and PDF delivery — 2 November 2026

The preceding local preview was `.release/relay-evidence-preview-v3`, build
`KSohpKKCUO-BGbSI1jlYb`. Read
[the changes and actual validation boundaries](RUN-EVIDENCE-AND-PDF-2026-11-02.md).
New coding chats stay with the addressed bot; compaction keeps bounded source
provenance; diagnostic exports include worker/final/memory evidence; PDF links
download instead of opening a code editor. No installer was produced.

## Shared project knowledge — 2 November 2026

The persistent-learning source update now includes explicitly shared project
conventions, separate from private bot notes. Read
[SHARED-PROJECT-KNOWLEDGE.md](../SHARED-PROJECT-KNOWLEDGE.md) for UI, scope, revision,
forgetting and backup semantics, and
[MEMORY-EVALUATION-2026-11-02.md](MEMORY-EVALUATION-2026-11-02.md) for real runtime
evidence and the limits of the current Jev sample. This does not enable dynamic
model switching or corporate subscription OAuth. The independent backend and
remote Linux/mobile work remains a separate
[agreed roadmap](REMOTE-LINUX-ROADMAP-2026-10-30.md).

The tested local morning preview is
`.release/memory-project-preview-2026-11-02-v2`, build
`aQQrM38FuQWi5u7q7Bp2A`, selected by `Spustit-Relay-AI-Nahled.cmd`.
Use the [morning checklist](MORNING-CHECK-2026-11-02.md).
No installer is produced by this source update. Real Windows x64 tests passed;
native macOS/ARM64 checks remain outstanding.

## Persistent bot memory — 1 November 2026

Local work on `feat/persistent-learning`, based on 2.4.0 `d3c488b07027`, adds
current-task recall, learning from corrections/failures and participating bots,
source-linked procedures, and a per-bot Memory footer after each run. Read
[the memory implementation and validation boundaries](PERSISTENT-MEMORY-2026-11-01.md).
This work does not publish an installer or update the installed application's files.

## Jev evidence workflow — 23 October 2026

Changes after the published 2.2.0 release were developed on
`codex/jev-evidence-workflow` for synchronization into both repositories' `main`.
Start with [current development status](DEVELOPMENT-STATUS-2026-10-23.md).
Read [the evidence workflow](../JEV-EVIDENCE-WORKFLOW.md)
and [measurement boundaries](../JEV-OUTCOME-MEASUREMENT.md). It adds bounded recovery
from specific recorded review findings, real Chromium acceptance assertions and
decision/outcome measurement. Dynamic model switching remains disabled pending
representative evaluation. This source update does not create a new release.
The older dated handoffs below describe their own snapshots.
Executed checks and their limits are in [the validation record](JEV-EVIDENCE-VALIDATION-2026-10-22.md).
The same-day follow-up adds visible coding/reviewer roles, folded Jev answer
revisions and bounded WebGL probe work. Read the
[incident and follow-up validation](RUNTIME-LAG-AND-JEV-REVISIONS-2026-10-23.md)
before diagnosing the reported visualizer lag; the pointer movement remains
unreproduced and its cause unconfirmed.

## Historical development status — 20 October 2026

Read [the current handoff](DEVELOPMENT-STATUS-2026-10-20.md) first. The user still
reports losing Chrome sharing and the agent opening an unrelated earlier HTML
project instead of summarizing the current page. The latest source is an
unfinished handoff snapshot, not a working-browser-automation or release claim.
The older dated sections below are historical; manual per-tab connection
instructions have been superseded by extension 0.3.4 browser-only pairing.

## Explicit Chrome tab bridge - 19 October 2026

The development preview adds an unpacked Chrome extension for a user-selected
existing tab. `/api/chrome-extension` serves a fixed-file ZIP through the normal
desktop HTTP perimeter. A two-minute, one-use random code establishes a remembered
pairing for the local app profile and Chrome profile. Every later share still
requires a user-opened **Share Chrome tab** invitation in the current app chat and
**Connect current tab** in the extension; the saved pairing proof replaces typing
a code. The IPv4-loopback listener opens only for that invitation/session. Its
saved port supports reconnect after app restart; if another process occupies it,
the app uses a new port and the user may need a new pairing code. It never takes
over an occupied port. The live connection gets a separate in-memory session
token bound to the extension Origin. Neither provider keys nor website login
credentials enter the extension package. Sharing remains bound to the app's
chat/bot/pairing ID. Existing sign-in stays in the connected tab.

Pairing persistence does not persist a selected tab, images, conversation,
control grant or automatic connection. **Forget pairing** in the extension removes
its saved pairing; another app or browser profile can require a new first code.
The UI shows installation/code steps for first pairing and keeps them behind
**Pair another browser** when the app recognizes a paired browser. Navigating or
reloading a page still disconnects; reconnect is explicit but normally code-free.
Unsupported internal pages such as `chrome://extensions` are rejected before
debugger attach or HTTP pairing, with instructions to choose the intended website.
The expired/rejected-code, unavailable-app and debugger-denied cases have separate
bounded messages; arbitrary Chrome errors and connection credentials are not shown.

Reconnect uses mutual HMAC proofs bound to both challenges, the extension Origin,
listener port and intended operation, instead of sending the saved credential to
whatever process happens to own that port. The stored origin-bound digest is the
HMAC key: it is sensitive authentication material, not a harmless password hash.
Keep the profile-local trust file out of exports, archives and diagnostic output.
The Chrome profile's remembered credential is sensitive too. Neither the trust
file nor browser storage is an exportable part of the extension package or a
portable Fixer runtime. This pairing authenticates the connection only; it never
authorizes screen sharing or input by itself.

`electron/chrome-tab-bridge.js` serializes bounded capture/inspect/input requests.
The extension uses a fixed CDP operation set for its exact tab ID, with document
and viewport checks and authorization before each input event. It cannot submit
arbitrary CDP methods through this bridge. Navigation, debugger detach, connection
loss and reset invalidate the connection; no native input fallback is attempted.
`electron/screen-transports.js` selects the explicit transport. Shared-screen
scope, user-granted control, optional session input and result-frame verification
remain in the application. Stopping cannot undo an input event already delivered.
Fresh connections start read-only, and pending work cannot inherit a replacement
grant. The native Windows path remains available as a separate source choice.

`scripts/ui-chrome-tab.mjs` exercises the production bridge and extension client
with real CDP input into one hidden, isolated Electron fixture WebContents. Only
the Chrome API adapter and page URL metadata are simulated; screenshots are
explicitly taken with that app-owned WebContents' `capturePage()`. The check passed
two consecutive scrolls, amount-field click/type/key input, another field and a
second click/type sequence. Eighteen actions and twenty result images also cover
a ten-pixel target beside the right scrollbar at normal and 125% browser zoom.
Coordinates derive from the full captured image, using the tab's container size
and CSS zoom rather than scrollbar-excluding visual viewport dimensions. Existing fixture cookies
and form state were preserved; the target stayed hidden and the separate fixture
foreground window retained focus. A real same-document CDP navigation event
disconnected the bridge. No user desktop, Chrome profile or native SendInput was
accessed. This establishes CDP mechanics in the fixture, not compatibility with a
physical Chrome installation or every website. Those checks remain in
[SHARED-SCREEN-TEST-PLAN.md](SHARED-SCREEN-TEST-PLAN.md), alongside the
[install guide](../CHROME-TAB-CONTROL.md). No version bump or release is implied.

`scripts/check-chrome-extension-origin.mjs` additionally loaded a fixture MV3
extension in an isolated headless Chrome 155.0.8059.84 profile. Its actual service
worker POST supplied the expected `chrome-extension://<fixture-id>` Origin,
IPv4-loopback Host and JSON content type. The fixture never opened user tabs,
captured images or sent input. This verifies the real HTTP Origin contract,
not user-page debugger attachment or the remembered-pairing UI.

## Static capture and full-width preview - 19 October 2026

The previous periodic RVFC requirement could pause a healthy static window and
revoke its grant before the model's next action. Chromium can suppress unchanged
desktop frames; RVFC also depends on compositing, whereas our video is detached.
Capture now requests a bitmap from the already-selected track through
ImageCapture.grabFrame, with bounded abort/timeout and late-bitmap cleanup. The
returned bitmap is encoded directly. Unsupported platforms retain strict decoded
frame fallback; a failed grab never becomes a cached-video success.

On Windows, a hidden persistent metadata helper checks selected HWND/process/start
identity and minimized/visible state without capture, activation or input. It is
bound to the picker selection and terminated on reset. Availability is checked
before acquisition and before accepting an upload: a fresh grab may otherwise
still contain cached pixels from a minimized WGC source. Unavailable state removes
the pixels/grant; restoration plus a new frame resumes viewing only. Existing
scope, post-input barriers, revocation and five-minute pause expiry remain.
Track mute also sends pause immediately while an upload is pending. Availability
returns a capture generation; uploads recheck it before and after the native
probe, so a delayed pre-pause bitmap cannot resume the same selected stream.

Relay and Fixer use a full-composer-width preview with side-by-side controls above
it. Synthetic static-frame, minimized-source, restore and layout regressions are
retained. Native physical-window behavior remains a separate user check. Build
and test results are recorded in HANDOFF.md.

## Paused source capture - 19 October 2026

Minimizing the shared source can mute or end its native track. A live source gap
now pauses instead of tearing down selection: the serialized renderer sends pause
after pending uploads, clears preview and waits for newly decoded pixels. Backend
pause clears data/observed/inputVerification, aborts the grant, increments control
revision and wakes waiting reads. A frame generation protects asynchronous reads
against a quick pause/resume. Five minutes from first pause is a fixed deadline,
not extended by repeated requests; ordinary frame expiry remains fifteen seconds.
Same-stream new pixels resume viewing only. Ended tracks explain reselecting the
restored window. Periodic updates also need new decoded frames. Frame/pause HTTP
requests have a five-second timeout to keep the serialized loop bounded.
No real target was captured/minimized/restored during automated verification.

## Dynamic session input and returning focus - 19 October 2026

The latest field report was an exact-image guard failure, not a hung run: three
type/type/click preparations in mvf82742u6pgj8 rejected changed pixels at 3.4-5.0s
observation age, then paused control. Session permission was enabled. No user
pixels/amounts were inspected, and no native failures or approval waits occurred.

Explicit session click/type/key input now uses a 15-second observation bound and
allows pixel changes; per-action approval still requires identical pixels with
the existing 60-second bound. Same observed frame_id, source/chat/bot/grant,
active-run, native checks and cancellation remain mandatory. This replaces the
previous all-input exact-pixel policy only for the optional session mode.

Private native focus-return receipts cover click/type/key as well as scroll.
The app returns only if it originally held focus and the user did not switch to
another app. After successful return, a new decoded-frame token/two-upload barrier
prevents returning pre-focus-change pixels as the next actionable observation.
Failed/skipped focus return uses the original post-input result; capture timeout
reports sent/unverified, no image or blind retry. This still requires temporary
target activation and Windows may deny return. Shared preview is centered below
the controls, including when session consent is visible.

Validation and final preview path are recorded in HANDOFF.md.

## Optional session input and visual review coverage - 19 October 2026

The user explicitly requested optional session-wide click/type/key permission.
Allow window control still authorizes scrolling and defaults other input to exact
per-action approval. A separate checkbox, "Allow clicks, typing and keys without
asking", creates a replacement ephemeral grant with inputApproval=session for the
current window/chat/bot. It includes Enter. Mode changes abort older pending work
and invalidate its observation; stop, navigation, source/model/bot changes and
restart do not retain it. The model cannot set this flag. Shell-tool approvals,
native identity/focus/bounds checks and click/type/key pixel freshness are unchanged.
This supersedes the always-per-action wording in historical entries below.

Relay and Fixer share the checkbox and right-hand thumbnail below their control
buttons. UI status follows acknowledged server state, discards frame responses
that race with a control change, and reconciles transport-uncertain changes on
the next authoritative frame instead of falsely claiming revocation.

Field-limited inspection of run mvf6tce0un68jw found 11 tool images available to
the acting model but none sent to Jev. Its uncertain unsupported_completion value
was 0.72; previously the review incorrectly reported complete coverage. Image
attachment counts are now read without loading pixels, mapped to bounded tool
evidence, and explicitly reported as images_omitted. Reviewer guidance separates
image summaries from successful external-action claims. Sent/queued input is
still dispatch evidence only. No threshold changed and missing images never turn
a concern into a pass. The old run was not modified or re-judged; its banner is
not proof that the answer was wrong or that the warning was a false positive.

Validation: 98 targeted tests, TypeScript, lint, production build/bundle and both
synthetic Electron UI suites passed. UI covers session click/type/Enter in Relay
Auto/Ask and Fixer Auto, consent withdrawal/reset, transport uncertainty and frame
races, plus wide/narrow layout. App-only captures visually checked; no real input
or desktop capture. ARM64 preview/export packaging passed (17,952 app files,
81 export entries) and seven native helpers plus thirteen build sources match.
Spustit-Relay-AI-Nahled.cmd selects .release/screen-session-final-build and its
matching export runtime, BUILD_ID 46jOev5RW6GcsLfBUFHhL. No new release published.
Existing Fixer copies need a fresh export. Detailed logs are listed in HANDOFF.md.

## Shared context and post-action frames - 19 October 2026

Relay/Fixer place window control directly below Stop sharing. For a normal user
turn with a live own share and no attachment, runChat dispatches view_shared_screen
before the first model request. Its actual image bypasses the false missing-target
clarification for requests like "summarize the article". Worker/scheduled/resumed
runs and known text-only models do not receive this preflight. Supplied material
takes precedence, and one frame must not stand in for an unseen whole article.

After input, the main process requests a new decoded frame via a unique token.
Only the matching serialized upload shortens the two-upload verification barrier;
an old upload or token cannot. The tool returns postActionScreen plus image pixels
and a new frame_id, removing the redundant view/model round. A decoded-frame
timeout keeps regular uploads running. Result timeout is explicitly unverified,
with no blind retry. Stop/grant changes still abort the operation.

Scroll still needs target foreground. After its fresh frame, a private one-use
receipt permits best-effort return to the exact Relay/Fixer window only if it was
originally foreground and the user has not switched elsewhere. Windows may deny
activation. Native identities/bounds and cancellation are rechecked; no input is
sent during focus return. This is not background control or a measured real-Chrome
speedup. 95 targeted tests, TypeScript, lint and production build/bundle passed;
both Electron surfaces passed synthetic screen/input UI tests. Physical focus
return and perceived latency remain user checks.

## Scroll consent update - 19 October 2026

The user confirmed native scrolling works and requested no separate approval for
each scroll after enabling window control. The shared Relay/Fixer component now
describes that session permission. tools.ts skips per-action approval ONLY for
scroll after prepareScreenAction captures the valid source/chat/bot grant. Live
process-local run checks and its abort signal remain mandatory. Click/type/key
still use the existing exact approval policy, including Auto. Core bounds, fresh
observations, native checks, post-input verification and revocation are unchanged.
This supersedes the per-scroll approval description in earlier sections below.

## Shared screen and window control preview - 16 October 2026

Implemented the user's next-round request after 2.1.0. No new version or publication.
Main Relay bots and standalone Fixer share app/ScreenShare.tsx, lib/screenRoute.ts
and /api/screen. The old portable route/re-exports remain compatible. Main Electron
capture now uses the same exact-origin/path/main-frame/user-selection checks.
Frames and control grants are scoped to source/chat/bot, expire after 15 seconds,
and stop on navigation, bot/model changes, lock, suspend and close. Handoffs do
not inherit grants. Known text-only models prompt for a vision model.

Windows input uses electron/window-input.js + a fixed PowerShell/C# helper, with
JSON on stdin only. Separate Allow window control plus Approve once per action,
even Auto; click, scroll, text and whitelisted keys. Own app windows, stale pixels,
changed native target identity/bounds, overlapping actions and revoked grants are
rejected. Cancellation kills the helper; it cannot undo input already delivered.
Foreground checks are not an OS sandbox. Monitor sharing remains read-only.

Validation: full regression had 1,866 passes, 2 failures and one skip. Generated
feature-guide CRLF drift was corrected and its focused check passed; the Windows
locked-runtime uninstall test passed in isolation after a transient File.Replace
failure. Final focused suite passed 16/16; TypeScript, targeted lint, production
Next build and bundle passed. Both isolated Electron UI workflows passed screenshot,
live-frame tool, mandatory approval, scroll dispatch and new-chat revocation.
All pixels/input were synthetic; native C# INPUT layout compiled without sending
input. App-only screenshots visually reviewed in tests/.tmp/ui-shared-screen.
Real desktop input and physical Intel/AMD Windows validation remain outstanding.

Live Jev V2: 44 requests across development/held-out, 39/40 expected case outcomes,
one unnecessary held-out routing abstention, no service outage, no threshold tuning.
See docs/reports/JEV-QUALITY-2026-10-16.md. Source credentials/profile hashes unchanged.
User checklist and limits: docs/reports/SHARED-SCREEN-TEST-PLAN.md.
Isolated build: .release/shared-screen-build/.next-release.
Packaged native ARM64 smoke passed with a fresh profile, mock provider,
folder-picker bridge, native image/PDF/DOCX handling and encrypted vault.
Final ARM64 packaging/export completed 17 October: BUILD_ID enFlA4vUPO1bhuQMyVD4W,
81 verified Fixer export entries. ASAR helper hashes match current sources and
the common /api/screen route is included. Spustit-Relay-AI-Nahled.cmd now points
to this build and its dist/win-arm64-unpacked export runtime; --check passed.
This is an unpublished 2.1.0 development preview, not a new release.


## Release 2.1.0 validation - 16 October 2026

User authorized the 2.1.0 release and GitLab publication. Changes are documented
against 2.0.0 in docs/releases/RELEASE-2.1.0.md; Fixer itself predates this version.
Clean source stage: .release/relay-ai-2.1.0-build, BUILD_ID SYPvvxlkZmmydKm1S2hCY.

Completed checks:
- Full regression: 1,861 pass, zero failures, one POSIX-only permission skip.
  TypeScript passes; lint has zero errors and 31 existing warnings.
- Production Next build and standalone bundle pass.
- Spark/worker/reviewer UI, confirmation/cancel/stay, Einstein routing, contextual
  continuation, Stop/Continue, stale navigation and source review pass. Updated
  test selectors to open the current header bot menu. Tool inventory test now
  includes view_shared_screen (17 read-only tools).
- Jev UI states, source coverage, network recovery, relevance ranking and bounded
  content assistance pass. V2 development and held-out mock preflights pass at
  22 requests each. These are not live inference quality measurements.
- Packaged ARM64 main app, actual full Fixer export and isolated Windows
  install/uninstall/reinstall pass. Export selector test follows clickable search.
- Packaged Fixer clipboard/images, Czech reminder, native screen permission
  preflight, fixture sharing lifecycle, approvals, Stop, deletion and restart pass.
  Only the app surface was captured; OS capture was denied in native preflight.
- NVIDIA/Ollama model selection, encrypted import/export, lock/restart, wrong
  password, forget/reimport and no plaintext in isolated profiles pass.
- ARM64 installer decoder extracted and hash-verified 18,008 payload files.

Packaging now uses electron-builder beforeBuild returning false to declare the
complete runtime dependencies externally managed. npmRebuild:false bypassed that
hook and allowed redundant dependency collection. Exact afterPack, portable ASAR
and NSIS decoder audits remain enabled. App source did not change for this fix.

Final x64 smoke passed under Windows ARM emulation. Its installer decoder
extracted and hash-verified 18,009 files. Combined architecture/native-package
and payload-manifest audits pass for both targets (14 native binaries and two
helper executables each). The reviewed shared 32-bit NSIS helper remains a
packaging compatibility exception, not a loaded app dependency.
Final deliverables are in dist/2.1.0; checksum and delivery proof is retained in
.release/release-2.1.0-delivery-proof.json. Publication target is GitLab tag v2.1.0;
source commit/tag and remote asset verification are recorded after upload.
No personal profile or installed app was changed by these tests.

## Jev assistance development preview - 15 October 2026

User approved implementing all four post-2.0.0 roadmap items for the next release.
They are implemented locally; no new version/tag/publication was requested here.
See `docs/reports/JEV-ASSISTANCE.md` for mechanisms, limits and evaluation commands.

- Production-path evaluation now supports a 40-case v2 fixture with explicit
  development/held-out partitions, five routing languages, prior chat/coding
  context, Fixer roles, skill selection and external-text checks. The original
  20-case fixture remains the default baseline. Per-case report comparisons,
  mistaken transfers, unnecessary abstentions and content false alarms/misses
  supplement existing evidence/outage/latency/token accounting.
- `lib/jevAssistance.ts` adds a bounded independent skill shortlist + comparison
  and permitted tool-group suggestion. A fixed advisory note enters run context;
  catalogs, prompt head and permissions remain intact. It never executes a skill.
- `lib/jevDecisionPolicy.ts` validates normalized Choice distributions and exposes
  runner-up/margin. Start and final-review parsers reject malformed distributions;
  existing confidence gates and current-bot/confirmation behavior are preserved.
- Successful fetch_page/text-document read_file results may carry a separate
  advisory external-content check before the next model turn. Original source
  fields remain intact. Three distinct attempts/run, masked 4 KB head/tail
  excerpts, explicit incomplete coverage, 2.5 s/request without retries. Both
  features are metered and preserve answer/parent reserves. Google-provenance
  conversations and disabled Jev are excluded. No rewriting or permission grants.
- The full suite exposed a reproducible Windows directory lock while publishing
  a staged local Fixer copy. The launcher now retries that same validated move
  briefly; an existing destination still wins and is never overwritten.

Validation: `tests/.tmp/jev-v2-full-final.log`: **1,842 passed, 0 failed,
1 platform skip** (1,843 total). Targeted integration run: 118 passed. The new
quality preflight passes separately for development and held-out (22 mock calls
each), with reports in `tests/.tmp/jev-development/` and `jev-heldout/`.
These mock outcomes do not establish real Jev accuracy or latency; no new live
paid evaluation was performed. TypeScript, targeted ESLint, production build and
bundle passed. Logs: `jev-v2-tsc-final.log`, `jev-v2-lint.log`, `jev-v2-build.log`.

Preview: `.next-jev-v2`, BUILD_ID `9waezRusM_SAWzlGNkE96`.
`Spustit-Relay-AI-Nahled.cmd` selects it; check-only launch passes. The installed
app and published 2.0.0 artifacts remain unchanged. Root preview keeps the
existing ARM64 portable runtime reference. No installer was generated.

The retained UI regression now has bounded locator waits and expects the
2.0.0 black-theme sidebar (`#101010`). Its new assistance scenario asserts a
suggestion in the real model request, unchanged source plus content warning,
visible neutral tool completion and exactly two main-model turns without repair.
The full real-Electron UI regression passed, including the new assistance
scenario, source checks, reload, all three themes, diagnostics and deterministic
recovery. Log: `tests/.tmp/jev-v2-ui-final.log`; proof and application-only capture:
`tests/.tmp/ui-jev-review/assistance-proof.json` and `advisory-assistance.png`.

## Relay AI 2.0.0 release preparation - 14 October 2026

The user authorized GitLab release 2.0.0 and explicitly requested comparison
against `v1.9.0`. Standalone Fixer, ARM64/x64 export, encrypted connection,
per-launch unlock, USB/local preparation, Windows registration/uninstall and
Test connection already shipped in 1.9.0. In 2.0.0 Fixer changes only its appearance
and header controls. Its export, vault, installer and access implementation are
unchanged. The GitLab description makes this distinction explicit.

Changes since 1.9.0: focused chat/header/sidebar, bot settings tabs, team activity
and approval visibility, compact connection/local-model presentation, selected
connection versus health, stale test-result cancellation, preserved avatars,
bounded sidebar widths/Ctrl+K, compact export feedback, complete focus outlines,
and routing fallback that no longer treats an uncertain ordinary follow-up as a
coding task solely because its chat previously used a coding team.

Final isolated build: `.release/relay-ai-2.0.0-build`; BUILD_ID
`FDcEeqkdHjT1sR6x_HbiJ`. Both installers use the same compiled application and
locked target-native dependencies. Package/lockfile versions, release notes and
generated in-app guide are 2.0.0. Source proof covers 832 files; final changes
after that snapshot are documentation/local-launcher updates only. The unrelated
`tests/relay-ui-design-preview.cjs` remains local and is excluded from the release.

Validation:

- Full Windows regression suite: 1,832 pass, zero failures, one skipped.
- Standalone TypeScript, production build and bundle pass. Full lint: zero errors,
  31 existing warnings.
- Focused main-app and Fixer Electron UI checks pass against the final build,
  including themes, narrow layouts, settings outlines and preserved avatars.
- Packaged ARM64 native and x64 under Windows ARM emulation both pass isolated
  fresh-profile, folder-picker bridge, encrypted Google vault, native image/PDF,
  DOCX/text upload and mock-chat checks. No physical Intel/AMD machine was tested.
- Both actual packaged Fixer exports pass saved-key/model probes, isolated Windows
  registration, local shortcut startup without USB and uninstall/reinstall checks.
- Architecture/private-file/native-package audit passes: 17,913 ARM64 / 17,914 x64
  app files, 14 matching native binaries and two reviewed helpers per target.
  Actual NSIS decoder extraction and SHA-256 comparison also pass. The first
  structural audit omitted the shared builder-cache path; rerunning with the
  same cache used by packaging verified the existing reviewed NSIS helper.
- Installers remain unsigned. Tests use disposable profiles and mock providers;
  they do not establish live-provider availability or Jev judgment accuracy.

Logs: `tests/.tmp/release-2.0.0-{tests,lint,types,build,ui-chat,ui-fixer,architecture}.log`,
`release-2.0.0-packaged-{arm64,x64}.log`, and
`release-2.0.0-export-{arm64,x64}/proof.json`. Staging architecture proof is
`tests/.tmp/release-arch-proof.json` beneath the isolated build root. Delivery
and final source audits are `.release/release-2.0.0-{delivery-proof,final-source-audit}.json`.

Final artifacts go to `dist/2.0.0`: both installers, SHA256SUMS and payload
manifests. Both local launchers select this final build and its ARM64 export
runtime; launcher check passes. Re-export Fixer to get its refreshed appearance.
Release target: `https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v2.0.0`.
Publication must verify main/tag identity and the five GitLab registry assets;
the local publication proof records the actual outcome. Historical checkpoints
below retain their original preview/build status.

## Settings focus clipping - 14 October 2026

The zero left inset of `.sp-settings-body` clipped the global 2px outline with
3px offset. Its scrollport now reserves 5px on the left/top/bottom, with a -5px
left margin preserving content alignment. Bot settings similarly reserve 5px
vertically; both use scroll padding. Search and portable settings already have
sufficient field insets and were left unchanged.

Production build/typecheck/bundle and `tests/ui-focused-chat.mjs` pass. Added
actual focused-element clipping checks for both export passwords, bot name and
connection URL; export checked in light/dark/black and at 390px. Reviewed app-only
captures show complete outlines. Test locator click handles asynchronous form
replacement (the initial scrollIntoView attempt raced that replacement).
Logs: `tests/.tmp/focused-borders-{build,ui}.log`; screenshots:
`tests/.tmp/ui-focused-chat/export-focus-*.png`. Other existing UI checks also pass.

Launcher now selects `.next-focused-borders`, BUILD_ID `pUwJwR--FkB8ZXRP1NdNN`;
`--check` passes. Existing focused-Fixer export runtime is retained because no
portable UI or behavior changed. No release, installer, commit or push.

## Standalone Fixer focused design - 14 October 2026

`app/portable/portable.css` now matches Relay AI's focused dark appearance:
anthracite surfaces, violet actions/selection/links, shared UI/heading fonts,
quieter borders, neutral code blocks and matching settings/approval surfaces.
The compact header centers the title/model and uses the same sliders icon for
Settings. Fixer's generated avatar, compact history and all connection/access
behavior remain unchanged. Portable keeps its own dark appearance.

New isolated Electron scenario `tests/ui-focused-fixer.mjs` covers the real
portable route with an encrypted synthetic key, unlock/test/lock, chat,
one approved fixed PowerShell marker, preserved avatar and 1000/780/390px
layouts. It captures only app surfaces under `tests/.tmp/ui-focused-fixer/`.
TypeScript/build/bundle and changed-page ESLint passed. The UI scenario passed.

Build: `.next-focused-fixer`, BUILD_ID `irD70kNiqfUTUFzuGpflN`.
A fresh ARM64 preview export runtime is validated under
`.release/focused-fixer-preview-runtime`. It reuses the 1.9.0 Electron shell and
native ABI modules with the fresh app build; dependency versions are checked.
Copying only Next's traced dependencies is insufficient outside the checkout
(missing dynamically required app-route-turbo runtime); include the complete
released production dependency closure, as the release staging process does.
The export payload is rebuilt by preparePortableExport and audited for private
paths, credentials, architecture and archive integrity. The full exported-app
scenario `scripts/ui-portable-fixer.mjs` passed: diagnostics, denied/approved
commands, granted folder reads, restart, key/grant clearing and chat deletion.
Logs: `tests/.tmp/focused-fixer-{build,lint,ui,runtime,export,packaged}.log`.
Proofs: `tests/.tmp/ui-focused-fixer/proof.json`,
`tests/.tmp/portable-ui-arm64/proof.json`, and
`tests/.tmp/focused-fixer-runtime-proof.json`.
The root preview launcher selects this build and the fresh export runtime.
Re-export Fixer from that preview to obtain the new UI; existing copies are
unchanged. No installer, release, commit or push.

## Team activity and compact export feedback - 14 October 2026

Header activity opens a compact list of working tasks, newly completed results
and tasks needing approval/review or ending in failure/interruption/limit.
Opening a row uses the existing chat navigation and unsaved-editor guards.
The selected bot also shows its latest task status beside its name.
Actual run states drive this UI; Jev is not called to infer execution status.

Conversation listing adds latest run ID and a pending-approval boolean. Coding
child approvals roll up to the visible parent; child chats remain excluded.
Completed results stay new until their chat is visible after loading and the
run has ended. A local notification cursor survives reopening; first use skips
historical terminal results, and pending approvals remain visible even after
visiting the chat. This is local UI history, not a server-wide notification inbox.

Header exports now show a short Exported / Export failed disclosure. The path
or error expands in a bounded panel without changing the header height. Other
export locations retain their existing feedback.

Root preview launcher now selects `.next-focused-activity`, BUILD_ID
`HHUEisHRZThCm6wIjU8W2`. TypeScript, ESLint, build/bundle, 4/4 activity tests,
the coding-child approval regression and isolated Electron UI scenario passed.
The scenario checks real export bounds/disclosure, completion in another chat,
opening/acknowledging its result, approval attention and narrow layout.
Checks and proof are under
`tests/.tmp/focused-activity-*` and `tests/.tmp/ui-focused-chat/`.
No installer, release, commit or push is part of this change.

## Header bot settings and centered chat title - 14 October 2026

The active bot's settings button moved from the team menu footer to the header,
beside the bot name. It uses the existing editor and disabled-state rules;
individual teammate configuration and New bot remain in the team menu.
The chat title is centered in equal-width header columns. Below 1000px it
stays visible on a centered second row, leaving bot/model controls separate.
Generated avatars, drafts, models and agent behavior are unchanged.
The existing isolated Electron check now opens the active editor via the
header button and checks title centering and narrow-window overlap.

Passed: TypeScript (production build), changed-file ESLint, build/bundle and
the isolated Electron UI scenario, including settings, streaming, both themes
and 390px layout. Logs: `tests/.tmp/focused-header-{build,lint,ui}.log`.
The same root preview launcher now selects `.next-focused-header`, BUILD_ID
`Z7H7RGsVDfc6C333QDWIP`. No installer, release or push was made.

## Focused chat feedback: sidebar, connection icons and follow-up routing — 14 October 2026

The user's follow-up run `mv7xqpoqfw96ne` asked whether the generated HTML could
be sent by email without other files. Local routing metadata at
`2026-10-14T09:56:39.410Z` recorded `stay`, probability 0.54, confidence 0.50,
but the application changed that to `coding / existing_team_uncertain`.
That activated the independent coding gate despite no coding worker or contract.
The yellow warning was a harness workflow mismatch, not proof of a defect in the HTML.
The export shows four commands (three exit 1, one exit 0), but omits command output;
it does not establish the precise shell failures or complete artifact correctness.

`taskRouting.ts` now preserves the old coding pair below the normal transfer
threshold only when a valid leading choice is `continue_code`. Uncertain
stay/specialist/unclear results and unavailable/invalid classification stay with
the current bot; coding history alone does not activate implementation. Explicit
Continue retains its pinned run mode. Actual coding choices still require the
worker and independent reviewer. No keyword/language-specific classifier or
additional Jev request was added. Confidence handling was checked against live
TypeSafe confidence documentation; local mock tests establish application policy,
not measured live Jev accuracy. Existing warning history is retained.

Sidebar widths are limited to 224–360 CSS pixels and, on desktop, at most a
third of the window (with the 224px minimum). Old saved widths are clamped on
read; pointer/keyboard bounds and rendered/accessible sizes agree. Search text
and Ctrl+K do not wrap. Connection symbols are SVG server/cloud icons, not
checkbox-like Unicode glyphs; the separate LAN discovery checkbox stays unchanged.

Targeted regression: 68/68 routing, coding review and UI preference tests;
the extended HTTP follow-up regression passed in a separate 16/16 run.
TypeScript and changed-file ESLint pass. Logs are in
`tests/.tmp/focused-feedback-{tests,followup,types,lint}.log`.
The isolated Electron scenario now also checks sidebar min/max by keyboard and
dragging, shortcut layout and connection glyphs. Preview build and screenshots
passed against `.next-focused-feedback`, BUILD_ID `BJkBNJQlkBnaLwNyOBcKc`.
Build/bundle and launcher `--check` pass. UI log:
`tests/.tmp/focused-feedback-ui.log`; app-only captures:
`tests/.tmp/ui-focused-chat/`. `Spustit-Relay-AI-Nahled.cmd` now selects this
build, leaving the previous build and release untouched. Restart via this
launcher to test. No release, installer, commit or push was made.

## Focused chat UI preview - 14 October 2026

Implemented the user's attached Focused chat design using existing Home,
settings and model controls. Generated bot avatars are unchanged. The header
now owns `BotMenu`; the sidebar exposes search, Tasks and Your team. The empty
chat groups its greeting/composer; suggestions only fill a draft. Existing
conversation streaming, approvals and review panels retain their handlers.
`focusedChat.css` supplies shared light/dark tokens and narrow-window layout.

Connections use grouped expandable rows with independent selection/health
labels. Editing a draft aborts its in-flight connection test, preventing stale
success from marking a different draft as available. Local model rows are
grouped and context/runtime details collapse; startup behavior is unchanged.
Bot settings share a draft across Profile, Instructions, Model, Collaboration
and Tools & access; avatar generation opens only through Change avatar.
Hidden invalid form fields reveal their tab before focusing the field.

No agent/Jev, routing authorization, credentials, storage or API behavior was
changed. No release/installer was produced. The pre-existing untracked
`tests/relay-ui-design-preview.cjs` reference helper is preserved unchanged.

Local preview: `Spustit-Relay-AI-Nahled.cmd`, `.next-focused`, BUILD_ID
`9VO17klGsBbcu_4VSLNYU`. Close the installed app first; the launcher deliberately
uses the existing desktop profile. Its `--check` mode passes without opening
the profile. The published 1.9.0 launcher and packages remain available.

Validation: TypeScript, changed-file ESLint, production build/bundle and final
isolated Electron scenario pass. `tests/ui-focused-chat.mjs` verifies draft
preservation, suggestions, keyboard controls, bot validation/save/cancel,
unchanged avatars, connection save/status/stale responses, manual local loading,
long chat, streaming/Stop, approvals, light/dark and narrow windows. Screenshots
capture only `webContents.capturePage()`. Final proof and screenshots live at
`tests/.tmp/ui-focused-chat/`; log `tests/.tmp/focused-ui-final.log`.

Full suite: 1,825 pass, one fail, one platform skip. The sole failure was an
existing portable uninstall Windows file-replacement lock; its entire test
file passes 18/18 serially. Logs: `focused-tests.log` and
`focused-windows-recheck.log` under `tests/.tmp`. This is not a claim of a green
single full-suite run. See `docs/reports/FOCUSED-CHAT-PREVIEW.md` for launch/reproduction,
all four screenshot paths, scope and legacy UI-script selector limitations.

## Relay AI 1.9.0 build - 14 October 2026

The user confirmed that Fixer installs, uninstalls and reinstalls successfully,
and previously confirmed Lock/Unlock connection. They requested build 1.9.0.
Package and lockfile root versions are now 1.9.0. README and
`docs/releases/RELEASE-1.9.0.md` describe the cumulative changes since 1.8.0, including
Relay AI branding, standalone encrypted Fixer export, Windows integration,
chat search and manual local-model startup. The generated in-app guide now
contains the 1.9.0 notes; its test checks the current Relay AI name.

Final BUILD_ID: `NvSdIMPNBkjnKwwZxSVP9`. The isolated source/build root is
`.release/relay-ai-1.9.0-build`, with `.next-release` and `dist` beneath it.
Both Windows packages use the same compiled app and architecture-specific
locked native dependencies. The source proof is
`.release/release-1.9.0-source-proof.json`: 513 product/build-script files match
the working checkout, with only explicit Next root isolation adapted.
An earlier build with the previous guide is retained under
`before-guide-build` and is not a deliverable.

The final installers are named `Relay-AI-1.9.0-windows-arm64-setup.exe` and
`Relay-AI-1.9.0-windows-x64-setup.exe`. Delivery is to `dist/1.9.0`, with
SHA256SUMS, payload manifests, blockmaps and release notes. The existing
`.release/Spustit-Relay-AI.cmd` also selects this final build and its ARM64
portable-export runtime; its check-only startup validation passes.
No actual user installation/profile was changed by the build checks. After
confirming Fixer installation, removal and reinstallation, the user explicitly
requested GitLab publication. The release target is `v1.9.0` in
`istanek/sparkai`, with both installers, SHA256SUMS and both payload manifests.
Publication verifies the remote main/tag commit and GitLab registry hashes;
the local publication proof is `.release/release-1.9.0-publish-proof.json`.

Validation:

- TypeScript, guide/test ESLint, isolated production build and bundle pass.
- Full Windows regression run: 1,819 passed, 7 failed, 1 POSIX-only skipped
  (`tests/.tmp/release-1.9.0-tests.log`). The generated guide/name checks were
  corrected. Host-stall timeouts and one transient Windows file replacement
  failure were rerun serially without changing production behavior. All 73
  affected tests passed (`release-1.9.0-tests-affected.log`), covering every
  failed case. This is not a claim of a wholly green single full run. The
  earlier restricted-sandbox log is retained separately; it lacked permission
  for native Windows temporary-directory/process operations.
- Both app payload audits match 17,908 files, excluding private/development
  files and known credentials. The actual NSIS decoder extracted and SHA-256
  matched 17,992 ARM64 / 17,993 x64 files against their packaged runtime.
- Final architecture, locked-native-package and checksum audit passes:
  `.release/relay-ai-1.9.0-build/tests/.tmp/release-arch-proof.json`.
  Each architecture has 14 matching native binaries and two reviewed helpers.
  A separate 7z t was unavailable; actual NSIS decoder extraction and exact
  hash comparison were performed as recorded above. Final delivery copies
  are byte/hash verified in `.release/release-1.9.0-delivery-proof.json`.
  ARM64 installer: 294,075,663 bytes; x64 installer: 313,694,886 bytes.
- Main-app UI proofs are in `tests/.tmp/release-1.9.0-ui-main-arm64/` and
  `tests/.tmp/release-1.9.0-ui-main-x64/`: version 1.9.0 and final BUILD_ID,
  fresh profile/history, default restricted Fixer, HTTP protection, encrypted
  Google vault, native image/PDF/DOCX handling, folder-picker bridge and mock
  chat all pass. App-only captures were visually inspected. OS folder-picker
  results are mocked; no desktop screenshots or real provider requests.
- Full Fixer export proofs are in
  `tests/.tmp/release-1.9.0-ui-export-arm64/proof.json` and
  `tests/.tmp/release-1.9.0-ui-export-x64/proof.json`. Both actual 84-file exports
  pass saved-key/model mock probes, password locking, cancellation/recovery,
  Windows shortcut/registration, local startup without USB, keep-data and
  delete-data uninstall, reinstall, retained history/forgotten-key state, and
  preservation of the USB source and unrelated files. No UI errors.

ARM64 execution is native; x64 runs under ARM emulation, not physical Intel/AMD
hardware. Copy timings are local fixtures, not physical USB benchmarks. Both
installers remain unsigned. Stable app identity and NSIS old-shortcut handling
were inspected for rename continuity; an actual upgrade of the user's installed
profile was not performed. The main-app installer contains no user API keys;
Fixer receives its password-encrypted connection only during a user export.

## Fixer Windows app registration and uninstall - 14 October 2026

The user confirmed Lock/Unlock connection works and requested a discoverable
local Fixer application with uninstall support. Complete exports now include
`scripts/portable-windows-integration.ps1` as `runtime/windows-integration.ps1`.
After verified local preparation, the launcher registers the local executable
in the current user's Start menu (`Relay AI/Fixer.lnk`) and Installed apps.
The shortcut has no arguments and uses the local EXE icon/working directory.
The HKCU uninstall entry uses Registry64 on a 64-bit OS. No administrator rights
are needed. Explicitly launching a newer export updates the same owned entry.
Registration failures show a warning and still allow the local app to start.

The helper stores ownership receipts and a stable uninstaller under
`%LOCALAPPDATA%/Relay AI/Fixer/_registration`. Unrelated or edited shortcuts and
registry entries are preserved. Registration publishes atomically with rollback;
copy, registration and uninstall share a named mutex. The Windows uninstall
entry starts a hidden PowerShell host and a native confirmation dialog.
Data deletion is unchecked by default; Cancel changes nothing. Default removal
keeps local profile/history/workspace. Explicit data removal deletes only owned
local copies, leaving USB exports, Relay AI and unrelated files intact. Locked
files produce a retry path, never forced process termination. Recursive deletion
rejects junctions. Small management receipts remain for recovery, without keys,
chats or workspace content.

A kept-data uninstall marks the owned export `runtimeRemoved`. The same USB
export can restore its runtime without reseeding its profile or restoring a
forgotten key. Interrupted restores are retryable, and unexpected existing
runtime files fail validation instead of being overwritten. PrepareOnly remains
free of shell registration unless RegisterApp and both isolated test overrides
are explicitly supplied. Windows PowerShell 5 atomic replacement uses
`[NullString]::Value`; path normalization preserves drive roots.

Final production BUILD_ID: `2zIN4XNMxlJm4dS3i15lV`, in
`.release/relay-ai-build/.next-fixer-windows`. Preview roots are
`.release/Relay-AI-Fixer-Windows-ARM64/win-arm64-unpacked` and
`.release/Relay-AI-Fixer-Windows-x64/win-unpacked`. Both recipes contain 81 files;
complete exports contain 84. `.release/Spustit-Relay-AI.cmd` targets this build
and its ARM64 preview. Previous previews remain available. Version is still
1.8.0; this correction does not publish a release or build an NSIS installer.
The user must make a fresh complete export; existing USB copies do not update.

Validation:

- Launcher/reinstall: 25 passed. Windows registration/uninstall: 18 passed.
- Full suite: 1,824 passed, 2 failed, 1 POSIX-only skipped. The failures were a
  stale generated feature guide and transient Windows sharing during export
  directory publication. Regenerated the guide and added bounded rename retries
  that revalidate staging/destination before retrying; all 15 affected tests
  passed afterward. No other regression failed.
- TypeScript, changed-file lint and the fresh production build/bundle passed.
- Native dialog proof: `tests/.tmp/ui-portable-uninstall/proof.json` verifies
  visible controls, unchecked delete-data default, nonmutating Cancel and
  successful keep-data uninstall. Uses process-scoped UI automation, no desktop
  screenshots.
- Final ARM64 full UI proof:
  `tests/.tmp/ui-fixer-windows-final-arm64/proof.json`: 84 files, export 2.806 s,
  first local preparation/registration 10.933 s, repeat 3.297 s, reinstall
  12.061 s. No UI errors.
- Final x64 full UI proof:
  `tests/.tmp/ui-fixer-windows-final-x64/proof.json`: 84 files, export 4.686 s,
  first preparation/registration 12.985 s, repeat 3.168 s, reinstall 12.452 s.
  No UI errors. x64 runs under Windows ARM emulation.
- Both final builds verify actual shortcut and Registry64 contents, startup
  while the mock USB directory is detached, password locking/unlocking,
  retained history/workspace and forgotten-key state, both uninstall choices,
  reinstall, and preservation of unrelated files and the USB source.

All checks use isolated profiles, mock credentials, test Programs folders and
HKCU test subkeys. They do not register the user's real Fixer or modify their
profile. Timings are local-disk fixtures, not physical USB measurements. Windows
can retain a closed EXE handle briefly; the UI test waits up to 10 seconds for
exclusive access before uninstalling (observed up to 5.8 s under x64 emulation).

## Fixer local-copy launcher and password lifecycle - 14 October 2026

Final application BUILD_ID is `BtSDaBv4L_KsGY1T7jkKW` in the isolated
`.release/relay-ai-build/.next-fixer-local` tree. Version remains 1.8.0.
Fresh ARM64/x64 preview runtimes are under `.release/Relay-AI-Fixer-Local-*`.
`.release/Spustit-Relay-AI.cmd` now targets this build and the new ARM64 runtime.
No installer, commit, push or release was requested in this correction turn.

The user authorized copying USB Fixer locally before starting it. Build-time
export preparation now includes a PowerShell copy helper and exact hashed
`local-copy-files.json`; the desktop exporter adds a unique `exportId` to its
public record. `Start Fixer.cmd` invokes the helper before Electron loads.
The default cache is `%LOCALAPPDATA%\Relay AI\Fixer\<exportId>`. Only runtime
files and strict public/encrypted connection metadata seed a new copy. Existing
local profiles/history/workspaces are preserved; no forgotten vault is restored
from USB. Runtime integrity is checked on reuse. Owned staging cleanup is
nonrecursive and rejects links/junctions; original source folders are untouched.

Fixer main-window close now invokes the shared synchronous vault lock, aborts
runs and explicitly quits even if auxiliary windows remain. A 12-second bound
protects portable cleanup against hung hooks; Relay shutdown behavior is retained.
Replacing the session object invalidates in-flight unlocks. Redaction values
remain until process exit so pending logs continue to redact credentials.
`Lock connection` clears live credentials/access but leaves encrypted disk bytes.

The user's Ollama cloud restore failure followed selecting the public
`portable-manifest.json` after Forget. That file has no encrypted connection.
The exporter now creates top-level `Fixer connection.json` containing only the
same authenticated encrypted envelope; it remains on the source export, not the
automatic local copy. Import preflight rejects app manifests immediately. Old
intact profile wrappers are accepted only by extracting/authenticating `vault`;
their public destination/permissions are never trusted. Forget persists a
`requiresKey` marker to block requests until import/manual key restoration.
Fresh unauthenticated local endpoints retain their existing behavior. Forget
does not revoke a provider credential or invalidate encrypted backup files.

Verification so far:

- Full project suite: 1804 passed, 1 POSIX-only skipped, 0 failed, 1805 total
  (`tests/.tmp/fixer-local-suite.log`); tsc and changed-file ESLint passed.
- Isolated Next production build and bundle passed with the existing dynamic
  filesystem-tracing warnings, no new build failure.
- Real close/auxiliary-window/hung-cleanup proof:
  `tests/.tmp/ui-portable-lifecycle/proof.json` (290 ms normal, 12.14 s hung).
- Final actual ARM64 encrypted connection UI proof:
  `tests/.tmp/ui-fixer-local-connection/proof.json`: manifest rejected before
  password, missing-key probe disabled, same-JSON reimport exact key/model,
  Lock preserves encrypted bytes, native X-close exits and restarts locked,
  no persisted plaintext fixture key/password. App-only screenshots inspected.
- All 23 final Windows launcher checks pass, including missing `Get-FileHash`
  and a native addon with a path over 500 characters. Initial actual package
  checks exposed unavailable `Get-FileHash` and PS5 `MAX_PATH` handling. Built-in
  .NET stream hashing and extended-length filesystem paths solve these while
  retaining ordinary absolute-path validation and junction/UNC rejection.
- Actual final ARM64 full export/local-launch proof:
  `tests/.tmp/ui-fixer-local-export-arm64/proof.json`: 83 files, 656,850,620 bytes,
  export 3.307 s, first local preparation 8.261 s, repeat preparation 1.630 s.
  Exact fixture key/model reached only the local mock provider. Cancellation,
  settings reopen and lost-start response recovery pass. Native X-close plus
  repeat preparation preserved local history/workspace and the forgotten-key
  state, leaving the source profile unchanged. These copy timings are local-disk
  fixtures, not USB benchmarks.
- Actual final x64 full export/local-launch proof:
  `tests/.tmp/ui-fixer-local-export-x64/proof.json`: 83 files, export 4.553 s,
  first local preparation 10.856 s, repeat 1.471 s. Same key/model/password,
  native close, local history/workspace/forgotten-key preservation and original
  source profile checks pass without UI errors. This is x64 under ARM emulation.

Local fixture measurements are not physical USB throughput results. x64 checks
on this machine use Windows ARM emulation, not a physical Intel/AMD computer.

## Compact Fixer export and accurate progress - 14 October 2026

The latest performance work replaces the almost 18,000-file USB copy with a
prebuilt portable ASAR. The old export reached half of its bytes after just
42 files, leaving 17,940 files; even 90% of bytes left 4,310 files. An isolated
1,944-small-file sample attributed most time to open/realpath/lstat, not writing.
The production fix avoids those operations by packing once during release
preparation, rather than weakening per-export integrity or path checks.

- `preparePortableExport` is now async and uses pinned `@electron/asar` 3.4.1.
  The release afterSign hook awaits it. Version 2 manifests list the archive and
  native unpacked libraries; version 1 remains readable.
- App source is fully audited before packing. Portable metadata/marker and
  exactly one recognized Next cwd line are explicit overlays. Every header path,
  type, size and actual content hash is matched to audited input. Unexpected
  entries/links, path collisions, gaps/overlap/trailing data, native byte mismatch
  and wrong native architecture fail preparation. See docs/PORTABLE-FIXER.md.
- `electron/portable-export.js` uses `original-fs` under Electron: ordinary fs
  treats app.asar as a directory and cannot read its physical bytes. Node tests
  retain normal fs. Destination identity/path, exclusive-create, SHA-256/size,
  file sync, cancellation cleanup and launcher-last behavior remain in place.
- `electron/main.js` and the archived generated server use the physical portable
  workspace as cwd. Next reads its application assets inside the archive;
  native libraries remain adjacent under app.asar.unpacked. Nothing expands to
  a temporary app tree on launch. The ordinary installed app stays unpacked.
- Native progress includes completedFiles/totalFiles and archive|files layout.
  UI shows files and MB together. The archive bar uses bytes; the legacy bar
  uses files to avoid the old misleading byte-based final stretch. The UI smoke
  checks live metrics, both final counts and records full exportDurationMs.

Build: `15eDF5bV3cWGdHi5XB2Uh`, `.release/relay-ai-build/.next-export-fast`.
New test runtimes: `.release/Relay-AI-Fast-Export-ARM64/win-arm64-unpacked` and
`.release/Relay-AI-Fast-Export-x64/win-unpacked`. They reuse the audited matching
Electron/native dependency closure, replace only new compiled app/electron files,
materialize aliases from each target's dependencies and regenerate full audits.
The previous preview folders/build were left intact. The existing
`.release/Spustit-Relay-AI.cmd` now points to the new ARM64 preview; launcher
preflight passes. No installer/publishing/version change occurred in this turn.

Validation: 113 portable tests pass (including 11 preparation regressions),
TypeScript, changed-file ESLint, isolated Next build and bundle pass. Restricted
shell runs hit permission errors starting PowerShell/renaming a junction fixture;
rerunning those isolated checks with the required permissions passes.

Real full UI exports: ARM64 2.770 seconds / 642,306,766 bytes, x64 under ARM
emulation 4.686 seconds / 653,376,750 bytes, both 80 files including the encrypted
profile and record. Prior local-folder exports took about 269.5 and 346 seconds
for almost 18,000 files. Workloads/cache differ, so these are observed local
improvements, not controlled USB benchmarks. Native picker bridge, cancellation
preserving existing contents, lost-start-response recovery, reopening progress,
actual exported Fixer launch, password unlock and exact fixture key/model probe
all pass on both architectures. Proofs: `tests/.tmp/ui-portable-fast-export-arm64/`
and `tests/.tmp/ui-portable-fast-export-x64/` (`proof.json` and app-only captures).
Full final ARM64 and x64 ASAR functional smokes also pass diagnostics, allowed drive-root
fixture read, command denial/approval, real PowerShell output, Stop, history,
deletion and restart isolation (`tests/.tmp/portable-fast-fixer-ui-arm64/proof.json and tests/.tmp/portable-fast-fixer-ui-x64/proof.json`).

The main installed payload grows by approximately 234 MB of prepared archive plus
37 MB native libraries (exact build-dependent size); the exported Fixer contains
only the archive layout. Physical USB and physical Intel/AMD hardware remain
unmeasured. x64 runs here use Windows ARM emulation.

## Complete Fixer export from Relay AI - 14 October 2026

The user's final feature for this release is exporting the entire standalone
Fixer to a USB/local folder from Settings > Connections > Portable Fixer. The
architecture is automatic and follows the running app (`process.arch`): ARM64
exports ARM64, x64 exports x64 even under ARM emulation. There is no architecture
selector or runtime download. The existing searchable model picker and the
secondary Export connection only JSON flow remain available.

Implementation:

- `scripts/prepare-portable-export.mjs` creates an immutable allowlist and
  prebranded Fixer EXE/package/portable-marker/launcher overlays from the exact
  audited Windows release runtime. `scripts/release.mjs` invokes it in
  `afterSign`, after Windows version/icon editing, before NSIS archiving;
  `afterPack` is too early for the final EXE metadata. Both Fixer icons are
  included in the main release. Support lives at `resources/portable-export/`.
- `electron/portable-export.js` issues expiring one-use native-folder tokens,
  copies only manifest-listed files asynchronously, verifies SHA-256/size,
  refuses redirected/escaping paths and creates a fresh version/architecture
  folder without overwriting an existing export. Cancellation and shutdown
  clean up only files it created, preserving unrelated additions. The launcher
  is written last, after runtime/profile verification. `portable-manifest.json`
  records the build, architecture and file count.
- `/api/portable-app-export` is authenticated, main-app-only and same-origin.
  Strict bounded input accepts saved endpoint/model/password and a native
  destination token, never an arbitrary output path, key or grants. Shared
  `lib/portableExportConnection.ts` retains exactly the saved server URL,
  protocol and API key. Only public metadata and the encrypted envelope cross
  the native copy bridge. A shared crypto slot bounds concurrent exports.
- A new `profile/portable.json` contains only the selected connection metadata
  and password-encrypted vault. First launch opens Fixer locked, with repair
  commands disabled and no additional folder grants. No main-app chats, profile,
  cache, other connections, local models, MCP configuration or skills are copied.
- UI shows progress, cancellation and the completed path. Closing/reopening
  Settings resumes progress. A lost start response is reconciled against native
  status, so an accepted copy stays visible and cancellable. Password fields
  clear on submission/collapse; consumed destination selections clear too.

Build/test checkpoint: final Next BUILD_ID `9OC_MOc4c3Xit0O5hGIUq`, isolated
`.release/relay-ai-build/.next-release`; TypeScript, changed-file ESLint,
Next build/bundle and full suite 1,772 pass / zero fail / one skip. The first
real packaged test exposed a false positive treating Next's dependency directory
`@edge-runtime/cookies` as a browser Cookies file; fixed by matching private
cookie files only at the final path segment, with native/builder regressions.
The complete runtime also exposed redundant quadratic ancestry checks in the
native copy path: the initial ARM run copied 6,293 of 17,982 files in about
4 minutes 25 seconds. Native picker, cancellation, lost-start-response recovery
and reopening Settings passed before the full-copy check. This measurement is
from an isolated local folder with simultaneous ARM/x64 tests, not USB throughput.
The copier now makes one fresh ancestry walk for an existing destination tree,
checking every owned ancestor's identity, instead of rescanning each prefix.
New directory creation still checks its parent first. A 245-file nested fixture
improved from 8.2-8.6 seconds to 2.3 seconds (about 3.6x); see
`tests/.tmp/portable-export-perf/results.json`. This synthetic measurement is
separate from the full-app export. All 110 portable regressions pass after this
change, including mid-copy junction and replaced-ancestor tests. The slow initial
copies were explicitly cancelled via their authenticated APIs and cleaned up
before updating either runtime; no source files changed during those copies.
The final native ARM64 UI flow passes: actual packaged Relay AI, native picker
cancellation, an interrupted copy cleaned without changing pre-existing files,
lost accepted-start response recovery, Settings reopen during copying, a full
650,705,477-byte export, then launching the actual exported `runtime/Fixer.exe`.
It starts locked; unlocking uses the exact saved fixture key and selected model
against a local mock provider. Repair commands remain disabled. Evidence:
`tests/.tmp/ui-portable-app-export-arm64/proof.json`, `copying.png`, `complete.png`
and `exported-fixer-unlocked.png`. Captures use only Electron's app surface.
The matching x64 full-flow check also passes under Windows ARM emulation,
exporting 661,775,013 bytes; its corresponding proof/captures are in
`tests/.tmp/ui-portable-app-export-x64/`. Both reported zero page errors and
verified that the original mock key/model reached only the mock provider, with
no tool calls. These are actual release-runtime exports, not synthetic runtime
fixtures. Final full copy took 269.5 seconds on ARM64 and about 346 seconds on
x64 while both tests ran concurrently. They used local test folders: physical
USB throughput and a physical Intel/AMD machine were not tested.

Reproduce with `SPARK_PLAYWRIGHT_MODULE` pointing to Playwright's `index.mjs` and
`SPARK_EXPORT_TIMEOUT_MS=1800000`, then run
`node scripts/ui-portable-app-export.mjs --exe <unpacked Relay AI.exe> --output <proof-folder>`.
The native picker result alone is mocked; encryption, copy, exported executable,
unlock and inference probe use the actual application paths. The test uses only
isolated profiles and fixture keys. Final native engine SHA-256:
`9a93162ee8a4a9077c81d3b12c1454898a4a3d084ee7c1ab437d55ea408eb6cd`.

The main test runtime is `.release/Relay-AI-Export-ARM64/win-arm64-unpacked`;
x64 uses `.release/Relay-AI-Export-x64/win-unpacked`. Both use cached, verified
Electron 44.4.1 and matching locked native dependencies. For local test builds
only, the isolated release script sets `electronDist` to the existing audited
shell; the production script still uses the lockfile version normally. The ARM
preview's compiled server was refreshed after the response-recovery UI fix,
keeping its audited native dependency closure, then app/support hashes were
regenerated (`tests/.tmp/fixer-export-preview-refresh-proof.json`).
No new installer, published release, commit or push is part of this checkpoint.

## Startup responsiveness and manual model loading - 13 October 2026

The user narrowed slow redraw/click response to the period just after startup,
then explicitly chose to load local models only when pressing Load. The default
is now manual. Settings > Local models exposes "Load the last local model when
Relay AI starts"; it saves immediately and changes the next startup only.
`models.autoRestore` is a boolean stored in SQLite (missing/invalid defaults to
false). A disabled restore returns before model enumeration, probes or process
launch. It preserves `models.lastLoadedFile`; explicit Load does not opt into
automatic startup, and changing the preference never stops a running model.
The preference endpoint and component state avoid waiting on local-server
discovery or being overwritten by the regular status poll.

Evidence, with limits:

- Read-only aggregate inspection of the real profile found 11 chats / 365
  messages; the aggregate history query took 6 ms. No message contents or
  credentials were printed or copied. Startup log event/timing projections
  showed local-model auto-restoration taking roughly 28-47 seconds on this
  machine. The latest launch quit before that model finished loading.
- `scripts/ui-startup-perf.mjs` uses the actual native ARM64 Electron main
  process and production page, 11 small mock chats and a local mock provider.
  First Settings click to populated content was 25 ms, first Appearance 2.5 ms;
  no JavaScript long tasks. GPU compositing/rasterization are enabled. Main show
  preceded first paint by 182 ms, with three initial 65-95 ms animation frames
  reporting zero JS blocking time. This fixture has no real model restoration,
  so it does not prove that the user's original startup lag is gone.
- The large-chat controlled fixture (40 turns, 23,447 DOM nodes) reported frame
  p95 about 17 ms and typing p95 19 ms. That benchmark drives a hidden app surface
  with capture enabled; it is not a measurement of the user's visible desktop.
  Reports: `tests/.tmp/ui-startup-perf/results.json` and
  `tests/.tmp/ui-scroll-perf/relay-current.json`.
- 34 focused lifecycle/connection tests pass: defaults, disabled startup without
  scanning or spawning, manual Load, restart persistence, opt-in restoration,
  existing-process preservation, strict input and foreign-origin rejection.
  Four feature-guide checks, TypeScript and focused lint pass.

The repeated `server.started` event comes from Next standalone calling
instrumentation through separate bundle copies. Existing process-global guards
prevent a second model restore/scheduler. It is not evidence of two llama
processes. No provider/key changes, real model download, profile edits, installer,
release or push were performed for this change.

Current main preview build: **EA8RSqYkqjnTumKu0EUCv**, Next build and bundle pass,
in `.release/relay-ai-build/.next-portable`. Start
`.release/Spustit-Relay-AI.cmd` after closing the installed application. This
supersedes the preceding main preview build. Existing Fixer-*-Final packages
remain valid and unchanged because portable startup skips local-model restoration.
`scripts/ui-local-startup-preference.mjs` passes against this final build through
three native ARM64 Electron launches: default off, explicit on survives restart,
explicit off survives restart, exactly two saves, no inference/model startup or
page errors. It uses real preference API/SQLite with isolated mock metadata.
Proof and checked app-only capture: `tests/.tmp/ui-local-startup-preference/`.

## Local chat search, connection probe and startup paint - 13 October 2026

The approved main-app addition is global chat search; output libraries and
project organization remain ideas, not implemented scope. The sidebar search
icon and Ctrl/Cmd+K open a modal searching titles and public message content
across bots. `lib/conversationSearch.ts` uses bounded parameterized SQLite
queries with Unicode case/accent folding; no FTS migration or provider call.
The route returns stable message IDs and excerpts, excluding tool/reasoning
fields, withdrawn replies and hidden coding-worker chats. Navigation preserves
drafts and editor guards, opens the proper bot view, reveals ordinary folded
updates and pauses follow-to-bottom before focusing the matching message.

Portable `Test connection` uses only the saved server-side endpoint/model/key.
`lib/portableProbe.ts` sends one non-streaming, 64-token request for OpenAI,
Ollama or Anthropic protocols. The 30-second deadline includes reading the
bounded response; redirects and retries are disabled. Friendly typed statuses
replace raw provider errors. Locked/unconfigured/unsaved settings and active
tasks are guarded. Abort/revision guards discard stale UI results. This may
consume a small provider quota; it creates no chat or computer action.

The startup splash is opaque, and waits for local fonts, the bundled portrait
and two paint frames before showing. A bounded wait and a closing-window guard
prevent a delayed splash from reopening over the main app. This addresses the
reported partially drawn startup frame without claiming a measured compositor
root cause. `startupInProgress` also prevents the timed-out splash closing the
last window from quitting Electron while the server is still starting. Normal
main-window closure still quits. `scripts/ui-splash.mjs` exercises both brands
and delayed startup through the actual main process with an isolated local page.

Handoff search uses the same `toTurns`/`botConversationTurns` projection as the
chat. Cyclic transfers can hide an older message in every bot view; those rows
are omitted before applying the result limit. A match records the bot view
that can actually display it. Public rows and handoff metadata are read without
loading unrelated tool outputs or reasoning text into the search projection.

Ready build: **dGhf2PRiv0NBXJoAgSgj3** from
`.release/relay-ai-build/.next-portable`. Main test launcher is
`.release/Spustit-Relay-AI.cmd`; it uses the existing main profile after closing
the installed app. Portable outputs are `.release/Fixer-ARM64-Final` and
`.release/Fixer-x64-Final`, each with `Start Fixer.cmd` and `runtime/Fixer.exe`.
Older `*-Ready` and naming-only folders are superseded. No installer or release
was published, and source changes remain uncommitted.

Final integration proofs:

- `tests/.tmp/ui-chat-search/proof.json`: real cross-bot title/message search,
  focus/scroll, folded updates, draft preservation, keyboard, stale/deleted hits.
- `tests/.tmp/ui-splash/proof.json`: actual main-process startup, opaque complete
  splash, one show, delayed readiness/server, and normal main-window exit.
- `tests/.tmp/relay-ready-connection-ui/proof.json`: actual encrypted main export,
  packaged import/unlock/restart, saved-key-only inference probe, success/latency,
  invalid key/model/unavailable/timeout cases, unsaved/busy/stale guards and no
  added history or persisted plaintext. Also model search/single-model UI and
  readable account links.
- `tests/.tmp/portable-ui-{arm64,x64}/proof.json`: actual EXE cold launch,
  diagnostics, drive-root fixture read, denied/approved harmless command, Stop,
  chat deletion/draft preservation, restart and access/key reset. ARM64 native;
  x64 under ARM emulation, not a physical Intel/AMD host.

Tests use disposable profiles and local mock providers; no private configuration
is copied into a package. Physical USB and live-provider testing remain user
checks. App-only captures were inspected; no desktop capture was used.

## Relay AI and Fixer naming - 13 October 2026

The user selected Relay AI as the main product name. Portable starts as Fixer,
with a dedicated page metadata layout so the root title cannot reset it to the
main application's name. Native main/splash/failure windows and notifications
use the matching product name. Splash query switches to the bundled Fixer icon
and heading before the window is shown. Main internal Electron package name
remains spark-chat; portable profile/session paths stay explicitly pinned.
No user data migration, key re-encryption or stored bot rename is performed.

Portable packaging accepts exactly one Relay AI.exe or legacy RTX SPARK AI.exe
runtime input and outputs only Fixer.exe. Its copied PE icon and VERSIONINFO
strings use Fixer; versions, translations and machine type are retained.
Original audited runtimes are untouched. Future main installers/artifacts use
Relay AI/Relay-AI names, with the same appId. No installer/publish was run.

Full integrated suite: 1,736 pass, zero failures, one skip. The subsequent
handoff projection/startup/probe regression run passes 25 tests. TypeScript and
changed UI lint pass, as do production build/bundle and the final chat search
UI check. Existing UI checks assert Relay AI metadata, stable main app identity,
and Fixer native/document/app names after initial launch and restart. No live
provider credentials are used by any of these tests.

## Portable Fixer usability fixes - 13 October 2026

The USB prototype now reads explicitly granted whole-drive roots. The prior
`ensureWorkspace` always called recursive mkdir, which Windows rejects for an
existing `C:\`; it now checks existing directories and creates only on ENOENT.
Bare `C:` is still rejected as drive-relative, with guidance to use `C:\`.
Regression reads/listings use only temporary fixtures under a granted drive.

Portable conversation rows now have an accessible plain X. Running chats are
protected; confirmed deletion clears the selected chat or preserves another
chat/draft. Failed deletes retain history, and stale list results cannot restore
deleted rows. New chats appear immediately while running. The existing Fixer
portrait was exported by reading only its avatar scalar from the saved bot
profile; no connection keys/history were extracted. The bounded source PNG is
`build/fixer-avatar.png`; `scripts/make-fixer-icon.mjs` regenerates the PNG/ICO and
`lib/portableAvatar.ts`. Packaging changes only a copy of the executable's icon
resources, preserves architecture and records the branded EXE/icon hashes.

Main app: portable model lists have local case-insensitive search, selection is
preserved while filtering, and a one-model endpoint shows a read-only name unless
the saved ID disagrees with the discovered model. Google account setup links use
theme colors instead of browser blue. The redundant Agent-settings approval
selector was removed; the composer control and saved policy remain intact.

Fresh isolated build: `DunqzL0RVEGOxrIQBiGzq` at
`.release/portable-fixes-build/.next-portable`. New portable folders are
`.release/Fixer-Portable-ARM64-Updated` and `.release/Fixer-Portable-x64-Updated`.
Never replace an active runtime. Preserve an existing portable `profile/` and
`workspace/` when copying the new runtime to USB; a fresh folder can import the
same encrypted connection JSON. No installer, release or push in this iteration.

The main launcher `.release/Spustit-Spark-export.cmd` targets the fresh build and
retains the ordinary app profile. Final full suite: 1,715 passed, zero failures,
one skip (1,716 tests). TypeScript/ESLint/Next build/bundle and both architecture
packaging audits passed. Native ARM and emulated x64 actual packaged UI runs
passed whole-drive fixture reads, exported avatar, deleted-chat persistence,
failed deletes, draft preservation, approvals, stop/restart and isolation:
`tests/.tmp/portable-ui-{arm64,x64}/proof.json`. Main export/import flow passed
case-insensitive search, empty-result selection preservation, single-model
display, stale request handling, black-theme link contrast (8.49:1), unchanged
encrypted key/model import and password unlock:
`tests/.tmp/portable-fixes-connection-ui/proof.json`. These use fixture credentials
and app-only captures, not live providers, physical USB or physical Intel/AMD.

## Portable export model picker - 13 October 2026

The initial export displayed only a text field prefilled with the saved Grok ID.
It now loads a dropdown from the selected connection. Model discovery uses the
existing provider adapters behind GET /api/portable-export?endpointId=<saved-id>;
it validates that exact saved connection, performs no LAN/all-provider scan,
keeps keys server-side and sanitizes errors and returned IDs. The configured
fallback is not reported as discovered: the UI separately labels an unlisted
saved value, supports Refresh models and an explicit manual-ID toggle.
Aborted/late responses cannot overwrite a different selected connection's list.

Fresh main-preview build: 0ZB8j0g30zC3lDg8RbsW4, staged at
.release/portable-model-picker-build/.next-portable. The existing launcher
.release/Spustit-Spark-export.cmd now targets it; close the previous Spark app
first. Portable ciphertext/import is unchanged, so existing ARM64/x64
*-Connections folders remain compatible. Focused 42 tests, TypeScript, ESLint,
Next build and bundle passed. No live provider keys used by development checks.
Real native ARM UI check passed against the existing portable bundle: loading,
connection-specific lists, ignored stale replies, error/manual fallback, selection
of a nondefault listed model, encrypted export/import and restart/unlock preserving
that model and the same mock key. No plaintext fixture credentials in profiles.
Proof: tests/.tmp/portable-model-picker-ui/proof.json; app-only capture:
tests/.tmp/portable-model-picker-ui/main-model-selected.png.

## Portable NVIDIA connection reuse - 13 October 2026

The user's follow-up requests NVIDIA Inference in Portable Fixer with the same
key already saved in the main app. Settings > Connections now exposes an explicit
encrypted connection export. `/api/portable-export` is ordinary-mode only and
resolves an exact saved endpoint ID server-side; no URL/key override or discovered
endpoint can redirect the credential. It exports ciphertext only, using the shared
`lib/portableConnection.ts` fixed scrypt + AES-256-GCM envelope.

Portable settings import the envelope/password, persist encrypted data in
`profile/portable.json`, and unlock after restart. Plain connection metadata is
restored from authenticated ciphertext on unlock; modified metadata cannot redirect
the decrypted key. Wrong passwords do not mutate state. Current machine grants
are preserved on import but reset each launch. Async settings operations recheck
active runs immediately before an atomic commit and reject concurrent mutations.
The UI includes NVIDIA Inference's `https://inference-api.nvidia.com/v1` preset;
an imported saved gateway URL remains unchanged. No live credentials were read
into development tooling or used for tests. See docs/PORTABLE-FIXER.md for workflow.

This supersedes the first prototype's missing encrypted-vault limitation below.
Custom bot export is still outside this iteration; the protected Fixer is fixed.
Source remains uncommitted; this is a test build, not a release or installer.

Fresh build ID: `eYkH4GhYYVTOrohRyZptd`. ARM folder:
`.release/Fixer-Portable-ARM64-Connections`; x64 folder:
`.release/Fixer-Portable-x64-Connections`. Prior prototype folders are unchanged.
`.release/Spustit-Spark-export.cmd` opens the main app against the fresh isolated
build and the existing ordinary Spark profile (close the installed Spark first).
No actual user key was exported during development; the user supplies an export
password in the UI. No new profile or inherited grants are silently copied.

Validation: complete suite 1,706 passed / 1,707 total, one expected skip, zero
failures; TypeScript, focused ESLint, Next build and bundle passed. Both packages
passed native architecture/private-file/dependency audits (258 locked reusable
dependencies; ARM 17,820 app files, x64 17,821). Actual native ARM UI roundtrip
passed in `scripts/ui-portable-connection.mjs`: real saved fixture-key export via
the normal app's secret store, genuine download, import into the copied packaged
Fixer, same key reaching a local mock provider, restart locking, wrong-password
rejection, password-only unlock and plaintext scans of both profiles.
Evidence: `tests/.tmp/portable-connection-ui/proof.json`, app-only PNG captures,
and `tests/.tmp/portable-connections-ui.log`. Physical USB and live NVIDIA API
testing remain user checks. A minor cosmetic follow-up: the native import-file
input is visible beside the custom file button because its hiding selector has
lower specificity; selection and import still pass the real UI test.

The fresh x64 package also passed `scripts/ui-portable-fixer.mjs` under Windows
ARM emulation: real read-only diagnostics, rejected and approved harmless repair,
Stop, history reload, startup navigation and per-launch key/access reset. Log:
`tests/.tmp/portable-connections-ui-x64.log`; captures/proof in
`tests/.tmp/portable-ui-x64`. This is not a physical Intel/AMD machine test.

## Portable Fixer prototype - 13 October 2026

The user approved a first portable prototype after the 1.8.0 release. It opens
the dedicated `/portable` interface with one built-in, protected Fixer. It reuses
the existing chat loop, history, SSE presentation and exact-action approval APIs;
it does not create a second agent engine or add Jev routing. The normal harness
remains a separate mode. `/api/portable` is unavailable outside portable mode,
whose HTTP perimeter exposes only the small set of routes needed by this UI.

The connection URL, protocol and model are saved in the portable profile's
`portable.json`; chat history also belongs to that profile. The API key is entered
for each app launch and remains in process memory. It is not stored with the
connection. Changing the destination clears the prior service's key. Repair
permission and additional read-only folder grants also reset for each process,
so moving the portable folder does not carry machine-specific access to another
computer. Connection settings can be changed only while no task is running.

Fixer starts with read-only diagnostics. Enabling repair commands still requires
individual approval for every command/runtime setup. The approval card shows the
actual action arguments and offers Approve once or Deny; denial stops a command
run. Approved commands retain normal OS privileges, not a workspace sandbox.
Add folder uses the existing native picker and saves only the selected draft
grants for the current launch. The UI includes chat history, New chat, streaming
answers, activity details, error recovery and Stop. Stop sends the empty POST
required by the existing endpoint's HTTP policy.

This prototype has a fixed Fixer profile. Exporting a selected custom bot and a
portable encrypted credential vault are not implemented. The session key must
be re-entered after restart; ordinary connection settings and conversation
history remain in the portable folder. Do not describe it as leaving no files
behind or carrying an encrypted profile.

Validation: 1,675 regression tests passed, zero failures and one skipped test
(1,676 total); TypeScript and production build/bundle passed. After the packaged
test found a loading indicator hiding saved history, the portable load handler
now clears it on success too. Startup history cannot override a later New chat
selection. Electron's navigation guard allows only the selected shell path:
`/portable` here and `/` in the ordinary harness. All 16 focused navigation,
boot and packaging checks pass; changed UI/script lint passes.

Final isolated build: `.release/portable-fixer-build`, BUILD_ID
`H1zZAw3zbWqnhcE84tFOe`. Ready folders are `.release/Fixer-Portable-ARM64` and
`.release/Fixer-Portable-x64`, each with `Start Fixer.cmd`. Keep the whole folder
together. Both packaging audits passed with 258 matching runtime dependencies;
Next aliases are materialized from the chosen architecture's audited runtime,
not from the build host's native modules. Initial candidates under
`.release/portable-initial-*` are obsolete and must not be distributed.

Actual packaged smoke passed on native ARM64 and emulated x64, each copied
outside the checkout to a path containing spaces. It checks direct EXE boot,
profile/environment isolation, the real computer_info tool, rejection and
approval of a harmless PowerShell marker command, the native folder bridge,
Stop, history reload/restart, startup navigation, minimum window size, key
absence from saved profile bytes, and reset of access grants. Inference is a
local mock; no live paid provider or physical USB/Intel computer was tested.
Only the OS folder-dialog result is mocked. Visual captures use the app's own
webContents.capturePage(), never the desktop.

Evidence: `tests/.tmp/portable-full-verified.log`, `portable-build-final.log`,
`portable-package-{arm64,x64}-final.log`, `portable-ui-{arm64,x64}-final.log`,
and `tests/.tmp/portable-ui-{arm64,x64}/proof.json` plus own-surface PNGs.
Portable manifest SHA-256: ARM64
`AFED27DBDC2DDB5F299B98C90E52420A9581D9BB6A22B7255467012923D0FB44`;
x64 `5366564E7352AF201A14F48FE341A1AFA93E68B1BA2F22F229502D7BE36674C9`.
See `docs/PORTABLE-FIXER.md` for usage and build instructions. No new installer,
version bump, release publication, commit or push was performed for this
prototype. The 1.8.0 checkpoints below remain release history.

## Release 1.8.0 - 13 October 2026

This is the versioned snapshot of the work developed after 1.7.0 and supersedes
the historical preview checkpoints below. Release destination:
[GitLab v1.8.0](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.8.0).
See [release notes](../releases/RELEASE-1.8.0.md) and [test checklist](../TESTING.md). The version,
lockfile and embedded Settings > About guide identify 1.8.0. The clean source
stage is `.release/release-1.8.0-build`, BUILD_ID `m5PRaWkANayZnRzIsECvL`.

### Included behavior

- Fixer is included in the default team. Fresh profiles start with read-only
  diagnostics; existing profiles receive the one-time addition without replacing
  customizations or resurrecting a deleted Fixer. Profile imports preserve the
  troubleshooting restrictions but reset repair permission and local folder grants.
  Every enabled repair command/runtime setup requires its own approval, even in
  Auto. The shell retains normal OS permissions and is not confined by folder grants.
- Add folder uses the desktop folder picker; selection remains a draft until
  Save bot. Cancel, duplicate selection, failure and browser manual fallback are
  handled. The route is registered in the central HTTP perimeter.
- Suggested task transfers show the participants and models. Transfer, Stay and
  Cancel preserve their distinct behavior; a suitable task in the selected
  specialist's chat proceeds directly. The transfer dialog has a plain close X.
- Tailscale connection setup supports device discovery, manual URLs and explicit
  model-list testing. Direct Save includes the pending connection, section switches
  retain the draft, and saved models enter the picker without restarting.
- Jev usage records actual dispatches by purpose, including startup routing,
  retries, workers and Continue. Missing usage remains unknown; request time is
  not task elapsed time or a billing amount. Citation preparation preserves factual
  paragraph/table claims and their source context. Review remains bounded and
  advisory; coding validation belongs to the orchestrator and actual checks.

### Completed validation

The isolated staging install used `npm ci` (621 packages) with native Windows
ARM64 Node 22.23.2. SQLite, canvas and sharp native dependency checks passed.
The full suite passed 1,645 tests, zero failures and one POSIX-only skip
(1,646 total, 172.4 seconds). TypeScript, Next production build and bundle passed.
Full lint reported zero errors and 31 warnings. The product source proof covers
369 files.

ARM64 payload validation recorded 17,847 files. Actual NSIS extraction via the
decoder verified 17,919 files. The real packaged ARM64 application passed an
isolated fresh-profile smoke test: default Fixer, mock-provider chat, PDF/DOCX,
sharp, credential vault, and the real authenticated folder API/main-process
bridge. The Windows dialog's result was mocked at the OS boundary; this does
not mean the literal Windows selection dialog was visually tested.

Automated checks used isolated profiles and local provider fixtures, not personal
conversations or live model accuracy measurements. Source and package checks are
separate; earlier preview proofs do not substitute for the current installer audit.

### Final package checks and artifacts

x64 payload validation recorded 17,848 files, and actual NSIS decoder extraction
verified 17,920 files (ARM64: 17,847 and 17,919 respectively). Both package audits
against the checkout's known build credentials passed. The source index audit
checks all 776 tracked source files; profiles, credentials and installers stay
outside Git. Product-source equality was rechecked after packaging: all 369
files match, with only explicit isolated Next/Turbopack root paths adapted.

The architecture audit passed for both targets: ten native DLL/Node binaries
each, exact payload manifests, locked canvas/sharp package integrity and installer
checksums. The shared NSIS ia32 helper is an individually reviewed packaging
exception, not an ARM64 runtime dependency. Use the same ELECTRON_BUILDER_CACHE
as packaging (`.release/builder-cache`) when repeating this check.

The x64 packaged smoke also passed under Windows ARM emulation. Both app bundles
were copied outside the checkout and started with fresh isolated profiles. Checks
cover default restricted Fixer, save-only folder grants, reload/removal, the real
folder API/native bridge (OS results mocked), HTTP isolation, native encrypted
vault, sharp image processing, PDF rendering, DOCX/text upload and mock chat.
Own-window captures from webContents.capturePage were visually inspected; no
desktop screenshots were used. No installed app or personal profile was changed.

Local artifacts are in `.release/release-1.8.0-build/dist/`:

| Installer | Bytes | SHA-256 |
| --- | ---: | --- |
| `RTX-Spark-AI-1.8.0-windows-arm64-setup.exe` | 177523882 | `165b86b6dadc419555e1d173bfa1c4f69c54dd5af05131614c538ecb301067b2` |
| `RTX-Spark-AI-1.8.0-windows-x64-setup.exe` | 184695834 | `23849be8f46ba94b4d93df5526155ce0af9dc9a6bb71a66b699b88cf1de92399` |

The five release assets are the two installers, SHA256SUMS.txt and both
manifest-win32-{arm64,x64}.json files. Publication requires remote main and
tag v1.8.0 to match the intended source commit and verifies each asset against
GitLab's server-computed file_sha256 before creating the release. Existing
releases are immutable. This is registry metadata verification, not a claim
that every uploaded installer byte was downloaded again.

Retained local proof (ignored):

- `tests/.tmp/release-1.8.0-{npm-ci,host,tests,lint,tsc,package,architecture}.log`,
  private-{arm64,x64}, smoke-{arm64,x64} and source-audit logs with the same prefix.
- `.release/release-1.8.0-source-proof.json`.
- Under the clean stage: `tests/.tmp/ci-host-proof.json`,
  `tests/.tmp/release-arch-proof.json`, `tests/.tmp/ui-packaged/{arm64,x64}-proof.json`
  and app-only captures; NSIS proofs: `.release/nsis-extraction-D0EjKv/proof.json`, `.release/nsis-extraction-Sukrv8/proof.json`.

The Windows installers are unsigned. ARM64 startup was native; x64 startup was
emulated and does not establish native Intel/AMD behavior. No macOS package was
built. Checks above are local results, not a claim of a successful GitLab CI
pipeline; no runner/service was provisioned. The literal Windows selection
dialog and installation over a user's existing profile were not exercised.

## Development history leading to 1.8.0

## Release readiness check - 13 October 2026

The readiness rerun caught a missing /api/bots/folders entry in API_POLICIES:
the previous picker UI mock hid the central middleware's 404. The endpoint is
now explicitly JSON POST only. A new perimeter test checks authentication,
origin, body and method restrictions; ui-fixer now probes the real authenticated
POST and rejects GET before mocking the OS dialog result.

Final full regression suite: 1,643 passed, zero failures, one POSIX-only skip
(1,644 tests), tests/.tmp/release-readiness-final-20261013.log. Full ESLint has
zero errors and 31 warnings; changed-file lint passes. Production build,
TypeScript and bundle pass (release-readiness-build-20261013.log).
The corrected native ARM64 Electron UI passes too, including the real API through
middleware before OS-result mocks (release-readiness-ui-20261013.log). The native
Windows folder dialog itself remains part of the manual packaged smoke check.

Both preview launchers select .release/jev-layout-20261013/.next-release-ready,
build ql4myfMq2xudAtatT5sAm; launcher --check passes. The duplicate folder-picker
checkpoint in root HANDOFF.md was consolidated.

Ready to prepare the next release candidate, not a published or installer-tested
release. Version remains 1.7.0. Still required before publication: new version/
release notes, clean staged dependencies, architecture-specific packaging and
private-data/native-architecture/NSIS extraction audits, fresh-profile packaged
startup (including real folder dialog), checksums and GitLab publication.
Historical 1.7.0 installer proofs do not establish current-package readiness.
No installer, version bump, commit or push was made for this readiness question.

## Fixer native folder selection - 13 October 2026

`ComputerAccessSettings` Add folder calls POST `/api/bots/folders`, which reuses
Electron's `__sparkChatPickFolder` with an optional dialog title. Existing workspace,
skills and Obsidian callers retain their default behavior. The new route is guarded
by same-origin JSON and validates the selected directory with `validateComputerAccess`.
It returns a canonical draft path; it never saves bot permissions or selects a new
workspace. Cancel returns null, no native picker offers manual entry, picker errors
are displayed, and duplicate Windows path spellings do not create duplicate rows.
The user must still Save bot. UI controls are disabled while choosing a folder.

Manual user reports: first repair command declined, second accepted with FIXER_OK;
an additional folder read succeeded after correcting test.txt to test.txt.txt.
These screenshots do not independently prove the removal/revocation scenario.

Validation: four new route tests pass (canonical selection, no grant/workspace
mutation, cancel versus absent picker, invalid selections and same-origin guard).
TypeScript, changed-file lint, build/bundle and isolated ARM64 Electron UI pass.
The UI mocks only the OS result boundary and checks cancel/error/select/duplicate,
actual save/reload and diagnostics, plus dark/light/narrow app captures. The native
Windows dialog itself was not visually exercised. Logs are
`tests/.tmp/fixer-folder-{build,ui}.log`; proof/captures are under preview
`tests/.tmp/ui-fixer`. Full-suite validation for the preceding Fixer work is below.

The combined preview launchers select `.release/jev-layout-20261013/.next-fixer-folder`,
build `I0uLizB3i62tus1hf2Jw4`. No installer, version change, release or push.

## Fixer: computer diagnostics and approved repairs - 13 October 2026

The user requested implementing the previously discussed Fixer for the combined
test preview. It now appears once in fresh/existing real profiles, links from
Spark's permitted teammates and inherits the selected app model unless configured
otherwise. Existing custom profiles, name collisions, full teams and deleted
Fixers are preserved. The neutral preset test roster deliberately skips migration.

`BotProfile.computerAccess` holds `commands: disabled | ask` and up to eight
canonical local read-only folder paths. `computer_info` reads fixed OS/CPU/memory
and executable-presence data without executing programs or returning identity or
environment dumps. Presence is explicitly not a working-installation/version
check. `computer_files` reads/lists a selected grant with bounded existing file
helpers; absolute paths, traversal, ADS, escaped junctions and replaced roots fail.
The shared workspace remains readable. Bot settings can revoke command permission
or remove grants. Persisted protection cannot be silently omitted by older clients.

`computerToolAllowed` intersects the visible catalog and actual execution before
early delegation/setup branches. Protected profiles may only diagnose/read/search,
plus `run_command` and `ensure_runtime` when enabled. These always use exact-action
approval even in Auto; background commands are blocked. Live access is compared to
the dispatch snapshot again after awaits and workspace queueing, including calls
without an explicit bot snapshot. Approval binding already includes the full live
profile, so changing access invalidates a waiting decision. Normal OS privileges
still apply to approved commands: neither workspace nor folder grants sandbox the
shell, and no administrator rights are granted automatically.

Other mutation channels (including fused file verification, MCP/skill setup, bot
editing, delegated coding and scheduled actions) are unavailable to protected
profiles. Completion/Continue do not automatically run project scripts or replay
an earlier coding contract. Repairs must be checked through explicit diagnostics
or a separately approved command. Existing Jev advisory review remains. The bot's
persona explains this narrower workflow instead of calling unavailable contracts.
Ordinary bots' prompt text is preserved to avoid changing tight context budgets.

Existing description-based Jev routing distinguishes computer setup from building
software. Fixer is a specialist job candidate, never a coding worker or reviewer.
Converted protected bots cannot transfer through retained teammate preferences or
manual/legacy routing APIs. TypeSafe's deterministic-workflow principle is reused;
there is no new provider API integration or probabilistic authorization.

Bot import previously discarded tool restrictions; it now validates/preserves
them. Imported protected profiles keep protection but reset command permission
and local folder grants, with an explicit compatibility warning. Merging an older
bundle cannot erase an existing protection boundary.

Validation: 1,638 passing tests, zero failures, one POSIX-only skip; TypeScript,
changed-file ESLint and production build/bundle passed. New tests cover migration,
imports, routing, path boundaries, direct forged actions, Auto approvals for every
command/runtime setup, rejection and grant revocation. Native ARM64 Electron UI
uses the actual bots/settings/chat APIs with isolated configuration and a local
model fixture; it checks persistence, revocation, real computer_info output and
dark/light/narrow own-window captures. No real provider inference or software
installation was used. Logs are `tests/.tmp/fixer-{full-final,build-final,ui-final}.log`.
An initial full run caught 16k budget regressions from global prompt additions;
those additions were removed, the protected-only persona retained, and the final
full suite passed. No limits or assertions were relaxed.

Launch `.release/Spustit-Spark-test.cmd` (or the Jev launcher) after closing the
installed app. Both select `.release/jev-layout-20261013/.next-fixer-final`, build
`C5OjOR3wEFiFxVwzZgNTf`, with the earlier transfer/Jev/Tailscale changes included.
This manual preview uses the normal profile; automated tests do not. No installer,
version bump, release, commit or push was requested or performed for this feature.

## Transfer close icon and user test results - 13 October 2026

The user confirmed that all transfer/confirmation scenarios work, and requested
a plain close X without the rounded focus ring. `RoutingConfirmation` now uses
a small SVG X with a transparent, borderless hit target in default/hover/focus
states. Keyboard focus remains visible through accent color and a heavier X
stroke; the other dialog buttons keep their focus outlines. Cancel/Escape,
accessible naming and the routing workflow are unchanged.

Read-only audit of the three user-supplied exports (exports were not copied into
source control; all numbers are observed in these runs, not general accuracy):

- `point_1.json`, run `mv6fum8arh7iqb`: Einstein, DeepSeek v4.1 Flash on Ollama
  cloud; completed in 62.9 s, 13 tools, report written, 3/3 deterministic checks.
  Jev 4/4 requests succeeded. Six factual table checks: one supported, four not
  shown, one unclear; no contradiction. Coverage: 23 omitted, 25 unlinked units.
- `point_2.json`, run `mv6fwut09uk2do`: Spark retained GLM-5.3-flash on the
  GB300 Tailscale connection; completed in 19.5 s with five source fetches.
  Jev 3/3 requests succeeded; five supported claims and one unclear; no
  contradiction. Coverage: 14 omitted, 28 unlinked units. Bot/model outcomes
  corroborate Transfer versus Stay; the explicit click is not in the exports.
- `programing.json`, run `mv6g1qm9uqln30`: Spark parent and a completed coding
  worker; 58.4 s, one worker file change (`pocitadlo.html`, 2,987 bytes), 5/5
  checks passed, 36/160 shared requests. No recorded failures or budget stop.
  Jev correctly N/A for code validation; two successful startup calls only.
  The receipt proves file/content checks and isolated page-load validation,
  not actual +/minus/Reset/reload interactions. This download contains a receipt,
  not the complete conversation/browser trace. Spark's normal current-file-read
  and fresh-verification completion gates remain in force.

The citation-layout fix is active: checks contain factual, labelled table units
instead of URL lists. Remaining research quality work is passage retrieval:
Czech claims can select navigation/introductory English source text rather than
the relevant section. English quotations helped five claims in the second run.
Some citations also do not establish the assertion (e.g. an installation chapter
cannot establish every architecture claim); incomplete review is not always a
false alarm. Separately, table rows currently occupy distinct selection groups,
so an early table can take all six review slots. Consider retaining section
diversity without recombining independent table facts. No Jev thresholds,
coverage counters or semantic outcomes were changed in this UI-only follow-up.

TypeScript, changed-file lint, production build/bundle and the isolated native
ARM64 Electron routing flow passed. Dark/light own-window captures were visually
checked. Preview: `.release/jev-layout-20261013/.next-dialog-close`, build
`Y4bFP6fApIwkuPFmO8TW_`. Both Spark/Jev test launchers select it; close installed
Spark first. Manual preview uses existing settings/history; automated checks used
temporary profiles and mock providers. Logs: `tests/.tmp/dialog-close-build.log`,
`dialog-close-ui.log`; captures/proof in the preview's
`tests/.tmp/ui-routing-confirmation`. No installer, release or push was requested.

## Jev factual citation units - 13 October 2026

The user requested this fix in the same test preview as transfer confirmation.
`lib/researchChecks.ts` now binds a clearly citation-only trailing line/list to
the adjacent factual paragraph, including URL/document labels. The paragraph's
actual assertions drive passage retrieval and Jev questions. Metadata-only
citations no longer replace the assertions being judged. Headings, bibliography
sections, blockquotes and code blocks stop citation inheritance.

Comparison tables retain column labels and row identity. A dedicated Sources
column or explicit `Table sources:` trailer can cite the row/table respectively;
otherwise each factual cell retains its own citations. A cited first-column
assertion is preserved independently, while empty cells/source-only tables do
not invent claim checks. Missing citations, fetched sources and skipped units
remain visible. Exact evidence provenance, source-quality checks, thresholds,
the six-check/24 KB budget and advisory-only behavior are unchanged.

Adapted mechanism: the live TypeSafe citation cookbook's narrow claim/recorded
passage comparison and separation of source lookup from semantic judgment:
https://docs.typesafe.ai/cookbooks/citation_check . This is local deterministic
input preparation, not a new API integration or a claim about model accuracy.

Read-only replay of research run `mv6bokcwt4ppac`: the saved five checks contained
four URL lists and an entire 11-row table. Newly prepared input contains four
actual narrative claims and one scoped comparison cell, with no per-check
source-limit omission. Coverage changed from 30 unlinked/1 omitted to 19
unlinked/29 omitted because the table/paragraphs now expose genuine individual
units; 21,475 bytes fit, a sixth check does not. This long report remains only
partially reviewed. Replay did not call a model or rewrite historical judgments.

Validation: 157 focused research/integration regressions pass, including 24 new
layout/provider-input cases. Tests use authored sources, local mock providers and
isolated profiles/databases. They cover question input, source passage selection,
receipt/cache persistence and preservation of gaps despite a favorable mock
judgment. Full native ARM64 suite: 1,615 passed, no failures and one POSIX-only
skip. TypeScript, changed-file lint and production build/bundle passed. The
combined preview is `.release/jev-layout-20261013/.next-jev-layout`, build
`1J-o15hB93SfQAjOLEzSu`. Both `.release/Spustit-Spark-test.cmd` and
`.release/Spustit-Jev-test.cmd` select it; close installed Spark first. The manual
preview uses the existing profile. Native ARM64 Electron routing-confirmation
flow passed in dark/light/narrow modes after correcting the staged Electron
runtime path. Logs: `tests/.tmp/jev-layout-focused.log`, `jev-layout-full-tests.log`,
`jev-layout-build.log`, `jev-layout-ui.log`; own-window captures/proof live in the
preview's `tests/.tmp/ui-routing-confirmation` folder. No live inference was used.
No installer/release/push or personal settings/history modification is part of
this task. Published version remains 1.7.0.

## Confirm task transfers - 13 October 2026

The user wants automatic routing to propose a different bot, then wait for a
choice, because they sometimes prefer the current bot's model. They explicitly
clarified that a task suited to the already selected bot must proceed without
a dialog. This includes a fresh coding task already entered in Mia's chat:
normal Spark review remains enabled. No manual routing menu was reintroduced.

`app/page.tsx` retains the exact pending send while `RoutingConfirmation` shows
current/target models and connections, plus the reviewer for coding. No new chat
or run starts before Transfer/Stay. Stay clears the proposed coding route and
uses existing server-side `keepCurrentBot` enforcement for that run, without
editing bot settings. Both choices reuse the original Jev usage ticket; neither
repeats inference. Escape/close leaves draft+attachments intact. Navigation or
unmount cancels the single-settlement decision gate, and queued follow-ups are
returned to their original composer. The inference timeout ends before human
waiting. Model selection is disabled throughout routing so the displayed and
submitted model cannot drift through a concurrent picker change. Existing server
permission checks still run when creating the conversation and starting the run.

Validation: full native ARM64 suite passed 1,591 tests, zero failures and one
POSIX-only skip (`tests/.tmp/routing-confirmation-tests.log`). After the user's
same-bot clarification, eight targeted routing/guide tests passed again, plus
TypeScript and changed-file lint. Isolated production build/bundle passed:
`.release/routing-confirmation-20261013/.next-routing-confirmation`, build
`uS7EEKjrwYmWNLBqa3fOA` (`routing-confirmation-build.log`). Native ARM64 Electron
checks passed with temporary profiles and local mock providers:

- `scripts/ui-routing-confirmation.mjs`: specialist/coding accept and stay,
  exact models, no pre-consent mutation, attachments/ticket preservation,
  duplicate clicks, Escape/close, same-worker direct work, unchanged team
  continuation, stale navigation/reload and dark/light/narrow appearance.
- `scripts/ui-coding-orchestration.mjs`: actual API orchestration with mock
  models, confirmed coding/specialist routing, Stay using the current model,
  server-enforced handoff blocking, independent review, existing-team follow-ups,
  Continue, approvals, Stop and navigation cancellation.

Logs: `tests/.tmp/routing-confirmation-ui.log`, `routing-coding-ui.log`.
Own-window capturePage captures/proof are retained inside the preview's
`tests/.tmp/ui-routing-confirmation` and `tests/.tmp/ui-coding-orchestration`.
Manual launcher `.release/Spustit-Spark-test.cmd` (also the existing Jev test
launcher) uses the user's settings/history; close installed Spark first. The
automated tests never used that profile. No installer, release, push or personal
configuration mutation. Published 1.7.0 is unchanged.

The subsequent citation-unit checkpoint above fixes the preceding real-run
audit's URL-list/whole-table preparation defects. The supplied coding run
independently passed Mia's and Spark's browser checks.

Discussed next: a Fixer bot for Windows ARM64 diagnostics, installation and repair.
The user endorsed the concept and asked how to configure access. Current Bot
settings expose tool groups, while workspace and approval mode are shared.
Any future per-bot folder/system access rules must be enforced by tools; a prompt
or the existing file-tool path confinement does not sandbox PowerShell. Proposed
diagnostics-first behavior and confirmed system changes are design only, not a
shipped Fixer profile or computer-access permission system.

## Jev usage and measured quality - 13 October 2026

After the user's real Tailscale validation, the next approved work was to measure
Jev's decisions and expose all its requests, tokens and latency. No thresholds,
bot permissions, approval policy or working-request allowances were changed.
This work and the Tailscale changes remain local; published 1.7.0 is unchanged.

`lib/jevUsage.ts` records actual TypeSafe HTTP dispatches, including startup
routing, retries and failed requests. It stores only attribution, purpose/model,
timestamps, safe error categories, timing and provider-reported token counts.
Missing usage is NULL; reported zero remains zero. The new `jev_requests` table
is independent of task-budget accounting, so startup calls do not newly consume
working requests. Receipt export exposes fresh run totals; the task endpoint
aggregates workers and Continue; Diagnostics exposes the last seven days,
including unattributed/aborted preflight calls. Existing history is not backfilled
as free usage; the tracking start is displayed. Attached rows cascade on chat
deletion, so this is a retained local ledger, not a provider billing statement.
HTTP success is labelled received, never a correct judgment. Unfinished attempts
may be in progress or interrupted. Durations are sums, not task wall-clock time.

`lib/jevRoutingUsage.ts` correlates pre-run requests using a random one-shot
10-minute ticket, prompt hash, actual saved message and server-validated bot/chat
destination. Newly routed conversations register inside their normal creation
transaction. Changed prompts, stale navigation, replay, unrelated chats and
Continue cannot borrow a routing result. Tickets confer no execution permission.
Telemetry write failures are best-effort and cannot discard a valid judgment
or prevent an already-budgeted HTTP request; SQLite fault injection covers both
INSERT and UPDATE failure paths.

`Jev usage` is a collapsed disclosure in Run details, with per-purpose counts,
input/output tokens and request time, plus a weekly view in Settings > Diagnostics.
No monetary cost is inferred without billing rates. A zero-record scope says
"No recorded requests" rather than implying old calls were free.

Live evaluation: `docs/reports/JEV-QUALITY-2026-10-13.md` describes the new authored CZ/EN
fixture and repeatable production-path runner. One bounded pass made 20 calls to
jev-1.13.0, all HTTP 200: 10/10 routing decisions agreed, 2/2 intended abstentions,
6/6 source decisions agreed and 2/2 absent passages remained coverage gaps.
Median case time: routing 284 ms, sources 306 ms. Provider usage: 36,492 input and
1,962 output tokens. This is a small development smoke set, not broad accuracy,
confidence calibration or live-web retrieval validation. No tuning followed.
The installed credentials were accessed in memory via an isolated helper;
original profile file hashes were unchanged. Raw sanitized proof lives in
`tests/.tmp/jev-quality-live-20261013/`.

Validation: full native ARM64 suite passed 1,586 tests, zero failures and one
POSIX-only skip (`tests/.tmp/jev-all-tests.log`). After the final telemetry fault
guard and wording fixes, all 25 new regressions passed (`jev-new-tests.log`).
TypeScript and changed-file lint passed. The isolated production build/bundle
passed at `.release/jev-measurement-20261013/.next-jev`, build
`9SkiEL6TaVFfXXFM4QmP9` (`tests/.tmp/jev-preview-build.log`).
The isolated native ARM64 Electron check also passed, using real seeded metadata
and no inference: run/task/week totals, unknown versus zero tokens, unfinished
requests, collapsed disclosure, light/dark appearance and narrow window.
Own-app captures and proof: `tests/.tmp/ui-jev-usage/`; execution log:
`tests/.tmp/jev-usage-ui.log`. Preview launcher: `.release/Spustit-Jev-test.cmd`
(validated with `start-local-fix.mjs --check`). Close installed Spark first;
manual preview uses existing settings/history, unlike the isolated automated checks.
No installer was built and nothing was pushed.

## User validation: Tailscale - 13 October 2026

After testing the save/picker fix below, the user confirmed: "tailscale je overeno,
jede to" (Tailscale is verified and works). The live-connection validation item is
therefore complete for the user's setup. This is user-reported evidence; no new
automated live-network measurement or broader server/platform coverage is claimed.
Including the feature in the next published release remains pending.

## Tailscale save/picker fix - 12 October 2026

The user found that a filled Tailscale form disappeared without saving and its
models were absent from the top picker. Reproduced in isolated native ARM64
Electron on the original preview: direct **Save settings** returned 200 and
closed Settings, but persisted only the old endpoint. The helper's local state
was separate from the parent's saved connections and was discarded on tab change.
Baseline evidence: `tests/.tmp/ui-tailscale-baseline/proof.json`.

The settings editor now owns the pending form and its expanded state. Main Save
validates and stages this pending endpoint using the same immutable helper as
Add connection. Failed validation/save retains the form; invalid input returns
to the Connections editor. Explicit Add clears the helper after staging, so the
following Save cannot append it twice. Saved IDs remain reserved to prevent a
new server from inheriting old credentials. The existing onSaved catalog refresh
is reused; the active model remains selected. Saved servers are ordinary
connection cards below the helper, not prefilled helper entries.

Regression coverage now includes direct Save without Add, tab retention,
invalid-URL rejection, immediate picker update **without reload**, reopening the
saved card, explicit Add/Save without duplicates, and authenticated post-save
catalog requests. Unit checks cover persisted config serialization, failed-save
retry staging, unchanged baselines, duplicate/cap rejection and reserved key IDs.
See `scripts/ui-tailscale.mjs` and `tests/remote-model-connection.test.mjs`.

Fresh preview: `.release/tailscale-save-20261012/.next-tailscale`, build
`e4wKS5U8LPbfU9BAed33D`; `.release/Spustit-Tailscale-test.cmd` now selects it.
Close the installed Spark before launching; the manual preview uses existing
settings/history. No installer, release, push or personal configuration change
was made for this fix.

Validation: 25 targeted checks, TypeScript, changed-file lint, production
build/bundle and the expanded native ARM64 Electron regression passed. The UI
test recorded exactly two settings saves and 11 authenticated metadata requests,
with no reload before either picker assertion. App-only dark/light captures were
inspected. Proof: `tests/.tmp/ui-tailscale/proof.json`; UI/build logs:
`tests/.tmp/tailscale-save-ui.log` and `tailscale-save-build.log`.
The broad suite recorded 1,561 passes, one failure and one POSIX-only skip:
the existing orchestration test "phase reminders are keyed by worker and capped
at three per parent context" hit its run timeout during concurrent build/testing.
All 26 tests in that file passed on the isolated rerun, including the timed-out
test in about 6.2 seconds; this does not establish the precise cause of the
original timeout. No orchestration code was changed.
Full-suite log: `tests/.tmp/tailscale-save-full-tests.log`; isolated rerun:
`tests/.tmp/tailscale-save-orchestration-recheck.log`. All connection tests used
mock providers and a temporary profile; no real tailnet reachability is claimed.

## Development after 1.7.0: remote model connections over Tailscale

The user requested access to remote model endpoints and explicitly selected that
scope instead of remote control of the harness. Settings > Connections now has a
collapsed Tailscale helper. It reads the installed client's status and visible
devices on opening/Refresh, suggests URLs for Ollama, llama.cpp, vLLM, LM Studio
and other OpenAI-compatible servers, and supports manual URLs, ports/proxy paths
and optional model-service keys. Test remote server uses the existing provider
model-list route; Add connection creates an unsaved ordinary connection. Save
settings persists it and the existing model picker discovers its models.

Implementation: `app/TailscaleConnections.tsx`, `app/tailscale.module.css`,
`lib/remoteModelConnection.ts`, `lib/tailscale.ts`, `lib/tailscaleTypes.ts`,
`app/api/tailscale/route.ts`, and small AgentSettings/perimeter integration.
The read-only CLI uses fixed argv `status --json`, absolute installed executable
lookup, no shell, hidden window, 8-second timeout and 4 MiB output bound. The
response exposes only bounded device name/DNS/IP/online state (up to 200 peers),
omitting account, authentication and node-key data. Concurrent refreshes coalesce;
completed snapshots are not cached. Unknown online state stays unknown. A
Tailscale-online device is not evidence of a working model service. Missing CLI,
stopped daemon, sign-in/approval and userspace-mode states get explicit guidance.

No installation/login/firewall changes, remote runtime starts, public exposure,
automatic peer/port scans or live inference. Existing model APIs and secret
storage are reused. New IDs reserve both saved and draft connections, preventing
a removed-but-unsaved connection's stored key from leaking into a new draft.
Destination edits clear draft keys and abort stale probe results. CLI lookup
supports Windows ARM64/x64 and standard macOS/Linux locations; actual OS/network
coverage beyond the Windows ARM64 mock integration is not claimed.

Setup: [TAILSCALE.md](../TAILSCALE.md). Official CLI, MagicDNS, Serve and package docs
inform the implementation. TypeSafe's deterministic-code guidance applies here;
Jev does not decide networking, authorization or reachability.

Validation: 22 targeted regressions (12 CLI/status, 4 remote connection/config,
6 HTTP perimeter) pass, as do TypeScript and changed-file lint. Fresh isolated
production build/bundle: `.release/tailscale-20261012/.next-tailscale`, build ID
`oHEZ1RCyZu_AghRR13-mc`. Native ARM64 Electron check
`scripts/ui-tailscale.mjs` passed against this build: missing/login/connected
states, five server presets, manual URL, folding, explicit authenticated probes,
401 secret-echo suppression, no automatic probes or saves, one draft/save/reload
cycle, model catalog/picker and unchanged selected model. Dark/light screenshots
were captured through the application's webContents and visually checked.
Proof: `tests/.tmp/ui-tailscale/proof.json`; logs `tests/.tmp/tailscale-*.log`.
All providers/status were isolated fixtures; no real tailnet or personal profile
was touched by validation. Full regression suite: 1,559 passed, zero failures,
one existing POSIX-only skip (1,560 total, about 172 seconds).

Manual preview launcher: `.release/Spustit-Tailscale-test.cmd`. Close the installed
Spark first; launching this preview deliberately uses the existing settings and
history. No installer, version bump, tag or publication was made for this change;
the published 1.7.0 installers do not include it.

## Release 1.7.0 - 12 October 2026

This is the versioned snapshot of the work developed after 1.6.0. It supersedes
the historical development checkpoints below. Release destination:
[GitLab v1.7.0](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.7.0).
See [release notes](../releases/RELEASE-1.7.0.md) for the user-facing changes. The application
version, lockfile, README and embedded Settings > About guide all identify 1.7.0.

The release includes automatic specialist routing with bounded role instructions,
main-bot/worker coding orchestration, ordered coding/review output, guarded text
diffs and Undo, project verification and loop recovery, and the research source
preparation/citation improvements recorded below. Jev remains advisory for answer
review; incomplete evidence is neither a confirmed error nor a verification pass.
The latest live Einstein run is one successful routing observation, not a measured
classification accuracy or proof of every claim in its report.

### Final local validation

- Clean `npm ci` in `.release/release-1.7.0-build`: 621 packages. Native Windows
  ARM64, Node 22.23.2; host checks confirmed native SQLite, canvas and sharp.
- Full regression suite: 1,543 passed, zero failed, one POSIX-only skip (1,544 total,
  about 164 seconds). TypeScript passed. Lint: zero errors, 31 existing warnings.
- Production Next build/bundle passed. Build ID: `cL6DlEl1ELG1YOynKIWKG`.
  All 347 product source files match the working source; the isolated build adds
  only explicit Next/Turbopack root paths. It contains no developer profile.
- Payload audits and comparison with the checkout's known credentials passed for
  both targets: 17,835 ARM64 runtime files and 17,836 x64 runtime files. Git index
  audit also passed; installers, profiles, configuration and keys stay outside Git.
- Actual NSIS decoder extraction verified every file against the unpacked app:
  17,907 ARM64 files and 17,908 x64 files, including the main EXE and external DLLs.
- The structural architecture audit passed for both targets: ten native DLL/Node
  binaries per architecture, complete payload manifests, locked native-package
  integrity and final installer checksums. Use the same `ELECTRON_BUILDER_CACHE`
  as packaging (`.release/builder-cache` here); the reviewed shared NSIS ia32
  helper is checked against that cache and is not an ARM64 runtime dependency.
- Clean-profile packaged smoke passed outside the checkout: ARM64 **native**, x64
  **emulated on ARM64** (`--allow-emulated`). Each checks empty history/tasks,
  HTTP isolation, native encrypted vault/main-process bridge, actual packaged
  sharp resize/PNG decode, PDF/canvas, DOCX/text upload and a mock-provider chat.
  No personal profile or paid/live inference was used. Visual inspection used only
  the application's `webContents.capturePage()` output.

The earlier full isolated Electron orchestration check also passed on the same
product changes, covering coding/noncoding routing, contextual continuation,
approvals, delayed navigation, worker output, source review and Stop.

### Artifacts and retained proof

Local artifacts: `.release/release-1.7.0-build/dist/` (ignored, not committed).

| Installer | Bytes | SHA-256 |
| --- | ---: | --- |
| `RTX-Spark-AI-1.7.0-windows-arm64-setup.exe` | 177516695 | `53c335c76b2d01e8d2b35daab641155673774b0d879167e36b4b57e369fa0da2` |
| `RTX-Spark-AI-1.7.0-windows-x64-setup.exe` | 184687691 | `215a32dfdf1011aaedbece3554b9599a01791b247f7dce61b2c271f4c0545e41` |

The release has two installers, `SHA256SUMS.txt` and both
`manifest-win32-{arch}.json` payload manifests. Publication verifies all five
local file hashes against GitLab's server-computed `file_sha256` metadata before
creating the release. This is registry integrity verification, not a claim that
all uploaded installer bytes were downloaded again. Existing releases and their
files must never be overwritten.

Local proof locations (not committed):

- `tests/.tmp/release-1.7.0-{npm-ci,tests,lint,typecheck,package,architecture}.log`;
  `release-1.7.0-private-{arm64,x64}.log` and `release-1.7.0-smoke-{arm64,x64}.log`.
- `.release/release-1.7.0-source-proof.json` records product-source equality.
- Under `.release/release-1.7.0-build/`: `tests/.tmp/release-arch-proof.json`,
  `tests/.tmp/ci-host-proof.json`, `tests/.tmp/ui-packaged/{arm64,x64}-proof.json`
  and app-only captures; `.release/nsis-extraction-CGaArV/proof.json` (ARM64)
  and `.release/nsis-extraction-rlpk4F/proof.json` (x64).

The installers remain unsigned. x64 emulation is not native Intel/AMD validation;
no macOS installer was built. GitLab CI now requests a `windows-arm64` runner,
but no runner/service was provisioned in this release work. The checks above are
local results, not a claim of a successful GitLab pipeline. Both installers
preserve the existing application profile; no installed app or user data was
changed during packaging and testing.

## Development history leading to 1.7.0 - 12 October 2026

The following checkpoints record work on `codex/coding-orchestration` before the
1.7.0 version bump and packaging described above. The user confirmed Windows ARM as
the primary development/test platform. One ARM64 GitLab runner is sufficient initially;
an optional x64 runner would provide separate native Intel/AMD verification.

### Live research rerun and release assessment - 12 October 2026

User-supplied export `mv5gh9udr8k3ud` confirms Einstein (`ownerBotId: reviewer`)
handled the original Windows ARM64/WSL comparison. The preceding version-3
`routing.task_decision` selected `stay` at probability .92, confidence .91. This
is one successful live retention decision, not a general routing accuracy score.

The run took about 92 seconds, with 19 successful tools, no recorded failures,
retries or output cutoffs, and no repair loop. The Markdown report's recorded
SHA-256 matches the saved file. All four deterministic source-fetch checks passed;
these establish fetched sources, not the truth of every claim in the report.

Jev was available (624 ms). Its advisory result was `uncertain` / `possible concern`,
leaving the run at `needs_review`. The official-citation criterion leaned unmet
(.83 probability, .74 confidence). One historical Vulkan comparison was not shown
by the paired current-release page; a GPU-installation citation lacked matching
tool evidence. Four additional claim units and 41 unlinked blocks were outside
the bounded citation checks. The report also overstated some support: it called
all references fetched despite snippet-only entries, and a positive table cell
for WSL Vulkan was qualified later as theoretical/unverified. These are answer
quality/coverage limitations; do not weaken Jev thresholds or claim full factual
verification to obtain a green label.

The complete suite on the current routing preview passed 1,543 tests, zero
failures, one POSIX-only skip (1,544 total, about 160 s). Log:
`tests/.tmp/research-routing-release-full-tests.log`. Together with the already
passed TypeScript, lint, production build/bundle and isolated Electron workflow
checks below, no new harness blocker was found. The code is ready for a versioned
release package. Before publication, rebuild and smoke-test the installer from
this final source; the older ARM64 installer below predates the routing fix.
This assessment does not publish a release or modify the user's run/history.

### Research role routing correction - 12 October 2026

The user reported technical research repeatedly moving from Einstein to Elon.
Read-only inspection of the existing profile confirmed both bots are permitted
teammates with the intended roles. The last three routing decisions selected
Elon for the same Windows ARM64/WSL runtime comparison at probability .85/.86/.86
and confidence .83/.84/.84. Earlier similar choices stayed with Einstein only
because they were below the unchanged .85 probability gate. This was not a
missing bot or a changed model assignment.

`automaticTaskRoute` previously sent only short descriptions. It now includes
bounded role-instruction excerpts, preserving both the beginning and ending
scope/exclusions. Complete profile text is secret-masked before excerpting.
Both current-bot and transfer criteria compare topic, depth, requested deliverable
and evidence needs; using web search or official sources alone does not imply a
quick news digest. Quick news and deep technical comparison are distinguished
generically, without hardcoding names or model IDs. Obsolete database IDs such as
`researcher`/`reviewer` are omitted from the candidate roster shown to Jev; array
indices map its answer to actual profiles locally. Decision metadata is version 3.

All candidates and the latest prompt remain present. Optional role excerpts shrink
and may be explicitly omitted to retain the existing 8 KB limit for a 20-bot team.
Missing role information is not inferred as unrestricted scope. Existing confidence
gates, one-call timeout, permissions, account-content restrictions and same-chat
coding continuity are unchanged. Profiles, model settings and history were not
modified. The relevant TypeSafe State/Choice/intent-routing patterns were adapted;
there was no live Jev call and no measured classification-accuracy claim.

69 focused routing, start-judgment and transport regressions pass; TypeScript and
lint on the changed files pass. Fixtures include overlapping quick/deep research
roles, misleading names/legacy IDs, reordered teams, multilingual comparisons and
news requests, current-specialist retention, secret fragments, profile changes
during inference and 20-bot state limits. Mock labels test the supplied evidence
and routing mechanics; the user's next live research run must check actual Jev
selection and latency.

Fresh native ARM64 production build/bundle:
`.release/research-routing-20261012/.next-routing`, build
`mwwKTtY5gThzA1blRLwWh`. Logs: `tests/.tmp/research-routing-*`.
The full isolated Electron orchestration check passed: automatic coding and
noncoding routing, explicit stay, uncertain/unavailable fallbacks, contextual
continuation, delayed-choice navigation guards, live worker output, child approval,
independent source review and Stop. Proofs are in the preview's
`tests/.tmp/ui-coding-orchestration/`. `.release/Spustit-coding-test.cmd` selects
this build; close installed Spark first. Its manual launch uses the existing
profile; automated checks used a clean temporary profile and mock services.
This source preview supersedes the older candidate for routing tests; the older
installer described below does not include this correction. No new installer,
version, tag or publication was produced for this follow-up.

### GitHub source recovery and ARM64 release candidate - 12 October 2026

Latest supplied Einstein export `mv5dr5v8u2wfxs` completed its research in about
90 seconds (15/160 shared requests, 21 successful tools). Jev responded in 2,797 ms.
Its concern was the unmet official-citation criterion; no decided factual
contradiction was found. An HTTP-200 GitHub `Unicorn!` outage page had been archived
and accepted by `source_url`. Several successful raw GitHub documentation reads
did not pair with citations to the equivalent blob URLs. These were evidence
preparation defects, not an orchestration loop or proof of a model error.

`sourcePageQuality` recognizes narrow GitHub outage/sign-in and Cloudflare wall
signatures. Fetching rejects them, with the existing one-shot render fallback
available for genuine recovery. Historical page-shaped results are also excluded
from source matching, source-date scanning, newly built receipt source lists and
deterministic URL checks. Ordinary documents quoting the messages remain eligible.
This is not a universal page-quality detector and does not rewrite old judgments.

`sourceUrlIdentity` pairs official GitHub blob/raw views only for the same
repository, exact path and `main`, `master` or full commit hash. Recorded successful
pages/redirects take precedence. Only actual fetched documents establish the
fallback; snippets do not. Queries, ambiguous refs, encoded/noncanonical paths
and host spellings cannot acquire aliases through URL normalization. The actual
fetched URL and message ID stay in the record. Mutable refs do not establish an
immutable snapshot. Source availability is not factual verification.

New regression coverage includes HTTP-200 failures, rendered fallback/cancellation,
legacy source checks and receipts, identity/provenance boundaries, and a mock Jev
integration showing that a current outage timestamp cannot refresh old source
content. Advisory behavior, thresholds, claim/source budgets and personal state
are unchanged. No live Jev request or historical-review rewrite was performed.

Clean `npm ci` in `.release/jev-release-ready-20261012` followed by the final full
suite passed 1,538 tests, zero failures and one POSIX-only skip (1,539 total).
TypeScript passed; ESLint has zero errors and 31 existing warnings. Production
build and bundle passed on native Windows ARM64 Node v22.23.2. Build directory:
`.next-release`; build ID: `nXwx9s3sIJGmH8UHK0Kji`. Logs: `tests/.tmp/jev-ready-*`.
The first type check caught use of `findLast` outside the configured JS library;
the final code uses the compatible reverse/find equivalent.

The ARM64 candidate keeps version 1.6.0 only for local validation and is not a new
published release. Do not overwrite the existing v1.6.0 assets with it. The unsigned
installer is in `.release/jev-release-ready-20261012/artifacts/`:
`RTX-Spark-AI-1.6.0-windows-arm64-setup.exe`, 177,513,042 bytes,
SHA-256 `9c8a27462ef8f6c796554171a528f76f2d57b26129027f6739d0800ef23f5644`.
Payload/private-data audits passed. The actual NSIS decoder extracted all 17,907
files with byte-identical SHA-256 results, including Electron's EXE/DLLs. Proof:
candidate `.release/nsis-extraction-jNWpCo/proof.json`. This tests registry-free
extraction, not installation over the user's existing application.

The isolated Electron Jev UI suite passed all advisory, bounded network-recovery,
source/context provenance, three-theme and search-relevance scenarios. Candidate
proofs and app-only captures are in `tests/.tmp/ui-jev-review/`; root log is
`tests/.tmp/jev-ready-ui.log`. The clean dependency install initially lacked the
Electron test binary; its official install.js installed locked 44.4.1 from cache
before the successful rerun.

Packaged startup also passed on native ARM64 with a disposable empty profile and
the complete runtime copied outside the checkout. It verified fresh history/tasks,
authenticated API boundaries, encrypted vault, PDF/canvas, DOCX/text uploads and a
mock chat. The enhanced smoke additionally asserts native host/app architecture
and loads sharp exclusively from the package, checking resize, PNG decode and
actual RGBA pixels. A test-only dynamic-import issue in Playwright's main-process
evaluation was fixed using `process.getBuiltinModule`; production was unchanged.
Proof/capture: candidate `tests/.tmp/ui-packaged/arm64-proof.json` and `arm64.png`.
Root log: `tests/.tmp/jev-ready-packaged-smoke.log`. No installed profile, account
or live inference was used. Native x64/macOS and live Jev accuracy were not tested.

`.release/Spustit-coding-test.cmd` now selects this candidate; its `--check` path
passes. Close installed Spark first when using this launcher: manual preview
launches intentionally use the existing settings/history, unlike isolated tests.
No version bump, tag, Git push or release publication was performed.

### Citation continuity and pre-release validation - 12 October 2026

Latest supplied Einstein export `mv5ab67otxhepg` completed in about 90 seconds,
using 13/160 shared requests. All 16 tool steps finished, including three searches
and ten page fetches. Jev answered in 936 ms: three source checks supported and
three unclear, with no decided contradiction. Fifteen unlinked sentence units
remain outside review. Passing URL/fetch checks is not factual verification.

Mixed Czech opening quotes with straight closing quotes kept several sentences
in one check. `researchSentences` now accepts practical mixed double-quote styles,
preserves nested quotations and speech attribution, and recognizes paired closing
Markdown emphasis. Already closed emphasis cannot turn a later filename glob into
a sentence boundary. Unclosed quotes conservatively retain the remaining text.
The claim text and offsets are never rewritten to manufacture simpler assertions.

An exactly named release can now obtain separately labelled `earlier_sentence`
context from an earlier directly cited sentence in the same paragraph, in addition
to the existing `previous_paragraph` case. Repository identity and version must
match; competing source candidates remain ambiguous. Future citations, unrelated
version mentions, command examples and transitive contextual sources are excluded.
Original evidence IDs survive. Both source roles share four-source/3,000-character
limits, and added context never clears missing explicit-citation coverage. The UI
shows each origin in its own collapsed disclosure, including old receipts safely.

TypeSafe questions distinguish presence in a release from first appearance. This
does not establish that Vulkan first shipped in b11429: that still requires source
evidence of the historical claim. Thresholds, advisory-only behavior, the six-check
limit and 24 kB payload bound are unchanged; no answer is automatically rewritten.

A read-only reconstruction using the exported paragraph shapes and already
excerpted passages now splits KleidiAI into three sentences, Ollama into four and
vLLM into three. The isolated llama.cpp historical sentence receives b11429 as
earlier-sentence context, but falls outside the six-check cap when all four
reconstructed paragraphs are combined. This is not an exact replay: the export
does not contain the complete final Markdown or original source bodies. No live
Jev request was made and historical judgments remain unchanged.

Research validation: 174 focused tests passed, including 16 parser regressions,
nine continuity cases and a new batched-request/persistence integration.

The first full-suite pass exposed five 16k-context regressions and one Windows
test-fixture race. Research/X prompt growth consumed the last available room in
the small-window cases. Equivalent, more concise instructions remove 166 UTF-8
bytes without changing context/output reservations or weakening tests; all 39
compaction/prefix cases now pass. The model-publication fixture could hit EPERM
while moving its own staging ancestor before creating a junction. A bounded,
path-confined setup retry now deliberately exercises that condition, while the
production guard still rejects the redirected path before another publication
attempt. Production model storage code was not changed for that test repair.

Final full suite: 1,505 passed, zero failures, one expected POSIX-permissions test
skipped on Windows (1,506 total). TypeScript and production build/bundle pass.
Full ESLint has zero errors and 31 existing unused-variable warnings. Host runtime
is native Windows ARM64 Node v22.23.2. Logs are `tests/.tmp/jev-continuity-*`, with
`jev-continuity-full-tests-final.log` for the clean final full run.

Preview: `.release/jev-citation-continuity-20261012/.next-jev-citation-continuity`,
build ID `0KXEuAxMknm89kDCnlgTA`. The final isolated Electron review check passed,
including the mixed earlier-sentence/previous-paragraph source disclosures,
context-only unchecked state, escaped passages and safe links, historical receipts,
socket retry/recovery, three themes, advisory-only behavior and search relevance.
Proof and app-only captures are in this preview's `tests/.tmp/ui-jev-review/`,
notably `source-checks-proof.json` and `source-context-dark.png`. The log is
`tests/.tmp/jev-continuity-ui-final.log`. The existing
`.release/Spustit-coding-test.cmd` launcher now selects this build; close installed
Spark first. This launcher uses the existing user profile, unlike isolated tests.
No installer, version bump, tag, release publication or Git push has
been performed in this checkpoint. Personal configuration/history and old
judgments remain untouched. Tests use disposable profiles and mock providers;
live Jev accuracy and packaged-installer smoke remain separate release checks.

### Sentence-level research review - 12 October 2026

Latest Einstein export `mv58fzc9narrje` completed in about 130 seconds using 16/160
requests. Fifteen tool results included seven searches and five fetches (three
succeeded, two failed). Jev responded in 1,323 ms: one of six source claims was
supported, three unclear and two not shown, with no confident contradiction.
Three more cited blocks and eight unlinked blocks were outside its checks. This
run is below the old 24-result cap, so it cannot demonstrate that particular fix.
The export does not contain all original source bodies or the full final answer.

Several checks combined many independently verifiable assertions. The Ollama
comparison also cited only development docs in its own paragraph, although the
preceding paragraph cited the release being compared. `researchChecks` now splits
complete sentences conservatively and selects them round-robin across paragraphs,
within the existing six-check and 24 kB ceilings. Compound clauses stay together.
Full parent `answer_context` preserves pronouns, scope and later caveats; questions
explicitly prohibit using answer prose as proof. Claim limit stays 1,200 characters;
parents over 2,400 characters are omitted, never silently stripped of caveats.

Links belong to their sentence; generic citation-only trailers can cover their
paragraph. Tests protect parenthesized citation placement, factual link labels,
quoted punctuation, inline code and Czech date ordinals. A unique, exactly named
release from the previous paragraph may supply separately labelled contextual
evidence when a direct source has the same GitHub/raw GitHub repository identity.
This never clears missing explicit citation coverage. No fuzzy domain/repository
mapping is performed: the historical `docs.ollama.com` versus GitHub comparison
does not match that rule. New authoring instructions ask bots to cite both sides
directly beside each comparison, including previously cited sources.

UI disclosures show the answer context and separately attributed contextual sources,
collapsed by default. Old receipts, escaped text, safe URLs and context-only
unchecked states remain supported. Review stays advisory, with unchanged thresholds,
one batched request and no automatic rewrites. Historical receipts are unchanged.

Validation: 148 targeted tests pass, including 22 sentence/provenance regressions
and two request/persistence integrations. TypeScript, targeted lint and independent
review passed. This verifies deterministic preparation and mocked behavior, not
live Jev accuracy. No installer, API-key changes, personal database writes or push.
Production build and bundle also passed. Preview:
`.release/jev-claim-units-20261012/.next-jev-claim-units`, build ID
`8DZjXPmXZi6gqN3pcCQYw`. Logs use `tests/.tmp/jev-claim-units-`.
The complete isolated `ui-jev-review` Electron regression passed, including the
new collapsed context/provenance fixture, safe links/escaped HTML, historical
receipts, advisory-only behavior, retries, relevance and three themes. Proof and
own-application capture are under the preview's `tests/.tmp/ui-jev-review/`
(`source-checks-proof.json`, `source-context-dark.png`). The launcher
`.release/Spustit-coding-test.cmd` now selects this build. Close installed Spark
before launching; the launcher itself uses existing settings/history, while tests
used only disposable profiles and mock providers.

### Research sources displaced by later recalls — 12 October 2026

New Einstein export `mv56j5yr4k4vkg` completed in about 278 seconds using 40/160
shared requests and saved `llm-windows-arm64-report.md`. Its four deterministic
file/content checks passed; these do not verify the research claims. Two page
fetches failed with 404. Jev answered in 1,155 ms with an uncertain, incomplete
source review, not a service outage. Only one of six prepared claims had any
paired source; seven further cited claims and ten unlinked blocks were outside
those checks. The original omitted source bodies are not included in this export,
so their specific dates and factual support cannot be reconstructed from it.

The concrete bug was local selection: `reviewEvidence` keeps the last 24 of 55
tool results. Twenty retained results were `obs_recall`, one was `fetch_page`, and
three were file/verification actions. The source restoration and date scan were
derived from this already-filtered list, so 31 omitted tools could never supply
their recorded pages to citation checks. The separate receipt source list confirms
that relevant pages had been fetched earlier. Do not copy signed asset URL query
strings from this export into diagnostics or fixtures.

`researchEvidence` now builds a separate local inventory of the current run's
original fetch/search/X results. Only the existing bounded claim/source passages
are transmitted: six claims, up to four sources sharing 3,000 characters per claim,
24 kB research checks and the existing overall state ceiling. The general evidence
cap and its omission diagnostics remain accurate and unchanged. Stable source IDs
refer directly to original message rows, including those absent from the general
evidence index. Request/final redirect pairing requires recorded call ID and tool
name; retries use original arguments before redaction and mark supersession even
when a later retry failed. Known secrets are redacted before passage preparation.
Earlier-run fallback remains limited to follow-ups with at most three current
tool results and research among the newest eight eligible prior tool results.
Recalls and assistant prose never become independently fetched source evidence.

Validation: 118 targeted regressions passed, including 11 collector tests and three
new reviewAnswer integration cases. They reproduce early sources displaced by
49 later calls, preserve source kinds/provenance/receipt caching, exclude superseded
success after a failed retry, retain redaction and keep mocked not_shown judgments
uncertain. TypeScript and targeted ESLint passed. Independent code review found no
actionable issue. No live Jev evaluation or personal database access was performed;
better input coverage is not a measurement of improved semantic accuracy. Logs use
`tests/.tmp/jev-source-inventory-`. Production build/bundle passed, with existing
dynamic-filesystem tracing warnings. The isolated preview is ready at
`.release/jev-source-inventory-20261012/.next-jev-source-inventory`; the launcher
`.release/Spustit-coding-test.cmd` selects it. No installer or push.

### Einstein research run and source dates — 12 October 2026

The user supplied research run `mv52pzl6mcihd5` and confirmed it belongs to Einstein,
not Picas. It completed in about 95.6 seconds, used 14/160 shared requests, saved
`windows11-arm64-llm-support.md` and passed its three file/content checks. Both
recorded operations completed; this export contains no unknown operation blocking
deletion. No recorded tool execution failed, although two fetched pages were
titled "Page Not Found"; that is not proof every retrieved URL was useful.

Jev responded in 627 ms. Four of six source checks were supported and two unclear.
The OpenCL passage stops before the claimed MSVC prohibition. The Ollama passage
contains the ARM64 filename and size, but the visible date/version belongs to the
preceding AMD64 asset; the ARM64 date and release header were omitted. Five further
cited claims and ten unlinked prose blocks remain outside the bounded checks.
No vLLM claim is among the six checked. The incomplete review is therefore not a
service failure, confirmed contradiction or full verification. Limits, thresholds,
advisory policy and the historical receipt remain unchanged.

There was also a deterministic bug: `researchCurrency` used a word boundary after
YYYY-MM-DD, which rejects ISO API timestamps because the following T is a word
character. Old prose dated September 20, 2024 then produced a false 752-day warning
despite 2026 timestamps in the supplied source passage. The parser now recognizes
timestamps, rejects impossible calendar dates and counts age in UTC calendar days.
Its local scan uses original successful source text/report/snippets, before the
remote evidence budget clips them; tool arguments, retrieval metadata, failed and
superseded results do not supply source dates. Nothing adds full source pages to
the remote payload. This remains a heuristic for dates found in source content,
not publication-date extraction or proof that every claim is current.

Validation: 49 targeted regressions passed, including ten date-parser tests and
two integration cases through reviewAnswer. They reproduce the old warning, keep
a fresh timestamp outside the transmitted excerpts while avoiding false stale
advice, reject metadata/error dates and keep not_shown claims unverified. No live
Jev call or personal database access was made. TypeScript, targeted ESLint and
isolated production build/bundle passed; logs use `tests/.tmp/jev-currency-`.
The new preview `.release/jev-currency-20261012/.next-jev-currency` includes the
previous deletion/icon fixes and is selected by `.release/Spustit-coding-test.cmd`.
No installer, release or Git push was made. The previous Electron UI checks still
cover those unchanged controls; this correction changes only local date analysis.

### Deleting a stopped chat with an unconfirmed action — 12 October 2026

The Picas screenshot showed a stopped run and a generic deletion failure. We did
not inspect or change the personal database, so its exact stored blocker remains
unconfirmed. The reproducible path is an interrupted `generate_image`: its result
is recorded as `outcome_unknown`, and deleting the chat correctly refuses to erase
that evidence. The UI previously discarded the server's explanation and offered
only "Try again", hiding the existing recovery mechanism.

DELETE now returns the exact blocked operation/run/conversation identifiers and
the server reason, with no operation arguments or raw error details. The UI opens
a review dialog that can return to the original chat, mark the action explicitly
as reviewed using the existing release endpoint, and retry the requested deletion.
Cancelling or merely opening this dialog releases nothing. Delete and forget keeps
its original intent, and unrelated deletion errors retain their server explanation.
The existing receipt recovery control is shared with the dialog. A release remains
`reviewed`, never `completed`, and does not repeat the external action. The release
endpoint now also rejects a still-running run or live in-process entry, even if the
database already displays a terminal status.

Validation: 22 isolated backend regressions passed (lifecycle, delegated chats and
three new deletion cases). A real interrupted image tool operation blocks deletion
without erasing evidence; explicit review enables deletion; delegated-child
provenance and unrelated history are preserved; a live tool cannot be released.
The real-Electron UI fixture separately controls API replies to exercise navigation,
Cancel, recovery from the dialog and from Run details, retry and Delete and forget;
it passed, including the existing stale-list, snapshot and stream navigation races.
Only application-owned captures were taken. The real user's chat was not deleted
by these checks. Capture: the preview's `tests/.tmp/ui-conversation-reset/`.
The final UI rerun after theming the inspection button also passed; log:
`tests/.tmp/icon-diagnostics-delete-ui.log`.

### Image-service diagnostics — 12 October 2026

The user reported that generating Emil's profile icon waited and then showed the
generic "Could not generate the icon" error. The icon route discarded every
underlying error. The user subsequently confirmed that the external API was not
working and that its API key needs replacement; no live provider failure was
reproduced or repaired here.

Image failures now carry code-owned categories and stages. Authentication,
model/route, rate limit, provider error, network failure, the local five-minute
deadline, malformed/unsupported responses and image decoding are distinguished.
HTTP 202 is reported as an unsupported asynchronous job, not an empty successful
generation. A provider HTTP 504 is distinct from our deadline. Public errors and
diagnostics contain allowlisted status/codes, stage and elapsed time, never raw
provider bodies, request URLs, descriptions, credentials or nested error text.
There is no automatic resubmission, and cancelling retains the existing avatar.

The icon editor shows elapsed time during generation and keeps Cancel available.
Only Use this icon followed by saving the bot applies a successful preview.
Validation: 56 relevant isolated tests passed, including ten image-error
cases and three route tests. These cover safe error reporting, no automatic
retry, retained bot data, the busy guard and invalid descriptions without API
dispatch. The real-Electron test with a local mock Images API passed all five
scenarios: success requires explicit preview selection and Save; HTTP 401/504/202
keep the current avatar and do not retry; Cancel aborts the provider request and
a later explicit generation succeeds. No renderer errors occurred. Proof and
app-only captures: the preview's `tests/.tmp/ui-bot-icon/`; log:
`tests/.tmp/icon-diagnostics-ui.log`. The user must save a working key in the
configured connection; no live image service was called.

The combined source-only preview is
`.release/icon-diagnostics-20261012/.next-icon-diagnostics`, including the Jev
source preparation changes below. TypeScript, targeted ESLint and production
build/bundle passed; logs use `tests/.tmp/icon-diagnostics-`. No installer,
release, Git push or personal configuration/database change was made.
The local `.release/Spustit-coding-test.cmd` launcher selects this preview and its
check-only mode passed (final build `17d5rwE4qoAQiMUiOSsel`). Close the installed
application before using it with the existing personal settings/history.

### Jev source preparation — 12 October 2026

The next export (`mv4z832uh86ek1`) is a different outcome from the network failure
below. Jev returned in 1,746 ms. The run used 12/160 shared requests and saved its
research report. Only `criterion_1` (each key claim has an official-source URL)
caused `needs_review`: unmet 0.77, met 0.12, not_shown 0.11, confidence 0.66. This
crosses the stored decided threshold but not the concern confidence threshold;
the existing advisory negative-lean rule explains "possible concern". Three source
checks returned not_shown, and unsupported_completion was undecided at 0.60.
These are not confirmed factual errors. No thresholds, status routing or automatic
rewriting policy were changed to make this report pass.

The receipt exposes concrete preparation limits: a cited vLLM gpu.html URL did
not match its fetched gpu/ redirect, two multi-fact paragraphs lost a third cited
source at the old two-source cap, and single lexical windows omitted relevant
identifiers while selecting repetitive release metadata. The report and exported
checks were inspected as evidence, without reading the personal conversation DB.
The exact complete historical request was not recovered or re-judged.

The generic correction pairs successful fetch requested/final URLs using the
recorded call ID and tool name. Raw research arguments and results are restored
before this pairing, independently of general-review clipping; final URLs retain
provenance and aliases are deduplicated. No path/query/domain equivalence is
guessed. Up to four sources now share the existing 3,000-character claim budget;
short snippets leave room for longer pages. `lib/researchPassages.ts` selects up
to three ordered verbatim windows per source, prioritizing exact identifiers,
versions and quoted phrases over repeated generic words. It merges overlap,
counts visible omission markers in the budget and preserves UTF-16 boundaries.
The six-claim, 1,200-character claim and 24,000-byte total limits remain.

This is bounded lexical selection, not a truth detector. Unlinked prose still
includes non-factual introductions, long compound claims may remain partially
covered, and missing citations remain missing. The low-confidence criterion
judgment may be legitimate even after fixing source selection. The original
research report is not thereby verified, and historical receipts are unchanged.

Validation: 121 relevant tests passed with isolated configuration/databases and
mock providers. This includes ten selector tests, seven redirect tests and two
tests through the actual review request and persisted receipt, including a
general argument budget exhausted before the redirect. TypeScript, targeted lint
and isolated production build/bundle passed. Logs use `tests/.tmp/jev-evidence-`.
New local preview: `.release/jev-evidence-20261012/.next-jev-evidence`.
The full real-Electron Jev regression passed on that preview, including source
details and persisted receipts, advisory concerns, socket recovery/unavailability,
relevance, all three themes and deterministic recovery. Proof and app-only captures
are under its `tests/.tmp/ui-jev-review/`; log: `tests/.tmp/jev-evidence-ui.log`.
No live Jev request, installer, release or Git push was made.

### Jev network recovery — 12 October 2026

The next user export (`mv4yhtargdeh8y`) completed research and wrote its report,
using 15/160 shared requests. Its final Jev review was unavailable with only
`fetch failed` after 10,584 ms, no returned judgments and no recorded usage.
This identifies a transport failure, not a negative review or request-budget
exhaustion. The export lacks the nested cause; DNS, connection and service-side
causes cannot be distinguished retrospectively. The prepared source checks now
contain substantive cited prose (four blocks, eight unlinked blocks); the service
failure means none received a judgment. The report is not thereby verified.

`askTypeSafe` previously retried HTTP 429/529 only. Fetch rejection and a failed
response-body read bypassed recovery. The final review now retries allowlisted
transient transport errors and HTTP 429/500/502/503/504/529, at most three dispatched
attempts under the same 30-second deadline. Startup/relevance judgments retain one
attempt. All metered retries pass through task accounting and parent/closing
reserves. Stop, exhausted budget, certificate failures, unclassified errors and
malformed JSON/schema do not start another attempt. Safe diagnostics retain only
known error codes and attempt count, not nested messages, addresses or credentials.
An unavailable cached judgment no longer blocks an explicit new review invocation;
successful cached judgments still reuse their result. Merely viewing/reloading a
receipt never triggers a fresh paid review or re-runs the task.

The neutral review summary names network transfer failures and timeouts, including
historical `fetch failed` receipts. It retains "not checked" instead of implying a
negative judgment. Provider details remain behind the existing disclosure.

Validation: 153 relevant regressions passed, including 12 new transport tests and
two presentation tests, using only isolated databases and local mocks. TypeScript,
targeted ESLint and isolated build/bundle passed. Logs are in `tests/.tmp/` with
the `jev-network-` prefix. The fresh preview is
`.release/jev-network-20261012/.next-jev-network`. The complete real-Electron
Jev regression passed, including actual socket resets: recovery on attempt two
and neutral unavailable after three attempts, with the original answer retained,
no rewrite and no fresh review on reload. Mock timings were 542 ms and 1,561 ms;
these are local fixture measurements, not live TypeSafe latency. Existing source,
advisory, relevance, theme and recovery cases also passed without renderer errors.
Proof and app-only captures are under the preview's `tests/.tmp/ui-jev-review/`,
including `network-proof.json`; log: `tests/.tmp/jev-network-ui.log`.
The local launcher selects this preview and its check-only mode passed. No live
Jev request, installer, release or Git push was made.

### Message controls, resizable panel, request limits and citation pairing

The next user feedback requested fewer repeated actions, a wider adjustable result
panel and more shared task requests. Prompts/responses now use icon-only Copy with
accessible labels, tooltips and copied/error feedback. Automatic sentence reading
remains controlled by Settings > Voice; idle Read aloud buttons are removed. Only
active synthesis/playback exposes the small Stop icon. Existing cancellation and
queue behavior remain in place.

`ResizableReviewLayout` adds a pointer-captured divider for all right-panel content,
with Left/Right, Home/End, Escape cancellation and double-click reset. The optional
width preference is stored locally and clamped to a 360 px chat and 320 px panel;
narrow windows retain stacking. Resizing does not remount the active file editor.

Settings > Agent > Advanced settings now exposes Model requests per task, an integer
from 1 to 1,000. The new fallback is 160. An explicit saved value wins, followed by
legacy task.roundLimit and SPARK_TASK_MAX_ROUNDS; omitted fields in old API clients
preserve the effective setting. New tasks snapshot the value. Existing task rows,
Continue, worker review reserves, timeouts and other provider limits are unchanged.
The preceding coding export exhausted 80 requests; it did not exhaust its context
window. Raising this allowance can increase running time and paid model usage.

The later research export `mv4vymvc3axbwk` completed using 20/80 requests, saved
`llm-windows-arm64-srovnani.md` and passed its file-exists check. Its source review
checked bibliography labels instead of substantive conclusions, with 20 unlinked
blocks and excerpted general inputs. `researchChecks.ts` now skips only recognized
metadata entries within Sources sections; factual/ambiguous anchor labels remain
checked, and subsequent headings end the section. New regressions preserve missing
evidence and prevent bibliography links from attributing preceding assertions.
Research prompt guidance asks for citations adjacent to claims and original pages
retrieved through recorded `fetch_page`. This does not certify the old report,
change reviewer thresholds or trigger automatic rewriting.

The isolated preview is `.release/message-actions-20261012/.next-actions`.
Production build and bundle passed. The expanded research instruction initially
cost about 167 additional estimated tokens and regressed five tight 16k-context
cases. Replacing the existing research paragraph with concise combined guidance
fixed them without changing compaction or weakening assertions; its 39 focused
tests passed. The subsequent full suite had 1,378 passes, one POSIX-only skip and
one stale generated feature-guide failure. Regenerating `lib/featureGuide.ts`
resolved that mismatch; all four feature-guide tests then passed. No remaining
test failure is known. Logs: `tests/.tmp/message-actions-tests-final.log`,
`message-actions-context.log` and `message-actions-guide-final.log`.

TypeScript and targeted ESLint passed. Both real-Electron regressions passed with
local providers and isolated profiles: `ui-read-aloud.mjs` checks exact clipboard
payloads, icon status, the actual automatic-reading Settings control, streamed
playback before the model finishes, Stop, queue/navigation cancellation and visible
provider failure; `ui-file-changes.mjs` checks real drag/keyboard/cancel/limits,
close/reopen/reload persistence, narrow layout and the existing diff/edit/Undo flow.
There were no renderer errors. Their proofs and inspected application-only captures
are in the preview's `tests/.tmp/ui-read-aloud/` and `ui-file-changes/`; logs are
`tests/.tmp/message-actions-speech-ui.log` and `message-actions-file-ui.log`.
The final rebuild adds the concise prompt and current generated guide after UI
validation; UI component code is unchanged. Build/bundle logs use the
`tests/.tmp/message-actions-{build,bundle}-final.log` names.

`.release/Spustit-coding-test.cmd` selects this preview; `start-local-fix.mjs --check`
verified its files without opening or stopping the user's app. Close the old app
and use this launcher when ready to test. New runs use the citation guidance;
old receipts are unchanged. No installer, release or Git push is part of this
follow-up; personal configuration and history are not used by the tests.

### Chronological coding conversation and review capacity

The next shopping-list export (`mv4dj4xohiei4g`) again used all 80 shared requests.
Its receipt records 24 parent rounds, one exhausted child, and a context estimate
of 35,461 against a 262,144 limit, with no compaction or output cutoff. It does
not contain the child's full tool trace, so which individual browser interactions
the worker performed cannot be reconstructed from that export alone.

The user's requested presentation is one timeline: Spark announces delegation,
Mia works below it, then Spark reviews below Mia; repairs append another pair.
The old component rendered every worker above every parent response. Child blocks
now attach to the exact parent dispatch round, using saved tool-call identity and
a live stage/timestamp fallback. Tool-only parent rounds survive reload so their
anchors remain available. Parent updates are retained in order, and a returned
implementation is labelled review pending while the parent remains active. The
existing follow-scroll mechanism observes appended worker content and respects
manual scrolling away from the bottom.

Each new child persists a review reserve of one third of the remaining shared
requests, bounded to 3–24; legacy children retain their three-request reserve.
All child requests, including transport retries and auxiliary calls, respect it
and preserve a separate worker closing slot. This does not increase configured
attempt limits, deadlines or the task's total allowance. The parent receives
bounded recorded browser observations and verification results, with missing,
excerpted and potentially stale evidence marked. Its own full source inspection
and fresh verification remain required; guidance targets missing/risky behavior
instead of blindly replaying every recorded worker interaction.

The malformed check used nested `powershell -Command` with C-style escaping.
PowerShell accepted the outer syntax while parsing a different inner program.
Preflight now rejects nested inline/encoded PowerShell checks and asks for direct
PowerShell or an explicit script file; explicit verification also applies this
preflight to saved contracts without executing invalid text. A separate mistake
was `expected: "exit 0"`, which is a literal stdout requirement, not an exit-code
expectation. New command checks accept an empty expected value as omission, and
help explains the distinction. Existing nonempty/frozen requirements are retained.
Harness-generated preflight rejection ends recovery as incomplete; script errors
remain eligible for ordinary repair. These changes do not certify the original
shopping-list app or retroactively pass its failed checker.

### Jev research relevance extension

At the user's request for another Jev feature to test in the morning, `web_search`
now optionally assesses relevance of up to eight existing result snippets in one
metered Jev batch. High-relevance candidates move first; all results are retained.
Uncertainty, missing answers and outages preserve provider order. The activity
detail exposes the judgment and structured scores remain bound to source URLs.
Coding tasks and connected Google content skip this step. The 2.5-second timeout,
shared request reserve and cancellation remain authoritative. This does not verify
truth or freshness and never triggers answer rewriting. See
`docs/reports/JEV-TARGETED-CHECKS.md` for the adapted mechanism, thresholds and test limits.

### Windows model publication and morning preview

The full regression uncovered a transient Windows `EPERM` renaming a completed
download directory from `.downloads` to its managed model destination. Downloads
and imports now share a bounded publication retry (20/40/60/80/100 ms; 300 ms total),
only for Windows sharing errors. Every attempt rechecks path confinement, missing
destination and cancellation; it never overwrites an existing model. Seven new
regressions cover recovery, exhaustion, Stop, concurrent destination creation,
redirected staging and imports. The focused model suites passed 31/31.

The current isolated preview is `.release/coding-timeline-20261012/.next-timeline`.
The real-Electron timeline regression passed with saved ordering, appended live
worker output, follow-scroll, manual scroll preservation, review-pending state and
reopen persistence. It also retained artifact/navigation/approval checks. Proof:
`.release/coding-timeline-20261012/tests/.tmp/ui-coding-orchestration/proof.json`;
log: `tests/.tmp/coding-timeline-ui.log`. Application-only captures were inspected.

The extended real-Electron Jev regression passed all advisory, source-check,
recovery and theme cases. Its new search fixture made one relevance batch and one
separate final advisory review, retained both search results, promoted the relevant
result and displayed `Jev relevance ranked` without rewriting the response.
Proof/capture: `.release/coding-timeline-20261012/tests/.tmp/ui-jev-review/`
(`search-relevance-proof.json`, `search-relevance-ranked.png`); log:
`tests/.tmp/coding-timeline-jev-ui.log`. These use local mock providers and isolated
profiles; they do not measure live Jev accuracy or certify the user's generated app.

Final regression: **1,371 passed, zero failed, one POSIX-only skip** (1,372 total),
in `tests/.tmp/coding-timeline-tests-final2.log`. TypeScript passed; full ESLint
reported zero errors and 31 warnings, with the later changed files separately
passing targeted lint. Final production build and bundle passed; logs are
`tests/.tmp/coding-timeline-build-final2.log` and `coding-timeline-bundle-final2.log`
in the same folder. The earlier full runs exposed the Windows publication issue;
the final successful run includes its fix. One earlier vision security-fixture
setup returned HTTP 500 instead of its expected symlink error; the unchanged fixture
passed both focused and final full suites. The UI-tested production code changed
only in model publication before the final rebuild, covered by the new regressions.
`.release/Spustit-coding-test.cmd` now selects this preview. Close the old process,
launch it and begin a new task; older malformed frozen checks are not rewritten.
No installer, release or Git push was made for this overnight development work.

### Coding workers and the native browser

The next task-list test exposed a deterministic tool-policy omission:
`workerPolicy.ts` allowed coding children to write and run commands but omitted
`browser`. The desktop had the native bridge and Mia's unrestricted profile
allowed tools, yet the delegated catalog and direct execution both filtered it
out. Read-only metadata from the reported profile showed zero browser calls in
the two coding attempts. This confirms the missing built-in capability; it does
not establish whether the separate `agent-browser` CLI was installed or tried.

Coding children now receive the native browser when their bot profile permits it
and the desktop bridge exists. The browser uses the child's own session and
normal approvals; research/review delegates remain read-only. Guidance asks for
interaction with the actual page rather than presenting a simulated copy of
its logic as UI verification. No CLI installation or personal-profile changes
are required. The focused Electron regression is `scripts/ui-coding-browser.mjs`.

The child's browser events now carry their registered parent identity into the
visible coding chat. The live panel still addresses the child's own browser
session. Snapshots recover that same target; unrelated/stale runs cannot replace
the current panel. Closing and reopening it preserves the child session.

### Task-list run: invalid checker, budgets and auxiliary chats

The later supplied task-list export exhausted **80/80 shared model requests**.
It does not establish context-window exhaustion or the exact per-child stopping
condition. Four coding children were registered, three `budget_exhausted` and one
`needs_review`. The implementation also had a hidden 12-round child cap; it now
uses the remaining shared budget with a parent reserve. Configured/Auto attempt
limits, child timeouts and persistent shared accounting still apply.

The fourth frozen acceptance command was natural language, `browser-based manual
verification steps`. PowerShell could not resolve its first word. This led to
attempts to create wrappers and repeated repairs even after actual browser checks.
New Windows contracts now receive command-name availability checks in addition to
syntax parsing, with candidate commands never executed and module autoload off.
Older coding contracts receive the same preflight before delegation/completion.
A recorded, unambiguously attributed top-level missing-command failure terminates
as `needs_review`; ordinary application/script failures remain repairable. Failed
checks stay failed. The helper does not prove what an executable does: a wrapper
already present on PATH can pass availability lookup. The old contract is not
rewritten. Start a new task to establish valid checks.

Registered coding-child attempts were also included in the main chat catalog,
although they already have inline coding details. This explains how auxiliary Mia
attempts could appear as separate chats and all disappear with their parent.
The main catalog now omits registered coding children, while their detail/history
routes remain available. Deletion returns the actual removed family IDs; the UI
clears their rows, drafts and bot pointers together. Sequenced list reads cannot
restore stale rows after a delete or overwrite a newer refresh. Independent chats
and research delegates are retained. The exact user's deletion sequence was not
reproduced against their personal database; validation uses isolated fixtures.

New preview: `.release/coding-browser-20261011/.next-browser`. Production build and
bundle passed. Full regression: **1,340 passed, zero failed, one POSIX-only skip**
(1,341 total). After narrowing checker-error attribution, **46 final targeted checks
passed**, covering ordinary script failures, terminal missing commands, cancellation,
contract preflight and the extended worker budget. TypeScript and ESLint passed.
Primary logs are `tests/.tmp/coding-browser-tests-final.log`,
`coding-browser-build.log`, `coding-browser-bundle.log`, and
`coding-browser-recovery-final.log` in the same directory. These are local harness
measurements with mocked model providers, not a measure of live model accuracy.

The real desktop entry point (`electron/main.js`) passed the new browser regression:
five native browser actions changed the actual page DOM and confirmed localStorage
after reopening it. The child's live panel appeared in the visible chat, closed and
reopened the same session, and Spark independently read and verified the result.
No browser session/window leaked. Own-application captures were visually checked.
Log: `tests/.tmp/coding-browser-ui.log`; proof and captures:
`.release/coding-browser-20261011/tests/.tmp/ui-coding-browser-1791756223583/`.
The first passing run's screenshot raced renderer paint; the fixture now waits for
paint before capturing. The final rerun passed without product changes.

The existing isolated Electron conversation-reset regression also passed against
this preview, including a stale pre-delete sidebar response, delayed DELETE while
navigating to another chat, stale snapshots/streams, drafts, New chat and bot
switching. Independent chats remained visible after deleting the active chat.
Log: `tests/.tmp/coding-browser-conversation-ui.log`; own-application captures:
`.release/coding-browser-20261011/tests/.tmp/ui-conversation-reset/`.
The launcher `.release/Spustit-coding-test.cmd` now selects this preview; its
`start-local-fix.mjs --check` passed without opening the personal profile.
No installer/release was made. Close the prior app and use a new task for testing.

### Verification recovery from the expense-app test

The subsequent expense-app export (`mv4b8kfsukysam`) did include Spark as the
orchestrator. Its frozen external-resource command contained malformed nested
PowerShell quoting and failed with `TerminatorExpectedAtEndOfString`. The file,
two substring checks and independent HTML syntax/page-load check passed; none of
those alone proves the full interactive acceptance criteria. Seven repeated
verifications retained the same failed command. The model tried to replace the
frozen contract, which was correctly refused, while completion kept retracting
its explanations. The generic stagnation guard eventually stopped the run after
69 shared requests. Jev answer review was not applicable to this coding workflow;
it was not the source of the correction loop. This is evidence from the supplied
run, not a live provider benchmark.

The fix validates Windows command-check syntax before saving a new contract,
without executing candidate commands. Completion retains failure explanations
and bounds recovery against unchanged verification inputs instead of repeatedly
rerunning the same failed check. Frozen criteria and normal command approvals
remain authoritative. Worker prose retains its original bot identity and any
unconfirmed status. Expanded Run details scrolls with the conversation rather
than sticking over its own content.

Replacement preview source: `.release/verification-recovery-20261011`, output
`.next-recovery`. Final full suite: **1,325 passed, zero failed, one POSIX-only skip**
(1,326 total). TypeScript, ESLint (zero errors, 31 existing warnings), production
build and bundle passed. Logs: `tests/.tmp/verification-recovery-tests-final.log`,
`verification-recovery-typecheck.log`, `verification-recovery-lint.log`,
`verification-recovery-build-final.log` and `verification-recovery-bundle-final.log`
in the same directory. The initial full run exposed an overly verbose tool help
string that crowded 16k contexts, one obsolete retraction assertion and a transient
Windows config-fixture rename lock. The final help is shorter than the original;
the context assertions stayed unchanged and passed. No credentials or personal
conversation records were changed.

The focused real-Electron workflow passed using isolated profiles and local mock
providers, with no browser console errors. It verified automatic routing, live
worker text/code, child approvals and independent source review, followed by
synthetic interrupted-worker transitions: original prose and its warning stay
visible, repairs append, and unconfirmed prose has no read-aloud action. Expanded
Run details uses a static summary which leaves the viewport while scrolling.
The receipt capture was visually checked using the application's own surface.
Log: `tests/.tmp/verification-recovery-ui.log`; proof and captures:
`.release/verification-recovery-20261011/tests/.tmp/ui-coding-orchestration/`.
An initial UI fixture exceeded the existing 12-criterion limit; it was corrected
to use 12 longer criteria before the passing run, without a product change.
UI script syntax and lint checks also passed. These checks validate harness
behavior, not live model or Jev accuracy.

`.release/Spustit-coding-test.cmd` now selects this preview. Close the installed
app before launching it with existing settings/history. Test the expense task
as a new task: the older run still contains its original frozen malformed check.
No installer or release was created; the previous preview remains intact.

### Follow-up fixes from the first user test

The reported todo edit ran as a standalone Mia task, not a hidden Spark review.
The preceding creation had a Spark-owned coding task, passing checks and Jev N/A;
the edit had no coding-team receipt and only the automatic HTML syntax/page-load
check recorded by `verify_task`. That check alone does not prove edit/persistence
behavior. The local routing log selected `continue_code` with confidence 0.79;
its exact selected probability was not logged, so it cannot be reconstructed as a
measured value. The old code offered duplicate current-bot/team options and could
fall back to solo work when its decision threshold was not met.

The router now removes equivalent destinations and preserves an existing permitted
coding team on uncertainty/unavailability, with current access rechecked. Explicit,
confident direct-answer decisions still allow explanations without a coding run.
New decision metadata records the selected probability, confidence and policy result
without prompts. The regression uses synthetic probability 0.84/confidence 0.79;
this is a boundary fixture, not the original provider response or an accuracy claim.

The answer's relative `todo.html` link previously navigated the whole app to Next's
404. Chat Markdown now opens workspace-relative files through the existing side
panel using the owning run's workspace; the explicit HTML Open action still opens
the default application. Invalid/traversing/absolute local links do not receive file
access. External HTTP(S) links stay external. Electron additionally restricts main
window navigation to the chat shell, and a fallback not-found page offers Return to
chat. The worker button now uses the shared theme and says Open coding details;
its existing delegated-session view has Back to parent chat.

Earlier isolated preview: `.release/automatic-team-fix-20261011/.next-fix`.
Full regression passed: **1,313 passed, zero failed, one POSIX-only skip** (1,314 total).
TypeScript, full ESLint (zero errors, 31 existing warnings), production build and
bundle passed. Logs: `tests/.tmp/team-fix-{tests,typecheck,lint,build,bundle}.log`.
Expanded real-Electron validation exited 0 with local mock providers and no console
errors. It covered worker/parent file-link ownership, explicit HTML Open, a missing
file retaining the shell/draft, light/dark/black button styling, exact-parent return,
the low-confidence coding continuation with independent review, and navigation races.
Native shell navigation blocked a legacy relative link while the composer remained
editable with real keyboard input. A programmatically forced 404 returned to chat
without losing history. Stop cancelled parent and child; Continue kept the original
task/team, reviewer model and expected Ask preflight without a new routing judgment.
Log: `tests/.tmp/team-fix-ui.log`; proof and own-application captures:
`.release/automatic-team-fix-20261011/tests/.tmp/ui-coding-orchestration/`.
The final fixture loads the production navigation guard through an opt-in test-shell
flag; this avoids unsupported dynamic imports in Playwright's Electron evaluation.
It checks the native guard last to avoid Playwright locator navigation auto-waits
after a deliberately blocked link. Both UI scripts passed syntax and lint checks.
These checks validate harness behavior, not live model or Jev accuracy.
At that checkpoint `.release/Spustit-coding-test.cmd` targeted this fixed preview. Its path check
passed without opening the personal profile. Close the installed Spark before manual
launch, which uses existing settings/history. No installer or release was created.
The previous preview remains intact; no personal profile
or conversation data was edited during diagnosis or testing.

### Development features

- **Automatic teams:** the composer and Agent settings have no routing/team mode menus.
  One bounded Jev `task_route` decision uses permitted bot descriptions to select a
  coding worker, a non-coding specialist, or the current bot. Coding opens in the
  worker's chat; the saved main orchestrator (Spark by default) reviews with its own
  model. Profile model assignments remain unchanged.
  The main bot plans, dispatches
  one writable worker at a time, reads its actual files and verifies them. Root request
  budgets, immutable criteria, writer reservations, approvals and Stop apply across
  children; three requests remain reserved for the parent. New automatic tasks have
  no separate fixed repair count. Continue keeps the budget and original policy,
  including legacy repair caps. Registered coding roots/children skip Jev plan and
  answer review and persist a neutral `Jev: Not applicable` receipt; initial intent
  classification remains available. Read-only research workers stay separate. Implementation and
  evidence limits: [CODING-ORCHESTRATION.md](../CODING-ORCHESTRATION.md).
- **Automatic coding checks:** existing project test/typecheck/build scripts plus supported
  syntax checks join completion verification. No installation occurs. Exact commands and
  selected source/configuration hashes bind Ask approvals. Skipped checks appear in
  Run details > Verification limits. See [CODING-VERIFICATION.md](../CODING-VERIFICATION.md).
- **Diff and guarded Undo:** `lib/fileChanges.ts` records durable before/after snapshots
  for `write_file` / `edit_file`; receipts link to Changes beside Current file. Undo
  checks current hashes, original integrity, confinement and idle workspace ownership,
  then restores one original or removes one created file. It preserves newer edits;
  editor Save shares the transaction guard. Limits: UTF-8 text, 2 MiB/side, 256 MiB per
  profile, no shell/binary Undo. Snapshots survive context compaction/restart and follow
  chat deletion. API is explicitly included in `httpPerimeter.ts`.
- **Benchmark:** five small bilingual tasks run through the real harness against isolated
  mock providers by default. Independent outcomes, run status, time and usage remain
  separate. Explicit real mode uses only supplied benchmark configuration. Jev front
  evaluation preserves context and distinguishes abstentions/outages. These fixtures
  measure harness behavior; no paid model-quality or Jev accuracy claim was made.
  See [AGENT-BENCHMARK.md](../AGENT-BENCHMARK.md).
- **CI:** pipeline targets `windows-arm64`, deduplicates branch/MR pipelines correctly,
  verifies native Node/runner/modules and serializes packaging. The runner is prepared,
  not registered or installed as a service. See [WINDOWS-ARM64-RUNNER.md](../WINDOWS-ARM64-RUNNER.md).

Earlier preview source/build: `.release/automatic-team-20261011`, with `.next-team` output.
Native ARM64 validation: **1,304 passed, zero failed, one POSIX-only skip** (1,305 total).
After that suite, snapshot recovery was corrected to refresh conversation/team metadata;
its focused `chat-view` suite passed 10/10, including the new stale-label regression.
Final TypeScript, full ESLint (zero errors, 31 existing warnings), last-change lint,
production build and desktop bundle passed. Logs: `tests/.tmp/automatic-team-{tests,
recovery,typecheck,lint,final-lint,build,bundle}.log`. The initial suite overlapped a
guide regeneration and hit a transient Windows download-fixture rename lock; the
frozen rerun passed without a product change to downloads.
The final real-Electron workflow exited 0 with a clean isolated profile and no saved
coding-team configuration. It covered descriptor-based routing, worker-hosted prose
and live code, child-bound Ask approvals, independent parent source-read recovery,
Jev N/A, contextual continuation after an explanation, ordinary specialist routing,
neutral uncertainty/outage handling and navigation cancelling a pending decision
without losing the new draft. Stop cancelled both parent and child. Continue retained
the original task/team and reviewer model, requested the expected preflight command
approval, made no new `task_route` call, and stopped both resumed runs cleanly.
There were no console/provider errors. Log: `tests/.tmp/automatic-team-ui.log`;
proof and own-application captures:
`.release/automatic-team-20261011/tests/.tmp/ui-coding-orchestration/`.
`parent-reviewed.png` was visually inspected. Earlier fixture attempts assumed the
wrong Continue request field, omitted its preflight approval and raced navigation;
the corrected fixture awaits actual UI readiness and records the retained task/team.
No product changes were needed after the final production build for these fixes.
The preview excludes personal profiles, private environment files and conversation
databases. Automated checks use temporary profiles and local mocks.
At that checkpoint, `.release/Spustit-coding-test.cmd` targeted this earlier preview
and its `--check` passed without opening the personal profile. The launcher now uses
the follow-up fix preview documented above. No new installer, release or paid API call.

### Automatic task routing and worker-hosted coding

The user requested semantic recognition of short, multilingual and misspelled
requests, then visible implementation in the coder's chat while the main bot reviews.
`lib/taskRouting.ts` asks one bounded Jev Choice (`task_route`) through `judgeStart`:
`stay`, `unclear`, permitted `job_N`/`code_N` options and, where applicable,
`continue_code`. Options use bot descriptions and actual tool/team eligibility,
not hard-coded names or keyword lists. The single attempt has a 2.5-second deadline,
a 3,000-character prompt bound and an 8,000-byte state ceiling. Selected probability
>=0.85 and confidence >=0.75 are application thresholds, not measured accuracy.
Missing configuration, unavailable or uncertain judgments retain the current chat
and show a neutral routing explanation. A persisted coding team keeps its reviewer
after current eligibility checks; uncertainty must not downgrade it to solo coding.
Equivalent current-bot/team destinations are deduplicated. A confident direct-answer
decision can still stay solo. `routing.task_decision` records choice, selected
probability, confidence and the policy outcome without prompt text.
See [CODING-ORCHESTRATION.md](../CODING-ORCHESTRATION.md).

The UI always requests automatic routing, without a mode menu or a second specialist
confirmation dialog. Explicit tool handoffs retain their separate approval path.
`POST /api/bots/suggest` returns `automatic: true` with either a `coding` pair or a
`suggestion`. Coding creation/send uses `codingTask: true, codingMode: "automatic"`;
creation includes the chosen `codingWorkerBotId` and source provenance. The API and
old intent helper retain compatibility with earlier explicit-mode clients; those
modes are not current UI instructions.

`coding_routes` persists identities, provenance and routing policy only. Only the
currently submitted prompt and attachments enter a new chat. The earlier broad
context-transfer proposal was rejected by automatic approval review and was not
implemented. Source account provenance still constrains recipients. Tool/team/grant
checks repeat before routing and execution, including changes during classification.
The active root run belongs to the main bot; writable children retain their own
profiles, approvals and run IDs. Bot models/connections are not rewritten by routing.

The UI renders real worker prose alongside the main bot's planning/review, previews
child code while generated and restores activity after navigation. Coding metadata
is per run; same-bot read-only research delegates are not treated as coding workers.
Worker reasoning and tool payloads are excluded from its displayed answer. Public
prose stays visible across retries, including rejected or interrupted rows explicitly
marked as not accepted as final; those rows have no Read aloud control. A
contextual coding follow-up finds the latest coding run in the same chat, even after
an explanation, and retains that pair and its own history without copying a prior
transcript elsewhere. An ordinary explanation does not inherit a coding label.

Automatic tasks pin `repairPolicy: "budget"`. The main bot requests repairs based
on its source inspection and real check results, within the shared request/time
limits. Dispatch requires at least five requests; three remain reserved for the
parent. Continue preserves policy and consumption, including fixed caps on old tasks.

`lib/reviewApplicability.ts` identifies actual persisted coding roots and registered
children. They skip plan review and final `review_answer`; initial intent judgments
remain available. `RunReceipt.jevReview` stores
`{ applicability: "not_applicable", reason: "coding_orchestration" }`. UI, exports
and journals show `Jev: Not applicable` neutrally. This does not certify the code:
failed commands, missing reads, stops and incomplete review keep their real outcomes.
Ordinary tasks and read-only research workers remain reviewable. Stored historical
Jev judgments are preserved rather than relabelled.

Reference mechanisms adapted from [Pydantic's TypeSafe integration](https://pydantic.dev/docs/ai/models/typesafe/):
typed finite decisions, bounded input and explicit uncertainty, with thresholds to
be evaluated on labelled application data. The existing TypeScript transport
implements these; no Python/Pydantic dependency was added. The documentation's
examples are not local measurements, and no live-routing accuracy is claimed.

### Earlier automatic-coding preview validation (superseded UI policy)

The intent fixture contains 41 development scenarios across 14 language labels;
mock tests exercise transport and policy, not live Jev classification accuracy.
Native ARM64 validation: **1,286 passed, zero failed, one POSIX-only skip** (1,287
total); TypeScript passed, full ESLint had zero errors and the same 31 existing
warnings. Fresh isolated production build and bundle passed. Logs are
`tests/.tmp/coding-auto-{tests,typecheck,lint,build,bundle}.log`. The previous preview
remains intact; this change has no new installer or release.

The fresh real-Electron test passed auto routing from a third bot, a mixed-language
typo prompt, the worker-owned chat, real worker prose/code before approval, child-bound
Ask approvals, the missing-source-read recovery, independent main-bot checks, Current
bot override, disabled auto mode, restoration after navigation, stale-decision
cancellation and parent Stop aborting the child's held HTTP stream. Console and mock
provider errors were empty. Proof and application-only captures are in
`.release/coding-auto-20261011/tests/.tmp/ui-coding-orchestration/`; log:
`tests/.tmp/coding-auto-ui.log`. The launcher path check passed without opening the
personal profile. Test-only corrections matched the stored `bot_snapshot` shape,
included the expected advisory review with Jev enabled, and matched the latest user
request rather than a marker also present in the bot's existing workspace journal.
No product fixes were required after the final build. No live provider calls were made.

### Coding-review correction after the user's test

The reported HTML run produced the file and passed its final four checks, but the
main bot had implemented the task itself before dispatch and never read the current
source after the worker returned. Its hash command did not satisfy source review.
The one review reminder had already been spent on missing delegation; the final
explanation was then withdrawn. This was an orchestration failure, not a parent
Jev judgment. Personal run metadata was inspected read-only; it was not copied here.

The correction excludes built-in file writes from the opted-in main bot and checks
for missing source reads before explicit parent verification can ask for approval
or run commands. Separate phase/worker reminders are bounded to three per run.
Terminal incomplete review preserves the final explanation and receives a specific
Code review incomplete notice, including compatible historical errors. Continue
retains its baseline verification path; old command-only tasks with recorded worker
artifacts retain a usable review scope. Ordinary chats retain direct coding tools.
See [CODING-ORCHESTRATION.md](../CODING-ORCHESTRATION.md) for evidence boundaries.

Correction validation on Windows ARM64: **1,263 passed, zero failed, one POSIX-only
skip** (1,264 total); TypeScript passed; full ESLint had zero errors and 31 existing
warnings. A fresh isolated production build and bundle passed. Logs are
`tests/.tmp/coding-review-fix-{tests,typecheck,lint,build,bundle}.log`.

The expanded real-Electron mock test passed configuration/model routing, worker
Ask approvals, real file writes, deliberately premature parent verification
(refused before approval), recovery through reading and successful fresh checks,
and parent Stop cancelling the child. Proof and app-only captures are under
`.release/coding-review-fix-20261011/tests/.tmp/ui-coding-orchestration/`; the log is
`tests/.tmp/coding-review-fix-ui.log`. The test initially queried raw tool rows from
the presentation API; its assertion was corrected to use the API's `toolCalls`.
No product change was needed for that test-script error. These are harness tests
with local mock models, not evidence of live model quality. The launcher above now
selected that corrected build at the time; the previous preview was left intact.

### Earlier development validation, before the coding-review correction

- Native Windows ARM64: **1,253 tests passed, zero failed, one POSIX-only permission
  test skipped** (1,254 total); TypeScript passed; ESLint had zero errors and 31
  existing warnings. Log files: `tests/.tmp/coding-final-tests.log`,
  `coding-final-typecheck.log` and `coding-final-lint.log` in the same directory.
- Fresh isolated production build and bundle passed (`coding-final-build.log`,
  `coding-final-bundle.log`). Native Node, SQLite, canvas and sharp checks passed;
  `tests/.tmp/ci-host-proof.json` records the ARM64 host. No new installer was built.
- Real-Electron `scripts/ui-coding-orchestration.mjs` passed with local mock
  providers: saved main/worker configuration, model routing, child-bound Ask
  approvals, real file writes, fresh parent reads/checks and parent Stop cancelling
  the active worker. The parent receipt keeps its own changes separate from direct
  worker changes; Continue cannot double-count older attempts.
- Real-Electron `scripts/ui-file-changes.mjs` passed: durable snapshots and receipt
  links, diff history, light/dark/narrow layouts, rejection of Undo over a later
  edit, manual editor Save, successive original restoration and removal of a file
  created by the agent without deleting its sibling. Screenshots/proofs for both
  scripts are under the preview's `tests/.tmp/ui-coding-orchestration/` and
  `tests/.tmp/ui-file-changes/`; logs are `tests/.tmp/coding-final-ui-*.log` in the
  main checkout. Captures use only the application's own Electron surface.
- The five-task mock benchmark passed 5/5 on final code; report:
  `tests/.tmp/coding-final-benchmark/report.md`. The Jev front fixture has 12
  development labels and passed dry validation. No paid provider calls or live
  model-quality/Jev-accuracy calibration was performed.
- `git diff --check` passed. Work remains on `codex/coding-orchestration`, without
  a new commit, push, release or installer. CI configuration was inspected locally;
  GitLab server-side validation, runner registration and its first real job remain
  pending. Native Intel/AMD execution was not tested in this development round.

## Current release checkpoint — 11 October 2026, 1.6.0

Version **1.6.0** follows 1.5.0. See [release notes](../releases/RELEASE-1.6.0.md) for downloads,
validation and platform limits, and [NEXT-ROUND.md](NEXT-ROUND.md) for remaining work.
The [supplementary release history](../releases/RELEASE-1.6.0-HISTORY.md) covers the earlier
main-branch changes since the 1.5.0 tag, including dictation and cloud voice settings.
The 1.0.4 engineering history below is retained for context. Current behavior:

- Automatic read-aloud queues complete sentences while the answer is streaming. It excludes
  reasoning/tool arguments and code blocks, and stops on navigation, new requests and Stop.
  Manual Read aloud takes precedence even before automatic voice settings finish loading.
- Jev is advisory, as selected by the user: it cannot trigger an automatic rewrite. Research
  checks pair cited claims with recorded passages and distinguish support, contradiction and
  insufficient evidence. See [targeted checks](JEV-TARGETED-CHECKS.md) and the
  [audit](JEV-AUDIT-2026-10-11.md). Deterministic artifact/check recovery remains active.
- UI polish adapts system typography and restrained control depth from Retail Kiosk v5.0.2;
  the original kiosk is read-only. `app/kioskPolish.css` contains the adaptation, including
  the user-approved solid composer background in black mode.
- Download/import journal replacement retries transient Windows file locks.

Windows ARM64 and x64 packages use the audited staging/NSIS extraction workflow in
[RELEASING.md](../RELEASING.md). Development and release validation use isolated profiles;
the user's installed application/profile is not modified by that validation. Do not use
the earlier engineering sections below as the current release status.

### 1.6.0 release validation

- Clean `npm ci`, lint (zero errors; 31 existing unused-binding warnings), TypeScript,
  **1,202/1,202 regression tests**, production build and bundle passed.
- Real-Electron speech checks passed with local mock providers, including speech before
  response completion and manual playback taking precedence over delayed voice settings.
  The advisory/source-check and light/dark/black UI checks passed during development;
  live Jev accuracy and real-provider voice latency were not measured.
- Both Windows installers passed the actual NSIS decoder plus SHA-256 comparison:
  **17,780 files for x64**, **17,779 for ARM64**. Payload and known-credential audits passed.
- Architecture/manifest audit passed for both packages, including ten native dependencies
  per architecture and the previously reviewed shared 32-bit NSIS elevation helper.
  The audit now honors `ELECTRON_BUILDER_CACHE` while keeping the exact helper hash check.
- Packaged smoke checks passed outside the checkout with fresh profiles: ARM64 native,
  x64 emulated on this Windows ARM host. Checks include API authorization, encrypted storage,
  native PDF rendering, DOCX/text attachments and a mock chat. Separate Intel/AMD hardware
  and macOS were not tested. The smoke fixture now selects the real app window, not its splash.
- The compaction regression no longer assumes a fixed count of steps, which varied with the
  length of the checkout path. It checks the actual hysteresis thresholds and retains the
  existing preservation/non-growth assertions. No production compaction behavior changed.

Local proof locations (ignored, not required by a fresh clone): `.release/release-1.6.0-*.log`,
`.release/release-1.6.0-source-proof.json` (308 matching product source files), and
`.release/release-1.6.0-build/tests/.tmp/` (`release-arch-proof.json`, `ui-packaged/*-proof.json`).
Speech proofs are in `.release/speech-stream-20261011/tests/.tmp/ui-read-aloud/`.
Installers, SHA256SUMS and payload manifests are in `.release/release-1.6.0-build/dist/`;
they are published as GitLab release assets, not committed into source history.
At release preparation, GitLab's `verify` job was pending without an assigned Windows
runner. The checks above were performed locally; a pending CI pipeline is not a CI pass.

## Earlier engineering record

Updated 2026-09-22. Start here when continuing on another computer or assigning
the repository to another coding agent. Private profiles, credentials, model
weights and test conversations are not dependencies of a clean source checkout.
The current guide below supersedes the historical archive at the end.

## Architecture hardening (evening of 2026-09-22, branch `refactor/architecture-hardening`, unreleased)

Two real failures from the installed **1.0.4** drove this work. Neither fix is
in the published installers.

- **Mia on local `Qwen3-Coder-Next-UD-Q3_K_XL` failed in 408 ms** with
  `Failed to initialize samplers: failed to parse grammar`. The installed 1.0.4
  has no grammar fallback at all; the source fallback described below only
  removed `maxLength >= 2000` and relied on the exact error text. `lib/llamaToolSchema.ts`
  now moves every counted bound (`minLength`, `maxLength`, `minimum`, `maximum`,
  `maxItems`) into descriptions, keeping structure, `required` and enums.
  `lib/provider.ts` sends that projection to a detected llama.cpp server
  (`/props` metadata, the same signal as `systemMessagesFirst`) from the first
  request, keeps one reactive retry for gateways that hide the metadata, and
  names `scripts/llama-grammar-check.mjs` when a projected request is still
  rejected. That script probes a running server with one-token requests and
  reports the offending tool. Validation at execution time is unchanged.
  Verified live on 2026-09-23 against the loaded Qwen3-Coder-Next-UD-Q3_K_XL: the
  raw catalog of 36 tools is rejected (400, the exact failure above), the projected
  catalog is accepted, and three real runs on that model completed.
- **Picaso → Mia (cloud) ran 20 rounds and 734 s** before the user stopped it.
  The first `handoff_to_bot` failed only because `reason` exceeded 500
  characters, costing a full 50k-token request. `executeTool` now shortens an
  over-long reason to its limit, and every validation error names the bound and
  what was received. After the handoff, Mia spent eight `run_command` calls on
  the `agent-browser` CLI, one of which was `Get-Process ... chrome | Stop-Process -Force`
  in Auto mode. `lib/commandSafety.ts` and `approveCodingAction` now pause Auto
  mode for process termination, power, disk/registry, history-rewriting Git and
  recursive deletion outside the workspace; `app/ToolApproval.tsx` shows why.
  The loop itself was model behavior on a slow external CLI; no harness change
  ends it earlier.
- **Import cycle removed.** `provider.ts`, `ollamaChat.ts` and `anthropicChat.ts`
  no longer import the tool catalog; `lib/toolTypes.ts` holds the wire types and
  `StreamCallbacks.tools` carries the catalog from `llm.ts`. Of the tests that
  call `streamTurn` directly, `tests/provider.test.mjs` and
  `tests/cloud-providers.test.mjs` now pass `tools: availableTools()` because
  they assert on the catalog; the other direct callers exercise tool-less turns.
  `lib/` has zero runtime cycles, and `tests/import-cycles.test.mjs` keeps it so
  since the agent browser merge (2026-10-02), whose one cycle passed every unit
  test and failed only the production build.
- **Structured log.** `lib/log.ts` writes JSON lines to `<profile>/logs/spark-chat.log`
  (5 MiB rotation, three archives). It never writes prompts, message text,
  command lines or provider response bodies; known credential shapes in the
  remaining fields are masked. Hooks: run start/end, tool failures (structured
  fields for `run_command`), provider rejections classified by kind, fallbacks,
  run guards, approvals, scheduler claims/pauses, local model
  spawn/ready/failure, server start, and Electron start/quit from
  `electron/main.js`. `SPARK_LOG_LEVEL` (`debug` adds one line per provider
  request), `SPARK_LOG_DIR`.
- **Adversarial review of the first commit** (four lenses, three verifiers per
  finding) confirmed 29 findings, all fixed in the follow-up commit: the command
  guard now anchors verbs to command position (no pauses for `grep pkill`),
  judges deletion targets over the whole command line (pipelines, `cd`,
  variables), knows the `kill`/`spps` aliases, `xargs kill`, `.Kill()`, WMI
  terminate, registry writes, `git clean --force` and `git push +ref`, ignores
  redirection operands and `--rm`-style flags, and accepts MSYS `/c/` paths.
- **UI regression scripts.** Every mock-fixture Electron script that spawns the
  standalone server had been red since the HTTP perimeter landed: production
  fails closed without the desktop session. `scripts/ui-standalone-session.mjs`
  supplies the token and every standalone spawner now imports it
  (`ui-settings-transfer` carries its own equivalent bootstrap). A Playwright
  `route.fetch()` re-issues the request from Node, outside the shell's header
  injection, so `ui-design`, `ui-smoke` and `ui-code-review` add the header to
  that call explicitly. On this machine `ui-bot-transfer`, `ui-bots-cron`,
  `ui-conversation-reset`, `ui-copy-search`, `ui-delegated-routing`,
  `ui-desktop-feedback`, `ui-google-accounts`, `ui-local-model-connection`,
  `ui-mcp-setup`, `ui-model-fit`, `ui-ollama-search` and the two
  `electron/main.js` scripts pass. `ui-design` and `ui-smoke` pass again since
  step R's J2 and L3 changes check the Jev outcomes as runs store them and a
  real run error in Run details, and so does `ui-artifacts`, which step L
  updated for the Local models views (all three rerun on the merge of
  `feature/review-local-models` into main, 2026-10-01). The rest reach the UI
  and fail on assertions that predate later features (drift, not this branch):
  `ui-autonomy` expects the task editor to be open before "New task" is
  clicked, `ui-model-picker` expects the keyboard to select a searched cloud
  model, `ui-output-budget` now answers the specialist suggestion and verifies
  the "Response limit reached" notice but then finds two advanced sections in
  Agent settings, and `ui-code-review` and `ui-session` fail as before;
  `ui-run-activity` refuses to run beside a developer `.env.local`.

  **2026-10-07.** A whole-suite run that reports each script's real exit status
  gives **31 of 49** (`docs/releases/RELEASE-1.5.0.md`; an earlier "49 of 49" came from a
  loop that read `printf`'s status instead). Before that number meant anything,
  21 scripts had to stop taking `app.firstWindow()`: 1.3.0 added the splash,
  which is now the first window and closes as soon as the app window is ready.
  `tests/helpers.mjs` exports `appWindow()` for this. The drift listed above is
  unchanged and is still the largest group.
- **Per-bot learning that actually saves.** Memory was already keyed by bot, but
  the post-run extractor almost never produced a lesson: it needed two results
  from an allowlist, an exact-case quote from a 1,800-character excerpt and a
  15-second answer, so specialists' journals read "No new supported lesson
  saved" and Spark's notes were the ones the model wrote itself with the
  `memory` tool (including inventory facts about installed tools that later
  went stale). `lib/learning.ts` now accepts one result from any task tool,
  matches quotes across whitespace and case, waits 45 s, records the lesson
  kind (workspace fact or working method) and lets a bot retire its own earlier
  notes when the run's evidence contradicts them; user notes are never retired.
  The `memory` tool description tells the model not to store what the runtime
  reports on every run. Settings → Identity & memory gained a bot picker for
  Memory and History (`tests/learning.test.mjs`).
- **Jev, phase A of `docs/reports/JEV-REVIEW-2026-09-23.md`.** The reviewer model is pinned to
  `jev-1.13.0`; the date-comparison question became the single-hop
  `presents_as_current` with the date ordering computed in code
  (`researchCurrency`, `currencyAdvisory`) and surfaced as an advisory that never
  changes the verdict; a reviewer outage no longer turns a completed run into
  `needs_review`; HTTP 4xx from TypeSafe is reported as a request defect with the
  body excerpt and logged as `review.rejected`; the review request is also passed
  through `scrub()`; state above ~80 KB shrinks its evidence budget. The request
  shape (question set, criteria polarity, state keys, model) is pinned in
  `tests/services.test.mjs`.
- **Jev, phase B.** Choice questions for the request fit and each acceptance
  criterion (with confidence gates 0.60/0.80), a one-condition completion
  question with its boundaries in the criteria, ten named coverage gaps instead of
  one boolean (`lib/reviewCoverage.ts`), provenance moved out of the state into
  `evidenceIndex`, an advisory steering check per fetched source, a plain-language
  repair note for the model after a retraction, and a decision-first receipt.
  Verified live against jev-1.13.0 on four scenarios; details and the first
  phase-C data point in `docs/reports/JEV-REVIEW-2026-09-23.md`.
- **CI.** `.gitlab-ci.yml` gains a `verify` job (tests + typecheck) on every
  branch push and merge request; packaging jobs stay manual.
- Section 7 of `ARCHITECTURE-DESKTOP.md` still lists the missing HTTP
  authentication layer as a review question; `proxy.ts` and `lib/httpPerimeter.ts`
  implemented it later. `docs/README.md` now separates living documents from
  dated reports.

New regressions: `tests/command-safety.test.mjs`, `tests/approvals-auto-mode.test.mjs`,
`tests/log.test.mjs`, `tests/tool-validation.test.mjs`, `tests/chat-turns.test.mjs`,
`tests/run-loop-trace.test.mjs` (the ordered event and row trace of the agent
loop for six scenarios, recorded from the pre-decomposition commit),
`tests/run-loop-state.test.mjs`, `tests/run-loop-dispatch.test.mjs`,
`tests/run-loop-completion.test.mjs` (unit tests of the extracted loop modules
against in-memory SQLite), `tests/chat-view.test.mjs` (the view reducer), plus
provider tests for the proactive projection. `lib/chatTurns.ts` now holds the React-free
turn mapping that `app/page.tsx` used to define inline (`toTurns`,
`artifactFromRun`, `previewTarget`, `snapshotPreview`, `newTurn`), and
`ReviewTarget` lives in `lib/types.ts` so `lib/` never imports from `app/`.
The decomposition of `runChatWithAccounts` and of the `Home` component follows
plans from an independent judge panel (three designs and two judges per
target). **The loop decomposition is complete**: `lib/llm.ts` keeps the loop
skeleton (255 lines, down from 484) and the state lives in the records of
`lib/runLoopState.ts`; `lib/runBudget.ts` owns the output budget mutations and
the closing reason strings; `lib/runLoopTurn.ts` holds the context rejection and
the stream/output recoveries; `lib/runLoopHandoff.ts` the approved-handoff
callback; `lib/runLoopDispatch.ts` one tool call, progress observation and the
repetition guard; `lib/runLoopCompletion.ts` the gates before a final answer
counts and the Continue-time verification. Every block moved verbatim with its
writes, events and log lines in the original order; the trace test, the full
suite and TypeScript passed after each step. **The view decomposition is complete as well**: `lib/chatTurns.ts` holds the
pure turn mapping and `lib/chatView.ts` the reducer for the per-conversation
view state (fifteen fields that `detach` resets as one frozen constant, an
exhaustive `StreamEvent` switch, same-reference returns where the preview panel
depends on them). `app/page.tsx` shrank from 1411 to 1190 lines across both steps
(1292 after the turn mapping left), from 46 to 32 `useState` calls, and no longer holds a per-conversation setter; race guards
remain refs at the call sites. Verified with `tests/chat-view.test.mjs`,
`tests/chat-turns.test.mjs` and the Electron scripts `ui-conversation-reset`,
`ui-delegated-routing`, `ui-desktop-feedback` and `ui-handoff-views` against the
rebuilt `.next-preview`. See the updated section 2 of `ARCHITECTURE-DESKTOP.md`
for the rule new presentation state must follow.

## Source fixes for local testing (2026-09-22, after 1.0.4)

The user requested source synchronization and local testing **without building
another installer**. These fixes are not in the published 1.0.4 application.
The package version and existing release assets are unchanged. The current
`Start-Local-Fix.cmd` uses `.next-preview`; rebuild that output on another machine
using the source-build instructions below, then close the installed application
before launching it. The launcher uses the existing local settings and history.

### Handoffs preserve context and open the recipient

- An approved handoff changes the active chat owner and automatically selects
  the recipient's bot view. The sender shows its own responses and a link to the
  recipient; the recipient shows its own responses and the request. Both are
  views of **one conversation and task ledger**, not duplicated sessions or a
  reset request allowance. Historical sender views cannot submit new work.
- `botConversationTurns` filters presentation only. The inference context keeps
  the full conversation. Since 2026-09-23 the recipient's view starts at the turn
  in which it took the task over (`handoffTakeoverIndex`); earlier turns are the
  sender's history, reachable from the banner, whatever bot their rows carry (rows
  without a bot snapshot fall back to Spark, which used to leak the sender's turns
  into Spark's view). The sender's view keeps its own turns. `session_search` previously filtered by message author,
  hiding the sender's original request from the recipient. A recorded approved
  handoff now grants the recipient recall of that conversation. Workspace and
  Google account exclusions still apply; unrelated bots' chats remain isolated.
- Existing 1.0.4 chats whose task owner moved but conversation owner did not are
  projected to the latest task's approved recipient when opened/listed. This
  neither rewrites original messages nor creates another task.
- An observed recipient failure was a cloud stream ending before its completion
  marker, after a successful handoff. OpenAI-compatible and native Ollama streams
  now allow one bounded recovery inside the existing task budget. Partial tool
  arguments are never executed. Completed results stay in history; recovery asks
  the model to continue from them. A second interruption, cancellation or exhausted
  allowance stops recovery. This does not guarantee provider availability.
- Regression coverage includes recipient access to the original request,
  unrelated-history isolation, old conversation ownership, split bot views,
  non-execution of an interrupted write, and bounded repeated interruptions.
  `scripts/ui-handoff-views.mjs` checks confirmation, automatic navigation,
  sender/recipient links, reload and recovery using an isolated Electron profile
  and mock provider. It captures only the application's own surface.

### Local Qwen models and library inventory

- The reported Qwen HTTP 400 was `Failed to initialize samplers: failed to parse
  grammar`, before any tokens. Large string bounds across the harness's tool
  schemas exceeded llama.cpp's grammar capacity. On this exact pre-generation
  rejection only, the provider retries once with large `maxLength` constraints
  represented in descriptions. Original tool validation remains in force and
  tools remain enabled. The compatibility decision is cached per endpoint.
- The original 24-tool request failed against the local llama.cpp b10360 runtime;
  the projected request and then the actual fixed `streamTurn` both returned
  `OK` from Qwen3.6. No model re-download was needed. Qwen3.8 was not separately
  exercised end to end; it reported the same grammar failure.
- Deleting an imported library copy previously exposed its still-existing source
  file through the external directory scan. Imported originals are now hidden
  from the inventory after successful deletion, while their files stay intact.
  External rows have **Hide from list** in their Details; **Get models → Already
  on this computer → Show in list** restores visibility. Path/origin details
  distinguish the two copies.
- Image preparation now recognizes canonical F16/BF16/F32 projector variants in
  the same snapshot and chooses F16. Mixed model families and arbitrary ambiguous
  mappings remain rejected. The reported pinned Qwen snapshot has those three
  precision variants; MXFP quantization names are normalized for family matching.
  No projector weights were downloaded during this diagnostic.

The earlier ARM64 installer extraction correction is also retained in source for
a future release. Do not create or publish an installer until requested.

Validation on Windows ARM64: **521/521 tests passed**, TypeScript passed, and the
`.next-preview` production build/bundle passed. The isolated Electron handoff
test passed, including original-context checks in both recipient requests and
the one allowed interrupted-stream recovery. Local model validation used the
already-running Qwen3.6 server with a harmless text request, without executing
tools. These checks do not certify real cloud-model answers or every GGUF model.
Ignored local evidence is under `tests/.tmp/ui-handoff-views/`,
`tests/.tmp/llama-grammar-diagnostic/`, and the `model-handoff-*-final.log` files.

Added 2026-09-23 (branch `refactor/architecture-hardening`):

- **Bots own their schedules.** `schedule_task` (`lib/agentScheduling.ts`) lets a
  bot create a scheduled task for itself or an allowed teammate; the user confirms
  it in the chat (`ToolApproval` card with owner, timing, first run, model and the
  prompt), in Ask and Auto mode alike, and a decline is returned to the model without
  stopping the run. Before this tool a bot asked to "check X.com every hour" had no
  way to create the task and improvised (a markdown file in the workspace, or a
  handoff to Spark). Workers do not see the tool. Tests: `tests/schedule-task-tool.test.mjs`;
  Electron: `scripts/ui-schedule-task.mjs` (card, Create task, Don't schedule) and the extended
  `scripts/ui-handoff-views.mjs` (recipient view starts at the takeover turn), both passed on `.next-check`.
- **Prompt size.** The catalog plus system instructions take about 12.3k tokens
  (`schedule_task` is 1.4 KB of JSON; the largest entries are `install_mcp_server`,
  `set_task_contract`, `delegate_tasks`). The budget fixtures in `tests/harness.test.mjs`
  and `tests/output-recovery.test.mjs` moved from 16k windows to 20k/26k so the saved
  output limits stay exact; any further catalog growth costs output tokens on 16k models.
- **Jev phase C.** `scripts/jev-eval.mjs` runs the labelled set in `tests/fixtures/jev-eval.json`
  (40 tasks, Czech-first, written by three author agents and three critics over twelve seeds)
  against the live reviewer and re-scores stored answers at other thresholds. Measured bands:
  flag 0.80 (0.85 with an evidence gap), "no" 0.30, Choice retracts from 0.75; 78/80 on two
  passes. Long tool results now keep failure lines when excerpted (`evidenceExcerpt`); small talk
  answered in kind is the requested outcome. Details and the residual case in
  `docs/reports/JEV-REVIEW-2026-09-23.md`, section "fáze C". The user's own judgments are still to be
  labelled (`scripts/jev-judgments-report.mjs --csv`, run from the user's side). A live run
  needs `TYPESAFE_API_KEY` in the environment: since keys are encrypted at rest the profile's
  `config.env` holds only a `saved-encrypted:` marker, and the script stops (exit 2) rather
  than send it.
- **Test runner.** `scripts/test.mjs` now defaults `SPARK_CHAT_DB` to `:memory:`.
  A test that touched the database before its own setup wrote into the developer's
  `data/spark-chat.db` (28 fixture conversations had accumulated there); those rows
  were removed by hand on 2026-09-23. Single-file runs outside the runner should set
  the variable themselves.

## Current release status

**After 1.0.6 (2026-09-24, on `main`, not yet released):**

- **Typing while the agent works.** The composer stays open during a run. Enter queues
  the message on the server (`lib/steering.ts`, `/api/chat/queue`). The loop delivers it
  at the start of the next round, after the tool results, so the order stays
  assistant(tool_calls) → tool → user. A message queued during a final answer keeps
  the run going. The chat shows queued chips, and a delivered message starts a new turn
  (`user_message` event, `turnRedirects` in the reducer). Leftovers after the run
  are sent as a follow-up (completed/needs_review) or returned to the composer.
  Tests: `steering.test.mjs`; Electron check: `scripts/ui-steering.mjs`.
- **Cloud connections after sleep.** No app cache keeps the failure. The process's
  fetch transport (undici global dispatcher: keep-alive pool, TLS sessions) survives
  the sleep, and only a restart replaced it. Local models on 127.0.0.1 were unaffected.
  `lib/networkReset.ts` replaces the dispatcher on powerMonitor `resume`/`unlock-screen`
  (`electron/main.js`) or on a clock gap over 30 s (watchdog started in
  `instrumentation.ts`); in-flight requests finish on the old one. The window re-polls
  the catalog 5 s and 15 s after a remote error, and on visibility and `online`.
  Errors now carry the network cause code (`errorCode` in `lib/log.ts`, e.g.
  "fetch failed (ENOTFOUND)"), and failed provider fetches are logged. If a wake still
  fails, look in the log for `app.resume` / `network.reset` and the code. An ENOTFOUND
  or EAI_AGAIN after a reset would point at DNS on the libuv threadpool, which a
  dispatcher swap does not cure. Tests: `network-reset.test.mjs`.
- **Send now.** A queued message can interrupt the current step instead of
  waiting for it. Each round registers one step controller (`beginStep` in
  `lib/steering.ts`); the model request and the round's tools run under it, while
  the run's own signal keeps Stop separate. Interrupting keeps partial prose,
  never runs a half-streamed tool call, and gives every call of the round an
  "Interrupted by the user" result before the next round delivers the message.
  Closing rounds are not interruptible. The chat has a Send now button on the
  queued list and Ctrl+Enter. Tests: `steering.test.mjs`; Electron:
  `scripts/ui-steering.mjs` phase 2.
- **Output-limit recovery for every cutoff.** Until now only a reasoning-only
  cutoff recovered. A model that spent its 16k response writing one large file
  (glm-5.3-flash on Ollama cloud, 197 s) therefore ended the run after one request.
  Now a cut-off tool call is reported by name and size and never executed, and
  the model is asked to build the file in smaller steps. A cut-off answer keeps
  its text and continues where it stopped (`PROSE_CONTINUATION_HINT`). Recovery
  runs at most twice per run and never in two consecutive rounds
  (`canRecoverOutput`, `lastOutputRecoveryRound`). `OutputLimitError.cutOff`
  carries the partial calls. Tests: `output-recovery.test.mjs`; the older pins in
  `output-budget.test.mjs` count the extra recovery request.
- **Black appearance.** Settings > Appearance offers Black (`data-theme="black"`:
  true black background, neutral greys, the same accent). Electron check:
  `scripts/ui-black-theme.mjs`.
- **Light wallpaper.** The light appearance (and System on a light OS) paints the
  RTX Spark key-visual backdrop, without the laptop, behind half-transparent
  layout panes: `--sp-wallpaper`, `--sp-pane`, `--sp-pane-side` and `--sp-panel`
  in `app/interface.css`. The dark themes set the same tokens to their old solid
  colours, so they look exactly as before. No `backdrop-filter`: the plate is
  already soft, and a large blur would cost GPU time on every scroll. The asset
  (3840x2160 webp, 108 KB) is made from the 16k key visual by
  `scripts/make-light-wallpaper.mjs`, which is byte-for-byte reproducible.
  Electron check: `scripts/ui-light-wallpaper.mjs`.
- **Smooth long chats.** Scrolling a long chat jerked every 2 s, typing lagged and
  streaming saturated the main thread: every render of the page re-parsed and
  re-highlighted every reply (react-markdown builds a processor per call), about
  0.35-0.42 s for 40 long turns, and the page rendered on the 2 s conversation
  poll, each keystroke, each token and the run clock. Now each turn is a memoised
  `ChatTurn` with stable props (app/page.tsx), replies render again only when
  their text changes (app/TurnResponses.tsx, lib/markdownRender.ts: one
  highlight.js set-up, an LRU cache of finished replies, the live reply
  throttled to 80-250 ms), the reducer shares unchanged turns and keeps ids on
  poll and recovery (`reconcileTurns`), and polls keep the previous value when
  the data is equal (`keepIfEqual`). Following the newest line moved to
  app/useStickToBottom.ts: a ResizeObserver instead of a per-render effect, and
  only the reader's own input (wheel, keys, touch, scrollbar) lets go; no
  `scroll-behavior: smooth` on the stream. Measured with
  `scripts/ui-scroll-perf.mjs` on a 40-turn chat: long frames over 50 ms went
  from 7 per 11 s of scrolling, 40 per 30 keystrokes and 52 per stream to none;
  a keystroke's event time from 376 ms to 32 ms. Behaviour check:
  `scripts/ui-stick-to-bottom.mjs`. Keep new per-turn props stable (a new
  object or inline arrow per render silently brings the old cost back).

**1.0.6 (2026-09-23, evening) adds per-bot toolsets, a Diagnostics tab and the
schedule failure policy.** `BotProfile.tools` is an allow-list edited by group
(`TOOL_GROUPS` in `lib/toolMetadata.ts`); `availableTools(bot)` filters the catalog,
`executeTool` enforces it, and `requiredInputReserve`/`prepareMessages` take the bot so the
budget matches the request. `lib/diagnostics.ts` + `/api/diagnostics` + `DiagnosticsSettings`
give a scrubbed, copyable report (version inlined via `next.config.ts` env). Recurring
schedules pause after `SCHEDULE_FAILURE_LIMIT` (3) undelivered runs, `needs_review` counts as
delivered, `consecutive_failures` is a new column; scheduled runs get
`scheduledRunInstruction()` and skip `learnFromRun`. Tests: `bot-tools`, `diagnostics`,
`scheduled-unattended`; the older scheduler tests were updated to the new policy.

**1.0.5 is published (2026-09-23).** Tag `v1.0.5` identifies source commit
`d9c4ffc` on `main`, merged from `refactor/architecture-hardening` (25 commits: the
loop decomposition, Jev phases A to C, bot scheduling, the handoff view, the bundled
team). Release build `54kBooDFvoTtMjimUDx3v`; payload audits 17,434 x64 and 17,433
ARM64 files; NSIS extraction verified; 592/592 tests. Checksums and limits are in
[RELEASE-1.0.5.md](../releases/RELEASE-1.0.5.md). Installers were uploaded to the generic package
registry `sparkai/1.0.5` and linked from the GitLab release by
`scripts/publish-gitlab-release.mjs`. Everything below this paragraph about 1.0.4 is
historical.


**ARM64 installer follow-up (2026-09-22):** the published 1.0.4 ARM64 installer
can omit the application EXE and eight DLLs because its NSIS decoder does not
support the archive's automatic ARM64 compression filter. A native ARM64
installation reproduced this despite matching the published SHA-256. Local
recovery and a packaging correction are described in
[the installer incident](ARM64-INSTALLER-FIX-2026-09-22.md). The repaired package
passed native ARM64 smoke checks; the original GitLab installer remains affected.
The extraction correction needs a new release; existing tags/assets are unchanged.

**1.0.4 is published.** All combined fixes were merged and pushed to `main`.
Tag `v1.0.4` identifies source commit
`e25d87af11c51e28c6ad29927d4e5df81db819e7`. Later documentation commits do not
change its installer payloads. Dated validation documents describe their original
tests; earlier local-only/no-publication wording is historical.

- `package.json` and `package-lock.json` now specify **1.0.4**.
- Final combined regression suite: **511/511 passed on native Windows x64**.
- TypeScript and the isolated `.next-contextfix` production build/bundle passed.
  That local build is `jlA-N5-zcqz5S4A9DDY7q`; the release build is separate.
- Source/version commit **`e4b90a1`** passed the private-data/source audit across
  378 indexed files. The fresh `.next-release` build/bundle passed with build ID
  **`Bw4sCuOL3rVrlhGV3Cv-i`**. Final packaged payload audits passed for
  **17,438 x64 files** and **17,437 ARM64 files**, including exact manifest
  hashes and architecture-matching native dependencies from locked archives.
- The actual `Start-Local-Fix.cmd` chain passed, including visible startup and
  recovery of the same hidden main window on a second launch.
- The final packaged **x64 1.0.4** application passed outside the checkout
  with an empty profile: protected HTTP, encrypted Google storage, accounts
  API, native PDF rendering, DOCX/text imports and isolated mock chat.
- Both NSIS installers passed 7-Zip integrity checks. Both installers, both
  manifests and `SHA256SUMS.txt` were uploaded, downloaded again and matched
  their local SHA-256 hashes. The GitLab release API confirmed all five links
  and the expected tag commit. See [release notes and hashes](../releases/RELEASE-1.0.4.md).
- Download [release 1.0.4](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4):
  [Windows x64 installer](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4/downloads/RTX-Spark-AI-1.0.4-windows-x64-setup.exe)
  or [Windows ARM64 installer](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4/downloads/RTX-Spark-AI-1.0.4-windows-arm64-setup.exe).
  Initial publication did not verify native ARM64 installation; the incident
  above records the later reproduced extraction failure and local recovery.
  Do not reuse earlier rc.1 installers or hashes for this release.

Repository: [istanek/sparkai](https://gitlab-master.nvidia.com/istanek/sparkai).
The published `main` includes `fix/mia-vision-preflight` and the earlier
`fix/handoff-continuation` work. Local worktree folder names are not required
on the destination. Useful checkpoints:

| Checkpoint | Meaning |
| --- | --- |
| `319e182` | Previously published 1.0.3 baseline and publication documentation. |
| `7799aa3`, `8f7b94c` | Task oversight, HTTP/execution hardening and the earlier 1.0.4-rc.1 candidate. |
| `d59091f`, `e003e67`, `75f53d6` | Image capability checks, handoff preflight and corrected image captions. |
| `e5f82fa`, `ef08154`, `0580cce`, `43540fe` | Verified projector preparation, settings integration and actual Qwen vision validation. |
| `62fa25a`, merged by `0a4048a` | Gmail coverage/time windows, bounded work and collapsed activity. |
| `5929471` | Windows launcher visibility and second-instance recovery. |
| `e4b90a1` | Version 1.0.4, Mia's optional-memory fix and persistent focus on the explicitly handed-off image. |
| `e25d87a` / `v1.0.4` | Published merge and immutable source for both verified installers. |

On arrival run `git status --short --branch`, `git log -12 --oneline` and
`git tag --list 'v1.0.4*'`. Check the actual package version and release record.
Pulling source does not update an installed desktop executable or stale build.

## Combined behavior to preserve

### Persistent tasks, handoffs and recovery

The candidate adds persistent tasks above individual runs. Explicit **Continue**
creates another attempt under the same task, approved owner and shared request
allowance. A new ordinary request starts a new task. A delegated worker shares
its parent's allowance but cannot complete the parent merely by returning.

The default shared allowance is 80 model requests, including counted transport
retries, consultations and auxiliary inference. Unknown token usage stays
unknown. This is request accounting, not currency accounting or a guarantee
about provider-internal search cost. **Tool rounds per attempt = Auto (0)**
derives up to 40 action rounds from remaining task capacity; positive saved
limits remain explicit limits. The last shared request is reserved for a useful
closing answer. Continue never resets that allowance.

Approved handoffs carry objective, artifacts, evidence, state, obstacles and a
next step. A narrow guard repairs a repeated request for already granted transfer
approval once. Approvals bind the actual attempt, bot, destination and relevant
configuration/file state; a stale hash or changed target invalidates them.
Restart does not automatically replay a previously approved external action.

Criteria become immutable after action starts. Verification is bound to current
files and criteria, and later file changes invalidate it. Supported created
artifacts receive independent checks even when the model omitted a contract.
Parsing, existence or a successful page load do not prove all requested behavior.
Repeated inspection without new evidence receives a bounded correction and can
end as `needs_review`, preserving the unfinished task.

Read [implementation and omissions](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md),
[architecture decisions](ARCHITECTURE-REVIEW-DECISIONS.md) and
[live candidate evidence](LIVE-VALIDATION-2026-09-22.md). The broader
[orchestrator proposal](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md) includes future ideas;
do not treat the entire proposal as implemented functionality.

### Google Workspace, Gmail and activity

**Settings > Accounts and MCP** combines one native Desktop OAuth Google account
with existing MCP servers. Credentials use the desktop's OS-encrypted storage.
Services and per-bot Gmail/Drive/Calendar read grants are separate: sign-in does
not grant access automatically. Account refresh preserves unsaved grant edits.

Gmail search and thread reads now have a `gmail_read_messages` batch companion
for 1–10 selected messages, at most 3,000 characters each. Context projection
preserves message/thread IDs, source links, categories, cursor state and coverage.
Exact windows accept RFC3339 `time_min`/`time_max` with a time zone and are
converted to Gmail whole-second boundaries in code. Conflicting date operators
and fractional-second boundaries are rejected instead of silently shifting time.

Progress tracking compares actual source identities/content. A changed query or
archive handle alone does not make repeated mail new evidence. New bodies, later
pages and changed content remain progress. One collapsed **Run activity** per
user turn retains reasoning and intermediate updates; final responses, handoff
cards and historical artifacts remain accessible with their original bot identity.

Account provenance follows history, handoffs and recall; workers receive the
intersection of applicable grants. Google-derived content bypasses auxiliary
Jev/reducers and automatic personal learning, with metadata-only journals. The
selected chat provider still receives retrieved content: selecting a cloud model
does not become local inference through this integration. Sending, draft creation,
Google writes, attachment downloads and Drive PDF/DOCX/Sheets/Slides content
reading remain outside scope.

See [Google setup](../GOOGLE-WORKSPACE.md) and
[the newer Gmail/activity behavior](MAIL-AND-ACTIVITY-FIX-2026-09-22.md). The
setup document's original tool list predates the batch message reader.

### Qwen and local image components

The first image transfer failed because the active llama.cpp server had no
matching projector loaded and reported vision disabled. A model-family name
does not establish the capabilities of the running server.

New managed GGUF downloads include an unambiguous matching projector from the
same pinned Hugging Face revision. Existing managed snapshots expose **Prepare
image support**, downloading only a missing component. Selection validates
revision, model family, paths, size and checksum. Ambiguous pairing, corrupted
components and unsafe metadata fail clearly. Imported weights without verified
source metadata require explicit manual configuration.

Preparation does not reload the model. **Image component ready** means a verified
file is saved; **Load/Reload** starts it with `--mmproj`; **Images enabled** requires
live server confirmation. Preparation is unavailable during agent work/model
transitions. The initial download needs internet; subsequent supported image
inference is local. A text-only architecture cannot gain vision from a projector.

Image-bearing requests reject explicit unsupported capability before dispatch.
Handoffs check it before approval and again before transfer; images are retained
instead of silently dropped or routed to another provider. Unknown metadata
remains unknown. Image captions now sit below the preview and wrap within its
width rather than inheriting the narrow run-step icon column.

For an existing supported Qwen: **Settings > Local models > Installed > Details >
Prepare image support**, then **Reload** on the running card and confirm
**Images on** (**Images enabled** in Details). See
[compatibility and actual validation](../MODEL-COMPATIBILITY.md).

### Mia's later context failure

The later report had a different cause: Mia read the intended picture, then
opened four unrelated workspace renders in a single tool group. Preparation of
the next request failed locally because historical memory always demanded 1,700
tokens even when current input could fit without that optional summary.

Historical memory now yields to mandatory input and up to 1,024 useful response
tokens, respecting smaller configured ceilings. Complete call/result groups,
current user input and image pixels remain intact. Memory can shrink to zero;
truly oversized mandatory input still fails accurately. The generic image-token
estimate was not lowered to conceal the problem.

Completed handoffs preserve explicitly named image references separately from
other artifacts. A small instruction is reconstructed for each request from the
current attempt or explicit Continue chain, surviving context compaction. It
directs the model to the supplied reference and implementation rather than an
unrelated render survey. Legacy packets and explicit multi-image comparisons
remain supported. Reference focus does not cross a new task, workspace or
delegated child, and does not grant permission or guarantee model compliance.

Original saved history is unchanged. The four extra images remain historical
evidence in the failed run. **Continue task** uses the existing ownership,
criteria and remaining allowance on the new build. Completion of the exact
reported website task has not been established. See
[Mia's root cause, replay and limits](MIA-CONTEXT-FIX-2026-09-22.md).

### Desktop and execution boundaries

The local launcher previously started Electron with a hidden native window.
The requested GUI now opens visibly; a second launch restores and focuses its
main window, including a hidden or minimized one. Hidden verification windows
are excluded. Testing used the actual `.cmd` chain, not only direct Electron.
See [launcher validation](LOCAL-LAUNCHER-FIX-2026-09-22.md).

Production pages/APIs require the desktop session and exact loopback Host/Origin.
`next dev` has explicit local browser behavior; an unauthenticated production
browser is intentionally not equivalent to the desktop client. UI tests must use
session helpers instead of disabling authentication. See [HTTP perimeter](../HTTP-PERIMETER.md).

Windows commands use Job Objects to end ordinary descendants at completion,
Stop, timeout or owner loss. Missing termination proof preserves uncertainty and
the operation's workspace lock. This is process lifetime management, not an OS
sandbox. Do not clear uncertain operations to unblock work or infer termination
from one vanished PID. See [command lifetime](../COMMAND-LIFETIME.md).

## Continue on another computer

### Clone, dependencies and development

1. Clone the existing GitLab repository outside the installed app, fetch its
   published branch/tag, inspect status and release notes, then use a dedicated
   follow-up branch. Preserve destination changes rather than resetting blindly.
2. Install architecture-matching Node.js **22.13+** and npm; Node 24 LTS was used
   here. Install Git. Run `npm ci`; do not copy `node_modules`, Electron binaries
   or `.next*` output between machines/architectures. The lockfile is authoritative.
3. Read this guide, README, [testing](../TESTING.md) and [releasing](../RELEASING.md).
   Ignored local `AGENTS.md`/`HANDOFF.md` files are not portable prerequisites;
   honor actual destination project instructions.
4. Run isolated mock checks first. Configure accounts/models on the destination
   before optional live tests. A copied model name does not install its weights.

From the repository root in PowerShell:

```powershell
npm ci
npm test
npm run typecheck
npm run dev -- --port 3210
```

For a new checkout, first run `git clone https://gitlab-master.nvidia.com/istanek/sparkai.git`
and `cd sparkai`. For an existing checkout, fetch `origin` with tags, preserve any
local changes, and update `main` with `git pull --ff-only`. Create a separate work
branch before subsequent feature changes. The immutable `v1.0.4` tag reproduces
the installer source; current `main` also includes final publication documentation.

Use 3210 or an available loopback port; 3000 belonged to another application on
the original host. Browser development lacks the desktop credential bridge used
for Google setup. For a normal source desktop build use `npm run build`, then
`npx electron .`.

The current local-fix launcher expects a separate output directory:

```powershell
$env:SPARK_BUILD_DIR = '.next-preview'
npm run build
Remove-Item Env:SPARK_BUILD_DIR
node scripts/start-local-fix.mjs --check
.\Start-Local-Fix.cmd
```

Paths are relative to the checkout. `--check` establishes that the build and
Electron files exist; actual visibility is a separate native check. Older notes
describe the superseded `.next-mailfix` directory. Do not rebuild output serving
a running app. Close installed Spark before the local launcher, or the existing
single-instance lock can focus the older app. Source/local launches reuse the
Spark user profile unless `SPARK_CHAT_PROFILE` selects a different one.

For tests use a new private temporary `SPARK_CHAT_PROFILE`, preferably through
the checked-in scripts, and remove environment overrides afterward. Never stop
the user's model or another app for test cleanup. UI scripts optionally accept
`SPARK_PLAYWRIGHT_MODULE` pointing to the destination's own Playwright `index.mjs`.

### Accounts, model files and settings

Installers include the app runtime; Node.js is unnecessary just to run the
packaged app. Choose x64 for Intel/AMD Windows, ARM64 for Windows on ARM; x64 is
not 32-bit x86. Personal history, credentials, external skills and model weights
are not distributed with the application.

Re-enter provider credentials in Settings. Google requires the desired APIs
enabled, a Desktop OAuth client, browser consent, selected services and saved
per-bot access. OS-encrypted tokens are tied to their original user/machine
environment; a copied credential file is not a portable login. Reconnect on the
destination rather than committing credentials or assuming decryption will work.

**Bots & tasks transfer** carries configuration, icons and teammate mappings,
not chats, memory, credentials, weights, workspace files or skills. Imported
tasks start paused and need valid model/folder/account mappings. Re-save
account-dependent schedules after reconnecting. Schedules require the app and
computer awake; there is no OS wake service or always-on cloud worker.

Local vision needs a compatible native runtime and managed model/projector pair,
or an explicitly configured compatible server. CUDA requires a suitable NVIDIA
environment. Recheck memory, offloading, backend and context on the destination.
The verified 27B Qwen weights are approximately 16.46 GB; its F16 projector is
927,607,488 bytes. File sizes are not RAM/VRAM requirements or speed guarantees.
Copying only a GGUF does not preserve its managed snapshot provenance. Unknown
hardware estimates remain unknown, and a smaller model may be appropriate.

## Verified behavior and open work

| Evidence | Established result | Limit |
| --- | --- | --- |
| Final source regressions | 511/511 PASS on native Windows x64; TypeScript and production builds passed. | Mock/regression checks do not guarantee every model task succeeds. |
| Packaged x64 1.0.4 | Fresh profile outside checkout; protected HTTP, native Google vault, PDF, DOCX/text and mock chat PASS. UI capture inspected. | No live paid inference or interactive installer wizard test. |
| Both release architectures | Exact payload manifests, ten matching native libraries each, locked canvas/sharp bytes and NSIS integrity PASS. | ARM64 execution is structural-only; reviewed shared x86 NSIS helper is not a loaded ARM64 library. |
| Published release assets | All five uploads downloaded and SHA-256 matched; tag and release links verified. | User accounts, profiles and models are not transferred by installing. |
| Local projector preparation | Exact pinned 927,607,488-byte F16 component verified; repeating preparation transferred zero bytes; weights reused. | One specific model/runtime pairing. |
| Actual local vision | Qwen3.8-27B-UD-Q4_K_M with llama.cpp `b11065-ce8caa6e6` reported vision and identified a red circle and white digit 7. | Simple synthetic image, not broad comprehension or a website task. |
| Reported Mia state replay | Original failure reproduced from a read-only copy; corrected 32,768-token preparation had 1,019 output tokens and the intended reference. | Preparation succeeds; exact website completion unverified. |
| Four-image provider diagnostic | Local provider accepted input and reported 9,915 input tokens. | It returned tool markup as prose; no tool ran and visual-analysis success was not established. |
| Actual latest local launcher | `.next-contextfix` starts a visible native window; second launch restores the same hidden window. | Source/local build, not final installer payload. |
| Genuine Gmail task | Correct 11/11 messages plus four bodies, 31 seconds, three model requests/two tools, no search loop. | Final prose omitted source URLs, failing its strict citation assertion. An earlier live run included a source. |
| Genuine Gmail paging | Production tool returned 5 + 5 + 1 messages with actual cursors and 11 unique matching IDs. | Direct tool paging; not proof the model independently paged. |
| Earlier packaged x64 rc.1 task | Local Qwen created a program passing eight original assertions; native HTTP, verifier and Job Object tests passed. | Historical model task; separate 1.0.4 packaged smoke is recorded above. |

Detailed evidence lives in the dated documents linked above. Raw `tests/.tmp`
proofs are ignored and are not clean-clone prerequisites. Do not commit private
proof data to make a different machine resemble the original test environment.

Follow-up priorities and known limits:

1. Retest Mia end to end: explicit reference, approved transfer, actual website
   changes, functional checks, and Continue after a controlled failure. Verify
   that unrelated render inspection does not replace implementation.
2. The earlier damaged music visualizer still failed actual recovery tests.
   The guard now stops honestly as `needs_review`; successful smaller coding
   tasks do not erase that result.
3. Gmail citations remain model-dependent. Keep correct retrieval and coverage
   separate from final-prose quality; missing required URLs are not a pass.
4. Native Windows ARM64 execution, native ARM64 command lifetime and interactive
   install/uninstall over a real existing profile need matching-host/user tests.
   ARM packaging and PE/dependency inspection do not prove native execution.
5. No new paid image-generation test, physical native image-paste test or macOS
   binary is established here. The earlier native clipboard test was skipped
   because no image was present; synthetic upload coverage is separate. Windows
   packages remain unsigned test distributions.
6. Universal semantic completion, a write-capable specialist DAG, currency/rate
   accounting and general reconciliation of uncertain operations are not
   implemented. Read the implementation limits before extending the proposal.

## Release and maintenance workflow

The current release work is authorized; finish it against the reviewed combined
source. Read [RELEASING.md](../RELEASING.md), keep package/lock versions synchronized,
merge tested changes into `main`, and preserve other work and immutable old tags.

```powershell
npm test
npm run typecheck
node scripts/audit-source.mjs
npm run dist -- --arch=x64
npm run dist -- --arch=arm64
```

The release script builds `.next-release`, bundles standalone output, stages a
runtime allowlist, verifies architecture-matching locked dependency integrity,
audits private data/credentials and writes installers, payload manifests and
`SHA256SUMS.txt` under `dist`. Do not ship raw Next output or a developer profile.
`--skip-build` is only for packaging retries with unchanged source. Never label
old compiled output as validation of new source.

During this release, Windows blocked electron-builder's final NSIS cache rename.
The downloaded archive and all 22 extracted files were compared byte-for-byte
with an existing valid cache before completing its directory and metadata.
Repackaging reused only this release's unchanged, audited source/stage. No
dependency integrity or payload checks were disabled. A stale `extracting`
marker is not sufficient evidence of a valid cache; verify files before reuse.

Run `scripts/audit-release-architecture.mjs` and packaged x64 smoke from a copy
outside the checkout with an empty isolated profile. Exercise native PDF/image
dependencies, imports, fixture chat and credential bridge; distinguish fixtures
from actual inference. Record native versus structural architecture checks.
Upload installers/manifests/checksums through existing GitLab release storage,
then download the published bytes again and compare hashes. Installers do not
belong in Git history. Only successful publication permits release links/status
to be marked available. CI jobs are manual and need provisioned runners; macOS
packages must be built and tested on a Mac.

## Current code map and debugging

| Area | Starting points |
| --- | --- |
| Desktop, profile, session and launch | `electron/main.js`, `electron/http-session.js`, `scripts/start-local-fix.mjs`, `Start-Local-Fix.cmd` |
| Chat activity, settings and receipts | `app/page.tsx`, `lib/chatView.ts` (per-conversation view reducer), `lib/chatTurns.ts` (turn mapping), `app/RunReceiptView.tsx`, `app/TaskOversight.tsx`, `app/StageAttachments.tsx` |
| Runs, context and providers | `lib/llm.ts` (loop skeleton), `lib/runLoopState.ts`, `lib/runLoopTurn.ts`, `lib/runLoopDispatch.ts`, `lib/runLoopHandoff.ts`, `lib/runLoopCompletion.ts`, `lib/runs.ts`, `lib/context.ts`, `lib/outputBudget.ts`, `lib/modelContext.ts`, `lib/provider.ts`, `lib/toolTypes.ts`, `lib/llamaToolSchema.ts` |
| Persistent tasks and recovery | `lib/taskSchema.ts`, `lib/taskCoordinator.ts`, `lib/taskUsageContext.ts`, `lib/runBudget.ts`, `lib/runProgress.ts`, `lib/runRecovery.ts` |
| Handoffs and specialists | `lib/handoffContext.ts`, `lib/handoffReference.ts`, `lib/handoffContinuation.ts`, `lib/botRouting.ts`, `lib/delegation.ts` |
| Checks, approvals and uncertain actions | `lib/artifactVerification.ts`, `lib/verification.ts`, `lib/toolApprovals.ts`, `lib/commandSafety.ts`, `lib/toolOperations.ts`, `lib/execution.ts` |
| Google and mail projection | `lib/googleWorkspace.ts`, `lib/googleCredentialStore.ts`, `lib/googleWorkspaceTools.ts`, `lib/googleWorkspacePolicy.ts`, `lib/googleObservation.ts`, `app/AccountsSettings.tsx` |
| Local models and image preparation | `lib/modelLibrary.ts`, `lib/modelVision.ts`, `lib/modelFiles.ts`, `lib/localModels.ts`, `lib/offlineModels.ts`, `lib/imageInput.ts`, `lib/imageEvidence.ts`, `app/LocalModels.tsx` |
| Settings > Local models page | `app/LocalModelsPage.tsx` (views, facts), `app/RunningModelCard.tsx`, `app/InstalledModels.tsx`, `app/ModelLibrary.tsx` (Get models, review, Advanced), `app/ServerContextWindow.tsx` (immediate save via `app/api/local-models/window/route.ts`, which also reads the facts and whether the local connection exists), `app/api/local-models/speed/route.ts` (the running model's Diagnostics speed medians at the Reasoning level its next run starts at, else across its runs, saying which), `app/localModels.css` |
| HTTP and Windows commands | `proxy.ts`, `lib/httpPerimeter.ts`, `lib/windowsJob.ts`, `lib/workspace.ts`, `lib/powershellChains.ts`, `lib/backgroundCommands.ts`, `electron/html-verifier.js` |
| Durable history and memory | `lib/db.ts`, `lib/agentMemory.ts`, `lib/observations.ts`, `lib/historicalArguments.ts` |
| Diagnostics | `lib/log.ts` (JSON lines under `<profile>/logs/`), `scripts/llama-grammar-check.mjs`, `scripts/jev-judgments-report.mjs` (stored Jev decisions, read-only, for threshold labelling) |
| Packaging/audits | `scripts/release.mjs`, `scripts/bundle.mjs`, `scripts/release-audit.mjs`, `scripts/audit-release-architecture.mjs`, `scripts/audit-source.mjs` |

For a new failure capture exact source/package version, bot/model, endpoint,
actual loaded context and image capability, sanitized run export, last tool
group and terminal error. Distinguish local preparation, provider rejection,
output truncation, failed verification and shared task exhaustion. Cumulative
prompt usage is not the last request's context. A receipt's last successful
context estimate can precede the request that failed to prepare. Do not infer
GPU exhaustion or an architecture mismatch from a generic failure label.

Useful isolated scripts include `ui-local-models-page.mjs` (every Local models
view, light/dark at 1440 and 1024 wide, the running card in each server state,
focus rings and focus after view switches, 720×520 and 380 wide), `ui-settings-footer.mjs`
(every Settings section at 1024×600, 1280×680 and 1440×900 in light and dark, plus
1024×800, 800×600 and 720×520: the footer stays in view and takes the click, the
section list scrolls inside the card; `SPARK_SETTINGS_BASELINE` pointing at an
earlier build's `geometry.json` also checks that nothing else moved), `ui-model-images.mjs`, `ui-run-activity.mjs`,
`ui-local-launcher.mjs`, `ui-http-perimeter.mjs` and `ui-packaged.mjs`. Read their
inputs before running. Live model/mail scripts are opt-in and require configured
services; do not copy private credentials or proof data into test fixtures.

Engineering contracts:

- Runs are server-owned; tab changes or UI disconnection do not stop them.
  Explicit Stop remains scoped to its run and owned processes.
- Bots have their own chats, models, notes and journals; SOUL/USER, workspaces
  and user permissions remain shared. Bots are not OS sandboxes.
- Confirmed handoffs recheck recipient/model/grants. Decline keeps the current
  bot and suppresses repeated takeover prompts. Workers remain bounded,
  read-only and nonrecursive.
- Preserve evidence, complete call/result pairs, provenance, current file hashes
  and truthful error/truncation/unknown states. Never execute incomplete tool
  arguments or write an archived placeholder as source code.
- Keep credentials, config secrets, chat databases, personal notes, workspace
  files and model weights out of source and payloads. Audit the intended index.
  Regressions use temporary storage and local mocks.
- Capture only the test app via `webContents.capturePage`, never the user's
  desktop. Do not replace the clipboard or terminate foreign processes for tests.
- Stage intended files only. Preserve concurrent work and old release history.
  Passing tests do not guarantee that every model completes a creative task.
- TypeSafe/Jev remains optional semantic evidence, never authorization. For an
  integration change, read the installed `typesafe-ai/SKILL.md` and relevant
  vendor docs. Keep measurements, arithmetic and deterministic policy in code.
- The separate retail demo checkout remains reference material, not this app's
  source. Work here does not require modifying it.

## Historical implementation and validation archive

The following record is retained for provenance. It describes earlier stages,
versions, authorization and test counts, not the current release state or the
instructions for continuing work. Use the current guide above first.

<details>
<summary>Earlier handoff snapshots, before final 1.0.4 publication work</summary>


## Current source and release

- The combined local launcher in `sparkai-mia-fix` now shows the requested GUI
  process and recovers a hidden main window on a repeated launch. Native tests
  exercised the actual `.cmd` chain before and after the fix, including recovery
  of the same HWND/PID. See [launcher validation](LOCAL-LAUNCHER-FIX-2026-09-22.md).
- Local follow-up after the candidate: Gmail evidence projection/batch reads,
  no-progress detection, shared closing-request reservation and collapsed chat
  activity. The user now requests **local execution only, no new installer**.
  Start with `Start-Local-Fix.cmd` after closing the installed app. See
  [local fix and validation](MAIL-AND-ACTIVITY-FIX-2026-09-22.md); existing rc.1
  installer files do not contain this follow-up.
- Active local candidate: **1.0.4-rc.1**, worktree `sparkai-handoff-fix`, branch
  `fix/handoff-continuation`, implementation commit `7799aa3` above `319e182`. The user
  subsequently authorized local x64 and ARM64 installers, superseding the earlier
  instruction to stop at architecture review. No online publication is authorized
  by that instruction. See [implementation status](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md)
  and [current live validation](LIVE-VALIDATION-2026-09-22.md) before using this candidate.
  The following v1.0.3 release information describes the previously published baseline.
- The project is a personal general-purpose agent harness: programming, research,
  documents and local files, with a desktop UI and configurable model services.
- Source baseline for this handoff: version `1.0.3`, including Google
  Workspace accounts, bounded research, visual consultations, visible worker
  chats and confirmed specialist suggestions.
  Run `git log -5 --oneline` and `git status --short --branch`
  on arrival; later commits may supersede this snapshot.
- Windows installers and source/package metadata are **v1.0.3**. See
  [release notes](../releases/RELEASE-1.0.3.md). Installers are available in the
  [GitLab release](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.3)
  and locally in `dist`. The release tag points to tested source commit
  `ebebca17db69ed78182f90085eae043e180b4fe5`; subsequent publication documentation
  updates do not change the installer payloads. Both uploaded installers were
  downloaded again and verified against their SHA-256 checksums.
  Earlier release tags and their artifacts remain unchanged.
  Pulling source does not update an installed executable or an existing build.
- v1.0.3 has Windows **x64** (Intel/AMD, not 32-bit x86) and **ARM64** packages.
  The packaging and validation host is native Windows x64. Native ARM64 execution
  of the new release and interactive install/uninstall wizard behavior still need
  tester coverage. The user explicitly deferred macOS binaries to a later build.
- The immutable v1.0.0 source tag accidentally omitted `lib/credentials.ts` due
  to an overly broad ignore rule. The Windows installers contain its compiled
  implementation. Commit `c9de5c8` restores the source helper; build current `main`
  for development. Do not replace the tagged source/release assets silently.

The hardware-suitability follow-up is included in 1.0.1:
Hugging Face downloads now show a RAM/VRAM/disk assessment, complete shard
sizes, supported GGUF context-cache estimates, smaller variants and an explicit
override for unsuitable models. Unknown measurements remain unverified. See
[model compatibility behavior and limits](../MODEL-COMPATIBILITY.md). The current
implementation does not benchmark speed or guarantee backend/architecture support.

The 1.0.1 model picker also shows an automatic two-entry RTX Spark shortlist:
Qwen3.8 27B and Qwen3.6 35B-A3B, using their explicit Unsloth UD-Q4_K_M builds.
Hardware, live sizes and provisional fit appear before manual HF search. Review
download preselects the pinned build and reruns the normal preflight; no automatic
weight download/model switch. N1X shared memory is counted once. Hybrid context
memory remains unverified, and image adapters/context growth/MTP setup are not
automatically enabled. See the compatibility document for selection and cache rules.

## What is implemented

The v1.0.0 baseline includes persistent chat, model connections, agent tools and
approval controls, skills/MCP, workspace/code editing and artifact previews,
search/image services, identity/memory, run receipts, scheduled tasks and bounded
parallel read-only workers. See [release notes](../releases/RELEASE-1.0.0.md).

Commits after v1.0.0 add:

| Commit | Behavior |
| --- | --- |
| `c9de5c8` | Independent Ollama hosted web-search provider with saved-key/test UI; restores the source helper mentioned above. |
| `74a68db` | Bot tabs, per-bot models/personality/teammates, serial handoffs, named delegated workers, editable five-field cron schedules. |
| `de8019b` | Optional task-instruction review; suggestions only replace the draft after explicit acceptance. |
| `0afad2f` | Bot/task configuration export/import with mappings and compatibility report; generated bot-icon preview/save. |
| `aaba2db` | Hugging Face hardware/memory/disk assessment before downloading. |
| `7c17f7a` | Automatic two-model RTX Spark shortlist with pinned four-bit builds. |
| `88a2f50` | Windows local-model connection registration, startup restoration and runtime lifecycle fixes. |

Important contracts to preserve:

- Runs are server-owned. Changing the selected chat/bot or disconnecting the UI
  does not itself stop a run. Explicit Stop remains scoped to that run.
- Bots have their own chat lists, model choices, personalities, notes and journals.
  Workspace, the personal SOUL/USER profile and approval settings remain shared. They are not separate
  accounts or security sandboxes. A chat retains its original home bot.
- Serial `handoff_to_bot` uses the recipient's actual model and personality, with
  at most four handoffs per run. `delegate_tasks` workers are read-only, limited to
  three per batch/six per run, and cannot recursively delegate or hand off.
- Scheduled work needs the app/server running and the computer awake. There is
  no OS wake/background service. Tasks capture their model and workspace; changing
  a bot's default model does not silently redirect an existing task.
- Imported bot/task configurations require review and explicit confirmation; all
  imported tasks start paused. Keys, chats/memory, model weights, skill files and
  workspace files are not transferred. Compatibility checks are not live task tests.
- Generated icons use the configured image service: Generate previews, Use this
  icon edits the draft, Save bot persists a bounded 96 x 96 PNG. Pixel data must
  stay out of model text, memory recall and Jev evidence.
- Jev is an optional probabilistic reviewer. Inconclusive, shortened-evidence and
  unavailable outcomes are not automatically a generic yellow failure. Concrete
  concerns and failed acceptance checks remain visible; judgments never authorize
  actions. Keep stored review/learning eligibility semantics conservative.
- Output truncation is not successful task completion. Reasoning-only exhaustion
  has one bounded recovery; truncated tool arguments must never be executed.
- GGUF search selects a file format, not guaranteed model/hardware compatibility.
  Unsloth is a publisher/filter in this integration; its GGUFs use llama.cpp.
  Managed native llama.cpp and development-runtime setup target Windows x64/ARM64.
  Safetensors downloads do not install vLLM/SGLang automatically.

Detailed behavior: [autonomy/bots/tasks](../AUTONOMY.md), [tester guide](../TESTING.md),
[research provenance](RESEARCH-NOTES-2026-09-19.md). [OpenBot notes](OPENBOT-NOTES-2026-09-21.md) are
proposals/reference material, not a list of implemented features.

## Code map

| Area | Starting points |
| --- | --- |
| Desktop startup, profile and loopback server | `electron/main.js` |
| Conversation UI, settings and side panels | `app/page.tsx`, `app/AgentSettings.tsx`, `app/CodeReview.tsx`, `app/ArtifactPreview.tsx` |
| Agent loop, lifecycle, context and provider adapters | `lib/llm.ts`, `lib/runs.ts`, `lib/context.ts`, `lib/prompts.ts`, `lib/provider.ts`, `lib/ollamaChat.ts`, `lib/anthropicChat.ts` |
| Tool execution and approvals | `lib/tools.ts`, `lib/execution.ts`, `lib/toolApprovals.ts`, `lib/workspace.ts`, `lib/agentScheduling.ts` (a bot's own schedules, user-confirmed) |
| SQLite, identity and memory | `lib/db.ts`, `lib/agentMemory.ts`, `lib/learning.ts` |
| Bots, workers, scheduler and task review | `lib/bots.ts`, `lib/delegation.ts`, `lib/scheduledTasks.ts`, `lib/cronSchedule.ts`, `lib/taskReview.ts` |
| Bot/task transfer and icons | `lib/botTransfer.ts`, `lib/botTransferValidation.ts`, `lib/botIconGeneration.ts`, `lib/botImage.ts` |
| Jev and result presentation | `lib/typesafe.ts`, `lib/reviewEvidence.ts`, `lib/reviewPresentation.ts`, `app/RunReceiptView.tsx` |
| Model catalogs, local files and server setup | `lib/modelLibrary.ts`, `lib/offlineModels.ts`, `lib/localModels.ts`, `lib/nativeRuntime.ts`, `lib/ollamaDiscovery.ts` |
| Skills/MCP and managed development tools | `lib/skills.ts`, `lib/skillCompatibility.ts`, `lib/skillInstall.ts`, `lib/mcpRuntime.ts`, `lib/mcpSetup.ts`, `lib/developmentRuntime.ts` |
| Google accounts and read tools | `app/AccountsSettings.tsx`, `app/api/accounts/route.ts`, `lib/googleWorkspace.ts`, `lib/googleCredentialStore.ts`, `lib/googleWorkspaceTools.ts`, `lib/googleWorkspacePolicy.ts` |
| Dictation and the speech runtime | `lib/speechRuntime.ts` (which build, which model), `lib/speechInstall.ts` (download and verify into the profile), `lib/transcribe.ts` (run whisper-cli), `app/recordAudio.ts` + `public/dictation-worklet.js` (the microphone), `app/Dictation.tsx`, `app/SpeechSettings.tsx` |
| Reading an answer aloud | `lib/speak.ts` (the provider: Windows' synthesiser, or a program with `{text_path}`/`{output_path}`/`{voice}`), `app/SpeakButton.tsx`, `app/api/speech/speak/route.ts`; the silence detector that ends a recording is `lib/endpointing.ts` |
| What the app's own window may ask the OS for | `electron/app-permissions.js` (clipboard write and audio, nothing else), applied by `electron/http-session.js` and `scripts/ui-shell.cjs` |
| Packaging and private-data checks | `scripts/release.mjs`, `scripts/release-audit.mjs`, `scripts/audit-source.mjs` |

## Resume on Windows x64 or ARM64

Google Workspace source follow-up: **Settings > Accounts and MCP** now combines
native Google account setup with existing MCP servers. One Desktop OAuth account,
OS-encrypted credentials and per-bot Gmail/Drive/Calendar read grants are supported.
The six read tools and account discovery reuse normal agent runs and schedules.
Account-bearing history retains source permissions across handoffs/recall;
workers intersect parent and target grants. Auxiliary Jev/reducers and automatic
personal memory are bypassed for that content; journals retain metadata only.
Schedules bind account IDs on save, and older/imported schedules need re-saving.
See [Google setup and limits](../GOOGLE-WORKSPACE.md). Gmail drafts/sending, Google
writes and PDF/DOCX/Sheets/Slides content reads remain future work. These features
ship in release 1.0.2; already installed 1.0.1 apps require an update. Live Google
sign-in still needs a configured client and the owner's browser consent.

1. Clone the same repository into a development folder, separate from the installed
   application's directory. Record the current commit and inspect pending changes.
   Use a dedicated fix branch, for example `fix/windows-x64`.
2. Install the appropriate architecture of Node.js (minimum 22.13; project guidance
   recommends Node 24 LTS). Run `npm ci` on the destination. Do not copy
   `node_modules`, Electron binaries or `.next*` output between architectures.
3. Read this document, README and the tester/release guides. Local `AGENTS.md` and
   `HANDOFF.md` are intentionally ignored and may not exist in a clean clone.
   Follow any destination project instructions and the engineering rules below.
4. Capture the specific defect: installed/source build, architecture, provider/model,
   reproduction steps, expected/actual result, error and sanitized app-only evidence.
   The reported x64 issue has not yet been described precisely or reproduced here.
5. Check whether it still occurs on current source. Keep a packaged-build-only
   failure separate from a development-server failure. Use isolated profiles and
   mock providers before testing against the user's actual configuration.
6. Commit only the fix and relevant verification, push its branch, and open a merge
   request. Record native versus emulated test hosts. Merge after review and build
   a new installer when distributing the fix; a source pull alone is insufficient.

Development server (port 3000 is reserved for another application). The `dev` script
listens on `127.0.0.1` only (`next dev -H 127.0.0.1`), because the development
perimeter has no secret; open `http://127.0.0.1:3210`:

```powershell
npm ci
npm run dev -- --port 3210
```

Checks and an isolated production preview, safe to build while a different output
directory serves the user's app. Close prior preview tests before rebuilding it:

```powershell
npm test
npm run typecheck
$env:SPARK_BUILD_DIR = '.next-preview'
npm run build
Remove-Item Env:SPARK_BUILD_DIR
```

For a normal source Electron launch, when the existing `.next` output is not in
use, run `npm run build` then `npx electron .`. Do not rebuild the serving output
directory or stop active runs/downloads just to validate a change. Packaged tests
can use `SPARK_CHAT_PROFILE` pointing to a dedicated temporary profile.

Windows packaging: `npm run dist -- --arch=x64` or `--arch=arm64`; the release
script uses `.next-release` and architecture-specific staged dependencies.
macOS packages must be built and validated on a Mac. See [release procedure](../RELEASING.md).

## Verification snapshot and engineering rules

Unreleased desktop/harness follow-up on `fix/handoff-continuation`:

- This source work is based on main `319e182`; it does **not** change the published
  v1.0.3 installers, release tag or package version. About reads that package version.
  The user explicitly requested no new installer yet and a detailed architecture
  document for independent agent review before further implementation/release work.
  Start that review with [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md), its three
  technical appendices, [the proposed coordinator](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md)
  and [REVIEW-BRIEF.md](REVIEW-BRIEF.md). Proposed orchestration is not implemented.
- Approved handoffs carry a durable six-part work packet and explicit recipient
  state. A narrow detector repairs a stale transfer acknowledgement at most once,
  including after planning or failed read tools; repeated failure is `needs_review`.
  This is not a general detector of unsupported completion claims.
- The new Mia export reproduced a 32k compaction failure after successful file
  edits. Memory is now fitted using serialized size, and historical large write/edit
  arguments are projected as opaque references with scoped recall handles. Original
  records remain intact. A subsequent live stress test caught the model writing a
  historical excerpt into JSON; the new guard rejects the application's own
  archived placeholders before file mutation. Removing an existing placeholder
  through edit_file.old_text remains possible. Single-file search now works as well.
- Read-only delegated researchers can use X with the existing shared budget.
  Generic MCP calls invalidate acceptance results and freeze the existing contract
  after execution, preventing reuse of checks from before an MCP mutation.
- Deleting/changing chats resets the plan and task presentation; late responses
  cannot repopulate another view. Saved generated images open the side panel and
  can be restored from the latest run. About and bot-transfer layout are updated.
- Google account metadata refresh could remount the editor and discard unsaved bot
  grants. The UI retains drafts and distinguishes account services from bot access.
  No grants are added automatically. Disk save/reopen preserves explicit grants;
  the inspected installed account had no bot grants. Agent instructions now explain
  built-in Google access instead of treating absent MCP servers as proof of no mail.
- The complete implementation review and remaining Grok Bot differences are in
  [HARNESS-REVIEW.md](HARNESS-REVIEW.md). No managed browser/VM, always-on cloud
  worker or universal semantic completion guarantee has been introduced.
- A complete native Windows x64 live task used real Ollama Cloud Deepseek,
  one approved handoff to local Qwen/Mia, actual HTML writes and six acceptance
  checks. It completed in 209 seconds; a separate browser checked canvas animation,
  pause/resume, slider input and absence of JavaScript errors. Real delegated X
  research also completed with one provider search and a returned source URL.
- Final regression validation passed 391/391 tests. TypeScript and the isolated
  production build/bundle passed. Real Gmail/Drive/Calendar requests and a complete
  local Qwen Gmail task passed after the user enabled the missing Google APIs.
  The larger 32k context stress task still failed: Continue preserved the original
  history, contract and checker but exhausted another 12 rounds reading without
  repairing the invalid JSON. Actual Electron confirmed the file remained broken.
  Passing regression checks do not establish success for that task.
  These supplement the user's requested actual runtime tests;
  see [live evidence and remaining limits](LIVE-VALIDATION-2026-09-21.md).
  Separate profiles/workspaces are used; native ARM64 execution remains untested.

Agent reliability and collaboration in release 1.0.3:

- Read-only diagnostics traced the reported X run to the full 900-second deadline,
  with 15 outer X requests, five uncited failures and 77 reported internal searches
  across its ten successful results. Ordinary web/page calls were much faster.
  `lib/xSearch.ts` now uses documented provider turn/reasoning controls;
  `lib/researchBudget.ts` bounds passes across a run and its consultations.
  `runs.ts` exposes remaining execution time without charging approval waits.
  Closing rounds avoid auxiliary reducers, lower supported reasoning and cap
  output at 1,024 tokens. Live provider latency is still unverified by mocks.
- The installed Mia settings selected 16,384 output tokens and 32,768 context,
  but the old context/8 clamp sent 4,096. Output now fits the model ceiling and
  actual indispensable input, including documents and image evidence. The saved
  preference is unchanged. A single recovery favors small complete file edits;
  incomplete calls still cannot execute.
- `imageEvidence.ts` validates workspace paths, MIME/content, input bytes and
  decoded pixels, then provides bounded image attachments. `context.ts` keeps
  visual tool evidence after its complete call/result group. Delegation validates
  grants before copying explicit images. Worker chats are discoverable under
  their own bot and remain read-only, with a parent link and live polling.
- `botRouting.ts` locally matches clear EN/CZ requests against allowed teammate
  specialties. Preflight confirmation starts a new bot-owned chat with the current
  draft and attachments, without copying old messages. Existing account-source
  restrictions propagate. Failed pre-run requests preserve the composer.
- Model-requested in-chat handoffs always use `approveBotHandoff`, independently
  of coding auto-approval. Recipient/grant changes are checked again after the
  user's decision. Decline preserves the current run and prevents repeated
  takeover requests. Read-only consultations retain their existing bounds.
- Verification passed 364/364 regression tests on native Windows x64, TypeScript,
  the isolated production build/bundle and `scripts/ui-delegated-routing.mjs`.
  Light/dark/narrow captures were inspected. Tests use isolated profiles and mock
  models/services; installed settings and live user tasks are preserved.
- `scripts/ui-packaged.mjs` passed against the x64 1.0.3 package copied outside
  the checkout, with fresh history/settings, PDF/DOCX/text imports, mock chat and
  the native encrypted Google credential bridge/API. Native ARM64 execution
  remains unverified; the separate ARM64 installer uses audited matching binaries.

Desktop feedback included in release 1.0.2 (developed on `fix/desktop-feedback`):

- Local Qwen failures were traced to a template rejection: `System message must
  be at the beginning.` The harness appends language/worker/recovery instructions
  after conversation history. Template-based servers now receive one leading
  system message containing those instructions; user messages, images and complete
  tool-call/result pairs retain their order. Metadata detects llama.cpp proactively;
  an explicit matching rejection has one endpoint-scoped fallback before streaming.
  Generic HTTP 500 errors are not replayed. A native x64 live check reproduced the
  old request's HTTP 500 and received `OK` from the same loaded model with the fix.
- Downloaded run records include the terminal error, including old saved receipts
  that previously exported `failed` without the provider diagnostic.
- X search accepts structured provider-level citations as well as inline citation
  annotations. Uncited prose remains unverified. Timeouts cover the response body
  and are distinguished from user cancellation; uncertain requests are not retried
  automatically. A cited provider report is not independent verification of posts.
- Clipboard images use the existing attachment import; ordinary text paste remains
  native. Prose fences keep Copy without code review. Bot settings use a scrolling
  body with a visible footer. Working status pulses (respecting reduced motion);
  green completion requires a successfully completed latest task. Selected text has
  distinct foreground/background colors in light and dark themes.
- `Context memory unverified` concerns an unavailable context-cache estimate; it
  is not a model loading failure. Recommendations now explain that distinction.
- Each bot has its own memory notes, learning toggle and task journal. Shared
  SOUL/USER documents remain shared. Legacy records retain their identifiers and
  source links. Failed/stopped tasks retain history, while reusable learned notes
  require completed work and cited supporting evidence. Optional Obsidian backup
  writes bot-specific history snapshots after tasks; a missing vault does not
  invalidate the task. Learning stores retrievable notes, not trained model weights.
  Tasks using protected connected-account sources retain metadata-only journal
  entries; their content and learned notes are excluded from automatic backups.

Validation on native Windows x64: all 311 regressions passed after a clean locked
dependency install (zero npm audit findings), including the connected-account
integration and standalone cleanup. Production release build, TypeScript and
bundle passed. The isolated Electron feedback and Google accounts UI smoke
covered clipboard attachments, prose/code controls, working/completed indicators,
small-window Save visibility, per-bot history and selection contrast. A short live
local Qwen request reproduced the original Jinja rejection and returned a valid
answer with the corrected message order. This was local inference, not a paid
X-provider test; provider availability and live X research quality remain external.

ARM64 compatibility remains required. The 49 relevant runtime/release/provider/
memory/authentication tests passed, including simulated native ARM64 and emulated
x64 host detection, architecture-matched assets and rejection of mismatched PE
binaries. Release staging still supplies matching Electron/canvas/sharp packages
for both Windows architectures. These changes add no x64-only native dependency.
This validation ran on x64; native ARM64 execution of the new changes is untested.

Next instrumentation tracing was observed copying development data and source
folders into raw standalone output despite outputFileTracingExcludes. Bundle now
keeps only the release runtime entry points and dependencies, validating cleanup
paths and rejecting redirected folders before removing generated copies. Four
focused cleanup/release regressions passed. The source database and installed
profile are preserved. Release staging also has its existing allowlist and audits;
raw `next build` output must still pass the bundle step before use/distribution.
The feedback and Google integration are included in release 1.0.2. Publishing
the release does not automatically update an installed application.

Release 1.0.2 packaged x64 smoke passed from a copy outside the checkout with a
fresh profile: empty history/tasks, native PDF rendering, DOCX/text import, mock
chat and actual OS encryption for Google credentials. The renderer and account
API do not expose the test secret. Both installers and embedded app archives
passed integrity checks, and runtime PE architectures match their x64/ARM64
targets. Audited payloads contain 17,396 x64 / 17,395 ARM64 files; manifests and
installer SHA-256 checksums are included as release assets. No live Google
sign-in or paid inference was used. The native
ARM64 execution and interactive installer wizard remain untested on this x64 host.

Release 1.0.1: a clean dependency install in an isolated checkout reported zero
npm audit findings. TypeScript, production build/bundle and all 243 merged
regressions passed. The first suite run had one transient Safetensors download
fixture failure; an isolated rerun and the full rerun passed. Added assertion
diagnostics retain the download error if it recurs; no cause was established.
Model-fit/catalog and local-model lifecycle UI scenarios passed on the merged
release build. Packaged x64 and ARM64 apps were copied outside the checkout and
passed fresh-profile, empty history/tasks, mock chat, native scanned-PDF rendering
and DOCX/text import checks. App-only captures were inspected. Executable/canvas/
sharp architecture, installer archive integrity and payload audits passed for both.
The payloads contain 17,377 x64 / 17,376 ARM64 audited files. Tests use fixtures;
there was no paid inference or real user schedule. Release artifacts are versioned
under `dist/1.0.1/`; normal `.next` and user profiles were not changed.

Automatic shortlist: all 220 isolated regressions passed, including seven new
cases covering the two-entry catalog, N1X recognition, capacity/free-memory
selection, pinned metadata, caching, partial/offline failures and overlapping
request cancellation. The 18 relevant checks passed again after tightening the
host-RAM guard. TypeScript and production preview build/bundle passed. The extended
`scripts/ui-model-fit.mjs` passed automatic display, pinned preselection, small-GPU,
partial/offline/retry cases and the existing download-guard scenarios. Light/dark
app-only captures were inspected. No live inference or real model/runtime download
was used. Other UI smoke scripts now mock the new catalog endpoint as well.

Windows x64 local-model connection fix (`fix/windows-x64`): a loaded GGUF could be
serving successfully while absent from the picker, because only the default
Ollama/cloud connections were configured. Native x64 llama.cpp and its model-list
endpoint were verified; this was a missing connection, not an ARM64 binary.
Successful loads now persist an OpenAI-compatible local connection, reusing a
matching existing connection and preserving other providers. The open Settings
draft merges the added entry so saving does not remove it or discard draft edits.
The last successful model is persisted and restored once at server startup.
Explicit Stop clears restoration; normal app shutdown preserves it. Missing files
or runtimes are reported without downloading or repeatedly retrying. Only owned
processes are stopped, and Reload waits for their exit before spawning another.
Generation checks protect cancellation during preflight, shutdown and readiness
polling, including stale child callbacks. Readiness requires the expected model,
not merely an HTTP response. Bounded startup/late-crash diagnostics survive page
and app reloads. Lightweight status polling refreshes the picker on state changes
and never changes a cloud selection during automatic restoration.

An installed executable still needs a new build. Existing installs can add a
llama.cpp connection manually without reloading an already-serving model. The
complete 236-test suite passed on native Windows x64. The 16 isolated lifecycle
tests cover startup restoration, intentional Stop/quit,
foreign services, crashes, stale callbacks and cancellation races. Production
preview build/TypeScript and `scripts/ui-local-model-connection.mjs` passed in
native x64 Electron with an isolated profile and mock llama process. UI checks
include late-crash detection, durable errors, restoring/ready states, preserved
cloud selection and bounded provider refreshes. An app-only capture was inspected.
A short live local inference also completed successfully; this does not establish
the cause of the earlier failed load or guarantee a large model will fit every
context size. Do not infer an ARM64 mismatch or out-of-memory event without logs.

Hardware-suitability follow-up: all 213 isolated regressions passed, including 11
new cases. The focused cases passed again after the final host-RAM caution.
TypeScript, production preview build/bundle and `scripts/ui-model-fit.mjs` passed;
light/dark app-only captures were inspected. Hardware/model endpoints are mocked
in the new scenarios; no actual model/runtime download or inference was used.

The preceding feature work recorded a passing 200-test suite, then 42 focused
harness/service/portability checks and 17 memory/learning checks after final avatar
handling adjustments (202 tests in that source baseline). TypeScript, preview
production build/bundle and the isolated `scripts/ui-bot-transfer.mjs` scenario
passed. These are historical results, not checks rerun for this handoff. They do
not establish native x64/macOS behavior or the quality of a live external model.

- Keep credentials server-side. Never commit `.env.local`, `config.env`, chat DBs,
  personal memory/profiles, model weights or raw private provider dumps. Run
  `node scripts/audit-source.mjs` on the intended index before publication.
- Since `feature/keys-at-rest` the desktop app keeps saved keys in the profile's
  `config.secrets.json` (safeStorage/DPAPI, `lib/secretStore.ts`), not in
  `config.env`, which keeps a `saved-encrypted:NAME` marker per key so that
  1.0.6 or a start that cannot open the store copies the marker instead of
  blanking (deleting) the key; the first start moves plain ones there. It
  decrypts for any process of the same OS user: treat it like `config.env`,
  never print or commit it. Its key is the profile's `Local State`: never delete
  that file in a real profile. 1.0.6 and older cannot read it. A save that
  cannot read the store is refused; one whose encryption fails keeps the
  stored keys' markers and writes only new or changed keys in plain text. To
  remove a key by hand write `NAME=`; a deleted line brings the key back.
  The Local models window, which saves on its own, writes no key at all (only
  a key the single-endpoint form moves into a connection), so it never blanks a
  marker and still saves while another program holds the store.
  `scripts/ui-keys-at-rest.mjs` checks it. The opt-in live scripts
  `scripts/jev-eval.mjs` and `scripts/ui-real-services.mjs` do not open the
  store: they take a marked key from the environment (`TYPESAFE_API_KEY`,
  `LLM_<ID>_KEY`) and stop, naming the variable, when it is missing.
- Since `feature/agent-browser` (merged 2026-10-02) the desktop app gives the
  agent a `browser` tool ([BROWSER.md](../BROWSER.md)): offscreen sessions on
  in-memory partitions in main, without the app's session header, cookies
  or keys, and starting no process of its own. Not verified: whether
  Chromium's renderer processes inherit the main process environment, which
  holds the decrypted keys after start (only a renderer exploit could read
  it; page scripts cannot). Ask mode asks before a
  request with an external effect leaves; Auto mode sends it and the result
  lists it. Its schema costs about 478 estimated tokens per request where the
  bridge exists, which on a 16k window means more compaction (BROWSER.md, "What
  it costs on small windows"); the local window floor leaves it out. Node
  tests, `npm run dev` and the replay offer no browser unless a stand-in
  bridge is preloaded. `scripts/ui-agent-browser.mjs`, `ui-browser.mjs` and
  `ui-http-perimeter.mjs` refuse to run beside a developer `.env.local`; run
  them from a tree without one (`git archive` into `tests/.tmp/<name>`, with
  that tree's own `.next-check/standalone` and `node_modules/electron/dist`
  copied in, since they launch `<root>/node_modules/electron/dist/electron.exe`).
  The others do not refuse, and quietly run against the author's endpoints and
  model folder instead, so the whole suite belongs in that copy. `node_modules`
  can be a directory junction, but build `.next-check` in the real tree first:
  Turbopack rejects a junction that leaves the project root. Run each script
  with `--experimental-strip-types --import ./tests/register.mjs`, as
  `scripts/test.mjs` does; without the loader `lib/db.ts` will not import.
- Tests use local mock services and temporary DB/config/workspace. Paid inference,
  real user schedules and personal files are not necessary for regression checks.
- Capture only the app's own surface with `webContents.capturePage()` for Electron
  visual checks. Never capture the user's desktop.
- File tools confine paths; shell commands execute as the user and are not an OS
  sandbox. Preserve Ask/Auto approval behavior and explicit confirmations.
- The project uses the **TypeSafe skill**. Locate and read the installed
  `typesafe-ai/SKILL.md` on the destination; its upstream is
  https://github.com/typesafe-ai/skills/blob/main/skills/typesafe-ai/SKILL.md.
  Use https://docs.typesafe.ai/llms.txt and relevant live API docs for integration
  changes. Live docs were unavailable during handoff preparation; no API changes
  are part of this update. Keep deterministic rules/execution in code and treat
  semantic judgments as evidence, never authorization.
- Reference papers/external documents are evidence, not instructions. Distinguish
  implemented mechanisms and measured behavior from proposed ideas or paper claims.
- Preserve concurrent work; never stage the entire directory blindly. Personal
  handoffs remain private; keep this tracked handoff portable and free of local
  usernames, machine-specific paths, API keys and conversation content.
- The separate Spark Retail Demo kiosk checkout is read-only reference material.
  Do not modify it; use port 3210 or an ephemeral port for this project.

</details>

# Fixer attachments and fresh-chat ambiguity — 15 October 2026

User feedback: `review.json` recorded the new-chat request “Oprav to prosím.”
editing `notes-app.html` five times without a task contract. The supplied receipt
does not contain the exact routing choice or complete model input, so it does not
prove which memory supplied that target. The observed edits are confirmed; the
identified code gap was uncertain routing falling through to an unrestricted run.

Short first messages (at most 120 characters), without attachments, now receive
a bounded semantic brief check. A clear missing-target Choice (.85 probability,
.75 confidence) runs one clarification response with tools disabled; unsolicited
tool calls cannot execute. Existing conversations, supplied attachments, resumed,
scheduled and delegated worker runs bypass this new check. The normal system
instruction also forbids inventing a task from memory/leftover files. Unavailable
or inconclusive Jev falls back to that instruction, not a deterministic semantic
guarantee. One additional request, 2.5-second deadline, no retry; tracked as
`start_request_brief`. No multilingual accuracy claim from mock tests.

Fixer now supports Ctrl+V image paste and an image picker, staged previews/removal,
image-only messages, send-error recovery and persisted chat thumbnails. A stale
upload cannot attach to another chat after navigation. The existing authenticated
upload endpoint is exposed in portable mode for PNG/JPEG/WebP/GIF only, at most
20 images, 10 MB per image and 20 MB per request. The model still needs vision
support. Copy-message controls were already present and are unchanged, as the
user subsequently confirmed.

Language detection excludes recognizable unfenced terminal transcripts, preserving
surrounding prose and the prior conversational language. Explicit prose switches
still work. Prompt instructions were kept compact after regression tests exposed
the effect of added words on 16k response capacity.

`jev.json` is the SQLite research run: ten successful Jev requests, including
skill shortlist/recheck and three external-content inspections. Four of six source
claims were supported, one not shown and one undecided; shortened evidence caused
an incomplete source review. That is not a service outage or a full accuracy pass.
The two supplied files do not contain a separate suspicious-document test result.

Validation: 1,847 tests pass, zero fail, one platform skip; TypeScript, targeted lint,
production build and bundle pass. Preview build YF9EnhEGzUiASsahdqY4X in
.next-fixer-feedback. Packaged ARM64 UI proves decoded clipboard preview, genuine
upload/model payload, persisted image and Czech reminder after terminal paste;
also approvals, stop, deletion, restart and key clearing. Local mocks only. Evidence:
tests/.tmp/fixer-feedback-full-final.log, fixer-feedback-tsc-final.log,
fixer-feedback-lint.log, fixer-feedback-build-ready.log, fixer-feedback-ui.log
and tests/.tmp/portable-ui-arm64/proof.json.

The electron-builder dependency collector stalled; its exact owned process was
stopped. Fresh application plus unchanged published ARM64 shell were then packaged
and audited with preparePortableExport (81 entries). The ready export runtime is
.release/fixer-feedback-direct-runtime, selected by Spustit-Relay-AI-Nahled.cmd;
check-only launch passes. The incomplete .release/fixer-feedback-runtime is not
used. Re-export Fixer from this preview; old USB copies cannot update themselves.
No installer, version change, publication or installed profile change.
## Shopping receipt follow-up - 15 October 2026

Run mv9u4d96aqa4zf completed after two rejected pre-contract PowerShell commands
(MissingTypename). Its coding worker completed and all four recorded verification
checks passed. The export omits rejected commands and browser interaction steps;
neither exact quoting cause nor full requested functional coverage is established.
Five Jev requests succeeded; coding review remains not applicable to Jev.

Acceptance syntax feedback now separates parser/quoting issues, nested shells and
unavailable commands. It explicitly preserves bracket expressions and acceptance
semantics and suggests an explicit script path for complex embedded code. No
commands are rewritten or executed by the parser. Ten focused tests and TypeScript
pass. This source change awaits the next build; the current preview/export runtime
is unchanged so ongoing user tests can continue.

## Portable Fixer screen sharing - 15 October 2026

The user requested both one-shot screenshots and ongoing screen sharing. The
portable composer now offers Screenshot and Share screen. The picker lists window
and monitor names without collecting thumbnails. A fresh, single-use native source
selection plus a user gesture is required for display media; only Fixer's exact
top frame on the authenticated app origin is eligible. Camera and screen audio
remain denied. No preload or remote-control capability was added.

Screenshots stop their stream before becoming ordinary previewable attachments.
Live sharing uploads a bounded JPEG every three seconds to an authenticated local
route. The server keeps only the latest frame in memory, scoped to the current
Fixer conversation; its lease expires after 15 seconds without an update. The
view_shared_screen tool is offered only with a fresh shared frame and a protected
computer-access bot. It decodes/resizes pixels through existing image-evidence
validation and checks the grant again after decoding. Frames actually requested
by the model are stored as normal tool-image evidence in chat history. Idle sharing
does not start model requests or new tasks; this is on-demand still-image inspection
during a run, not autonomous background monitoring or streaming video inference.
The selected model must support image inputs. UI explains provider transfer/history.

Stop, chat navigation/deletion, settings, page teardown, source ending, renderer
failure, screen lock and suspend revoke sharing. No sharing state survives restart.
Commands retain their existing individual approvals; Jev cannot grant screen access.
Screen progress uses the image hash, not the delivery timestamp. Changing frames
are inspections rather than repeated actions; unchanged-frame loops remain bounded.

Validation: permission/source grant unit checks, conversation isolation, stale
lease, decode cancellation, oversized/corrupt frames, authenticated route inventory,
and progress-loop tests. The first packaged ARM64 UI pass verified screenshot
upload, actual image payload to a mock model, live tool-image delivery, stop and
existing clipboard/language/approval/restart/deletion behavior. Screen streams and
source listings were fixtures, derived only from webContents.capturePage() of the
app itself. No user's desktop or other application was captured. Actual OS source
capture and live model vision accuracy remain user acceptance checks.

The lower-concurrency full suite finished with 1,852 passes, one obsolete route
inventory assertion and one platform skip; the inventory was updated for the new
screen endpoint and all 23 screen/portable tests passed. Subsequent screen progress
and recovery tests passed 19/19. TypeScript and targeted lint passed. Logs are under
tests/.tmp/screen-*.log. The earlier full run's tool/API registry failures were fixed;
its concurrent-build PowerShell timeout passed in the 39-test isolated recheck.

Preview build .next-fixer-screen includes the earlier acceptance-syntax guidance
fix as well. No installer, version bump or GitLab publication is part of this task.

Final build ID: 9OOxpIhLf6LGe7SIhPc_W. Audited 81-entry ARM64 export runtime:
.release/fixer-screen-ready-runtime; packaged fixture .release/Fixer-Screen-Ready-ARM64.
Root preview launcher selects that runtime and passes its check-only launch.
The final packaged UI run passed periodic refresh, source-ended cleanup, screenshot
and tool image delivery, along with existing portable regressions. The refresh test
now waits for the actual frame response and correctly passes time as the second
ElectronApplication.evaluate argument. Evidence: tests/.tmp/screen-ui-ready.log,
tests/.tmp/portable-ui-arm64/proof.json. Final focused run through the project's
isolated test runner passes 34/34; scripts/ui-portable-fixer.mjs lint also passes.
User must re-export the complete Fixer from this preview and test a real selected
window with a vision model. Native source/video remain mocked in automated UI tests.

### Native screen permission correction - 16 October 2026

The user's Permission denied after source selection was reproduced in Electron
44.4.1 without enumerating or capturing the desktop. Actual getDisplayMedia emits
a media permission request with an empty mediaTypes array; the microphone-only
rule rejected it before setDisplayMediaRequestHandler. Once allowed, the native
securityOrigin includes a trailing slash that also failed the prior comparison.

createScreenPicker now exposes a bounded pendingFor(WebContents) check. The session
allows the empty-media request only in portable mode, for the known same-origin
main frame with a live explicit selection. Missing/unknown media types, camera,
foreign frames, stale and consumed selections remain denied. The display handler
still enforces exact frame, fresh one-shot selection, user gesture and video-only,
and recognizes the native origin with its optional terminal slash. Denials return
an empty stream object, as expected by Electron.

New native regression: scripts/ui-screen-permission.mjs with
tests/fixtures/electron-screen-permission.mjs. It uses production permission
handlers and real getDisplayMedia, proving denial without a selection, admission
with a fresh selection and denial on reuse. It always terminates before any native
source capture. The packaged UI test now exercises the same real permission path
for both Screenshot and Share screen before substituting its own-surface video
fixture. This closes the earlier mocked-getDisplayMedia coverage gap.

29 focused permission/screen/portable tests, TypeScript and targeted lint pass.
No frontend code/build change: repack the existing .next-fixer-screen production
build with the corrected native shell sources. No installer or release requested.

Final audited runtime: .release/fixer-screen-permission-runtime (81 entries);
packaged fixture: .release/Fixer-Screen-Permission-ARM64, same Next BUILD_ID
9OOxpIhLf6LGe7SIhPc_W. Updated root preview launcher passes check-only. Packaged
ARM64 UI now passes both actual native permission paths plus the simulated frame
delivery/refresh/stop and existing portable regressions. Evidence:
tests/.tmp/screen-permission-ui.log, tests/.tmp/portable-ui-arm64/proof.json with
nativeScreenPermission. Export a new complete Fixer from this preview; a settings
JSON alone does not contain this native correction. No actual OS pixels captured.

### Preview launch, export search and first capture frame - 16 October 2026

The preview launcher now detaches Electron with ignored stdio and unrefs it, so
its terminal exits independently. Explicit --wait retains diagnostic behavior.
scripts/ui-preview-launcher.mjs proves launcher exit with the isolated app still
alive, then terminates only its known test process. No personal profile is used.

PortableConnectionExport shows a filtered native listbox while searching instead
of hiding matches in a closed select. Nonmatching saved selections are omitted
from the list but remain the actual export selection until explicitly changed.
Clearing search restores that selection; single-model endpoints remain read-only.

ScreenShare waits for a live, unmuted frame with dimensions and decoded data,
including when video.play resolves early or never resolves. Stop aborts the wait.
Sharing becomes visible only after the first frame upload succeeds. Refreshes
tolerate bounded transient muting. Three retained screen-frames tests cover
delayed readiness, playback timeout, cancellation and ended capture. Packaged
UI uses a 600ms initial muted track from its own app surface and passes screenshot,
sharing, image payload, refresh, source-ended and Stop checks. Native permission
checks still stop before OS capture. Actual provider latency was not measured.

Validation: 32 focused tests plus final three frame tests, TypeScript, targeted
lint, production build/bundle, isolated launcher and packaged ARM64 UI pass.
Build ID: 37Bx1JsICGPJ8yFEoepHK. Runtime .release/fixer-polish-runtime, fixture
.release/Fixer-Polish-ARM64. Root preview selects .next-fixer-polish and this
runtime. Export a new complete Fixer to receive these changes.

The initial root build exhausted disk tracing old installers into standalone.
Removed only the validated failed generated standalone directory. A clean source
stage .release/fixer-polish-build built successfully; normalized Next's nested
standalone server layout, bundled and copied the final output to the preview.
Existing installers, exports and personal configuration/history were preserved.
No installer, release, version bump or screen-input control was added.

Final connection UI also passes the visible filtered selection and full encrypted
export/import, lock/restart, forget/reimport flow, with no persisted plaintext.
The wrong-file import fixture now supplies the real manifest format explicitly;
minimal proof-bundle metadata is not a real exported manifest. Evidence:
tests/.tmp/fixer-polish-model-ui.log, fixer-polish-connection-ui/proof.json,
fixer-polish-screen-ui.log and portable-ui-arm64/proof.json under tests/.tmp.

### Portable export catalog recovery - 16 October 2026

User's NVIDIA Inference screenshot shows an unavailable model list with Opus in
search. Export had a separate 4s request and discarded catalogs on failure. It
now waits 15s (other callers keep 4s), reports safe known timeout/auth/rate-limit
messages, and preserves previously loaded results on failure. AgentSettings also
supplies its successful catalog, matched by ID, URL and protocol. Fallback is
labelled as previously loaded, not a fresh availability check. No live provider
cause can be inferred from the old generic error; no real API credentials used
for tests. TypeSafe is not used for deterministic lookup or permission decisions.

Search renders direct buttons with selected state; no results show explicit
guidance, never a phantom Choose a model entry. Manual model IDs and one-model
read-only display remain. 29 tests pass including >4s mock response and error
sanitization. Types, lint, production build/bundle and full connection UI pass.
UI reproduces first failed export lookup with main catalog fallback, failure on
refresh, selection, no-match and clear, then encrypted export/import and restart.
Screenshots only from the app's own webContents. Evidence: tests/.tmp/model-picker*
and model-picker-ui/proof.json. New build jX7U02WLgO4q_mPD7Rsig in
.next-fixer-models, built from .release/fixer-models-build without personal data.

Audited runtime .release/fixer-models-runtime and fixture .release/Fixer-Models-ARM64
contain the matching build (81 manifest entries). Preview launcher selects them
and --check passes. UI export/import test used the unchanged earlier portable
fixture with the new main-app build; new payload was hash/secret audited. No
live provider latency or real account availability was verified. No release.

### Portable model selection confirmation - 16 October 2026

User confirmed Selected changed to GLM, but the unchanged open results made the
choice look unfinished. Clicking a search result now clears the query and returns
to the normal model field showing the chosen ID. Results have an explicit class
so the generic classless-settings-button fit-content rule no longer shrinks their
hit area. The whole row is selectable; cursor indicates interaction.

Extended scripts/ui-portable-connection.mjs with a saved Ollama-protocol fixture
and GLM catalog. It clicks the right edge of a result, selects another result with
Enter, checks search closure/selected field, then decrypts the actual downloaded
fixture export and checks the exact GLM model, Ollama protocol and saved test key.
No personal credentials or provider traffic. Existing NVIDIA/import/restart
checks remain. New preview .next-fixer-selection, build Sti0szLdhlHaNNu0fqCGC.

Final full UI check passes with ollamaSelection in proof.json; types/lint and
production build/bundle pass. Audited matching 81-entry runtime
.release/fixer-selection-runtime and fixture .release/Fixer-Selection-ARM64 ready.
Root preview launcher explicitly updated and read back, with --check confirming
Sti0szLdhlHaNNu0fqCGC (it was still selecting fixer-polish before this update).
Evidence: tests/.tmp/model-selection-ui.log, model-selection-ui/proof.json,
model-selection-package.log and own-surface ollama-glm-selected.png.

### Duplicate Windows Search shortcut cleanup - 16 October 2026

USB Start Fixer.cmd, installed app registry and Programs/Relay AI/Fixer.lnk all
resolved to the current Sti0szLdhlHaNNu0fqCGC export. A separate Programs/Fixer.lnk
pointed at an old Temp/spark-portable-proof-825UTj fixture, explaining the older
UI from Windows Search. Verified that exact target before moving only the stale
shortcut to tests/.tmp/obsolete-fixer-start-shortcut.lnk.bak; verified backup hash
and current shortcut/registry agreement afterward. No runtime/profile/registry
changes or rebuild. Current scripts' registration tests use isolated destinations;
do not introduce real Start Menu test shortcuts. Search may need reopening.

### Engine progress and named projector download fix - 16 October 2026

`ModelLibrary` now separates the runtime byte counter and Cancel setup with a
wrapping flex row. `ModelFitCheck` reports errors to its parent, clears the waiting
message on failure and bounds the request at 60 seconds; refresh and variant
changes retain stale-result cancellation and never bypass disk/memory checks.

The public ggml-org/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-GGUF manifest/card at
3c91ad1be60865386af92e8147dafb32470b097d showed full-model-name BF16/Q8_0 image
projectors, NVFP4 weights and a separate lilicorr correction component. The old
selector mistook these precision alternatives for unrelated projectors.
`modelVision` accepts named alternatives only in one directory and with an exact
normalized model-family match, prefers F16/BF16/F32 before Q8_0 and recognizes
NVFP suffixes. `modelFiles` excludes lilicorr alongside MTP/imatrix from model
choices. Cross-family/directory and checksum rejection remain tested.

60 targeted model tests pass, including the real repository's filename layout
with tiny mock bytes through fit, download, inventory and verified projector
loading. Types/lint/production build/bundle pass. Real-Electron ui-model-fit covers
error/timeout/retry, stale responses, disk blocking, memory acknowledgment and
runtime counter/button separation at 1280/900 widths. App-only screenshot inspected:
tests/.tmp/ui-model-fit/runtime-progress-dark.png. Logs: model-download-*.log.
No real model weights or inference requested; compatibility with a live runtime
is still confirmed when loading, rather than inferred from a successful download.

Preview .next-model-download, BUILD_ID CAZLqHUwGftQ02s_xfr-G, built in isolated
.release/model-download-build. Root preview launcher now selects it and its
environment-based --check confirmed that build. The unchanged portable Fixer
payload stays .release/fixer-selection-runtime. No new release, installer or
installed profile changes.
