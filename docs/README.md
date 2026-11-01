# Documentation map

Two kinds of documents live here. **Living documents** describe how the
application works now and are updated when the code changes. **Dated reports**
record what was built, tested or fixed on a given day; they are evidence and
history, not a description of current behavior, and they are not edited later.
When a living document and a dated report disagree, the newer commit wins and
the living document should be corrected.

## Start here

- [Current harness plan](REMOTE-LINUX-ROADMAP.md#next-implementation-order--1-november-2026):
  worker constraints and completion assessment first, then recovery qualification,
  proactive communication/Spectre, Linux/DGX and remote/mobile control.
- [1 November live validation](HARNESS-VALIDATION-2026-11-01.md): the latest macOS
  preview, uninterrupted and Stop/Continue results, instruction violations and
  the remaining Windows/recovery gates.
- [2.4.0 release](RELEASE-2.4.0.md): Team workspace, Spectre diagnostics, connection
  and dark-theme fixes, Windows ARM64/x64 and separate macOS distribution.

- [TECHNICAL-HANDOFF.md](TECHNICAL-HANDOFF.md): setup, code map, engineering
  rules, current release status and open work. Read first on a new machine.
- [FEATURES.md](FEATURES.md): what the app does, for someone using it rather than
  building it. Bots, tools, approvals, memory, schedules, models, and the limits.
- [TESTING.md](TESTING.md): tester guide for the installed desktop app.
- [Agent communication test prompt](agent-communication-test-prompt.txt) and
  [model comparison procedure](agent-model-comparison.txt): a Czech copy-ready
  workflow test and controlled comparisons of smaller local models across roles.
- [RELEASING.md](RELEASING.md): building and publishing installers.

## Living documents

| Document | Covers |
| --- | --- |
| [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md) | Overall architecture and vocabulary (Czech), with three appendices: [harness](ARCHITECTURE-HARNESS.md), [data and integrations](ARCHITECTURE-DATA.md), [desktop, UI and local inference](ARCHITECTURE-DESKTOP.md). The appendices are snapshots of 2026-09-21; status notes at their top list what changed since. |
| [ARCHITECTURE-REVIEW-DECISIONS.md](ARCHITECTURE-REVIEW-DECISIONS.md) | Which review recommendations were accepted, deferred or rejected. |
| [AUTONOMY.md](AUTONOMY.md) | Bots, handoffs, delegated workers, schedules, approval modes and their limits. |
| [BROWSER.md](BROWSER.md) | The agent's built-in browser: sessions, request policy, approvals at the network, agent guidance, bots' toolsets and validation. |
| [HTTP-PERIMETER.md](HTTP-PERIMETER.md) | Loopback session, per-route policy and browser origin rules. |
| [COMMAND-LIFETIME.md](COMMAND-LIFETIME.md) | Unix process groups, Windows Job Objects, managed servers, termination proof and uncertain operations. |
| [RUN-HEALTH.md](RUN-HEALTH.md) | Passive Spectre diagnostics, activity versus evidence, waits and limits. |
| [MODEL-COMPATIBILITY.md](MODEL-COMPATIBILITY.md) | Hardware fit checks, GGUF/runtime pairing, image projectors. |
| [THINKING-BUDGET.md](THINKING-BUDGET.md) | Low and Medium as per-request thinking budgets on local llama.cpp, the probe and the Laguna-XS measurements of the budgets and of the closing message in rounds with a tool. |
| [GOOGLE-WORKSPACE.md](GOOGLE-WORKSPACE.md) | Google account setup, grants and read tools. |
| [RESEARCH-NOTES.md](RESEARCH-NOTES.md) | Provenance of adapted research mechanisms versus paper claims. |
| [HARNESS-REVIEW.md](HARNESS-REVIEW.md) | Implementation review of the agent loop and remaining differences to the reference design. |
| [JEV-REVIEW-2026-09-23.md](JEV-REVIEW-2026-09-23.md) | How the optional Jev (TypeSafe) reviewer is used versus its documentation, twelve prioritized findings and a plan (Czech). |

## Proposals and reference material

- [REMOTE-LINUX-ROADMAP.md](REMOTE-LINUX-ROADMAP.md): next priority is subagent
  communication with Spectre and mixed-model reliability; then an independent
  backend, Linux ARM64/DGX Spark, mobile web and optional messaging adapters.

- [SPARK-ORCHESTRATOR-PROPOSAL.md](SPARK-ORCHESTRATOR-PROPOSAL.md): future
  coordinator design; [ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md)
  states which parts exist.
- [GOOGLE-WORKSPACE-PROPOSAL.md](GOOGLE-WORKSPACE-PROPOSAL.md): the broader
  Google design beyond the first implementation.
- [REVIEW-BRIEF.md](REVIEW-BRIEF.md): questions for independent review.
- [OPENBOT-NOTES.md](OPENBOT-NOTES.md): external notes, not implemented features.

## Dated reports

Latest: [2.2.0](RELEASE-2.2.0.md), [2.1.0](RELEASE-2.1.0.md),
[2.0.0](RELEASE-2.0.0.md). The [2.2.0 preview](RELEASE-2.2.0-preview.1.md)
records the earlier preview state; the stable 2.2.0 notes supersede it.

Earlier release notes: [1.0.0](RELEASE-1.0.0.md), [1.0.1](RELEASE-1.0.1.md),
[1.0.2](RELEASE-1.0.2.md), [1.0.3](RELEASE-1.0.3.md),
[1.0.4-rc.1](RELEASE-1.0.4-rc.1.md), [1.0.4](RELEASE-1.0.4.md),
[1.0.5](RELEASE-1.0.5.md), [1.0.6](RELEASE-1.0.6.md), [1.1.0](RELEASE-1.1.0.md), [1.2.0](RELEASE-1.2.0.md), [1.3.0](RELEASE-1.3.0.md), [1.4.0](RELEASE-1.4.0.md), [1.4.1](RELEASE-1.4.1.md), [1.4.2](RELEASE-1.4.2.md), [1.5.0](RELEASE-1.5.0.md), [1.6.0](RELEASE-1.6.0.md).

Validation and incident records, newest first:

- [JEV-TARGETED-CHECKS.md](JEV-TARGETED-CHECKS.md): claim/source pairing, advisory decisions, limits and next improvements (11 October 2026).
- [JEV-AUDIT-2026-10-11.md](JEV-AUDIT-2026-10-11.md): production metadata, review/evaluation defects, comparison with other evaluator designs, and the user's advisory-only decision.
- [ARM64-INSTALLER-FIX-2026-09-22.md](ARM64-INSTALLER-FIX-2026-09-22.md)
- [MIA-CONTEXT-FIX-2026-09-22.md](MIA-CONTEXT-FIX-2026-09-22.md)
- [MAIL-AND-ACTIVITY-FIX-2026-09-22.md](MAIL-AND-ACTIVITY-FIX-2026-09-22.md)
- [LOCAL-LAUNCHER-FIX-2026-09-22.md](LOCAL-LAUNCHER-FIX-2026-09-22.md)
- [LIVE-VALIDATION-2026-09-22.md](LIVE-VALIDATION-2026-09-22.md)
- [DESKTOP-VALIDATION-1.0.4-rc.1.md](DESKTOP-VALIDATION-1.0.4-rc.1.md)
- [LIVE-VALIDATION-2026-09-21.md](LIVE-VALIDATION-2026-09-21.md)

Raw proof files referenced by these reports live under the ignored `tests/.tmp`
directory on the machine that produced them; they are not part of the repository.
