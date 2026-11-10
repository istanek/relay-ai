# Relay AI 2.3.0

Relay AI 2.3.0 improves Jev review recovery, makes coding workers and reviewers
visible throughout a task, adds browser-based acceptance checks, and delivers
a macOS Apple Silicon installer with fixes verified on the Mac.

## Jev review and revised answers

- Jev can request missing evidence or a local correction for a specific,
  sufficiently supported finding. The same task continues with its existing
  owner and permissions; uncertainty or an unavailable reviewer alone does not
  start another repair loop.
- Repeated findings with unchanged evidence stop for review instead of cycling,
  including after Continue. Stop prevents a late review from restarting work,
  and new user instructions supersede an older recovery request.
- Revised answers have a visible **Correction after Jev review** or
  **Revised after Jev review** label. A complete replacement collapses the
  earlier answer while keeping it available to inspect. Unfinished revisions
  preserve the previous answer, and a newer answer is not automatically marked
  as verified. These states survive reload and work in dark mode.

## Coding activity

- The header, Team activity panel and bot selector show the actual coding
  worker and reviewer separately, including Coding, Review pending,
  Implementation returned, Reviewing, approval, Stop and completion states.
- The current completed coding task remains visible after it is read without
  creating another unread result or active task. Worker activity opens the
  parent conversation, and a later ordinary question does not inherit the
  previous coding workflow.
- Activity across concurrent tasks is combined consistently. Compact layouts
  retain accessible status descriptions. Refreshing activity reads metadata
  without adding model requests or repeatedly hashing artifacts.

## Browser verification

- Structured acceptance checks can require visible elements, loaded images,
  actual WebGL rendering and, when requested, changing WebGL frames. Checks
  run the generated HTML in isolated Chromium and bind their evidence to the
  current files. CSS selectors and fixed assertions replace arbitrary check
  scripts; a syntax check alone cannot satisfy a browser requirement.
- Equivalent file paths are counted once when collecting artifact evidence.
  Verification also handles macOS path aliases and workspaces reached through
  symbolic links, while continuing to reject links outside the workspace.
- WebGL checks observe only relevant canvases and stop sampling after enough
  evidence. Animation uses a bounded additional observation period. Image and
  visibility checks do not install WebGL hooks. These checks establish the
  requested assertions, not overall design quality or every possible interaction.

## Context handling

- When a small context window would overflow, historical notes and journal
  excerpts can be deferred behind an explicit recall instruction. Original
  stored information, the current request, identity and permissions remain
  intact. The projection stays stable at the same capacity and can restore
  history when a larger window has room.
- Shorter tool descriptions leave more space for useful input and responses.
- Compaction now fits optional summary text to its target even at token-rounding
  boundaries. Regression checks cover different workspace path lengths and
  response limits below 1,024 tokens.

## Chrome pairing

- Bundled Chrome extension **0.3.8** handles a proof-request connection closing
  when Forget overlaps a new pairing invitation. It retries that transport
  request once within the existing deadline, retains server authentication,
  and never replays the one-use forgetting request.
- Local forgetting still succeeds if Relay is unavailable, with a clear message
  when Relay has not confirmed removal. Reload the updated extension in
  `chrome://extensions` to receive the fix.

## Local outcome reports

- Read-only routing and Jev outcome reports connect decisions to the runs that
  actually followed them. Reports distinguish completed work, passing checks,
  fresh versus historical artifact evidence, semantic evidence coverage, and
  reported versus estimated or missing usage, including shared coding tasks.
- Offline comparisons validate candidate identities, permissions, revisions,
  expiry and cancellation. They do not switch production models or make model
  requests, and do not claim a calibrated cost or quality improvement.

## macOS distribution and installation

- DMG and ZIP packages are available for **Apple Silicon (arm64)**. Packaging
  correctly includes traced dependency aliases and keeps downloaded packaging
  helpers in their required CommonJS context.
- Quit Relay AI, open `Relay-AI-2.3.0-macos-arm64.dmg`, and drag Relay AI into
  Applications. Existing profile data and workspace files are retained. The
  ZIP contains the same application; `SHA256SUMS.txt` lists archive checksums.
- This build has an ad-hoc signature and is not notarized by Apple. If macOS
  blocks this trusted build, use System Settings > Privacy & Security >
  Open Anyway when offered.
- If screen sharing stays blocked after an update even though Screen Recording
  is enabled, quit Relay and remove/re-add the current application in that
  permission list, then reopen it. macOS can retain permission for an older
  ad-hoc signature. Native window/monitor sharing on macOS remains read-only;
  Chrome sharing uses the separate paired extension.

The durable tasks, unlimited run settings, context recovery, Chrome sharing
and coordinated coding introduced in 2.2.0 remain available. This release's
attached installers target macOS Apple Silicon; no Intel Mac or Windows
installer is included in this distribution.
