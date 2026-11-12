# Relay AI 2.5.0-rc.1

This Windows release candidate focuses on finishing agent tasks reliably. It
consolidates task ownership, completion evidence, recovery and local-model
admission, and makes the displayed team state follow the recorded work.

## Task execution and recovery

- Spark keeps ownership while Mia implements and consultants return findings.
  Continuations retain the existing task, worker configuration and saved progress.
- Stop cancels the attempt and its owned work; continuing is an explicit user
  action. Settled failures no longer leave an unrelated chat permanently blocked.
- Provider retries, repeated-tool detection and stalled-run recovery share the
  task lifecycle. Progress means new evidence, not just more reasoning text.
- Compaction preserves current task requirements, delivered artifacts, review
  obligations and corrections. Temporary helper files are distinct from required
  deliverables, so deleting an explicitly temporary helper does not lose delivery.

## Checks that establish the result

- Browser acceptance supports exact rendered text, actual keyboard focus and
  horizontal overflow. Each scenario performs its own setup in an isolated page.
- Requested final reviewers inspect the current delivered source; an earlier
  review does not establish that a later version was reviewed.
- An owner can correct one failed self-authored browser check with a recorded
  reason. Goals, other checks and the old version remain; fresh verification and
  independent review are required. This does not authorize weakening user tests.
- Local llama.cpp tool schemas now place dependent optional fields in an order
  which lets Qwen include exact expected values after choosing an assertion.

## Local models, team UI and files

- Loopback inference is queued per backend/process, including aliases, with one
  active request by default. Delegation does not hold the parent's model slot.
  Waiting and cancellation are visible in chat and diagnostics. The model
  server still controls its allocated KV cache; this is not a GPU-wide scheduler.
- Team cards and stages reflect actual work and review, retain prior assignments
  and make selected-agent details collapsible. Output links distinguish browser
  previews, images, downloadable documents and source files.
- Spectre remains diagnostic: it observes activity and missing progress. It is
  not yet an independent supervisor able to restart a frozen backend.
- Image evidence tolerates settling Windows timestamps only after another
  identical, stable read. Changed bytes and replaced files remain rejected.
- Updated Next.js, MCP, image-processing and validation dependencies, including
  their affected transitive packages. The production dependency audit reports
  no known vulnerabilities at the release preparation checkpoint.

## Testing and known limits

Validation includes full regression suites, 30 native browser scenarios and real
three-bot tasks on both local Qwen and a hybrid team.
Both model configurations delivered the same correct file and passed seven
independent browser scenarios. These small trials do not establish general
accuracy gains from specialization or multi-hour reliability.

The previously unfinished coffee-site task also completed through normal
Continue with its original requirements retained; all 27 registered checks
passed. Ten separate Chrome scenarios checked its delivered page. Detailed
checkpoint results and limitations are recorded in the evidence document below.

Windows x64 has native runtime coverage. The Windows ARM64 package is cross-built;
architecture/payload checks do not replace a native ARM64 run. This release does
not include a newly validated macOS package. Existing macOS 2.4.0 downloads are
an older version. Windows installers are unsigned.

See the [tester guide](TESTING-2.5.0-rc.1.md),
[acceptance/review evidence](../reports/ACCEPTANCE-REVIEW-2026-11-04.md) and
[local inference measurements](../reports/LOCAL-INFERENCE-BUDGET-2026-11-04.md).

## Installation

Choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM. Close Relay before
installing and keep the existing installation folder. The application profile,
bots, chats and workspace remain separate from the application installation.
Verify **2.5.0-rc.1** in Settings > About after launching.

Windows installers, manifests, checksums and README are available on the
[GitLab release](https://gitlab-master.nvidia.com/istanek/relay-ai/-/releases/v2.5.0-rc.1)
and [GitHub prerelease](https://github.com/istanek/relay-ai/releases/tag/v2.5.0-rc.1).

## Also in this release

Bot memory and shared project knowledge, developed after 2.4.0, ship here for the first time:

- A finished run has a collapsed **Memory** footer showing what each participating bot saved, including working
  procedures. Bots recall relevant earlier notes and source-linked learned procedures for the current request; a
  reused procedure still needs fresh checks.
- In a bot's **Instructions → Memory & history**, **Shared project knowledge** holds conventions for every bot that
  works in the same folder, and a bot's workspace note can be shared there explicitly. Personal bot notes stay
  separate.

See [persistent bot memory](../reports/PERSISTENT-MEMORY-2026-11-01.md),
[shared project knowledge](../SHARED-PROJECT-KNOWLEDGE.md) and the
[runtime evaluation](../reports/MEMORY-EVALUATION-2026-11-02.md).
