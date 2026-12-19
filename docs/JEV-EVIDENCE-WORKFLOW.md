# Jev: evidence and workflow

Jev is an optional external reviewer. The app sends it small structured questions, about a request before the work
or about an answer after it, and uses the answers as advice: to suggest a route, to add a warning, or to ask the
agent for one specific correction. Jev grants nothing: no tool, account, approval or permission follows from a
judgment, and every run works the same without it.

This document describes what Jev is, what evidence it is sent, how a review of the final answer routes a run, the
recovery flow, and when Jev is not asked. [HARNESS.md](HARNESS.md), section 12, has the short version, and
[FEATURES.md](FEATURES.md) the user's view. How decisions and their outcomes are measured is in
[JEV-OUTCOME-MEASUREMENT.md](JEV-OUTCOME-MEASUREMENT.md). The dated design note this document replaces is
[reports/JEV-EVIDENCE-WORKFLOW-2026-10-22.md](reports/JEV-EVIDENCE-WORKFLOW-2026-10-22.md).

## What Jev is

Jev is the TypeSafe service behind `lib/review/typesafe.ts`. Every judgment is one HTTPS request (`askTypeSafe`)
with three parts: a `state` object of quoted data, the pinned model (`typeSafeModel`, `jev-1.13.0` unless changed)
and a set of questions. A question is one of two types:

- **noul**: a statement with a criterion for true and one for false; the answer is a probability from 0 to 1;
- **choice**: named options, each with a criterion; the answer is one option, a confidence and a probability for
  every option.

The app turns these numbers into decisions in its own code. The key is `TYPESAFE_API_KEY`; another address can be
set with `TYPESAFE_BASE_URL`, which must be HTTPS unless it is localhost.

The service can instead be a decision model on this computer (Settings, Decision model: This computer; `jevService`
and `jevLocalUrl` in the harness settings, `lib/review/jevService.ts`). It is a llama-server that serves the same
`/v1/systemone` request and answer: llama.cpp's decision models, for example NVIDIA Nemotron 3.5 Decision 8B. Its address must be on this computer.
With no address given, the app runs the decision model it finds among the local model files itself
(`lib/review/jevLocalServer.ts`): a GGUF whose header has a key ending in `.decision.type`. It is a second
llama-server, never the chat model's, on a free port of this computer, started with the flags the model was measured
with (`-ngl 99 -fa on -c 32768 -b 32768 -ub 32768 -np 1`: the model is not causal and reads a question's whole
prompt in one batch). It is started by **Run** on the model's row in Local models, once after the app starts when
Jev is on, and by a question that finds it not running, which waits for it within its own time limit; it is stopped
after ten minutes without a question, by **Stop** and when the app quits. A stop also ends a start that is under
way, wherever it waits, and then waits until the server's process is gone, with the code that confirms the end of
the chat model's server (`lib/models/serverProcess.ts`). When the start itself began the engine's setup, the stop
cancels that setup too; a setup that was already under way goes on. The app forgets a process only when it has
ended: one that is still alive after the wait (`LLAMA_STOP_TIMEOUT_MS`, ten seconds unless set) stays the running
server, the stop fails with that reason, and no second server is started beside it. A start that waited for that
stop is not begun. It is one start for all who asked for it, a question and a **Run** of the model it is for
alike, and each of them is answered by what it asked for: one that named a model, as **Run** does, is given the
server that is still there when it serves that model and is refused otherwise, and one that named no model, as a
question does, is given that server whatever its model, also when a **Run** that is refused had joined its start
or taken its place. A start that has been told to stop is not joined by a later one, which waits for its end.
Once the app has begun to quit, the module is
closed for good before the server is stopped: nothing is started after that, and a question gets no address, which
is a local service that did not answer. The state the row reads (`decisionServerState`) is about one model: the
server's while it serves or is being stopped (`stopping`), else the model that is being started, which a start
names from its first moment. Why a start or a stop failed is kept there as two things, because both may hold at
once and be about two models. Why the last start failed is kept with the model that was to run (`error`,
`errorFile`) until the next start or stop begins. That a stop which was asked for, by **Stop**, by the ten minutes
without a question or by the quit, did not end the server is kept with that server's process and said while the
server serves (`stopError`, which is about the state's model). A stop that is the first step of a start says
nothing of the server: that failure is the start's. A stop that fails answers only after the start that waited
for it has been dealt with, so the state read on its answer names no start that is already over. What is about
a server that did not end goes when that server's process has. The row shows what is about its model, the
server's word first (`lib/client/decisionModelRow.ts`), and keeps no copy. A model's file counts as in use
(`decisionModelInUse`) while a start for it is under way or the process
spawned for it has not ended, and is not deleted then. After a start the server must list the
model, and where it says what it puts out, that must include `decisions`. A model that is not ready in time or
cannot start is a local service that did not answer, with what follows from that below. It gets no key and no pinned model: the server
answers with the model it loaded, and the review records that name. The questions, thresholds and routing are the
same as for TypeSafe. When it does not answer and a TypeSafe key is set, TypeSafe is asked the same masked request
with its pinned model, and the review's advisory says that TypeSafe reviewed it (the owner's choice of 2026-12-16); a
stopped run is not handed on. Without the key Jev is unavailable, as without a key for TypeSafe. `scripts/jev-eval.mjs --local <url>` measures it on the labelled set; on 2026-12-15 it agreed on 28 of the
30 scored scenarios at the stored thresholds (TypeSafe 30 of 30), with no needless concern.

Every string in a request is masked first:
the secrets the app knows by value, MCP server tokens and environment values, and credential-shaped text
(`typeSafeMask`).

Jev has three jobs. Each has its own switch under the main one (`jevEnabled` in `lib/storage/harnessSettings.ts`);
the main switch `typeSafeEnabled` is off until the user turns it on or `TYPESAFE_ENABLED=true` is set, and always
off in Portable Fixer.

| Job and switch | Judgments | What an answer can do |
|---|---|---|
| Before the work, `jevStartChecks` | the task route (`automaticTaskRoute`), a first message without a target (`missingRequestBrief`), whether the request leaves something checkable (`judgeCheckableOutcome`), the recorded plan (`judgePlan`) | suggest a route the user confirms; ask one clarifying question; add a sentence advising a contract; add one line to the run's activity |
| During the work, `jevAssistance` | useful skills and tool groups (`suggestSkills`), instructions hidden in fetched or read text (`inspectExternalContent`), relevance of search results (`prioritizeSearchResults`) | add an optional suggestion; attach an advisory note to the tool result; reorder results without removing any |
| After the work, `jevAnswerReview` | the final answer against the recorded evidence (`reviewAnswer`) | route the run, as described below |

The first two jobs use `judgeStart`: one attempt of at most `START_TIMEOUT_MS` (2.5 s) and a state of at most
`START_STATE_CEILING` (8,000 bytes). Any failure returns nothing, and the caller goes on as if Jev were not there.
The judgments during the work and the final review are charged to the task's shared request allowance; those
before the work are not. Task routing and its thresholds are described in
[CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md), under Selection. The rest of this document is about the third
job.

## What evidence the final review is sent

`reviewAnswer` builds the state from what the run recorded. Nothing in it is the model's memory of what it did.

| Field | Content and bound |
|---|---|
| `user_request` | the run's request, with messages the user added while the agent worked; 3,000 bytes |
| `candidate_answer` | the final answer; 8,000 bytes |
| `task_objective`, `acceptance_criteria` | the contract's objective and its first eight requirements, each with an id |
| `recent_conversation_context` | the last four messages before the run, 1,500 bytes each |
| `attachments` | text of attached documents, 6,000 bytes in total; images are named, never sent |
| `evidence` | the run's tool results, the newest ones `EVIDENCE_BUDGET` holds. Each entry pairs `requested_action` (the call's arguments) with `result` and `state`; a retried action names the entry that replaces it (`superseded_by`); a result that repeats an earlier one names it (`same_as`) and lists only the lines that differ |
| `deterministic_checks` | the saved verification: its outcome and each check's description and detail |
| `research_checks` | for a research answer, each cited claim paired with the passages of the sources that were fetched |
| `recovery_context` | during a recovery, the previous answer, marked as superseded and not as evidence |

The tool results share `EVIDENCE_BUDGET` (48,000 bytes), and it is their only bound (`reviewEvidence` in
`lib/review/reviewEvidence.ts`). Every result of the run is a candidate, and the bytes of the entry that carries one
count against the budget beside the result itself:

- **Repeats.** A result that repeats an earlier one of the same tool (a page seen again after a click, a file read
  again, a command run again) is written as its difference from the earlier result it differs least from: the entry
  names that one in `same_as`, and its `result` is `{"added": [...], "removed": [...]}`, the lines only it has and the
  lines of the named entry it no longer has, as the lines themselves. Lines are those of the result's text; in JSON
  text an escaped newline ends a line too. It is written so only when that is shorter, only against an entry that is
  itself whole (one step), and only when the lines both keep are in the same order in both. Nothing is lost: the
  named entry's lines without `removed`, plus `added`, are the result's lines; where an added line stands is not said.
- **Share.** Short results stay whole and long ones are excerpted, with the lines that name a failure kept. No
  result is excerpted below `EXCERPT_FLOOR` (780 bytes, the least share whose excerpt still holds one whole failure
  line). When the budget cannot give every result that much, the oldest results are left out and the gap
  `tools_omitted` says so. A repeat whose named entry was excerpted counts as excerpted too.

When an entry has `same_as`, the questions that read the evidence (`unsupported_completion` and every `criterion_N`)
say what it means.

When the run itself has at most `FEW_TOOL_ROWS` (3) results, up to `EARLIER_ROWS` (8) results of earlier runs are
added and marked `earlier_run`, so a follow-up that recounts earlier work can be checked; they share what the run's
own results leave. The whole state stays under `STATE_CEILING` (96,000 bytes); over it the evidence budget shrinks by
the overflow, not below `EVIDENCE_FLOOR` (9,000 bytes).

Everything the reviewer did not see whole is recorded as a **gap** (`lib/review/reviewCoverage.ts`): a shortened
answer, request or tool result, omitted tools or requirements, omitted images. A gap that could change the answer to
a question blocks the status `supported` for that question (`GAP_EFFECTS`); the others are only reported.

The questions are `addresses_request` (does the answer deliver the outcome, explain a blocker, or neither),
`unsupported_completion` (does it claim a success no result shows), one `criterion_N` per requirement (met, unmet,
not shown), and for research one `source_claim_N` per cited claim (supported, contradicted, not shown). Two more are
advisory and never decide anything: whether the answer presents itself as current, and whether a fetched source
contains text that tries to steer its reader.

The request has 30 seconds and up to three attempts. A judgment is stored with the hash of its input; the same input
is not sent twice, except after a failed request.

## How a review routes a run

Jev is asked only after the harness itself accepts the answer: `reviewAnswerWithJev`
(`lib/agent/runLoopCompletion.ts`) runs when `evaluateCompletion` has returned `completed`. A failed check, a missing
verification or an unfinished review ends or continues the run before Jev is involved ([HARNESS.md](HARNESS.md),
section 8).

**From numbers to decisions.** The thresholds are constants in `lib/review/reviewPresentation.ts`, collected in
`REVIEW_THRESHOLDS` and stored with every review, so an earlier run reads the same after a retune.

| Constant | Value | Meaning |
|---|---|---|
| `NOUL_YES`, `NOUL_NO` | 0.80, 0.30 | a noul is yes from 0.80, no up to 0.30, unclear between |
| `NOUL_YES_WITH_GAP` | 0.85 | the completion flag needs this much when tool results were shortened or omitted |
| `CHOICE_DECIDED` | 0.60 | a choice is decided from this confidence, when its option also holds at least half the probability |
| `CHOICE_CONCERN` | 0.75 | confidence from which a negative choice counts as a concern |
| `PROBLEM_LEAN` | 1.01 (`NO_LEAN`) | an undecided answer leans toward a problem when the problem side holds this share. No share reaches 1.01, so since 2026-12-13 none leans; it was 0.70 from 2026-10-01 |
| `LEAN_MASS` | 0.50 | a criterion leans only when met and unmet together hold at least this much |

**From decisions to a status.** `reviewVerdict` (`lib/review/typesafe.ts`) returns one of three statuses; a fourth,
`unavailable`, means the service gave no usable answer.

- `concern`: the completion flag is raised; a cited claim is contradicted by its source; the answer does not address
  the request; or a requirement is unmet. The last three need confidence of at least `CHOICE_CONCERN`.
- `uncertain`: the answer explains a blocker instead of delivering; a question is undecided or not shown by the
  evidence; the judgments are favorable but a gap means the reviewer saw only excerpts; or part of a research
  answer had no paired source passage.
- `supported`: everything else. It is a model's judgment, not proof.

**From a status to the run.** `reviewRoute` maps the status to what happens:

| Route | When | Result |
|---|---|---|
| `supported` | status `supported` | the run completes |
| `not_verified` | `uncertain` with no answer decided on the problem side | the run completes with the badge "Jev: not verified" |
| `unavailable` | the review did not run | the run completes, marked "Jev: unavailable" |
| `needs_review` | `concern`, or `uncertain` with an answer decided on the problem side (a blocker the answer explains; a miss or an unmet requirement decided below `CHOICE_CONCERN`) | the run ends as `needs_review` with Jev's reason, unless a recovery starts |

**An undecided answer holds no run** (the owner's decision of 2026-12-13: "Review needed only when Jev says there is a
problem"). Until then an undecided answer that leaned toward a problem, with 70 % of its deciding probability on the
problem side, routed to `needs_review` as well: a chat's answer was held as "Review needed" because Jev could not
decide whether its completion claim was supported and stood at the margin, and on verified work the same lean was a
warning on the review step. Of the three reviews the owner's profile had kept, every one was undecided, on an excerpt
of the evidence, at 0.46, 0.70 and 0.79. A new review now stores a margin that no share reaches (`NO_LEAN`), so its
undecided answers name no direction anywhere: the route, the badge, the banner, the review step and the rows of the
receipt agree. A review stored with the margin 0.60 or 0.70 reads and routes as it did.

Three rules in `reviewAnswerWithJev` come before that table:

- **Verified work stands.** When the run's verification is current and passed, or a specialist has delivered its
  assigned files, an `uncertain` review does not hold the run and it completes. Where the review would otherwise have
  held the answer back (an explained blocker, or a lean in a review stored before 2026-12-13), the review step's line
  adds "The verified result stands; this is a warning for the reader." A `concern` still holds the answer back.
- **A consultant that delivered its findings** is not held back by an `uncertain` review of them.
- **A new user message during the review** supersedes it: the review is recorded and the run continues with the
  new request.

## The recovery flow

A review can ask the agent for one specific correction instead of ending the run. The rules are in
`lib/review/reviewRecovery.ts`.

**What qualifies** (`reviewRecoveryIssues`). A general doubt, an abstention or an outage never does, and neither does
an answer that explains a blocker. A finding must name its evidence:

- `unmet_criterion`: a requirement judged unmet with confidence of at least `CHOICE_CONCERN` and a probability of
  at least 0.85, with tool results of this run to check it against, no gap that affects the question, and no
  omitted image or shortened attachment (which might be the very thing the requirement is about);
- `contradicted_source`: a cited claim judged contradicted at the same two levels, with its source passage;
- `missing_source`: a cited source for which the run recorded no usable read.

**The decision** (`decideReviewRecovery`). Each finding has a fingerprint of its kind, the requirement or the source
set, and the content hashes of the evidence. Fingerprints of earlier attempts are read back from the stored
`review_answer` results of the same request, so they survive Continue and a restart.

| Action | When | What follows |
|---|---|---|
| `repair` | a new finding other than a missing source | the agent corrects the answer or the local file |
| `gather_evidence` | only missing sources | the agent reads the cited source, or says it is unavailable |
| `needs_review` | a finding that was already attempted with unchanged evidence, or the run has no round or time left | the run ends as `needs_review` |

There is no fixed number of recoveries; the same finding on the same evidence is simply never repeated.

**During a recovery** the answer under review stays in the chat, marked as corrected, and the agent receives the
findings as quoted data (`reviewRecoveryInstruction`). Its tools are limited (`assertReviewRecoveryTool`) to reading
(`read_file`, `search_files`, `list_files`, `view_image`, `obs_recall`, `history_recall`, `session_search`,
`fetch_page`, `web_search`), to `write_file` and `edit_file` without a follow-up command, and to `verify_task`.
Every other tool is refused, among them commands, image generation, delegation, handoff and the contract tools, so
a reviewer's finding cannot change the contract or repeat an external action. `verify_task` is refused as well when
it would run a command check or a project script; the harness's own syntax checks still run
(`assertReviewRecoveryVerification`). All ordinary permission and approval rules apply on top.

The next answer must be a complete revision of the requested outcome, not an amendment. It is reviewed again with
the previous answer in `recovery_context`. A new user message ends the recovery, and Stop is checked again after a
review returns, before anything else is scheduled.

## When Jev is not asked

The final review is skipped, and the run's outcome rests on the harness alone, when:

- Jev or its answer-review switch is off. Without a key, or with neither the address of the local service nor a
  TypeSafe key, no request is sent either: the review comes back `unavailable` and the run completes;
- the run belongs to coding orchestration: a coordinator, a coding worker, or a source review the contract of a
  coding task asked for (`codingReviewApplicability`). The coordinator and the checks decide there; see
  [CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md);
- the chat holds content from a connected Google account (`hasGoogleSources`): such content is never sent, and the
  judgments before and during the work are skipped for that chat as well;
- the run's only evidence is what it saw on a shared screen or in a Chrome tab, or pictures: ones attached to its
  request or opened with `view_image` (`screenReviewApplicability`). Jev reads text, and the pixels are not sent;
- the run did nothing but schedule a task, which the user confirmed on its card (`scheduledTaskApplicability`): its
  answer is the notice of work that was put off, and that work is reviewed when the task runs;
- the answer is the closing turn of a run that reached a limit or stopped making progress. On verified work the
  run completes without a review; otherwise it ends as `needs_review`;
- the harness did not accept the answer in the first place.

Images are never sent in any case. A review of a run that used them says so in its advisory text, and an omitted
image blocks a recovery, not the run.

**An answer that rests on pictures alone is not sent** (`screenReviewApplicability`, since 2026-12-14). The rule for
the shared screen and a Chrome tab covers pictures too: an image attached to the run's own request, and one the run
opened with `view_image`. The owner attached an image and asked what it shows; Jev was given the `view_image`
result, the file's name and size and no pixel, flagged the answer as a completion claim without supporting evidence
at 0.82, and the chat was marked "Review needed". Such a run now completes with "Jev: Not checked" and the reason
`image_evidence` on its receipt (`screen_evidence` for the screen). It is still reviewed when Jev has anything to
read: a request that also carries a document, any other tool result, or a failed or stopped action. A picture of an
earlier turn is not this run's request.

**The notice of a scheduled task is not sent** (`scheduledTaskApplicability`, since 2026-12-18). The owner asked a bot
to come back to the chat in two minutes; the bot scheduled the follow-up with `schedule_task`, the owner confirmed it
on its card, and the answer said the run would start in two minutes. Jev read it as not addressing the request (0.86)
and the chat was marked "Review needed". The request is not answered yet and is not meant to be: the work was put off
with the user's own confirmation. A run in which `schedule_task` created a task, which happens only after that
confirmation, and which did nothing else, completes with "Jev: Not checked" and the reason `scheduled_task` on its
receipt; the task's own run is reviewed when it runs. A schedule that was declined or failed creates nothing, and the
answer is reviewed as any other. So is the answer of a run that did other work beside scheduling (since 2026-12-19,
the owner's decision): a search, a file read or written, a command, or an action that failed or was stopped is text
Jev can read, and until then the notice excused all of it. Only what is no work of the run may stand beside
`schedule_task`: its own bookkeeping, such as its plan, and the frame the app itself takes at the start of every turn
in a chat that shares a screen or a Chrome tab, which the bot did not ask for (with it counted, no notice in such a
chat would be excused). The verification the harness runs by itself before the review, in a chat whose contract has
stale checks, stands there too: it checks the chat's earlier work, and the run did none. A look at the screen the bot
takes itself is other work, so is a verification it calls, and so is a frame or a verification that failed. A
schedule of the same run that was declined or refused, beside the one that was confirmed, changes nothing. What an
answer says beyond the notice without calling a tool is not seen by this rule.

## What Jev does not judge

Jev judges text and recorded results. Whether a page shows or does something is tested by the contract's `browser`
checks, which run the page in the desktop's isolated verifier; [HARNESS.md](HARNESS.md), section 4, lists their
assertions and steps.

## Tests

`tests/review-followup.test.mjs` (the evidence: its budget, repeats, earlier runs), `tests/review-recovery.test.mjs`,
`tests/jev-quality.test.mjs`, `tests/jev-eval.test.mjs`,
`tests/jev-switches.test.mjs`, `tests/jev-run-context.test.mjs`, `tests/jev-service.test.mjs` (the local service) and
`tests/final-review-completion.test.mjs`.
`scripts/live-jev-evidence.mjs` drives the real desktop, the configured service and a real model in an isolated
profile; it needs `SPARK_LIVE_JEV_EVIDENCE=1`. The record of its runs is
[reports/JEV-EVIDENCE-VALIDATION-2026-10-22.md](reports/JEV-EVIDENCE-VALIDATION-2026-10-22.md).
