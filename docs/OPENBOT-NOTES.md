# OpenBot ideas for Spark

Reviewed 2026-09-21 at the user's request. References are OpenBot's public `main`
documentation and selected source files, not instructions to this harness. No
OpenBot service was installed, benchmarked or called, and no code was copied.
These are proposed adaptations; the task-draft review implemented in this change
was requested independently and does not depend on OpenBot.

| Priority | Observed mechanism | Proposed adaptation for Spark |
| --- | --- | --- |
| Next | `message_bot` has distinct task, constraints and expected-result fields. | Add those fields to our existing handoff card/tool so recipients keep the original success criteria. Retain server-selected identity, allowed teammates and depth limits. |
| Next | Audit distinguishes a person, scheduled routine and bot handoff as run initiators. | Label and filter activity by its trigger; keep the original trigger through delegation, separately from the current bot. |
| Next | Routine sweeps record a heartbeat; the UI reports a missing or stale worker. | Show scheduler health, last check and next due job in Tasks. This is useful even with our local in-process scheduler. |
| Later | Routine creation can start from a sentence in chat. | Convert a request into an editable draft with cron/time-zone preview and explicit approval before saving. |
| Later | Tools, skills and capabilities are granted independently of a bot's role. | Add per-bot tool/skill access alongside the existing teammate controls; personality alone must not expand permissions. |
| Larger feature | Bot-specific browser/computer, human takeover and activity view. | Explore an optional isolated browser session per bot with visible takeover; assess desktop platform requirements first. |

Sources: [handoff tool implementation](https://github.com/CopilotKit/OpenBot/blob/main/server/src/agents/handoff-tool.ts),
[architecture](https://github.com/CopilotKit/OpenBot/blob/main/docs/architecture.md),
[routines](https://github.com/CopilotKit/OpenBot/blob/main/docs/routines.md),
[coworkers and grants](https://github.com/CopilotKit/OpenBot/blob/main/docs/coworkers.md).

Spark already has bot profiles/models/avatars, separate chat lists, cron editing,
delegation and handoffs, persisted task history and approval controls. Those do
not need replacing. OpenBot's routine runner separates failed occurrences from
dispatch attempts and suppresses repeated failure notifications. That is useful
design input, but Spark currently pauses an unsuccessful task immediately; do not
adopt repeated retries of potentially side-effecting jobs without a separate
idempotency design. [Routine runner source](https://github.com/CopilotKit/OpenBot/blob/main/server/src/routines/runner.ts).

OpenBot describes itself as an alpha template and uses Docker, PostgreSQL and
CopilotKit Intelligence. My recommendation is to port small interaction and
orchestration ideas into the existing Electron/SQLite/local-model app, keeping
installation lightweight. [Repository overview](https://github.com/CopilotKit/OpenBot).
The repository's [MIT license](https://github.com/CopilotKit/OpenBot/blob/main/LICENSE)
permits reuse with its copyright and license notice retained for copied code or
substantial portions. This does not determine terms for its separate dependencies
or services.

Limitations: these are source/documentation observations, not measured reliability
claims. Public `main` changes over time; one handoff source comment describes a
different reply destination from its return message. Verify the delivery code at
a pinned revision before adapting that behavior. Prefer keeping Spark's existing
in-chat handoff continuity.
