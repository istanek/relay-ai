# RTX SPARK AI 1.0.5

Windows release built from the `refactor/architecture-hardening` work of
2026-09-22 and 2026-09-23: the agent loop split into reviewable modules, a
measured Jev review, bots that schedule their own tasks, and the demo team of
bots shipped as the default configuration.

## What changed

- **Bots schedule their own tasks.** A bot asked for recurring work (for
  example an hourly X.com check) proposes a scheduled task; the chat shows a
  confirmation card with the owner, timing, first run, model and the complete
  prompt. Create task puts it into that bot's Tasks; Don't schedule returns the
  decline to the model and the run continues. Any bot owns its schedules; a
  schedule is never a reason to hand the conversation to Spark. Delegated
  workers cannot schedule.
- **Handoff views start where the recipient took over.** After a transfer the
  recipient's chat shows the request that led to the transfer and its own work;
  earlier turns stay in the sender's history behind the banner button, whatever
  bot their rows carry. The sender's view keeps its own turns.
- **Jev review measured, not assumed.** The reviewer now answers typed
  questions (does the answer provide the outcome, explain a blocker or neither;
  is each acceptance criterion met, unmet or not shown), with confidence. Ten
  named coverage gaps replace one "excerpted" flag; only gaps that could change
  a decision limit the verdict, so an omitted image or a trimmed older message
  no longer blocks a supported result. Sources whose text tries to steer the
  reader are flagged as advisory. Dates are compared in code, not by the model.
  The model is pinned to `jev-1.13.0`; an outage leaves a completed run
  completed. The routing thresholds were measured on a labelled set of 40 tasks
  (31 Czech): the completion flag decides from 0.80 (0.85 when tool results
  were shortened), the clear band ends at 0.30, a negative choice withdraws the
  answer from confidence 0.75; agreement 78/80 on two passes. Long tool results
  keep the lines that name a failure when excerpted, so a FAIL in the middle of
  a long log is what the reviewer sees. The receipt shows the decision per
  criterion first and the figure second, plus a line naming what was shortened.
- **Every bot learns.** Per-bot lessons are saved after completed runs for
  every bot, not only Spark; a bot can retire a stale note with a quoted
  reason. The memory tool reports what it saved.
- **Auto mode has a floor.** Commands that end other processes, delete outside
  the workspace, touch power, disks or the registry, or rewrite Git history
  pause for approval even in Auto mode; ordinary build and cleanup commands keep
  running unattended.
- **Local models with strict grammars.** llama.cpp servers that reject the
  tool catalog's counted schema bounds receive a bound-free projection;
  validation of the actual arguments is unchanged. Verified live on
  Qwen3-Coder-Next.
- **Diagnostics.** The server writes JSON lines to `<profile>\logs\spark-chat.log`,
  including which database file it opened, approvals requested and decided,
  review rejections and tool failures. The GitLab pipeline runs the test suite
  and type check on every push.
- **Demo team included.** The installer ships the author's bot team, including
  avatars, personalities, teammate links and handoff permissions, as the default
  configuration of a fresh profile. No API keys, connection URLs, chats or
  tasks are included; bots inherit the app's default connection until a
  connection is configured in Settings. An existing profile keeps its own bots.
- **Under the hood.** `lib/llm.ts` shrank to the loop itself; state records,
  budget and recovery guards, handoff, tool dispatch and completion gates live
  in `lib/runLoop*.ts`; the chat page's per-conversation view state is one
  reducer. Standalone UI scripts bootstrap the desktop session themselves.

## Downloads and continuing on another computer

Separate unsigned Windows installers:

- `RTX-Spark-AI-1.0.5-windows-x64-setup.exe` — Intel/AMD Windows.
- `RTX-Spark-AI-1.0.5-windows-arm64-setup.exe` — Windows on ARM.
- `SHA256SUMS.txt` and payload manifests for both architectures.

Close Spark before installing. Existing profile data is preserved by the
installer, including bots that were configured earlier. Installation on another
computer requires that computer's model connection and account setup;
credentials, chat history and model weights are not part of the source
repository or installer.

Start development from the [technical handoff](TECHNICAL-HANDOFF.md).

## Verification and limits

_Filled in when the installers are built: test count, type check, build IDs,
payload manifests and SHA-256 checksums._

Known limits carried into this release:

- Windows packages remain unsigned test distributions; no macOS binaries.
- The Jev thresholds were measured on a synthetic labelled set. The author's
  own stored judgments (16, from the previous question wording) were exported
  but not yet labelled; a second calibration against real runs is pending.
- An honest report of two disagreeing research sources still lands in
  "inconclusive" (research grounding 0.77). Per-source research checks are the
  planned remedy.
- The tool catalog and system instructions take about 12.3k tokens; models
  with a 16k context keep roughly 4k tokens for output.
