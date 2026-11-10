# Relay AI 2.5.0

## Repair update — 9 November 2026

- Continuing a task retains the original human brief and later corrections
  across delegation and compaction. Older attached documents remain exactly
  recallable without duplicating their bodies in the instruction reminder.
- Context projections stay stable between tool steps and are included in the
  response budget. Coding review distinguishes verified behavior from build-only
  checks, and managed background servers retain their owned cleanup path.
- Recognizable OS scheduled-task and service mutations require individual
  approval, including in Auto mode. This is not an arbitrary-code sandbox.
- Linux vLLM displays actual startup progress, retains bounded diagnostic logs
  and its last failure, and accepts an optional compatible compiler pair.
  Nemotron library entries include the appropriate tool/reasoning parsers;
  existing entries can apply missing recommended parsers.
- Preview startup verifies the expected build and visible window. Linux keeps
  its persistent encrypted profile and desktop window controls.

The same-version package repair is described in the
[9 November update](RELEASE-2.5.0-REPAIR-2026-11-09.md). Runtime/toolchain
dependencies remain separate from the app. Existing macOS packages are unchanged;
Windows ARM64 native testing remains deferred to the user's ARM machine.

## Updated packages — 8 November 2026

The 2.5.0 downloads are replaced without changing the version number.
This update adds managed Linux ARM64 vLLM and fixes three related workflow issues:

- Spark can add a coding team after an initial planning discussion, keeping the
  same chat and requirements instead of implementing the prototype alone.
- Typing a standalone request to continue preserves the original task, plan,
  checks and coding team, just like the Continue control.
- Browser inspection discovers JavaScript-controlled links and custom pointer
  controls that previously disappeared from the agent's page snapshot.

Linux Local models provides vLLM Load/Reload/Stop/Cancel, checkpoint registration,
runtime settings and optional restoration after restarting Relay. The Linux
ARM64 packages were developed and tested on Omarchy/Hyprland on RTX Spark.
vLLM, its compatible Python/CUDA runtime and model weights are configured
separately; they are not bundled in the desktop download. Windows and macOS
continue to use llama.cpp for managed local models.

See the [repair validation](../reports/REPAIR-VALIDATION-2026-11-08.md) and
[Linux setup and limits](../LINUX-PREVIEW.md) for measured evidence.

This release focuses on completing longer coding tasks while keeping Spark in
charge of the result. Implementation workers return their actual changes and
check results, including unfinished work, so Spark can review and assign the
next batch without asking the user to press Continue after every handback.

## What changed since 2.5.0-rc.1

- Coding handoffs retain the original request and the exact available task
  specification. Compaction keeps complementary current source and the evidence
  needed to continue; implementation workers use spare context more efficiently
  while preserving room for their response.
- A worker's completed batch is distinct from completion of the user's task.
  Failed checks for future work return to the owner, and an unfinished structured
  plan prevents premature completion. Requested work logs are included in final
  reconciliation rather than silently left with an obsolete status.
- Source review and verification remain tied to the current file revisions.
  Protected tests and specification inputs are retained; failed trial results
  are not rewritten as successes.
- Exact source recovered from conversation history follows the same retention
  rules as recalled observations. Closing an existing plan can reach its final
  answer without the closing update itself triggering a stagnation failure;
  failed verification and genuinely repeated inspections still block completion.
- Long-run tool activity stays collapsed in chat. Empty model responses and
  inspection stalls return through the existing recovery and handback paths.
  Stopping work remains a user decision and does not silently restart it.

## Models and platforms

Both real local Qwen and NVIDIA-hosted model tests are used during preparation.
Model quality still matters: passing a particular workload does not guarantee
that every model will solve every long task. Local requests are admitted one at
a time per backend by default; the model server controls its own KV allocation.

Spectre observes the process independently and records activity/stalls. It is
not an independent backend restart service. No unattended crash-recovery promise
is added in this release.

Windows x64 desktop checks run on the build machine. Windows ARM64 packages
require a separate payload-architecture audit; native ARM64 execution is deferred to the
user's ARM machine by agreement because GitHub Actions credits are exhausted.
No new macOS installer is included. Windows installers are unsigned.

## Installation and feedback

Close Relay, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and
keep the existing installation folder. The installer does not intentionally
remove the application profile, chats, bot settings or workspace. Verify
**2.5.0** in Settings > About after launching.

Use the [tester guide](TESTING-2.5.0.md). Include the full exported run record,
model/provider, Windows architecture and expected versus actual result when
reporting a failure. See the [measured validation](../reports/RELEASE-CLOSURE-2026-11-07.md)
for actual durations, retained failures and the limits of each test.
