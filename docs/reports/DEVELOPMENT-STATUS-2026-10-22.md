# Development status — 22 October 2026

## Release follow-up

The owner subsequently requested Windows x64 and ARM64 installers and a GitLab
release with README. Version `2.2.0` is being prepared from the implementation
below. The release uses a clean source commit, architecture-specific native
dependencies, payload/NSIS audits and packaged x64 runtime verification. ARM64
is cross-built on this x64 host; native ARM64 execution is not claimed. See
[2.2.0 release notes](../releases/RELEASE-2.2.0.md). The no-publish instruction below describes
the earlier preview handoff and is superseded by this explicit release request.

## Earlier preview handoff

This is the follow-up to the architecture audit. The implementation is local on
`codex/chrome-handoff-2026-10-20`, based on
`dea218f3710f915f1fc97866bdd46df51590f351`, manifest `2.2.0-preview.1`.
There is no new installer, commit, push or merge. Preserve the pre-existing
working-tree changes when continuing this work.

Current local stage: `.release/limits-context-2026-10-22`, BUILD_ID
`qXKKihdPWLd5ox1MbaIPv`. It adds the requested unlimited task/attempt/time
settings, context paging for oversized tool-image batches and the direct Share
screen icon. The owner's saved limits are now `0/0/0`, and the current preview
was opened with the existing personal profile. No task was automatically resumed.

Genuine GLM checks passed: 45 linked tool calls plus the final answer in one
uninterrupted run, and eight visual references recovered through real tools and
model responses. Native settings, main/Fixer screen controls and the exact CMD
launcher passed. Final full regression: 2649 pass, one Windows fixture-setup
failure, four platform skips; the fixture was repaired and its full file passed
14/14. See the follow-up validation for precise scope and retained failures.

The preceding architecture V4 build (`TCHKqQhS8YoWjs6uZDZ2u`) had 2624 pass,
zero fail, four skips. Its V3 draft-loss reproduction passed in main chat and
Fixer after Stop/reconnect/reload; those earlier results remain historical proof.

## Read first

0. [Latest limits/context validation](LIMITS-CONTEXT-VALIDATION-2026-10-22.md)
   records current build identity, owner preferences, genuine checks and the
   distinction between an autonomous model run and driver-directed image recall.
1. [Implementation and boundaries](ARCHITECTURE-IMPLEMENTATION-2026-10-22.md)
   describes A01–A12: durable command inbox, Stop intent, admission, cleanup
   outbox, coding capabilities, artifact registry, exact failure correlation,
   unattended approvals, shared observer/draft handling, settings transaction
   and runtime diagnostics.
2. [Validation and precise build identity](ARCHITECTURE-VALIDATION-2026-10-22.md)
   distinguishes live model runs, real native UI/API/process tests and fixtures.
3. [Original audit](ARCHITECTURE-REVIEW.md) is historical evidence, not a list of
   still-missing implementation. [21 October validation](WORKSPACE-ROUTING-VALIDATION-2026-10-21.md)
   contains the preceding compound routing, redesign, image Stop and Chrome work.

## Local launch

Close the installed application and older preview windows. Run
`Spustit-Relay-AI-Nahled.cmd` at the repository root. It selects the verified
preview stage, runs with the bundled Electron runtime, and opens the desktop
window even when Node is not on PATH. Normal user launch uses the existing
settings and history. Validation launches override the profile and workspace;
they must never be pointed at personal chats.

## Invariants for future edits

- A UI connection is an observer. Losing SSE or reloading never proves task
  failure, never generates a fresh command UUID, and never overrides Stop.
- Persist accepted chat/run/message together. Persist Stop before signalling
  live processes. A Stop received before admission leaves a cancellation
  tombstone, so a delayed original request cannot start work.
- Retain queued/unsent intent without automatic resubmission after Stop.
  Main chat and Fixer must use the same lifecycle helpers.
- Tool admission precedes frozen action state. A preflight rejection is not an
  unknown external effect. A settled local image action must not hold a writer
  solely because the remote result is unconfirmed.
- Coding implementation and verification have enforced capabilities. Output
  delivery is based on registered files and current hashes, including outputs
  from shell/MCP, not a model's narrative.
- Delete DB history and persist its cleanup intent atomically. File projections
  are repeatable; an inaccessible backup directory must never look empty to
  destructive cleanup. Restore waits for outstanding removal intent.
- Settings full writes require revision CAS. Recover configuration transactions
  before loading keys/scheduler. Google grants and approval mode remain live
  permission controls.

Windows x64 was executed natively. ARM64 branches remain supported in source,
but this machine did not execute native ARM64. The implementation is not an OS
sandbox for project test runners. Process-crash recovery is not a claim of
durability under physical power loss.

Detailed proof JSON, screenshots and logs live in gitignored `tests/.tmp` and
stage-local test folders. Re-run the tests on another computer; these local
artifacts do not travel through Git. Do not publish or package this preview
without a new request from the owner.
