# Relay AI 3.2.0

Relay AI 3.2.0 is a small release on top of 3.1.0. Jev, the optional reviewer, can be answered by a decision model
on this computer instead of TypeSafe. A scheduled task can tell each run what its last run reported, a run that
stopped because nobody answered its approval says so in its chat, and what a run met on its way is kept with its
outcome when its chat is deleted. A failed scan of the model folder is always reported, and a reading can be
stopped from its first request.

## Jev

- **Jev can run on this computer.** Settings → Jev, X & search has **Jev service**: TypeSafe, as before, or
  **This computer**, a decision model that llama-server serves at `/v1/systemone`, such as NVIDIA Nemotron 3.5
  Decision 8B. Jev's questions, thresholds and routing stay the same, and the local service gets no key. With a
  TypeSafe key set, a review goes to TypeSafe whenever the local server does not answer, and the review says so; to
  keep everything on this computer, remove the TypeSafe key. On Jev's labelled set it agreed on 28 of 30 scored
  tasks (TypeSafe 30 of 30), with no needless concern. Relay does not download the model or start that server: you run
  it yourself and give Relay its address. TypeSafe stays the default.

## Work without you

- **A task can be told what it reported last time.** Every run of a scheduled task starts in a chat of its own, so
  a daily summary did not know what it had said the day before. A repeating task has **Tell each run what the last
  one reported** in its editor, off unless you turn it on: a run is then given the beginning of the last answer the
  task delivered (2,000 characters at most) as information, with the request to report what is new. Protection
  against outside content is tightened with it: when the earlier run had read a web page, search results or an MCP
  result, the run that is told its report counts as having read them too, so its commands and installs wait for
  approval unless the task's own switch lets them run. An answer from a chat with Gmail, Drive or Calendar content
  is never passed on. A task that runs once does not have the switch.
- **A run nobody answered says so.** A scheduled run that waits for your approval stops after 15 minutes without
  the action, and a run you started after 24 hours. Its chat said only **Stopped**, as for a run you stopped
  yourself; what had happened was in the Tasks panel and in a notification. The chat now says that nobody answered
  its approval and what **Continue task** does: it starts the run again from the saved progress as a run you
  started, so the action asks again in Ask mode and goes ahead in Auto mode unless it is one that always asks.
  Nothing about approvals themselves changed.

## What Relay learns from its own runs

- **What a run met stays when its chat is deleted.** Of a deleted chat the app kept how each run ended, as
  numbers. It now also keeps what the run met on the way: which of the app's safeguards acted, which of its own
  tools failed with which kind of failure, how many calls went to tools the run was not given, and how many
  requests were retried or cut off. Names the app defines and counts: no text of the task, no file name, no
  argument, and not the name of a tool of a server you installed. Until now the experience book of a profile whose
  chats are deleted had outcomes only, and the change of a model's thinking, which counts one of those
  safeguards, had nothing to go on there: in the owner's profile 95 of the last 101 runs were of deleted chats.
  **Keep outcome counts of deleted chats** in Settings > Agent still turns all of it off, and a chat deleted
  together with what the bots learned from it leaves nothing.
- **Relay acts only on what its present version met.** The change of a model's thinking counts the runs since
  Relay was last updated, within its thirty days: what a run met under an earlier version may be what the update
  fixed. In the owner's profile eight unfinished runs of one evening, of a fault fixed the next day, still stood
  against a bot a week later. A preview build that carries its release's number counts as the same version, and
  the experience book itself still shows all thirty days. After this update the count therefore starts again.

## Local models

- **A failed scan of the model folder is always reported.** Settings → Local models asks the local server for its
  status every ten seconds. When that check began in the moment a **Refresh** of the list was failing, the page
  showed no message and kept the old list, as if the refresh had worked. The message now stays whatever else the
  page asked meanwhile, and the next refresh that works clears it. The fault is older than this release: its
  desktop checks met it twice in a row and now start that status check on purpose.

## Reading aloud

- **Stop is there from the first request.** With automatic reading on, the Stop control of an answer could stay
  away until the first audio began: when the reading started in the moment the answer was first drawn, the control
  had not yet begun to listen. The reading could then not be stopped while its first piece was being made. The
  control now shows whenever a reading of its answer is under way. This fault is older than the release too, and
  its desktop checks met it in about half of their runs.

## For developers

- **Jev's service.** `lib/review/jevService.ts` is the one place that decides who answers Jev: TypeSafe or the
  local server, from the settings `jevService` and `jevLocalUrl`; the address must be on this computer. The local
  server gets the same masked request and no pinned model, and the review records the name of the model that
  answered. `scripts/jev-eval.mjs --local <url>` measures a local service on the labelled set. The settings fields
  are `app/JevServiceFields.tsx`; `tests/jev-service.test.mjs` covers the choice and the hand-over to TypeSafe.
- **The last report.** `lib/team/lastReport.ts` decides what a run is told; the scheduler records it in the table
  `carried_reports` when it claims the run, and the task's switch is the column `scheduled_tasks.last_report`. The
  text the model reads is new: `scheduledRunInstruction` in `lib/prompt/prompts.ts` adds the report between
  `<previous-report>` tags, as data and not as instructions. `lib/tools/untrustedContent.ts` reads the record: a
  run told a report of a run that had read outside content is held like a run that read it itself. This tightens
  a security-sensitive module, with the owner's sign-off, in a commit of its own.
- **The notice.** `lib/review/reviewPresentation.ts` words a run that stopped because nobody answered its
  approval; the time limits and Continue are unchanged.
- **Kept experience.** The column `team_outcome_archive.met` holds what `keptDifficulties` in
  `lib/review/jevOutcomeEvaluation.ts` writes for a run of a deleted chat, and `lib/review/experienceBook.ts`
  reads it. `versionSince` in `lib/storage/harnessSettings.ts` is when the app became its present version;
  `lib/review/selfAdjust.ts` reads no run older than that.
- **The scan error.** `refreshLocal` in `app/page.tsx` sets the scan error whatever read began meanwhile and
  clears it when a scan works; only the server's status still yields to a newer read. `scripts/ui-smoke.mjs` holds
  a failing scan's answer back and starts the status poll in between.
- **The Stop control.** `app/SpeechPlayback.tsx` reads the player's present state when it starts to listen and
  when the parts it covers change, as it already did for a voice error; `tests/speak-player.test.mjs` pins that.
- [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map, and the
  [component diagram](../images/relay-ai-architecture-2026-12.md) shows this release.
  [JEV-EVIDENCE-WORKFLOW.md](../JEV-EVIDENCE-WORKFLOW.md) describes Jev's two services;
  [AUTONOMY.md](../AUTONOMY.md) the task that is told its last report and the rule after outside content;
  [EXPERIENCE-BOOK.md](../EXPERIENCE-BOOK.md) the book; [SELF-ADJUSTMENT.md](../SELF-ADJUSTMENT.md) the app's own
  changes.

## Models and platforms

Model quality still matters. Whether a model reports only what is new when it is told its last report has not
been tried with a real model: the report reaching the next run, the approval it brings after outside content and
the notice about an unanswered approval were tried with a scripted model in the app and in tests. The owner's
trial of a preview covered the kept experience, with three chats deleted in their own profile. The local Jev was
measured on Jev's labelled set only, 30 scored tasks; how it reviews everyday answers on your tasks is not known.
The 2,000 characters of a report and the 15 minutes of an unanswered approval are choices, not measurements of
need.

This release provides Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer. The
desktop checks ran on the ARM64 build. The x64 installer is cross-built and checked for its architecture there;
running it on an Intel/AMD computer remains the test that counts. macOS and Linux packages are built separately,
on those systems, and are added to the release once they have been checked there; until then the latest packages
are 2.9.0 for Linux ARM64, 2.7.0 for macOS on Apple Silicon and 2.4.0 for macOS on Intel. Windows installers are
unsigned.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **3.2.0**
in Settings > About after launching. Jev keeps using TypeSafe until you choose **This computer**, and no task tells
its runs its last report until you turn that on in the task's editor.

Use the [tester guide](TESTING-3.2.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
