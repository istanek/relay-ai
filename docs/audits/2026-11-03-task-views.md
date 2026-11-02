# UI, task ownership and projection audit — 2026-11-03

Scope: read-only architecture review of the working tree after the one-card-per-bot presentation change. No redesign was implemented by this audit. Line numbers refer to this working tree and may shift as concurrent repairs land. This is one contribution to the whole-harness audit, not a claim that the model loop has been fully audited.

## Evidence and limits

- Actual incident: exported root `mvzukv63s1dyiv`; Einstein had two different consultation runs, one completed (`mvzultxuk11nbt`) and one `needs_review` (`mvzupnjoa2b77y`). The duplicate card appearance was a run-versus-bot presentation problem, not duplicate execution of one run.
- Current grouping is covered by 26 passing Team/coding activity regressions, TypeScript, targeted ESLint and whitespace checks.
- Actual Electron recorded-trace replay passed at `tests/.tmp/team-assignment-replay-1793660854290/proof.json`, build `CDZDCok7mrEedAR-DOXEs`. It used the source database read-only and an isolated profile with no credentials and no model calls. It proves native rendering, exact preserved assignment errors, collapse/reopen, reload and child-chat navigation. It does not prove a new live task succeeds.
- Inspected all three native replay screenshots. One Einstein card correctly shows two assignments and mixed outcomes. The original failed consultation reason remains visible when expanded. The overall task remains Needs attention with no highlighted successful phase.

## Findings

### P1 — bounded visual history also bounds the truth used to claim overall completion

`lib/teamActivitySnapshot.ts:49-61` recursively reads the run family, sorts root first then oldest-first and keeps only 64 rows. `:63`, `:98-99` derive current children, `running` and the overall stage from that truncated array. `:27-29` allows Done when the root completed and that array contains no active child.

Concrete case: one long attempt has 63 finished assignments followed by a still-running 64th assignment. The currently active assignment is omitted while its old predecessors remain. A running root can show the wrong stage; a terminal root can show Done without exposing its live child. The `limited` note reports missing history but does not invalidate the complete-looking status. This matters specifically for the requested multi-hour workflows. Similar bounded-family reasoning exists at `lib/runHealth.ts:30-40`; it sorts newest first, which is safer but still must not use a display cap as a complete count.

Recommendation: keep bounded detail payloads, but compute active count, pending approvals, cancellation and terminal phase from the full family of the requested attempt using a separate aggregate or window metadata. Prefer active/latest assignments in the detail window, retain the root, and expose older assignments through pagination. A task-wide timeline across Continue attempts is a distinct view; old terminal outcomes must not determine the current attempt's state. Do not remove all bounds or treat a missing row as completed. Parent was notified separately; no runtime change made in this audit.

Acceptance: >64 assignments with newest worker active, with oldest worker active, with active approval, and terminal parent plus active child must all keep a truthful overall state independent of the detail page.

### P2 — the global intake router is repeatedly in the path of an already-owned task

`app/page.tsx:935-942` calls `/api/bots/suggest` for each ordinary message, including follow-ups in an existing task, with a 30-second renderer timeout. `lib/taskRouting.ts:113-124`, `:134`, `:199-241` rediscover the current team and ask the classifier to choose `continue_code` among other destinations. Only that choice preserves the bound coding pair. `app/page.tsx:1003-1026` can then create a new conversation when another coding pair or specialist is selected.

Concrete case: a context-dependent refinement of an existing website must first survive fresh intake classification. A slow decision delays submission; a mistaken alternative changes team or chat context, and new transfers intentionally forward only the latest request. Existing safeguards reduce this risk but cannot make statistical intake classification the owner of multi-hour continuity.

Recommendation: distinguish two authorities. The global router handles unbound new requests or explicit team changes. The task coordinator handles instructions for an existing task, with the durable task/team ID supplied directly. A proposed task transfer can be explicit and preserve a deliberate context package. Keep the current direct-bot mode and permission checks. Do not silently forward all historical chats to every bot.

Acceptance: short follow-ups such as “make that calmer”, “fix the second button”, and “continue with the same site” on a bound task neither wait on global classification nor create a second owner/chat. A genuinely new task remains routable.

### P2 — status still has several independent semantic interpreters

The new Team view consumes recorded semantic phase through `lib/teamActivitySnapshot.ts:19-41`. However `lib/codingActivity.ts:46-59` infers that a running parent with any returned child is Reviewing, independent of recorded task phase. `lib/teamActivity.ts:29-36` turns that inference into the sidebar/task summary. `lib/codingTranscript.ts:37-39` states that the reviewer is “still reviewing” whenever the parent remains running after the child. These are separate from `lib/runHealth.ts:80-89` and chat run notices.

Concrete case: Mia returns implementation; Spark starts more edits, research, or a further consultation. Team accurately switches to Work or Coordinating, but the sidebar/header can continue to say Reviewing and the inline coding card says the reviewer is still reviewing. This recreates apparent stuck phases through a second presentation path even after fixing the Team bar.

Recommendation: one server-owned task activity projection should return execution status, semantic phase, pending actor/action, active assignments and verification state. Header, sidebar, team map and inline coding cards may render different detail levels but should not infer distinct phase machines. The current immutable bot grouping is a useful rendering transform and should stay below that boundary. Keep “worker returned” separate from “task accepted”.

Acceptance: Review → repair Work → new assignment → Review → Done has the same phase semantics in all four surfaces; a returned worker alone never implies review is actively happening.

### P2 — one terminal enum carries many distinct reasons; generic presentation can conceal the next action

`needs_review` represents an ended run, not a user approval in progress. `lib/reviewPresentation.ts:478-501` distinguishes some conditions using error-prefix regular expressions, optional receipt contents and semantic-review judgments, then falls back to “Review needed / This result could not be fully verified”. Meanwhile Team and health correctly label the same run Needs attention (`lib/teamActivitySnapshot.ts:73`, `lib/runHealth.ts:20`). This mismatch is visible in the recorded replay: the original root stopped on a repeated tool call while its chat banner uses the generic verification wording.

Concrete case: a progress guard, missing connector setting, failed acceptance check, restricted consultation tool or uncertain source review can all terminate with the same status. The UI may offer Continue without distinguishing whether it is likely to repair anything, needs user configuration, or would repeat the same blocker. Parsing human error text makes presentation sensitive to wording changes.

Recommendation: retain the small lifecycle enum but persist a structured terminal reason alongside it: reason code, responsible actor, recoverability, next action, and supporting evidence IDs. Examples: `progress_stalled`, `check_failed`, `configuration_missing`, `capability_denied`, `source_review_uncertain`. All UI labels should derive from that record. Preserve the full original error and receipt. Never turn an actual approval into a terminal advisory state or auto-approve because a label changed.

Acceptance: the next-action banner for each reason differs accurately; the same saved reason renders consistently after reload and in exports without matching error-message prose.

### P2 for unattended queues — launching leftover queued work depends on the observing renderer

The queue is durable, which is good. However `app/page.tsx:1383-1409` claims unused queued messages after observing a run finish, then auto-sends them from a React effect only when the same chat is active and the renderer saw the transition. `lib/runStop.ts:50-51` correctly prevents restart after Stop. On a later reopen, the same pending items are restored to the composer rather than automatically executed.

Concrete case: while a long task is working, the user queues a follow-up and switches chats or closes the window before the task ends. An item not consumed inside the loop survives, but no coordinator schedules the next request. This is not data loss, and may be intentional “draft recovery” behavior. It is nevertheless inconsistent with a promise that queued authorized tasks will run unattended through the night.

Recommendation: explicitly choose product semantics. If a queue is an execution queue, move end-of-run claiming and continuation into a durable server scheduler with task/run idempotency and persisted Stop intent; UI only observes. If it is a draft queue, label it accordingly and do not promise unattended execution. Preserve the current user Stop rule in either design.

Acceptance: queue while active, switch chats, hide window, reconnect, close/reopen, and Stop-before-completion all have defined outcomes with no duplicate execution and no resumed work after Stop.

### P3 / design debt — task, attempt, chat owner and executor are valid distinctions but are reconstructed at too many boundaries

Identity authority currently spans conversation `bot_id` (`app/page.tsx:253-255`), durable task `owner_bot_id` (`lib/taskCoordinator.ts:58-59`), pinned coding orchestrator/worker (`app/api/chat/route.ts:83-103`), renderer `submittedCoding` and historical-turn fallback (`app/page.tsx:259-267`), plus handoff updates to both task and conversation (`lib/taskCoordinator.ts:121-130`). These fields are not all redundant: a chat can belong to Spark while Mia works, and a task can continue across attempts. The risk is treating one as a substitute for another.

The Team API intentionally displays current attempt descendants (`lib/teamActivitySnapshot.ts:44-51`), whereas `codingChildren` is task-wide (`lib/codingOrchestrationState.ts:69-71`). `/api/runs/[id]/workers` computes a task-wide coding set but returns direct delegated children of the requested attempt (`app/api/runs/[id]/workers/route.ts:13-22`). This is defensible per-run evidence, but it does not constitute the full task history across Continue attempts.

Recommendation: document and type these identities explicitly; include them in one authoritative task-view response. A future Team chat should have one visible user/coordinator conversation plus collapsed participant contributions keyed by assignment/run ID, while direct chats remain available. Offer an explicit task timeline spanning attempts rather than quietly widening a run record. Keep source-chat retrieval as context provenance, not participant execution.

## What to keep rather than simplify away

- Durable cancellation: `lib/runLifecycle.ts:9-25` commits Stop across descendants, `:29-32` checks permission to act, and `:35-40` lets Stop win until the terminal commit. AbortControllers are a delivery mechanism, not the sole truth. This is the right boundary for unattended work.
- Transactional terminal updates: `lib/db.ts:902-904` and `lib/taskSchema.ts:111-119` finish the run, attempt, task state and pending approvals consistently. Multiple persisted levels have different meanings; consolidate readers, not by deleting these meanings.
- Stable IDs, pinned identities and separate worker result evidence. The new one-bot-card projection preserves both Einstein runs and the failure rather than masking it. Keep the immutable projection and original run IDs.
- Renderer race guards: `app/page.tsx:1064`, `:1132-1144`, `:1440` guard old observers against updating a new conversation. Preserve these until transport/reconciliation is centralized; removing them for superficial simplicity would reintroduce stale-write bugs.
- Bounded reads and no model calls for status. Improve truthful aggregate metadata; do not poll full transcripts or ask a model to decide whether a task is running.

## Smallest coherent improvement sequence

1. Fix complete-family status aggregation independently of bounded node history.
2. Introduce one typed task-view/status contract and migrate Team, header/sidebar and inline coding status readers to it. Keep worker evidence, not separate status inference.
3. Add structured terminal reasons so Continue, configuration actions and actual approvals have explicit semantics.
4. Bind ordinary follow-ups to their existing coordinator; reserve global routing for new work or explicit transfer.
5. Decide and implement background queue semantics with durable stop/idempotency guarantees.
6. Only then add the proposed Team chat presentation. Reuse the established ownership/evidence contract rather than inventing a second orchestrator or conversation lifecycle.

## Release gates for multi-hour reliability

Use actual process/UI tests in addition to pure transition tests: repeated delegation (>64 assignments), genuine Review→repair transitions, two consecutive attempts, renderer reload and observer disconnection during work, user Stop during tool/model/approval/queue delivery, and full restart with retained queued work. Status checks must assert against persisted run/task/approval records, not fabricated labels. A replay validates rendering of existing evidence; a live model run validates actual tool behavior; neither substitutes for a several-hour soak with reconnect and cancellation.
