# RTX SPARK AI 1.7.0

Tasks now reach the appropriate specialist automatically, and coding follows one
visible sequence: Spark plans, Mia implements, then Spark reviews. Research reviews
use more precise source evidence while keeping Jev's role advisory.

Changes since [1.6.0](RELEASE-1.6.0.md).

## Automatic routing and coding review

- Jev compares the permitted bots' specialties and role instructions, including the
  depth, deliverable and evidence a request needs. Quick news and deep technical
  research are distinct; bot names and legacy profile IDs do not determine the choice.
- Suitable self-contained requests open the specialist's chat without a routing
  menu. Uncertain or unavailable routing keeps the current chat. Only the submitted
  prompt and attachments enter a new chat; earlier conversation history is not copied.
- Coding opens in the coder's chat, with the main orchestrator planning and reviewing
  under its own model. Follow-up changes retain the same team, including after an
  intervening explanation. Existing bot models, tools and teammate permissions remain
  in effect.
- Planning, implementation and review appear in order. Worker output stays visible,
  with a review-pending state until the main bot checks it. New content follows the
  scroll position only when the reader is already following the conversation.
- The reviewer must inspect the resulting source and run fresh checks. Existing
  project test, typecheck, build and supported syntax checks can join verification;
  skipped checks and limitations remain visible. These checks install nothing.
- Coding workers can use the application's native browser when their permissions
  allow it. Shared request reserves leave room for the main bot to review the work.
  Invalid Windows acceptance commands are rejected before execution, and unchanged
  verification failures no longer cause repeated answer withdrawal and repair loops.

Jev labels orchestrated coding review **Not applicable**: the main bot and actual
checks own that review. Routing is a probabilistic choice, never permission to run
tools or proof that a task will succeed. Action approvals, Stop and task limits still
apply throughout the team.

## Changes beside the chat

Changed text files open a durable before/after diff beside **Current file**, which
retains editing and syntax highlighting. **Undo this change** restores the recorded
original only while the workspace is idle and the file still matches that change.
Later edits prevent Undo. Snapshots cover file-tool writes and edits, not shell
changes or binary files; limits are 2 MiB per version and 256 MiB per profile.

Drag the chat/panel divider to change the width. The app remembers it, supports
keyboard resizing and double-click reset, and keeps the stacked layout in narrow
windows. Workspace links open their owning side panel instead of navigating the
application to a missing page. Coding details have a clear route back to the parent
chat.

## More useful research evidence

- Citation checks work with individual sentence claims and retain surrounding
  qualifications. Claims keep their explicit citations; separately supplied context
  is identified rather than silently treated as a cited source.
- Recorded research sources remain available for pairing even after later memory
  recalls fill the general tool-result limit. Recorded redirects and matching GitHub
  blob/raw document views can resolve a citation to the page actually fetched.
- Known GitHub outage/sign-in pages and browser verification walls are rejected as
  source evidence, including when the server returns HTTP 200. Source-date checks
  accept valid ISO timestamps without confusing retrieval time with publication time.
- Optional Jev search-relevance judgments can put useful snippets first while keeping
  every result. Uncertainty or service failure preserves the provider's order.
- Final advisory reviews retry known transient network failures within one bounded
  deadline. Authentication failures are not retried, and service unavailability is
  shown separately from a concern about the answer.

Jev does not rewrite research answers. Source review remains bounded: omitted claims,
missing passages and inconclusive judgments do not become passes or confirmed
errors. A fetched URL is not proof that every statement in a report is true, and a
current GitHub branch is not an immutable snapshot.

## A quieter interface and clearer recovery

- Prompts and replies use a small Copy icon. Automatic speech remains in **Settings >
  Voice**; idle replies no longer repeat Read aloud. Active speech retains Stop.
- Expanded Run details scroll normally instead of floating over other text.
- Stopped chats with unconfirmed actions show the deletion blocker and a reviewed
  release/retry path. Active actions remain protected. Deleted chats and auxiliary
  worker conversations no longer reappear in the ordinary conversation list.
- Profile-icon generation reports elapsed time and distinguishes authentication,
  provider and timeout errors while keeping the current icon and Cancel control.
- Model downloads and imports tolerate brief Windows sharing locks when publishing
  a completed download, without overwriting an existing model.
- **Settings > Agent > Advanced settings > Model requests per task** exposes the
  shared allowance for new tasks: 1-1,000, with a default of 160 unless already
  configured. Continue keeps the saved allowance. Higher limits can cost more and
  take longer; provider and time limits still apply.

## Windows packages and validation

Choose **windows-arm64** for Windows 11 ARM devices or **windows-x64** for Intel/AMD.
The Windows installers are unsigned. They preserve the application profile and
exclude developer conversations, credentials, model weights and test data.
Checksums and payload manifests accompany the installers. No macOS installer is
included.

The final source preview passed 1,543 regression tests with no failures and one
POSIX-only skip, plus TypeScript, lint, production build/bundle and isolated Electron
workflow checks. A user research rerun retained Einstein and completed without a
repair loop; that is one observed routing result, not a general accuracy measurement.

The release validation procedure includes payload/private-data audits, actual NSIS
extraction checks and clean-profile packaged smoke tests. ARM64 is the primary
native test host; x64 emulation does not establish native Intel/AMD behavior.
Final packaging results and platform limits are recorded in the
[technical handoff](../reports/TECHNICAL-HANDOFF-LOG.md).

Automated provider checks use local mocks and isolated profiles. They verify the
harness workflow, not live model accuracy. The ARM64 CI configuration and runner
setup guide are included; committing them does not install or register a runner.
