# Persistent bot memory — 1 November 2026

Implementation on `feat/persistent-learning`, based on Relay AI 2.4.0
(`d3c488b07027`). This is a local source change, not a published release or a
model-training system.

## What changed

Each finished run has a separate collapsed **Memory** footer, outside Run
details. It includes the root bot and delegated/coding children. Expanding it
shows the actual notes written (including updates), proposed procedures and
retired notes, grouped by bot name. It distinguishes pending extraction,
no new lessons, disabled learning, protected account history, interrupted
learning and extraction failure. Old runs without records say so.

Writes are captured at `putAgentMemory`, not inferred from the model's answer.
The footer retains the content as written during that run; later note edits do
not rewrite that historical record. The profile remains the view of current
memory. Supplied context is shown separately and is not claimed to prove that
the model used every note.

## Recall and prompt-cache behavior

- The latest user request, rather than the conversation's first request, ranks
  this bot's global and current-workspace notes.
- Local ranking folds accents and weights exact terms by frequency, with a
  lower score for prefixes. It does not call an embedding service.
- Newly relevant older notes are added to the current run block, preserving the
  frozen conversation head when they fit. Entire JSON records are retained
  within the existing 3,800-character run-memory budget; an oversized record is
  left in storage rather than cut in half.
- **Find related memories by meaning** is a per-bot opt-in in its memory
  settings. It sends up to 48 short candidate excerpts to that bot's configured
  model, requests at most eight selections and falls back to local search on a
  1.8-second deadline. It is disabled by default to avoid added model calls.
- Selection cannot add IDs absent from current scoped storage. Concurrent
  forgetting or disabling semantic recall is checked after the model responds.
- Forgotten notes and archived or superseded procedure references invalidate
  the affected historical prompt blocks. Context-budget projection remains in
  place; recall does not enlarge the model's context window.

## Learning after completion

Extraction is optional background work after durable task completion and
workspace ownership release. The next user request and Stop take priority,
including learning jobs belonging to already completed child runs.

Each bot learns only from its own source rows. Completed runs can produce
workspace/method lessons, explicit durable user corrections, and observed
failures. Failed runs can contribute failure observations; the saved text
contains the actual quoted error and explicitly leaves its cause/remedy
unconfirmed. Stopped and budget-exhausted runs do not start extraction.
Recurring scheduled tasks retain their existing history-only policy.

The existing per-bot automatic-learning switch still applies. Google-derived
conversations remain excluded. Every accepted lesson requires an exact
supporting quote and passes existing masking/note validation. User-authored
notes are not retired automatically. Extraction is limited to three lessons
and one procedure proposal per bot/run, with bounded input and a 45-second
background deadline. This is not a guarantee that every run yields a lesson.
If extraction returns malformed JSON, one formatting repair is allowed within
that same deadline. Repaired proposals still have to match the original source
evidence; the formatting response is not itself evidence.

## Learned procedures

Procedures are scoped to bot + canonical workspace, carry source message
quotes, source run, platform and architecture, and have append-only revisions.
A source is marked **Source checks passed** only when the completed run has a
fresh successful receipt with nonempty passing checks and matching recorded
`verify_task` results from that bot. The tool result omits `checkedAt` in normal
operation; freshness is established from the receipt and run interval.

That status describes the source run, not the correctness of every
generalization. Each reuse requires fresh checks. Candidates and archived
procedures are not automatically recalled. Applicable procedures appear in a
small task-specific catalog and can be read through `read_skill` with
`learned:<id>`; this does not install or execute code.

The bot profile exposes steps, checks, evidence, source and revision, with
Archive/Restore using optimistic concurrency. Archive disables recall; restore
appends another revision. Removing the source run disables recall. Choosing
to forget a deleted chat's learned memories deletes its procedures/revisions
as well, including when rewriting selected local backups.

Opt-in Obsidian task snapshots include the bot's procedures as well as its
notes/history. This remains an independent snapshot, not two-way synchronization.

## Storage and modules

| Area | Implementation |
| --- | --- |
| Local/semantic selection | `lib/memoryRanking.ts`, `lib/memoryRecall.ts` |
| Frozen head and current-task additions | `lib/promptHead.ts`, `lib/llm.ts` |
| Evidence extraction and background ownership | `lib/learning.ts`, `lib/runLearning.ts`, `lib/execution.ts` |
| Procedure lifecycle | `lib/learnedProcedures.ts` |
| Root/child membership | `lib/runFamily.ts` |
| Visible run footer | `app/MemoryActivity.tsx`, authenticated read-only `/api/runs/:id/memory` |
| Tables | `agent_procedures`, `agent_procedure_versions`, `agent_memory_activity` |

The schema additions are additive. Activity rows cascade with runs; procedure
source references become null on ordinary source deletion. Existing notes,
journals, settings and conversation data are retained.

## Validation and limits

Regression coverage is in `tests/persistent-learning.test.mjs`, alongside
the existing learning, bot-memory, cache-prefix, context-budget, Obsidian,
backup-deletion and HTTP-perimeter suites. It covers changing tasks, forgetting,
scope isolation, malformed/stale selections, failure-only observations,
source-check requirements, revisions, root/child aggregation and Stop during
child learning.

`scripts/live-memory-learning.mjs` runs an actual Electron build with the
configured cloud model in an isolated profile. It creates a real HTML file,
runs the coding worker/reviewer flow and acceptance checks, inspects the live
Memory footer, tests a real explicit memory write and recall in a new chat,
and checks persistence after restart. It does not seed run results, mock
providers/routes or copy personal conversations. Its proof records the build
ID and hashes of installed configuration before/after.

Verified locally on 1 November 2026:

- Production build, TypeScript and changed-file lint passed.
- 71 learning/memory/backup/task-budget/lifecycle checks passed on the final
  code, plus all 11 new persistent-learning tests under Electron's bundled Node.
- The earlier 68-test prefix/context/memory run and 21-test HTTP/Obsidian/hygiene
  run passed; these suites overlap and are not summed into a unique-test count.
- Live Electron build `360jHWeJkzpAw1YsUjVR9`, using the configured
  `glm-5.3-flash` service, completed an actual Mia implementation/Spark review.
  Both bots' saved notes appeared in the Memory footer. Mia explicitly saved
  the project name and accent color, then recalled both in a new chat with zero
  tool calls. Optional semantic selection took 271 ms in that run. Memory and
  the original run's write snapshots survived restart. Installed configuration
  hashes were unchanged. Proof:
  `tests/.tmp/live-memory-1793572365585/proof.json`.
- A separate real model run generated a checked procedure; it appeared among
  memory supplied to the next task. That run's first UI driver attempt failed
  because the driver had not selected the Instructions tab. After correcting
  navigation, its existing isolated profile was reopened without seeding
  records: Archive and Restore worked through the actual UI, advanced revisions
  1 -> 2 -> 3, and each state survived an app restart. Proof:
  `tests/.tmp/live-procedure-ui-1793572703142/proof.json` (source run profile:
  `tests/.tmp/live-memory-1793572265507`).

These proof files and screenshots are local, ignored validation artifacts.
The local preview launcher is `.release/Start-Memory-Preview.cmd` (its
`--check` succeeds). Close the installed app before launching; this preview
uses the existing profile, and the installed executable remains unchanged.

Windows x64 is the available live test machine. The implementation uses
portable TypeScript/SQLite, but native macOS/ARM64 execution requires a machine
with that architecture; it is not inferred from x64 tests.

This does not add cross-device memory synchronization, automatic shared
cross-bot knowledge, embeddings, model weight training, or an unbounded memory
capacity. Existing per-scope note limits remain. No comparative benchmark
against Hermes has been run, so superiority is not claimed.
