# Documentation map

Two kinds of documents live here. **Living documents**, in this folder, describe how the application works now
and change with the code. **Dated documents**, in [reports/](reports/) and [releases/](releases/), record what was
built, tested, decided or released on a given day; they are evidence and history, not a description of current
behavior, and they are not edited later. When a living document and a dated one disagree, the living document wins,
and if it is wrong it gets corrected.

## Start here

- [ARCHITECTURE.md](ARCHITECTURE.md): how the system is built, the path of a request, where things live, how to add
  a tool, provider, route or setting, and a glossary.
- [DEVELOPMENT.md](DEVELOPMENT.md): setup, commands, tests, engineering rules and platform notes.
- [FEATURES.md](FEATURES.md): what the app does, for someone using it rather than building it.
- [TESTING.md](TESTING.md): tester guide for the installed desktop app.
- [RELEASING.md](RELEASING.md): building and publishing installers.

The current release is **2.5.0**: [release notes](releases/RELEASE-2.5.0.md),
[repair update of 9 November 2026](releases/RELEASE-2.5.0-REPAIR-2026-11-09.md) and
[tester guide](releases/TESTING-2.5.0.md).

## Living documents

| Document | Covers |
| --- | --- |
| [AUTONOMY.md](AUTONOMY.md) | Bots, handoffs, delegated workers, schedules, approval modes and their limits. |
| [CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md) | The coding coordinator and worker: dispatch, review and handback. |
| [CODING-VERIFICATION.md](CODING-VERIFICATION.md) | Automatic coding checks and project tests pinned at handoff. |
| [BROWSER.md](BROWSER.md) | The agent's built-in browser: sessions, request policy, approvals at the network, guidance and validation. |
| [CHROME-TAB-CONTROL.md](CHROME-TAB-CONTROL.md) | Pairing the user's Chrome and controlling its tab. |
| [HTTP-PERIMETER.md](HTTP-PERIMETER.md) | Loopback session, per-route policy and browser origin rules. |
| [COMMAND-LIFETIME.md](COMMAND-LIFETIME.md) | Windows Job Objects, termination proof and uncertain operations. |
| [RUN-HEALTH.md](RUN-HEALTH.md) | Passive Spectre diagnostics, activity versus evidence, waits and limits. |
| [SPECTRE-RECOVERY-BOUNDARY.md](reports/SPECTRE-RECOVERY-BOUNDARY-2026-11-05.md) | Where independent task recovery would begin and end (design, not implemented). |
| [JEV-EVIDENCE-WORKFLOW.md](JEV-EVIDENCE-WORKFLOW.md) | How Jev's findings lead to evidence reads and revised answers. |
| [JEV-OUTCOME-MEASUREMENT.md](JEV-OUTCOME-MEASUREMENT.md) | The layer that records Jev's decisions and their outcomes. |
| [MODEL-COMPATIBILITY.md](MODEL-COMPATIBILITY.md) | Hardware fit checks, GGUF/runtime pairing, image projectors. |
| [THINKING-BUDGET.md](THINKING-BUDGET.md) | Reasoning levels as per-request thinking budgets on local llama.cpp. |
| [SHARED-PROJECT-KNOWLEDGE.md](SHARED-PROJECT-KNOWLEDGE.md) | User-managed knowledge shared by all bots. |
| [TEAM-ACTIVITY-PANEL.md](TEAM-ACTIVITY-PANEL.md) | The Team, Browser and Code & files side panel. |
| [GOOGLE-WORKSPACE.md](GOOGLE-WORKSPACE.md) | Google account setup, grants and read tools. |
| [TAILSCALE.md](TAILSCALE.md) | Remote models over Tailscale. |
| [PORTABLE-FIXER.md](PORTABLE-FIXER.md) | The portable Fixer app on a USB drive. |
| [LINUX-PREVIEW.md](LINUX-PREVIEW.md), [MACOS-PREVIEW.md](MACOS-PREVIEW.md) | Building and running on Linux and macOS. |
| [WINDOWS-ARM64-RUNNER.md](WINDOWS-ARM64-RUNNER.md) | The Windows ARM64 CI runner. |
| [AGENT-BENCHMARK.md](AGENT-BENCHMARK.md) | The small agent benchmark (`npm run test:harness`). |
| [RESEARCH-NOTES.md](reports/RESEARCH-NOTES-2026-09-19.md) | Provenance of adapted research mechanisms versus paper claims. |

## Proposals and reference material

- [SPARK-ORCHESTRATOR-PROPOSAL.md](reports/SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md): a coordinator design (Czech);
  [the 22 September 2026 implementation state](reports/ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md) says which parts
  existed then.
- [GOOGLE-WORKSPACE-PROPOSAL.md](reports/GOOGLE-WORKSPACE-PROPOSAL-2026-09-21.md): the broader Google design beyond the first
  implementation.
- [REMOTE-LINUX-ROADMAP.md](reports/REMOTE-LINUX-ROADMAP-2026-10-30.md): an independent backend, Linux ARM64 hosting and mobile web.
- [OPENBOT-NOTES.md](reports/OPENBOT-NOTES-2026-09-21.md): external notes, not implemented features.

## Dated documents

- **[releases/](releases/)**: release notes and per-version tester guides, `RELEASE-<version>.md` and
  `TESTING-<version>.md`.
- **[reports/](reports/)**: reports, validations, audits, investigations and status logs, named
  `<TOPIC>-<YYYY-MM-DD>.md`. Notable ones:
  - [HARNESS-ARCHITECTURE-2026-11-10.md](reports/HARNESS-ARCHITECTURE-2026-11-10.md): the design record of the
    current harness (contract, checks, completion), with the measurements and live runs behind each rule (Czech).
    [HARNESS-SIMPLIFICATION-2026-11-09.md](reports/HARNESS-SIMPLIFICATION-2026-11-09.md) is its plan and
    [BASELINE-2026-11-09.md](reports/BASELINE-2026-11-09.md) the real-model baseline before it.
  - [TECHNICAL-HANDOFF-LOG.md](reports/TECHNICAL-HANDOFF-LOG.md): the development status log kept until
    November 2026.
  - Historical architecture snapshots of September and October 2026, superseded by
    [ARCHITECTURE.md](ARCHITECTURE.md): [ARCHITECTURE-REVIEW.md](reports/ARCHITECTURE-REVIEW.md) (Czech) with its
    appendices on [the harness](reports/ARCHITECTURE-HARNESS.md), [data and integrations](reports/ARCHITECTURE-DATA.md)
    and [desktop and local inference](reports/ARCHITECTURE-DESKTOP.md), and
    [the decisions taken on it](reports/ARCHITECTURE-REVIEW-DECISIONS.md).

Raw proofs from validation runs (screenshots, JSON) stay in the ignored `tests/.tmp` folder of the machine that
made them; reports quote them but cannot link them.
