# Relay AI 2.1.0

Changes since [2.0.0](RELEASE-2.0.0.md): Fixer can receive screenshots and a shared
screen, Jev adds bounded advisory assistance, and model export and download
controls handle failures more clearly. Existing bot avatars, settings and chats
are retained. Standalone Fixer itself was introduced in 1.9.0; this release
extends it.

## Fixer screenshots and shared screen

- Paste an image with Ctrl+V or choose an image file. A preview appears before
  sending, and image attachments remain visible when reopening the chat.
- **Screenshot** lets you select a window or display and attach one frame.
- **Share screen** makes a recent frame available to Fixer during the task,
  refreshing about every three seconds. Sharing is shown as active only after
  the first usable frame reaches the app. Stop ends access; changing chats,
  locking the connection and suspending the computer also end it.
- A model with image input support is required. Sharing does not start unattended
  tasks or grant mouse, keyboard or scrolling control.
- Fixed the initial Windows capture permission failure, delayed first-frame
  handling and misleading retry state. Capture is limited to the source selected
  by the user.
- Pasting English terminal output no longer changes the established Czech reply
  language in the covered cases. Existing message-copy controls are retained.

Repair commands still require individual approval, including in Auto mode.
Read-only folder grants and password unlock at every launch remain unchanged.
Create a **new complete Fixer export** after updating Relay AI to obtain these
changes; importing connection JSON alone does not update an old Fixer app.

## Jev assistance and clearer task context

- Jev can suggest an enabled skill and permitted tool group to the working bot.
  Suggestions do not enable tools, grant permissions or hide the full catalog.
- Selected external pages and text documents receive bounded advisory checks for
  instructions that try to override the task, disclose private data or request
  unrelated actions. Results distinguish concern, uncertainty, unavailable and
  skipped checks. Unchecked content is not certified safe.
- Routing validates option probabilities and distinguishes ambiguous decisions
  from service failures. User confirmation and requests to stay with the current
  bot still apply.
- A vague first message such as "fix it" can trigger clarification rather than
  edits to a previous chat's project. Existing-chat continuations retain context.
- Added a 40-case multilingual evaluation set, separate development and held-out
  partitions, and reporting of routing mistakes, abstentions, content-check
  outcomes, request latency and usage. Mock results verify integration, not live
  model accuracy or calibrated confidence.

Jev remains advisory. Code review belongs to the main orchestrator and actual
tests; Jev cannot approve actions or restart automatic answer rewriting.

## Model export and local downloads

- Portable export search shows clickable filtered results immediately. Choosing
  a result closes the search and updates the selected model; the whole row works
  with mouse and keyboard, including Ollama GLM choices.
- A failed model-list refresh can retain the previously loaded catalog for the
  same connection. The UI marks that fallback and offers refresh or a manual ID.
  Timeout, authentication and rate-limit failures have distinct messages.
- Single-model endpoints keep their fixed selection. Connection secrets remain
  server-side and are included only in the password-encrypted export.
- Named image-projector precision variants now pair with the exact model family,
  including Nemotron NVFP4 weights. Correction and draft components are excluded
  from the model picker. Disk and memory checks, checksum validation and warnings
  remain in place.
- Failed or stalled compatibility checks no longer leave the download controls
  displaying "Checking" indefinitely. Refresh becomes available after a timeout.
- Engine download progress separates the byte count and Cancel setup button,
  including narrower windows.

## Reliability fixes

- The development preview launcher detaches its terminal from the application,
  so closing that terminal no longer closes Relay AI.
- Local Fixer preparation retries brief Windows directory locks without replacing
  a different installation or overwriting its profile.
- Acceptance-check guidance distinguishes malformed PowerShell syntax, nested
  commands and missing commands. Correctly quoted brackets remain valid; complex
  checks can use a script file without weakening their original conditions.

- Release packaging reuses the audited runtime dependency tree instead of
  repeatedly collecting it, while retaining packaged-file and installer audits.

## Validation and installation

Windows ARM64 and x64 packages are checked separately, including their native
dependencies, portable-export payload and installer extraction. ARM64 runs
natively on the test host; x64 desktop checks use Windows ARM emulation, not a
physical Intel/AMD machine. Installers are unsigned.

Regression and Electron checks use isolated profiles and local mock providers.
They cover Spark-to-Mia-to-Spark coding, confirmed research routing, Jev review,
Fixer images and shared-screen lifecycle, command approval and locked restart.
Only the test application's own surface is captured. User tests separately
confirmed real screen sharing and local Fixer installation.

Passing application tests does not establish live Jev accuracy, provider
availability or inference speed. No large model download is required by these
tests.

Final checks: **1,861 tests passed, zero failed, one POSIX-only test skipped**;
TypeScript, production build and standalone bundle passed. Lint reports no
errors and 31 existing warnings. Packaged ARM64 and emulated x64 app checks
passed. The installer decoder extracted and hash-verified 18,008 ARM64 and
18,009 x64 files. `SHA256SUMS.txt` and per-architecture manifests accompany
the installers.
