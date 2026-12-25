# Documentation map

Two kinds of documents live here. **Living documents**, in this folder, describe how the application works now
and change with the code. **Dated documents**, in [reports/](reports/) and [releases/](releases/), record what was
built, tested, decided or released on a given day; they are evidence and history, not a description of current
behavior, and their findings are not rewritten later. When a living document and a dated one disagree, the living
document wins, and if it is wrong it gets corrected.

Living documents are in English. Some dated reports are in Czech; this page marks them, and the Czech harness
reports open with an English abstract.

## Start here

- [ARCHITECTURE.md](ARCHITECTURE.md): how the system is built, the path of a request, where things live, how to add
  a tool, provider, route or setting, and a glossary.
- [HARNESS.md](HARNESS.md): the entry point for the agent harness, described end to end: the task contract and its
  checks, the roles, the run loop and its recoveries, completion, verification, coding orchestration and Jev.
- [DEVELOPMENT.md](DEVELOPMENT.md): setup, commands, tests, engineering rules and platform notes.
- [FEATURES.md](FEATURES.md): what the app does, for someone using it rather than building it.
- [TESTING.md](TESTING.md): tester guide for the installed desktop app.
- [RELEASING.md](RELEASING.md): building and publishing installers.
- [../tests/README.md](../tests/README.md) and [../scripts/README.md](../scripts/README.md): how the test suite is
  organized and what each development script is for.

The current release is **3.6.0**: [release notes](releases/RELEASE-3.6.0.md) and
[tester guide](releases/TESTING-3.6.0.md). [releases/README.md](releases/README.md) lists every release.

## Living documents

| Document | Covers |
| --- | --- |
| [AUTONOMY.md](AUTONOMY.md) | Bots, handoffs, delegated workers, schedules, approval modes and their limits. |
| [CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md) | The coding coordinator and worker: selection, dispatch and batches, the handback and the review gate. |
| [CODING-VERIFICATION.md](CODING-VERIFICATION.md) | Project checks: how they are found, named and pinned at handback, and the command preflight on Windows. |
| [BROWSER.md](BROWSER.md) | The agent's built-in browser: sessions, request policy, approvals at the network and the `browser` tool. |
| [CHROME-TAB-CONTROL.md](CHROME-TAB-CONTROL.md) | Pairing the user's Chrome and controlling its tab. |
| [HTTP-PERIMETER.md](HTTP-PERIMETER.md) | Loopback session, per-route policy, the native HTML verifier and `fetch_page`. |
| [COMMAND-LIFETIME.md](COMMAND-LIFETIME.md) | Windows Job Objects, termination proof, background commands and uncertain operations. |
| [RUN-HEALTH.md](RUN-HEALTH.md) | Spectre: run diagnostics, the independent observer process, activity versus evidence, and its limits. |
| [JEV-EVIDENCE-WORKFLOW.md](JEV-EVIDENCE-WORKFLOW.md) | What Jev is sent, how its verdict routes a run, the recovery flow, and when it is not asked. |
| [JEV-OUTCOME-MEASUREMENT.md](JEV-OUTCOME-MEASUREMENT.md) | The layer that records Jev's decisions and their outcomes. |
| [TEAM-OUTCOMES.md](TEAM-OUTCOMES.md) | The read-only report of how each bot and model did, by role and kind of task. |
| [EXPERIENCE-BOOK.md](EXPERIENCE-BOOK.md) | What the recorded runs came to for each bot on each model and what they met on the way: guards, failed calls, tools a bot lacks. |
| [SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md) | What Relay changes by itself from the experience book, how you are told, and how a change goes back: Undo, your own choice, or Relay itself when runs end worse. |
| [MODEL-COMPATIBILITY.md](MODEL-COMPATIBILITY.md) | Hardware fit checks, GGUF/runtime pairing, image projectors. |
| [THINKING-BUDGET.md](THINKING-BUDGET.md) | Reasoning levels as per-request thinking budgets on local llama.cpp. |
| [SHARED-PROJECT-KNOWLEDGE.md](SHARED-PROJECT-KNOWLEDGE.md) | User-managed knowledge shared by all bots. |
| [TEAM-ACTIVITY-PANEL.md](TEAM-ACTIVITY-PANEL.md) | The Team, Browser and Files side panel. |
| [GOOGLE-WORKSPACE.md](GOOGLE-WORKSPACE.md) | Google account setup, grants and read tools. |
| [TAILSCALE.md](TAILSCALE.md) | Remote models over Tailscale. |
| [PORTABLE-FIXER.md](PORTABLE-FIXER.md) | The portable Fixer app on a USB drive. |
| [LINUX-PREVIEW.md](LINUX-PREVIEW.md), [MACOS-PREVIEW.md](MACOS-PREVIEW.md) | Building and running on Linux and macOS. |
| [WINDOWS-ARM64-RUNNER.md](WINDOWS-ARM64-RUNNER.md) | The Windows ARM64 CI runner. |
| [AGENT-BENCHMARK.md](AGENT-BENCHMARK.md) | The small agent benchmark: task, reliability (`npm run test:harness`) and team suites. |

[images/](images/) holds the pictures the documents use: the component diagram shown in the root README, as of
release 3.6.0 (25 December 2026) with [notes on reading it](images/relay-ai-architecture-2026-12.md), and
the [architecture overview of 1.0.6](images/architecture-overview-1.0.6.svg), kept as history.

## Dated documents

### Releases

[releases/](releases/) holds the release notes and per-version tester guides, `RELEASE-<version>.md` and
`TESTING-<version>.md`. [releases/README.md](releases/README.md) is their index, newest first, with a section on
what the source contains that the latest release does not.

### Reports

[reports/](reports/) holds reports, validations, audits, investigations, proposals and status logs, named
`<TOPIC>-<YYYY-MM-DD>.md`. Reports written before this rule keep their original names; the table at the end of this
section gives their dates.

**The harness**, newest first:

- [TERMINAL-BENCH-2026-12-23.md](reports/TERMINAL-BENCH-2026-12-23.md): 3.4.0 beside 3.3.0 on nine tasks of
  Terminal-Bench 2.0 with a real model, 20 and 15 of 27 runs passed (not a significant difference); the five findings
  about Relay with a proposed change for each, and which of them is already changed.
- [LIVE-RUNS-2026-11-25.md](reports/LIVE-RUNS-2026-11-25.md): twelve coding tasks on the four builds between 2.7.0
  and 2.8.0 with real local models; what each run showed and the change it led to, what writing a page's checks
  after the page measured, what was proposed and dropped, and what is left.
- [LIVE-RUN-2026-11-20.md](reports/LIVE-RUN-2026-11-20.md): two tasks on the 2.7.0 builds with a real model; the
  hole in the contract tools' answers that the first found and 2.7.0 closed, and the seven findings of the second
  that were left for 2.8.0, with the place in the code and a proposed direction for each.
- [UI-CHECKS-2026-11-12.md](reports/UI-CHECKS-2026-11-12.md): the first group run of the UI checks since
  2026-10-10, before the 2.6.0 release: 25 of 63 failed, the defects of the application behind them and the checks
  that had gone stale, with the commit behind each; then the checks that take a release stage, and what was observed
  on the way and fixed.
- [LIVE-RUN-2026-11-12.md](reports/LIVE-RUN-2026-11-12.md): one team task on the 2.6.0 build with real models,
  66 minutes and two Continues; the eight findings and the change made for each; and a second run, of another task
  on the changed build, with the three things it showed.
- [HARNESS-AUDIT-2026-11-11.md](reports/HARNESS-AUDIT-2026-11-11.md) (Czech; in English as
  [HARNESS-AUDIT-EN-2026-11-11.md](reports/HARNESS-AUDIT-EN-2026-11-11.md)): four audits of the harness (contract
  and verification, the run loop and how a run ends, delegation and tool gates, efficiency in live runs) and which
  findings were fixed.
- [HARNESS-ARCHITECTURE-2026-11-10.md](reports/HARNESS-ARCHITECTURE-2026-11-10.md) (Czech, English abstract): the
  design record of the current harness (contract, checks, completion), with the measurements and live runs behind
  each rule.
- [HARNESS-SIMPLIFICATION-2026-11-09.md](reports/HARNESS-SIMPLIFICATION-2026-11-09.md) (Czech, English abstract):
  the proposal that rewrite followed.
- [BASELINE-2026-11-09.md](reports/BASELINE-2026-11-09.md) (Czech, English abstract): the real-model baseline
  measured before the rewrite.

**Proposals and design notes.** They record the designs and ideas of their day, not what the code does now:

- [SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md](reports/SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md) (Czech): a
  coordinator design; [ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md](reports/ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md)
  (Czech) says which parts existed the next day.
- [GOOGLE-WORKSPACE-PROPOSAL-2026-09-21.md](reports/GOOGLE-WORKSPACE-PROPOSAL-2026-09-21.md): the broader Google
  design beyond the first implementation.
- [REMOTE-LINUX-ROADMAP-2026-10-30.md](reports/REMOTE-LINUX-ROADMAP-2026-10-30.md): an independent backend, Linux
  ARM64 hosting and mobile web.
- [SPECTRE-RECOVERY-BOUNDARY-2026-11-05.md](reports/SPECTRE-RECOVERY-BOUNDARY-2026-11-05.md): where independent
  task recovery would begin and end.
- [OPENBOT-NOTES-2026-09-21.md](reports/OPENBOT-NOTES-2026-09-21.md): ideas from a review of the OpenBot project,
  as proposed adaptations.
- [RESEARCH-NOTES-2026-09-19.md](reports/RESEARCH-NOTES-2026-09-19.md): provenance of adapted research mechanisms
  versus paper claims.

**History of living documents.** Validation records and dated sections that used to sit inside a living document
are reports named after it:
[AUTONOMY-VALIDATION-2026-10-28.md](reports/AUTONOMY-VALIDATION-2026-10-28.md),
[BROWSER-VALIDATION-2026-10-02.md](reports/BROWSER-VALIDATION-2026-10-02.md) and
[BROWSER-TOOL-SCHEMA-2026-11-11.md](reports/BROWSER-TOOL-SCHEMA-2026-11-11.md),
[CHROME-EXTENSION-CHANGES-2026-10-21.md](reports/CHROME-EXTENSION-CHANGES-2026-10-21.md),
[CODING-ORCHESTRATION-HISTORY-2026-11-06.md](reports/CODING-ORCHESTRATION-HISTORY-2026-11-06.md),
[COMMAND-LIFETIME-VALIDATION-2026-09-22.md](reports/COMMAND-LIFETIME-VALIDATION-2026-09-22.md),
[GOOGLE-WORKSPACE-VALIDATION-2026-09-21.md](reports/GOOGLE-WORKSPACE-VALIDATION-2026-09-21.md),
[JEV-EVIDENCE-WORKFLOW-2026-10-22.md](reports/JEV-EVIDENCE-WORKFLOW-2026-10-22.md),
[LINUX-PREVIEW-VALIDATION-2026-11-09.md](reports/LINUX-PREVIEW-VALIDATION-2026-11-09.md),
[MACOS-PREVIEW-TRANSFER-2026-10-21.md](reports/MACOS-PREVIEW-TRANSFER-2026-10-21.md),
[MODEL-COMPATIBILITY-VALIDATION-2026-09-22.md](reports/MODEL-COMPATIBILITY-VALIDATION-2026-09-22.md),
[PORTABLE-FIXER-VALIDATION-2026-10-14.md](reports/PORTABLE-FIXER-VALIDATION-2026-10-14.md),
[SHARED-PROJECT-KNOWLEDGE-VALIDATION-2026-11-02.md](reports/SHARED-PROJECT-KNOWLEDGE-VALIDATION-2026-11-02.md) and
[THINKING-BUDGET-MEASUREMENTS-2026-10-01.md](reports/THINKING-BUDGET-MEASUREMENTS-2026-10-01.md).

**Audits.** [reports/audits/](reports/audits/) holds the three audits of 3 November 2026:
[execution architecture](reports/audits/2026-11-03-execution.md),
[task views and ownership](reports/audits/2026-11-03-task-views.md) and
[tool lifecycle and workspace ownership](reports/audits/2026-11-03-tools-lifecycle.md).

**Reports without a date in the name.** Where a report does not state its date, the date is that of the commit
that added it.

| Report | Date | Language | Topic |
| --- | --- | --- | --- |
| [TECHNICAL-HANDOFF-LOG.md](reports/TECHNICAL-HANDOFF-LOG.md) | to 2026-11-10 | English | The development status log kept until November 2026 |
| [RELEASE-VALIDATION-2.5.0-rc.1.md](reports/RELEASE-VALIDATION-2.5.0-rc.1.md) | 2026-11-04 | English | Validation of 2.5.0-rc.1 |
| [ARCHITECTURE-HARNESS.md](reports/ARCHITECTURE-HARNESS.md) | 2026-11-03 | Czech | Appendix to the architecture review: the harness as it then was |
| [ARCHITECTURE-REVIEW.md](reports/ARCHITECTURE-REVIEW.md) | 2026-10-21 | Czech | Architecture review, superseded by [ARCHITECTURE.md](ARCHITECTURE.md) |
| [NEXT-ROUND.md](reports/NEXT-ROUND.md) | 2026-10-20 | English, one Czech section | A backlog of what to do next |
| [SHARED-SCREEN-TEST-PLAN.md](reports/SHARED-SCREEN-TEST-PLAN.md) | 2026-10-20 | English | Test plan for the shared screen and window control |
| [JEV-ASSISTANCE.md](reports/JEV-ASSISTANCE.md) | 2026-10-16 | English | Jev assistance in 2.1.0 |
| [FOCUSED-CHAT-PREVIEW.md](reports/FOCUSED-CHAT-PREVIEW.md) | 2026-10-14 | English | The Focused chat preview |
| [JEV-TARGETED-CHECKS.md](reports/JEV-TARGETED-CHECKS.md) | 2026-10-11 | English | Targeted source checks |
| [PLAN-1.2.0-cs.md](reports/PLAN-1.2.0-cs.md) | 2026-10-05 | Czech | Plan for 1.2.0 |
| [ARCHITECTURE-REVIEW-DECISIONS.md](reports/ARCHITECTURE-REVIEW-DECISIONS.md) | 2026-09-22 | Czech | Decisions taken on the external reviews |
| [DESKTOP-VALIDATION-1.0.4-rc.1.md](reports/DESKTOP-VALIDATION-1.0.4-rc.1.md) | 2026-09-22 | English | Desktop validation of 1.0.4-rc.1 |
| [HARNESS-REVIEW.md](reports/HARNESS-REVIEW.md) | 2026-09-22 | English | Harness integration review |
| [ARCHITECTURE-DATA.md](reports/ARCHITECTURE-DATA.md) | 2026-09-21 | English | Appendix: persistence, memory and service boundaries |
| [ARCHITECTURE-DESKTOP.md](reports/ARCHITECTURE-DESKTOP.md) | 2026-09-21 | English | Appendix: desktop, UI and local inference |
| [REVIEW-BRIEF.md](reports/REVIEW-BRIEF.md) | 2026-09-21 | Czech | Brief for an independent architecture review |

**Other reports in Czech:**
[OVERNIGHT-CODING-2026-11-05.md](reports/OVERNIGHT-CODING-2026-11-05.md),
[HARNESS-RELIABILITY-AUDIT-2026-11-03.md](reports/HARNESS-RELIABILITY-AUDIT-2026-11-03.md),
[MORNING-CHECK-2026-11-02.md](reports/MORNING-CHECK-2026-11-02.md),
[ARCHITECTURE-IMPLEMENTATION-2026-10-22.md](reports/ARCHITECTURE-IMPLEMENTATION-2026-10-22.md),
[ARCHITECTURE-VALIDATION-2026-10-22.md](reports/ARCHITECTURE-VALIDATION-2026-10-22.md),
[JEV-REVIEW-2026-09-23.md](reports/JEV-REVIEW-2026-09-23.md) and
[LIVE-VALIDATION-2026-09-22.md](reports/LIVE-VALIDATION-2026-09-22.md).
[DEVELOPMENT-STATUS-2026-10-21.md](reports/DEVELOPMENT-STATUS-2026-10-21.md) is English with Czech passages. Every
other report is in English, and so is every release note except
[RELEASE-1.0.4-rc.1.md](releases/RELEASE-1.0.4-rc.1.md).

Raw proofs from validation runs (screenshots, JSON) stay in the ignored `tests/.tmp` folder of the machine that
made them; reports quote them but cannot link them.
